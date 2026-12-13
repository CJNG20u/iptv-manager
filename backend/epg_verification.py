"""EPG identity confidence and mismatch evidence from existing cached data.

This module is deliberately additive. It does not change mapping selection or
published releases; it only describes how strongly the current mapping is
corroborated by feed metadata, provider metadata and cached competitor guides.
"""
import hashlib
import json
import re
from difflib import SequenceMatcher
from urllib.parse import urlsplit

from . import bulk_epg, engine, schedules

CONFIDENCE_LEVELS = ("high", "medium", "low", "unverified")
FIELDS = ("epgConfidence", "epgConfidenceScore", "epgConfidenceEvidence",
          "epgMismatchWarnings", "epgPotentialMismatch", "epgAgreement",
          "epgIndependentSources", "epgUserVerified", "epgAuditedAt",
          "epgAuditStatus", "epgMappingId", "epgContributors", "epgLocked",
          "epgProviderComparisons")
LANGUAGE_ALIASES = {
    "english": "en", "spanish": "es", "espanol": "es", "español": "es",
    "portuguese": "pt", "french": "fr", "german": "de", "italian": "it",
    "dutch": "nl", "arabic": "ar", "russian": "ru", "turkish": "tr",
    "hindi": "hi", "japanese": "ja", "korean": "ko", "chinese": "zh",
}
COUNTRY_CODE = re.compile(r"\.([a-z]{2})(?:@|$)")
SHIFT = re.compile(r"(?:plus\s*(\d+)|([+-])\s*(\d+)(?:\s*(?:h|hr|hour|hora)\b|(?=\s|$)))", re.I)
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
        hours = int(match.group(1) or match.group(3))
        variants.add(f"shift:{-hours if match.group(2) == '-' else hours}")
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
        if (_norm(left) and re.findall(r"\d+", left) == re.findall(r"\d+", right)
                and (_norm(left) == _norm(right) or _similarity(left, right) >= 0.8)):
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
    for site, row in schedules.mappings(feed):
        key = row.get("site_id")
        if not key or (site, key) in seen:
            continue
        seen.add((site, key))
        guide, fetched = schedules.cached(db, site, feed, key, start, end)
        if guide:
            out.append(dict(provider=site, key=key, name=row.text or key,
                            language=row.get("lang") or "", countries=set(),
                            guide=guide, fetched=fetched, upstream=site.casefold()))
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
                                guide=guide, fetched=source["successful"],
                                upstream=_url_upstream(source["url"])))
    return out


def _url_upstream(url):
    parts = urlsplit(url or "")
    return (parts.hostname or "").lower().removeprefix("www.") or None


def mapping_id(ch, provider, key, config):
    if not provider or not key:
        return None
    return schedules.identity(provider, key, ch.get("sourceFeedId") or ch["id"],
                              (config.get("customXmltvUrl") or "") if provider == "custom" else "")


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
    if config is None:
        config = ch.get("epgOverride") or {}
    selected_id = mapping_id(ch, provider, key, config)
    requested = schedules.requested_identity(ch, config)
    matching_config = config if requested == (provider, key) and selected_id else {}
    user_verified = bool(matching_config.get("userVerified") is True
                         and matching_config.get("verifiedMappingId") == selected_id)
    contributors = schedules.contributors(schedule, provider, key)
    metadata = dict(epgMappingId=selected_id, epgLocked=bool(config.get("locked")),
                    epgContributors=contributors, epgProviderComparisons=[])
    if not schedule:
        return _result_fields("unverified", 0,
                              [dict(code="no_schedule", label="No usable schedule",
                                    detail="No cached programme data covers the current guide window.")],
                              [], "insufficient" if compare else "single", 0,
                              user_verified, audited_at) | metadata

    feed = ch.get("sourceFeedId") or ch["id"]
    channel_countries = _channel_countries(ch)
    selected_name = matching_config.get("providerChannelName") or ""
    selected_language = matching_config.get("language") or ""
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
    if not selected_name and meta_name:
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

    exact = key in bulk_epg.feed_keys(ch)
    if exact:
        add("exact_id", "Provider channel ID matches the feed",
            f"Provider channel ID {key!r} resolves to feed {feed!r}.", 10)
    else:
        add("mapped_id", "Selected provider mapping",
            f"Provider channel ID {key!r} is selected for feed {feed!r}.", 5)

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

    provider_countries = selected_countries or _countries({_infer_country(key)})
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

    feed_metadata = ch.get("feed") or {}
    channel_variants = _variants(" ".join(str(value or "") for value in (
        ch.get("name"), feed, feed_metadata.get("regionLabel"), feed_metadata.get("feedName"))))
    provider_variants = _variants(" ".join([selected_name, str(key or "")]))
    if provider_variants:
        if channel_variants == provider_variants:
            add("variant_match", "Feed variant agrees",
                f"Directional/timeshift tokens agree: {', '.join(sorted(channel_variants))}.", 8)
        elif channel_variants or any(value.startswith("shift:") for value in provider_variants):
            warn("variant_mismatch", "Feed variant differs",
                 f"Channel variant {', '.join(sorted(channel_variants))} conflicts with provider "
                 f"{', '.join(sorted(provider_variants))}.", "critical", -20)
        else:
            warn("variant_unconfirmed", "Provider variant needs review",
                 "Provider metadata names a directional feed that the channel metadata does not specify.",
                 "warning", -5)
    elif channel_variants:
        warn("variant_unconfirmed", "Feed variant not confirmed",
             f"Channel variant {', '.join(sorted(channel_variants))} is not repeated in provider metadata.",
             "warning", -5)

    # XMLTV feed suffixes such as @LosAngeles and @NewYork can identify affiliates.
    def region(identifier):
        suffix = str(identifier or "").partition("@")[2]
        return "" if _norm(suffix) in {"", "sd", "hd", "fhd", "uhd", "4k"} else _norm(suffix)

    channel_region, provider_region = region(feed), region(key)
    if channel_region and provider_region and channel_region != provider_region:
        warn("regional_mismatch", "Regional feed differs",
             "The feed and provider channel IDs identify different regional variants.", "critical", -15)

    coverage_days = len(engine.schedule_days(schedule, start, days=days))
    if coverage_days >= days:
        add("coverage_complete", "Guide window covered",
            f"Cached programmes cover all {days} requested guide days.", 5)
    else:
        warn("coverage_partial", "Guide window incomplete",
             f"Cached programmes cover {coverage_days} of {days} requested guide days.", "info", -5)

    contribution_pairs = {(source["providerId"], source["providerChannelId"])
                          for source in contributors}
    component_candidates = [candidate for candidate in candidates
                            if (candidate["provider"], candidate["key"]) in contribution_pairs]
    upstreams = {candidate["upstream"] for candidate in component_candidates if "upstream" in candidate}
    upstreams.update(site.casefold() for site, _ in contribution_pairs if site and not site.startswith("bulk:"))
    if provider == "custom":
        upstreams.add(_url_upstream(matching_config.get("customXmltvUrl")))
    elif provider and provider.startswith("bulk:"):
        row = db.execute("SELECT url FROM epg_bulk_sources WHERE id=?", (provider[5:],)).fetchone()
        if row:
            upstreams.add(_url_upstream(row["url"]))
    digests = ({_fingerprint(schedule), *(_fingerprint(candidate["guide"])
                                          for candidate in component_candidates)} if compare else set())
    comparisons, duplicate = {}, set()
    for candidate in sorted(candidates, key=lambda value: (value["provider"] or "", value["key"] or "")):
        site = candidate["provider"]
        if candidate is selected or (site, candidate["key"]) in contribution_pairs or site == provider:
            continue
        upstream = candidate["upstream"]
        digest = _fingerprint(candidate["guide"])
        if upstream in upstreams or digest in digests:
            duplicate.add(site)
            continue
        digests.add(digest)
        ratio, overlap = _agreement(schedule, candidate["guide"])
        comparison = dict(providerId=site, providerChannelId=candidate["key"],
                          overlap=overlap, agreementPct=round(ratio * 100) if overlap else None,
                          outcome=("insufficient" if overlap < 3 else "agreed" if ratio >= .7
                                   else "conflict" if ratio <= .3 else "partial"))
        # A reused upstream gets one vote. Retain meaningful disagreement
        # if multiple mappings from it disagree with the selected guide.
        strength = (overlap >= 3, -ratio if overlap >= 3 else 0, overlap)
        previous = comparisons.get(upstream)
        if previous is None or strength > previous[0]:
            comparisons[upstream] = (strength, comparison)
    metadata["epgProviderComparisons"] = results = [value[1] for value in comparisons.values()]
    if len(contributors) > 1:
        add("composite_guide", "Composite guide",
            f"{len(contributors)} source mappings supplied retained programmes.")
    if duplicate:
        add("duplicate_upstream", "Duplicated provider data",
            "Matching guide copies and shared upstreams carry no additional independent vote.")
    outcomes = {result["outcome"] for result in results}
    if "agreed" in outcomes:
        add("independent_agree", "Independent provider agreement",
            "Cached independent sources agree with overlapping programmes.", 20)
    if "conflict" in outcomes:
        warn("provider_conflict", "Providers disagree on the schedule",
             "At least one independent source conflicts across three or more overlapping programmes.",
             "critical", -25)
        agreement = "conflict"
    elif "partial" in outcomes:
        warn("provider_partial", "Cross-provider agreement is partial",
             "At least one independent source only partially agrees.", "warning", -5)
        agreement = "partial"
    elif "agreed" in outcomes:
        agreement = "agreed"
    elif results:
        add("independent_no_overlap", "Insufficient overlapping programmes",
            "No independent cached guide has three overlapping programmes for comparison.")
        agreement = "insufficient"
    elif compare:
        add("single_source", "No independent comparison",
            "The cached evidence provides no independent guide for corroboration.")
        agreement = "duplicate" if duplicate else "single"
    else:
        agreement = "insufficient"

    if agreement == "agreed":
        # Cross-border feeds can legitimately carry the same schedule. Strong
        # programme agreement downgrades a country-only warning to information.
        for warning in warnings:
            if warning["code"] == "country_mismatch":
                warning["severity"] = "info"
                warning["detail"] += " Independent programme agreement suggests a shared schedule."

    if user_verified:
        add("user_verified", "User verified",
            "The user explicitly confirmed this selected guide mapping.")

    critical = any(warning["severity"] == "critical" for warning in warnings)
    if score >= 75 and not critical and (name_ratio >= 0.7 or agreement == "agreed"):
        confidence = "high"
    elif score >= 45:
        confidence = "medium"
    else:
        confidence = "low"
    return _result_fields(confidence, max(0, min(100, score)), evidence, warnings,
                          agreement, sum(result["overlap"] >= 3 for result in results), user_verified, audited_at) | metadata


def playlist_scope(ch, item, mode):
    mode = schedules.playlist_item_mode(item, mode)
    override = item.get("epgOverride")
    if mode == "automatic" and not override:
        return "global"
    config = {key: value for key, value in (override or {}).items()
              if key not in {"lastUpdatedAt", "scheduleAvailable"}}
    return schedules.identity(mode, config, ch["id"])


def playlist_audit_id(playlist, item):
    return schedules.identity("playlist-audit", item["itemId"], playlist["id"])


def audit_channel(db, ch, start, days=3, item=None, mode="automatic"):
    feed = ch.get("sourceFeedId") or ch["id"]
    item = item or {}
    config = item.get("epgOverride") or ch.get("epgOverride") or {}
    guide, provider, fetched, key = schedules.selected_mapping(
        db, ch, item, mode, start, schedules.window(start, days))
    revision = evidence_revision(db, ch, start, provider, key, guide, config, days)
    result = assess(db, ch, start, provider, key, guide, fetched, config,
                    days=days, compare=True, audited_at=start.isoformat())
    result.update(evidenceRevision=revision, guideWindowEnd=schedules.window(start, days).isoformat(),
                  channelId=ch["id"], feedId=feed, providerId=provider or "",
                  providerChannelId=key or "",
                  scheduleCoverageHours=round(sum(
                      (engine.xmltv_time(entry.get("stop")) - slot).total_seconds()
                      for slot, entry in (guide or {}).items()) / 3600, 1),
                  programmeCount=len(guide or {}), fetchedAt=fetched or "")
    return result


def fields(value):
    return {key: value.get(key) for key in FIELDS}


def evidence_revision(db, ch, start, provider, key, guide, config, days=3):
    feed = ch.get("sourceFeedId") or ch["id"]
    rows = schedules.mappings(feed)
    ids = [schedules.identity(site, row.get("site_id"), feed) for site, row in rows]
    stamps = []
    if ids:
        placeholders = ",".join("?" for _ in ids)
        stamps = [tuple(row) for row in db.execute(
            f"SELECT id,fetched FROM schedules WHERE id IN ({placeholders}) ORDER BY id", ids)]
    bulk = [(row["id"], row["generation"], row["url"], options["countries"])
            for row, options, _ in bulk_epg.sources_for(db, ch)
            if any(bulk_epg.channel_rows(db, row, ch, exact_only=True))]
    if provider and provider.startswith("bulk:"):
        selected = db.execute("SELECT id,generation,url,body FROM epg_bulk_sources WHERE id=?",
                              (provider[5:],)).fetchone()
        if selected:
            bulk.append(tuple(selected))
    revision = [
        1, mapping_id(ch, provider, key, config), feed,
        start.date().isoformat(), schedules.window(start, days).isoformat(),
        _fingerprint(guide), schedules.contributors(guide, provider, key), stamps, bulk,
        ch.get("name"), ch.get("language"), sorted(_channel_countries(ch)), ch.get("feed"),
        [(site, row.get("site_id"), row.text, row.get("lang")) for site, row in rows],
        {field: config.get(field) for field in (
            "approved", "removed", "locked", "userVerified", "verifiedMappingId",
            "providerChannelName", "language", "selectedSuggestionId")},
    ]
    return hashlib.sha256(json.dumps(revision, sort_keys=True).encode()).hexdigest()


def current(db, ch, start, provider, key, guide, fetched, config, audit, *, compare=False):
    if audit and audit.get("evidenceRevision") and audit["evidenceRevision"] == evidence_revision(
            db, ch, start, provider, key, guide, config):
        return {**audit, "epgAuditStatus": "current"}
    result = assess(db, ch, start, provider, key, guide, fetched, config, compare=compare)
    return {**result, "epgAuditStatus": "stale" if audit else "not_audited",
            "epgAuditedAt": audit.get("epgAuditedAt") if audit else None}


def audit_map(db, ids):
    audits = {}
    keys = sorted(ids)
    for offset in range(0, len(keys), 500):
        batch = keys[offset:offset + 500]
        placeholders = ",".join("?" for _ in batch)
        audits.update((row["id"], json.loads(row["body"])) for row in db.execute(
            f"SELECT id,body FROM documents WHERE kind='epg_audit' AND id IN ({placeholders})", batch))
    return audits


def audit_for(db, channel_id):
    row = db.execute("SELECT body FROM documents WHERE kind='epg_audit' AND id=?",
                     (channel_id,)).fetchone()
    return json.loads(row[0]) if row else None
