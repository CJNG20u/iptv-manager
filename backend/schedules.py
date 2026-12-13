import gzip
import hashlib
import io
import json
import tempfile
from datetime import timedelta
from functools import lru_cache
from pathlib import Path
from xml.etree import ElementTree as ET

from . import bulk_epg, cancellation, engine, regional_epg
from .network import download
from .store import channel, database, get, put, timestamp

MAX_GUIDE = engine.MAX_GUIDE
DEFAULT_REQUEST_TIMEOUT = 15000
# Site configs can request longer per-request timeouts. The grabber CLI
# overrides every site, so keep the known slow providers above that floor.
PROVIDER_REQUEST_TIMEOUTS = {"distro.tv": 60000}


def unpack(payload):
    if payload.startswith(b"\x1f\x8b"):
        with gzip.GzipFile(fileobj=io.BytesIO(payload)) as handle:
            return handle.read(MAX_GUIDE + 1)
    return payload


def identity(site, key, feed, url=""):
    return hashlib.sha256(json.dumps([site, key, feed, url], sort_keys=True).encode()).hexdigest()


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
    if site.startswith("bulk:"):
        source = db.execute("""SELECT * FROM epg_bulk_sources WHERE id=?
            AND json_extract(body,'$.enabled')=1""", (site[5:],)).fetchone()
        return (bulk_epg.schedule(db, source, key, start, end), source["successful"]) if source else ({}, None)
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
            payload = engine.grab_compatible_guide(
                batch, Path(scratch), min(300, 40 + 20 * len(batch)), start,
                previous_date=True, days=days, cancelled=cancelled,
                request_timeout=PROVIDER_REQUEST_TIMEOUTS.get(site, DEFAULT_REQUEST_TIMEOUT))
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


def timeline(cid, guide, primary, lookup):
    origins = getattr(guide, "origins", {})
    names = {site: lookup(site) for site in {primary, *(site for site, _, _ in origins.values())}}
    return [programme(cid, guide[slot], names[origins[slot][0] if slot in origins else primary])
            for slot in sorted(guide)]


def candidates(db, ch, start, days=3, query="", manual=False):
    feed = ch.get("sourceFeedId") or ch["id"]
    out = []
    config = ch.get("epgOverride") or {}
    alias = verified_alias(db, ch)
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
    for source, options, country_match in bulk_epg.sources_for(db, ch, manual=manual and bool(query)):
        site = "bulk:" + source["id"]
        for row in bulk_epg.channel_rows(db, source, ch, query,
                preferred_key=(config.get("providerChannelId") if config.get("providerId") == site else
                               alias["providerChannelId"] if alias and alias["providerId"] == site
                               and alias["feedId"] == feed else None)):
            key = row["id"]
            exact = key in bulk_epg.feed_keys(ch) and country_match
            remembered = bool(alias and alias["feedId"] == feed and alias["providerId"] == site
                              and alias["providerChannelId"] == key)
            entries = bulk_epg.schedule(db, source, key, start, window(start, days))
            status = ("exact_match" if exact or remembered else "possible_match" if country_match else "country_mismatch")
            if not entries:
                status = "missing_schedule"
            out.append(dict(suggestionId=identity(site, key, feed), providerId=site, providerName=options["name"],
                            providerChannelName=row["name"], providerChannelId=key, exactXmltvId=feed,
                            countryCode=ch["countryCode"] if country_match else ",".join(options["countries"]),
                            countryName=ch["countryName"] if country_match else ", ".join(options["countries"]),
                            countryFlag=ch["countryFlag"] if country_match else "",
                            language=row["language"] or ch["language"], regionalFeed=ch["feed"]["regionLabel"],
                            timezone=ch["feed"]["timezone"], timezoneOffsetHours=ch["feed"]["timezoneOffsetHours"],
                            identityConfidence=100 if exact or remembered else 45, scheduleAvailable=bool(entries),
                            scheduleCoverageHours=round(sum((engine.xmltv_time(entry.get("stop")) - slot).total_seconds()
                                                           for slot, entry in entries.items()) / 3600, 2),
                            availableScheduleDates=[(start + timedelta(days=d)).date().isoformat()
                                                    for d in sorted(engine.schedule_days(entries, start))],
                            currentProgramme=next((programme(ch["id"], entry, options["name"]) for slot, entry in entries.items()
                                                   if slot <= start < engine.xmltv_time(entry.get("stop"))), None),
                            upcomingProgramme=next((programme(ch["id"], entry, options["name"]) for slot, entry in entries.items()
                                                    if slot > start), None),
                            lastSuccessfulRetrieval=source["successful"], matchStatus=status,
                            matchReason=("Exact feed XMLTV ID or canonical main SD ID" if exact else
                                         "Previously verified for this feed" if remembered else
                                         "Check country, regional feed and programme times before selecting"),
                            rankScore=(110 if exact else 90 if remembered else 40 if country_match else 25)
                            if entries else 15,
                            provenance="verified_backend"))
            if len(out) >= 60:
                break
        if len(out) >= 60:
            break
    return sorted(out, key=lambda candidate: (
        not (config.get("locked") and candidate["suggestionId"] == config.get("selectedSuggestionId")),
        -candidate["rankScore"],
    ))


def verified_alias(db, ch):
    # Channel-level approval follows the exact feed. Playlist overrides remain local to the item.
    return get(db, "epg_verified_alias", ch["id"])


def remember_verified_alias(db, ch, config, start):
    site = config.get("providerId") or ""
    key = config.get("providerChannelId")
    feed = ch.get("sourceFeedId") or ch["id"]
    if (config.get("approved") and not config.get("removed") and site.startswith("bulk:") and key
            and config.get("selectedSuggestionId") == identity(site, key, feed)):
        country_match = any(source["id"] == site[5:] for source, _, _ in bulk_epg.sources_for(db, ch))
        guide, _ = cached(db, site, feed, key, start, window(start, 3)) if country_match else ({}, None)
        if guide:
            put(db, "epg_verified_alias", {"id": ch["id"], "feedId": feed, "providerId": site,
                                           "providerChannelId": key, "verifiedAt": start.isoformat()})


def has_potential(db, ch, config, mode="automatic"):
    if config.get("removed"):
        return False
    if config.get("selectedSuggestionId") or config.get("customXmltvUrl") or config.get("fallbackProviderIds"):
        return True
    if config.get("locked") or mode != "automatic":
        return False
    feed = ch.get("sourceFeedId") or ch["id"]
    if mappings(feed):
        return True
    alias = verified_alias(db, ch)
    for source, _, _ in bulk_epg.sources_for(db, ch):
        if alias and alias["feedId"] == feed and alias["providerId"] == "bulk:" + source["id"]:
            if db.execute("SELECT 1 FROM epg_bulk_channels WHERE source=? AND generation=? AND id=?",
                          (source["id"], source["generation"], alias["providerChannelId"])).fetchone():
                return True
        if next(iter(bulk_epg.channel_rows(db, source, ch)), None):
            return True
    return False


def provider_name(db, site):
    if site and site.startswith("bulk:"):
        row = db.execute("SELECT body FROM epg_bulk_sources WHERE id=?", (site[5:],)).fetchone()
        if row:
            return json.loads(row["body"])["name"]
    return site


def requested_identity(ch, config):
    """Resolve the configured provider and its channel ID without reading a guide."""
    if not config.get("approved") or config.get("removed"):
        return None, None
    feed = ch.get("sourceFeedId") or ch["id"]
    site = config.get("providerId") or ""
    key = config.get("providerChannelId")
    primary = config.get("selectedSuggestionId")
    url = config.get("customXmltvUrl")
    if url and config.get("exactXmltvId"):
        site, key = "custom", config["exactXmltvId"]
    elif site.startswith("bulk:"):
        if not key or primary != identity(site, key, feed):
            return None, None
    else:
        match = next(((provider, row.get("site_id")) for provider, row in mappings(feed)
                      if identity(provider, row.get("site_id"), feed) == primary), None)
        if not match:
            return None, None
        site, key = match
    return site, key


def requested_mapping(db, ch, config, start, end):
    """Check the selected source itself, without accepting an automatic fallback."""
    site, key = requested_identity(ch, config)
    if not site:
        return {}, None, None, None
    feed = ch.get("sourceFeedId") or ch["id"]
    url = config.get("customXmltvUrl") if site == "custom" else None
    guide, fetched = cached(db, site, feed, key, start, end, url or "")
    return guide, site, fetched, key


def selected(db, ch, item, mode, start, end):
    guide, site, fetched, _ = selected_mapping(db, ch, item, mode, start, end)
    return guide, site, fetched


def playlist_item_mode(item, mode):
    if item.get("followVerifiedFeedEpg") is True and not item.get("epgOverride"):
        return "automatic"
    return mode


class CompositeGuide(dict):
    """Track the origin of each retained programme without changing guide consumers."""

    def __init__(self):
        super().__init__()
        self.origins = {}

    def merge(self, schedule, provider, key):
        engine.merge_schedule(self, schedule)
        self.origins.update((slot, (provider, key, 0)) for slot in schedule
                            if slot not in self.origins and self.get(slot) is schedule[slot])


def contributors(guide, provider, key):
    origins = getattr(guide, "origins", {})
    sources = dict.fromkeys(origins[slot] for slot in sorted(origins))
    if not sources and guide and provider:
        sources[(provider, key, 0)] = None
    return [dict(providerId=site, providerChannelId=source_key, shiftHours=shift)
            for site, source_key, shift in sources]


def selected_mapping(db, ch, item, mode, start, end):
    mode = playlist_item_mode(item, mode)
    feed = ch.get("sourceFeedId") or ch["id"]
    config = item.get("epgOverride") or ch.get("epgOverride") or {}
    if config.get("removed"):
        return {}, None, None, None
    primary = config.get("selectedSuggestionId")
    fallbacks = config.get("fallbackProviderIds", [])
    requested = requested_mapping(db, ch, config, start, end) if primary or config.get("customXmltvUrl") else ({}, None, None, None)
    guide, site, _, _ = requested
    if (guide or config.get("verificationPending") or
            site == "custom" and (config.get("locked") or mode != "automatic") or
            site and site.startswith("bulk:") and config.get("locked") and not fallbacks):
        return requested

    choices = mappings(feed)
    allowed = fallbacks
    explicit = [(site, row) for candidate in allowed for site, row in choices
                if identity(site, row.get("site_id"), feed) == candidate]
    for site, row in explicit:
        provider_key = row.get("site_id")
        guide, fetched = cached(db, site, feed, provider_key, start, end)
        if guide:
            return guide, site, fetched, provider_key
    if config.get("locked") or mode != "automatic":
        return {}, None, None, None

    # A full XMLTV feed ID outranks aliases. Keep existing curated schedules
    # ahead of the less specific canonical-main fallback.
    bulk = next(bulk_epg.exact_schedules(db, ch, start, end), None)
    if bulk and bulk[2] == feed:
        source, _, key, guide = bulk
        return guide, "bulk:" + source["id"], source["successful"], key
    merged, provider, successful, selected_key = CompositeGuide(), None, None, None
    for site, row in choices:
        provider_key = row.get("site_id")
        schedule, fetched = cached(db, site, feed, provider_key, start, end)
        if schedule:
            merged.merge(schedule, site, provider_key)
            if not provider:
                provider, successful, selected_key = site, fetched, provider_key
            if engine.has_current_programme(merged, start) and len(engine.schedule_days(merged, start)) >= min(3, (end.date() - start.date()).days):
                break
    if not merged:
        if bulk:
            source, _, key, guide = bulk
            return guide, "bulk:" + source["id"], source["successful"], key
        alias = verified_alias(db, ch)
        if alias and alias["feedId"] == feed:
            site, key = alias["providerId"], alias["providerChannelId"]
            if any(source["id"] == site[5:] for source, _, _ in bulk_epg.sources_for(db, ch)):
                guide, fetched = cached(db, site, feed, key, start, end)
                if guide:
                    return guide, site, fetched, key
    if not config and mode == "automatic" and feed == engine.AZTECA_DELAYED:
        # Use the known national feed's metadata, never the delayed feed's country/region
        # with a rewritten ID. Only the exact national input may be shifted here.
        national_feed = channel(db, engine.AZTECA_NATIONAL)
        if national_feed:
            national, national_provider, national_fetch, national_key = selected_mapping(
                db, {**national_feed, "epgOverride": None}, {}, mode, start - timedelta(hours=1), end)
        else:
            national, national_provider, national_fetch, national_key = CompositeGuide(), None, None, None
            for site, row in mappings(engine.AZTECA_NATIONAL):
                provider_key = row.get("site_id")
                entries, fetched = cached(db, site, engine.AZTECA_NATIONAL, provider_key,
                                          start - timedelta(hours=1), end)
                if entries:
                    national.merge(entries, site, provider_key)
                    if national_key is None:
                        national_provider, national_fetch, national_key = site, fetched, provider_key
        all_entries = {engine.AZTECA_NATIONAL: national, feed: merged}
        engine.apply_verified_delay(all_entries, {feed}, start, end)
        merged = all_entries[feed]
        for slot in merged.keys() - merged.origins.keys():
            original = slot - timedelta(hours=1)
            site, key, shift = getattr(national, "origins", {}).get(
                original, (national_provider, national_key, 0))
            merged.origins[slot] = (site, key, shift + 1)
        if merged and not provider:
            provider, successful, selected_key = "Azteca Uno +1h", national_fetch, national_key
    return merged, provider, successful, selected_key
