import gzip
import http.client
import io
import json
import tempfile
import unittest
from datetime import timedelta
from pathlib import Path
from urllib.parse import urlsplit
from unittest.mock import patch
from xml.etree import ElementTree as ET

from backend import engine, jobs, network, regional_epg, schedules, store
from backend.catalog import make_channel, stream
from test_backend import TestClient


class FakeResponse:
    def __init__(self, *, status=200, chunks=(), error=None, content_length=None):
        self.status = status
        self.chunks = list(chunks)
        self.error = error
        self.content_length = content_length

    def read1(self, size):
        if self.chunks:
            return self.chunks.pop(0)
        if self.error is not None:
            error, self.error = self.error, None
            raise error
        return b""

    def getheader(self, name):
        if name == "Content-Length":
            return self.content_length
        return None


class FakeConnection:
    def __init__(self, responses):
        self.responses = responses

    def __call__(self, host, port, timeout=None):
        return self

    def request(self, *args, **kwargs):
        pass

    def getresponse(self):
        return self.responses.pop(0)

    def close(self):
        pass

    @property
    def responses(self):
        return self._responses

    @responses.setter
    def responses(self, value):
        self._responses = value


class DeploymentSlugRegressionTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        patcher = patch.object(store, "DATA", Path(self.directory.name))
        patcher.start()
        self.addCleanup(patcher.stop)
        store.initialize()
        self.client = TestClient()

    def run_last_job(self):
        import json
        with store.database() as db:
            row = db.execute("SELECT body FROM jobs ORDER BY created DESC LIMIT 1").fetchone()
        jobs.execute(json.loads(row[0]))

    def config(self, playlist, **overrides):
        return {
            "playlistId": playlist["id"], "name": "Primary", "slug": "primary",
            "autoStreamUpdates": False, "autoEpgUpdates": False,
            "refreshIntervalHours": 12, "epgDurationDays": 3,
            "accessTokenEnabled": True, **overrides,
        }

    def test_invalid_and_duplicate_slugs_are_distinct_and_do_not_replace_existing(self):
        playlist = self.client.post("/api/v1/import", json={"text":
            '#EXTM3U\n#EXTINF:-1,Example\nhttps://example.org/live\n'}).json()
        with patch.object(jobs, "refresh_schedules", return_value=[]):
            primary = self.client.put("/api/v1/deployments/primary",
                                      json=self.config(playlist)).json()
            self.run_last_job()
        with store.database() as db:
            before = store.get(db, "deployment", primary["id"])
        token = {"token": before["accessToken"]}
        url_before = self.client.get("/playlists/primary/playlist.m3u", params=token).text
        self.assertEqual(before["currentVersion"], 1)

        invalid = self.client.put("/api/v1/deployments/second", json=self.config(
            playlist, name="Second", slug="Invalid Slug!"))
        self.assertEqual(invalid.status_code, 422)
        self.assertIn("lowercase", invalid.json()["detail"])

        duplicate = self.client.put("/api/v1/deployments/second", json=self.config(
            playlist, name="Second", slug="primary"))
        self.assertEqual(duplicate.status_code, 409)
        self.assertIn("already used", duplicate.json()["detail"])
        self.assertIn("Primary", duplicate.json()["detail"])
        self.assertIn("Edit that deployment", duplicate.json()["detail"])

        with store.database() as db:
            deployments = store.collect(db, "deployment")
            after = store.get(db, "deployment", primary["id"])
        self.assertEqual(len(deployments), 1)
        self.assertEqual(after["id"], before["id"])
        self.assertEqual(after["slug"], before["slug"])
        self.assertEqual(after["accessToken"], before["accessToken"])
        self.assertEqual(after["currentVersion"], before["currentVersion"])
        self.assertEqual(self.client.get("/playlists/primary/playlist.m3u", params=token).text,
                         url_before)

    def test_editing_an_existing_deployment_keeps_identity_and_published_files(self):
        playlist = self.client.post("/api/v1/import", json={"text":
            '#EXTM3U\n#EXTINF:-1,Example\nhttps://example.org/live\n'}).json()
        with patch.object(jobs, "refresh_schedules", return_value=[]):
            created = self.client.put("/api/v1/deployments/primary",
                                      json=self.config(playlist)).json()
            self.run_last_job()
        token = {"token": created["accessToken"]}
        before = self.client.get("/playlists/primary/playlist.m3u", params=token).text

        edited = self.client.put(f"/api/v1/deployments/{created['id']}", json={
            "name": "Renamed", "slug": "different-slug", "autoEpgUpdates": True,
            "preserveLastKnownGood": False,
        })
        self.assertEqual(edited.status_code, 200)
        saved = edited.json()
        self.assertEqual(saved["id"], created["id"])
        self.assertEqual(saved["slug"], "primary")
        self.assertEqual(saved["accessToken"], created["accessToken"])
        self.assertEqual(saved["name"], "Renamed")
        self.assertFalse(saved["preserveLastKnownGood"])
        self.assertEqual(self.client.get("/playlists/primary/playlist.m3u", params=token).text,
                         before)

        with store.database() as db:
            self.assertEqual(len(store.collect(db, "deployment")), 1)

        # A different slug remains available for a genuinely additional endpoint.
        second = self.client.put("/api/v1/deployments/second", json=self.config(
            playlist, name="Second", slug="primary-2"))
        self.assertEqual(second.status_code, 200)
        self.assertEqual(second.json()["slug"], "primary-2")


class EpgRefreshRegressionTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        patcher = patch.object(store, "DATA", Path(self.directory.name))
        patcher.start()
        self.addCleanup(patcher.stop)
        store.initialize()

    def connection(self, responses):
        return patch.object(network.http.client, "HTTPConnection", FakeConnection(responses))

    def test_download_retries_an_incomplete_read(self):
        parts = urlsplit("http://example.org/guide.xml")
        responses = [
            FakeResponse(chunks=[b"partial"], error=http.client.IncompleteRead(b"", 12)),
            FakeResponse(chunks=[b"complete"]),
        ]
        with patch.object(network, "endpoint", return_value=(parts, 80, "93.184.216.34")), \
                self.connection(responses), patch.object(network, "sleep", lambda _: None):
            self.assertEqual(network.download("http://example.org/guide.xml"), b"complete")

    def test_download_file_restarts_from_zero_after_a_truncated_response(self):
        parts = urlsplit("http://example.org/guide.xml")
        responses = [
            FakeResponse(chunks=[b"partial"], error=http.client.IncompleteRead(b"", 12)),
            FakeResponse(chunks=[b"complete"]),
        ]
        output = io.BytesIO()
        with patch.object(network, "endpoint", return_value=(parts, 80, "93.184.216.34")), \
                self.connection(responses), patch.object(network, "sleep", lambda _: None):
            status, size, _ = network.download_file(
                "http://example.org/guide.xml", output, limit=1024, timeout=5)
        self.assertEqual((status, size), (200, len(b"complete")))
        self.assertEqual(output.getvalue(), b"complete")

    def test_permanent_http_error_is_not_retried(self):
        parts = urlsplit("http://example.org/guide.xml")
        responses = [FakeResponse(status=403)]
        with patch.object(network, "endpoint", return_value=(parts, 80, "93.184.216.34")), \
                self.connection(responses), patch.object(network, "sleep") as sleep:
            with self.assertRaisesRegex(network.FetchError, "HTTP 403"):
                network.download("http://example.org/guide.xml")
        sleep.assert_not_called()
        self.assertEqual(responses, [])

    def test_provider_retry_and_diagnostic_report_site_and_reason(self):
        now = engine.now()
        ch = make_channel("Example.us@SD", "Example", [stream("https://example.org/live")])
        mapping = ET.Element("channel", site_id="example-key")
        with store.database() as db:
            store.put(db, "channel", ch)
            job = jobs.enqueue(db, "epg_retrieval", "Refresh EPG", {})
        error = http.client.IncompleteRead(b"half", 20)
        with patch.object(schedules, "mappings", return_value=[("provider.test", mapping)]), \
                patch.object(schedules, "cached", return_value=({}, None)), \
                patch.object(schedules, "retrieve", side_effect=error) as retrieve, \
                patch.object(jobs.time, "sleep", lambda _: None):
            errors = jobs.refresh_schedules(job, [(ch, {})], 3, now)
        self.assertEqual(retrieve.call_count, jobs.PROVIDER_ATTEMPTS)
        self.assertEqual(len(errors), 1)
        self.assertIn("provider.test", errors[0])
        self.assertIn("IncompleteRead", errors[0])
        with store.database() as db:
            failure = store.get(db, "provider_failure", "provider.test")
        self.assertEqual(failure["count"], 1)

    def test_transient_provider_failure_recovers_on_bounded_retry(self):
        now = engine.now()
        ch = make_channel("Example.us@SD", "Example", [stream("https://example.org/live")])
        mapping = ET.Element("channel", site_id="example-key")
        feed = ch.get("sourceFeedId") or ch["id"]
        with store.database() as db:
            store.put(db, "channel", ch)
            job = jobs.enqueue(db, "epg_retrieval", "Refresh EPG", {})
        with patch.object(schedules, "mappings", return_value=[("provider.test", mapping)]), \
                patch.object(schedules, "cached", return_value=({}, None)), \
                patch.object(schedules, "retrieve",
                             side_effect=[http.client.IncompleteRead(b"half", 20), {feed: {}}]) as retrieve, \
                patch.object(jobs.time, "sleep", lambda _: None):
            errors = jobs.refresh_schedules(job, [(ch, {})], 3, now)
        self.assertEqual(retrieve.call_count, 2)
        self.assertEqual(errors, [])
        with store.database() as db:
            self.assertIsNone(store.get(db, "provider_failure", "provider.test"))

    def guide_payload(self, feed, start, hours=72):
        root = ET.Element("tv")
        ET.SubElement(root, "channel", id=feed)
        begin = start.replace(minute=0, second=0, microsecond=0)
        for offset in range(hours):
            begins = begin + timedelta(hours=offset)
            programme = ET.SubElement(
                root, "programme", channel=feed,
                start=begins.strftime("%Y%m%d%H%M%S %z"),
                stop=(begins + timedelta(hours=1)).strftime("%Y%m%d%H%M%S %z"))
            ET.SubElement(programme, "title").text = f"{feed} programme {offset}"
        return ET.tostring(root)

    def mapping_for(self, sites):
        return lambda feed: [(sites[feed], ET.Element("channel", site_id=f"key-{feed}"))]

    def cache_guide(self, site, feed, start, age_hours=3):
        payload = self.guide_payload(feed, start)
        with store.database() as db:
            schedules.save(db, site, feed, f"key-{feed}", payload)
            db.execute("UPDATE schedules SET fetched=? WHERE id=?", (
                (start - timedelta(hours=age_hours)).isoformat(),
                schedules.identity(site, f"key-{feed}", feed)))
        return payload

    def fake_retrieve(self, available):
        def retrieve(site, group, start, days, cancelled=None):
            result = {}
            for feed, row in group.items():
                if feed not in available.get(site, set()):
                    continue
                payload = self.guide_payload(feed, start)
                with store.database() as db:
                    schedules.save(db, site, feed, row.get("site_id"), payload)
                result[feed] = engine.read_programmes(
                    payload, {feed}, start, schedules.window(start, days))[feed]
            return result
        return retrieve

    def test_partial_provider_response_logs_missing_feed_and_keeps_cache(self):
        start = engine.now()
        feeds = {"FlakyA.us@SD": "partial", "FlakyB.us@SD": "partial",
                 "Healthy.us@SD": "healthy"}
        channels = {feed: make_channel(feed, feed, [stream(f"https://example.org/{feed}")])
                    for feed in feeds}
        self.cache_guide("partial", "FlakyB.us@SD", start)
        job = None
        with store.database() as db:
            for ch in channels.values():
                store.put(db, "channel", ch)
            job = jobs.enqueue(db, "epg_retrieval", "Refresh EPG", {})
        pairs = [(ch, {}) for ch in channels.values()]
        with patch.object(schedules, "mappings", side_effect=self.mapping_for(feeds)), \
                patch.object(schedules, "retrieve",
                             side_effect=self.fake_retrieve({
                                 "partial": {"FlakyA.us@SD"},
                                 "healthy": {"Healthy.us@SD"}})) as retrieve:
            errors = jobs.refresh_schedules(job, pairs, 3, start)
        self.assertEqual(len(errors), 1)
        self.assertIn("partial", errors[0])
        self.assertIn("FlakyB.us@SD", errors[0])
        self.assertIn("no usable programmes", errors[0])
        self.assertIn("cached guide retained for FlakyB.us@SD", errors[0])
        self.assertEqual(retrieve.call_count, 2)
        with store.database() as db:
            cached, _ = schedules.cached(db, "partial", "FlakyB.us@SD", "key-FlakyB.us@SD",
                                         start, schedules.window(start, 3))
            self.assertTrue(cached)
            self.assertIsNone(store.get(db, "provider_failure", "partial"))
            self.assertIsNotNone(db.execute(
                "SELECT 1 FROM schedules WHERE id=?",
                (schedules.identity("healthy", "key-Healthy.us@SD", "Healthy.us@SD"),)).fetchone())

    def test_failed_provider_uses_cached_window_and_publishes_mixed_guides(self):
        start = engine.now()
        feeds = {"Cached.us@SD": "flaky", "FreshA.us@SD": "healthy", "FreshB.us@SD": "healthy"}
        channels = {feed: make_channel(feed, feed, [stream(f"https://example.org/{feed}")])
                    for feed in feeds}
        self.cache_guide("flaky", "Cached.us@SD", start)
        playlist = dict(id="mixed", updatedAt=start.isoformat(), items=[
            dict(itemId=f"item-{index}", channelId=feed, order=index, publishedId=f"pub-{feed}")
            for index, feed in enumerate(feeds)])
        deployment = dict(id="mixed-dep", playlistId="mixed", slug="mixed", status="active",
                          currentVersion=1, versions=[], accessTokenEnabled=False,
                          epgDurationDays=3, refreshIntervalHours=12, autoFailover=False)
        with store.database() as db:
            for ch in channels.values():
                store.put(db, "channel", ch)
            store.put(db, "playlist", playlist)
            store.put(db, "deployment", deployment)
            db.execute("INSERT INTO releases VALUES (?,?,?,?,?)", (
                "mixed-dep", 1, "", b"", json.dumps({"coverage": {
                    "covered": 3, "allDates": 3, "programmes": 300}})))
            job = jobs.enqueue(db, "deployment_refresh", "Mixed refresh", {"id": "mixed-dep"})

        def retrieve(site, group, start_arg, days, cancelled=None):
            if site == "flaky":
                raise engine.ProviderUnavailable("six network failures without any programmes")
            return self.fake_retrieve({"healthy": {"FreshA.us@SD", "FreshB.us@SD"}})(
                site, group, start_arg, days, cancelled)

        pairs = [(channels[item["channelId"]], item) for item in playlist["items"]]
        with patch.object(schedules, "mappings", side_effect=self.mapping_for(feeds)), \
                patch.object(schedules, "retrieve", side_effect=retrieve), \
                patch.object(jobs.time, "sleep", lambda _: None):
            errors = jobs.refresh_schedules(job, pairs, 3, start)
            result = jobs.publish(job, deployment, playlist, pairs, start, errors)

        self.assertIn("Published version 2", result)
        self.assertTrue(any("flaky" in error and "Cached.us@SD" in error for error in errors))
        with store.database() as db:
            saved = store.get(db, "deployment", "mixed-dep")
            release = db.execute("SELECT health,guide FROM releases WHERE deployment=? AND version=?",
                                 ("mixed-dep", 2)).fetchone()
        self.assertEqual(saved["currentVersion"], 2)
        health = json.loads(release["health"])
        self.assertEqual(health["coverage"]["covered"], 3)
        self.assertTrue(any("flaky" in failure for failure in health["providerFailures"]))
        guide = schedules.unpack(release["guide"]).decode()
        for item in playlist["items"]:
            self.assertIn(f'channel="{item["publishedId"]}"', guide)
        self.assertIn("Cached.us@SD programme", guide)

    def test_release_guard_allows_small_provider_gap_but_not_material_loss(self):
        previous = {"channels": 10, "covered": 10, "allDates": 10, "programmes": 1000}
        self.assertFalse(jobs.release_degraded(
            previous, {"channels": 10, "covered": 9, "allDates": 10, "programmes": 950}))
        self.assertTrue(jobs.release_degraded(
            previous, {"channels": 10, "covered": 7, "allDates": 10, "programmes": 950}))
        self.assertTrue(jobs.release_degraded(
            previous, {"channels": 10, "covered": 10, "allDates": 7, "programmes": 1000}))
        self.assertTrue(jobs.release_degraded(
            previous, {"channels": 10, "covered": 10, "allDates": 10, "programmes": 490}))
        self.assertTrue(jobs.release_degraded(
            previous, {"channels": 10, "covered": 0, "allDates": 0, "programmes": 0}))
        self.assertFalse(jobs.release_degraded(
            previous, {"channels": 5, "covered": 5, "allDates": 5, "programmes": 500}))
        self.assertFalse(jobs.release_degraded(
            previous, {"channels": 15, "covered": 10, "allDates": 10, "programmes": 1000}))

    def test_distro_and_slow_site_request_timeouts(self):
        start = engine.now()
        batch = {"Feed.us@SD": ET.Element("channel", site_id="1")}
        with patch.object(engine, "grab_compatible_guide", return_value=b"<tv/>") as grab, \
                patch.object(engine, "read_programmes", return_value={}):
            schedules.retrieve("distro.tv", batch, start, 3)
            self.assertEqual(grab.call_args.kwargs["request_timeout"], 60000)
            schedules.retrieve("example.org", batch, start, 3)
            self.assertEqual(grab.call_args.kwargs["request_timeout"], 15000)

    def test_epgshare_mapping_uses_upstream_las_estrellas_id_and_drops_dead_rows(self):
        now = engine.now()
        key = "Canal.2.de.México.(Canal.Las.Estrellas.-.XEW).mx"
        root = ET.Element("tv")
        ET.SubElement(root, "channel", id=key)
        programme = ET.SubElement(
            root, "programme", channel=key,
            start=(now - timedelta(minutes=5)).strftime("%Y%m%d%H%M%S %z"),
            stop=(now + timedelta(hours=2)).strftime("%Y%m%d%H%M%S %z"))
        ET.SubElement(programme, "title").text = "Las Estrellas"
        mapping = ET.Element("channel", site_id=key)
        payload = regional_epg.grab(
            "epgshare-mx1", {"LasEstrellas.mx@SD": mapping},
            lambda url, limit: gzip.compress(ET.tostring(root)), now)
        programmes = ET.fromstring(payload).findall("programme")
        self.assertEqual([entry.get("channel") for entry in programmes], ["LasEstrellas.mx@SD"])
        source = regional_epg.SOURCES["epgshare-mx1"][1]
        self.assertNotIn("Azteca7.mx@SD", source)
        self.assertNotIn("AztecaUno.mx@Plus1", source)

    def test_failed_refresh_backoff_uses_provider_retry_time(self):
        now = engine.now()
        retry = now + timedelta(hours=2)
        deployment = dict(id="dep", playlistId="playlist", slug="dep", status="active",
                          refreshIntervalHours=12, epgDurationDays=3, versions=[],
                          currentVersion=0, accessTokenEnabled=False)
        with store.database() as db:
            store.put(db, "deployment", deployment)
            store.put(db, "provider_failure", dict(id="provider.test", count=2,
                                                   retry=retry.isoformat()))
            self.assertEqual(jobs.provider_retry_at(db, now), retry)
            jobs.deployment_failure_backoff(db, {"type": "deployment_refresh", "relatedId": "dep"})
            saved = store.get(db, "deployment", "dep")
        self.assertEqual(saved["status"], "error")
        self.assertEqual(saved["nextScheduledRefreshAt"], retry.isoformat())

    def test_backoff_without_provider_failure_uses_short_retry(self):
        now = engine.now()
        with store.database() as db:
            self.assertEqual(jobs.provider_retry_at(db, now), now + timedelta(minutes=30))


if __name__ == "__main__":
    unittest.main()
