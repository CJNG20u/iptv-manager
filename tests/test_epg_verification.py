import json
import tempfile
import unittest
from datetime import timedelta
from pathlib import Path
from unittest.mock import patch
from xml.etree import ElementTree as ET
from zoneinfo import ZoneInfo

from backend import engine, epg_verification, jobs, schedules, store
from backend.cancellation import JobCancelled
from backend.catalog import make_channel, stream
from test_backend import TestClient, document, timeline


class EpgVerificationTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        patcher = patch.object(store, "DATA", Path(self.directory.name))
        patcher.start()
        self.addCleanup(patcher.stop)
        store.initialize()

    def channel(self, feed, name, country="US", language="English"):
        return make_channel(feed, name, [stream(f"https://example.org/{feed}")],
                            country={"code": country, "name": country},
                            feedCountry={"code": country, "name": country},
                            language=language, feed="SD")

    def mapping(self, site, key, name, language="en"):
        row = ET.Element("channel", site_id=key, lang=language)
        row.text = name
        return site, row

    def save(self, site, feed, key, payload):
        with store.database() as db:
            schedules.save(db, site, feed, key, payload)

    def assess(self, ch, start, provider, key, payload, mappings, config=None, days=3):
        feed = ch.get("sourceFeedId") or ch["id"]
        self.save(provider, feed, key, payload)
        with store.database() as db:
            schedule = engine.read_programmes(
                payload, {feed}, start,
                schedules.window(start, days)).get(feed, {})
            with patch.object(schedules, "mappings", return_value=mappings):
                return epg_verification.assess(
                    db, ch, start, provider, key, schedule, engine.now().isoformat(),
                    config or {}, days=days)

    def test_exact_id_with_independent_agreement_is_high_confidence(self):
        start = engine.now()
        feed = "Example.us@SD"
        ch = self.channel(feed, "Example News")
        base = start - timedelta(minutes=10)
        primary = timeline(feed, [
            (f"Morning News {index}", base + timedelta(hours=index),
             base + timedelta(hours=index + 1)) for index in range(3)])
        secondary = timeline(feed, [
            *[(f"Morning News {index}", base + timedelta(hours=index),
               base + timedelta(hours=index + 1)) for index in range(3)],
            ("Extra Programme", base + timedelta(hours=3), base + timedelta(hours=4)),
        ])
        self.save("beta", feed, "beta-key", secondary)
        result = self.assess(
            ch, start, "alpha", feed, primary,
            [self.mapping("alpha", feed, "Example News"),
             self.mapping("beta", "beta-key", "Example News")])
        self.assertEqual(result["epgConfidence"], "high")
        self.assertFalse(result["epgPotentialMismatch"])
        self.assertEqual(result["epgAgreement"], "agreed")
        self.assertIn("independent_agree", [item["code"] for item in result["epgConfidenceEvidence"]])

    def test_exact_id_with_conflicting_metadata_is_flagged(self):
        start = engine.now()
        feed = "Wrong.mx@SD"
        ch = self.channel(feed, "Correct Channel", "MX", "Spanish")
        result = self.assess(
            ch, start, "alpha", feed, document(feed, "Different Show", start),
            [self.mapping("alpha", feed, "Totally Different Network", "en")])
        warnings = {item["code"] for item in result["epgMismatchWarnings"]}
        self.assertTrue(result["epgPotentialMismatch"])
        self.assertIn("name_conflict", warnings)
        self.assertIn("exact_id_metadata", warnings)
        self.assertIn("language_mismatch", warnings)
        self.assertNotEqual(result["epgConfidence"], "high")

    def test_cross_border_warning_is_downgraded_by_schedule_agreement(self):
        start = engine.now()
        feed = "Border.mx@SD"
        ch = self.channel(feed, "Border Channel", "MX", "Spanish")
        base = start - timedelta(minutes=10)
        primary = timeline(feed, [
            (f"Shared Show {index}", base + timedelta(hours=index),
             base + timedelta(hours=index + 1)) for index in range(3)])
        secondary = timeline(feed, [
            *[(f"Shared Show {index}", base + timedelta(hours=index),
               base + timedelta(hours=index + 1)) for index in range(3)],
            ("Second Show", base + timedelta(hours=3), base + timedelta(hours=4)),
        ])
        self.save("beta", feed, "mx-key", secondary)
        result = self.assess(
            ch, start, "alpha", "Guide.us@SD", primary,
            [self.mapping("alpha", "Guide.us@SD", "Border Channel", "es"),
             self.mapping("beta", "mx-key", "Border Channel", "es")])
        country = next(item for item in result["epgMismatchWarnings"]
                       if item["code"] == "country_mismatch")
        self.assertEqual(country["severity"], "info")
        self.assertFalse(result["epgPotentialMismatch"])
        self.assertEqual(result["epgAgreement"], "agreed")

    def test_similar_names_alone_do_not_create_high_confidence(self):
        start = engine.now()
        feed = "NewsOne.us@SD"
        ch = self.channel(feed, "News One")
        result = self.assess(
            ch, start, "alpha", "NewsOnePlus.us@SD",
            document(feed, "News Show", start),
            [self.mapping("alpha", "NewsOnePlus.us@SD", "News One Plus")])
        self.assertIn(result["epgConfidence"], {"medium", "low"})
        self.assertNotEqual(result["epgConfidence"], "high")
        self.assertIn("name_good", [item["code"] for item in result["epgConfidenceEvidence"]])

    def test_east_west_variant_conflict_is_flagged(self):
        start = engine.now()
        feed = "Network.us@East"
        ch = self.channel(feed, "Network East")
        result = self.assess(
            ch, start, "alpha", "Network.us@West",
            document(feed, "East Show", start),
            [self.mapping("alpha", "Network.us@West", "Network West")])
        codes = {item["code"] for item in result["epgMismatchWarnings"]}
        self.assertIn("variant_mismatch", codes)
        self.assertTrue(result["epgPotentialMismatch"])

    def test_timezone_offsets_and_dst_compare_in_utc(self):
        start = engine.now()
        feed = "Zone.us@SD"
        ch = self.channel(feed, "Zone Channel")
        base = start - timedelta(minutes=10)
        primary = timeline(feed, [
            (f"Zone Show {index}", base + timedelta(hours=index),
             base + timedelta(hours=index + 1)) for index in range(3)])
        eastern = base.astimezone(ZoneInfo("America/New_York"))
        secondary = timeline(feed, [
            *[(f"Zone Show {index}", eastern + timedelta(hours=index),
               eastern + timedelta(hours=index + 1)) for index in range(3)],
            ("Zone Extra", eastern + timedelta(hours=3), eastern + timedelta(hours=4)),
        ])
        self.save("beta", feed, "zone-key", secondary)
        result = self.assess(
            ch, start, "alpha", feed, primary,
            [self.mapping("alpha", feed, "Zone Channel"),
             self.mapping("beta", "zone-key", "Zone Channel")])
        self.assertEqual(result["epgAgreement"], "agreed")
        self.assertIn("independent_agree", [item["code"] for item in result["epgConfidenceEvidence"]])

    def test_conflicting_providers_and_duplicate_upstream_data(self):
        start = engine.now()
        feed = "Conflict.us@SD"
        ch = self.channel(feed, "Conflict Channel")
        base = start - timedelta(minutes=10)
        primary = timeline(feed, [
            (f"Alpha Show {index}", base + timedelta(hours=index),
             base + timedelta(hours=index + 1)) for index in range(3)])
        conflicting = timeline(feed, [
            (f"Beta Show {index}", base + timedelta(hours=index),
             base + timedelta(hours=index + 1)) for index in range(3)])
        self.save("beta", feed, "beta-key", conflicting)
        self.save("copy", feed, "copy-key", primary)
        result = self.assess(
            ch, start, "alpha", feed, primary,
            [self.mapping("alpha", feed, "Conflict Channel"),
             self.mapping("beta", "beta-key", "Conflict Channel"),
             self.mapping("copy", "copy-key", "Conflict Channel")])
        codes = {item["code"] for item in result["epgMismatchWarnings"]}
        evidence = {item["code"] for item in result["epgConfidenceEvidence"]}
        self.assertIn("provider_conflict", codes)
        self.assertIn("duplicate_upstream", evidence)
        self.assertEqual(result["epgAgreement"], "conflict")

    def test_user_verified_mapping_and_provider_failure(self):
        start = engine.now()
        feed = "User.us@SD"
        ch = self.channel(feed, "User Channel")
        config = {"approved": True, "locked": True, "userVerified": True}
        result = self.assess(
            ch, start, "alpha", feed, document(feed, "User Show", start),
            [self.mapping("alpha", feed, "User Channel")], config=config)
        self.assertTrue(result["epgUserVerified"])
        self.assertIn("user_verified", [item["code"] for item in result["epgConfidenceEvidence"]])

        with store.database() as db:
            failed = epg_verification.assess(db, ch, start, None, None, {}, None, config)
        self.assertEqual(failed["epgConfidence"], "unverified")

    def test_manual_audit_job_is_deduplicated(self):
        client = TestClient()
        first = client.post("/api/v1/jobs", json={
            "type": "epg_audit", "title": "Audit EPG accuracy", "ids": [],
        }).json()
        second = client.post("/api/v1/jobs", json={
            "type": "epg_audit", "title": "Audit EPG accuracy", "ids": [],
        }).json()
        self.assertEqual(first["type"], "epg_audit")
        self.assertEqual(second["id"], first["id"])
        self.assertTrue(second["deduplicated"])

    def test_scheduled_audit_is_deduplicated_and_cancellable(self):
        with store.database() as db:
            store.put(db, "settings", {"epgAuditEnabled": True, "epgAuditIntervalHours": 24}, "user")
            jobs.schedule(db)
            jobs.schedule(db)
            rows = [json.loads(row[0]) for row in db.execute(
                "SELECT body FROM jobs WHERE json_extract(body,'$.type')='epg_audit'")]
        self.assertEqual(len(rows), 1)
        job = rows[0]
        with store.database() as db:
            jobs.update(db, job, status="cancelled")
        with self.assertRaises(JobCancelled):
            jobs.execute(job)

    def test_audit_is_persisted_and_does_not_modify_channel_or_publish(self):
        start = engine.now()
        feed = "Audit.us@SD"
        ch = self.channel(feed, "Audit Channel")
        playlist = dict(id="audit-playlist", items=[
            dict(itemId="audit-item", channelId=feed, order=0, publishedId="pub-audit")])
        deployment = dict(id="audit-deployment", playlistId="audit-playlist", slug="audit",
                          currentVersion=1, versions=[], status="active")
        self.save("alpha", feed, feed, document(feed, "Audit Show", start))
        with store.database() as db:
            store.put(db, "channel", ch)
            store.put(db, "playlist", playlist)
            store.put(db, "deployment", deployment)
            job = jobs.enqueue(db, "epg_audit", "Audit", {"ids": [feed]})
        with patch.object(schedules, "mappings", return_value=[
                self.mapping("alpha", feed, "Audit Channel")]):
            jobs.execute(job)
        with store.database() as db:
            saved = store.channel(db, feed)
            audit = epg_verification.audit_for(db, feed)
            current = store.get(db, "deployment", "audit-deployment")
            releases = db.execute("SELECT COUNT(*) FROM releases").fetchone()[0]
        self.assertEqual(saved, ch)
        self.assertEqual(audit["epgConfidence"], "high")
        self.assertEqual(current["currentVersion"], 1)
        self.assertEqual(releases, 0)
        with patch.object(schedules, "mappings", return_value=[
                self.mapping("alpha", feed, "Audit Channel")]):
            state = TestClient().get("/api/v1/state").json()
        channel = next(row for row in state["channels"] if row["id"] == feed)
        self.assertEqual(channel["epgConfidence"], "high")
        self.assertTrue(channel["epgAuditedAt"])


if __name__ == "__main__":
    unittest.main()
