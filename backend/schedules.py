import gzip
import hashlib
import io
import json
import tempfile
from datetime import timedelta
from functools import lru_cache
from pathlib import Path
from xml.etree import ElementTree as ET

from . import cancellation, engine, regional_epg
from .network import download
from .store import database, timestamp

MAX_GUIDE = engine.MAX_GUIDE


def unpack(payload):
    if payload.startswith(b"\x1f\x8b"):
        with gzip.GzipFile(fileobj=io.BytesIO(payload)) as handle:
            return handle.read(MAX_GUIDE + 1)
    return payload


def identity(site, key, feed, url=""):
    return hashlib.sha256(json.dumps([site, key, feed, url]).encode()).hexdigest()


@lru_cache(maxsize=1)
def provider_index():
    ids = set()
    for path in (engine.EPG / "sites").glob("*/*.channels.xml"):
        try:
            ids.update(row.get("xmltv_id") for row in ET.parse(path).getroot().findall("channel"))
        except ET.ParseError:
            continue
    ids.update(row["channel"] for row in json.loads(engine.OVERRIDES.read_text()))
    ids.update(feed for _, feeds in regional_epg.SOURCES.values() for feed in feeds)
    return engine.discover_providers(dict.fromkeys(ids - {None}))


@lru_cache(maxsize=50000)
def mappings(feed):
    candidates = [(site, rows[feed]) for site, rows in provider_index().items() if feed in rows]
    primary = ("tvpassport.com" if feed == "Azteca7.mx@SD" else
               "mi.tv" if feed in engine.MEXICO_REPAIR_IDS else "")
    return sorted(candidates, key=lambda pair: (pair[0] != primary,
                  engine.PROVIDER_PRIORITY.get(pair[0], 2), pair[0]))


def window(start, days):
    return start.replace(hour=0, minute=0, second=0, microsecond=0) + timedelta(days=days)


def save(db, site, feed, key, payload, url=""):
    db.execute("INSERT OR REPLACE INTO schedules VALUES (?,?,?)",
               (identity(site, key, feed, url), timestamp(), gzip.compress(payload, mtime=0)))


def cached(db, site, feed, key, start, end, url=""):
    row = db.execute("SELECT fetched,guide FROM schedules WHERE id=?",
                     (identity(site, key, feed, url),)).fetchone()
    if not row:
        return {}, None
    schedule = engine.read_programmes(unpack(row["guide"]), {feed}, start, end)
    return schedule.get(feed, {}), row["fetched"]


def retrieve(site, batch, start, days, cancelled=None):
    cancellation.check(cancelled)
    if site in regional_epg.SOURCES:
        payload = regional_epg.grab(site, batch, download, start, cancelled=cancelled)
    else:
        with tempfile.TemporaryDirectory() as scratch:
            payload = engine.grab_compatible_guide(batch, Path(scratch), min(300, 40 + 20 * len(batch)),
                                                   start, previous_date=True, days=days, cancelled=cancelled)
    cancellation.check(cancelled)
    schedules = engine.read_programmes(payload, batch, start, window(start, days))
    with database() as db:
        for feed, entries in schedules.items():
            root = ET.Element("tv")
            ET.SubElement(root, "channel", id=feed)
            root.extend(entries.values())
            save(db, site, feed, batch[feed].get("site_id"), ET.tostring(root))
    return schedules


def retrieve_custom(url, feed, key, start, days, payload=None, cancelled=None):
    cancellation.check(cancelled)
    root = engine.parse_guide(unpack(download(url) if payload is None else payload))
    cancellation.check(cancelled)
    entries = engine.select_programmes(root, {key}, start, window(start, days)).get(key, {})
    if entries:
        result = ET.Element("tv")
        ET.SubElement(result, "channel", id=feed)
        for entry in entries.values():
            entry.set("channel", feed)
            result.append(entry)
        with database() as db:
            save(db, "custom", feed, key, ET.tostring(result), url)
    return bool(entries)


def programme(feed, entry, provider):
    start, end = (engine.xmltv_time(entry.attrib[key]) for key in ("start", "stop"))
    return dict(id=f"{feed}-{start.isoformat()}", channelId=feed, title=entry.findtext("title"),
                description=entry.findtext("desc", ""), category=entry.findtext("category", ""),
                startTime=start.isoformat(), endTime=end.isoformat(),
                durationMin=(end-start).total_seconds() / 60, providerName=provider)


def candidates(db, ch, start, days=3):
    feed = ch.get("sourceFeedId") or ch["id"]
    out = []
    for site, mapping in mappings(feed):
        key = mapping.get("site_id")
        entries, fetched = cached(db, site, feed, key, start, window(start, days))
        slots = sorted(entries)
        current = next((programme(ch["id"], entries[t], site) for t in slots
                        if t <= start < engine.xmltv_time(entries[t].attrib["stop"])), None)
        upcoming = next((programme(ch["id"], entries[t], site) for t in slots if t > start), None)
        offset = ch["feed"]["timezoneOffsetHours"]
        out.append(dict(suggestionId=identity(site, key, feed), providerId=site, providerName=site,
                        providerChannelName=mapping.text or key, providerChannelId=key, exactXmltvId=feed,
                        countryCode=ch["countryCode"], countryName=ch["countryName"], countryFlag=ch["countryFlag"],
                        language=mapping.get("lang") or ch["language"], regionalFeed=ch["feed"]["regionLabel"],
                        timezone=ch["feed"]["timezone"], timezoneOffsetHours=offset, identityConfidence=100,
                        scheduleAvailable=bool(entries), scheduleCoverageHours=round(sum(
                        (engine.xmltv_time(entries[t].attrib["stop"]) - t).total_seconds() for t in slots) / 3600, 2),
                        availableScheduleDates=[(start + timedelta(days=d)).date().isoformat()
                                                for d in sorted(engine.schedule_days(entries, start))],
                        currentProgramme=current, upcomingProgramme=upcoming,
                        lastSuccessfulRetrieval=fetched, matchStatus="exact_match" if entries else "missing_schedule",
                        matchReason="Exact feed ID or curated provider mapping", rankScore=100 if entries else 50,
                        provenance="verified_backend"))
    return sorted(out, key=lambda candidate: -candidate["rankScore"])


def selected(db, ch, item, mode, start, end):
    feed = ch.get("sourceFeedId") or ch["id"]
    config = item.get("epgOverride") or ch.get("epgOverride") or {}
    if config.get("removed"):
        return {}, None, None
    if config.get("customXmltvUrl") and config.get("approved"):
        guide, fetched = cached(db, "custom", feed, config["exactXmltvId"], start, end, config["customXmltvUrl"])
        return guide, "custom", fetched
    choices = mappings(feed)
    primary = config.get("selectedSuggestionId")
    fallbacks = config.get("fallbackProviderIds", [])
    if primary or config.get("locked") or mode != "automatic":
        allowed = ([primary] if config.get("approved") else []) + fallbacks
        choices = [(site, row) for candidate in allowed for site, row in choices
                   if identity(site, row.get("site_id"), feed) == candidate]
    merged, provider, successful = {}, None, None
    for site, row in choices:
        schedule, fetched = cached(db, site, feed, row.get("site_id"), start, end)
        if schedule:
            engine.merge_schedule(merged, schedule)
            if not provider:
                provider, successful = site, fetched
            if engine.has_current_programme(merged, start) and len(engine.schedule_days(merged, start)) >= min(3, (end.date() - start.date()).days):
                break
    if not config and mode == "automatic" and feed == engine.AZTECA_DELAYED:
        national, _, national_fetch = selected(db, {**ch, "sourceFeedId": engine.AZTECA_NATIONAL}, {}, mode,
                                  start - timedelta(hours=1), end)
        all_entries = {engine.AZTECA_NATIONAL: national, feed: merged}
        engine.apply_verified_delay(all_entries, {feed}, start, end)
        merged = all_entries[feed]
        provider = provider or ("Azteca Uno +1h" if merged else None)
        successful = successful or (national_fetch if merged else None)
    return merged, provider, successful
