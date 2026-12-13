"""EPG identity confidence and mismatch evidence from existing cached data.

This module is deliberately additive. It does not change mapping selection or
published releases; it only describes how strongly the current mapping is
corroborated by feed metadata, provider metadata and cached competitor guides.
"""
import hashlib
import json
import re
from difflib import SequenceMatcher

from . import bulk_epg, engine, schedules

CONFIDENCE_LEVELS = ("high", "medium", "low", "unverified")
FIELDS = ("epgConfidence", "epgConfidenceScore", "epgConfidenceEvidence",
          "epgMismatchWarnings", "epgPotentialMismatch", "epgAgreement",
          "epgIndependentSources", "epgUserVerified", "epgAuditedAt")
LANGUAGE_ALIASES = {
    "english": "en", "spanish": "es", "espanol": "es", "español": "es",
    "portuguese": "pt", "french": "fr", "german": "de", "italian": "it",
    "dutch": "nl", "arabic": "ar", "russian": "ru", "turkish": "tr",
    "hindi": "hi", "japanese": "ja", "korean": "ko", "chinese": "zh",
}
COUNTRY_CODE = re.compile(r"\.([a-z]{2})(?:@|$)")
SHIFT = re.compile(r"(?:plus\s*(\d+)|(?:\+|-)\s*(\d+)\s*(?:h|hr|hour|hora))", re.I)
DIRECTION = re.compile(r"\b(east|west|central|mountain|pacific)\b", re.I)


def _norm(value):
    return bulk_epg.normalize(str(value or ""))


def _similarity(left, right):
    left, right = _norm(left), _norm(right)
    if not left or not right:
        return 0.0
    if left == right:
        return 1.0
    return SequenceMatcher(None, left, right).ratio()


def _language(value):
    text = str(value or "").strip().casefold()
    if not text:
        return ""
    if text in LANGUAGE_ALIASES:
        return LANGUAGE_ALIASES[text]
    return text[:2] if len(text) >= 2 and text[:2].isalpha() else ""


def _countries(values):
    return {str(value).upper() for value in values if value and len(str(value)) == 2}


def _channel_countries(ch):
    feed = ch.get("feed") or {}
    values = {ch.get("countryCode"), feed.get("countryCode"), *(feed.get("countryCodes") or [])}
    return _countries(values)


def _infer_country(value):
    match = COUNTRY_CODE.search(str(value or ""))
    return match.group(1).upper() if match else ""


def _variants(value):
    text = str(value or "")
    variants = {match.group(1).casefold() for match in DIRECTION.finditer(text)}
    for match in SHIFT.finditer(text):
        variants.add("shift:" + str(int(match.group(1) or match.group(2) or 0)))
    return variants


def _fingerprint(schedule):
    rows = []
    for slot, entry in sorted(schedule.items()):
        title = entry.findtext("title") or ""
        stop = engine.xmltv_time(entry.get("stop"))
        rows.append(f"{int(slot.timestamp())}|{int(stop.timestamp())}|{_norm(title)}")
    return hashlib.sha256("\n".join(rows).encode()).hexdigest()


def _agreement(primary, other):
    common = sorted(set(primary) & set(other))
    if not common:
        return 0.0, 0
    matched = 0
    for slot in common:
        left = primary[slot].findtext("title") or ""
        right = other[slot].findtext("title") or ""
        if _norm(left) == _norm(right) or _similarity(left, right) >= 0.8:
            matched += 1
    return matched / len(common), len(common)


def _mapping_metadata(db, ch, provider, key):
    """Provider channel name/language/country for the currently selected mapping."""
    feed = ch.get("sourceFeedId") or ch["id"]
    if provider and provider.startswith("bulk:"):
        row = db.execute("""SELECT c.name,c.language,s.body FROM epg_bulk_sources s
            JOIN epg_bulk_channels c ON c.source=s.id AND c.generation=s.generation
            WHERE s.id=? AND c.id=?""", (provider[5:], key)).fetchone()
        if row:
            options = json.loads(row["body"])
            return row["name"], row["language"], _countries(options.get("countries") or [])
        return "", "", set()
    for site, row in schedules.mappings(feed):
        if site == provider and row.get("site_id") == key:
            return row.text or key or "", row.get("lang") or "", _countries({_infer_country(key)})
    return "", "", _countries({_infer_country(key)})


def _candidates(db, ch, start, days, selected_provider=None, selected_key=None):
    feed = ch.get("sourceFeedId") or ch["id"]
    end = schedules.window(start, days)
    out, seen = [], set()
    for site, row in schedules.mappings(feed)[:12]:
        key = row.get("site_id")
        if not key or (site, key) in seen:
            continue
        seen.add((site, key))
        guide, fetched = schedules.cached(db, site, feed, key, start, end)
        if guide:
            out.append(dict(provider=site, key=key, name=row.text or key,
                            language=row.get("lang") or "", countries=set(),
                            guide=guide, fetched=fetched))
    for source, options, _ in bulk_epg.sources_for(db, ch):
        site = "bulk:" + source["id"]
        rows = list(bulk_epg.channel_rows(db, source, ch, exact_only=True))
        if selected_provider == site and selected_key:
            extra = db.execute("SELECT * FROM epg_bulk_channels WHERE source=? AND generation=? AND id=?",
                               (source["id"], source["generation"], selected_key)).fetchone()
            if extra and all(row["id"] != selected_key for row in rows):
                rows.append(extra)
        for row in rows:
            key = row["id"]
            if (site, key) in seen:
                continue
            seen.add((site, key))
            guide = bulk_epg.schedule(db, source, key, start, end)
            if guide:
                out.append(dict(provider=site, key=key, name=row["name"] or key,
                                language=row["language"] or "",
                                countries=_countries(options.get("countries") or []),
                                guide=guide, fetched=source["successful"]))
    return out


def _result_fields(confidence, score, evidence, warnings, agreement, independent, user_verified, audited_at):
    return dict(
        epgConfidence=confidence,
        epgConfidenceScore=score,
        epgConfidenceEvidence=evidence,
        epgMismatchWarnings=warnings,
        epgPotentialMismatch=any(warning["severity"] in {"warning", "critical"} for warning in warnings),
        epgAgreement=agreement,
        epgIndependentSources=independent,
        epgUserVerified=user_verified,
        epgAuditedAt=audited_at,
    )


def assess(db, ch, start, provider=None, key=None, schedule=None, fetched=None,
           config=None, days=3, compare=True, audited_at=None):
    """Return additive confidence/evidence fields for the current mapping."""
    config = config or ch.get("epgOverride") or {}
    user_verified = bool(config.get("userVerified") or config.get("locked"))
    if not schedule:
        return _result_fields("unverified", 0,
                              [dict(code="no_schedule", label="No usable schedule",
                                    detail="No cached programme data covers the current guide window.")],
                              [], "insufficient" if compare else "single", 0,
                              user_verified, audited_at)

    feed = ch.get("sourceFeedId") or ch["id"]
    channel_countries = _channel_countries(ch)
    selected_name = config.get("providerChannelName") or key or provider or ""
    selected_language = config.get("language") or ""
    selected_countries = set()
    candidates = _candidates(db, ch, start, days, provider, key) if compare else []
    selected = next((candidate for candidate in candidates
                     if candidate["provider"] == provider and candidate["key"] == key), None)
    if selected is None:
        selected = dict(provider=provider, key=key, name=selected_name,
                        language=selected_language, countries=selected_countries,
                        guide=schedule, fetched=fetched)
        candidates.insert(0, selected)
    else:
        selected_name = selected["name"] or selected_name
        selected_language = selected["language"] or selected_language
        selected_countries = selected["countries"] or selected_countries
    meta_name, meta_language, meta_countries = _mapping_metadata(db, ch, provider, key)
    if not config.get("providerChannelName") and meta_name:
        selected_name = meta_name
    if not selected_language and meta_language:
        selected_language = meta_language
    if not selected_countries:
        selected_countries = meta_countries

    evidence, warnings = [], []
    score = 20

    def add(code, label, detail, points=0):
        nonlocal score
        score += points
        evidence.append(dict(code=code, label=label, detail=detail))

    def warn(code, label, detail, severity="warning", points=0):
        nonlocal score
        score += points
        warnings.append(dict(code=code, label=label, detail=detail, severity=severity))

    add("cached_schedule", "Usable cached schedule",
        f"{len(schedule)} programmes covering {len(engine.schedule_days(schedule, start, days=days))} guide day(s).",
        10)

    exact = key == feed or key in bulk_epg.feed_keys(ch)
    if exact:
        add("exact_id", "Provider channel ID matches the feed",
            f"Provider channel ID {key!r} resolves to feed {feed!r}.", 10)
    else:
        add("mapped_id", "Curated provider mapping",
            f"Provider channel ID {key!r} is mapped to feed {feed!r}.", 5)

    name_ratio = _similarity(selected_name, ch.get("name"))
    if selected_name:
        if name_ratio >= 0.9:
            add("name_strong", "Channel names strongly match",
                f"{selected_name!r} closely matches {ch.get('name')!r}.", 25)
        elif name_ratio >= 0.7:
            add("name_good", "Channel names broadly match",
                f"{selected_name!r} is similar to {ch.get('name')!r}.", 15)
        elif name_ratio >= 0.5:
            warn("name_weak", "Channel name needs review",
                 f"{selected_name!r} is only a partial match for {ch.get('name')!r}.", "warning", 5)
        else:
            warn("name_conflict", "Channel names conflict",
                 f"{selected_name!r} does not resemble {ch.get('name')!r}.", "critical", -10)
        if exact and name_ratio < 0.45:
            warn("exact_id_metadata", "Exact ID conflicts with channel metadata",
                 "The exact TVG ID is present, but the provider channel name describes a different identity.",
                 "critical", -10)
    else:
        add("name_unknown", "Provider name unavailable",
            "The provider did not expose a comparable channel name.")

    provider_countries = selected["countries"] or _countries({_infer_country(key)})
    if provider_countries and channel_countries:
        if provider_countries & channel_countries:
            add("country_match", "Country metadata agrees",
                f"Provider country {', '.join(sorted(provider_countries))} matches the channel feed.", 15)
        else:
            warn("country_mismatch", "Country metadata differs",
                 f"Provider country {', '.join(sorted(provider_countries))} conflicts with channel feed "
                 f"{', '.join(sorted(channel_countries))}.", "warning", -20)
    else:
        add("country_unknown", "Provider country not independently available",
            "The mapping is associated with this feed, but no separate provider country metadata was cached.")

    channel_language = _language(ch.get("language"))
    provider_language = _language(selected_language)
    if channel_language and provider_language:
        if channel_language == provider_language:
            add("language_match", "Language metadata agrees",
                f"Provider language {provider_language} matches the channel.", 8)
        else:
            warn("language_mismatch", "Language metadata differs",
                 f"Provider language {provider_language} conflicts with channel language {channel_language}.",
                 "warning", -10)
    else:
        add("language_unknown", "Language metadata incomplete",
            "Language agreement could not be independently confirmed.")

    channel_variants = _variants(" ".join([
        ch.get("name", ""), feed, (ch.get("feed") or {}).get("regionLabel", ""),
        (ch.get("feed") or {}).get("feedName", "")]))
    provider_variants = _variants(" ".join([selected_name, str(key or "")]))
    if channel_variants and provider_variants:
        if channel_variants & provider_variants:
            add("variant_match", "Feed variant agrees",
                f"Directional/timeshift tokens agree: {', '.join(sorted(channel_variants))}.", 8)
        else:
            warn("variant_mismatch", "Feed variant differs",
                 f"Channel variant {', '.join(sorted(channel_variants))} conflicts with provider "
                 f"{', '.join(sorted(provider_variants))}.", "critical", -20)
    elif channel_variants:
        warn("variant_unconfirmed", "Feed variant not confirmed",
             f"Channel variant {', '.join(sorted(channel_variants))} is not repeated in provider metadata.",
             "warning", -5)

    coverage_days = len(engine.schedule_days(schedule, start, days=days))
    if coverage_days >= days:
        add("coverage_complete", "Guide window covered",
            f"Cached programmes cover all {days} requested guide days.", 5)
    else:
        warn("coverage_partial", "Guide window incomplete",
             f"Cached programmes cover {coverage_days} of {days} requested guide days.", "info", -5)

    primary_digest = _fingerprint(schedule)
    independent, duplicate, agreements = {}, set(), []
    for candidate in candidates:
        if candidate is selected or candidate["provider"] == provider:
            continue
        digest = _fingerprint(candidate["guide"])
        if digest == primary_digest:
            duplicate.add(candidate["provider"])
            continue
        independent[candidate["provider"]] = candidate
    if duplicate:
        add("duplicate_upstream", "Duplicated provider data",
            "The same cached guide appears under multiple provider labels; it is not counted as independent confirmation.")
    best_ratio, best_overlap = 0.0, 0
    for candidate in independent.values():
        ratio, overlap = _agreement(schedule, candidate["guide"])
        if overlap:
            agreements.append((ratio, overlap, candidate["provider"]))
            if overlap > best_overlap or (overlap == best_overlap and ratio > best_ratio):
                best_ratio, best_overlap = ratio, overlap
    if agreements and best_overlap >= 3:
        if best_ratio >= 0.7:
            add("independent_agree", "Independent provider agreement",
                f"{best_overlap} overlapping programmes agree with an independently cached provider.", 20)
            agreement = "agreed"
        elif best_ratio <= 0.3:
            warn("provider_conflict", "Providers disagree on the schedule",
                 f"Only {round(best_ratio * 100)}% of {best_overlap} overlapping programmes agree.",
                 "critical", -20)
            agreement = "conflict"
        else:
            warn("provider_partial", "Cross-provider agreement is partial",
                 f"{round(best_ratio * 100)}% of {best_overlap} overlapping programmes agree.", "warning", -5)
            agreement = "partial"
    elif independent:
        add("independent_no_overlap", "Independent provider cached",
            "Another provider guide exists but has no overlapping programmes for comparison.")
        agreement = "insufficient"
    else:
        add("single_source", "Single cached source",
            "No independent cached provider guide is available for corroboration.")
        agreement = "duplicate" if duplicate else "single"

    if agreement == "agreed":
        # Cross-border feeds can legitimately carry the same schedule. Strong
        # programme agreement downgrades a country-only warning to information.
        for warning in warnings:
            if warning["code"] == "country_mismatch":
                warning["severity"] = "info"
                warning["detail"] += " Independent programme agreement suggests a shared schedule."

    if user_verified:
        add("user_verified", "User verified",
            "This mapping was manually confirmed or locked by the user.")

    critical = any(warning["severity"] == "critical" for warning in warnings)
    if score >= 75 and not critical and (name_ratio >= 0.7 or agreement == "agreed"):
        confidence = "high"
    elif score >= 45:
        confidence = "medium"
    else:
        confidence = "low"
    return _result_fields(confidence, max(0, min(100, score)), evidence, warnings,
                          agreement, len(independent), user_verified, audited_at)


def audit_channel(db, ch, start, days=3):
    feed = ch.get("sourceFeedId") or ch["id"]
    config = ch.get("epgOverride") or {}
    guide, provider, fetched, key = schedules.selected_mapping(
        db, ch, {}, "automatic", start, schedules.window(start, days))
    result = assess(db, ch, start, provider, key, guide, fetched, config,
                    days=days, compare=True, audited_at=start.isoformat())
    result.update(channelId=ch["id"], feedId=feed, providerId=provider or "",
                  providerChannelId=key or "",
                  scheduleCoverageHours=round(sum(
                      (engine.xmltv_time(entry.get("stop")) - slot).total_seconds()
                      for slot, entry in (guide or {}).items()) / 3600, 1),
                  programmeCount=len(guide or {}), fetchedAt=fetched or "")
    return result


def fields(value):
    return {key: value.get(key) for key in FIELDS}


def compatible(audit, ch, provider, key):
    """Reject persisted evidence after the selected provider or feed changes."""
    if not audit:
        return False
    feed = ch.get("sourceFeedId") or ch["id"]
    return (audit.get("feedId") == feed
            and audit.get("providerId") == (provider or "")
            and audit.get("providerChannelId") == (key or ""))


def audit_map(db):
    return {row["id"]: json.loads(row["body"]) for row in db.execute(
        "SELECT id,body FROM documents WHERE kind='epg_audit'")}


def audit_for(db, channel_id):
    row = db.execute("SELECT body FROM documents WHERE kind='epg_audit' AND id=?",
                     (channel_id,)).fetchone()
    return json.loads(row[0]) if row else None
