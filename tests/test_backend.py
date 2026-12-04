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

from backend import engine, jobs, schedules, store
from backend.api import app
from backend.catalog import make_channel, stream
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
