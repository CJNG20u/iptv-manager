import json
import logging
import math
import time
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from uuid import uuid4
from threading import Thread

from . import bulk_epg, cancellation, catalog, discovery, engine, schedules
from .cancellation import JobCancelled as Cancelled
from .playlist_folders import catalog_country_names, ordered_items
from .playlist import render
from .probe import probe
from .store import channel, collect, database, get, initialize, put, timestamp

LOG = logging.getLogger(__name__)


class Paused(Exception):
    pass


SEARCH_JOB_TYPES = {"channel_discovery", "epg_retrieval", "smart_epg_matching",
                    "stream_validation", "find_working_channels", "catalog_refresh"}
FAILED_STREAM_STATUSES = discovery.FAILED_STREAMS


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
            if config["customXmltvUrl"].startswith("upload:"):
                continue
            try:
                schedules.retrieve_custom(config["customXmltvUrl"], feed, config["exactXmltvId"], start,
                                          days, cancelled=cancelled)
            except Cancelled:
                raise
            except Exception:
                errors.add("Custom XMLTV retrieval failed")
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
        if primary or config.get("locked") or item_mode != "automatic":
            identities = ([primary] if config.get("approved") else []) + config.get("fallbackProviderIds", [])
            explicit = [(site, row) for key in identities for site, row in choices
                        if schedules.identity(site, row.get("site_id"), feed) == key]
            choices = explicit if config.get("locked") or item_mode != "automatic" else explicit + [
                row for row in choices if row not in explicit]
        for rank, (site, row) in enumerate(choices):
            pending[rank, site].append((feed, row))
        if feed == engine.AZTECA_DELAYED and not config and item_mode == "automatic":
            for rank, (site, row) in enumerate(schedules.mappings(engine.AZTECA_NATIONAL)):
                pending[rank, site].append((engine.AZTECA_NATIONAL, row))
    combined = defaultdict(dict)
    for i, ((_, site), rows) in enumerate(sorted(pending.items())):
        cancellation.check(cancelled)
        if provider_callback is not None:
            provider_callback(site)
        progress(job, f"Checking {site}", i, len(pending))
        batch = {}
        with database() as db:
            history = get(db, "provider_failure", site)
            if history and history["retry"] > timestamp():
                errors.add(f"{site}: retry scheduled")
                continue
            for feed, row in rows:
                if engine.has_current_programme(combined[feed], start) and len(
                        engine.schedule_days(combined[feed], start, days=days)) == days:
                    continue
                cached, fetched = schedules.cached(db, site, feed, row.get("site_id"), start, end)
                if (fetched and datetime.fromisoformat(fetched) > start - timedelta(hours=2)
                        and len(engine.schedule_days(cached, start, days=days)) == days):
                    engine.merge_schedule(combined[feed], cached)
                else:
                    batch[feed] = row
        batch_failed = False
        batch_items = list(batch.items())
        for offset in range(0, len(batch_items), 25):
            cancellation.check(cancelled)
            if time.monotonic() >= deadline:
                return sorted({*errors, "EPG job reached its retrieval time budget"})
            try:
                group = dict(batch_items[offset:offset + 25])
                retrieved = schedules.retrieve(site, group, start, days, cancelled=cancelled)
                cancellation.check(cancelled)
                if len(retrieved) < len(group):
                    errors.add(f"{site}: no usable programmes for one or more exact feeds")
                for feed, guide in retrieved.items():
                    engine.merge_schedule(combined[feed], guide)
            except Cancelled:
                raise
            except Exception as exc:
                LOG.warning("Provider %s failed (%s)", site, type(exc).__name__)
                errors.add(f"{site}: {type(exc).__name__}")
                with database() as db:
                    failures = (history or {}).get("count", 0) + 1
                    put(db, "provider_failure", dict(id=site, count=failures, retry=(
                        engine.now() + timedelta(minutes=min(120, 5 * 2 ** min(failures, 5)))).isoformat()))
                batch_failed = True
                break
        if batch and not batch_failed:
            with database() as db:
                db.execute("DELETE FROM documents WHERE kind='provider_failure' AND id=?", (site,))
    return sorted(errors)


def check_streams(job, pairs, *, all_streams=False, select_working=False):
    targets = {}
    cancelled = job_cancelled(job["id"])
    cancellation.check(cancelled)
    with database() as db:
        prefs = get(db, "settings", "user") or {}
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
                sources = ordered[:10]
            else:
                sources = [source for source in ch["streams"] if source["id"] in eligible]
            for source in sources:
                targets[cid, source["id"]] = source
    timeout = max(2, min(int(prefs.get("streamValidationTimeoutSec", 8)), 30))
    concurrency = max(1, min(int(prefs.get("concurrentValidationLimit", 2)), 4))
    entries = list(targets.items())
    with ThreadPoolExecutor(max_workers=concurrency) as executor:
        for step in range(0, len(entries), concurrency):
            progress(job, "Checking media availability", step, len(entries))
            batch = entries[step:step+concurrency]
            futures = [executor.submit(probe, source, timeout) for _, source in batch]
            for ((cid, sid), _), future in zip(batch, futures):
                record_probe(cid, sid, future.result())
    if select_working:
        seen = set()
        with database() as db:
            for (cid, _), _source in entries:
                if cid in seen:
                    continue
                seen.add(cid)
                ch = channel(db, cid)
                if not ch:
                    continue
                selected = next((source for source in ch["streams"]
                                 if source["id"] == ch["selectedStreamId"]), None)
                if selected and selected["status"] == "verified":
                    continue
                working = next((source for source in ch["streams"]
                                if source["status"] == "verified"), None)
                if working:
                    ch["selectedStreamId"] = working["id"]
                    ch["streamStatus"] = "verified"
                    ch["lastValidatedAt"] = working.get("lastCheckedAt")
                    put(db, "channel", ch)
    return entries


def record_probe(cid, sid, result):
    with database() as db:
        ch = channel(db, cid)
        if not ch:
            return
        for source in ch["streams"]:
            if source["id"] == sid:
                source.update(result, lastCheckedAt=result["checkedAt"])
        if ch["selectedStreamId"] == sid:
            ch.update(streamStatus=result["status"], lastValidatedAt=result["checkedAt"])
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
        "remaining": remaining_feeds,
        "progress": round(100 * processed / eligible) if eligible else (100 if run.get("state") == "done" else 0),
        "provider": run.get("provider", ""),
        "elapsedMs": int((datetime.now(timezone.utc) -
                          datetime.fromisoformat(run.get("startedAt", timestamp()))).total_seconds() * 1000),
        "estimatedRemainingMs": estimated_ms,
        "updatedAt": run.get("updatedAt"),
    }


def _stream_cached(ch, started):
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
    return {
        "id": ch["id"],
        "name": ch.get("name", ""),
        "countryCode": ch.get("countryCode", ""),
        "countryFlag": ch.get("countryFlag", ""),
        "category": ch.get("category", ""),
        "streamStatus": ch.get("streamStatus", "not_tested"),
        "streamVerified": bool(stream_verified),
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
                source = next((s for s in current["streams"]
                               if s["id"] == current["selectedStreamId"]), None)
                if (ch["id"] in cached_streams and current.get("streamStatus") == "verified") or (
                        source and source["status"] == "verified"):
                    playable.append((current, {}))
        refresh_schedules(job, playable, 3, started, provider_callback=provider_callback)
    else:
        refresh_schedules(job, pairs, 3, started, provider_callback=provider_callback)

    results = {}
    with database() as db:
        for ch, _ in pairs:
            current = channel(db, ch["id"]) or ch
            source = next((s for s in current["streams"]
                           if s["id"] == current["selectedStreamId"]), None)
            stream_verified = bool(source and source["status"] == "verified")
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
        schedule(connection)
        row = connection.execute(
            "SELECT body FROM jobs WHERE status='queued' AND "
            "json_extract(body,'$.type')='deployment_refresh' AND "
            "json_extract(body,'$.args.scheduled')=1 ORDER BY created LIMIT 1"
        ).fetchone()
        if not row:
            return False
        job = json.loads(row[0])
        update(connection, job, status="running")
    try:
        result = execute(job)
    except Cancelled:
        with database() as connection:
            update(connection, job, status="cancelled", completedAt=timestamp())
        return True
    except Exception as exc:
        LOG.warning("Scheduled refresh %s failed (%s)", job["id"], type(exc).__name__)
        with database() as connection:
            update(connection, job, status="failed", summary=type(exc).__name__,
                   completedAt=timestamp())
        return True
    with database() as connection:
        update(connection, job, status="completed", progress=100, summary=result,
               completedAt=timestamp())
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


def selected_stream(ch, item):
    sources = {source["id"]: source for source in ch["streams"]}
    primary = sources.get(item.get("preferredStreamId") or ch["selectedStreamId"])
    if primary and primary["status"] not in {"unavailable", "timeout", "unsupported", "authentication_required"}:
        return primary
    for alternative in item.get("fallbackStreamIds", []):
        source = sources.get(alternative)
        if source and source["status"] == "verified":
            return source
    return primary


def publish(job, deployment, playlist, pairs, start, failures):
    did = deployment["id"]
    day_count = deployment["epgDurationDays"]
    entries = []
    metrics = defaultdict(lambda: defaultdict(int))
    ids = set()
    required_epg = set(job.get("args", {}).get("requiredEpgItems", []))
    with database() as db:
        channels = {item["itemId"]: ch for ch, item in pairs}
        for item in ordered_items([item for _, item in pairs], playlist.get("folders", [])):
            ch = channels[item["itemId"]]
            if item.get("enabled") is False:
                continue
            source = selected_stream(ch, item)
            if not source:
                raise ValueError("An enabled playlist item lacks a selected stream")
            cid = item.get("publishedId") or item.get("sourceFeedId") or ch.get("sourceFeedId") or ch["id"]
            if cid in ids:
                cid = f"{cid}~{item['itemId']}"
            ids.add(cid)
            guide, provider, fetched = schedules.selected(
                db, ch, item, playlist.get("epgMatchingMode", "automatic"), start, schedules.window(start, day_count))
            if item["itemId"] in required_epg and not guide:
                raise ValueError("An added feed no longer has usable EPG. Previous release retained.")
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
        db.execute("BEGIN IMMEDIATE")
        current = get(db, "deployment", did)
        if not current or db.execute("SELECT status FROM jobs WHERE id=?", (job["id"],)).fetchone()[0] == "cancelled":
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
        if previous and (failures or not count["covered"] or job.get("args", {}).get("preserveGuide")):
            # A synchronization or addition must never replace a working guide
            # with empty, materially shorter, or date-incomplete programme data.
            degraded = (
                count["covered"] < previous.get("covered", 0)
                or (previous.get("covered") and not count["covered"])
                or (previous.get("allDates") and count["allDates"] < previous["allDates"])
                or (previous.get("programmes")
                    and count["programmes"] < max(1, previous["programmes"] // 2))
            )
            if degraded:
                raise ValueError("Provider failures reduced EPG coverage. Previous release retained.")
        m3u, guide = render(entries, "__DEPLOYMENT_GUIDE_URL__", playlist.get("m3uHeader"),
                            playlist.get("folders", []), catalog_country_names(db),
                            playlist.get("organizationMode"))
        health = dict(coverage=dict(count), byCountry={k: dict(v) for k, v in metrics.items() if k != "total"},
                      providerFailures=failures, measuredAt=start.isoformat(), compressedGuideBytes=len(guide))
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
        put(db, "deployment", current)
        db.execute("DELETE FROM releases WHERE deployment=? AND version<=?", (did, version - 12))
    return f"Published version {version}: {count['covered']}/{count['channels']} channels with schedules"


def resolve_ids(db, args):
    ids = args.get("ids") or []
    if ids:
        return ids
    if args.get("filters"):
        return discovery.ids(db, args["filters"])
    return []


def execute(job):
    args = job["args"]
    kind = job["type"]
    cancelled = job_cancelled(job["id"])
    if kind == "catalog_refresh":
        return f"Indexed {catalog.refresh(cancelled=cancelled)} feeds"
    if args.get("runId") and kind in {"find_working_channels", "channel_discovery"}:
        return run_discovery(job)
    if kind in {"stream_validation", "find_working_channels"}:
        with database() as db:
            ids = resolve_ids(db, args)
            pairs = [(ch, {}) for cid in ids if (ch := channel(db, cid))]
        entries = check_streams(job, pairs, all_streams=kind == "find_working_channels",
                                select_working=kind == "find_working_channels")
        if kind != "find_working_channels":
            return f"Checked {len(entries)} stream sources across {len(pairs)} feeds"
        start = engine.now()
        working = scheduled = both = 0
        with database() as db:
            for ch, _ in pairs:
                cancellation.check(cancelled)
                current = channel(db, ch["id"]) or ch
                source = next((s for s in current["streams"]
                               if s["id"] == current["selectedStreamId"]), None)
                playable = bool(source and source["status"] == "verified")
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
        if deployment["autoStreamUpdates"] and args.get("scheduled"):
            check_streams(job, pairs)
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
                and (dep["autoEpgUpdates"] or dep["autoStreamUpdates"])
                and not any(job["relatedId"] == dep["id"] for job in pending)):
            enqueue(db, "deployment_refresh", "Scheduled playlist refresh",
                    {"id": dep["id"], "scheduled": True}, dep["id"])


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


def worker():
    initialize()
    Thread(target=bulk_epg.worker, daemon=True, name="bulk-epg").start()
    with database() as db:
        recover_interrupted(db)
    while True:
        with database() as db:
            schedule(db)
            row = db.execute("SELECT body FROM jobs WHERE status='queued' ORDER BY CASE WHEN json_extract(body,'$.type')='deployment_refresh' THEN 0 ELSE 1 END, created LIMIT 1").fetchone()
            if row:
                job = json.loads(row[0])
                update(db, job, status="running")
        if not row:
            time.sleep(4)
            continue
        try:
            result = execute(job)
            with database() as db:
                status = db.execute("SELECT status FROM jobs WHERE id=?", (job["id"],)).fetchone()[0]
                if status not in {"cancelled", "paused"}:
                    update(db, job, status="completed", progress=100, summary=result, completedAt=timestamp())
        except Cancelled:
            with database() as db:
                update(db, job, status="cancelled", completedAt=timestamp())
        except Paused:
            with database() as db:
                update(db, job, status="paused", detail="Paused by user", completedAt=timestamp())
        except Exception as exc:
            LOG.warning("Job %s failed (%s)", job["id"], type(exc).__name__)
            with database() as db:
                update(db, job, status="failed", summary=str(exc) if type(exc) is ValueError else type(exc).__name__,
                       completedAt=timestamp())
                if job["type"] == "deployment_refresh":
                    dep = get(db, "deployment", job["relatedId"])
                    if dep and dep["status"] != "paused":
                        dep.update(status="error", nextScheduledRefreshAt=(
                            engine.now() + timedelta(minutes=30)).isoformat())
                        put(db, "deployment", dep)


if __name__ == "__main__":
    worker()
