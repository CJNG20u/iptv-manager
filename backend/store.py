import json
import os
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

DATA = Path(os.getenv("DATA_DIR", "/data"))


def timestamp():
    return datetime.now(timezone.utc).isoformat()


@contextmanager
def database():
    DATA.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(DATA / "manager.sqlite3", timeout=20)
    conn.row_factory = sqlite3.Row
    try:
        with conn:
            yield conn
    finally:
        conn.close()


def initialize():
    with database() as db:
        db.executescript("""
        PRAGMA journal_mode=WAL;
        CREATE TABLE IF NOT EXISTS documents (
            kind TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(kind, id)
        );
        CREATE TABLE IF NOT EXISTS catalog (
            id TEXT PRIMARY KEY, country TEXT NOT NULL, name TEXT NOT NULL,
            feed_countries TEXT NOT NULL DEFAULT '', feed_international INTEGER NOT NULL DEFAULT 0,
            epg_mapped INTEGER NOT NULL DEFAULT 0,
            body TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS catalog_country_name ON catalog(country, name, id);
        CREATE TABLE IF NOT EXISTS schedules (
            id TEXT PRIMARY KEY, fetched TEXT NOT NULL, guide BLOB NOT NULL
        );
        CREATE TABLE IF NOT EXISTS jobs (
            id TEXT PRIMARY KEY, status TEXT NOT NULL, created TEXT NOT NULL, body TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS jobs_status ON jobs(status, created);
        CREATE TABLE IF NOT EXISTS releases (
            deployment TEXT NOT NULL, version INTEGER NOT NULL,
            m3u TEXT NOT NULL, guide BLOB NOT NULL, health TEXT NOT NULL,
            PRIMARY KEY(deployment, version)
        );
        """)
        # Existing installations predate feed-level broadcast metadata. Keep all
        # rows and documents intact; the worker repopulates these columns on the
        # next catalog refresh.
        columns = {row[1] for row in db.execute("PRAGMA table_info(catalog)")}
        if "feed_countries" not in columns:
            db.execute("ALTER TABLE catalog ADD COLUMN feed_countries TEXT NOT NULL DEFAULT ''")
        if "feed_international" not in columns:
            db.execute("ALTER TABLE catalog ADD COLUMN feed_international INTEGER NOT NULL DEFAULT 0")
        if "epg_mapped" not in columns:
            db.execute("ALTER TABLE catalog ADD COLUMN epg_mapped INTEGER NOT NULL DEFAULT 0")
        db.execute("CREATE INDEX IF NOT EXISTS catalog_feed_countries ON catalog(feed_countries)")
        db.execute("CREATE INDEX IF NOT EXISTS catalog_epg_mapped ON catalog(epg_mapped, feed_international, feed_countries)")
        from . import bulk_epg
        bulk_epg.initialize(db)


def put(db, kind, value, key=None):
    db.execute("INSERT OR REPLACE INTO documents VALUES (?,?,?)",
               (kind, key or value["id"], json.dumps(value)))


def get(db, kind, key):
    row = db.execute("SELECT body FROM documents WHERE kind=? AND id=?", (kind, key)).fetchone()
    return json.loads(row[0]) if row else None


def collect(db, kind):
    return [json.loads(row[0]) for row in db.execute("SELECT body FROM documents WHERE kind=?", (kind,))]


def channel(db, key):
    value = get(db, "channel", key)
    if value:
        feed = value.get("sourceFeedId") or value.get("id")
        row = db.execute("SELECT body FROM catalog WHERE id=?", (feed,)).fetchone()
        if row and not (value.get("feed") or {}).get("countryCodes"):
            upstream = json.loads(row[0])
            value["feed"] = {**upstream.get("feed", {}), **value.get("feed", {})}
        return value
    row = db.execute("SELECT body FROM catalog WHERE id=?", (key,)).fetchone()
    return json.loads(row[0]) if row else None
