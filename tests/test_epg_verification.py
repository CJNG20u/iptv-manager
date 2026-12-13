import json
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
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

    def config(self, site, key, feed, **fields):
        return dict(selectedSuggestionId=schedules.identity(site, key, feed),
                    providerId=site, providerChannelId=key, approved=True, **fields)

    def test_playlist_overrides_use_their_own_cached_guide_and_audit(self):
        start = engine.now()
        feed = "NewsChannel.us@SD"
        ch = self.channel(feed, "News Channel")
        good = self.config("alpha", feed, feed, locked=True)
        bad = self.config("beta", "NewsChannel.mx@West", feed, locked=True)
        beta_key = bad["providerChannelId"]
        self.save("alpha", feed, feed, document(feed, "Morning News", start))
        self.save("beta", feed, beta_key, document(feed, "Una novela", start))
        with store.database() as db:
            store.put(db, "channel", ch)
            for name, config in (("good", good), ("bad", bad)):
                store.put(db, "playlist", dict(id=name, items=[
                    dict(itemId=name + "-item", channelId=feed, epgOverride=config)]))
            job = jobs.enqueue(db, "epg_audit", "Audit playlists", {"ids": [feed]})
        with patch.object(schedules, "mappings", return_value=[
            self.mapping("alpha", feed, "News Channel"),
            self.mapping("beta", beta_key, "Unrelated Network West", "es"),
        ]):
            jobs.execute(job)
            client = TestClient()
            snapshot = client.get("/api/v1/state").json()
            rows = {row["playlistId"]: row for row in snapshot["epgCoverage"]}
            self.assertEqual(rows["good"]["confidence"], "high")
            self.assertEqual(rows["bad"]["confidence"], "low")
            self.assertEqual(rows["bad"]["providerId"], "beta")
            self.assertEqual(rows["bad"]["xmltvId"], beta_key)
            self.assertNotEqual(rows["bad"]["mappingId"], rows["good"]["mappingId"])
            self.assertEqual(rows["bad"]["auditStatus"], "current")
            self.assertFalse(rows["bad"]["userVerified"])
            self.assertEqual(snapshot["programmesByChannel"]["bad-item"][0]["title"], "Una novela")
            warnings = {warning["code"] for warning in rows["bad"]["mismatchWarnings"]}
            self.assertTrue({"country_mismatch", "language_mismatch", "name_conflict"} <= warnings)
            self.save("beta", feed, beta_key, document(feed, "Nueva novela", start))
            rows = {row["playlistId"]: row for row in client.get("/api/v1/state").json()["epgCoverage"]}
            self.assertEqual(rows["bad"]["auditStatus"], "stale")
            self.assertEqual(rows["good"]["auditStatus"], "stale")  # competitor changed
            self.assertEqual(rows["bad"]["providerId"], "beta")

    def test_composite_guide_keeps_only_retained_contributors(self):
        start = engine.now()
        feed = "Composite.us@SD"
        ch = self.channel(feed, "Composite")
        base = start - timedelta(minutes=10)
        first = [(f"News {i}", base + timedelta(hours=i), base + timedelta(hours=i+1))
                 for i in range(3)]
        self.save("alpha", feed, feed, timeline(feed, first))
        self.save("beta", feed, "beta-key", timeline(feed, [
            ("Different programme", base, base + timedelta(hours=2)),
            ("Later News", base + timedelta(hours=3), base + timedelta(hours=4)),
        ]))
        self.save("discarded", feed, "discarded-key", timeline(feed, first[:1]))
        with store.database() as db, patch.object(schedules, "mappings", return_value=[
                self.mapping("alpha", feed, "Composite"), self.mapping("beta", "beta-key", "Composite"),
                self.mapping("discarded", "discarded-key", "Composite")]):
            guide, provider, _, key = schedules.selected_mapping(db, ch, {}, "automatic", start,
                                                                schedules.window(start, 3))
            self.assertEqual(provider, "alpha")
            self.assertEqual([guide[slot].findtext("title") for slot in sorted(guide)],
                             ["News 0", "News 1", "News 2", "Later News"])
            self.assertEqual([row["providerId"] for row in schedules.contributors(guide, provider, key)],
                             ["alpha", "beta"])
            audit = epg_verification.audit_channel(db, ch, start)
            self.assertEqual(audit["epgIndependentSources"], 0)

    def test_all_independent_comparisons_expose_disagreement(self):
        start = engine.now()
        feed = "Competing.us@SD"
        ch = self.channel(feed, "Competing")
        base = start - timedelta(minutes=10)
        rows = [(f"News {i}", base + timedelta(hours=i), base + timedelta(hours=i+1)) for i in range(5)]
        self.save("agree", feed, "agree-key", timeline(feed, rows + [
            ("Extra", base + timedelta(hours=5), base + timedelta(hours=6))]))
        self.save("conflict", feed, "conflict-key",
                  timeline(feed, [(f"Sport {i}", begin, end) for i, (_, begin, end) in enumerate(rows[:3])]))
        result = self.assess(ch, start, "main", feed, timeline(feed, rows), [
            self.mapping("main", feed, "Competing"),
            self.mapping("agree", "agree-key", "Competing"),
            self.mapping("conflict", "conflict-key", "Competing")])
        self.assertEqual(result["epgAgreement"], "conflict")
        self.assertEqual(result["epgIndependentSources"], 2)
        self.assertNotEqual(result["epgConfidence"], "high")
        self.assertEqual({row["outcome"] for row in result["epgProviderComparisons"]}, {"agreed", "conflict"})

    def test_full_guide_does_not_skip_another_playlist_items_provider(self):
        start = engine.now()
        feed = "Refresh.us@SD"
        ch = self.channel(feed, "Refresh")
        rows = [("Day programme", start.replace(hour=0, minute=0, second=0, microsecond=0)
                 + timedelta(days=i), start.replace(hour=0, minute=0, second=0, microsecond=0)
                 + timedelta(days=i+1)) for i in range(3)]
        payload = timeline(feed, rows)
        self.save("alpha", feed, feed, payload)
        with store.database() as db:
            job = jobs.enqueue(db, "epg_retrieval", "Refresh guides", {})
        items = [{"epgOverride": self.config(site, key, feed, locked=True)}
                 for site, key in (("alpha", feed), ("beta", "beta-key"))]

        def retrieve(site, batch, *_, **kwargs):
            self.save(site, feed, batch[feed].get("site_id"), payload)
            return engine.read_programmes(payload, {feed}, start, schedules.window(start, 3))

        with patch.object(schedules, "mappings", return_value=[
                self.mapping("alpha", feed, "Refresh"), self.mapping("beta", "beta-key", "Refresh")]), \
                patch.object(schedules, "retrieve", side_effect=retrieve):
            self.assertEqual(jobs.refresh_schedules(job, [(ch, item) for item in items], 3, start), [])
            with store.database() as db:
                guide, provider, _, _ = schedules.selected_mapping(db, ch, items[1], "automatic",
                                                                    start, schedules.window(start, 3))
        self.assertTrue(guide)
        self.assertEqual(provider, "beta")

    def test_lock_and_explicit_confirmation_are_independent(self):
        start = engine.now()
        feed = "Confirm.us@SD"
        ch = self.channel(feed, "Confirm")
        ch["epgOverride"] = self.config("alpha", feed, feed, locked=True)
        self.save("alpha", feed, feed, document(feed, "News", start))
        self.save("beta", feed, "beta-key", document(feed, "Sports", start))
        with store.database() as db:
            store.put(db, "channel", ch)
            store.put(db, "epg_audit", dict(id=feed, feedId=feed, providerId="alpha",
                                           providerChannelId=feed, epgUserVerified=True, epgAuditedAt=start.isoformat()))
        route = f"/api/v1/channels/{feed}/epg"
        client = TestClient()
        with patch.object(schedules, "mappings", return_value=[
            self.mapping("alpha", feed, "Confirm"), self.mapping("beta", "beta-key", "Confirm"),
        ]):
            def update(fields):
                response = client.request("PATCH", route, json=fields)
                self.assertEqual(response.status_code, 200, response.text)
                return response.json()["channel"]
            locked = update({"locked": True})
            self.assertFalse(locked["epgUserVerified"])
            self.assertTrue(locked["epgLocked"])
            self.assertEqual(locked["epgAuditStatus"], "stale")
            confirmed = update({"confirmMappingId": locked["epgMappingId"]})
            self.assertTrue(confirmed["epgUserVerified"])
            unlocked = update({"locked": False})
            self.assertTrue(unlocked["epgUserVerified"])
            self.assertFalse(unlocked["epgLocked"])
            changed = update(self.config("beta", "beta-key", feed))
            self.assertFalse(changed["epgUserVerified"])
            self.assertEqual(client.request("PATCH", route, json={
                "confirmMappingId": locked["epgMappingId"]}).status_code, 409)

    def test_fallback_does_not_inherit_the_requested_providers_metadata(self):
        start = engine.now()
        feed = "Fallback.us@SD"
        ch = self.channel(feed, "Fallback")
        primary = schedules.identity("alpha", "missing", feed)
        ch["epgOverride"] = self.config(
            "alpha", "missing", feed, providerChannelName="Wrong Channel", language="es",
            userVerified=True, verifiedMappingId=primary,
            fallbackProviderIds=[schedules.identity("beta", feed, feed)])
        self.save("beta", feed, feed, document(feed, "Fallback News", start))
        with store.database() as db:
            store.put(db, "channel", ch)
            store.put(db, "playlist", dict(id="fallback", items=[dict(itemId="fallback-item", channelId=feed)]))
        with patch.object(schedules, "mappings", return_value=[
                self.mapping("alpha", "missing", "Wrong Channel", "es"),
                self.mapping("beta", feed, "Fallback")]):
            coverage = TestClient().get("/api/v1/state").json()["epgCoverage"][0]
        self.assertEqual(coverage["providerId"], "beta")
        self.assertEqual(coverage["confidence"], "high")
        self.assertFalse(coverage["userVerified"])
        self.assertFalse(coverage["potentialMismatch"])

    def test_signed_timeshift_and_regional_affiliate_conflicts(self):
        start = engine.now()
        feed = "Network.us@Boston"
        ch = self.channel(feed, "Network Boston +1h")
        result = self.assess(ch, start, "alpha", "Network.us@Chicago",
                             document(feed, "Network News", start), [
                                 self.mapping("alpha", "Network.us@Chicago", "Network Chicago -1h")])
        self.assertTrue({"variant_mismatch", "regional_mismatch"} <= {
            row["code"] for row in result["epgMismatchWarnings"]})

    def test_fall_back_repeated_wall_clock_hour_uses_each_broadcast_instant(self):
        start = datetime(2026, 11, 1, 4, tzinfo=timezone.utc)
        feed = "Eastern.us@SD"
        ch = self.channel(feed, "Eastern")
        east = ZoneInfo("America/New_York")
        utc = [(f"News {i}", start + timedelta(hours=i), start + timedelta(hours=i + 1))
               for i in range(4)]
        regional = [(title, begin.astimezone(east), end.astimezone(east)) for title, begin, end in utc]
        self.assertEqual(regional[1][1].hour, regional[2][1].hour)
        self.assertNotEqual(regional[1][1].utcoffset(), regional[2][1].utcoffset())
        self.save("beta", feed, "east", timeline(feed, regional + [
            ("Later show", start + timedelta(hours=4), start + timedelta(hours=5))]))
        result = self.assess(ch, start, "alpha", feed, timeline(feed, utc), [
            self.mapping("alpha", feed, "Eastern"), self.mapping("beta", "east", "Eastern")])
        self.assertEqual(result["epgProviderComparisons"][0]["overlap"], 4)
        self.assertEqual(result["epgAgreement"], "agreed")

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
        mapping_id = schedules.identity("alpha", feed, feed)
        config = {"approved": True, "locked": True, "userVerified": True,
                  "selectedSuggestionId": mapping_id, "verifiedMappingId": mapping_id}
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
