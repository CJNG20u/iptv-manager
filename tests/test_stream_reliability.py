import asyncio
import gzip
import json
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch
from xml.etree import ElementTree as ET

from httpx import ASGITransport, AsyncClient

from backend import engine, jobs, reliability, schedules, store
from backend.api import app
from backend.catalog import make_channel, stream
from backend.probe import probe


def guide(feed, title, start):
    root = ET.Element("tv")
    ET.SubElement(root, "channel", id=feed)
    programme = ET.SubElement(root, "programme", channel=feed,
                              start=(start - timedelta(minutes=5)).strftime("%Y%m%d%H%M%S %z"),
                              stop=(start + timedelta(hours=4)).strftime("%Y%m%d%H%M%S %z"))
    ET.SubElement(programme, "title").text = title
    return ET.tostring(root)


def source(url, status="not_tested", checked=None, next_at=None):
    value = stream(url)
    value["status"] = status
    if checked:
        value["lastCheckedAt"] = checked
        value["checkedAt"] = checked
    if next_at:
        value["nextValidationAt"] = next_at
    if status == "verified":
        value.setdefault("successCount", 3)
        value.setdefault("reliabilityScore", 92)
    if status in reliability.FAILED_STATUSES:
        value.setdefault("failureCount", 1)
        value.setdefault("reliabilityScore", 20)
    return value


def channel(feed, sources, selected=0, **metadata):
    ch = make_channel(feed, metadata.get("name", feed), sources,
                      country={"code": metadata.get("country", "US"), "name": "USA"},
                      feedCountry={"code": metadata.get("country", "US"), "name": "USA"},
                      feedCountryCodes=[metadata.get("country", "US")])
    ch["selectedStreamId"] = sources[selected]["id"] if sources else ""
    ch["streamStatus"] = sources[selected]["status"] if sources else "not_tested"
    return ch


class Client:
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


class ReliabilityUnitTests(unittest.TestCase):
    def test_success_failure_latency_and_adaptive_cadence_are_bounded(self):
        now = datetime(2026, 1, 1, tzinfo=timezone.utc)
        working = {}
        for _ in range(3):
            reliability.record_result(working, {"checkedAt": now.isoformat(), "status": "verified",
                                                "latencyMs": 350}, now=now)
        self.assertEqual(working["successCount"], 3)
        self.assertEqual(working["failureCount"], 0)
        self.assertEqual(working["consecutiveFailures"], 0)
        self.assertEqual(working["lastCheckedAt"], now.isoformat())
        self.assertGreaterEqual(working["reliabilityScore"], 80)
        self.assertEqual(working["validationIntervalHours"], 24)
        self.assertTrue(reliability.is_fresh(working, now + timedelta(hours=23)))
        self.assertTrue(reliability.is_due(working, now + timedelta(hours=25)))

        failing = {}
        intervals = []
        for index in range(5):
            moment = now + timedelta(hours=index)
            reliability.record_result(failing, {"checkedAt": moment.isoformat(),
                                                "status": "unavailable"}, now=moment)
            intervals.append(failing["validationIntervalHours"])
        self.assertEqual(failing["failureCount"], 5)
        self.assertEqual(failing["consecutiveFailures"], 5)
        self.assertEqual(intervals, sorted(intervals))
        self.assertLessEqual(max(intervals), 24)
        self.assertGreaterEqual(min(intervals), 0.25)
        self.assertGreaterEqual(failing["reliabilityScore"], 0)
        self.assertLessEqual(failing["reliabilityScore"], 100)

        unstable = source("https://example.org/unstable.m3u8", status="verified",
                          checked=now.isoformat())
        unstable.update(successCount=2, failureCount=2, consecutiveFailures=0,
                        reliabilityScore=70)
        self.assertTrue(reliability.is_unstable(unstable))
        self.assertEqual(reliability.interval_hours(unstable), 6)


class StreamApiTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        patcher = patch.object(store, "DATA", Path(self.directory.name))
        patcher.start()
        self.addCleanup(patcher.stop)
        store.initialize()
        self.client = Client()

    def save_channel(self, ch):
        with store.database() as db:
            store.put(db, "channel", ch)
        return ch

    def add_catalog(self, ch):
        with store.database() as db:
            db.execute("INSERT OR REPLACE INTO catalog "
                       "(id,country,name,feed_countries,feed_international,epg_mapped,body) "
                       "VALUES (?,?,?,?,?,?,?)", (
                           ch["id"], ch["countryCode"], ch["name"],
                           ",".join(ch["feed"].get("countryCodes", [])), 0, 1,
                           json.dumps(ch)))
            store.index_catalog_row(db, ch)
        return ch

    def mapping(self, feed):
        return ("provider", ET.Element("channel", site_id=f"key-{feed}"))

    def save_epg(self, feed, title="Preserved programme"):
        with store.database() as db:
            schedules.save(db, "provider", feed, f"key-{feed}", guide(feed, title, engine.now()))

    def save_playlist(self, playlist_id="list", items=()):
        playlist = {"id": playlist_id, "name": playlist_id, "description": "", "slug": playlist_id,
                    "items": list(items), "folders": [], "createdAt": store.timestamp(),
                    "updatedAt": store.timestamp(), "provenance": "verified_backend"}
        with store.database() as db:
            store.put(db, "playlist", playlist)
        return playlist

    def save_deployment(self, **overrides):
        value = {"id": "dep", "playlistId": "list", "name": "Deployment", "slug": "deployed",
                 "autoStreamUpdates": False, "autoEpgUpdates": False, "autoFailover": False,
                 "refreshIntervalHours": 12, "epgDurationDays": 3, "preserveLastKnownGood": True,
                 "accessTokenEnabled": False, "accessToken": "token", "status": "active",
                 "channelCount": 0, "workingStreams": 0, "epgCoveragePct": 0,
                 "lastRefreshedAt": "", "nextScheduledRefreshAt": engine.now().isoformat(),
                 "createdAt": store.timestamp(), "updatedAt": store.timestamp(),
                 "currentVersion": 0, "versions": [], "provenance": "verified_backend"}
        value.update(overrides)
        with store.database() as db:
            store.put(db, "deployment", value)
        return value

    def run_last_job(self):
        with store.database() as db:
            job = json.loads(db.execute(
                "SELECT body FROM jobs ORDER BY created DESC LIMIT 1").fetchone()[0])
        return jobs.execute(job)

    def release(self):
        with store.database() as db:
            departure = store.get(db, "deployment", "dep")
            row = db.execute("SELECT m3u FROM releases WHERE deployment=? AND version=?",
                             ("dep", departure["currentVersion"])).fetchone()
        return row[0] if row else ""

    def test_scheduling_only_touches_workspace_channel_documents(self):
        due = source("https://example.org/due.m3u8", status="verified",
                     checked=(engine.now() - timedelta(days=2)).isoformat(),
                     next_at=(engine.now() - timedelta(hours=1)).isoformat())
        future = source("https://example.org/future.m3u8", status="verified",
                        checked=engine.now().isoformat(),
                        next_at=(engine.now() + timedelta(hours=20)).isoformat())
        self.save_channel(channel("Due.us@SD", [due]))
        self.save_channel(channel("Future.us@SD", [future]))
        self.add_catalog(channel("CatalogOnly.us@SD", [stream("https://example.org/catalog.m3u8")]))
        with store.database() as db:
            store.put(db, "settings", {"refreshed": store.timestamp(), "schemaVersion": 4,
                                       "countries": [], "categories": [], "languages": [],
                                       "regions": []}, "catalog")
            ids = jobs.due_stream_channel_ids(db, limit=10)
            self.assertEqual(ids, ["Due.us@SD"])
            jobs.schedule(db)
            jobs.schedule(db)
            count = db.execute("SELECT COUNT(*) FROM jobs WHERE "
                               "json_extract(body,'$.type')='stream_revalidation'").fetchone()[0]
        self.assertEqual(count, 1)

    def test_restart_recovery_requeues_running_revalidation_without_duplicates(self):
        self.save_channel(channel("Recover.us@SD", [source(
            "https://example.org/one.m3u8", status="verified",
            checked=(engine.now() - timedelta(days=2)).isoformat(),
            next_at=(engine.now() - timedelta(hours=1)).isoformat())]))
        with store.database() as db:
            job = jobs.enqueue(db, "stream_revalidation", "Revalidate due streams",
                               {"due": True})
            jobs.update(db, job, status="running")
        with store.database() as db:
            self.assertEqual(jobs.recover_interrupted(db), 1)
            recovered = json.loads(db.execute(
                "SELECT body FROM jobs WHERE id=?", (job["id"],)).fetchone()[0])
            self.assertEqual(recovered["status"], "queued")
            self.assertEqual(recovered["detail"], "Recovered after restart")
            store.put(db, "settings", {"refreshed": store.timestamp(), "schemaVersion": 4,
                                       "countries": [], "categories": [], "languages": [],
                                       "regions": []}, "catalog")
            jobs.schedule(db)
            count = db.execute("SELECT COUNT(*) FROM jobs WHERE "
                               "json_extract(body,'$.type')='stream_revalidation'").fetchone()[0]
        self.assertEqual(count, 1)

    def test_deployed_failover_is_opt_in_and_preserves_epg(self):
        feed = "Failover.us@SD"
        primary = source("https://example.org/primary.m3u8", status="unavailable")
        alternative = source("https://example.org/alternative.m3u8", status="verified")
        ch = channel(feed, [primary, alternative])
        ch["epgOverride"] = {"providerId": "provider", "providerChannelId": f"key-{feed}",
                             "exactXmltvId": feed,
                             "selectedSuggestionId": schedules.identity("provider", f"key-{feed}", feed),
                             "approved": True, "locked": True}
        self.save_channel(ch)
        self.save_playlist(items=[{"itemId": "item", "channelId": feed, "order": 0,
                                   "publishedId": feed}])
        self.save_deployment()
        self.save_epg(feed, "Guide survives failover")
        with patch("backend.jobs.schedules.mappings", side_effect=lambda value: [self.mapping(value)]):
            job = None
            with store.database() as db:
                job = jobs.enqueue(db, "deployment_refresh", "Publish", {"id": "dep", "scheduled": True})
            jobs.execute(job)
            deployed = self.release()
            self.assertIn(primary["url"], deployed)
            self.assertNotIn(alternative["url"], deployed)

            with store.database() as db:
                departure = store.get(db, "deployment", "dep")
                departure["autoFailover"] = True
                store.put(db, "deployment", departure)
                job = jobs.enqueue(db, "deployment_refresh", "Publish", {"id": "dep", "scheduled": True})
            jobs.execute(job)
            failed_over = self.release()
            self.assertIn(alternative["url"], failed_over)
            self.assertNotIn(primary["url"], failed_over)
            with store.database() as db:
                stored = store.channel(db, feed)
                schedule = db.execute("SELECT guide FROM schedules WHERE id=?",
                                      (schedules.identity("provider", f"key-{feed}", feed),)).fetchone()
            self.assertEqual(stored["epgOverride"]["providerId"], "provider")
            self.assertIsNotNone(schedule)
            self.assertIn("Guide survives failover".encode(),
                          gzip.decompress(schedule[0]))

    def test_stale_stream_is_revalidated_before_playlist_add(self):
        feed = "Stale.us@SD"
        old = engine.now() - timedelta(days=3)
        primary = source("https://example.org/stale-primary.m3u8", status="verified",
                         checked=old.isoformat(),
                         next_at=(engine.now() - timedelta(hours=1)).isoformat())
        alternative = source("https://example.org/fresh-alternative.m3u8")
        ch = channel(feed, [primary, alternative])
        ch["epgOverride"] = {"providerId": "provider", "providerChannelId": f"key-{feed}",
                             "exactXmltvId": feed,
                             "selectedSuggestionId": schedules.identity("provider", f"key-{feed}", feed),
                             "approved": True, "locked": True}
        self.save_channel(ch)
        self.save_playlist()
        self.save_epg(feed)
        with patch("backend.api.probe", side_effect=lambda value, timeout=8: {
                "checkedAt": engine.now().isoformat(),
                "status": "verified" if "fresh-alternative" in value["url"] else "unavailable",
                "latencyMs": 40}):
            with patch("backend.jobs.schedules.mappings", side_effect=lambda value: [self.mapping(value)]):
                preview = self.client.post("/api/v1/playlists/list/items/preview",
                                           json={"channelIds": [feed]}).json()
                self.assertEqual(preview["newIds"], [feed])
                result = self.client.post("/api/v1/playlists/list/items", json={
                    "channelIds": [feed], "verifiedWorkspace": True,
                    "expectedPreview": preview}).json()
        self.assertEqual(result["added"], 1)
        self.assertEqual(result["playlist"]["items"][0]["preferredStreamId"], alternative["id"])
        with store.database() as db:
            stored = store.channel(db, feed)
        self.assertEqual(stored["epgOverride"], ch.get("epgOverride"))
        self.assertEqual(stored["bestStreamId"], alternative["id"])

    def test_stale_stream_is_revalidated_when_creating_a_playlist(self):
        feed = "CreateStale.us@SD"
        old = engine.now() - timedelta(days=3)
        primary = source("https://example.org/create-stale.m3u8", status="verified",
                         checked=old.isoformat(),
                         next_at=(engine.now() - timedelta(hours=1)).isoformat())
        alternative = source("https://example.org/create-fresh.m3u8")
        self.save_channel(channel(feed, [primary, alternative]))
        with patch("backend.api.probe", side_effect=lambda value, timeout=8: {
                "checkedAt": engine.now().isoformat(),
                "status": "verified" if "create-fresh" in value["url"] else "unavailable"}):
            response = self.client.put("/api/v1/playlists/new-list", json={
                "id": "new-list", "name": "New list", "description": "", "slug": "new-list",
                "items": [{"itemId": "item", "channelId": feed, "order": 0}],
                "folders": [], "createdAt": store.timestamp(), "updatedAt": store.timestamp(),
                "provenance": "verified_backend"})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["items"][0]["preferredStreamId"], alternative["id"])

    def test_stale_stream_without_alternative_blocks_verified_add(self):
        feed = "Broken.us@SD"
        old = engine.now() - timedelta(days=3)
        ch = channel(feed, [source("https://example.org/broken.m3u8", status="verified",
                                   checked=old.isoformat(),
                                   next_at=(engine.now() - timedelta(hours=1)).isoformat())])
        self.save_channel(ch)
        self.save_playlist()
        self.save_epg(feed)
        with patch("backend.api.probe", return_value={
                "checkedAt": engine.now().isoformat(), "status": "unavailable"}):
            with patch("backend.jobs.schedules.mappings", side_effect=lambda value: [self.mapping(value)]):
                response = self.client.post("/api/v1/playlists/list/items/preview",
                                            json={"channelIds": [feed]})
        self.assertEqual(response.status_code, 409)
        with store.database() as db:
            playlist = store.get(db, "playlist", "list")
        self.assertEqual(playlist["items"], [])

    def test_multi_country_discovery_and_duplicate_prevention(self):
        us = self.add_catalog(channel("USOne.us@SD", [stream("https://example.org/us.m3u8")]))
        mx = self.add_catalog(channel("MXOne.mx@SD", [stream("https://example.org/mx.m3u8")],
                                      country="MX"))
        preview = self.client.post("/api/v1/discovery/preview", json={
            "type": "find_working_channels",
            "filters": {"countries": ["US", "MX"], "category": "All"},
            "batchSize": 25}).json()
        self.assertEqual(preview["total"], 2)
        self.assertEqual(preview["withStreams"], 2)
        self.assertEqual(preview["eligible"], 2)

        self.save_playlist()
        duplicate = channel("USOneAlt.us@SD", [stream("https://example.org/us-alt.m3u8")])
        duplicate["sourceFeedId"] = us["id"]
        self.save_channel(duplicate)
        first = self.client.post("/api/v1/playlists/list/items", json={"channelIds": [us["id"]]}).json()
        second = self.client.post("/api/v1/playlists/list/items",
                                  json={"channelIds": [us["id"], duplicate["id"]]}).json()
        self.assertEqual(first["added"], 1)
        self.assertEqual(second["added"], 0)
        self.assertEqual(len(second["playlist"]["items"]), 1)


if __name__ == "__main__":
    unittest.main()
