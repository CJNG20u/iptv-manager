"""Release-blocking upgrade validation using a database built by main 74e63c0.

The fixture contains a 381-channel playlist, a second playlist, active and
paused deployments with tokens and release history, verified/locked custom
EPG mappings, stream validation results, a paused discovery checkpoint and
completed/failed/cancelled/queued/interrupted jobs.
"""
import asyncio
import io
import json
import shutil
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from defusedxml import ElementTree as ET
from httpx import ASGITransport, AsyncClient

from backend import engine, jobs, restore, schedules, store
from backend.api import app

FIXTURE = Path(__file__).with_name("fixtures") / "main-74e63c0.sqlite3"
OLD_CATALOG_COLUMNS = ("id", "country", "name", "feed_countries",
                       "feed_international", "epg_mapped", "body")


def dump(path):
    conn = sqlite3.connect(path)
    conn.row_factory = sqlite3.Row
    try:
        result = {}
        for table, order in (
                ("documents", "kind,id"), ("jobs", "id"), ("releases", "deployment,version"),
                ("schedules", "id"), ("epg_bulk_sources", "id"),
                ("epg_bulk_channels", "source,generation,id"),
                ("epg_bulk_programmes", "source,generation,id,start")):
            if conn.execute("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?",
                            (table,)).fetchone():
                result[table] = [tuple(row) for row in conn.execute(
                    f"SELECT * FROM {table} ORDER BY {order}")]
        result["catalog"] = [tuple(row) for row in conn.execute(
            f"SELECT {','.join(OLD_CATALOG_COLUMNS)} FROM catalog ORDER BY id")]
        result["user_version"] = conn.execute("PRAGMA user_version").fetchone()[0]
        result["parked"] = conn.execute("PRAGMA quick_check").fetchone()[0]
        return result
    finally:
        conn.close()


def dump_new(path):
    conn = sqlite3.connect(path)
    conn.row_factory = sqlite3.Row
    try:
        return {
            "catalog": [tuple(row) for row in conn.execute(
                "SELECT id,country,name,feed_countries,feed_international,epg_mapped,body,"
                "search_name,category,language,scope,resolution FROM catalog ORDER BY id")],
            "countries": [tuple(row) for row in conn.execute(
                "SELECT feed_id,country FROM catalog_countries ORDER BY feed_id,country")],
            "regions": [tuple(row) for row in conn.execute(
                "SELECT feed_id,region FROM catalog_regions ORDER BY feed_id,region")],
            "user_version": conn.execute("PRAGMA user_version").fetchone()[0],
            "parked": conn.execute("PRAGMA quick_check").fetchone()[0],
        }
    finally:
        conn.close()


class Client:
    def request(self, method, path, **kwargs):
        async def call():
            async with AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as client:
                return await client.request(method, path, **kwargs)
        return asyncio.run(call())

    def get(self, path, **kwargs):
        return self.request("GET", path, **kwargs)

    def put(self, path, **kwargs):
        return self.request("PUT", path, **kwargs)


class UpgradeFixtureTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.data = Path(self.directory.name)
        self.database = self.data / "manager.sqlite3"
        shutil.copy2(FIXTURE, self.database)
        self.patcher = patch.object(store, "DATA", self.data)
        self.patcher.start()
        self.addCleanup(self.patcher.stop)
        self.client = Client()

    def test_fixture_matches_main_schema(self):
        snapshot = dump(self.database)
        self.assertEqual(snapshot["user_version"], 0)
        self.assertEqual(snapshot["parked"], "ok")
        conn = sqlite3.connect(self.database)
        try:
            self.assertNotIn("search_name", {row[1] for row in conn.execute("PRAGMA table_info(catalog)")})
        finally:
            conn.close()
        documents = {(row[0], row[1]): row for row in snapshot["documents"]}
        self.assertIn(("playlist", "release-primary"), {(row[0], row[1]) for row in snapshot["documents"]})
        primary = json.loads(documents["playlist", "release-primary"][2])
        self.assertEqual(len(primary["items"]), 381)
        self.assertEqual(len(snapshot["releases"]), 3)
        statuses = {json.loads(row[3])["status"] for row in snapshot["jobs"]}
        self.assertTrue({"completed", "failed", "cancelled", "queued", "running"} <= statuses)

    def test_upgrade_preserves_all_user_rows_and_is_idempotent(self):
        before = dump(self.database)
        store.initialize()
        after = dump(self.database)
        for table in before:
            if table in {"user_version"}:
                continue
            self.assertEqual(after[table], before[table], f"{table} changed during migration")
        self.assertEqual(after["user_version"], store.SCHEMA_VERSION)
        self.assertEqual(after["parked"], "ok")
        upgraded = dump_new(self.database)
        self.assertEqual(len(upgraded["countries"]), 430)
        self.assertTrue(all(row[7] for row in upgraded["catalog"]))
        self.assertTrue(all(row[8] for row in upgraded["catalog"]))
        # A second initialization and a restart must be no-ops for user data.
        store.initialize()
        self.assertEqual(dump(self.database), after)
        self.assertEqual(dump_new(self.database), upgraded)

    def test_interrupted_migration_is_recovered(self):
        conn = sqlite3.connect(self.database)
        try:
            conn.execute("ALTER TABLE catalog ADD COLUMN search_name TEXT NOT NULL DEFAULT ''")
            conn.execute("ALTER TABLE catalog ADD COLUMN category TEXT NOT NULL DEFAULT ''")
            conn.execute("UPDATE catalog SET search_name=''")
            conn.execute("PRAGMA user_version=0")
            conn.commit()
        finally:
            conn.close()
        store.initialize()
        first = dump_new(self.database)
        self.assertEqual(first["user_version"], store.SCHEMA_VERSION)
        self.assertTrue(all(row[7] for row in first["catalog"]))
        # Simulate a crash after the transaction committed but before the
        # derived association tables were fully populated.
        conn = sqlite3.connect(self.database)
        try:
            conn.execute("DELETE FROM catalog_countries WHERE country='US'")
            conn.execute("PRAGMA user_version=0")
            conn.commit()
        finally:
            conn.close()
        store.initialize()
        second = dump_new(self.database)
        self.assertEqual(second["countries"], first["countries"])
        self.assertEqual(second["catalog"], first["catalog"])

    def test_existing_deployment_urls_tokens_and_guides_survive(self):
        store.initialize()
        token = {"token": "release-token-fixture"}
        m3u = self.client.get("/playlists/release-381/playlist.m3u", params=token)
        self.assertEqual(m3u.status_code, 200)
        self.assertIn("https://stream.example.org/0/main.m3u8", m3u.text)
        self.assertEqual(self.client.get("/playlists/release-381/playlist.m3u").status_code, 404)
        guide = self.client.get("/playlists/release-381/guide.xml", params=token)
        self.assertEqual(guide.status_code, 200)
        self.assertEqual(ET.fromstring(guide.content).tag, "tv")
        health = self.client.get("/playlists/release-381/health.json", params=token)
        self.assertEqual(health.status_code, 200)
        self.assertEqual(health.json()["version"], 2)
        self.assertEqual(self.client.get("/playlists/release-regional/playlist.m3u").status_code, 200)

    def test_workspace_and_worldwide_catalog_after_upgrade(self):
        store.initialize()
        state = self.client.get("/api/v1/state?include_activity=false")
        self.assertEqual(state.status_code, 200)
        body = state.json()
        self.assertEqual({p["id"] for p in body["playlists"]}, {"release-primary", "release-secondary"})
        self.assertEqual(len(body["playlists"][0]["items"]), 381)
        self.assertEqual({d["id"] for d in body["deployments"]}, {"dep-primary", "dep-secondary"})
        self.assertGreaterEqual(len(body["channels"]), 421)
        catalog = self.client.get("/api/v1/catalog", params={"limit": 50}).json()
        self.assertEqual(catalog["total"], 430)
        countries = self.client.get("/api/v1/catalog", params={
            "countries": "US,MX,DE,JP,BR,ZA,AU,IN,GB,FR", "limit": 50}).json()
        selected = {"US", "MX", "DE", "JP", "BR", "ZA", "AU", "IN", "GB", "FR"}
        conn = sqlite3.connect(self.database)
        try:
            expected = sum(1 for (codes,) in conn.execute("SELECT feed_countries FROM catalog")
                           if set(filter(None, codes.split(","))) & selected)
        finally:
            conn.close()
        self.assertEqual(countries["total"], expected)
        unicode = self.client.get("/api/v1/catalog", params={"q": "Nachrichten"}).json()
        self.assertGreater(unicode["total"], 0)
        page = self.client.get("/api/v1/catalog", params={"page": 1, "limit": 50}).json()
        self.assertEqual(len(page["channels"]), 50)
        self.assertTrue(page["more"])

    def test_backup_restore_and_preupgrade_rollback_artifact(self):
        store.initialize()
        backup = self.client.get("/api/v1/backup")
        self.assertEqual(backup.status_code, 200)
        restored_dir = tempfile.TemporaryDirectory()
        self.addCleanup(restored_dir.cleanup)
        target = Path(restored_dir.name)
        with patch.object(store, "DATA", target), patch.object(restore, "DATA", target):
            restore.restore(io.BytesIO(backup.content))
            with store.database() as db:
                self.assertEqual(len(store.collect(db, "playlist")), 2)
                self.assertEqual(store.get(db, "deployment", "dep-primary")["accessToken"],
                                 "release-token-fixture")
                self.assertEqual(db.execute("PRAGMA quick_check").fetchone()[0], "ok")
                self.assertEqual(db.execute("PRAGMA user_version").fetchone()[0], store.SCHEMA_VERSION)
        # The original pre-upgrade backup remains an old-schema artifact that
        # must be restored with the old image, never opened by the new schema.
        rollback_dir = tempfile.TemporaryDirectory()
        self.addCleanup(rollback_dir.cleanup)
        rollback = Path(rollback_dir.name) / "manager.sqlite3"
        shutil.copy2(FIXTURE, rollback)
        old = dump(rollback)
        self.assertEqual(old["user_version"], 0)
        self.assertEqual(len(old["catalog"]), 430)
        conn = sqlite3.connect(rollback)
        try:
            self.assertNotIn("search_name", {row[1] for row in conn.execute("PRAGMA table_info(catalog)")})
            self.assertEqual(conn.execute("PRAGMA quick_check").fetchone()[0], "ok")
        finally:
            conn.close()

    def test_schema_is_safe_for_trusted_schema_off_restore(self):
        store.initialize()
        conn = sqlite3.connect(self.database)
        try:
            schema = "\n".join(row[0] or "" for row in conn.execute(
                "SELECT sql FROM sqlite_schema WHERE sql IS NOT NULL"))
            self.assertNotIn("json_", schema.casefold())
            conn.execute("PRAGMA trusted_schema=OFF")
            self.assertEqual(conn.execute("PRAGMA quick_check").fetchone()[0], "ok")
        finally:
            conn.close()

    def test_worker_interruption_recovery_keeps_checkpoints(self):
        store.initialize()
        with store.database() as db:
            paused = jobs.enqueue(db, "channel_discovery", "Paused discovery",
                                  {"runId": "discovery-fixture"})
            jobs.update(db, paused, status="running", detail="Interrupted")
        with store.database() as db:
            recovered = jobs.recover_interrupted(db)
            self.assertGreaterEqual(recovered, 2)
            running = db.execute("SELECT COUNT(*) FROM jobs WHERE status='running'").fetchone()[0]
            self.assertEqual(running, 0)
            paused_job = json.loads(db.execute("SELECT body FROM jobs WHERE id=?", (paused["id"],)).fetchone()[0])
            self.assertEqual(paused_job["status"], "paused")
            self.assertEqual(paused_job["detail"], "Recovered paused")
            queued = db.execute("SELECT COUNT(*) FROM jobs WHERE status='queued'").fetchone()[0]
            self.assertGreaterEqual(queued, 2)
            run = store.get(db, "discovery", "discovery-fixture")
            self.assertEqual(run["currentIndex"], 100)
            self.assertEqual(len(run["results"]), 100)
            self.assertEqual(len(run["eligibleIds"]), 200)

    def test_state_cache_invalidates_after_mutation(self):
        store.initialize()
        first = self.client.get("/api/v1/state?include_activity=false").json()
        self.assertEqual(first["deployments"][0]["name"], "Release 381")
        saved = self.client.put("/api/v1/deployments/dep-primary", json={"name": "Renamed Release"})
        self.assertEqual(saved.status_code, 200)
        second = self.client.get("/api/v1/state?include_activity=false").json()
        names = {deployment["id"]: deployment["name"] for deployment in second["deployments"]}
        self.assertEqual(names["dep-primary"], "Renamed Release")

    def test_publication_failure_keeps_last_known_good_release(self):
        store.initialize()
        with store.database() as db:
            job = jobs.enqueue(db, "deployment_refresh", "Release validation",
                               {"id": "dep-primary", "preserveSchedules": True, "preserveGuide": True},
                               "dep-primary")
            jobs.update(db, job, status="running")
        with self.assertRaises(ValueError):
            jobs.execute(job)
        with store.database() as db:
            dep = store.get(db, "deployment", "dep-primary")
            self.assertEqual(dep["currentVersion"], 2)
            release = db.execute("SELECT m3u FROM releases WHERE deployment='dep-primary' AND version=2").fetchone()
            self.assertIn("stream.example.org", release[0])
