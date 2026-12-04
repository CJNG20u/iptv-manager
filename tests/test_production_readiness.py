"""Production-readiness regression tests: auth, migration, international EPG,
backup/restore, rate limiting and performance-sensitive query shapes."""
import asyncio
import base64
import gzip
import io
import json
import os
import sqlite3
import tempfile
import time
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch
from xml.etree import ElementTree as ET

from httpx import ASGITransport, AsyncClient

from backend import bulk_epg, discovery, engine, restore, schedules, security, store
from backend.api import app
from backend.catalog import make_channel, stream
from backend.playlist import ASSETS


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


class Workspace(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        patcher = patch.object(store, "DATA", Path(self.directory.name))
        patcher.start()
        self.addCleanup(patcher.stop)
        store.initialize()
        self.client = Client()
        security.reset_rate_limits()

    def channel(self, feed, name, country, **metadata):
        value = make_channel(feed, name, [stream(f"https://example.org/{feed}")],
                             country={"code": country, "name": country},
                             feedCountry={"code": country, "name": country},
                             feedCountryCodes=[country], feed="SD", **metadata)
        with store.database() as db:
            db.execute("INSERT OR REPLACE INTO catalog(id,country,name,feed_countries,body) VALUES(?,?,?,?,?)",
                       (feed, country, name, country, json.dumps(value)))
            store.index_catalog_row(db, value)
        return value


class InternationalTests(Workspace):
    def test_unicode_catalog_search_and_country_filters(self):
        names = {
            "NewYork.us@SD": ("New York News", "US"),
            "MexicoCity.mx@SD": ("Ciudad de México", "MX"),
            "SaoPaulo.br@SD": ("Café São Paulo", "BR"),
            "Berlin.de@SD": ("Berlin Aktuell", "DE"),
            "CapeTown.za@SD": ("Kaapstad Nuus", "ZA"),
            "Tokyo.jp@SD": ("東京テレビ", "JP"),
            "Mumbai.in@SD": ("मुंबई समाचार", "IN"),
            "Sydney.au@SD": ("Sydney News", "AU"),
            "Zürich.ch@SD": ("Zürich TV", "CH"),
        }
        for feed, (name, country) in names.items():
            self.channel(feed, name, country)
            with store.database() as db:
                db.execute("UPDATE catalog SET search_name=? WHERE id=?",
                           (store.search_text(name, feed), feed))
        with store.database() as db:
            self.assertEqual(
                {row["id"] for row in discovery.query(
                    db, {"countries": sorted({country for _, country in names.values()})}, 0, 50)["channels"]},
                set(names))
            for needle, expected in (("zurich", "Zürich.ch@SD"), ("東京", "Tokyo.jp@SD"),
                                     ("sao paulo", "SaoPaulo.br@SD"),
                                     ("mumbai", "Mumbai.in@SD")):
                result = discovery.query(db, {"q": needle}, 0, 50)
                self.assertIn(expected, [row["id"] for row in result["channels"]])
            self.assertEqual(discovery.ids(db, {"countries": ["JP"]}), ["Tokyo.jp@SD"])

    def test_timezones_dst_and_international_xmltv_offsets(self):
        # The same instant expressed in four provider time zones must compare equal.
        instant = engine.xmltv_time("20260701120000 +0200")
        self.assertEqual(instant, engine.xmltv_time("20260701060000 -0400"))
        self.assertEqual(instant, engine.xmltv_time("20260701153000 +0530"))
        self.assertEqual(instant, engine.xmltv_time("20260701100000 +0000"))
        # Offset timestamps remain stable across a DST transition.
        before = engine.xmltv_time("20260329013000 +0100")
        after = engine.xmltv_time("20260329033000 +0200")
        self.assertEqual((after - before).total_seconds(), 3600)
        xml = (b'<tv><channel id="Tokyo.jp"><display-name>\xe6\x9d\xb1\xe4\xba\xac</display-name></channel>'
               b'<programme channel="Tokyo.jp" start="20260701173000 +0530" stop="20260701183000 +0530">'
               b'<title>\xe3\x83\x8b\xe3\x83\xa5\xe3\x83\xbc\xe3\x82\xb9</title></programme></tv>')
        selected = engine.read_programmes(xml, {"Tokyo.jp"}, instant, instant + timedelta(hours=3))
        self.assertEqual(next(iter(selected["Tokyo.jp"].values())).findtext("title"), "ニュース")

    def test_epg_classification_is_honest_about_partial_and_expired_data(self):
        start = datetime(2026, 12, 4, tzinfo=timezone.utc)
        complete = {}
        for hour in range(96):
            slot = start + timedelta(hours=hour)
            complete[slot] = ET.Element("programme", start=slot.strftime("%Y%m%d%H%M%S %z"),
                                        stop=(slot + timedelta(hours=1)).strftime("%Y%m%d%H%M%S %z"))
        partial = {start: complete[start], start + timedelta(hours=1): complete[start + timedelta(hours=1)]}
        self.assertEqual(discovery.classification(complete, start), "verified")
        self.assertEqual(discovery.classification(partial, start), "partial")
        self.assertEqual(discovery.classification({}, start, {"scheduleAvailable": True,
                                                              "providerId": "bulk:x"}), "expired")
        self.assertEqual(discovery.classification({}, start), "missing")

    def test_custom_xmltv_url_and_unicode_outputs(self):
        feed = self.channel("CustomURL.de@SD", "Zürich Aktuell", "DE")
        now = engine.now()
        xml = (f'<tv><channel id="custom-de"><display-name>Zürich</display-name></channel>'
               f'<programme channel="custom-de" start="{(now - timedelta(minutes=30)).strftime("%Y%m%d%H%M%S %z")}" '
               f'stop="{(now + timedelta(hours=2)).strftime("%Y%m%d%H%M%S %z")}">'
               f'<title>Nachrichten für Zürich</title></programme></tv>').encode()
        with patch("backend.schedules.download", return_value=xml):
            candidate = self.client.post(f"/api/v1/epg/custom/{feed['id']}", json={
                "url": "https://epg.example.org/worldwide.xml",
                "xmltvId": "custom-de", "name": "Worldwide XMLTV"}).json()
        self.assertEqual(candidate["providerName"], "Worldwide XMLTV")
        self.assertEqual(candidate["programmes"][0]["title"], "Nachrichten für Zürich")
        item = self.client.post("/api/v1/import", json={"name": "Unicode", "text":
            '#EXTM3U\n#EXTINF:-1 tvg-id="custom-de" group-title="Deutschland / Nachrichten",'
            'Zürich Aktuell\nhttps://stream.example.org/zurich.m3u8\n'}).json()["items"][0]
        playlist = item
        playlist["channelId"] = feed["id"]
        playlist["epgOverride"] = {"customXmltvUrl": candidate["customXmltvUrl"],
                                   "exactXmltvId": "custom-de", "approved": True, "locked": True}
        # The renderer must preserve Unicode in both outputs without inventing data.
        with store.database() as db:
            from backend.playlist import render
            ch = store.channel(db, feed["id"])
            guide, _, _ = schedules.selected(
                db, ch, playlist, "automatic", now, schedules.window(now, 3))
            m3u, gz = render([(playlist, ch, "unicode-1",
                               ch["streams"][0], guide)], "", "", [], [], "category")
        self.assertIn("Zürich Aktuell", m3u)
        xmltv = ET.fromstring(schedules.unpack(gz))
        self.assertIn("Nachrichten für Zürich",
                      [node.findtext("title") for node in xmltv.findall("programme")])

    def test_worldwide_bulk_xmltv_keeps_unicode_and_does_not_invent_data(self):
        now = engine.now()
        start, stop = (now - timedelta(hours=1)), (now + timedelta(hours=2))
        xml = (f'<tv>'
               f'<channel id="DE.one"><display-name>Deutsch</display-name></channel>'
               f'<channel id="JP.one"><display-name>日本</display-name></channel>'
               f'<programme channel="DE.one" start="{start.strftime("%Y%m%d%H%M%S %z")}" '
               f'stop="{stop.strftime("%Y%m%d%H%M%S %z")}"><title>Tagesschau</title></programme>'
               f'</tv>').encode()
        bulk_epg.stage(io.BytesIO(xml), "iptv-epg-mx", "international")
        with store.database() as db:
            db.execute("UPDATE epg_bulk_sources SET generation='international' WHERE id='iptv-epg-mx'")
            source = db.execute("SELECT * FROM epg_bulk_sources WHERE id='iptv-epg-mx'").fetchone()
            german = bulk_epg.schedule(db, source, "DE.one", start, stop + timedelta(days=3))
            japanese = bulk_epg.schedule(db, source, "JP.one", start, stop + timedelta(days=3))
        self.assertIn("Tagesschau", [entry.findtext("title") for entry in german.values()])
        # A declared channel without programmes must remain empty, never fabricated.
        self.assertEqual(japanese, {})


class SecurityTests(Workspace):
    def test_basic_auth_and_public_exposure_guard(self):
        with patch.dict(os.environ, {"ADMIN_PASSWORD": "secret", "ADMIN_USERNAME": "admin"}):
            self.assertEqual(self.client.get("/api/v1/state").status_code, 401)
            wrong = {"Authorization": "Basic " + base64.b64encode(b"admin:wrong").decode()}
            self.assertEqual(self.client.get("/api/v1/state", headers=wrong).status_code, 401)
            good = {"Authorization": "Basic " + base64.b64encode(b"admin:secret").decode()}
            self.assertEqual(self.client.get("/api/v1/state", headers=good).status_code, 200)
            self.assertEqual(self.client.get("/healthz").status_code, 200)
        with patch.dict(os.environ, {"ADMIN_PASSWORD": ""}, clear=False), \
                patch("backend.security.client_address", return_value="8.8.8.8"):
            self.assertEqual(self.client.get("/api/v1/state").status_code, 403)
        # A loopback reverse proxy must not silently expose an unauthenticated
        # interface unless it is explicitly trusted.
        with patch.dict(os.environ, {"ADMIN_PASSWORD": ""}, clear=False):
            proxied = self.client.get("/api/v1/state",
                                      headers={"X-Forwarded-For": "203.0.113.9"})
            self.assertEqual(proxied.status_code, 403)
        with patch.dict(os.environ, {"ADMIN_PASSWORD": "", "ADMIN_ALLOW_INSECURE_REMOTE": "true"},
                        clear=False), patch("backend.security.client_address", return_value="8.8.8.8"):
            self.assertEqual(self.client.get("/api/v1/state").status_code, 200)
        os.environ.pop("ADMIN_ALLOW_INSECURE_REMOTE", None)

    def test_security_headers_and_cross_origin_write_rejection(self):
        response = self.client.get("/api/v1/state")
        self.assertEqual(response.headers["X-Content-Type-Options"], "nosniff")
        self.assertEqual(response.headers["X-Frame-Options"], "DENY")
        rejected = self.client.put("/api/v1/settings", json={"theme": "dark"},
                                   headers={"Origin": "https://evil.example"})
        self.assertEqual(rejected.status_code, 403)
        allowed = self.client.put("/api/v1/settings", json={"theme": "dark"},
                                  headers={"Origin": "http://testserver"})
        self.assertEqual(allowed.status_code, 200)

    def test_write_rate_limit_is_bounded_and_configurable(self):
        security.reset_rate_limits()
        with patch.dict(os.environ, {"RATE_LIMIT_WRITE_PER_MINUTE": "1"}, clear=False):
            self.assertEqual(self.client.put("/api/v1/settings", json={"theme": "dark"}).status_code, 200)
            limited = self.client.put("/api/v1/settings", json={"theme": "light"})
            self.assertEqual(limited.status_code, 429)
            self.assertIn("Retry-After", limited.headers)
        security.reset_rate_limits()

    def test_password_file_supports_docker_secrets(self):
        with tempfile.TemporaryDirectory() as directory:
            secret = Path(directory) / "password"
            secret.write_text("file-secret\n", encoding="utf-8")
            with patch.dict(os.environ, {"ADMIN_PASSWORD": "", "ADMIN_PASSWORD_FILE": str(secret),
                                         "ADMIN_USERNAME": "admin"}, clear=False):
                self.assertEqual(self.client.get("/api/v1/state").status_code, 401)
                good = {"Authorization": "Basic " + base64.b64encode(b"admin:file-secret").decode()}
                self.assertEqual(self.client.get("/api/v1/state", headers=good).status_code, 200)
        os.environ.pop("ADMIN_PASSWORD_FILE", None)

    def test_management_routes_require_authentication(self):
        with patch.dict(os.environ, {"ADMIN_PASSWORD": "a-strong-release-password"}, clear=False):
            for path in ("/", "/api/v1/state", "/api/v1/catalog", "/api/v1/settings",
                         "/api/v1/epg/sources", "/api/v1/jobs", "/api/v1/playlists/missing",
                         "/api/v1/deployments/missing", "/api/v1/backup"):
                with self.subTest(path=path):
                    self.assertEqual(self.client.get(path).status_code, 401)
            self.assertEqual(self.client.get("/healthz").status_code, 200)

    def test_reverse_proxy_origin_and_hsts(self):
        headers = {"Authorization": "Basic " + base64.b64encode(
            b"admin:a-strong-release-password").decode(),
            "Origin": "https://iptv.example", "Host": "iptv.example",
            "X-Forwarded-Proto": "https"}
        with patch.dict(os.environ, {"ADMIN_PASSWORD": "a-strong-release-password"}, clear=False):
            response = self.client.put("/api/v1/settings", json={"theme": "dark"}, headers=headers)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers["Strict-Transport-Security"],
                         "max-age=31536000; includeSubDomains")

    def test_password_policy_and_required_startup(self):
        with patch.dict(os.environ, {"REQUIRE_ADMIN_PASSWORD": "true", "MIN_ADMIN_PASSWORD_LENGTH": "12"},
                        clear=False):
            self.assertIn("required", security.password_policy_error("admin", ""))
            self.assertIn("12", security.password_policy_error("admin", "short"))
            self.assertIn("default", security.password_policy_error("admin", "password"))
            self.assertIsNone(security.password_policy_error("admin", "a-strong-release-password"))
            from backend import api
            with patch.dict(os.environ, {"ADMIN_PASSWORD": ""}, clear=False):
                with self.assertRaises(RuntimeError):
                    asyncio.run(api.lifespan(api.app).__aenter__())

    def test_failed_source_does_not_log_credentials(self):
        from backend import bulk_epg
        with store.database() as db:
            db.execute("UPDATE epg_bulk_sources SET next=?", (time.time() + 10000,))
            db.execute("INSERT INTO epg_bulk_sources(id,url,body,next) VALUES(?,?,?,?)",
                       ("secret-source", "https://example.org/epg.xml?token=super-secret",
                        json.dumps({"name": "Secret", "countries": [], "enabled": True,
                                    "intervalHours": 4, "priority": 1, "timeout": 20}), 0))
        source = bulk_epg.claim()
        self.assertEqual(source["id"], "secret-source")
        with patch.object(bulk_epg, "download_file", side_effect=ValueError("offline")), \
                self.assertLogs("backend.bulk_epg", level="WARNING") as logs:
            self.assertFalse(bulk_epg.refresh(source))
        self.assertNotIn("super-secret", "\n".join(logs.output))
        self.assertNotIn("example.org/epg.xml", "\n".join(logs.output))

    def test_xmltv_upload_size_is_bounded(self):
        payload = base64.b64encode(b"x" * (16 * 1024 * 1024 + 1)).decode()
        feed = self.channel("Upload.us@SD", "Upload", "US")
        response = self.client.post(f"/api/v1/epg/custom/{feed['id']}", json={
            "file": payload, "xmltvId": "upload", })
        self.assertEqual(response.status_code, 413)


class ReliabilityTests(Workspace):
    def test_schema_migration_preserves_existing_rows(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            conn = sqlite3.connect(root / "manager.sqlite3")
            conn.executescript("""
                CREATE TABLE documents (kind TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL,
                                        PRIMARY KEY(kind, id));
                CREATE TABLE catalog (id TEXT PRIMARY KEY, country TEXT NOT NULL, name TEXT NOT NULL,
                                      body TEXT NOT NULL);
                CREATE TABLE schedules (id TEXT PRIMARY KEY, fetched TEXT NOT NULL, guide BLOB NOT NULL);
                CREATE TABLE jobs (id TEXT PRIMARY KEY, status TEXT NOT NULL, created TEXT NOT NULL,
                                   body TEXT NOT NULL);
                CREATE TABLE releases (deployment TEXT NOT NULL, version INTEGER NOT NULL,
                                       m3u TEXT NOT NULL, guide BLOB NOT NULL, health TEXT NOT NULL,
                                       PRIMARY KEY(deployment, version));
            """)
            value = make_channel("Legacy.de@SD", "Vermächtnis", [stream("https://example.org/live")],
                                 country={"code": "DE", "name": "Germany"},
                                 feedCountry={"code": "DE", "name": "Germany"},
                                 feedCountryCodes=["DE"], category="News", language="Deutsch")
            conn.execute("INSERT INTO catalog VALUES ('Legacy.de@SD','DE','Vermächtnis',?)",
                         (json.dumps(value),))
            conn.execute("INSERT INTO documents VALUES ('playlist','keep','{\"id\":\"keep\"}')")
            conn.commit()
            conn.close()
            with patch.object(store, "DATA", root):
                store.initialize()
                with store.database() as db:
                    columns = {row[1] for row in db.execute("PRAGMA table_info(catalog)")}
                    for column in ("feed_countries", "search_name", "category", "language", "scope"):
                        self.assertIn(column, columns)
                    row = db.execute("SELECT feed_countries, category, language, search_name "
                                     "FROM catalog WHERE id='Legacy.de@SD'").fetchone()
                    self.assertEqual(row["feed_countries"], "DE")
                    self.assertEqual(row["category"], "News")
                    self.assertEqual(row["language"], "Deutsch")
                    self.assertEqual(db.execute("SELECT country FROM catalog_countries "
                                                "WHERE feed_id='Legacy.de@SD'").fetchone()[0], "DE")
                    self.assertEqual(json.loads(db.execute("SELECT body FROM documents "
                                                           "WHERE kind='playlist' AND id='keep'").fetchone()[0]),
                                     {"id": "keep"})

    def test_backup_is_integrity_checked_and_restore_migrates(self):
        feed = self.channel("Backup.us@SD", "Backup", "US")
        with store.database() as db:
            store.put(db, "playlist", {"id": "backup", "items": [{"itemId": "i", "channelId": feed["id"]}]})
        response = self.client.get("/api/v1/backup")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.content[:16], b"SQLite format 3\x00")
        snapshot = io.BytesIO(response.content)
        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory)
            with patch.object(store, "DATA", target), patch.object(restore, "DATA", target):
                restore.restore(snapshot)
                with store.database() as db:
                    self.assertEqual(store.get(db, "playlist", "backup")["id"], "backup")
                    self.assertIn("catalog_countries", {row[0] for row in db.execute(
                        "SELECT name FROM sqlite_schema WHERE type='table'")})
        with self.assertRaises(ValueError):
            with tempfile.TemporaryDirectory() as directory:
                with patch.object(restore, "DATA", Path(directory)):
                    restore.restore(io.BytesIO(b"not a database"))

    def test_refresh_is_atomic_and_keeps_previous_rows_when_download_fails(self):
        from backend import catalog
        feeds = {"channels": [{"id": "Keep.us", "name": "Keep", "country": "US",
                                "categories": [], "is_nsfw": False}],
                 "feeds": [{"id": "SD", "channel": "Keep.us", "name": "SD", "broadcast_area": ["c/US"],
                            "languages": ["eng"], "timezones": ["America/New_York"], "is_main": True}],
                 "streams": [{"channel": "Keep.us", "feed": "SD", "url": "https://example.org/keep",
                              "title": "Source", "quality": "720p", "user_agent": None,
                              "referrer": None}],
                 "categories": [], "countries": [{"code": "US", "name": "USA", "flag": ""}],
                 "languages": [{"code": "eng", "name": "English"}], "logos": [], "regions": []}
        with patch("backend.catalog.download", side_effect=lambda url: json.dumps(
                feeds[url.rsplit("/", 1)[-1].split(".")[0]])):
            self.assertEqual(catalog.refresh(), 1)
        with store.database() as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM catalog").fetchone()[0], 1)
            self.assertEqual(db.execute("SELECT COUNT(*) FROM catalog_countries").fetchone()[0], 1)
        with patch("backend.catalog.download", side_effect=OSError("offline")):
            with self.assertRaises(OSError):
                catalog.refresh()
        with store.database() as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM catalog").fetchone()[0], 1)


if __name__ == "__main__":
    unittest.main()
