import asyncio
import base64
import gzip
import os
import re
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch
from xml.etree import ElementTree as ET

from defusedxml.common import EntitiesForbidden
from httpx import ASGITransport, AsyncClient

from backend import cancellation, engine, jobs, schedules, store
from backend.api import app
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


def catalog_channel(feed, name, channel_country="US", feed_country="US", international=False):
    country = {"code": channel_country, "name": {"US": "USA", "MX": "Mexico", "NL": "Netherlands"}.get(
        channel_country, channel_country), "flag": ""}
    feed_info = {} if not feed_country else {
        "code": feed_country, "name": {"US": "USA", "MX": "Mexico", "NL": "Netherlands"}.get(
            feed_country, feed_country), "flag": ""}
    ch = make_channel(feed, name, [stream(f"https://example.org/{feed}")], country=country,
                      feed="SD", feedCountry=feed_info, feedCountryCodes=[feed_country] if feed_country else [],
                      feedInternational=international)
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

    def test_starter_and_import_metadata(self):
        starter = self.client.post("/api/v1/import", json={"starter": True}).json()
        self.assertEqual(starter["name"], "XLab USA & Mexico")
        self.assertEqual(len(starter["items"]), 84)
        source_ids = re.findall(r'tvg-id="([^"]+)"', (ASSETS/"XLab-USA-Mexico-Tampa.m3u").read_text())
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

    def add_catalog(self, ch):
        with store.database() as db:
            db.execute("INSERT OR REPLACE INTO catalog "
                       "(id,country,name,feed_countries,feed_international,body) VALUES (?,?,?,?,?,?)", (
                ch["id"], ch["countryCode"], ch["name"],
                ",".join(ch["feed"].get("countryCodes", [])),
                int(ch["feed"].get("isInternational", False)), __import__("json").dumps(ch)))
        return ch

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
        self.assertEqual(widened["total"], 4)
        self.assertIn("RegionOnly.us@SD", {ch["id"] for ch in widened["channels"]})
        self.assertIn("24Kitchen.us@Netherlands", {ch["id"] for ch in widened["channels"]})
        self.assertEqual(self.client.get("/api/v1/catalog/ids", params={
            "countries": "US,MX"}).json()["ids"], ["Azteca7.mx@Coahuila", "Fox.us@East"])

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
            store.put(db, "settings", {"refreshed": store.timestamp(), "schemaVersion": 3}, "catalog")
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
