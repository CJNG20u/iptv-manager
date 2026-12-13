import json
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from pathlib import Path
from unittest.mock import patch
from xml.etree import ElementTree as ET

from backend import engine, jobs, schedules, store
from backend.cancellation import JobCancelled
from backend.catalog import make_channel, stream
from test_backend import TestClient, document


class SelfHealingTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        patcher = patch.object(store, "DATA", Path(self.directory.name))
        patcher.start()
        self.addCleanup(patcher.stop)
        store.initialize()
        self.client = TestClient()

    def source(self, url, status="verified", failures=0, checked=None):
        value = stream(url)
        value.update(status=status, consecutiveFailures=failures,
                     failureCount=failures, successCount=1 if status == "verified" else 0,
                     lastCheckedAt=checked or engine.now().isoformat())
        if status == "verified":
            value.update(lastSuccessAt=checked or engine.now().isoformat(), reliabilityScore=92)
        else:
            value["reliabilityScore"] = 20
        return value

    def channel(self, feed, status="verified", failures=0, alternative=False,
                logo=None, category="General"):
        sources = [self.source(f"https://example.org/{feed}", status, failures)]
        if alternative:
            sources.append(self.source(f"https://mirror.example.org/{feed}", "verified"))
        ch = make_channel(feed, feed, sources, logo=logo, category=category)
        ch["selectedStreamId"] = sources[0]["id"]
        ch["streamStatus"] = status
        return ch

    def save_guide(self, feed, start):
        with store.database() as db:
            schedules.save(db, "provider", feed, f"key-{feed}", document(feed, f"{feed} show", start))

    def playlist(self, feeds):
        return dict(id="playlist", name="Self-Healing", slug="self-healing",
                    items=[dict(itemId=f"item-{feed}", channelId=feed, order=index,
                                publishedId=f"pub-{feed}")
                           for index, feed in enumerate(feeds)],
                    folders=[], updatedAt=engine.now().isoformat(),
                    organizationMode=None, epgMatchingMode="automatic")

    def deployment(self, enabled=True, mode="stream_epg", auto_failover=False):
        return dict(id="deployment", playlistId="playlist", name="Self-Healing",
                    slug="self-healing", status="active", currentVersion=0, versions=[],
                    autoStreamUpdates=False, autoEpgUpdates=False, autoFailover=auto_failover,
                    refreshIntervalHours=12, epgDurationDays=3, preserveLastKnownGood=True,
                    accessTokenEnabled=True, accessToken="token",
                    selfHealingEnabled=enabled, selfHealingMode=mode,
                    selfHealingState={}, selfHealingEvents=[])

    def run_publish(self, playlist, deployment, start, failures=()):
        with store.database() as db:
            store.put(db, "playlist", playlist)
            store.put(db, "deployment", deployment)
            job = jobs.enqueue(db, "deployment_refresh", "Self-Healing test",
                               {"id": deployment["id"]})
            pairs = [(store.channel(db, item["channelId"]), item)
                     for item in playlist["items"]]
        with patch.object(schedules, "mappings", side_effect=lambda feed: [
                ("provider", ET.Element("channel", site_id=f"key-{feed}"))]):
            result = jobs.publish(job, deployment, playlist, pairs, start, list(failures))
        with store.database() as db:
            current = store.get(db, "deployment", deployment["id"])
            saved_playlist = store.get(db, "playlist", playlist["id"])
            releases = db.execute(
                "SELECT version,m3u FROM releases WHERE deployment=? ORDER BY version",
                (deployment["id"],)).fetchall()
        return result, current, saved_playlist, releases

    def test_failed_probe_preserves_prior_success_and_ignores_epg_confidence(self):
        start = engine.now()
        feed = "Diagnostics.us@SD"
        ch = self.channel(feed)
        source = ch["streams"][0]
        good = (start - timedelta(hours=1)).isoformat()
        failed = (start - timedelta(minutes=30)).isoformat()
        source.pop("lastSuccessAt")
        source.update(lastCheckedAt=good, failureCount=5)
        ch.update(epgConfidence="low", epgPotentialMismatch=True)
        with store.database() as db:
            store.put(db, "channel", ch)
        jobs.record_probe(feed, source["id"], {"status": "unavailable", "checkedAt": failed})
        self.save_guide(feed, start)
        _, current, _, _ = self.run_publish(self.playlist([feed]), self.deployment(), start)
        state = current["selfHealingState"][f"item-{feed}"]
        self.assertEqual(state["state"], "pending")
        self.assertEqual(current["channelCount"], 1)
        self.assertEqual(state["lastSuccessAt"], good)
        self.assertEqual(state["lastRetryAt"], failed)
        self.assertEqual(state["lastFailureAt"], failed)
        self.assertTrue(state["lastEpgSuccessAt"])
        with store.database() as db:
            self.assertEqual(store.channel(db, feed)["lastValidatedAt"], good)

    def test_concurrent_workers_only_claim_one_refresh_for_the_same_deployment(self):
        deployment = self.deployment()
        with store.database() as db:
            first = jobs.enqueue(db, "deployment_refresh", "First", {"id": deployment["id"]})
            second = jobs.enqueue(db, "deployment_refresh", "Second", {"id": deployment["id"]})

        def claim():
            with store.database() as db:
                return jobs.claim_job(db)

        with ThreadPoolExecutor(max_workers=2) as pool:
            claims = list(pool.map(lambda _: claim(), range(2)))
        self.assertEqual(sum(job is not None and job["type"] == "deployment_refresh" for job in claims), 1)
        with store.database() as db:
            self.assertEqual(db.execute("SELECT status FROM jobs WHERE id=?", (first["id"],)).fetchone()[0], "running")
            self.assertEqual(db.execute("SELECT status FROM jobs WHERE id=?", (second["id"],)).fetchone()[0], "queued")

    def test_cancellation_during_render_retains_previous_release(self):
        start = engine.now()
        feed = "Cancel.us@SD"
        ch = self.channel(feed)
        with store.database() as db:
            store.put(db, "channel", ch)
        playlist = self.playlist([feed])
        _, deployment, _, _ = self.run_publish(playlist, self.deployment(enabled=False), start)
        with store.database() as db:
            job = jobs.enqueue(db, "deployment_refresh", "Cancel during render", {"id": deployment["id"]})
        route = "/playlists/self-healing/playlist.m3u?token=token"
        previous = self.client.get(route).content
        original_render = jobs.render

        def cancel_then_render(*args, **kwargs):
            self.assertTrue(self.client.delete(f"/api/v1/jobs/{job['id']}").json()["cancelled"])
            return original_render(*args, **kwargs)

        with patch.object(jobs, "render", side_effect=cancel_then_render), self.assertRaises(JobCancelled):
            jobs.publish(job, deployment, playlist, [(ch, playlist["items"][0])], start, [])
        self.assertEqual(self.client.get(route).content, previous)
        with store.database() as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM releases").fetchone()[0], 1)

    def test_empty_playlist_is_rejected_with_self_healing_disabled(self):
        start = engine.now()
        with self.assertRaisesRegex(ValueError, "no enabled channels"):
            self.run_publish(self.playlist([]), self.deployment(enabled=False), start)

    def test_100_channels_publish_80_then_recover_15_to_95(self):
        start = engine.now()
        feeds = [f"Channel{index:03}.us@SD" for index in range(100)]
        playlist = self.playlist(feeds)
        with store.database() as db:
            for index, feed in enumerate(feeds):
                status = "unavailable" if index < 20 else "verified"
                store.put(db, "channel", self.channel(feed, status, 2 if status != "verified" else 0))
        for feed in feeds[20:]:
            self.save_guide(feed, start)
        deployment = self.deployment(mode="stream_epg")
        result, current, saved, releases = self.run_publish(playlist, deployment, start)

        self.assertIn("80/100 configured channels published", result)
        self.assertEqual(current["channelCount"], 80)
        self.assertEqual(current["currentVersion"], 1)
        self.assertEqual(len(saved["items"]), 100)
        self.assertEqual(sum(entry["state"] == "excluded"
                             for entry in current["selfHealingState"].values()), 20)
        self.assertEqual(releases[-1]["m3u"].count("#EXTINF"), 80)

        later = start + timedelta(minutes=30)
        with store.database() as db:
            for index in range(15):
                feed = feeds[index]
                store.put(db, "channel", self.channel(feed, "verified"))
        for index in range(15):
            self.save_guide(feeds[index], later)
        with store.database() as db:
            current = store.get(db, "deployment", "deployment")
        result, current, saved, releases = self.run_publish(playlist, current, later)

        self.assertIn("95/100 configured channels published", result)
        self.assertIn("Restored Channel000", result)
        self.assertEqual(current["channelCount"], 95)
        self.assertEqual(current["currentVersion"], 2)
        self.assertEqual(len(saved["items"]), 100)
        self.assertEqual(sum(entry["state"] == "active"
                             for entry in current["selfHealingState"].values()), 95)
        lines = [line for line in releases[-1]["m3u"].splitlines()
                 if line.startswith("#EXTINF")]
        self.assertEqual(len(lines), 95)
        self.assertIn("Channel000", lines[0])
        self.assertIn("Channel099", lines[-1])
        self.assertNotIn("Channel015", "\n".join(lines))

    def test_stream_only_stream_epg_and_epg_only_policies(self):
        start = engine.now()
        scenarios = {
            "stream": (["Healthy.us@SD", "Pending.us@SD", "Down.us@SD"], 2),
            "stream_epg": (["Healthy.us@SD", "Healthy2.us@SD", "Healthy3.us@SD",
                            "NoGuide.us@SD", "Down.us@SD"], 3),
            "epg": (["DownWithGuide.us@SD", "HealthyNoGuide.us@SD"], 1),
        }
        for mode, (feeds, expected) in scenarios.items():
            with self.subTest(mode=mode):
                playlist = self.playlist(feeds)
                deployment = self.deployment(mode=mode)
                deployment["id"] = deployment["slug"] = f"deployment-{mode}"
                deployment["playlistId"] = playlist["id"] = f"playlist-{mode}"
                deployment["accessToken"] = f"token-{mode}"
                for item in playlist["items"]:
                    item["itemId"] = f"{mode}-{item['channelId']}"
                with store.database() as db:
                    for feed in feeds:
                        if feed in {"Down.us@SD", "DownWithGuide.us@SD"}:
                            store.put(db, "channel", self.channel(feed, "unavailable", 2))
                        elif feed == "Pending.us@SD":
                            store.put(db, "channel", self.channel(feed, "not_tested", 0))
                        else:
                            store.put(db, "channel", self.channel(feed, "verified"))
                for guide_feed in ("Healthy.us@SD", "Healthy2.us@SD", "Healthy3.us@SD",
                                   "Down.us@SD", "DownWithGuide.us@SD"):
                    self.save_guide(guide_feed, start)
                result, current, _, _ = self.run_publish(playlist, deployment, start)
                self.assertEqual(current["channelCount"], expected, result)
                if mode == "stream":
                    self.assertEqual(
                        current["selfHealingState"][f"stream-Down.us@SD"]["state"], "excluded")
                    self.assertEqual(
                        current["selfHealingState"][f"stream-Pending.us@SD"]["state"], "pending")
                elif mode == "stream_epg":
                    self.assertEqual(
                        current["selfHealingState"]["stream_epg-NoGuide.us@SD"]["state"], "excluded")
                else:
                    self.assertEqual(
                        current["selfHealingState"]["epg-HealthyNoGuide.us@SD"]["state"], "excluded")

    def test_alternative_stream_recovers_before_exclusion(self):
        start = engine.now()
        feed = "Alternative.us@SD"
        playlist = self.playlist([feed])
        with store.database() as db:
            store.put(db, "channel", self.channel(feed, "unavailable", 2, alternative=True))
        deployment = self.deployment(mode="stream")
        result, current, _, releases = self.run_publish(playlist, deployment, start)
        self.assertEqual(current["channelCount"], 1)
        self.assertEqual(current["selfHealingState"][f"item-{feed}"]["state"], "active")
        self.assertIn("mirror.example.org", releases[-1]["m3u"])

    def test_single_stream_failure_does_not_exclude_a_channel(self):
        start = engine.now()
        feed = "SingleFailure.us@SD"
        playlist = self.playlist([feed])
        with store.database() as db:
            store.put(db, "channel", self.channel(feed, "unavailable", 1))
        deployment = self.deployment(mode="stream")
        result, current, _, releases = self.run_publish(playlist, deployment, start)
        self.assertEqual(current["channelCount"], 1)
        self.assertEqual(current["selfHealingState"][f"item-{feed}"]["state"], "pending")
        self.assertIn("pending verification", result)
        self.assertEqual(releases[-1]["m3u"].count("#EXTINF"), 1)

    def test_groups_order_and_logos_survive_exclusion_and_recovery(self):
        start = engine.now()
        feeds = ["First.us@SD", "Second.us@SD", "Third.us@SD"]
        playlist = self.playlist(feeds)
        groups = ["News", "Sports", "Movies"]
        for item, group in zip(playlist["items"], groups):
            item["customGroup"] = group
        with store.database() as db:
            store.put(db, "channel", self.channel(
                feeds[0], logo="https://logo.example/first.png", category="News"))
            store.put(db, "channel", self.channel(
                feeds[1], "unavailable", 2, logo="https://logo.example/second.png",
                category="Sports"))
            store.put(db, "channel", self.channel(
                feeds[2], logo="https://logo.example/third.png", category="Movies"))
        deployment = self.deployment(mode="stream")
        _, current, saved, releases = self.run_publish(playlist, deployment, start)

        self.assertEqual(saved["items"], playlist["items"])
        excluded_m3u = releases[-1]["m3u"]
        self.assertEqual(excluded_m3u.count("#EXTINF"), 2)
        self.assertNotIn("Second.us@SD", excluded_m3u)
        self.assertLess(excluded_m3u.index("First.us@SD"), excluded_m3u.index("Third.us@SD"))

        later = start + timedelta(minutes=30)
        with store.database() as db:
            store.put(db, "channel", self.channel(
                feeds[1], logo="https://logo.example/second.png", category="Sports"))
        _, current, saved, releases = self.run_publish(playlist, current, later)
        restored_m3u = releases[-1]["m3u"]
        info_lines = [line for line in restored_m3u.splitlines() if line.startswith("#EXTINF")]
        self.assertEqual(len(info_lines), 3)
        for line, feed, group in zip(info_lines, feeds, groups):
            self.assertIn(feed, line)
            self.assertIn(f'tvg-logo="https://logo.example/{feed.split(".")[0].lower()}.png"', line)
            self.assertIn(f'group-title="{group}"', line)
        self.assertEqual(saved["items"], playlist["items"])
        with store.database() as db:
            self.assertEqual(store.channel(db, feeds[1])["logoUrl"],
                             "https://logo.example/second.png")
        self.assertEqual(current["selfHealingState"][f"item-{feeds[1]}"]["state"], "active")

    def test_provider_outage_is_pending_not_mass_exclusion(self):
        start = engine.now()
        feed = "Outage.us@SD"
        playlist = self.playlist([feed])
        with store.database() as db:
            store.put(db, "channel", self.channel(feed, "verified"))
        deployment = self.deployment(mode="epg")
        result, current, _, _ = self.run_publish(
            playlist, deployment, start, failures=["provider: unavailable"])
        self.assertEqual(current["channelCount"], 1)
        self.assertEqual(current["selfHealingState"][f"item-{feed}"]["state"], "pending")
        self.assertIn("pending verification", result)

    def test_mass_exclusion_and_empty_playlist_are_rejected_atomically(self):
        start = engine.now()
        feeds = [f"Mass{index:03}.us@SD" for index in range(100)]
        playlist = self.playlist(feeds)
        with store.database() as db:
            for index, feed in enumerate(feeds):
                store.put(db, "channel", self.channel(
                    feed, "unavailable" if index < 60 else "verified", 2))
        deployment = self.deployment(mode="stream")
        with self.assertRaisesRegex(ValueError, "abnormal mass exclusion"):
            self.run_publish(playlist, deployment, start)
        with store.database() as db:
            retained = store.get(db, "deployment", "deployment")
            self.assertEqual(retained["currentVersion"], 0)
            self.assertEqual(db.execute("SELECT COUNT(*) FROM releases").fetchone()[0], 0)

        with store.database() as db:
            for index, feed in enumerate(feeds):
                store.put(db, "channel", self.channel(
                    feed, "unavailable" if index < 40 else "verified", 2))
        with self.assertRaisesRegex(ValueError, "widespread provider outage"):
            self.run_publish(playlist, deployment, start, failures=["provider: outage"])
        with store.database() as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM releases").fetchone()[0], 0)

        with store.database() as db:
            for feed in feeds:
                store.put(db, "channel", self.channel(feed, "unavailable", 2))
        with self.assertRaisesRegex(ValueError, "no verified channels remain"):
            self.run_publish(playlist, deployment, start)
        with store.database() as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM releases").fetchone()[0], 0)

    def test_manual_mapping_and_ordering_survive_self_healing(self):
        start = engine.now()
        feeds = ["Locked.us@SD", "Second.us@SD", "Third.us@SD"]
        playlist = self.playlist(feeds)
        mapping = {
            "approved": True, "locked": True, "removed": False,
            "providerId": "provider", "providerChannelId": "key-Locked.us@SD",
            "exactXmltvId": "Locked.us@SD",
            "selectedSuggestionId": schedules.identity("provider", "key-Locked.us@SD",
                                                       "Locked.us@SD"),
            "fallbackProviderIds": [],
        }
        playlist["items"][0]["epgOverride"] = mapping
        with store.database() as db:
            for feed in feeds:
                ch = self.channel(feed, "unavailable" if feed == "Second.us@SD" else "verified",
                                  2 if feed == "Second.us@SD" else 0)
                store.put(db, "channel", ch)
        for feed in ("Locked.us@SD", "Third.us@SD"):
            self.save_guide(feed, start)
        deployment = self.deployment(mode="stream")
        _, current, saved, releases = self.run_publish(playlist, deployment, start)
        self.assertEqual([item["channelId"] for item in saved["items"]], feeds)
        self.assertEqual(saved["items"][0]["epgOverride"], mapping)
        lines = [line for line in releases[-1]["m3u"].splitlines()
                 if line.startswith("#EXTINF")]
        self.assertIn("Locked.us@SD", lines[0])
        self.assertIn("Third.us@SD", lines[1])
        self.assertEqual(current["slug"], "self-healing")
        self.assertEqual(current["accessToken"], "token")

    def test_disabled_self_healing_preserves_existing_publish_behavior(self):
        start = engine.now()
        feed = "Legacy.us@SD"
        playlist = self.playlist([feed])
        with store.database() as db:
            store.put(db, "channel", self.channel(feed, "unavailable", 2))
        deployment = self.deployment(enabled=False, mode="stream")
        deployment.pop("selfHealingState")
        deployment.pop("selfHealingEvents")
        result, current, _, _ = self.run_publish(playlist, deployment, start)
        self.assertEqual(current["channelCount"], 1)
        self.assertNotIn("Self-Healing:", result)
        self.assertNotIn("selfHealingState", current)

    def test_exclusion_state_survives_restart_and_recovers(self):
        start = engine.now()
        feed = "Restart.us@SD"
        feeds = [feed, "RestartHealthy.us@SD"]
        playlist = self.playlist(feeds)
        with store.database() as db:
            store.put(db, "channel", self.channel(feed, "unavailable", 2))
            store.put(db, "channel", self.channel("RestartHealthy.us@SD", "verified"))
        deployment = self.deployment(mode="stream")
        _, current, _, _ = self.run_publish(playlist, deployment, start)
        self.assertEqual(current["channelCount"], 1)
        self.assertEqual(current["selfHealingState"][f"item-{feed}"]["state"], "excluded")

        store.initialize()
        with store.database() as db:
            restored = store.get(db, "deployment", "deployment")
            self.assertEqual(restored["selfHealingState"][f"item-{feed}"]["state"], "excluded")
            store.put(db, "channel", self.channel(feed, "verified"))
        _, current, _, _ = self.run_publish(
            playlist, restored, start + timedelta(minutes=5))
        self.assertEqual(current["channelCount"], 1)
        self.assertEqual(current["selfHealingState"][f"item-{feed}"]["state"], "recovering")
        _, current, _, _ = self.run_publish(
            playlist, current, start + timedelta(minutes=30))
        self.assertEqual(current["channelCount"], 2)
        self.assertEqual(current["selfHealingState"][f"item-{feed}"]["state"], "active")

    def test_scheduled_publish_runs_even_when_automatic_updates_are_off(self):
        deployment = self.deployment(mode="stream")
        deployment["nextScheduledRefreshAt"] = (engine.now() - timedelta(minutes=1)).isoformat()
        with store.database() as db:
            store.put(db, "deployment", deployment)
            jobs.schedule(db)
            rows = [json.loads(row[0]) for row in db.execute(
                "SELECT body FROM jobs WHERE json_extract(body,'$.type')='deployment_refresh'")]
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["relatedId"], "deployment")
        self.assertTrue(rows[0]["args"]["scheduled"])

    def test_deployment_api_validates_self_healing_configuration(self):
        playlist = self.client.post("/api/v1/import", json={"text":
            '#EXTM3U\n#EXTINF:-1,Example\nhttps://example.org/live\n'}).json()
        body = dict(playlistId=playlist["id"], name="Healing", slug="healing",
                    autoStreamUpdates=False, autoEpgUpdates=False,
                    refreshIntervalHours=12, epgDurationDays=3,
                    accessTokenEnabled=False, selfHealingEnabled=True,
                    selfHealingMode="stream_epg")
        created = self.client.put("/api/v1/deployments/healing", json=body)
        self.assertEqual(created.status_code, 200)
        self.assertTrue(created.json()["selfHealingEnabled"])
        self.assertEqual(created.json()["selfHealingMode"], "stream_epg")
        invalid = self.client.put("/api/v1/deployments/healing", json={"selfHealingMode": "invalid"})
        self.assertEqual(invalid.status_code, 422)
        with store.database() as db:
            db.execute("DELETE FROM jobs")
        revalidate = self.client.post("/api/v1/deployments/healing/refresh",
                                      json={"revalidateStreams": True}).json()
        self.assertEqual(revalidate["title"], "Revalidate Self-Healing playlist")
        self.assertTrue(revalidate["args"]["revalidateStreams"])
        duplicate = self.client.post("/api/v1/deployments/healing/refresh",
                                     json={"revalidateStreams": True}).json()
        self.assertEqual(duplicate["id"], revalidate["id"])


if __name__ == "__main__":
    unittest.main()
