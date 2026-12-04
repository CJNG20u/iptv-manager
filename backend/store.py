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
            id TEXT PRIMARY KEY, country TEXT NOT NULL, name TEXT NOT NULL, body TEXT NOT NULL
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
        return value
    row = db.execute("SELECT body FROM catalog WHERE id=?", (key,)).fetchone()
    return json.loads(row[0]) if row else None
