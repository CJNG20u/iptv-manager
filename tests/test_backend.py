import asyncio
import base64
import gzip
import json
import os
import re
import tempfile
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from threading import Event
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch
from xml.etree import ElementTree as ET

from defusedxml.common import EntitiesForbidden
from httpx import ASGITransport, AsyncClient

from backend import cancellation, discovery, engine, jobs, schedules, store
from backend.api import app, persist_playlist
from backend.catalog import broadcast_countries, make_channel, stream
from backend.network import FetchError, endpoint
from backend.playlist import ASSETS
from backend.probe import probe


def document(feed, title, start):
    begins = start - timedelta(minutes=10)
    stop = start + timedelta(hours=5)
    root = ET.Element("tv")
    ET.SubElement(root, "channel", id=feed)
    programme = ET.SubElement(root, "programme", channel=feed, start=begins.strftime("%Y%m%d%H%M%S %z"),
                              stop=stop.strftime("%Y%m%d%H%M%S %z"))
    ET.SubElement(programme, "title").text = title
    return ET.tostring(root)


def timeline(feed, entries):
    root = ET.Element("tv")
    ET.SubElement(root, "channel", id=feed)
    for title, begins, ends in entries:
        programme = ET.SubElement(root, "programme", channel=feed,
                                  start=begins.strftime("%Y%m%d%H%M%S %z"),
                                  stop=ends.strftime("%Y%m%d%H%M%S %z"))
        ET.SubElement(programme, "title").text = title
    return ET.tostring(root)


def catalog_channel(feed, name, channel_country="US", feed_country="US", international=False, epg_mapped=True):
    country = {"code": channel_country, "name": {"US": "USA", "MX": "Mexico", "NL": "Netherlands"}.get(
        channel_country, channel_country), "flag": ""}
    feed_info = {} if not feed_country else {
        "code": feed_country, "name": {"US": "USA", "MX": "Mexico", "NL": "Netherlands"}.get(
            feed_country, feed_country), "flag": ""}
    ch = make_channel(feed, name, [stream(f"https://example.org/{feed}")], country=country,
                      feed="SD", feedCountry=feed_info, feedCountryCodes=[feed_country] if feed_country else [],
                      feedInternational=international)
    ch["feed"]["epgMapped"] = epg_mapped
    return ch


class ScheduleTests(unittest.TestCase):
    def test_offsets_and_exact_identity(self):
        instant = engine.xmltv_time("20261204003200 -0500")
        self.assertEqual(instant, engine.xmltv_time("20261204053200 +0000"))
        guide = document("Example.us@West", "West airing", instant)
        self.assertFalse(engine.read_programmes(guide, {"Example.us@East"}, instant, instant+timedelta(hours=1)))
        west = engine.read_programmes(guide, {"Example.us@West"}, instant, instant+timedelta(hours=1))
        self.assertTrue(engine.has_current_programme(west["Example.us@West"], instant))

    def test_verified_time_shift(self):
        instant = datetime(2026, 12, 4, tzinfo=timezone.utc)
        primary = engine.AZTECA_NATIONAL
        delayed = engine.AZTECA_DELAYED
        original = engine.read_programmes(document(primary, "Original", instant), {primary},
                                          instant, instant+timedelta(days=1))
        engine.apply_verified_delay(original, {delayed}, instant, instant+timedelta(days=1))
        self.assertEqual(next(iter(original[delayed])), next(iter(original[primary]))+timedelta(hours=1))

    def test_guide_coverage_union_does_not_double_count_overlaps(self):
        instant = datetime(2026, 12, 4, tzinfo=timezone.utc)
        first = ET.Element("programme", start=(instant).strftime("%Y%m%d%H%M%S %z"),
                           stop=(instant + timedelta(hours=2)).strftime("%Y%m%d%H%M%S %z"))
        second = ET.Element("programme", start=(instant + timedelta(hours=1)).strftime("%Y%m%d%H%M%S %z"),
                            stop=(instant + timedelta(hours=3)).strftime("%Y%m%d%H%M%S %z"))
        schedule = {instant: first, instant + timedelta(hours=1): second}
        self.assertEqual(discovery.coverage_hours(schedule), 3.0)

    def test_feed_broadcast_area_countries(self):
        valid = {"US", "MX", "NL", "PT", "MZ", "AO", "CV", "UK"}
        self.assertEqual(broadcast_countries(["c/US"], valid), ["US"])
        self.assertEqual(broadcast_countries(["s/MX-COA"], valid), ["MX"])
        self.assertEqual(broadcast_countries(["ct/USQRN"], valid), ["US"])
        self.assertEqual(broadcast_countries(["c/PT", "c/MZ", "c/AO", "c/CV"], valid),
                         ["PT", "MZ", "AO", "CV"])
        self.assertEqual(broadcast_countries(["r/EU", "r/AMER"], valid), [])

    def test_active_provider_subprocess_can_be_cancelled(self):
        class Running:
            args = ["node", "grab.ts"]
            pid = 4242
            def wait(self, timeout):
                raise engine.subprocess.TimeoutExpired(self.args, timeout)
            def poll(self):
                return None

        with self.assertRaises(cancellation.JobCancelled):
            engine.wait_for_grabber(Running(), iter(()), 30, cancelled=lambda: True)

        with tempfile.TemporaryDirectory() as scratch:
            target = Path(scratch)
            with patch("backend.engine.subprocess.Popen") as launch, \
                    patch("backend.engine.wait_for_grabber", side_effect=cancellation.JobCancelled), \
                    patch("backend.engine.os.killpg") as kill:
                launch.return_value.__enter__.return_value = Running()
                with self.assertRaises(cancellation.JobCancelled):
                    engine.grab_compatible_guide({}, target, 3, engine.now(), cancelled=lambda: False)
                kill.assert_called_once()

    def test_preceding_provider_date(self):
        instant = datetime(2026, 12, 4, tzinfo=timezone.utc)
        with tempfile.TemporaryDirectory() as scratch:
            target = Path(scratch)
            with patch("backend.engine.subprocess.Popen") as launch, patch("backend.engine.wait_for_grabber", return_value=0):
                (target / "guide.xml").touch()
                original = Path.unlink
                with patch.object(Path, "unlink", lambda path, *a, **k: (
                    None if path.name == "guide.xml" else original(path, *a, **k))):
                    engine.grab_compatible_guide({}, target, 3, instant, previous_date=True)
                self.assertEqual(launch.call_args.kwargs["env"]["CURR_DATE"], "2026-12-03T00:00:00Z")
                self.assertEqual(launch.call_args.args[0][launch.call_args.args[0].index("--days")+1], "4")

    def test_ssrf_and_entities(self):
        for url in ("http://127.0.0.1/", "http://[::ffff:127.0.0.1]/", "file:///etc/passwd",
                    "http://user:pass@example.org/", "http://169.254.169.254/"):
            with self.subTest(url=url), self.assertRaises(FetchError):
                endpoint(url)
        with self.assertRaises(EntitiesForbidden):
            engine.parse_guide(b'<!DOCTYPE tv [<!ENTITY item SYSTEM "file:///etc/passwd">]><tv>&item;</tv>')

    def test_hls_requires_actual_media(self):
        sample = b"".join(b"\x47"+b"\0"*187 for _ in range(5))
        with patch("backend.probe.download", side_effect=[b"#EXTM3U\n#EXTINF:4,\nseg.ts", sample]), \
                patch("backend.probe.media_packets", return_value=True):
            self.assertEqual(probe({"url":"https://example.org/live.m3u8"})["status"], "verified")
        with patch("backend.probe.download", return_value=b"<html>Unavailable</html>"):
            self.assertEqual(probe({"url":"https://example.org/live.m3u8"})["status"], "unsupported")
        fmp4 = b"\x00\x00\x00\x18ftypisom" + b"\0"*400
        with patch("backend.probe.download", return_value=fmp4), \
                patch("backend.probe.media_packets", return_value=True):
            self.assertEqual(probe({"url":"https://example.org/live.m3u8"})["status"], "verified")
        with patch("backend.probe.download", return_value=fmp4), \
                patch("backend.probe.media_packets", return_value=False):
            self.assertEqual(probe({"url":"https://example.org/live.m3u8"})["status"], "reachable")


class TestClient:
    def request(self, method, path, **kwargs):
        async def call():
            async with AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as client:
                return await client.request(method, path, **kwargs)
        return asyncio.run(call())

    def get(self, path, **kwargs):
        return self.request("GET", path, **kwargs)

    def post(self, path, **kwargs):
        return self.request("POST", path, **kwargs)

    def put(self, path, **kwargs):
        return self.request("PUT", path, **kwargs)

    def delete(self, path, **kwargs):
        return self.request("DELETE", path, **kwargs)


class ApiTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        patcher = patch.object(store, "DATA", Path(self.directory.name))
        patcher.start()
        self.addCleanup(patcher.stop)
        store.initialize()
        self.client = TestClient()

    def test_activity_snapshot_is_independent_of_playlist_schedules(self):
        ch = catalog_channel("Live.us@SD", "Live")
        with store.database() as db:
            store.put(db, "channel", ch)
            store.put(db, "playlist", {"id": "live", "items": [{"itemId": "item", "channelId": ch["id"]}]})
            job = jobs.enqueue(db, "catalog_refresh", "Refresh catalog", {})
        full = self.client.get("/api/v1/state").json()
        with patch.object(schedules, "selected", side_effect=AssertionError("Activity rebuilt schedules")):
            activity = self.client.get("/api/v1/activity").json()
        self.assertEqual(set(activity), {"jobs", "logs", "discovery"})
        self.assertEqual(activity["jobs"][0]["id"], job["id"])
        for key in activity:
            self.assertEqual(full.pop(key), activity[key])
        self.assertEqual(self.client.get("/api/v1/state?include_activity=false").json(), full)

    def test_catalog_sorting_uses_feed_id_to_break_ties(self):
        feeds = ["A.us@East", "A.us@West", "Z.us@SD"]
        for feed in feeds:
            self.add_catalog(catalog_channel(feed, feed.split(".")[0]))
        for sort, expected in (("name_asc", feeds), ("name_desc", list(reversed(feeds)))):
            result = self.client.get("/api/v1/catalog", params={"sort": sort}).json()
            self.assertEqual([item["id"] for item in result["channels"]], expected)

    def test_playlist_append_is_atomic_deduplicated_and_does_not_replace_other_playlists(self):
        def imported(name):
            return self.client.post("/api/v1/import", json={"name": name, "text":
                f"#EXTM3U\n#EXTINF:-1,{name}\nhttps://example.org/feed\n"}).json()

        target, other = imported("Target"), imported("Other")
        feed = self.add_catalog(catalog_channel("New.us@SD", "New feed"))
        second_feed = self.add_catalog(catalog_channel("Bulk.us@SD", "Bulk feed"))
        path = f"/api/v1/playlists/{target['id']}/items"
        before_commit, release = Event(), Event()

        def pause_write(db, playlist, existing):
            channels = persist_playlist(db, playlist, existing)
            before_commit.set()
            self.assertTrue(release.wait(5))
            return channels

        with ThreadPoolExecutor(max_workers=2) as executor:
            with patch("backend.api.persist_playlist", side_effect=pause_write):
                first = executor.submit(self.client.post, path, json={"channelIds": [feed["id"]]})
                try:
                    self.assertTrue(before_commit.wait(5))
                    visible = {p["id"]: p for p in self.client.get("/api/v1/state").json()["playlists"]}
                    self.assertEqual(visible, {target["id"]: target, other["id"]: other})
                    bulk = executor.submit(self.client.post, path,
                                           json={"channelIds": [feed["id"], second_feed["id"], second_feed["id"]]})
                finally:
                    release.set()
                self.assertEqual(first.result(timeout=5).json()["added"], 1)
                result = bulk.result(timeout=5).json()
        self.assertEqual(result["added"], 1)
        self.assertEqual([item["channelId"] for item in result["playlist"]["items"]],
                         [target["items"][0]["channelId"], feed["id"], second_feed["id"]])
        self.assertEqual(result["playlist"]["items"][0]["publishedId"], target["items"][0]["publishedId"])
        self.assertEqual(self.client.post(path, json={"channelIds": ["missing"]}).status_code, 404)
        self.assertEqual(self.client.post(path, json={"channelIds": [feed["id"]]}).json()["added"], 0)
        self.assertEqual(self.client.put(f"/api/v1/playlists/{target['id']}", json={
            **target, "baseUpdatedAt": target["updatedAt"],
        }).status_code, 409)
        visible = {p["id"]: p for p in TestClient().get("/api/v1/state").json()["playlists"]}
        self.assertEqual(visible, {target["id"]: result["playlist"], other["id"]: other})

    def test_playlist_folders_export_and_publish_without_changing_feed_identity(self):
        pl = self.client.post("/api/v1/import", json={"name": "Folders", "text":
            '#EXTM3U\n#EXTINF:-1 tvg-id="original" group-title="Legacy category",Original\n'
            'https://example.org/original\n'}).json()
        original = pl["items"][0]
        path = f"/api/v1/playlists/{pl['id']}"
        feeds = [
            self.add_catalog(catalog_channel("CA.us@SD", "Canada feed", feed_country="CA")),
            self.add_catalog(catalog_channel("MX.us@SD", "Mexico feed", feed_country="MX")),
            self.add_catalog(catalog_channel("US.us@SD", "USA feed", feed_country="US")),
            self.add_catalog(catalog_channel("Solo.mx@SD", "Country only", feed_country="MX")),
            self.add_catalog(catalog_channel("Plain.mx@SD", "Ungrouped", feed_country="MX")),
        ]
        with store.database() as db:
            store.put(db, "settings", {"countries": [{"code": "CA", "name": "Canada"}]}, "catalog")
        for indices, organization in (([0, 1], None), ([2], "category"), ([3], "country"), ([4], "ungrouped")):
            body = {"channelIds": [feeds[index]["id"] for index in indices]}
            if organization:
                body["organization"] = organization
            result = self.client.post(path + "/items", json=body)
            self.assertEqual(result.status_code, 200)
            pl = result.json()["playlist"]
        item = pl["items"][1]
        xml = document("canada-guide", "Folder move preserves this programme", engine.now())
        candidate = self.client.post(f"/api/v1/epg/custom/{item['channelId']}", json={
            "file": base64.b64encode(xml).decode(), "xmltvId": "canada-guide",
        }).json()
        item["epgOverride"] = {"customXmltvUrl": candidate["customXmltvUrl"], "exactXmltvId": "canada-guide",
                               "approved": True, "locked": True}
        pl = self.client.put(path, json={**pl, "baseUpdatedAt": pl["updatedAt"]}).json()
        preview = self.client.get(path + "/preview").json()
        self.assertIn("Folder move preserves this programme", preview["xmltv"])
        for group in ("Legacy category", "Canada | General", "Mexico | General", "General", "Mexico"):
            self.assertIn(f'group-title="{group}"', preview["m3u"])
        self.assertNotIn("group-title", next(line for line in preview["m3u"].splitlines()
                                             if line.endswith(",Ungrouped")))
        self.assertEqual(self.client.post(path + "/items", json={
            "channelIds": ["missing"], "organization": "folder", "folderId": "unknown",
        }).status_code, 422)
        folders = [{"id": "favorites", "name": "Favorites", "parentId": None},
                   {"id": "night", "name": "Night", "parentId": "favorites"},
                   {"id": "first", "name": "First", "parentId": None}]
        saved = self.client.put(path, json={**pl, "baseUpdatedAt": pl["updatedAt"], "folders": folders,
            "items": [original, {**pl["items"][1], "organization": "folder", "folderId": "night"},
                      {**pl["items"][2], "organization": "folder", "folderId": "first"}, *pl["items"][3:]]})
        self.assertEqual(saved.status_code, 200)
        pl = saved.json()
        self.assertEqual(TestClient().get("/api/v1/state").json()["playlists"][0]["folders"], folders)
        for invalid in ([{**folders[0], "parentId": "night"}, *folders[1:]],
                        [*folders, {"id": "duplicate", "name": " FAvorites ", "parentId": None}]):
            self.assertEqual(self.client.put(path, json={**pl, "folders": invalid,
                                                       "baseUpdatedAt": pl["updatedAt"]}).status_code, 422)
        moved = self.client.get(path + "/preview").json()
        self.assertIn('group-title="Favorites | Night"', moved["m3u"])
        self.assertIn('group-title="First"', moved["m3u"])
        self.assertEqual(pl["items"][1]["epgOverride"], item["epgOverride"])
        self.assertIn(f'channel="{item["publishedId"]}"', moved["xmltv"])
        self.assertIn("Folder move preserves this programme", moved["xmltv"])
        self.assertIn('tvg-id="original"', moved["m3u"])
        self.assertEqual({node.get("id") for node in ET.fromstring(moved["xmltv"]).findall("channel")},
                         {node.get("id") for node in ET.fromstring(preview["xmltv"]).findall("channel")})
        dep = self.client.put("/api/v1/deployments/folders", json={
            "playlistId": pl["id"], "name": "Folders", "slug": "folders", "refreshIntervalHours": 12,
            "epgDurationDays": 3, "autoEpgUpdates": False, "autoStreamUpdates": False, "accessTokenEnabled": True,
        }).json()
        with patch.object(jobs, "refresh_schedules", return_value=[]):
            self.run_last_job()
            reordered = self.client.put(path, json={**pl, "folders": [folders[2], *folders[:2]],
                                                   "baseUpdatedAt": pl["updatedAt"]})
            self.assertEqual(reordered.status_code, 200)
            self.run_last_job()
        token = {"token": dep["accessToken"]}
        root = "/playlists/folders/"
        m3u = self.client.get(root + "playlist.m3u", params=token).text
        self.assertLess(m3u.index('group-title="First"'), m3u.index('group-title="Favorites | Night"'))
        self.assertIn(f'http://testserver{root}guide.xml?token={dep["accessToken"]}', m3u)
        guide = self.client.get(root + "guide.xml", params=token).content
        self.assertEqual(gzip.decompress(self.client.get(root + "guide.xml.gz", params=token).content), guide)
        self.assertIn(b"Folder move preserves this programme", guide)
        self.assertEqual(self.client.get(root + "health.json", params=token).status_code, 200)
        self.assertEqual(self.client.get("/folders/playlist.m3u", params=token).status_code, 404)
        self.client.put("/api/v1/settings", json={"serverBaseUrl": "https://public.example/old/path"})
        public = self.client.get(root + "playlist.m3u", params=token).text
        self.assertIn(f'https://public.example{root}guide.xml?token={dep["accessToken"]}', public)

    def test_starter_and_import_metadata(self):
        starter = self.client.post("/api/v1/import", json={"starter": True}).json()
        self.assertEqual(starter["name"], "XLab USA & Mexico")
        self.assertEqual(len(starter["items"]), 84)
        source_ids = re.findall(r'tvg-id="([^"]+)"', (ASSETS/"XLab-USA-Mexico-Starter.m3u").read_text())
        self.assertEqual([i["publishedId"] for i in starter["items"]], source_ids)
        state = self.client.get("/api/v1/state").json()
        self.assertTrue(all(ch["streamStatus"] == "not_tested" for ch in state["channels"]))
        imported = self.client.post("/api/v1/import", json={"text":
            '#EXTM3U custom="meta"\n#EXTINF:-1 tvg-id="unknown" custom="a,b",A\n'
            '#EXTVLCOPT:http-user-agent=Test\nhttps://example.org/a.m3u8\n'}).json()
        m3u = self.client.get(f"/api/v1/playlists/{imported['id']}/preview").json()["m3u"]
        self.assertIn('custom="a,b"', m3u)
        self.assertIn('#EXTVLCOPT:http-user-agent=Test', m3u)
        self.assertIn('tvg-id="unknown"', m3u)
        self.assertEqual(len(self.client.get("/api/v1/state").json()["playlists"]), 2)

    def test_live_release_tokens_edit_restore_and_persistence(self):
        pl = self.client.post("/api/v1/import", json={"text":
            '#EXTM3U\n#EXTINF:-1 tvg-id="sample",Example\nhttps://example.org/live\n'}).json()
        item = pl["items"][0]
        xml = document("upstream", "Actual title", engine.now())
        candidate = self.client.post(f"/api/v1/epg/custom/{item['channelId']}", json={
            "file":base64.b64encode(xml).decode(), "xmltvId":"upstream"}).json()
        item["epgOverride"] = {"customXmltvUrl": candidate["customXmltvUrl"], "exactXmltvId": "upstream",
                               "approved": True, "locked": True}
        pl["baseUpdatedAt"] = pl["updatedAt"]
        pl = self.client.put(f"/api/v1/playlists/{pl['id']}", json=pl).json()
        config = dict(playlistId=pl["id"], name="Test", slug="stable", autoStreamUpdates=False,
                      autoEpgUpdates=True, refreshIntervalHours=12, epgDurationDays=3, accessTokenEnabled=True)
        dep = self.client.put("/api/v1/deployments/test", json=config).json()
        self.run_last_job()
        token = {"token": dep["accessToken"]}
        root = "/playlists/stable/"
        for file in ("playlist.m3u", "guide.xml", "guide.xml.gz", "health.json"):
            self.assertEqual(self.client.get(root+file).status_code, 404)
        guide = self.client.get(root+"guide.xml", params=token).content
        self.assertIn(b'channel="sample"', guide)
        self.assertIn(b'Actual title', guide)
        self.assertEqual(gzip.decompress(self.client.get(root+"guide.xml.gz", params=token).content), guide)
        m3u = self.client.get(root+"playlist.m3u", params=token).text
        self.assertEqual(m3u.count("http://testserver/playlists/stable/guide.xml?token="), 2)
        pl["baseUpdatedAt"] = pl["updatedAt"]
        pl["items"][0]["customName"] = "Edited"
        self.assertEqual(self.client.put(f"/api/v1/playlists/{pl['id']}", json=pl).status_code, 200)
        self.assertEqual(self.client.put(f"/api/v1/playlists/{pl['id']}", json=pl).status_code, 409)
        queued = self.client.get("/api/v1/state").json()["jobs"][0]
        self.assertEqual(queued["status"], "queued")
        store.initialize()
        self.assertEqual(TestClient().get("/api/v1/state").json()["jobs"][0]["id"], queued["id"])
        self.run_last_job()
        self.assertIn("Edited", self.client.get(root+"playlist.m3u", params=token).text)
        self.assertEqual(self.client.post("/api/v1/deployments/test/restore/1", json={}).status_code, 200)
        self.assertEqual(self.client.get(root+"playlist.m3u", params=token).text, m3u)
        deleted = self.client.delete(f"/api/v1/playlists/{pl['id']}")
        self.assertEqual(deleted.json()["deployments"][0]["status"], "paused")
        self.assertEqual(self.client.put(f"/api/v1/playlists/{pl['id']}", json={
            **pl, "baseUpdatedAt": pl["updatedAt"],
        }).status_code, 409)
        self.assertEqual(self.client.get(root+"playlist.m3u", params=token).text, m3u)
        self.assertEqual(self.client.post("/api/v1/deployments/test/refresh", json={}).status_code, 409)

    def add_catalog(self, ch, epg_mapped=None):
        mapped = int(bool(ch["feed"].get("epgMapped", False))) if epg_mapped is None else int(epg_mapped)
        with store.database() as db:
            db.execute("INSERT OR REPLACE INTO catalog "
                       "(id,country,name,feed_countries,feed_international,epg_mapped,body) VALUES (?,?,?,?,?,?,?)", (
                ch["id"], ch["countryCode"], ch["name"],
                ",".join(ch["feed"].get("countryCodes", [])),
                int(ch["feed"].get("isInternational", False)), mapped, __import__("json").dumps(ch)))
            store.index_catalog_row(db, ch)
        return ch

    def discovery_fixture(self, count=120, mapped=100):
        feeds = []
        for index in range(count):
            feed = f"Discover{index:03}.us@SD"
            channel = catalog_channel(feed, f"Discover {index:03}")
            channel["feed"]["epgMapped"] = index < mapped
            self.add_catalog(channel, epg_mapped=index < mapped)
            feeds.append(feed)
        return feeds

    def test_discovery_scope_preview_and_automatic_batches(self):
        self.discovery_fixture(count=120, mapped=100)
        with store.database() as db:
            store.put(db, "settings", {"refreshed": store.timestamp(), "schemaVersion": 4,
                                       "countries": [], "categories": [], "languages": [],
                                       "regions": []}, "catalog")
        preview = self.client.post("/api/v1/discovery/preview", json={
            "type": "find_working_channels",
            "filters": {"countries": ["US"], "category": "All"},
            "batchSize": 50,
        }).json()
        self.assertEqual(preview["total"], 120)
        self.assertEqual(preview["withStreams"], 120)
        self.assertEqual(preview["withEpgMappings"], 100)
        self.assertEqual(preview["eligible"], 100)
        self.assertEqual(preview["batches"], 2)

        job = self.client.post("/api/v1/jobs", json={
            "type": "find_working_channels",
            "title": "Automatic discovery test",
            "filters": {"countries": ["US"], "category": "All"},
            "batchSize": 50,
        }).json()
        run_id = job["args"]["runId"]

        def fake_check_streams(job, pairs, *, all_streams=False, select_working=False):
            with store.database() as db:
                for ch, _ in pairs:
                    current = store.channel(db, ch["id"]) or ch
                    if current["streams"]:
                        current["streamStatus"] = "verified"
                        current["lastValidatedAt"] = store.timestamp()
                        for source in current["streams"]:
                            if source["id"] == current["selectedStreamId"]:
                                source["status"] = "verified"
                                source["lastCheckedAt"] = store.timestamp()
                        store.put(db, "channel", current)
            return []

        def fake_refresh_schedules(job, pairs, days, start, mode="automatic", provider_callback=None):
            return []

        def fake_selected(db, ch, item, mode, start, end):
            fetched = (engine.now() - timedelta(hours=1)).isoformat()
            return {start: ET.Element("programme")}, "fake-provider", fetched, ch["id"]

        with patch("backend.jobs.check_streams", side_effect=fake_check_streams), \
                patch("backend.jobs.refresh_schedules", side_effect=fake_refresh_schedules), \
                patch("backend.jobs.schedules.selected_mapping", side_effect=fake_selected):
            jobs.execute(job)

        with store.database() as db:
            run = store.get(db, "discovery", run_id)
        self.assertEqual(run["state"], "done")
        self.assertEqual(run["currentIndex"], 100)
        self.assertEqual(len(run["results"]), 100)
        summary = jobs.discovery_summary(run)
        self.assertEqual(summary["eligible"], 100)
        self.assertEqual(summary["processed"], 100)
        self.assertEqual(summary["workingStreams"], 100)
        self.assertEqual(summary["verifiedEpg"], 100)
        self.assertEqual(summary["bothVerified"], 100)
        self.assertEqual(summary["totalBatches"], 2)
        self.assertEqual(summary["currentBatch"], 2)
        self.assertEqual(summary["cachedReused"], 100)

        results = self.client.post(f"/api/v1/discovery/{run_id}/results", json={
            "filter": "working", "all": True}).json()
        self.assertEqual(results["total"], 100)
        self.assertEqual(len(results["results"]), 100)

    def test_discovery_checkpoint_pause_resume_and_cancel(self):
        feeds = self.discovery_fixture(count=120, mapped=100)
        with store.database() as db:
            store.put(db, "settings", {"refreshed": store.timestamp(), "schemaVersion": 4,
                                       "countries": [], "categories": [], "languages": [],
                                       "regions": []}, "catalog")
        job = self.client.post("/api/v1/jobs", json={
            "type": "find_working_channels",
            "title": "Checkpoint discovery",
            "filters": {"countries": ["US"], "category": "All"},
            "batchSize": 50,
        }).json()
        run_id = job["args"]["runId"]
        with store.database() as db:
            run = store.get(db, "discovery", run_id)
            run["currentIndex"] = 50
            run["results"] = {feed: {"id": feed} for feed in feeds[:50]}
            store.put(db, "discovery", run)
            jobs.update(db, job, status="paused", detail="Paused for test")
        jobs.pause_discovery(run_id)
        jobs.resume_discovery(run_id)

        def fake_check_streams(job, pairs, *, all_streams=False, select_working=False):
            with store.database() as db:
                for ch, _ in pairs:
                    current = store.channel(db, ch["id"]) or ch
                    if current["streams"]:
                        current["streamStatus"] = "verified"
                        current["lastValidatedAt"] = store.timestamp()
                        for source in current["streams"]:
                            if source["id"] == current["selectedStreamId"]:
                                source["status"] = "verified"
                                source["lastCheckedAt"] = store.timestamp()
                        store.put(db, "channel", current)
            return []

        def fake_refresh_schedules(job, pairs, days, start, mode="automatic", provider_callback=None):
            return []

        def fake_selected(db, ch, item, mode, start, end):
            fetched = (engine.now() - timedelta(hours=1)).isoformat()
            return {"slot": "entry"}, "fake-provider", fetched

        with patch("backend.jobs.check_streams", side_effect=fake_check_streams), \
                patch("backend.jobs.refresh_schedules", side_effect=fake_refresh_schedules), \
                patch("backend.jobs.schedules.selected", side_effect=fake_selected):
            result = jobs.execute(job)
        self.assertIn("complete", result.lower())
        with store.database() as db:
            run = store.get(db, "discovery", run_id)
        self.assertEqual(run["currentIndex"], 100)
        self.assertEqual(len(run["results"]), 100)
        self.assertEqual(len(set(run["results"])), 100)

        cancelled_job = self.client.post("/api/v1/jobs", json={
            "type": "find_working_channels",
            "title": "Cancelled discovery",
            "filters": {"countries": ["US"], "category": "All"},
            "batchSize": 50,
        }).json()
        cancelled_run = cancelled_job["args"]["runId"]
        with store.database() as db:
            run = store.get(db, "discovery", cancelled_run)
            run["state"] = "cancelled"
            store.put(db, "discovery", run)
            jobs.update(db, cancelled_job, status="cancelled", completedAt=store.timestamp())
        result = jobs.execute(cancelled_job)
        self.assertEqual(result, "Discovery cancelled")
        with store.database() as db:
            run = store.get(db, "discovery", cancelled_run)
        self.assertEqual(run["state"], "cancelled")
        self.assertEqual(run["currentIndex"], 0)

    def test_catalog_now_next_and_future_only_schedules(self):
        now = engine.now()
        feed = "NowNext.us@East"
        self.add_catalog(catalog_channel(feed, "Now Next"))
        payload = timeline(feed, [
            ("Current show", now - timedelta(hours=1), now + timedelta(minutes=30)),
            ("Upcoming show", now + timedelta(minutes=30), now + timedelta(hours=2)),
        ])
        future_feed = "Future.us@East"
        self.add_catalog(catalog_channel(future_feed, "Future Only"))
        future_payload = timeline(future_feed, [
            ("Later show", now + timedelta(hours=2), now + timedelta(hours=3)),
        ])
        mapping = ET.Element("channel", site_id="key")
        with patch("backend.schedules.mappings", return_value=[("provider", mapping)]):
            with store.database() as db:
                schedules.save(db, "provider", feed, "key", payload)
                schedules.save(db, "provider", future_feed, "key", future_payload)
            current = self.client.get("/api/v1/catalog", params={"q": "Now Next"}).json()
            channel = current["channels"][0]
            self.assertEqual(channel["epgStatus"], "verified")
            self.assertEqual(channel["currentProgramme"]["title"], "Current show")
            self.assertEqual(channel["upcomingProgramme"]["title"], "Upcoming show")
            self.assertEqual(current["total"], 1)
            future = self.client.get("/api/v1/catalog", params={"q": "Future Only"}).json()["channels"][0]
            self.assertEqual(future["epgStatus"], "verified")
            self.assertIsNone(future["currentProgramme"])
            self.assertFalse(future["hasCurrentProgramme"])
            self.assertEqual(future["upcomingProgramme"]["title"], "Later show")
            self.assertGreater(future["scheduleDurationHours"], 0)

    def test_epg_only_discovery_does_not_require_streams(self):
        no_stream = catalog_channel("NoStream.us@SD", "No Stream")
        no_stream["streams"] = []
        no_stream["selectedStreamId"] = ""
        self.add_catalog(no_stream)
        with_stream = catalog_channel("WithStream.us@SD", "With Stream")
        self.add_catalog(with_stream)
        preview = self.client.post("/api/v1/discovery/preview", json={
            "type": "channel_discovery",
            "filters": {"countries": ["US"], "category": "All"},
            "batchSize": 25,
        }).json()
        self.assertEqual(preview["total"], 2)
        self.assertEqual(preview["withStreams"], 1)
        self.assertEqual(preview["withEpgMappings"], 2)
        self.assertEqual(preview["eligible"], 2)
        self.assertEqual(preview["batches"], 1)

    def test_international_feed_filtering_uses_relevant_regions(self):
        regional = catalog_channel("RegionFeed.us@SD", "Region Feed", "US", "", True)
        regional["feed"]["regionCodes"] = ["AMER"]
        self.add_catalog(regional)
        other = catalog_channel("OtherRegion.us@SD", "Other Region", "US", "", True)
        other["feed"]["regionCodes"] = ["EU"]
        self.add_catalog(other)
        domestic = catalog_channel("Domestic.us@SD", "Domestic", "US", "US")
        self.add_catalog(domestic)
        with store.database() as db:
            meta = store.get(db, "settings", "catalog") or {}
            meta["regions"] = [{"code": "AMER", "name": "Americas", "countries": ["US", "MX"]},
                               {"code": "EU", "name": "Europe", "countries": ["DE", "FR"]}]
            store.put(db, "settings", meta, "catalog")
        default = self.client.get("/api/v1/catalog", params={"countries": "US"}).json()
        self.assertEqual({ch["id"] for ch in default["channels"]}, {"Domestic.us@SD"})
        included = self.client.get("/api/v1/catalog", params={
            "countries": "US", "include_international": "true"}).json()
        self.assertEqual({ch["id"] for ch in included["channels"]},
                         {"Domestic.us@SD", "RegionFeed.us@SD"})

    def test_feed_country_filtering_and_international_toggle(self):
        self.add_catalog(catalog_channel("24Kitchen.us@Netherlands", "24Kitchen", feed_country="NL"))
        self.add_catalog(catalog_channel("Fox.us@East", "Fox East", feed_country="US"))
        self.add_catalog(catalog_channel("Azteca7.mx@Coahuila", "Azteca 7", "MX", "MX"))
        self.add_catalog(catalog_channel("RegionOnly.us@SD", "Region Only", "US", "", True))
        response = self.client.get("/api/v1/catalog", params={"countries": "US,MX"}).json()
        ids = {ch["id"] for ch in response["channels"]}
        self.assertEqual(ids, {"Fox.us@East", "Azteca7.mx@Coahuila"})
        self.assertEqual(response["total"], 2)
        self.assertFalse(any("24Kitchen" in cid or "5Cops" in cid for cid in ids))
        widened = self.client.get("/api/v1/catalog", params={
            "countries": "US,MX", "include_international": "true"}).json()
        self.assertEqual(widened["total"], 2)
        self.assertEqual({ch["id"] for ch in widened["channels"]},
                         {"Fox.us@East", "Azteca7.mx@Coahuila"})
        self.assertEqual(self.client.get("/api/v1/catalog/ids", params={
            "countries": "US,MX"}).json()["ids"], ["Azteca7.mx@Coahuila", "Fox.us@East"])

    def test_check_streams_respects_global_concurrency_limit(self):
        for index in range(10):
            feed = f"Concurrency{index}.us@SD"
            self.add_catalog(catalog_channel(feed, f"Concurrency {index}"))
        with store.database() as db:
            store.put(db, "settings", {"concurrentValidationLimit": 2}, "user")
            pairs = []
            for index in range(10):
                feed = f"Concurrency{index}.us@SD"
                pairs.append((store.channel(db, feed), {}))
        active = {"count": 0, "max": 0}

        def fake_probe(source, timeout=8):
            active["count"] += 1
            active["max"] = max(active["max"], active["count"])
            time.sleep(0.02)
            active["count"] -= 1
            return {"checkedAt": store.timestamp(), "status": "verified"}

        job = {"id": "concurrency-test", "args": {}}
        with patch("backend.jobs.progress", lambda *args, **kwargs: None), \
                patch("backend.jobs.job_cancelled", lambda job_id: (lambda: False)), \
                patch("backend.jobs.probe", side_effect=fake_probe):
            jobs.check_streams(job, pairs)
        self.assertLessEqual(active["max"], 2)

    def test_stream_validation_persists_and_filters(self):
        feed = "Probe.us@East"
        channel = self.add_catalog(catalog_channel(feed, "Probe Channel"))
        sid = channel["selectedStreamId"]
        result = {"checkedAt": engine.now().isoformat(), "status": "verified", "latencyMs": 12}
        with patch("backend.api.probe", return_value=result):
            self.assertEqual(self.client.post(
                f"/api/v1/channels/{feed}/streams/{sid}/probe", json={}).json()["status"], "verified")
        verified = self.client.get("/api/v1/catalog", params={"stream_status": "verified"}).json()
        self.assertEqual([ch["id"] for ch in verified["channels"]], [feed])
        self.assertEqual(verified["channels"][0]["streamStatus"], "verified")
        self.assertTrue(verified["channels"][0]["lastValidatedAt"])
        self.assertFalse(self.client.get("/api/v1/catalog", params={"stream_status": "failed"}).json()["channels"])
        self.assertFalse(self.client.get("/api/v1/catalog", params={"stream_status": "untested"}).json()["channels"])

    def test_pagination_total_and_filtered_bulk_jobs(self):
        for index in range(60):
            self.add_catalog(catalog_channel(f"Bulk{index:02}.us@SD", f"Bulk {index:02}"))
        first = self.client.get("/api/v1/catalog", params={"countries": "US"}).json()
        self.assertEqual(first["total"], 60)
        self.assertEqual(first["pageSize"], 50)
        self.assertEqual(len(first["channels"]), 50)
        self.assertTrue(first["more"])
        second = self.client.get("/api/v1/catalog", params={"countries": "US", "page": 1}).json()
        self.assertEqual(len(second["channels"]), 10)
        self.assertFalse(second["more"])
        ids = self.client.get("/api/v1/catalog/ids", params={"countries": "US"}).json()
        self.assertEqual(ids["total"], 60)
        job = self.client.post("/api/v1/jobs", json={
            "type": "stream_validation", "title": "Validate all filtered",
            "filters": {"countries": ["US"], "include_international": False}}).json()
        self.assertEqual(job["args"]["filters"]["countries"], ["US"])
        with patch("backend.jobs.check_streams", return_value=[]) as check:
            with store.database() as db:
                stored = __import__("json").loads(db.execute(
                    "SELECT body FROM jobs WHERE id=?", (job["id"],)).fetchone()[0])
            jobs.execute(stored)
            self.assertEqual(len(check.call_args.args[1]), 60)

    def test_find_working_channels_selects_a_verified_replacement(self):
        feed = "Replace.us@East"
        channel = make_channel(feed, "Replace", [
            stream("https://example.org/broken.m3u8"),
            stream("https://example.org/working.m3u8"),
        ])
        channel["streams"][0]["status"] = "unavailable"
        channel["selectedStreamId"] = channel["streams"][0]["id"]
        channel["streamStatus"] = "unavailable"
        self.add_catalog(channel)

        def fake_probe(source, _timeout):
            return {"checkedAt": engine.now().isoformat(),
                    "status": "verified" if "working" in source["url"] else "unavailable"}

        with store.database() as db:
            job = jobs.enqueue(db, "find_working_channels", "Find working", {"ids": [feed]})
        with patch("backend.jobs.probe", side_effect=fake_probe):
            summary = jobs.execute(job)
        with store.database() as db:
            saved = store.channel(db, feed)
        self.assertEqual(saved["selectedStreamId"], channel["streams"][1]["id"])
        self.assertEqual(saved["streamStatus"], "verified")
        self.assertIn("1 playable", summary)
        self.assertIn("both", summary)

    def test_job_cancel_all_history_and_duplicate_prevention(self):
        payload = {"type": "channel_discovery", "title": "Find channels with EPG",
                   "filters": {"countries": ["US"], "epg_status": "potential"}}
        first = self.client.post("/api/v1/jobs", json=payload).json()
        second = self.client.post("/api/v1/jobs", json=payload).json()
        self.assertEqual(first["id"], second["id"])
        self.assertTrue(second["deduplicated"])
        with store.database() as db:
            self.assertEqual(db.execute(
                "SELECT COUNT(*) FROM jobs WHERE status='queued'").fetchone()[0], 1)
        epg = self.client.post("/api/v1/jobs", json={
            "type": "epg_retrieval", "title": "Retrieve schedules",
            "filters": {"countries": ["MX"], "epg_status": "potential"}}).json()
        self.assertNotEqual(first["id"], epg["id"])
        cancelled = self.client.post("/api/v1/jobs/cancel-all", json={})
        self.assertEqual(cancelled.status_code, 200)
        self.assertEqual(cancelled.json()["cancelled"], 2)
        with store.database() as db:
            statuses = {row[0] for row in db.execute("SELECT status FROM jobs")}
            self.assertEqual(statuses, {"cancelled"})
        # Terminal history is removable while queued/running work and documents survive.
        with store.database() as db:
            queued = jobs.enqueue(db, "stream_validation", "Keep queued", {"ids": ["X"]})
            done = jobs.enqueue(db, "stream_validation", "Done", {"ids": ["Y"]})
            jobs.update(db, done, status="completed", completedAt=store.timestamp())
            db.execute("INSERT INTO documents VALUES ('playlist','keep','{\"id\":\"keep\"}')")
            db.execute("INSERT INTO schedules VALUES ('keep-schedule',?,?)",
                       (store.timestamp(), gzip.compress(b"<tv/>", mtime=0)))
        cleared = self.client.delete("/api/v1/jobs/history")
        self.assertEqual(cleared.status_code, 200)
        self.assertEqual(cleared.json()["deleted"], 3)
        with store.database() as db:
            self.assertEqual([row[0] for row in db.execute("SELECT id FROM jobs")], [queued["id"]])
            self.assertIsNotNone(db.execute(
                "SELECT body FROM documents WHERE kind='playlist' AND id='keep'").fetchone())
            self.assertIsNotNone(db.execute(
                "SELECT guide FROM schedules WHERE id='keep-schedule'").fetchone())
            store.put(db, "settings", {"refreshed": store.timestamp(), "schemaVersion": 4}, "catalog")
            jobs.schedule(db)
            self.assertEqual(db.execute(
                "SELECT COUNT(*) FROM jobs WHERE json_extract(body,'$.type')='catalog_refresh'"
            ).fetchone()[0], 0)

    def test_single_job_cancel_and_filtered_cancellation(self):
        job = self.client.post("/api/v1/jobs", json={
            "type": "stream_validation", "title": "Cancel me",
            "filters": {"countries": ["US"]}}).json()
        response = self.client.delete(f"/api/v1/jobs/{job['id']}").json()
        self.assertTrue(response["cancelled"])
        with store.database() as db:
            row = db.execute("SELECT status FROM jobs WHERE id=?", (job["id"],)).fetchone()
            self.assertEqual(row[0], "cancelled")
        with store.database() as db:
            stored = __import__("json").loads(db.execute(
                "SELECT body FROM jobs WHERE id=?", (job["id"],)).fetchone()[0])
        with self.assertRaises(jobs.Cancelled):
            jobs.refresh_schedules(stored, [], 3, engine.now())

    def test_scheduled_refresh_runs_between_discovery_batches(self):
        pl = self.client.post("/api/v1/import", json={"text":
            '#EXTM3U\n#EXTINF:-1 tvg-id="sample",Example\nhttps://example.org/live\n'}).json()
        config = dict(playlistId=pl["id"], name="Scheduled", slug="scheduled",
                      autoStreamUpdates=False, autoEpgUpdates=True,
                      refreshIntervalHours=12, epgDurationDays=3, accessTokenEnabled=False)
        dep = self.client.put("/api/v1/deployments/scheduled", json=config).json()
        with store.database() as db:
            for row in db.execute("SELECT body FROM jobs WHERE json_extract(body,'$.type')='deployment_refresh'").fetchall():
                job = json.loads(row[0])
                jobs.update(db, job, status="completed", completedAt=store.timestamp())
            current = store.get(db, "deployment", dep["id"])
            current["nextScheduledRefreshAt"] = (engine.now() - timedelta(minutes=1)).isoformat()
            store.put(db, "deployment", current)
        with patch("backend.jobs.execute", return_value="Refreshed between batches"):
            self.assertTrue(jobs.process_due_scheduled())
        with store.database() as db:
            row = db.execute("SELECT body FROM jobs WHERE json_extract(body,'$.type')='deployment_refresh' "
                             "ORDER BY created DESC LIMIT 1").fetchone()
            job = json.loads(row[0])
        self.assertEqual(job["status"], "completed")
        self.assertEqual(job["summary"], "Refreshed between batches")

    def test_existing_catalog_migrates_without_data_loss(self):
        self.add_catalog(catalog_channel("Keep.us@East", "Keep Me"))
        with store.database() as db:
            db.execute("DROP TABLE catalog")
            db.execute("CREATE TABLE catalog (id TEXT PRIMARY KEY, country TEXT NOT NULL, "
                       "name TEXT NOT NULL, body TEXT NOT NULL)")
            db.execute("INSERT INTO catalog VALUES ('Keep.us@East','US','Keep Me','{}')")
            db.execute("INSERT INTO documents VALUES ('playlist','keep','{\"id\":\"keep\"}')")
        store.initialize()
        with store.database() as db:
            columns = {row[1] for row in db.execute("PRAGMA table_info(catalog)")}
            self.assertIn("feed_countries", columns)
            self.assertIn("feed_international", columns)
            self.assertEqual(db.execute("SELECT body FROM documents WHERE kind='playlist' AND id='keep'"
                                        ).fetchone()[0], '{"id":"keep"}')
            self.assertEqual(db.execute("SELECT id FROM catalog").fetchone()[0], "Keep.us@East")

    def workspace_channel(self, feed, name=None, country="US", stream_status="verified", epg_override=None):
        ch = self.add_catalog(catalog_channel(feed, name or feed, channel_country=country, feed_country=country))
        ch["streamStatus"] = stream_status
        if epg_override is not None:
            ch["epgOverride"] = epg_override
        with store.database() as db:
            store.put(db, "channel", ch)
        return ch

    def save_verified_epg(self, feed, title="Verified programme", start=None):
        key = f"key-{feed}"
        with store.database() as db:
            schedules.save(db, "provider", feed, key, document(feed, title, start or engine.now()))

    def save_multi_day_epg(self, feed):
        base = engine.now().replace(hour=0, minute=0, second=0, microsecond=0)
        entries = [(f"Programme {day}-{hour}", base + timedelta(days=day, hours=hour),
                    base + timedelta(days=day, hours=hour + 1))
                   for day in range(3) for hour in (8, 12)]
        with store.database() as db:
            schedules.save(db, "provider", feed, f"key-{feed}", timeline(feed, entries))

    def mapping_for(self, feed):
        return ("provider", ET.Element("channel", site_id=f"key-{feed}"))

    def mapped_get(self, path, **kwargs):
        with patch("backend.schedules.mappings", side_effect=lambda feed: [self.mapping_for(feed)]):
            return self.client.get(path, **kwargs)

    def mapped_post(self, path, **kwargs):
        with patch("backend.schedules.mappings", side_effect=lambda feed: [self.mapping_for(feed)]):
            return self.client.post(path, **kwargs)

    def run_last_job_mapped(self):
        with patch("backend.jobs.refresh_schedules", return_value=[]), \
                patch("backend.schedules.mappings", side_effect=lambda feed: [self.mapping_for(feed)]):
            self.run_last_job()

    def delete_verified_epg(self, feed):
        with store.database() as db:
            db.execute("DELETE FROM schedules WHERE id=?",
                       (schedules.identity("provider", f"key-{feed}", feed),))

    def test_hierarchical_organization_is_dynamic_sorted_and_publish_safe(self):
        def organization_channel(feed, name, country, category):
            channel = catalog_channel(feed, name, country, country)
            channel["category"] = category
            self.add_catalog(channel)
            return channel

        feeds = [
            organization_channel("USNews.us@SD", "Zeta News", "US", "News"),
            organization_channel("USAlpha.us@SD", "Alpha News", "US", "News"),
            organization_channel("USKids.us@SD", "Kids One", "US", "Kids"),
            organization_channel("MXNews.mx@SD", "Noticias Mexico", "MX", "News"),
            organization_channel("ARComedy.ar@SD", "Comedia Argentina", "AR", "Comedy"),
        ]
        with store.database() as db:
            store.put(db, "settings", {"countries": [
                {"code": "US", "name": "United States"}, {"code": "MX", "name": "Mexico"},
                {"code": "AR", "name": "Argentina"},
            ]}, "catalog")
        # Imports deliberately arrive in a non-alphabetical order.
        text = "#EXTM3U\n" + "".join(
            f'#EXTINF:-1 tvg-id="{feed["id"]}" tvg-logo="https://logo.example/{feed["id"]}.png",'
            f'{feed["name"]}\nhttps://example.org/{feed["id"]}\n'
            for feed in reversed(feeds))
        playlist = self.client.post("/api/v1/import", json={"name": "Organized", "text": text}).json()
        original_published = [item["publishedId"] for item in playlist["items"]]
        dep = self.client.put("/api/v1/deployments/organized", json={
            "playlistId": playlist["id"], "name": "Organized", "slug": "organized",
            "autoStreamUpdates": False, "autoEpgUpdates": True,
            "refreshIntervalHours": 12, "epgDurationDays": 3, "accessTokenEnabled": True,
        }).json()
        with patch("backend.jobs.refresh_schedules", return_value=[]):
            self.run_last_job()
        token = {"token": dep["accessToken"]}
        before_m3u = self.client.get("/playlists/organized/playlist.m3u", params=token).text
        before_ids = re.findall(r'tvg-id="([^"]+)"', before_m3u)
        before_urls = re.findall(r'https://example\.org/[^"\s]+', before_m3u)
        before_logos = re.findall(r'tvg-logo="([^"]+)"', before_m3u)

        reorganized = self.client.put(f"/api/v1/playlists/{playlist['id']}", json={
            **playlist, "organizationMode": "country_category_hierarchy",
            "baseUpdatedAt": playlist["updatedAt"], "organizationOnly": True,
        })
        self.assertEqual(reorganized.status_code, 200)
        with store.database() as db:
            queued = json.loads(db.execute(
                "SELECT body FROM jobs ORDER BY created DESC LIMIT 1").fetchone()[0])
        self.assertTrue(queued["args"]["preserveSchedules"])
        self.assertTrue(queued["args"]["preserveGuide"])
        with patch("backend.jobs.refresh_schedules", side_effect=AssertionError("reorganization refreshed EPG")):
            self.run_last_job()

        m3u = self.client.get("/playlists/organized/playlist.m3u", params=token).text
        self.assertEqual(self.client.get("/playlists/organized/playlist.m3u", params=token).status_code, 200)
        self.assertEqual(m3u.count("#EXTINF"), len(feeds))
        self.assertEqual(sorted(re.findall(r'tvg-id="([^"]+)"', m3u)), sorted(before_ids))
        self.assertEqual(sorted(re.findall(r'https://example\.org/[^"\s]+', m3u)), sorted(before_urls))
        self.assertEqual(len(re.findall(r'https://example\.org/[^"\s]+', m3u)), len(feeds))
        self.assertEqual(sorted(re.findall(r'tvg-logo="([^"]+)"', m3u)), sorted(before_logos))
        groups = re.findall(r'group-title="([^"]+)"', m3u)
        self.assertEqual(groups, [
            "Argentina / Comedy", "Mexico / News", "United States / Kids", "United States / News",
            "United States / News",
        ])
        self.assertNotIn("Sports", m3u)
        self.assertLess(m3u.index("Alpha News"), m3u.index("Zeta News"))
        with store.database() as db:
            saved_playlist = store.get(db, "playlist", playlist["id"])
            saved_dep = store.get(db, "deployment", dep["id"])
        self.assertEqual([item["publishedId"] for item in saved_playlist["items"]], original_published)
        self.assertEqual(saved_playlist["organizationMode"], "country_category_hierarchy")
        self.assertEqual(saved_dep["slug"], "organized")
        self.assertEqual(saved_dep["accessToken"], dep["accessToken"])
        self.assertGreater(saved_dep["currentVersion"], 1)
        self.assertIn('tvg-id="USNews.us@SD"', before_m3u)

    def test_workspace_epg_modal_matches_dashboard_and_all_countries(self):
        for feed, country in (("US1.us@SD", "US"), ("MX1.mx@SD", "MX"), ("CA1.ca@SD", "CA")):
            self.workspace_channel(feed, country=country)
            self.save_verified_epg(feed)
        # EPG-only workspace entries (no verified stream) must still be visible.
        self.workspace_channel("DE1.de@SD", country="DE", stream_status="not_tested", epg_override={})
        self.save_verified_epg("DE1.de@SD")
        self.workspace_channel("NoSchedule.us@SD")
        outside = self.add_catalog(catalog_channel("Outside.us@SD", "Outside workspace"))
        self.save_verified_epg(outside["id"])

        state = self.mapped_get("/api/v1/state").json()
        dashboard = sum(1 for ch in state["channels"] if ch["epgStatus"] in {"verified", "partial"})
        page = self.mapped_get("/api/v1/workspace/epg-channels").json()
        self.assertEqual(dashboard, 4)
        self.assertEqual(page["total"], dashboard)
        self.assertEqual({ch["id"] for ch in page["channels"]},
                         {"US1.us@SD", "MX1.mx@SD", "CA1.ca@SD", "DE1.de@SD"})

        mexico = self.mapped_get("/api/v1/workspace/epg-channels", params={"countries": "MX"}).json()
        self.assertEqual([ch["id"] for ch in mexico["channels"]], ["MX1.mx@SD"])
        germany = self.mapped_get("/api/v1/workspace/epg-channels", params={"countries": "DE"}).json()
        self.assertEqual([ch["id"] for ch in germany["channels"]], ["DE1.de@SD"])
        ids = self.mapped_get("/api/v1/workspace/epg-channels/ids", params={"countries": "US,CA"}).json()
        self.assertEqual(ids["total"], 2)
        self.assertEqual(set(ids["ids"]), {"US1.us@SD", "CA1.ca@SD"})

        # A newly verified feed appears immediately, without a stored count.
        self.workspace_channel("NL1.nl@SD", country="NL")
        self.save_verified_epg("NL1.nl@SD")
        updated = self.mapped_get("/api/v1/workspace/epg-channels").json()
        updated_state = self.mapped_get("/api/v1/state").json()
        updated_dashboard = sum(1 for ch in updated_state["channels"]
                                if ch["epgStatus"] in {"verified", "partial"})
        self.assertEqual(updated["total"], 5)
        self.assertEqual(updated["total"], updated_dashboard)

        # An expired schedule drops out of both the metric and the modal.
        self.delete_verified_epg("US1.us@SD")
        expired = self.mapped_get("/api/v1/workspace/epg-channels").json()
        expired_state = self.mapped_get("/api/v1/state").json()
        expired_dashboard = sum(1 for ch in expired_state["channels"]
                                if ch["epgStatus"] in {"verified", "partial"})
        self.assertEqual(expired["total"], 4)
        self.assertEqual(expired["total"], expired_dashboard)
        self.assertNotIn("US1.us@SD", {ch["id"] for ch in expired["channels"]})

    def test_workspace_country_filter_falls_back_to_feed_metadata(self):
        channel = self.workspace_channel("Fallback.fr@SD", country="FR")
        channel["countryCode"] = ""
        with store.database() as db:
            store.put(db, "channel", channel)
        self.save_verified_epg(channel["id"])
        result = self.mapped_get("/api/v1/workspace/epg-channels",
                                 params={"countries": "FR"}).json()
        self.assertEqual([ch["id"] for ch in result["channels"]], ["Fallback.fr@SD"])

    def test_workspace_epg_paginates_and_filters_stream_health(self):
        for index in range(55):
            feed = f"Page{index:02}.us@SD"
            self.workspace_channel(feed, stream_status="unavailable" if index == 0 else "verified",
                                   epg_override={} if index == 0 else None)
            self.save_verified_epg(feed)
        discovery.clear_workspace_epg_cache()
        with patch("backend.discovery.assess_epg", wraps=discovery.assess_epg) as assess:
            first = self.mapped_get("/api/v1/workspace/epg-channels").json()
            first_calls = assess.call_count
            assess.reset_mock()
            second = self.mapped_get("/api/v1/workspace/epg-channels", params={"page": 1}).json()
            second_calls = assess.call_count
        self.assertEqual(first["total"], 55)
        self.assertEqual(len(first["channels"]), 50)
        self.assertTrue(first["more"])
        self.assertEqual(len(second["channels"]), 5)
        self.assertFalse(second["more"])
        # The first request builds the workspace summary; paging only serializes
        # the visible page instead of reassessing every workspace feed.
        self.assertGreaterEqual(first_calls, 55)
        self.assertEqual(second_calls, 0)
        self.assertFalse({ch["id"] for ch in first["channels"]} & {ch["id"] for ch in second["channels"]})
        unavailable = self.mapped_get("/api/v1/workspace/epg-channels",
                                      params={"stream_status": "unavailable"}).json()
        self.assertEqual([ch["id"] for ch in unavailable["channels"]], ["Page00.us@SD"])
        verified = self.mapped_get("/api/v1/workspace/epg-channels",
                                   params={"stream_status": "verified"}).json()
        self.assertEqual(verified["total"], 54)

    def test_deployment_sync_epg_queues_once_and_publishes_without_membership_changes(self):
        playlist = self.client.post("/api/v1/import", json={"name": "Deployment sync", "text":
            '#EXTM3U\n#EXTINF:-1,Sample\nhttps://example.org/sample\n'}).json()
        dep = self.client.put("/api/v1/deployments/deployment-sync", json={
            "playlistId": playlist["id"], "name": "Deployment sync", "slug": "deployment-sync",
            "autoStreamUpdates": False, "autoEpgUpdates": True,
            "refreshIntervalHours": 12, "epgDurationDays": 3, "accessTokenEnabled": False,
        }).json()
        first = self.client.post(f"/api/v1/deployments/{dep['id']}/sync-epg", json={}).json()["jobs"]
        second = self.client.post(f"/api/v1/deployments/{dep['id']}/sync-epg", json={}).json()["jobs"]
        self.assertEqual(len(first), 1)
        self.assertEqual(first[0]["id"], second[0]["id"])
        self.assertEqual(first[0]["title"], "Sync deployment EPG")
        self.assertTrue(first[0]["args"]["preserveGuide"])
        self.run_last_job_mapped()
        with store.database() as db:
            saved = store.get(db, "deployment", dep["id"])
            saved_playlist = store.get(db, "playlist", playlist["id"])
        self.assertEqual(saved["currentVersion"], 1)
        self.assertEqual([item["itemId"] for item in saved_playlist["items"]],
                         [item["itemId"] for item in playlist["items"]])
        self.assertEqual(saved["accessToken"], dep["accessToken"])

    def test_sync_rejects_a_materially_degraded_guide(self):
        playlist = self.client.post("/api/v1/import", json={"name": "Degraded sync", "text":
            '#EXTM3U\n#EXTINF:-1,Sample\nhttps://example.org/sample\n'}).json()
        feed = playlist["items"][0]["channelId"]
        self.save_multi_day_epg(feed)
        dep = self.client.put("/api/v1/deployments/degraded", json={
            "playlistId": playlist["id"], "name": "Degraded", "slug": "degraded",
            "autoStreamUpdates": False, "autoEpgUpdates": True,
            "refreshIntervalHours": 12, "epgDurationDays": 3, "accessTokenEnabled": False,
        }).json()
        self.run_last_job_mapped()
        before = self.client.get("/playlists/degraded/playlist.m3u").text
        with store.database() as db:
            assert store.get(db, "deployment", dep["id"])["currentVersion"] == 1

        # Replacing a six-programme, three-day guide with one short programme
        # must retain the working release instead of publishing the regression.
        self.save_verified_epg(feed)
        self.client.post(f"/api/v1/deployments/{dep['id']}/sync-epg", json={})
        with patch("backend.jobs.refresh_schedules", return_value=[]), \
                patch("backend.schedules.mappings", side_effect=lambda value: [self.mapping_for(value)]):
            with self.assertRaisesRegex(ValueError, "Previous release retained"):
                self.run_last_job()
        with store.database() as db:
            saved = store.get(db, "deployment", dep["id"])
        self.assertEqual(saved["currentVersion"], 1)
        self.assertEqual(self.client.get("/playlists/degraded/playlist.m3u").text, before)

    def test_verified_addition_preview_add_publish_and_sync_preserve_release(self):
        playlist = self.client.post("/api/v1/import", json={"name": "Target", "text":
            '#EXTM3U\n#EXTINF:-1,Existing\nhttps://example.org/existing\n'}).json()
        existing = playlist["items"][0]
        self.save_verified_epg(existing["channelId"])
        second = self.workspace_channel("Second.us@SD", "Second")
        self.save_verified_epg(second["id"])
        third = self.workspace_channel("Third.us@SD", "Third", stream_status="unavailable")
        self.save_verified_epg(third["id"])
        duplicate = self.workspace_channel("SecondAlt.us@SD", "Second alternate")
        duplicate["sourceFeedId"] = second["id"]
        with store.database() as db:
            store.put(db, "channel", duplicate)

        dep = self.client.put("/api/v1/deployments/stable", json={
            "playlistId": playlist["id"], "name": "Stable", "slug": "stable",
            "autoStreamUpdates": False, "autoEpgUpdates": True,
            "refreshIntervalHours": 12, "epgDurationDays": 3, "accessTokenEnabled": True,
        }).json()
        self.run_last_job_mapped()
        token = {"token": dep["accessToken"]}
        before_url = f"/playlists/stable/playlist.m3u"
        before = self.client.get(before_url, params=token).text

        path = f"/api/v1/playlists/{playlist['id']}/items"
        ids = [existing["channelId"], second["id"], duplicate["id"], third["id"]]
        preview = self.mapped_post(path + "/preview", json={"channelIds": ids}).json()
        self.assertEqual(preview["selected"], 4)
        self.assertEqual(preview["existing"], 1)
        self.assertEqual(preview["repeated"], 1)
        self.assertEqual(preview["newCount"], 2)
        self.assertEqual(preview["unavailableNew"], 1)
        self.assertEqual(preview["finalCount"], 3)
        self.assertEqual(preview["newIds"], [second["id"], third["id"]])

        stale = self.mapped_post(path, json={
            "channelIds": ids, "verifiedWorkspace": True,
            "expectedPreview": {**preview, "newCount": 99},
        })
        self.assertEqual(stale.status_code, 409)
        result = self.mapped_post(path, json={
            "channelIds": ids, "verifiedWorkspace": True, "expectedPreview": preview,
        }).json()
        self.assertEqual(result["added"], 2)
        self.assertEqual(len(result["playlist"]["items"]), 3)
        self.assertEqual(result["playlist"]["items"][0]["publishedId"], existing["publishedId"])
        self.assertTrue(all(item.get("followVerifiedFeedEpg") for item in result["playlist"]["items"][1:]))
        self.assertEqual(len(result["jobs"]), 1)
        self.assertTrue(result["jobs"][0]["args"]["preserveGuide"])
        self.assertEqual(len(result["jobs"][0]["args"]["requiredEpgItems"]), 2)

        # The ordinary add path also compares feed identity, not only channel IDs.
        skipped = self.client.post(path, json={"channelIds": [duplicate["id"]]}).json()
        self.assertEqual(skipped["added"], 0)
        self.assertEqual(len(skipped["playlist"]["items"]), 3)

        self.run_last_job_mapped()
        published = self.client.get(before_url, params=token)
        self.assertEqual(published.status_code, 200)
        self.assertNotEqual(published.text, before)
        new_ids = [item["publishedId"] for item in result["playlist"]["items"][1:]]
        for published_id in new_ids:
            self.assertIn(f'tvg-id="{published_id}"', published.text)
        guide = self.client.get("/playlists/stable/guide.xml", params=token).content
        for published_id in new_ids:
            self.assertIn(f'channel="{published_id}"'.encode(), guide)
        with store.database() as db:
            current = store.get(db, "deployment", dep["id"])
            playlist_now = store.get(db, "playlist", playlist["id"])
        self.assertEqual(current["currentVersion"], 2)
        self.assertEqual(current["accessToken"], dep["accessToken"])
        self.assertEqual([item["itemId"] for item in playlist_now["items"]],
                         [item["itemId"] for item in result["playlist"]["items"]])

        # Locked item mappings survive EPG synchronization untouched.
        existing_feed = existing["channelId"]
        locked = {
            "selectedSuggestionId": schedules.identity("provider", f"key-{existing_feed}", existing_feed),
            "providerId": "provider", "providerName": "provider", "providerChannelId": f"key-{existing_feed}",
            "exactXmltvId": existing_feed, "fallbackProviderIds": [], "locked": True, "approved": True,
            "removed": False, "matchStatus": "exact_match", "identityConfidence": 100,
            "scheduleAvailable": True, "lastUpdatedAt": engine.now().isoformat(),
        }
        locked_playlist = {
            **playlist_now,
            "items": [{**playlist_now["items"][0], "epgOverride": locked}, *playlist_now["items"][1:]],
            "baseUpdatedAt": playlist_now["updatedAt"],
        }
        self.assertEqual(self.client.put(
            f"/api/v1/playlists/{playlist['id']}", json=locked_playlist).status_code, 200)
        self.run_last_job_mapped()
        with store.database() as db:
            playlist_now = store.get(db, "playlist", playlist["id"])
            current = store.get(db, "deployment", dep["id"])
        self.assertEqual(current["currentVersion"], 3)
        self.assertEqual(playlist_now["items"][0]["epgOverride"], locked)

        # EPG-only synchronization refreshes the release without changing membership.
        sync = self.client.post(f"/api/v1/playlists/{playlist['id']}/sync-epg", json={}).json()
        self.assertEqual(len(sync["jobs"]), 1)
        self.run_last_job_mapped()
        with store.database() as db:
            synced = store.get(db, "deployment", dep["id"])
            synced_playlist = store.get(db, "playlist", playlist["id"])
        self.assertEqual(synced["currentVersion"], 4)
        self.assertEqual([item["itemId"] for item in synced_playlist["items"]],
                         [item["itemId"] for item in playlist_now["items"]])
        self.assertEqual([item["publishedId"] for item in synced_playlist["items"]],
                         [item["publishedId"] for item in playlist_now["items"]])
        self.assertEqual([item["order"] for item in synced_playlist["items"]],
                         [item["order"] for item in playlist_now["items"]])
        self.assertEqual(synced_playlist["items"][0]["epgOverride"], locked)
        self.assertEqual(synced_playlist["updatedAt"], playlist_now["updatedAt"])
        self.assertEqual(synced["slug"], dep["slug"])
        self.assertEqual(synced["accessToken"], dep["accessToken"])
        published = self.client.get(before_url, params=token)
        self.assertEqual(published.status_code, 200)

        # A failed synchronization retains the last-known-good release and URL.
        self.delete_verified_epg(third["id"])
        self.client.post(f"/api/v1/playlists/{playlist['id']}/sync-epg", json={})
        with patch("backend.jobs.refresh_schedules", return_value=[]), \
                patch("backend.schedules.mappings", side_effect=lambda feed: [self.mapping_for(feed)]):
            with self.assertRaisesRegex(ValueError, "Previous release retained"):
                self.run_last_job()
        with store.database() as db:
            failed = store.get(db, "deployment", dep["id"])
        self.assertEqual(failed["currentVersion"], 4)
        self.assertEqual(self.client.get(before_url, params=token).text, published.text)

    def run_last_job(self):
        import json
        with store.database() as db:
            job = json.loads(db.execute("SELECT body FROM jobs ORDER BY created DESC LIMIT 1").fetchone()[0])
        jobs.execute(job)

    def test_failed_generation_retains_release(self):
        pl = self.client.post("/api/v1/import", json={"text":
            '#EXTM3U\n#EXTINF:-1,Example\nhttps://example.org/live\n'}).json()
        config = dict(playlistId=pl["id"], name="Test", slug="recovery", autoStreamUpdates=False,
                      autoEpgUpdates=True, refreshIntervalHours=12, epgDurationDays=3, accessTokenEnabled=False)
        self.client.put("/api/v1/deployments/test", json=config)
        self.run_last_job()
        original = self.client.get("/playlists/recovery/playlist.m3u").text
        pl["baseUpdatedAt"] = pl["updatedAt"]
        pl["items"][0]["preferredStreamId"] = "missing"
        self.client.put(f"/api/v1/playlists/{pl['id']}", json=pl)
        with self.assertRaisesRegex(ValueError, "selected stream"):
            self.run_last_job()
        self.assertEqual(self.client.get("/playlists/recovery/playlist.m3u").text, original)

    def test_locked_fallback_uses_full_identity(self):
        now = engine.now()
        feed = "Example.us@East"
        first, second = (ET.Element("channel", site_id=key) for key in ["first", "second"])
        item = {"epgOverride": {
            "locked": True, "approved": True,
            "selectedSuggestionId": schedules.identity("provider", "first", feed),
            "fallbackProviderIds": [schedules.identity("provider", "second", feed)],
        }}
        ch = make_channel(feed, "Example", [stream("https://example.org/live")])
        with patch("backend.schedules.mappings", return_value=[("provider", first), ("provider", second)]):
            with store.database() as db:
                schedules.save(db, "provider", feed, "second", document(feed, "Fallback", now))
                selected, _, _ = schedules.selected(db, ch, item, "automatic", now, now+timedelta(days=2))
                self.assertEqual(next(iter(selected.values())).findtext("title"), "Fallback")
                item["epgOverride"]["fallbackProviderIds"] = ["provider"]
                self.assertFalse(schedules.selected(db, ch, item, "automatic", now, now+timedelta(days=2))[0])


if __name__ == "__main__":
    unittest.main()
