"""Bulk XMLTV schedules. Only a validated generation is visible to readers."""
import gzip
import hashlib
import json
import logging
import re
import tempfile
import time
import unicodedata
import zlib
from datetime import timedelta
from urllib.parse import urlsplit, urlunsplit
from uuid import uuid4
from xml.etree import ElementTree as ET

from defusedxml.ElementTree import iterparse

from . import engine
from .network import download_file
from .store import database

LOG = logging.getLogger(__name__)
MIB = 1024 * 1024
DOWNLOAD_LIMIT = 128 * MIB
XML_LIMIT = 768 * MIB
BATCH = 1200
INTERVALS = {1, 4, 6, 12, 24}
DEFAULTS = (
    ("iptv-epg-mx", "IPTV-EPG.org Mexico", "https://iptv-epg.org/files/epg-mx.xml", ["MX"]),
    ("iptv-epg-us", "IPTV-EPG.org USA", "https://iptv-epg.org/files/epg-us.xml.gz", ["US"]),
)

SCHEMA = """
CREATE TABLE IF NOT EXISTS epg_bulk_sources (
    id TEXT PRIMARY KEY, url TEXT UNIQUE NOT NULL, body TEXT NOT NULL,
    generation TEXT, previous_generation TEXT, status TEXT NOT NULL DEFAULT 'pending', stats TEXT NOT NULL DEFAULT '{}',
    etag TEXT, modified TEXT, successful TEXT, next REAL NOT NULL DEFAULT 0,
    lease TEXT, lease_until REAL NOT NULL DEFAULT 0, failures INTEGER NOT NULL DEFAULT 0,
    error TEXT
);
CREATE TABLE IF NOT EXISTS epg_bulk_test_leases (
    url TEXT PRIMARY KEY, owner TEXT NOT NULL, expires REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS epg_bulk_channels (
    source TEXT NOT NULL, generation TEXT NOT NULL, id TEXT NOT NULL,
    name TEXT NOT NULL, normalized TEXT NOT NULL, language TEXT NOT NULL,
    PRIMARY KEY(source,generation,id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS epg_bulk_channel_names ON epg_bulk_channels(source,generation,normalized);
CREATE TABLE IF NOT EXISTS epg_bulk_programmes (
    source TEXT NOT NULL, generation TEXT NOT NULL, id TEXT NOT NULL,
    start INTEGER NOT NULL, stop INTEGER NOT NULL, body BLOB NOT NULL,
    PRIMARY KEY(source,generation,id,start)
) WITHOUT ROWID;
"""


def initialize(db):
    db.executescript(SCHEMA)
    if not db.execute("SELECT 1 FROM documents WHERE kind='migration' AND id='bulk_epg_v1'").fetchone():
        db.executemany("INSERT OR IGNORE INTO epg_bulk_sources(id,url,body) VALUES(?,?,?)", [
            (source, url, json.dumps(dict(name=name, countries=countries, enabled=True,
                                           intervalHours=4, priority=100, timeout=150)))
            for source, name, url, countries in DEFAULTS
        ])
        db.execute("INSERT OR IGNORE INTO documents VALUES('migration','bulk_epg_v1','{}')")


def normalize(value):
    return "".join(char for char in unicodedata.normalize("NFKC", value).casefold() if char.isalnum())


def config(value):
    name = value.get("name")
    url = value.get("url")
    countries = value.get("countries", [])
    interval = value.get("intervalHours", 4)
    priority = value.get("priority", 100)
    timeout = value.get("timeout", 150)
    enabled = value.get("enabled", True)
    if not isinstance(name, str) or not name.strip() or len(name) > 120:
        raise ValueError("Enter a provider name of at most 120 characters")
    if not isinstance(url, str) or len(url) > 2048 or any(c.isspace() or ord(c) < 32 for c in url):
        raise ValueError("Enter a valid HTTP or HTTPS source URL")
    parts = urlsplit(url)
    if parts.scheme not in {"http", "https"} or not parts.hostname or parts.username is not None or parts.port == 0:
        raise ValueError("Enter a valid HTTP or HTTPS source URL")
    host = parts.hostname.lower().rstrip(".")
    netloc = f"[{host}]" if ":" in host else host
    if parts.port is not None and parts.port != (443 if parts.scheme == "https" else 80):
        netloc += f":{parts.port}"
    path = parts.path or "/"
    if host == "iptv-epg.org" and not parts.query:
        path = {"/files/epg-us.xml": "/files/epg-us.xml.gz",
                "/files/epg-mx.xml.gz": "/files/epg-mx.xml"}.get(path, path)
    url = urlunsplit((parts.scheme, netloc, path, parts.query, ""))
    if not isinstance(countries, list) or len(countries) > 250 or any(
            not isinstance(code, str) or not re.fullmatch("[A-Z]{2}", code) for code in countries):
        raise ValueError("Use two-letter country codes, or leave countries empty for worldwide coverage")
    if (type(interval) is not int or interval not in INTERVALS or type(priority) is not int
            or not 0 <= priority <= 1000 or type(timeout) is not int or not 10 <= timeout <= 180
            or type(enabled) is not bool):
        raise ValueError("Invalid refresh interval, priority, timeout or enabled status")
    if (host == "iptv-epg.org" or host.endswith(".iptv-epg.org")) and interval < 4:
        raise ValueError("Use an interval of at least four hours for IPTV-EPG.org")
    return url, dict(name=name.strip(), countries=list(dict.fromkeys(countries)), intervalHours=interval,
                     priority=priority, enabled=enabled, timeout=timeout)


class BoundedXML:
    def __init__(self, stream, limit, deadline):
        self.stream, self.limit, self.deadline = stream, limit, deadline
        self.size = 0
        self.last_record = 0

    def read(self, count):
        if time.monotonic() >= self.deadline:
            raise TimeoutError("XMLTV parsing timed out")
        chunk = self.stream.read(min(count, self.limit - self.size + 1))
        self.size += len(chunk)
        if self.size - self.last_record > 4 * MIB:
            raise ValueError("XMLTV element exceeds the size limit")
        if self.size > self.limit:
            raise ValueError("XMLTV exceeds the decompressed size limit")
        return chunk


def records(handle, start=None, *, limit=XML_LIMIT):
    start = start or engine.now()
    deadline = time.monotonic() + 420
    handle.seek(0)
    compressed = handle.read(2) == b"\x1f\x8b"
    handle.seek(0)
    stream = gzip.GzipFile(fileobj=handle) if compressed else handle
    root = None
    depth = 0
    keep_from = start - timedelta(days=1)
    keep_to = start + timedelta(days=14)
    reader = BoundedXML(stream, limit, deadline)
    try:
        for event, node in iterparse(reader, ("start", "end"),
                                     forbid_dtd=False, forbid_entities=True, forbid_external=True):
            if event == "start":
                depth += 1
                if depth > 32:
                    raise ValueError("XMLTV exceeds the maximum element depth")
                if root is None:
                    root = node
                    if node.tag != "tv":
                        raise ValueError("Expected XMLTV tv root")
                continue
            if depth == 2:
                reader.last_record = reader.size
                if node.tag == "channel":
                    cid = node.get("id", "")
                    if 0 < len(cid) <= 512:
                        label = node.find("display-name")
                        name = ((label.text if label is not None else None) or cid).strip()[:512]
                        lang = label.get("lang", "")[:16] if label is not None else ""
                        indexed_name = re.sub(r"^[A-Z]{2}\s+[-–]\s+", "", name)
                        yield "channel", (cid, name, normalize(indexed_name), lang)
                elif node.tag == "programme":
                    row = programme_row(node, keep_from, keep_to)
                    if row:
                        yield "programme", row
                root.remove(node)
                node.clear()
            depth -= 1
    finally:
        if compressed:
            stream.close()


def programme_row(node, keep_from, keep_to):
    cid = node.get("channel", "")
    title = (node.findtext("title") or "").strip()
    if not title or title.casefold() in engine.MEXICO_PLACEHOLDERS or not 0 < len(cid) <= 512:
        return None
    try:
        start = engine.xmltv_time(node.get("start", ""))
        stop = engine.xmltv_time(node.get("stop", ""))
    except ValueError:
        return None
    if stop <= start or stop <= keep_from or start >= keep_to or stop - start > timedelta(days=1):
        return None
    entry = ET.Element("programme", channel=cid, start=node.get("start"), stop=node.get("stop"))
    for tag, limit in (("title", 512), ("sub-title", 512), ("desc", 8192), ("category", 256)):
        for field in node.findall(tag)[:4]:
            if field.text:
                ET.SubElement(entry, tag, {k: v[:16] for k, v in field.attrib.items() if k == "lang"}).text = field.text[:limit]
    return cid, int(start.timestamp()), int(stop.timestamp()), zlib.compress(ET.tostring(entry), 1)


def stage(handle, source, generation):
    # Batched transactions expose no part of the staging generation to readers.
    channels, programmes = [], []

    def flush():
        with database() as db:
            db.executemany("INSERT OR IGNORE INTO epg_bulk_channels VALUES (?,?,?,?,?,?)", channels)
            db.executemany("INSERT OR IGNORE INTO epg_bulk_programmes VALUES (?,?,?,?,?,?)", programmes)
        channels.clear()
        programmes.clear()

    for kind, row in records(handle):
        (channels if kind == "channel" else programmes).append((source, generation, *row))
        if len(channels) + len(programmes) >= BATCH:
            flush()
    flush()
    return metrics(source, generation)


def metrics(source, generation):
    with database() as db:
        channels = db.execute("SELECT COUNT(*) FROM epg_bulk_channels WHERE source=? AND generation=?",
                              (source, generation)).fetchone()[0]
        count, begins, ends, size, usable = db.execute("""
            SELECT COUNT(*),MIN(p.start),MAX(p.stop),COALESCE(SUM(length(p.body)),0),
                COUNT(CASE WHEN p.stop>? THEN 1 END)
            FROM epg_bulk_programmes p JOIN epg_bulk_channels c USING(source,generation,id)
            WHERE p.source=? AND p.generation=?""", (time.time(), source, generation)).fetchone()
    if not channels or not usable:
        raise ValueError("XMLTV contains no declared channels with current or upcoming programmes")
    return dict(channels=channels, programmes=count, coverageStart=begins, coverageEnd=ends, cacheBytes=size)


def purge(source, generation):
    if not generation:
        return
    for table, key in (("epg_bulk_programmes", "id,start"), ("epg_bulk_channels", "id")):
        while True:
            with database() as db:
                changed = db.execute(f"""DELETE FROM {table} WHERE source=? AND generation=? AND ({key}) IN (
                    SELECT {key} FROM {table} WHERE source=? AND generation=? LIMIT 4000)""",
                                     (source, generation, source, generation)).rowcount
            if not changed:
                break


def claim():
    now = time.time()
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        if db.execute("SELECT 1 FROM epg_bulk_sources WHERE lease_until>? LIMIT 1", (now,)).fetchone():
            return None
        db.execute("DELETE FROM epg_bulk_test_leases WHERE expires<=?", (now,))
        row = db.execute("""SELECT * FROM epg_bulk_sources s WHERE next<=? AND lease_until<=?
            AND json_extract(body,'$.enabled')=1 AND NOT EXISTS (
                SELECT 1 FROM epg_bulk_test_leases t WHERE t.url=s.url
            ) ORDER BY next,id LIMIT 1""", (now, now)).fetchone()
        if row is None:
            return None
        lease = uuid4().hex
        db.execute("UPDATE epg_bulk_sources SET lease=?,lease_until=?,status='downloading' WHERE id=?",
                   (lease, now + 1200, row["id"]))
        return {**row, "lease": lease, "abandoned": row["lease"]}


def refresh(source):
    sid, lease = source["id"], source["lease"]
    options = json.loads(source["body"])
    started = time.monotonic()
    try:
        purge(sid, source.get("abandoned"))
        with tempfile.TemporaryFile() as handle:
            validators = {key: source[value] for key, value in (("If-None-Match", "etag"), ("If-Modified-Since", "modified"))
                          if source["generation"] and source[value]}
            status, size, headers = download_file(source["url"], handle, limit=DOWNLOAD_LIMIT,
                                                  timeout=options["timeout"], validators=validators)
            download_seconds = round(time.monotonic() - started, 2)
            stats = json.loads(source["stats"])
            if status == 200:
                handle.seek(0)
                digest = hashlib.file_digest(handle, "sha256").hexdigest()
                handle.seek(0)
                if source["generation"] and digest == stats.get("digest"):
                    status = 304
                else:
                    stats = {**stage(handle, sid, lease), "downloadBytes": size, "digest": digest}
            if status == 304 and not source["generation"]:
                raise ValueError("Source returned no data without an existing cache")
            stats["downloadSeconds"] = download_seconds
            stats["durationSeconds"] = round(time.monotonic() - started, 2)
            with database() as db:
                published = db.execute("""UPDATE epg_bulk_sources SET generation=?,previous_generation=?,stats=?,status='ready',
                    etag=?,modified=?,successful=?,next=?,error=NULL,failures=0,lease=NULL,lease_until=0
                    WHERE id=? AND lease=? AND url=?""", (
                    lease if status == 200 else source["generation"],
                    source["generation"] if status == 200 else source["previous_generation"], json.dumps(stats),
                    headers.get("ETag") or (source["etag"] if status == 304 else None),
                    headers.get("Last-Modified") or (source["modified"] if status == 304 else None),
                    engine.now().isoformat(), time.time() + options["intervalHours"] * 3600,
                    sid, lease, source["url"])).rowcount
    except Exception as error:
        message = str(error)[:240] if isinstance(error, (ValueError, TimeoutError)) else type(error).__name__
        with database() as db:
            db.execute("""UPDATE epg_bulk_sources SET status='error',error=?,failures=failures+1,
                next=?,lease=NULL,lease_until=0 WHERE id=? AND lease=?""",
                (message, time.time() + (options["intervalHours"] * 3600 if source["failures"] >= 3
                                         else min(options["intervalHours"] * 3600, 900 * 2 ** source["failures"])),
                 sid, lease))
        purge(sid, lease)
        detail = " ".join(str(error).split())
        detail = re.sub(r"https?://\S+", "<source>", detail)[:200]
        LOG.warning("Bulk EPG source %s failed: %s%s", sid, type(error).__name__,
                    f": {detail}" if detail else "")
        return False
    if status == 200:
        purge(sid, source["previous_generation"] if published else lease)
    return bool(published)


def worker():
    while True:
        try:
            source = claim()
            if source:
                refresh(source)
            else:
                cleanup_orphan()
                time.sleep(10)
        except Exception:
            LOG.exception("Bulk EPG worker iteration failed")
            time.sleep(20)

# A canonical main SD feed may share the provider's exact channel-level XMLTV ID.
# Any explicitly regional, affiliate or shifted variant requires its own exact ID.
CATALOG_JOIN = """
    JOIN epg_bulk_channels bc ON bc.source=s.id AND bc.generation=s.generation
      AND bc.id IN (c.id, CASE WHEN substr(c.id,-3)='@SD'
          AND json_extract(c.body,'$.feed.isPrimary')=1
          AND COALESCE(json_extract(c.body,'$.feed.regionLabel'),'') IN ('','SD')
          AND COALESCE(json_extract(c.body,'$.scope'),'') NOT IN ('local','regional')
          AND COALESCE(json_extract(c.body,'$.feed.isInternational'),0)=0
          THEN substr(c.id,1,length(c.id)-3) END)
"""
CATALOG_COUNTRY = """(json_array_length(json_extract(s.body,'$.countries'))=0 OR EXISTS (
    SELECT 1 FROM json_each(s.body,'$.countries') country
    WHERE instr(','||c.feed_countries||',', ','||country.value||',')>0))"""
POTENTIAL_SQL = f"""EXISTS (SELECT 1 FROM epg_bulk_sources s {CATALOG_JOIN}
    WHERE json_extract(s.body,'$.enabled')=1 AND {CATALOG_COUNTRY})"""


def feed_keys(ch):
    feed_id = ch.get("sourceFeedId") or ch["id"]
    feed = ch.get("feed") or {}
    keys = [feed_id]
    if (feed_id.endswith("@SD") and feed.get("isPrimary") and feed.get("regionLabel", "") in {"", "SD"}
            and ch.get("scope") not in {"local", "regional"} and not feed.get("isInternational")):
        keys.append(feed_id[:-3])
    return keys


def sources_for(db, ch, manual=False):
    feed = ch.get("feed") or {}
    countries = set(feed.get("countryCodes") or []) | {feed.get("countryCode")}
    sources = db.execute("""SELECT * FROM epg_bulk_sources WHERE generation IS NOT NULL
        AND json_extract(body,'$.enabled')=1 ORDER BY json_extract(body,'$.priority'),id""")
    for row in sources:
        options = json.loads(row["body"])
        match = not options["countries"] or bool(countries.intersection(options["countries"]))
        if match or manual:
            yield row, options, match


def channel_rows(db, source, ch, query="", exact_only=False, preferred_key=None):
    keys = feed_keys(ch)
    slot_list = ",".join("?" for _ in keys)
    params = [source["id"], source["generation"]]
    if exact_only:
        where, params = f"id IN ({slot_list})", [*params, *keys]
    elif query:
        where, params = "(instr(lower(id),lower(?))>0 OR instr(lower(name),lower(?))>0)", [*params, query, query]
    else:
        where, params = (f"(id IN ({slot_list}) OR normalized=? OR id=?)",
                         [*params, *keys, normalize(ch["name"]), preferred_key])
    return db.execute(f"""SELECT * FROM epg_bulk_channels WHERE source=? AND generation=? AND {where}
        ORDER BY CASE WHEN id=? THEN 0 WHEN id IN ({slot_list}) THEN 1 ELSE 2 END, id LIMIT 24""",
        [*params, keys[0], *keys])


def schedule(db, source, key, start, end):
    if not source["generation"]:
        return {}
    rows = db.execute("""SELECT p.start,p.stop,p.body FROM epg_bulk_programmes p
        JOIN epg_bulk_channels c USING(source,generation,id)
        WHERE p.source=? AND p.generation=? AND p.id=? AND p.start>=? AND p.start<? AND p.stop>?
        ORDER BY p.start LIMIT 4096""",
        (source["id"], source["generation"], key, int(start.timestamp()) - 86400,
         int(end.timestamp()), int(start.timestamp())))
    result = {}
    previous_stop = 0
    for row in rows:
        if row["start"] < previous_stop:
            continue
        entry = ET.fromstring(zlib.decompress(row["body"]))
        result[engine.xmltv_time(entry.get("start"))] = entry
        previous_stop = row["stop"]
    return result


def exact_schedules(db, ch, start, end):
    sources = list(sources_for(db, ch))
    for key in feed_keys(ch):
        for source, options, _ in sources:
            guide = schedule(db, source, key, start, end)
            if guide:
                yield source, options, key, guide


def cleanup_orphan():
    # Provider deletion and URL changes make the old generation unreachable immediately.
    # Clean it outside the API transaction in short batches.
    with database() as db:
        orphan = db.execute("""SELECT source,generation FROM (
            SELECT DISTINCT source,generation FROM epg_bulk_channels
        ) c WHERE NOT EXISTS (SELECT 1 FROM epg_bulk_sources s WHERE s.id=c.source AND (s.generation=c.generation
            OR s.previous_generation=c.generation OR (s.lease=c.generation AND s.lease_until>?))) LIMIT 1""",
            (time.time(),)).fetchone()
        if orphan is None:
            orphan = db.execute("SELECT id,lease FROM epg_bulk_sources WHERE lease IS NOT NULL AND lease_until<=? LIMIT 1",
                                (time.time(),)).fetchone()
    if orphan:
        purge(*orphan)


def public_source(db, row):
    settings = json.loads(row["body"])
    stats = json.loads(row["stats"])
    stats.pop("digest", None)
    matched = verified = 0
    if row["generation"]:
        matched, verified = db.execute(f"""SELECT COUNT(DISTINCT c.id), COUNT(DISTINCT CASE WHEN EXISTS (
            SELECT 1 FROM epg_bulk_programmes p WHERE p.source=bc.source AND p.generation=bc.generation
            AND p.id=bc.id AND p.start<? AND p.stop>?) THEN c.id END)
            FROM catalog c JOIN epg_bulk_sources s ON s.id=? {CATALOG_JOIN}
            WHERE {CATALOG_COUNTRY}""", (
                time.time() + 3 * 86400, time.time(), row["id"])).fetchone()
    cache = ("empty" if not row["generation"] else "expired" if (stats.get("coverageEnd") or 0) <= time.time()
             else "last_known_good" if row["error"] or row["next"] <= time.time() else "fresh")
    return dict(id=row["id"], url=row["url"], **settings, status=row["status"], stats=stats,
                lastError=row["error"], lastSuccessfulRefresh=row["successful"],
                nextRefresh=row["next"] if settings["enabled"] else None,
                cache=cache, matchedFeeds=matched, verifiedMappings=verified)


def test_source(url, timeout):
    with tempfile.TemporaryFile() as handle:
        _, size, _ = download_file(url, handle, limit=DOWNLOAD_LIMIT, timeout=timeout)
        handle.seek(0)
        channels, available = set(), set()
        count = 0
        earliest, latest = None, None
        now = time.time()
        for kind, row in records(handle):
            if kind == "channel":
                channels.add(row[0])
            else:
                count += 1
                earliest = row[1] if earliest is None else min(earliest, row[1])
                latest = row[2] if latest is None else max(latest, row[2])
                if row[2] > now:
                    available.add(row[0])
        if not channels.intersection(available):
            raise ValueError("XMLTV contains no declared channels with current or upcoming programmes")
        return dict(channels=len(channels), programmes=count, coverageStart=earliest, coverageEnd=latest,
                    downloadBytes=size)
