import json
import os
import sqlite3
import unicodedata
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

DATA = Path(os.getenv("DATA_DIR", "/data"))
SCHEMA_VERSION = 5

CORE_SCHEMA = """
CREATE TABLE IF NOT EXISTS documents (
    kind TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(kind, id)
);
CREATE TABLE IF NOT EXISTS catalog (
    id TEXT PRIMARY KEY, country TEXT NOT NULL, name TEXT NOT NULL,
    feed_countries TEXT NOT NULL DEFAULT '', feed_international INTEGER NOT NULL DEFAULT 0,
    epg_mapped INTEGER NOT NULL DEFAULT 0, body TEXT NOT NULL,
    search_name TEXT NOT NULL DEFAULT '', category TEXT NOT NULL DEFAULT '',
    language TEXT NOT NULL DEFAULT '', scope TEXT NOT NULL DEFAULT '',
    resolution TEXT NOT NULL DEFAULT ''
);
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
CREATE TABLE IF NOT EXISTS catalog_countries (
    feed_id TEXT NOT NULL, country TEXT NOT NULL, PRIMARY KEY(feed_id, country)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS catalog_regions (
    feed_id TEXT NOT NULL, region TEXT NOT NULL, PRIMARY KEY(feed_id, region)
) WITHOUT ROWID;
"""

INDEX_SCHEMA = """
CREATE INDEX IF NOT EXISTS catalog_name ON catalog(name, id);
CREATE INDEX IF NOT EXISTS catalog_country_name ON catalog(country, name, id);
CREATE INDEX IF NOT EXISTS catalog_feed_countries ON catalog(feed_countries);
CREATE INDEX IF NOT EXISTS catalog_epg_mapped ON catalog(epg_mapped, feed_international, feed_countries);
CREATE INDEX IF NOT EXISTS catalog_category_name ON catalog(category, name, id);
CREATE INDEX IF NOT EXISTS catalog_language_name ON catalog(language, name, id);
CREATE INDEX IF NOT EXISTS catalog_scope_name ON catalog(scope, name, id);
CREATE INDEX IF NOT EXISTS catalog_category_expr ON catalog(
    COALESCE(NULLIF(category, ''), json_extract(body, '$.category')), name, id);
CREATE INDEX IF NOT EXISTS catalog_scope_expr ON catalog(
    COALESCE(NULLIF(scope, ''), json_extract(body, '$.scope')), name, id);
CREATE INDEX IF NOT EXISTS catalog_countries_country ON catalog_countries(country, feed_id);
CREATE INDEX IF NOT EXISTS catalog_regions_region ON catalog_regions(region, feed_id);
CREATE TRIGGER IF NOT EXISTS catalog_countries_insert AFTER INSERT ON catalog BEGIN
    DELETE FROM catalog_countries WHERE feed_id = NEW.id;
    DELETE FROM catalog_regions WHERE feed_id = NEW.id;
    INSERT OR IGNORE INTO catalog_countries(feed_id, country)
        SELECT NEW.id, value FROM json_each(
            '["' || replace(NEW.feed_countries, ',', '","') || '"]') WHERE value <> '';
    INSERT OR IGNORE INTO catalog_regions(feed_id, region)
        SELECT NEW.id, value FROM json_each(NEW.body, '$.feed.regionCodes') WHERE value IS NOT NULL;
END;
CREATE TRIGGER IF NOT EXISTS catalog_countries_update AFTER UPDATE OF feed_countries, body ON catalog
WHEN NEW.feed_countries <> OLD.feed_countries OR NEW.body <> OLD.body BEGIN
    DELETE FROM catalog_countries WHERE feed_id = NEW.id;
    DELETE FROM catalog_regions WHERE feed_id = NEW.id;
    INSERT OR IGNORE INTO catalog_countries(feed_id, country)
        SELECT NEW.id, value FROM json_each(
            '["' || replace(NEW.feed_countries, ',', '","') || '"]') WHERE value <> '';
    INSERT OR IGNORE INTO catalog_regions(feed_id, region)
        SELECT NEW.id, value FROM json_each(NEW.body, '$.feed.regionCodes') WHERE value IS NOT NULL;
END;
CREATE TRIGGER IF NOT EXISTS catalog_countries_delete AFTER DELETE ON catalog BEGIN
    DELETE FROM catalog_countries WHERE feed_id = OLD.id;
    DELETE FROM catalog_regions WHERE feed_id = OLD.id;
END;
"""

LEGACY_COLUMNS = {
    "feed_countries": "TEXT NOT NULL DEFAULT ''",
    "feed_international": "INTEGER NOT NULL DEFAULT 0",
    "epg_mapped": "INTEGER NOT NULL DEFAULT 0",
}
CATALOG_COLUMNS = {
    "search_name": "TEXT NOT NULL DEFAULT ''",
    "category": "TEXT NOT NULL DEFAULT ''",
    "language": "TEXT NOT NULL DEFAULT ''",
    "scope": "TEXT NOT NULL DEFAULT ''",
    "resolution": "TEXT NOT NULL DEFAULT ''",
}


def timestamp():
    return datetime.now(timezone.utc).isoformat()


def search_text(*values):
    """Stable, Unicode-aware search key used by the catalog and workspace.

    Compatibility decomposition removes accents for Latin text while keeping
    CJK, Arabic and other scripts intact, so users can search either the exact
    local name or a plain-ASCII rendering.
    """
    text = unicodedata.normalize("NFKD", " ".join(str(value or "") for value in values))
    text = "".join(char for char in text if not unicodedata.combining(char))
    return "".join(char.casefold() for char in text if char.isalnum())


@contextmanager
def database():
    DATA.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(DATA / "manager.sqlite3", timeout=30)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA busy_timeout=30000")
    conn.execute("PRAGMA foreign_keys=ON")
    conn.execute("PRAGMA synchronous=NORMAL")
    conn.execute("PRAGMA cache_size=-20000")
    conn.execute("PRAGMA temp_store=MEMORY")
    try:
        with conn:
            yield conn
    finally:
        conn.close()


def _migrate_catalog(db, version):
    columns = {row[1] for row in db.execute("PRAGMA table_info(catalog)")}
    added = False
    for name, declaration in {**LEGACY_COLUMNS, **CATALOG_COLUMNS}.items():
        if name not in columns:
            db.execute(f"ALTER TABLE catalog ADD COLUMN {name} {declaration}")
            added = True
    if version < SCHEMA_VERSION or added:
        # Populate the new columns and association tables for installations that
        # predate them. Rows are never deleted or rewritten destructively.
        cursor = db.execute("SELECT id, body FROM catalog")
        updates, countries, regions = [], [], []
        for feed_id, body in cursor:
            try:
                value = json.loads(body)
            except (TypeError, ValueError):
                continue
            feed = value.get("feed") or {}
            updates.append((
                search_text(value.get("name"), feed_id),
                value.get("category") or "",
                value.get("language") or "",
                value.get("scope") or "",
                value.get("resolution") or "",
                ",".join(feed.get("countryCodes") or []),
                int(bool(feed.get("isInternational") or not feed.get("countryCodes"))),
                feed_id,
            ))
            countries.extend((feed_id, code) for code in (feed.get("countryCodes") or []) if code)
            regions.extend((feed_id, code) for code in (feed.get("regionCodes") or []) if code)
        db.executemany("UPDATE catalog SET search_name=?, category=?, language=?, scope=?, "
                       "resolution=?, feed_countries=CASE WHEN feed_countries='' THEN ? "
                       "ELSE feed_countries END, feed_international=? WHERE id=?", updates)
        db.executemany("INSERT OR IGNORE INTO catalog_countries VALUES (?,?)", countries)
        db.executemany("INSERT OR IGNORE INTO catalog_regions VALUES (?,?)", regions)
    db.execute(f"PRAGMA user_version={SCHEMA_VERSION}")


def initialize():
    with database() as db:
        version = db.execute("PRAGMA user_version").fetchone()[0]
        db.execute("PRAGMA journal_mode=WAL")
        db.execute("PRAGMA wal_autocheckpoint=1000")
        db.executescript(CORE_SCHEMA)
        _migrate_catalog(db, version)
        db.executescript(INDEX_SCHEMA)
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
