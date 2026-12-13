"""Shared catalog filtering, EPG serialization and discovery scope helpers."""
import json
import math
import threading
import time
from typing import NamedTuple

from . import bulk_epg, engine, epg_verification, reliability, schedules, store
from .store import channel, collect, get

EPG_FILTERS = {"potential", "verified", "has_epg", "partial", "missing", "not_tested"}
VERIFIED_EPG_STATUSES = ("verified", "partial")
FAILED_STREAMS = ("unavailable", "timeout", "unsupported", "authentication_required")
WORKSPACE_CACHE_SECONDS = 10
_WORKSPACE_CACHE_LOCK = threading.Lock()
_WORKSPACE_CACHE = None


def feed_id(ch):
    return ch.get("sourceFeedId") or ch["id"]


def workspace_extra_ids(db):
    """Channels beyond playlist membership that the Workspace Overview exposes."""
    ids = {row[0] for row in db.execute("""SELECT id FROM documents WHERE kind='channel'
        AND (json_extract(body,'$.streamStatus')='verified' OR json_type(body,'$.epgOverride')='object')""")}
    ids.update(row[0] for row in db.execute("""SELECT result.key FROM documents run,
        json_each(run.body,'$.results') result WHERE run.kind='discovery'
        AND (json_extract(result.value,'$.streamVerified')=1 OR json_extract(result.value,'$.epgVerified')=1)"""))
    return ids


def workspace_channel_ids(db):
    """Every stable channel ID represented by the Workspace Overview state."""
    ids = {item["channelId"] for playlist in collect(db, "playlist") for item in playlist.get("items", [])
           if isinstance(item.get("channelId"), str)}
    ids.update(workspace_extra_ids(db))
    return ids


def channel_country_codes(ch):
    """The country shown in the workspace, with feed metadata only as a fallback."""
    code = ch.get("countryCode")
    if code:
        return {code}
    feed = ch.get("feed") or {}
    codes = set(feed.get("countryCodes") or [])
    if feed.get("countryCode"):
        codes.add(feed["countryCode"])
    return codes


def _workspace_matches(ch, filters):
    query = filters.get("q") or ""
    if query:
        needle = query.casefold().replace(" ", "")
        haystack = f"{ch.get('name', '')} {ch.get('id', '')}".casefold().replace(" ", "")
        if needle not in haystack:
            return False
    countries = set(filters.get("countries") or [])
    if countries and not (countries & channel_country_codes(ch)):
        return False
    category = filters.get("category") or "All"
    if category != "All" and ch.get("category") != category:
        return False
    stream = filters.get("stream_status") or "All"
    status = ch.get("streamStatus")
    if stream == "verified":
        return status == "verified"
    if stream in {"unavailable", "failed"}:
        return status in FAILED_STREAMS
    if stream == "untested":
        return status == "not_tested"
    if stream == "unverified":
        return status != "verified"
    return True


def _workspace_signature(db):
    """Cheap change marker for the persisted data that affects EPG status."""
    row = db.execute("""
        SELECT
          (SELECT COUNT(*) FROM documents WHERE kind='playlist'),
          (SELECT COALESCE(SUM(LENGTH(body)),0) FROM documents WHERE kind='playlist'),
          (SELECT COALESCE(MAX(json_extract(body,'$.updatedAt')),'') FROM documents
             WHERE kind='playlist'),
          (SELECT COUNT(*) FROM documents WHERE kind='channel'),
          (SELECT COALESCE(SUM(LENGTH(body)),0) FROM documents WHERE kind='channel'),
          (SELECT COUNT(*) FROM documents WHERE kind='discovery'),
          (SELECT COUNT(*) FROM schedules),
          (SELECT COALESCE(MAX(fetched),'') FROM schedules),
          (SELECT COALESCE(SUM(LENGTH(generation)),0) FROM epg_bulk_sources),
          (SELECT COALESCE(MAX(successful),'') FROM epg_bulk_sources)
    """).fetchone()
    return (str(store.DATA), *row)


def clear_workspace_epg_cache():
    global _WORKSPACE_CACHE
    with _WORKSPACE_CACHE_LOCK:
        _WORKSPACE_CACHE = None


def _workspace_epg_scope(db, start):
    """Verified workspace EPG statuses with a short-lived, invalidated summary.

    Schedule documents can be large. The cache stores only the small status
    summary, never programme XML, so paging and filtering do not repeatedly
    reassess every workspace feed or retain the full guide timeline in memory.
    """
    global _WORKSPACE_CACHE
    signature = _workspace_signature(db)
    now = time.monotonic()
    with _WORKSPACE_CACHE_LOCK:
        if (_WORKSPACE_CACHE and _WORKSPACE_CACHE[0] == signature
                and _WORKSPACE_CACHE[1] > now):
            return _WORKSPACE_CACHE[2]
    rows = []
    for cid in sorted(workspace_channel_ids(db)):
        ch = channel(db, cid)
        if not ch:
            continue
        assessment = assess_epg(db, ch, start)
        if assessment.status in VERIFIED_EPG_STATUSES:
            rows.append((ch, EpgAssessment(assessment.status, {}, assessment.provider,
                                           assessment.fetched, assessment.key)))
    rows.sort(key=lambda pair: (pair[0].get("name", ""), pair[0]["id"]))
    with _WORKSPACE_CACHE_LOCK:
        _WORKSPACE_CACHE = (signature, now + WORKSPACE_CACHE_SECONDS, rows)
    return rows


def workspace_epg_matches(db, filters, start=None):
    """The same current verification used by the Workspace Overview card.

    Only channels that are part of the workspace state are considered, and each
    feed is assessed against the live schedule cache. Expired schedules therefore
    drop out and newly verified ones appear without a stored counter.
    """
    start = start or engine.now()
    return [(ch, assessment) for ch, assessment in _workspace_epg_scope(db, start)
            if _workspace_matches(ch, filters)]


def workspace_epg_channel(db, ch, assessment):
    """Selection-row projection; deliberately omits the programme timeline."""
    feed = feed_id(ch)
    provider = assessment.provider
    key = assessment.key
    config = ch.get("epgOverride") or {}
    start = engine.now()
    full_id = (schedules.identity(provider, key, feed,
                                  config.get("customXmltvUrl", "") if provider == "custom" else "")
               if provider and key else None)
    provider_name = schedules.provider_name(db, provider)
    stream_reliability = reliability.summary(ch)
    audit = epg_verification.audit_for(db, ch["id"])
    if not epg_verification.compatible(audit, ch, provider, key):
        audit = None
    verification = audit or epg_verification.assess(
        db, ch, start, provider, key, assessment.schedule, assessment.fetched, config,
        compare=False)
    return {
        **ch,
        **epg_verification.fields(verification),
        "streamReliability": stream_reliability,
        "bestStreamId": stream_reliability["bestStreamId"],
        "epgStatus": assessment.status,
        "epgClassification": classification(assessment.schedule, start, config),
        "epgVerificationReason": None,
        "potentialEpg": False,
        "xmltvChannelId": feed,
        "epgIssue": "none",
        "scheduleDurationHours": 0,
        "selectedEpgProviderId": full_id,
        "epgProviders": [dict(
            providerId=full_id or provider, providerSite=provider, providerChannelId=key,
            providerName=provider_name, xmltvId=feed,
            timezone=(ch.get("feed") or {}).get("timezone", "UTC"),
            timezoneOffsetHours=(ch.get("feed") or {}).get("timezoneOffsetHours", 0),
            coverageHours=0, matchConfidence=100, status="verified",
            lastFetchedAt=assessment.fetched)] if provider else [],
        "currentProgramme": None,
        "upcomingProgramme": None,
        "hasCurrentProgramme": False,
        "hasUpcomingProgramme": False,
        "scheduleStartTime": None,
        "scheduleEndTime": None,
    }


def workspace_epg_query(db, filters, page=0, limit=50, sort="name_asc", start=None):
    page = max(0, page)
    limit = max(1, min(int(limit), 200))
    start = start or engine.now()
    matches = workspace_epg_matches(db, filters, start)
    matches.sort(key=lambda pair: (pair[0].get("name", ""), pair[0]["id"]), reverse=sort == "name_desc")
    total = len(matches)
    selected = matches[page * limit:(page + 1) * limit]
    playlists = collect(db, "playlist")
    membership = {}
    for playlist in playlists:
        for item in playlist.get("items", []):
            ch = channel(db, item.get("channelId")) if isinstance(item.get("channelId"), str) else None
            feed = feed_id(ch) if ch else item.get("channelId")
            membership.setdefault(feed, [])
            if playlist["id"] not in membership[feed]:
                membership[feed].append(playlist["id"])
    channels = []
    for ch, assessment in selected:
        value = workspace_epg_channel(db, ch, assessment)
        value["playlistIds"] = membership.get(feed_id(ch), [])
        channels.append(value)
    return {"channels": channels, "total": total, "page": page, "pageSize": limit,
            "pages": math.ceil(total / limit) if limit else 0, "more": (page + 1) * limit < total}


def potential_feed_ids():
    """Feed IDs with at least one exact provider mapping."""
    return {feed for site in schedules.provider_index().values() for feed in site}


def _programme_summary(schedule, cid, provider, start):
    programmes = [schedules.programme(cid, schedule[slot], provider or "EPG")
                  for slot in sorted(schedule)]
    current = next((p for p in programmes
                    if p["startTime"] <= start.isoformat() < p["endTime"]), None)
    upcoming = next((p for p in programmes if p["startTime"] > start.isoformat()), None)
    return programmes, current, upcoming


def coverage_hours(schedule):
    """Union of programme intervals so overlapping providers are not double counted."""
    intervals = sorted((slot, engine.xmltv_time(entry.attrib["stop"]))
                      for slot, entry in schedule.items() if slot < engine.xmltv_time(entry.attrib["stop"]))
    if not intervals:
        return 0.0
    total = 0
    start, end = intervals[0]
    for begin, stop in intervals[1:]:
        if begin <= end:
            end = max(end, stop)
        else:
            total += (end - start).total_seconds()
            start, end = begin, stop
    total += (end - start).total_seconds()
    return round(total / 3600, 1)


class EpgAssessment(NamedTuple):
    status: str
    schedule: dict
    provider: str | None
    fetched: str | None
    key: str | None


def classification(schedule, start, config=None, days=3):
    """Additive, honest schedule classification for UI and reports.

    ``epgStatus`` keeps its historical meaning (a usable schedule exists) so
    existing playlists do not change behaviour. This field distinguishes a
    complete horizon from a partial provider and from a mapping whose cached
    schedule has expired.
    """
    if schedule:
        return "verified" if len(engine.schedule_days(schedule, start, days=days)) >= days else "partial"
    config = config or {}
    if (config.get("providerId") or config.get("customXmltvUrl")) and (
            config.get("scheduleAvailable") or config.get("approved")):
        return "expired"
    return "missing"


def epg_audit_map(db):
    return epg_verification.audit_map(db)


def epg_audit_for(db, channel_id):
    return epg_verification.audit_for(db, channel_id)


def assess_epg(db, ch, start, item=None, mode="automatic", *, consider_potential=True):
    item = item or {}
    config = item.get("epgOverride") or ch.get("epgOverride") or {}
    schedule, provider, fetched, key = schedules.selected_mapping(db, ch, item, mode, start, schedules.window(start, 3))
    if schedule:
        status = "verified"
    elif consider_potential and schedules.has_potential(db, ch, config, mode):
        status = "potential"
    else:
        status = "missing"
    return EpgAssessment(status, schedule, provider, fetched, key)


def with_epg(db, ch, start, assessment=None, audit=None):
    feed = feed_id(ch)
    status, schedule, provider, fetched, key = assessment or assess_epg(db, ch, start)
    hours = coverage_hours(schedule)
    config = ch.get("epgOverride") or {}
    if not epg_verification.compatible(audit, ch, provider, key):
        audit = None
    verification = audit or epg_verification.assess(
        db, ch, start, provider, key, schedule, fetched, config, compare=False)
    full_id = schedules.identity(provider, key, feed, config.get("customXmltvUrl", "") if provider == "custom" else "") if provider and key else None
    provider_name = schedules.provider_name(db, provider)
    programmes, current, upcoming = _programme_summary(schedule, ch["id"], provider_name, start)
    full_dates = len(engine.schedule_days(schedule, start)) == 3
    reason = None
    if not schedule:
        reason = ("The selected XMLTV source has no usable programmes in the current guide window."
                  if config.get("approved") and not config.get("removed") else
                  "A possible EPG mapping exists, but no usable programmes were verified."
                  if status == "potential" else "No usable EPG source is mapped to this feed.")
    reliability_summary = reliability.summary(ch)
    return {**ch, **epg_verification.fields(verification),
            "epgStatus": status, "epgClassification": classification(schedule, start, config),
            "streamReliability": reliability_summary,
            "bestStreamId": reliability_summary["bestStreamId"],
            "epgVerificationReason": reason, "potentialEpg": status == "potential", "xmltvChannelId": feed,
            "epgIssue": "none" if full_dates else "incomplete_gaps" if schedule else "missing",
            "scheduleDurationHours": hours, "selectedEpgProviderId": full_id,
            "epgProviders": [dict(providerId=full_id or provider, providerSite=provider, providerChannelId=key,
                                  providerName=provider_name, xmltvId=feed, timezone=ch["feed"]["timezone"],
                                  timezoneOffsetHours=ch["feed"]["timezoneOffsetHours"], coverageHours=hours,
                                  matchConfidence=100, status="verified", lastFetchedAt=fetched)] if schedule and provider else [],
            # Schedule coverage is intentionally independent from whether a
            # programme is airing right now. A future-only guide is still valid.
            "currentProgramme": current, "upcomingProgramme": upcoming,
            "hasCurrentProgramme": bool(current), "hasUpcomingProgramme": bool(upcoming),
            "scheduleStartTime": programmes[0]["startTime"] if programmes else None,
            "scheduleEndTime": max((p["endTime"] for p in programmes), default=None)}


def normalise(filters):
    value = dict(filters or {})
    countries = value.get("countries", "")
    if isinstance(countries, str):
        countries = [code.strip() for code in countries.split(",") if code.strip()]
    value["countries"] = [str(code) for code in countries if code][:250]
    for key, default in (("q", ""), ("category", "All"), ("language", "All"), ("scope", "All"),
                         ("stream_status", "All"), ("epg_status", "All"), ("resolution", "All")):
        value[key] = value.get(key) or default
    value["include_international"] = bool(value.get("include_international", False))
    return value


def discovery_filters(filters):
    """Discovery scope ignores result-only EPG/stream display filters."""
    value = normalise(filters)
    value["epg_status"] = "All"
    value["stream_status"] = "All"
    return value


def _region_codes(db, countries):
    if not countries:
        return []
    meta = get(db, "settings", "catalog") or {}
    relevant = set()
    for region in meta.get("regions", []):
        if any(country in region.get("countries", []) for country in countries):
            relevant.add(region["code"])
    return sorted(relevant)


def _where(db, filters):
    f = normalise(filters)
    clauses, values = ["1=1"], []
    if f["countries"]:
        selected = ("EXISTS (SELECT 1 FROM catalog_countries cc WHERE cc.feed_id=c.id AND cc.country IN ("
                    + ",".join("?" for _ in f["countries"]) + "))")
        values.extend(f["countries"])
        if f["include_international"]:
            regions = _region_codes(db, f["countries"])
            if regions:
                selected = (f"({selected} OR (c.feed_international=1 AND EXISTS ("
                            "SELECT 1 FROM catalog_regions cr WHERE cr.feed_id=c.id AND cr.region IN (" +
                            ",".join("?" for _ in regions) + "))))")
                values.extend(regions)
        clauses.append(selected)
    elif not f["include_international"]:
        clauses.append("c.feed_international=0")
    if f["q"]:
        # Production rows carry a Unicode-aware search key. Directly inserted
        # legacy rows fall back to the original expression until reindexed.
        needle = store.search_text(f["q"][:200])
        clauses.append("(CASE WHEN c.search_name<>'' THEN instr(c.search_name, ?)>0 "
                       "ELSE instr(lower(replace(c.name || ' ' || c.id, ' ', '')), lower(?))>0 END)")
        values.extend([needle, f["q"][:200].replace(" ", "")])
    if f["resolution"] != "All":
        clauses.append("COALESCE(json_extract(d.body, '$.resolution'), NULLIF(c.resolution,''), "
                       "json_extract(c.body, '$.resolution'))=?")
        values.append(f["resolution"])
    if f["scope"] != "All":
        clauses.append("COALESCE(json_extract(d.body, '$.scope'), NULLIF(c.scope,''), "
                       "json_extract(c.body, '$.scope'))=?")
        values.append(f["scope"])
    if f["stream_status"] == "available":
        clauses.append("json_array_length(json_extract(COALESCE(d.body,c.body),'$.streams'))>0")
    elif f["stream_status"] == "failed":
        clauses.append("json_extract(COALESCE(d.body,c.body),'$.streamStatus') IN (" +
                       ",".join("?" for _ in FAILED_STREAMS) + ")")
        values.extend(FAILED_STREAMS)
    elif f["stream_status"] == "untested":
        clauses.append("json_extract(COALESCE(d.body,c.body),'$.streamStatus')='not_tested'")
    elif f["stream_status"] != "All":
        clauses.append("json_extract(COALESCE(d.body,c.body), '$.streamStatus')=?")
        values.append(f["stream_status"])
    if f["category"] != "All":
        clauses.append("(c.category=? OR (c.category='' AND json_extract(c.body,'$.category')=?) "
                       "OR EXISTS (SELECT 1 FROM json_each(c.body,'$.categories') WHERE value=?))")
        values.extend([f["category"], f["category"], f["category"]])
    if f["language"] != "All":
        clauses.append("instr(COALESCE(NULLIF(c.language,''), json_extract(c.body,'$.language')),?)>0")
        values.append(f["language"])
    if f["epg_status"] == "mapped":
        # Discovery eligibility is intentionally broader than verified coverage.
        clauses.append(f"(c.epg_mapped=1 OR {bulk_epg.POTENTIAL_SQL} OR "
                       "json_extract(d.body,'$.epgOverride.selectedSuggestionId') IS NOT NULL OR "
                       "json_extract(d.body,'$.epgOverride.customXmltvUrl') IS NOT NULL OR "
                       "EXISTS (SELECT 1 FROM documents a WHERE a.kind='epg_verified_alias' AND a.id=c.id))")
    return " AND ".join(clauses), values, f


def _rows(db, filters, limit=None, offset=0, sort="name_asc"):
    where, values, f = _where(db, filters)
    order = "c.name DESC,c.id DESC" if sort == "name_desc" else "c.name,c.id"
    sql = ("SELECT c.body, COALESCE(d.body,c.body) FROM catalog c "
           "LEFT JOIN documents d ON d.kind='channel' AND d.id=c.id WHERE " + where +
           " ORDER BY " + order)
    if limit is not None:
        sql += " LIMIT ? OFFSET ?"
        values = [*values, limit, offset]
    return db.execute(sql, values), values, f


def _load(row):
    ch = json.loads(row[1])
    if not (ch.get("feed") or {}).get("countryCodes"):
        upstream = json.loads(row[0])
        ch["feed"] = {**upstream.get("feed", {}), **ch.get("feed", {})}
    return ch


def _live_filter(status):
    return status not in {"All", "mapped"}


def _assessed_rows(db, filters, start, sort="name_asc"):
    rows, _, f = _rows(db, filters, sort=sort)
    requested = f["epg_status"]
    required = {"has_epg": "verified", "not_tested": "potential"}.get(requested, requested)
    for row in rows:
        ch = _load(row)
        assessment = assess_epg(db, ch, start, consider_potential=required in {"potential", "missing"})
        if assessment.status == required:
            yield ch, assessment


def _count(db, filters):
    where, values, f = _where(db, filters)
    if _live_filter(f["epg_status"]):
        return sum(1 for _ in _assessed_rows(db, f, engine.now()))
    return db.execute("SELECT COUNT(*) FROM catalog c LEFT JOIN documents d "
                      "ON d.kind='channel' AND d.id=c.id WHERE " + where, values).fetchone()[0]


def _ids(db, filters):
    where, values, f = _where(db, filters)
    if _live_filter(f["epg_status"]):
        return [ch["id"] for ch, _ in _assessed_rows(db, f, engine.now())]
    return [row[0] for row in db.execute(
        "SELECT c.id FROM catalog c LEFT JOIN documents d ON d.kind='channel' AND d.id=c.id "
        "WHERE " + where + " ORDER BY c.name,c.id", values)]


def query(db, filters, page=0, limit=50, sort="name_asc"):
    page = max(0, page)
    f = normalise(filters)
    start = engine.now()
    if _live_filter(f["epg_status"]):
        channels = []
        total = 0
        for ch, assessment in _assessed_rows(db, f, start, sort):
            if page * limit <= total < (page + 1) * limit:
                channels.append(with_epg(db, ch, start, assessment))
            total += 1
    else:
        total = _count(db, f)
        rows, _, _ = _rows(db, f, limit, page * limit, sort)
        channels = [with_epg(db, _load(row), start) for row in rows]
    pages = math.ceil(total / limit) if limit else 0
    return {"channels": channels, "more": (page + 1) * limit < total, "total": total,
            "page": page, "pageSize": limit, "pages": pages}


def ids(db, filters, limit=None):
    result = _ids(db, normalise(filters))
    return result[:limit] if limit else result


def _count_with(db, filters, extra):
    value = dict(filters)
    value.update(extra)
    return _count(db, value)


def scope(db, filters, kind, selected_ids=None, batch_size=50, exhaustive=False):
    """Build a stable discovery scope with eligibility counts and feed IDs."""
    f = discovery_filters(filters)
    if selected_ids:
        selected_ids = list(dict.fromkeys(selected_ids))
        if not selected_ids:
            raise ValueError("Select at least one feed")
        placeholders = ",".join("?" for _ in selected_ids)
        base = discovery_filters({})
        base["include_international"] = True

        def selected_count(extra):
            where, values, f = _where(db, {**base, **extra})
            joined = (" FROM catalog c LEFT JOIN documents d ON d.kind='channel' AND d.id=c.id "
                      "WHERE c.id IN (" + placeholders + ") AND " + where)
            params = [*selected_ids, *values]
            if _live_filter(f["epg_status"]):
                start = engine.now()
                rows = db.execute("SELECT c.body, COALESCE(d.body,c.body)" + joined, params)
                return sum(assess_epg(db, _load(row), start, consider_potential=False).status == f["epg_status"]
                           for row in rows)
            return db.execute("SELECT COUNT(*)" + joined, params).fetchone()[0]

        total = len(selected_ids)
        with_streams = selected_count({"stream_status": "available"})
        with_epg = selected_count({"epg_status": "mapped"})
        already = selected_count({"stream_status": "verified", "epg_status": "verified"})
        eligible = selected_ids
    else:
        if not any((f["countries"], f["category"] != "All", f["language"] != "All",
                    f["resolution"] != "All", f["scope"] != "All", f["q"])):
            raise ValueError("Select at least one country, category, language, resolution, region or search filter")
        base = f
        total = _count(db, base)
        with_streams = _count_with(db, base, {"stream_status": "available"})
        with_epg = _count_with(db, base, {"epg_status": "mapped"})
        already = _count_with(db, base, {"stream_status": "verified", "epg_status": "verified"})
        eligible_filters = dict(base)
        if kind == "find_working_channels":
            eligible_filters["stream_status"] = "available"
            if not exhaustive:
                eligible_filters["epg_status"] = "mapped"
        elif not exhaustive:
            eligible_filters["epg_status"] = "mapped"
        eligible = _ids(db, eligible_filters)
    excluded = max(0, total - len(eligible))
    batches = math.ceil(len(eligible) / batch_size) if eligible else 0
    return {
        "mode": "selected" if selected_ids else "filters",
        "filters": f,
        "kind": kind,
        "batchSize": batch_size,
        "exhaustive": exhaustive,
        "total": total,
        "withStreams": with_streams,
        "withEpgMappings": with_epg,
        "alreadyVerified": already,
        "excluded": excluded,
        "eligible": len(eligible),
        "batches": batches,
        "eligibleIds": eligible,
    }
