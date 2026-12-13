import json
import logging
import math
import re
import time
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from uuid import uuid4
from threading import Thread

from . import (bulk_epg, cancellation, catalog, discovery, engine, epg_verification,
               reliability, schedules, self_healing)
from .cancellation import JobCancelled as Cancelled
from .playlist_folders import catalog_country_names, ordered_items
from .playlist import render
from .probe import probe
from .store import channel, collect, database, get, initialize, put, timestamp

LOG = logging.getLogger(__name__)


class Paused(Exception):
    pass


SEARCH_JOB_TYPES = {"channel_discovery", "epg_retrieval", "smart_epg_matching",
                    "stream_validation", "stream_revalidation", "epg_audit",
                    "find_working_channels", "catalog_refresh"}
FAILED_STREAM_STATUSES = discovery.FAILED_STREAMS
MAX_REVALIDATION_CHANNELS = 500
MAX_ALTERNATIVE_STREAMS = reliability.MAX_ALTERNATIVES
PROVIDER_ATTEMPTS = 2
PROVIDER_RETRY_DELAY = 0.5
RETAINED_COVERAGE = 0.8


def compact_ids(ids, limit=8):
    unique = list(dict.fromkeys(ids))
    if not unique:
        return "none"
    shown = ", ".join(unique[:limit])
    return shown + (f" (+{len(unique) - limit} more)" if len(unique) > limit else "")


def provider_error_detail(error, limit=180):
    """Safe, provider-specific failure text for jobs, logs and health reports."""
    message = " ".join(str(error).split())
    message = re.sub(r"https?://\S+", "<url>", message)
    if len(message) > limit:
        message = message[:limit - 1] + "..."
    return f"{type(error).__name__}: {message}" if message else type(error).__name__


def provider_transient(error):
    """Permanent parse/configuration errors are not retried like transport failures."""
    if isinstance(error, engine.ProviderUnavailable):
        return True
    return not isinstance(error, (ValueError, TypeError))


def cached_for_window(db, site, feed, row, start, end, days):
    """Return the provider cache and whether it covers every requested guide day."""
    cached, fetched = schedules.cached(db, site, feed, row.get("site_id"), start, end)
    complete = bool(cached) and len(engine.schedule_days(cached, start, days=days)) == days
    return cached, fetched, complete


def restore_cached(db, site, group, start, end, days, combined):
    """Merge every usable cached programme and separate full vs partial windows."""
    complete, incomplete = [], []
    for feed, row in group.items():
        cached, _, covers_window = cached_for_window(db, site, feed, row, start, end, days)
        if cached:
            engine.merge_schedule(combined[feed], cached)
        (complete if covers_window else incomplete).append(feed)
    return complete, incomplete


def release_degraded(previous, count):
    """Block empty, date-incomplete or materially smaller releases.

    A single failed provider may reduce coverage slightly while other providers
    and valid cached guides still carry the playlist. Losing more than 20% of
    previously covered or date-complete channels, or most programmes per covered
    channel, remains a hard failure.
    """
    if not previous:
        return False
    previous_covered = previous.get("covered", 0)
    covered = count.get("covered", 0)
    if previous_covered and not covered:
        return True
    previous_channels = max(1, previous.get("channels") or previous_covered or 1)
    channels = max(1, count.get("channels") or covered or 1)

    def lost_too_much(before, current):
        if not before:
            return False
        if channels > previous_channels:
            # Adding EPG-less channels changes the percentage without removing
            # any previously covered channel.
            return current < before * RETAINED_COVERAGE
        return current / channels < before / previous_channels * RETAINED_COVERAGE

    if previous_covered and lost_too_much(previous_covered, covered):
        return True
    if previous.get("allDates") and lost_too_much(
            previous["allDates"], count.get("allDates", 0)):
        return True
    if previous.get("programmes") and covered:
        previous_per_channel = previous["programmes"] / max(1, previous_covered)
        current_per_channel = count.get("programmes", 0) / max(1, covered)
        if current_per_channel < max(1, previous_per_channel / 2):
            return True
    return False


def job_cancelled(job_id):
    def check():
        with database() as db:
            row = db.execute("SELECT status FROM jobs WHERE id=?", (job_id,)).fetchone()
        return not row or row[0] == "cancelled"
    return check


def enqueue(db, kind, title, args, related=None):
    job = dict(id=uuid4().hex, type=kind, title=title, detail="Waiting for worker",
               status="queued", startedAt=timestamp(), progress=0, processedItems=0,
               totalItems=0, relatedId=related, args=args)
    db.execute("INSERT INTO jobs VALUES (?,?,?,?)",
               (job["id"], job["status"], job["startedAt"], json.dumps(job)))
    return job


def update(db, job, **patch):
    job.update(patch)
    db.execute("UPDATE jobs SET status=?,body=? WHERE id=?",
               (job["status"], json.dumps(job), job["id"]))


def progress(job, detail, count, total):
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        status = db.execute("SELECT status FROM jobs WHERE id=?", (job["id"],)).fetchone()
        if not status or status[0] == "cancelled":
            raise Cancelled
        run_id = (job.get("args") or {}).get("runId")
        if run_id:
            run = get(db, "discovery", run_id)
            if run and run.get("state") == "paused":
                raise Paused
        update(db, job, detail=detail, processedItems=count, totalItems=total,
               progress=round(100 * count / max(total, 1)))


def refresh_schedules(job, pairs, days, start, mode="automatic", provider_callback=None):
    pending = defaultdict(list)
    explicit_targets, custom_targets = set(), set()
    end = schedules.window(start, days)
    errors = set()
    deadline = time.monotonic() + engine.GRAB_BUDGET
    cancelled = job_cancelled(job["id"])
    cancellation.check(cancelled)
    for ch, item in pairs:
        cancellation.check(cancelled)
        if item.get("enabled") is False:
            continue
        item_mode = schedules.playlist_item_mode(item, mode)
        feed = ch.get("sourceFeedId") or ch["id"]
        config = item.get("epgOverride") or ch.get("epgOverride") or {}
        if config.get("removed"):
            continue
        if config.get("customXmltvUrl") and config.get("approved"):
            url, key = config["customXmltvUrl"], config.get("exactXmltvId")
            target = (url, feed, key)
            if url.startswith("upload:") or target in custom_targets:
                continue
            if not key:
                errors.add(f"Custom XMLTV {feed}: missing XMLTV channel ID")
                continue
            if time.monotonic() >= deadline:
                return sorted({*errors, "EPG job reached its retrieval time budget"})
            custom_targets.add(target)
            try:
                schedules.retrieve_custom(url, feed, key, start, days, cancelled=cancelled)
            except Cancelled:
                raise
            except Exception as exc:
                errors.add(f"Custom XMLTV {feed}: {provider_error_detail(exc)}")
            continue
        with database() as db:
            selected_guide, selected_provider, _ = schedules.selected(db, ch, item, item_mode, start, end)
        if selected_provider and selected_provider.startswith("bulk:") and selected_guide:
            continue
        if (config.get("providerId") or "").startswith("bulk:") and config.get("locked"):
            errors.add("Locked bulk XMLTV mapping has no usable programmes")
            continue
        choices = schedules.mappings(feed)
        primary = config.get("selectedSuggestionId")
        if primary or config.get("fallbackProviderIds") or config.get("locked") or item_mode != "automatic":
            identities = ([primary] if config.get("approved") else []) + config.get("fallbackProviderIds", [])
            explicit = [(site, row) for key in identities for site, row in choices
                        if schedules.identity(site, row.get("site_id"), feed) == key]
            explicit_targets.update((site, feed) for site, _ in explicit)
            choices = explicit if config.get("locked") or item_mode != "automatic" else explicit + [
                row for row in choices if row not in explicit]
        for rank, (site, row) in enumerate(choices):
            pending[rank, site].append((feed, row))
        if feed == engine.AZTECA_DELAYED and not config and item_mode == "automatic":
            for rank, (site, row) in enumerate(schedules.mappings(engine.AZTECA_NATIONAL)):
                pending[rank, site].append((engine.AZTECA_NATIONAL, row))
    combined = defaultdict(dict)
    attempted = set()
    for i, ((_, site), rows) in enumerate(sorted(pending.items())):
        cancellation.check(cancelled)
        if provider_callback is not None:
            provider_callback(site)
        progress(job, f"Checking {site}", i, len(pending))
        batch = {}
        with database() as db:
            history = get(db, "provider_failure", site)
            if history and history["retry"] > timestamp():
                errors.add(f"{site}: retry scheduled for {history['retry']}; "
                           f"affected feeds: {compact_ids(feed for feed, _ in rows)}")
                continue
            for feed, row in rows:
                target = (site, feed)
                if target in attempted:
                    continue
                if (target not in explicit_targets and engine.has_current_programme(combined[feed], start)
                        and len(engine.schedule_days(combined[feed], start, days=days)) == days):
                    continue
                attempted.add(target)
                cached, fetched, covers_window = cached_for_window(
                    db, site, feed, row, start, end, days)
                if (fetched and datetime.fromisoformat(fetched) > start - timedelta(hours=2)
                        and covers_window):
                    engine.merge_schedule(combined[feed], cached)
                else:
                    batch[feed] = row
        batch_failed = False
        batch_items = list(batch.items())
        for offset in range(0, len(batch_items), 25):
            cancellation.check(cancelled)
            if time.monotonic() >= deadline:
                return sorted({*errors, "EPG job reached its retrieval time budget"})
            group = dict(batch_items[offset:offset + 25])
            retrieved = None
            failure = None
            for attempt in range(PROVIDER_ATTEMPTS):
                try:
                    retrieved = schedules.retrieve(site, group, start, days, cancelled=cancelled)
                    break
                except Cancelled:
                    raise
                except Exception as exc:
                    failure = exc
                    if attempt + 1 >= PROVIDER_ATTEMPTS or not provider_transient(exc):
                        break
                    # A truncated response or reset connection is worth one
                    # bounded retry; the provider cache remains untouched.
                    time.sleep(PROVIDER_RETRY_DELAY)
            if retrieved is None:
                detail = provider_error_detail(failure)
                with database() as db:
                    complete, incomplete = restore_cached(
                        db, site, group, start, end, days, combined)
                    failures = (history or {}).get("count", 0) + 1
                    put(db, "provider_failure", dict(
                        id=site, count=failures, reason=detail,
                        feeds=list(group), retry=(
                            engine.now() + timedelta(
                                minutes=min(120, 5 * 2 ** min(failures, 5)))).isoformat()))
                LOG.warning("Provider %s failed (%s); affected feeds: %s; cached window: %s; "
                            "no cached window: %s", site, detail, compact_ids(group),
                            compact_ids(complete), compact_ids(incomplete))
                errors.add(f"{site}: {detail}; affected feeds: {compact_ids(group)}; "
                           f"cached guide retained for {compact_ids(complete)}; "
                           f"no cached guide for {compact_ids(incomplete)}")
                batch_failed = True
                break
            cancellation.check(cancelled)
            missing = [feed for feed in group if feed not in retrieved]
            if missing:
                with database() as db:
                    complete, incomplete = restore_cached(
                        db, site, {feed: group[feed] for feed in missing},
                        start, end, days, combined)
                reason = "no usable programmes in the requested guide window"
                LOG.warning("Provider %s returned %s for %s; cached window: %s; "
                            "no cached window: %s", site, reason, compact_ids(missing),
                            compact_ids(complete), compact_ids(incomplete))
                errors.add(f"{site}: {reason}; affected feeds: {compact_ids(missing)}; "
                           f"cached guide retained for {compact_ids(complete)}; "
                           f"no cached guide for {compact_ids(incomplete)}")
            for feed, guide in retrieved.items():
                engine.merge_schedule(combined[feed], guide)
        if batch and not batch_failed:
            with database() as db:
                db.execute("DELETE FROM documents WHERE kind='provider_failure' AND id=?", (site,))
    return sorted(errors)


def provider_retry_at(db, now=None, limit_hours=6):
    """Schedule the next deployment attempt after the providers' own backoff."""
    now = now or engine.now()
    retries = []
    for row in db.execute("SELECT body FROM documents WHERE kind='provider_failure'"):
        try:
            retry = datetime.fromisoformat(json.loads(row[0]).get("retry", ""))
        except (AttributeError, TypeError, ValueError):
            continue
        if retry > now:
            retries.append(retry)
    if not retries:
        return now + timedelta(minutes=30)
    return min(max(retries), now + timedelta(hours=limit_hours))


def deployment_failure_backoff(db, job):
    """Keep a failed scheduled refresh from retrying before provider backoff."""
    if job.get("type") != "deployment_refresh" or not job.get("relatedId"):
        return
    deployment = get(db, "deployment", job["relatedId"])
    if deployment and deployment["status"] != "paused":
        deployment.update(status="error",
                          nextScheduledRefreshAt=provider_retry_at(db).isoformat())
        put(db, "deployment", deployment)


def deployment_failover_blocked(db, cid, cache=None):
    """Deployments must opt in before a stream change may move their URL."""
    if cache is not None and cid in cache:
        return cache[cid]
    blocked = False
    for deployment in collect(db, "deployment"):
        if deployment.get("status") == "paused" or deployment.get("autoFailover") is True:
            continue
        playlist = get(db, "playlist", deployment.get("playlistId"))
        if playlist and any(item.get("channelId") == cid for item in playlist.get("items", [])):
            blocked = True
            break
    if cache is not None:
        cache[cid] = blocked
    return blocked


def due_stream_channel_ids(db, start=None, limit=None):
    """Only persisted workspace channel documents are auto-revalidated.

    Untouched catalog rows are deliberately excluded, so a background sweep
    can never walk the worldwide catalog by itself.
    """
    start = start or engine.now()
    ids = []
    for row in db.execute("SELECT id,body FROM documents WHERE kind='channel'"):
        try:
            value = json.loads(row[1])
        except (TypeError, ValueError):
            continue
        if any(reliability.is_due(source, start) for source in value.get("streams") or []):
            ids.append(row[0])
            if limit and len(ids) >= limit:
                break
    return ids


def revalidation_backoff_active(db, now=None):
    """Do not immediately recreate a revalidation job the user cancelled."""
    now = now or engine.now()
    row = db.execute("SELECT body FROM jobs WHERE "
                     "json_extract(body,'$.type')='stream_revalidation' "
                     "ORDER BY created DESC LIMIT 1").fetchone()
    if not row:
        return False
    job = json.loads(row[0])
    completed = reliability.parse_time(job.get("completedAt"))
    if not completed:
        return False
    age = now - completed
    if job.get("status") == "cancelled":
        return age < timedelta(hours=1)
    if job.get("status") == "failed":
        return age < timedelta(minutes=15)
    return False


def check_streams(job, pairs, *, all_streams=False, select_working=False,
                  test_alternatives=None, due_only=False, force=False):
    if test_alternatives is None:
        test_alternatives = all_streams
    targets = {}
    cancelled = job_cancelled(job["id"])
    cancellation.check(cancelled)
    start = engine.now()
    with database() as db:
        prefs = reliability.preferences(get(db, "settings", "user") or {})
        for ch, item in pairs:
            cancellation.check(cancelled)
            if item.get("enabled") is False:
                continue
            cid = ch["id"]
            feed = ch.get("sourceFeedId") or cid
            row = db.execute("SELECT body FROM catalog WHERE id=?", (feed,)).fetchone()
            latest = json.loads(row[0])["streams"] if row else []
            known = {source["id"] for source in ch["streams"]}
            added = [source for source in latest if source["id"] not in known]
            if added:
                ch["streams"] += added
                put(db, "channel", ch)
            primary = item.get("preferredStreamId") or ch["selectedStreamId"]
            eligible = {primary, *item.get("fallbackStreamIds", [])}
            if all_streams:
                # Check the selected source first, then a bounded set of
                # alternatives from the exact same feed. Failed sources stay in
                # the catalog; nothing is deleted automatically.
                ordered = sorted(ch["streams"], key=lambda source: source["id"] != primary)
                sources = ordered[:MAX_ALTERNATIVE_STREAMS + 2]
            elif due_only:
                sources = [source for source in ch["streams"]
                           if force or reliability.is_due(source, start)]
            else:
                sources = [source for source in ch["streams"] if source["id"] in eligible]
            for source in sources:
                targets[cid, source["id"]] = source

    timeout = max(2, min(int(prefs.get("streamValidationTimeoutSec", 8)), 30))
    concurrency = max(1, min(int(prefs.get("concurrentValidationLimit", 2)), 4))
    entries = list(targets.items())

    def run(batch_entries):
        with ThreadPoolExecutor(max_workers=concurrency) as executor:
            for step in range(0, len(batch_entries), concurrency):
                progress(job, "Checking media availability", step, len(batch_entries))
                batch = batch_entries[step:step + concurrency]
                futures = [executor.submit(probe, source, timeout) for _, source in batch]
                for ((cid, sid), _), future in zip(batch, futures):
                    record_probe(cid, sid, future.result(), prefs)

    run(entries)

    if test_alternatives and not all_streams and entries:
        # The selected source failed: try a bounded set of mirrors from the
        # same feed so failover can be verified now instead of on publish.
        tested = {key for key, _ in entries}
        extras = {}
        with database() as db:
            for cid in dict.fromkeys(key[0] for key, _ in entries):
                current = channel(db, cid)
                if not current or any(source.get("status") == "verified"
                                      for source in current.get("streams") or []):
                    continue
                for source in reliability.ranked_streams(current):
                    if (cid, source["id"]) in tested:
                        continue
                    extras[cid, source["id"]] = source
                    tested.add((cid, source["id"]))
                    if sum(1 for key in extras if key[0] == cid) >= MAX_ALTERNATIVE_STREAMS:
                        break
        if extras:
            extra_entries = list(extras.items())
            run(extra_entries)
            entries.extend(extra_entries)

    if select_working:
        blocked_cache = {}
        with database() as db:
            for cid in dict.fromkeys(key[0] for key, _ in entries):
                ch = channel(db, cid)
                if not ch:
                    continue
                selected = reliability.selected_stream(ch)
                if selected and selected["status"] == "verified":
                    ch.pop("pendingFailoverStreamId", None)
                    put(db, "channel", ch)
                    continue
                working = reliability.best_stream(ch, verified_only=True)
                if not working:
                    continue
                if deployment_failover_blocked(db, cid, blocked_cache):
                    # Keep the deployed URL stable. The verified alternative is
                    # exposed for an explicit opt-in failover deployment refresh.
                    ch["pendingFailoverStreamId"] = working["id"]
                else:
                    ch["selectedStreamId"] = working["id"]
                    ch["streamStatus"] = "verified"
                    ch["lastValidatedAt"] = working.get("lastCheckedAt")
                    ch.pop("pendingFailoverStreamId", None)
                put(db, "channel", ch)
    return entries


def record_probe(cid, sid, result, prefs=None):
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        if not prefs or "workingHours" not in prefs:
            prefs = reliability.preferences(get(db, "settings", "user") or {})
        ch = channel(db, cid)
        if not ch:
            return
        source = next((source for source in ch["streams"] if source["id"] == sid), None)
        if not source:
            return
        reliability.record_result(source, result, prefs)
        selected = reliability.selected_stream(ch)
        if ch.get("selectedStreamId") == sid:
            ch.update(streamStatus=result.get("status", "unavailable"),
                      lastValidatedAt=reliability.successful_at(source))
        elif selected:
            ch["streamStatus"] = selected.get("status", "not_tested")
        best = reliability.best_stream(ch)
        if best:
            ch["bestStreamId"] = best["id"]
        ch["streamReliability"] = reliability.summary(ch)
        put(db, "channel", ch)


def discovery_signature(kind, filters, selected_ids, batch_size, exhaustive):
    return json.dumps({
        "kind": kind,
        "filters": discovery.discovery_filters(filters),
        "selectedIds": sorted(selected_ids or []),
        "batchSize": batch_size,
        "exhaustive": bool(exhaustive),
    }, sort_keys=True, separators=(",", ":"))


def create_discovery_run(db, kind, title, scope):
    run_id = uuid4().hex
    run = {
        "id": run_id,
        "kind": kind,
        "title": title,
        "state": "active",
        "scope": {key: value for key, value in scope.items() if key != "eligibleIds"},
        "eligibleIds": scope["eligibleIds"],
        "batchSize": scope["batchSize"],
        "currentIndex": 0,
        "results": {},
        "provider": "",
        "batchDurations": [],
        "startedAt": timestamp(),
        "updatedAt": timestamp(),
        "createdAt": timestamp(),
    }
    put(db, "discovery", run)
    return run


def discovery_summary(run):
    results = run.get("results", {})
    eligible = len(run.get("eligibleIds", []))
    processed = len(results)
    working = sum(1 for result in results.values() if result.get("streamVerified"))
    verified_epg = sum(1 for result in results.values() if result.get("epgVerified"))
    both = sum(1 for result in results.values() if result.get("bothVerified"))
    failed = sum(1 for result in results.values() if result.get("streamStatus") in FAILED_STREAM_STATUSES)
    potential = sum(1 for result in results.values() if result.get("epgStatus") == "potential")
    missing = processed - verified_epg - potential
    cached = sum(1 for result in results.values() if result.get("cached"))
    unstable = sum(1 for result in results.values() if result.get("unstable"))
    failover = sum(1 for result in results.values() if result.get("failoverAvailable"))
    revalidated = sum(1 for result in results.values() if result.get("revalidated"))
    batch_size = run.get("batchSize", 50)
    current_batch = min(run.get("currentIndex", 0) // batch_size + 1,
                        max(1, math.ceil(eligible / batch_size)))
    total_batches = math.ceil(eligible / batch_size) if eligible else 0
    durations = run.get("batchDurations", [])
    average_batch = sum(durations) / len(durations) if durations else 0
    average_feed = average_batch / batch_size if batch_size else 0
    remaining_feeds = max(0, eligible - processed)
    estimated_ms = int(average_feed * remaining_feeds) if average_feed and processed else None
    return {
        "runId": run["id"],
        "jobId": run.get("jobId"),
        "kind": run.get("kind"),
        "title": run.get("title"),
        "state": run.get("state"),
        "scope": run.get("scope", {}),
        "batchSize": batch_size,
        "currentBatch": current_batch,
        "totalBatches": total_batches,
        "eligible": eligible,
        "processed": processed,
        "workingStreams": working,
        "verifiedEpg": verified_epg,
        "bothVerified": both,
        "failedStreams": failed,
        "missingEpg": missing,
        "potentialEpg": potential,
        "cachedReused": cached,
        "unstableStreams": unstable,
        "failoverAvailable": failover,
        "revalidatedStreams": revalidated,
        "remaining": remaining_feeds,
        "progress": round(100 * processed / eligible) if eligible else (100 if run.get("state") == "done" else 0),
        "provider": run.get("provider", ""),
        "elapsedMs": int((datetime.now(timezone.utc) -
                          datetime.fromisoformat(run.get("startedAt", timestamp()))).total_seconds() * 1000),
        "estimatedRemainingMs": estimated_ms,
        "updatedAt": run.get("updatedAt"),
    }


def _stream_cached(ch, started):
    source = reliability.selected_stream(ch)
    if source and reliability.is_fresh(source, started):
        return True
    if source and (source.get("lastCheckedAt") or source.get("checkedAt")
                   or source.get("nextValidationAt")):
        return False
    # Legacy channel documents may only carry the channel timestamp.
    if ch.get("streamStatus") != "verified":
        return False
    checked = ch.get("lastValidatedAt")
    if not checked:
        return False
    try:
        checked_at = datetime.fromisoformat(checked)
    except ValueError:
        return False
    return checked_at <= started and started - checked_at <= timedelta(days=7)


def _epg_cached(assessment, started):
    if assessment.status != "verified" or not assessment.fetched:
        return False
    try:
        fetched_at = datetime.fromisoformat(assessment.fetched)
    except ValueError:
        return False
    return fetched_at <= started and started - fetched_at <= timedelta(hours=2)


def _result_entry(ch, stream_verified, epg_status, provider, cached):
    epg_verified = epg_status == "verified"
    selected = reliability.selected_stream(ch)
    best = reliability.best_stream(ch)
    source = best or selected or {}
    stream_summary = reliability.summary(ch)
    return {
        "id": ch["id"],
        "name": ch.get("name", ""),
        "countryCode": ch.get("countryCode", ""),
        "countryFlag": ch.get("countryFlag", ""),
        "category": ch.get("category", ""),
        "streamStatus": (selected or {}).get("status", ch.get("streamStatus", "not_tested")),
        "streamVerified": bool(stream_verified),
        "selectedStreamVerified": bool(selected and selected.get("status") == "verified"),
        "streamId": source.get("id", ""),
        "selectedStreamId": ch.get("selectedStreamId", ""),
        "failoverAvailable": bool(best and selected and best.get("id") != selected.get("id")),
        "reliabilityScore": stream_summary["score"],
        "latencyMs": stream_summary.get("latencyMs"),
        "lastCheckedAt": stream_summary.get("lastCheckedAt"),
        "nextValidationAt": stream_summary.get("nextValidationAt"),
        "unstable": stream_summary["unstable"],
        "revalidated": not cached,
        "epgStatus": epg_status,
        "epgVerified": bool(epg_verified),
        "bothVerified": bool(stream_verified and epg_verified),
        "cached": bool(cached),
        "provider": provider or "",
        "checkedAt": timestamp(),
    }


def _process_discovery_batch(job, run, batch_ids, started):
    kind = run["kind"]
    pairs = []
    missing_results = {}
    with database() as db:
        for feed in batch_ids:
            ch = channel(db, feed)
            if ch:
                pairs.append((ch, {}))
            else:
                missing_results[feed] = {
                    "id": feed,
                    "name": feed,
                    "countryCode": "",
                    "countryFlag": "",
                    "category": "",
                    "streamStatus": "not_tested",
                    "streamVerified": False,
                    "epgStatus": "missing",
                    "epgVerified": False,
                    "bothVerified": False,
                    "cached": False,
                    "provider": "",
                    "checkedAt": timestamp(),
                }
    if not pairs:
        return missing_results, ""

    provider_state = {"name": ""}

    def provider_callback(site):
        provider_state["name"] = site

    if kind == "find_working_channels":
        cached_streams = set()
        probe_pairs = []
        for ch, _ in pairs:
            if _stream_cached(ch, started):
                cached_streams.add(ch["id"])
            else:
                probe_pairs.append((ch, {}))
        check_streams(job, probe_pairs, all_streams=True, select_working=True)
        with database() as db:
            playable = []
            for ch, _ in pairs:
                current = channel(db, ch["id"]) or ch
                selected = reliability.selected_stream(current)
                best = reliability.best_stream(current, verified_only=True)
                selected_working = bool(selected and selected.get("status") == "verified")
                if (ch["id"] in cached_streams and selected_working) or best:
                    playable.append((current, {}))
        refresh_schedules(job, playable, 3, started, provider_callback=provider_callback)
    else:
        refresh_schedules(job, pairs, 3, started, provider_callback=provider_callback)

    results = {}
    with database() as db:
        for ch, _ in pairs:
            current = channel(db, ch["id"]) or ch
            selected = reliability.selected_stream(current)
            best = reliability.best_stream(current, verified_only=True)
            stream_verified = bool(best)
            assessment = discovery.assess_epg(db, current, engine.now())
            cached = ch["id"] in cached_streams if kind == "find_working_channels" else False
            cached = cached or _epg_cached(assessment, started)
            results[ch["id"]] = _result_entry(current, stream_verified, assessment.status,
                                              schedules.provider_name(db, assessment.provider), cached)
    results.update(missing_results)
    return results, provider_state["name"]


def run_discovery(job):
    run_id = job["args"]["runId"]
    started = engine.now()
    while True:
        with database() as db:
            run = get(db, "discovery", run_id)
            if not run:
                raise ValueError("Discovery run not found")
            if run.get("state") == "done":
                return "Discovery already complete"
            if run.get("state") == "cancelled":
                update(db, job, status="cancelled", detail="Cancelled by user",
                       completedAt=timestamp())
                return "Discovery cancelled"
            if run.get("state") == "paused":
                update(db, job, status="paused", detail="Paused by user",
                       completedAt=timestamp())
                return "Discovery paused"
            status = db.execute("SELECT status FROM jobs WHERE id=?", (job["id"],)).fetchone()
            if not status or status[0] == "cancelled":
                run["state"] = "cancelled"
                put(db, "discovery", run)
                update(db, job, status="cancelled", detail="Cancelled by user",
                       completedAt=timestamp())
                return "Discovery cancelled"
            batch_ids = run["eligibleIds"][run["currentIndex"]:run["currentIndex"] + run["batchSize"]]
            if not batch_ids:
                run["state"] = "done"
                run["updatedAt"] = timestamp()
                put(db, "discovery", run)
                update(db, job, status="completed", progress=100,
                       processedItems=len(run["results"]), totalItems=len(run["eligibleIds"]),
                       detail="Discovery complete", completedAt=timestamp(),
                       summary=discovery_summary(run))
                return "Discovery complete"
        batch_start = time.monotonic()
        try:
            results, provider = _process_discovery_batch(job, run, batch_ids, started)
        except Paused:
            with database() as db:
                current = get(db, "discovery", run_id) or run
                current["state"] = "paused"
                current["updatedAt"] = timestamp()
                put(db, "discovery", current)
                update(db, job, status="paused", detail="Paused by user",
                       completedAt=timestamp())
            return "Discovery paused"
        duration = int((time.monotonic() - batch_start) * 1000)
        with database() as db:
            current = get(db, "discovery", run_id) or run
            current["results"].update(results)
            current["currentIndex"] += len(batch_ids)
            current["provider"] = provider or current.get("provider", "")
            current["batchDurations"] = [*current.get("batchDurations", [])[-9:], duration]
            current["updatedAt"] = timestamp()
            put(db, "discovery", current)
            processed = len(current["results"])
            eligible = len(current["eligibleIds"])
            update(db, job, processedItems=processed, totalItems=eligible,
                   progress=round(100 * processed / max(eligible, 1)),
                   detail=f"Batch {min(current['currentIndex'] // current['batchSize'] + 1, max(1, math.ceil(eligible / current['batchSize'])))}/{max(1, math.ceil(eligible / current['batchSize']))}")
        process_due_scheduled(db=None)


def process_due_scheduled(db=None):
    """Run one due scheduled deployment refresh between discovery batches."""
    context = database() if db is None else _nullcontext(db)
    with context as connection:
        job = claim_job(connection, scheduled_only=True)
    if not job:
        return False
    try:
        result = execute(job)
    except Cancelled:
        with database() as connection:
            update(connection, job, status="cancelled", completedAt=timestamp())
        return True
    except Exception as exc:
        detail = provider_error_detail(exc)
        LOG.warning("Scheduled refresh %s failed (%s)", job["id"], detail)
        with database() as connection:
            fail_job(connection, job, exc, detail)
        return True
    with database() as connection:
        complete_job(connection, job, result)
    return True


class _NullContext:
    def __init__(self, value):
        self.value = value

    def __enter__(self):
        return self.value

    def __exit__(self, *args):
        return False


def _nullcontext(value):
    return _NullContext(value)


def pause_discovery(run_id):
    with database() as db:
        run = get(db, "discovery", run_id)
        if not run:
            raise ValueError("Discovery run not found")
        run["state"] = "paused"
        run["updatedAt"] = timestamp()
        put(db, "discovery", run)
        row = db.execute("SELECT body FROM jobs WHERE id=?", (run.get("jobId"),)).fetchone()
        if row:
            job = json.loads(row[0])
            update(db, job, status="paused", detail="Paused by user", completedAt=timestamp())
    return run


def resume_discovery(run_id):
    with database() as db:
        run = get(db, "discovery", run_id)
        if not run:
            raise ValueError("Discovery run not found")
        if run.get("state") == "done":
            return run
        run["state"] = "active"
        run["updatedAt"] = timestamp()
        put(db, "discovery", run)
        row = db.execute("SELECT body FROM jobs WHERE id=?", (run.get("jobId"),)).fetchone()
        if row:
            job = json.loads(row[0])
            update(db, job, status="queued", detail="Resumed from checkpoint",
                   completedAt=None)
    return run


def selected_stream(ch, item, *, allow_failover=True):
    sources = {source["id"]: source for source in ch["streams"]}
    primary = sources.get(item.get("preferredStreamId") or ch.get("selectedStreamId"))
    if primary and primary.get("status") == "verified":
        return primary
    if primary and primary.get("status") not in FAILED_STREAM_STATUSES and not allow_failover:
        return primary
    candidates = sorted(
        [source for source in ch["streams"]
         if source.get("status") == "verified" and source is not primary],
        key=reliability.rank_key)
    if not allow_failover:
        return primary
    preferred = [sources[sid] for sid in item.get("fallbackStreamIds", []) if sid in sources]
    verified_preferred = [source for source in preferred if source.get("status") == "verified"]
    if verified_preferred:
        return sorted(verified_preferred, key=reliability.rank_key)[0]
    if candidates:
        return candidates[0]
    return primary


def publish(job, deployment, playlist, pairs, start, failures):
    did = deployment["id"]
    day_count = deployment["epgDurationDays"]
    enabled, mode = self_healing.configuration(deployment)
    prior_state = deployment.get("selfHealingState") or {}
    item_ids = {item["itemId"] for item in playlist["items"]}
    state = {item_id: value for item_id, value in prior_state.items() if item_id in item_ids}
    events = list(deployment.get("selfHealingEvents") or [])
    entries = []
    metrics = defaultdict(lambda: defaultdict(int))
    ids = set()
    required_epg = set(job.get("args", {}).get("requiredEpgItems", []))
    configured = excluded = pending = recovering = restored = 0
    changed_events = []
    with database() as db:
        channels = {item["itemId"]: ch for ch, item in pairs}
        for item in ordered_items([item for _, item in pairs], playlist.get("folders", [])):
            status = db.execute("SELECT status FROM jobs WHERE id=?", (job["id"],)).fetchone()
            if not status or status[0] == "cancelled":
                raise Cancelled
            ch = channels[item["itemId"]]
            if item.get("enabled") is False:
                continue
            configured += 1
            source = selected_stream(
                ch, item, allow_failover=True if enabled else bool(deployment.get("autoFailover")))
            if enabled and not source:
                source = (ch.get("streams") or [None])[0]
            guide, provider, fetched = schedules.selected(
                db, ch, item, playlist.get("epgMatchingMode", "automatic"), start,
                schedules.window(start, day_count))
            if enabled:
                decision = self_healing.evaluate(
                    ch, source, guide, start, bool(failures), mode, fetched or "")
                name = item.get("customName") or ch.get("name") or item["itemId"]
                entry, include, event = self_healing.transition(
                    prior_state.get(item["itemId"]), decision, start, item["itemId"], name)
                entry.update(itemId=item["itemId"], channelId=ch["id"], channelName=name)
                state[item["itemId"]] = entry
                if event:
                    events.append(event)
                    changed_events.append(event)
                    if event["event"] == "restored":
                        restored += 1
                if include:
                    if entry["state"] == self_healing.PENDING:
                        pending += 1
                    if item["itemId"] in required_epg and not guide:
                        raise ValueError(
                            "An added feed no longer has usable EPG. Previous release retained.")
                else:
                    excluded += 1
                    if item["itemId"] in required_epg:
                        raise ValueError("An added feed is temporarily unavailable. Previous release retained.")
                    if entry["state"] == self_healing.RECOVERING:
                        recovering += 1
                    continue
            else:
                if not source:
                    raise ValueError("An enabled playlist item lacks a selected stream")
                if item["itemId"] in required_epg and not guide:
                    raise ValueError("An added feed no longer has usable EPG. Previous release retained.")
            if not source:
                raise ValueError("An enabled playlist item lacks a selected stream")
            cid = item.get("publishedId") or item.get("sourceFeedId") or ch.get("sourceFeedId") or ch["id"]
            if cid in ids:
                cid = f"{cid}~{item['itemId']}"
            ids.add(cid)
            counts = dict(channels=1, mapped=bool(schedules.mappings(ch.get("sourceFeedId") or ch["id"])),
                          covered=bool(guide), current=engine.has_current_programme(guide, start),
                          upcoming=any(slot > start for slot in guide),
                          allDates=len(engine.schedule_days(guide, start, days=day_count)) == day_count,
                          programmes=len(guide), workingStreams=source["status"] == "verified",
                          cached=bool(fetched and fetched < start.isoformat()),
                          fresh=bool(fetched and fetched >= start.isoformat()))
            for group in ["total", ch["countryCode"]]:
                for key, value in counts.items():
                    metrics[group][key] += value
            entries.append((item, ch, cid, source, guide))
        if enabled:
            guard = self_healing.publication_guard(
                configured, len(entries), excluded, bool(failures))
            if guard:
                raise ValueError(guard)
        elif not entries:
            raise ValueError("Playlist has no enabled channels. Previous release retained.")
        m3u, guide = render(entries, "__DEPLOYMENT_GUIDE_URL__", playlist.get("m3uHeader"),
                            playlist.get("folders", []), catalog_country_names(db),
                            playlist.get("organizationMode"))
        db.execute("BEGIN IMMEDIATE")
        current = get(db, "deployment", did)
        job_status = db.execute("SELECT status FROM jobs WHERE id=?", (job["id"],)).fetchone()
        if not current or not job_status or job_status[0] not in {"queued", "running"}:
            raise Cancelled
        if (current.get("updatedAt") != deployment.get("updatedAt")
                or current.get("currentVersion") != deployment.get("currentVersion")):
            raise Cancelled
        latest = get(db, "playlist", playlist["id"])
        if not latest or latest["updatedAt"] != playlist["updatedAt"]:
            raise Cancelled
        count = metrics["total"]
        version = db.execute("SELECT COALESCE(MAX(version),0)+1 FROM releases WHERE deployment=?", (did,)).fetchone()[0]
        previous = None
        if current["currentVersion"]:
            row = db.execute("SELECT health FROM releases WHERE deployment=? AND version=?",
                             (did, current["currentVersion"])).fetchone()
            previous = json.loads(row[0]).get("coverage", {}) if row else None
        if previous and release_degraded(previous, count):
            # A synchronization or addition must never replace a working guide
            # with empty, materially shorter, or date-incomplete programme data.
            detail = "; ".join(sorted(failures)[:3])
            context = f"coverage {count['covered']}/{previous.get('covered', 0)}"
            if detail:
                raise ValueError(
                    f"Provider failures reduced EPG coverage below the retained threshold "
                    f"({context}; {detail}). Previous release retained.")
            raise ValueError(
                f"EPG coverage degraded below the retained threshold ({context}). "
                "Previous release retained.")
        healing = dict(enabled=enabled, mode=mode if enabled else "",
                       configuredChannels=configured, publishedChannels=count["channels"],
                       excludedChannels=excluded, pendingChannels=pending,
                       recoveringChannels=recovering, restoredChannels=restored,
                       updatedAt=start.isoformat())
        health = dict(coverage=dict(count), byCountry={k: dict(v) for k, v in metrics.items() if k != "total"},
                      providerFailures=failures, measuredAt=start.isoformat(),
                      compressedGuideBytes=len(guide), selfHealing=healing)
        percentage = round(100 * count["covered"] / max(1, count["channels"]))
        snapshot = dict(versionId=str(version), versionNumber=version, createdAt=timestamp(),
                        channelCount=count["channels"], epgCoveragePct=percentage,
                        workingStreams=count["workingStreams"], note=job["title"], itemSnapshot=playlist["items"])
        db.execute("INSERT INTO releases VALUES (?,?,?,?,?)", (did, version, m3u, guide, json.dumps(health)))
        current.update(currentVersion=version, channelCount=count["channels"], workingStreams=count["workingStreams"],
                       epgCoveragePct=percentage, lastRefreshedAt=timestamp(), status=(
                           "paused" if current["status"] == "paused" else "active"),
                       nextScheduledRefreshAt=(engine.now() + timedelta(hours=current["refreshIntervalHours"])).isoformat(),
                       versions=[snapshot, *current["versions"]][:12])
        if enabled:
            current.update(selfHealingState=state, selfHealingEvents=events[-20:],
                           selfHealingUpdatedAt=start.isoformat())
        put(db, "deployment", current)
        db.execute("DELETE FROM releases WHERE deployment=? AND version<=?", (did, version - 12))
        result = f"Published version {version}: {count['covered']}/{count['channels']} channels with schedules"
        if enabled:
            result += (f". Self-Healing: {count['channels']}/{configured} configured channels published, "
                       f"{excluded} excluded, {pending} pending verification")
        if changed_events:
            result += ". " + "; ".join(
                f"{event['event'].capitalize()} {event['name']} ({event['reason']})"
                for event in changed_events[:5])
        if failures:
            result += ". Provider issues: " + "; ".join(sorted(failures)[:3])
        update(db, job, status="completed", progress=100, summary=result, completedAt=timestamp())
    return result


def resolve_ids(db, args):
    ids = args.get("ids") or []
    if ids:
        return ids
    if args.get("filters"):
        return discovery.ids(db, args["filters"])
    return []


def run_epg_audit(job):
    start = engine.now()
    cancelled = job_cancelled(job["id"])
    cancellation.check(cancelled)
    with database() as db:
        ids = job["args"].get("ids") or sorted(discovery.workspace_channel_ids(db))
        items_by_channel = defaultdict(list)
        for playlist in collect(db, "playlist"):
            mode = playlist.get("epgMatchingMode", "automatic")
            for item in playlist["items"]:
                items_by_channel[item["channelId"]].append((playlist, item, mode))
    counts = defaultdict(int)
    audited = 0
    for index, cid in enumerate(ids):
        cancellation.check(cancelled)
        with database() as db:
            ch = channel(db, cid)
            if not ch:
                continue
            result = epg_verification.audit_channel(db, ch, start)
            result["id"] = cid
            scoped = {}
            item_results = []
            for playlist, item, mode in items_by_channel.get(cid, []):
                cancellation.check(cancelled)
                scope = epg_verification.playlist_scope(ch, item, mode)
                if scope == "global":
                    continue
                if scope not in scoped:
                    scoped[scope] = epg_verification.audit_channel(db, ch, start, item=item, mode=mode)
                item_results.append({**scoped[scope], "id": epg_verification.playlist_audit_id(playlist, item)})
            db.execute("BEGIN IMMEDIATE")
            status = db.execute("SELECT status FROM jobs WHERE id=?", (job["id"],)).fetchone()
            if not status or status[0] == "cancelled":
                raise Cancelled
            for item_result in item_results:
                put(db, "epg_audit", item_result)
            put(db, "epg_audit", result)
        audited += 1
        counts[result["epgConfidence"]] += 1
        if result.get("epgPotentialMismatch"):
            counts["mismatch"] += 1
        progress(job, f"Audited EPG mapping for {ch.get('name') or cid}", index + 1, len(ids))
    return (f"EPG audit completed for {audited} channels: "
            f"{counts['high']} high, {counts['medium']} medium, {counts['low']} low, "
            f"{counts['unverified']} unverified, {counts['mismatch']} potential mismatch")


def execute(job):
    args = job["args"]
    kind = job["type"]
    cancelled = job_cancelled(job["id"])
    if kind == "epg_audit":
        return run_epg_audit(job)
    if kind == "catalog_refresh":
        return f"Indexed {catalog.refresh(cancelled=cancelled)} feeds"
    if args.get("runId") and kind in {"find_working_channels", "channel_discovery"}:
        return run_discovery(job)
    if kind == "stream_revalidation":
        force = bool(args.get("force"))
        with database() as db:
            ids = args.get("ids") or due_stream_channel_ids(
                db, engine.now(), limit=MAX_REVALIDATION_CHANNELS)
            pairs = [(ch, {}) for cid in ids if (ch := channel(db, cid))]
        entries = check_streams(job, pairs, all_streams=force, test_alternatives=True,
                                due_only=not force, force=force, select_working=True)
        return f"Revalidated {len(entries)} stream sources across {len(pairs)} feeds"
    if kind in {"stream_validation", "find_working_channels"}:
        with database() as db:
            ids = resolve_ids(db, args)
            pairs = [(ch, {}) for cid in ids if (ch := channel(db, cid))]
        entries = check_streams(job, pairs, all_streams=kind == "find_working_channels",
                                select_working=kind == "find_working_channels",
                                test_alternatives=kind != "find_working_channels")
        if kind != "find_working_channels":
            return f"Checked {len(entries)} stream sources across {len(pairs)} feeds"
        start = engine.now()
        working = scheduled = both = 0
        with database() as db:
            for ch, _ in pairs:
                cancellation.check(cancelled)
                current = channel(db, ch["id"]) or ch
                playable = reliability.best_stream(current, verified_only=True) is not None
                guide, _, _ = schedules.selected(db, current, {}, "automatic", start,
                                                 schedules.window(start, 3))
                has_schedule = bool(guide) and (
                    engine.has_current_programme(guide, start) or any(slot > start for slot in guide))
                working += playable
                scheduled += has_schedule
                both += playable and has_schedule
        return (f"Checked {len(entries)} sources across {len(pairs)} feeds: {working} playable, "
                f"{scheduled} with verified schedules, {both} with both")
    start = engine.now()
    if kind in {"epg_retrieval", "channel_discovery", "smart_epg_matching"}:
        with database() as db:
            if kind == "epg_retrieval" and args.get("playlistId"):
                playlist = get(db, "playlist", args["playlistId"])
                if not playlist:
                    raise Cancelled
                pairs = [(ch, item) for item in playlist["items"] if (ch := channel(db, item["channelId"]))]
                mode = playlist.get("epgMatchingMode", "automatic")
            else:
                ids = resolve_ids(db, args)
                pairs = [(ch, {}) for cid in ids if (ch := channel(db, cid))]
                mode = "automatic"
        errors = refresh_schedules(job, pairs, 3, start, mode)
        return "EPG retrieval finished" + (": " + ", ".join(errors) if errors else "")
    if kind == "deployment_refresh":
        with database() as db:
            deployment = get(db, "deployment", args["id"])
            if not deployment:
                raise Cancelled
            playlist = get(db, "playlist", deployment["playlistId"])
            if not playlist:
                raise Cancelled
            pairs = [(channel(db, item["channelId"]), item) for item in playlist["items"]]
        if any(ch is None for ch, _ in pairs):
            raise ValueError("Playlist references a missing feed")
        if args.get("revalidateStreams") or (
                deployment["autoStreamUpdates"] and args.get("scheduled")):
            check_streams(job, pairs, test_alternatives=True)
            with database() as db:
                pairs = [(channel(db, ch["id"]), item) for ch, item in pairs]
        errors = []
        if not args.get("preserveSchedules") and (deployment["autoEpgUpdates"] or not args.get("scheduled")):
            errors = refresh_schedules(job, pairs, deployment["epgDurationDays"], start,
                                       playlist.get("epgMatchingMode", "automatic"))
        progress(job, "Publishing release", 0, 1)
        return publish(job, deployment, playlist, pairs, start, errors)
    raise ValueError("Unknown job type")


def schedule(db):
    pending = [json.loads(row[0]) for row in db.execute(
        "SELECT body FROM jobs WHERE status IN ('queued','running')")]
    meta = get(db, "settings", "catalog")
    last_catalog = (meta or {}).get("refreshed") or db.execute(
        "SELECT MAX(created) FROM jobs WHERE json_extract(body,'$.type')='catalog_refresh'").fetchone()[0]
    before = engine.now() - timedelta(hours=12 if meta else 0.25)
    if (not last_catalog or last_catalog < before.isoformat()
            or (meta or {}).get("schemaVersion", 0) < 4) and not any(
                job["type"] == "catalog_refresh" for job in pending):
        enqueue(db, "catalog_refresh", "Refresh IPTV-org catalogs", {})
    for dep in collect(db, "deployment"):
        if (dep["status"] in {"active", "error"} and dep["nextScheduledRefreshAt"] <= timestamp()
                and (dep["autoEpgUpdates"] or dep["autoStreamUpdates"]
                     or dep.get("selfHealingEnabled") is True)
                and not any(job["relatedId"] == dep["id"] for job in pending)):
            enqueue(db, "deployment_refresh", "Scheduled playlist refresh",
                    {"id": dep["id"], "scheduled": True}, dep["id"])
    preferences = get(db, "settings", "user") or {}
    if preferences.get("epgAuditEnabled") is True:
        interval = max(1, min(168, int(preferences.get("epgAuditIntervalHours", 24))))
        last_audit = db.execute(
            """SELECT MAX(created) FROM jobs WHERE json_extract(body,'$.type')='epg_audit'
            AND COALESCE(json_array_length(body,'$.args.ids'),0)=0""").fetchone()[0]
        due = engine.now() - timedelta(hours=interval)
        if (not last_audit or last_audit < due.isoformat()) and not any(
                job["type"] == "epg_audit" for job in pending):
            enqueue(db, "epg_audit", "Scheduled EPG accuracy audit", {"ids": []})
    if (not any(job["type"] == "stream_revalidation" for job in pending)
            and not revalidation_backoff_active(db)
            and due_stream_channel_ids(db, limit=1)):
        enqueue(db, "stream_revalidation", "Revalidate due streams", {"due": True})


def claim_job(db, *, scheduled_only=False):
    """Serialize scheduling and claims across readers of the shared job queue."""
    if not db.in_transaction:
        db.execute("BEGIN IMMEDIATE")
    schedule(db)
    row = db.execute("""SELECT queued.body FROM jobs queued WHERE queued.status='queued'
        AND (NOT ? OR (json_extract(queued.body,'$.type')='deployment_refresh'
                       AND json_extract(queued.body,'$.args.scheduled')=1))
        AND (json_extract(queued.body,'$.type')!='deployment_refresh' OR NOT EXISTS (
            SELECT 1 FROM jobs running WHERE running.status='running'
                AND json_extract(running.body,'$.type')='deployment_refresh'
                AND json_extract(running.body,'$.args.id')=json_extract(queued.body,'$.args.id')
        ))
        ORDER BY CASE WHEN json_extract(queued.body,'$.type')='deployment_refresh' THEN 0 ELSE 1 END,
            queued.created LIMIT 1""", (scheduled_only,)).fetchone()
    if row:
        job = json.loads(row[0])
        update(db, job, status="running")
        return job
    return None


def recover_interrupted(db):
    """Recover jobs left running by a stopped worker without losing checkpoints."""
    recovered = 0
    for row in db.execute("SELECT body FROM jobs WHERE status='running'").fetchall():
        job = json.loads(row[0])
        run_id = (job.get("args") or {}).get("runId")
        run = get(db, "discovery", run_id) if run_id else None
        if run and run.get("state") == "paused":
            update(db, job, status="paused", detail="Recovered paused", completedAt=timestamp())
        else:
            update(db, job, status="queued", detail="Recovered after restart", completedAt=None)
        recovered += 1
    return recovered


def fail_job(db, job, error, detail):
    db.execute("BEGIN IMMEDIATE")
    status = db.execute("SELECT status FROM jobs WHERE id=?", (job["id"],)).fetchone()
    if status and status[0] == "running":
        update(db, job, status="failed",
               summary=str(error) if isinstance(error, ValueError) else detail, completedAt=timestamp())
        deployment_failure_backoff(db, job)


def complete_job(db, job, result):
    db.execute("BEGIN IMMEDIATE")
    status = db.execute("SELECT status FROM jobs WHERE id=?", (job["id"],)).fetchone()
    if status and status[0] == "running":
        update(db, job, status="completed", progress=100, summary=result, completedAt=timestamp())


def worker():
    initialize()
    Thread(target=bulk_epg.worker, daemon=True, name="bulk-epg").start()
    with database() as db:
        recover_interrupted(db)
    while True:
        with database() as db:
            job = claim_job(db)
        if not job:
            time.sleep(4)
            continue
        try:
            result = execute(job)
            with database() as db:
                complete_job(db, job, result)
        except Cancelled:
            with database() as db:
                update(db, job, status="cancelled", completedAt=timestamp())
        except Paused:
            with database() as db:
                update(db, job, status="paused", detail="Paused by user", completedAt=timestamp())
        except Exception as exc:
            detail = provider_error_detail(exc)
            LOG.warning("Job %s failed (%s)", job["id"], detail)
            with database() as db:
                fail_job(db, job, exc, detail)


if __name__ == "__main__":
    worker()
