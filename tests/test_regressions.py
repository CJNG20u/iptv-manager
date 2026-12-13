import http.client
import io
import tempfile
import unittest
from datetime import timedelta
from pathlib import Path
from urllib.parse import urlsplit
from unittest.mock import patch
from xml.etree import ElementTree as ET

from backend import engine, jobs, network, schedules, store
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
