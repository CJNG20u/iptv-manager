import base64
import binascii
import hmac
import json
import logging
import os
import re
import secrets
import sqlite3
import tempfile
import time
from contextlib import asynccontextmanager
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from pathlib import Path
from threading import BoundedSemaphore, Lock
from typing import Literal
from urllib.parse import urlencode, urlsplit, urlunsplit
from uuid import uuid4

from fastapi import Body, FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from starlette.background import BackgroundTask

from . import bulk_epg, discovery, engine, epg_verification, reliability, schedules, security, self_healing, store
from .jobs import (SEARCH_JOB_TYPES, create_discovery_run, deployment_failover_blocked,
                   discovery_signature, discovery_summary, enqueue, pause_discovery,
                   record_probe, resume_discovery, selected_stream, update)
from .network import download, endpoint
from .playlist import ASSETS, import_m3u, render
from .playlist_folders import catalog_country_names, ordered_items, validate_organization
from .probe import probe
from .store import channel, collect, database, get, initialize, put, timestamp

API = "/api/v1"
PROBE_SLOTS = BoundedSemaphore(4)
BULK_TEST_SLOT = BoundedSemaphore(1)
SLUG = re.compile(r"[a-z0-9][a-z0-9-]{0,79}")
LOG = logging.getLogger(__name__)
_STATE_CACHE_LOCK = Lock()
_STATE_CACHE = None
_STATE_CACHE_SECONDS = 5


def state_signature(db):
    """Cheap invalidation marker for the expensive workspace snapshot."""
    workspace = discovery._workspace_signature(db)
    row = db.execute("""
        SELECT
          (SELECT COUNT(*) FROM documents WHERE kind='deployment'),
          (SELECT COALESCE(SUM(LENGTH(body)),0) FROM documents WHERE kind='deployment'),
          (SELECT COALESCE(MAX(json_extract(body,'$.updatedAt')),'') FROM documents
             WHERE kind='deployment'),
          (SELECT COUNT(*) FROM documents WHERE kind='settings'),
          (SELECT COALESCE(SUM(LENGTH(body)),0) FROM documents WHERE kind='settings'),
          (SELECT COUNT(*) FROM documents WHERE kind='epg_verified_alias'),
          (SELECT COALESCE(SUM(LENGTH(body)),0) FROM documents WHERE kind='epg_verified_alias'),
          (SELECT COALESCE(MAX(json_extract(body,'$.verifiedAt')),'') FROM documents
             WHERE kind='epg_verified_alias'),
          (SELECT COUNT(*) FROM documents WHERE kind='epg_audit'),
          (SELECT COALESCE(SUM(LENGTH(body)),0) FROM documents WHERE kind='epg_audit'),
          (SELECT COALESCE(MAX(json_extract(body,'$.epgAuditedAt')),'') FROM documents
             WHERE kind='epg_audit'),
          (SELECT COUNT(*) FROM catalog)
    """).fetchone()
    return (*workspace, *row)


@asynccontextmanager
async def lifespan(_):
    global _STATE_CACHE
    initialize()
    _STATE_CACHE = None
    username, password = security.admin_credentials()
    policy_error = security.password_policy_error(username, password)
    if policy_error:
        raise RuntimeError(policy_error)
    if password and len(password) < security.password_min_length():
        LOG.warning("ADMIN_PASSWORD is shorter than %s characters. Use a longer unique "
                    "password before exposing the service.", security.password_min_length())
    if not password:
        LOG.warning("ADMIN_PASSWORD is not set: the management interface accepts "
                    "unauthenticated requests from private network addresses only.")
    yield


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


@app.middleware("http")
async def protect(request, call_next):
    path = request.url.path
    management = path == "/" or path.startswith(API)

    def finish(response):
        return security.security_headers(response, request)

    if request.method not in security.SAFE_METHODS and not security.same_origin(request):
        return finish(JSONResponse({"detail": "Cross-origin write rejected"}, 403))
    if request.method not in {"GET", "HEAD", "OPTIONS", "DELETE"}:
        length = request.headers.get("content-length", "")
        if not length.isdecimal() or int(length) > 20 * 1024 * 1024:
            return finish(JSONResponse({"detail": "Request size exceeds the limit or is unknown"}, 413))

    username, password = security.admin_credentials()
    if management and password:
        if not security.valid_credentials(request.headers.get("authorization", ""), username, password):
            return finish(Response(status_code=401,
                                   headers={"WWW-Authenticate": 'Basic realm="IPTV Manager"'}))
    elif path.startswith(API + "/epg/sources") and not password:
        return finish(JSONResponse({"detail": "Set ADMIN_PASSWORD to manage XMLTV sources"}, 403))
    elif management and not password and security.request_is_public(request) and not security.allow_public_admin():
        return finish(JSONResponse({
            "detail": "Set ADMIN_PASSWORD before exposing the management interface to a public network"
        }, 403))

    if request.method in security.WRITE_METHODS and path.startswith(API):
        allowed, retry_after = security.write_limiter.allow(security.client_address(request))
        if not allowed:
            return finish(JSONResponse({"detail": "Too many write requests. Retry shortly."}, 429,
                                       headers={"Retry-After": str(max(1, int(retry_after)))}))

    return finish(await call_next(request))


@app.exception_handler(ValueError)
async def invalid_value(request, exc):
    return JSONResponse({"detail": "Invalid source or request data"}, status_code=400)


def missing(message="Resource not found"):
    raise HTTPException(404, message)


def require(db, kind, key):
    return get(db, kind, key) or missing()


def channel_or_404(db, key):
    return channel(db, key) or missing("Feed not found")


def with_epg(db, ch, start):
    return discovery.with_epg(db, ch, start)


def verify_epg_selection(db, ch, config, previous, start):
    keys = ("selectedSuggestionId", "providerId", "providerChannelId", "exactXmltvId", "customXmltvUrl",
            "approved", "removed")
    changed = any(config.get(key) != previous.get(key) for key in keys)
    guide, _, _, _ = schedules.requested_mapping(db, ch, config, start, schedules.window(start, 3))
    config["scheduleAvailable"] = bool(guide)
    config["verificationPending"] = bool(
        config.get("approved") and not config.get("removed") and not guide
        and (changed or previous.get("verificationPending"))
    )
    return changed


def save_epg_verification(ch, config, previous, explicit=False):
    for key in ("selectedSuggestionId", "providerId", "providerChannelId", "exactXmltvId",
                "customXmltvUrl", "confirmMappingId"):
        if key in config and config.get(key) != previous.get(key):
            value = config[key]
            if value is not None and (not isinstance(value, str) or len(value) > 2048):
                raise HTTPException(422, f"Invalid EPG mapping field {key}")
    if "fallbackProviderIds" in config and config["fallbackProviderIds"] != previous.get("fallbackProviderIds"):
        fallbacks = config["fallbackProviderIds"]
        if (not isinstance(fallbacks, list) or len(fallbacks) > 100
                or any(not isinstance(value, str) or len(value) > 2048 for value in fallbacks)):
            raise HTTPException(422, "Invalid EPG fallback providers")
    changed = any(config.get(key) != previous.get(key) for key in (
        "selectedSuggestionId", "providerId", "providerChannelId", "exactXmltvId",
        "customXmltvUrl", "approved", "removed"))
    confirm = config.pop("confirmMappingId", None)
    if not (confirm or explicit or changed):
        config.pop("verifiedMappingId", None)
        if previous.get("verifiedMappingId"):
            config["verifiedMappingId"] = previous["verifiedMappingId"]
        return
    site, key = schedules.requested_identity(ch, config)
    mapping = epg_verification.mapping_id(ch, site, key, config)
    if confirm and confirm != mapping:
        raise HTTPException(409, "The EPG mapping changed. Review the current mapping before confirming.")
    confirmed = bool(mapping and (confirm or explicit and config.get("userVerified") is True))
    if confirmed or "userVerified" in config or previous.get("userVerified"):
        config["userVerified"] = confirmed
    config.pop("verifiedMappingId", None)
    if confirmed:
        config["verifiedMappingId"] = mapping


def channel_guide(db, ch, start):
    assessment = discovery.assess_epg(db, ch, start)
    return {"channel": discovery.with_epg(
        db, ch, start, assessment, audit=discovery.epg_audit_for(db, ch["id"])),
        "programmes": schedules.timeline(ch["id"], assessment.schedule, assessment.provider,
                                         lambda site: schedules.provider_name(db, site))}


@app.get(API + "/channels/{cid}")
def feed_detail(cid: str):
    start = engine.now()
    with database() as db:
        db.execute("BEGIN")
        return channel_guide(db, channel_or_404(db, cid), start)


@app.get("/healthz")
def healthz():
    with database() as db:
        db.execute("SELECT id FROM jobs LIMIT 1").fetchone()
    return {"status": "ok"}


def latest_discovery(db):
    row = db.execute(
        "SELECT body FROM documents WHERE kind='discovery' ORDER BY "
        "COALESCE(json_extract(body,'$.updatedAt'),json_extract(body,'$.startedAt')) DESC LIMIT 1"
    ).fetchone()
    return discovery_summary(json.loads(row[0])) if row else None


def activity_snapshot(db):
    jobs = [json.loads(row[0]) for row in db.execute("SELECT body FROM jobs ORDER BY created DESC LIMIT 150")]
    for job in jobs:
        job.pop("args", None)
    logs = [dict(id=j["id"], timestamp=j.get("completedAt") or j["startedAt"],
                 severity={"failed": "error", "completed": "success"}.get(j["status"], "info"),
                 category={"stream_validation": "Streams", "stream_revalidation": "Streams",
                           "epg_retrieval": "EPG", "epg_audit": "EPG",
                           "deployment_refresh": "Deployment",
                           "channel_discovery": "Discovery"}.get(j["type"], "System"),
                 title=j["title"], message=j.get("summary") or j["detail"], relatedId=j["relatedId"])
            for j in jobs]
    return dict(jobs=jobs, logs=logs, discovery=latest_discovery(db))


@app.get(API + "/activity")
def activity():
    with database() as db:
        return activity_snapshot(db)


@app.get(API + "/state")
def state(include_activity: bool = True):
    global _STATE_CACHE
    start = engine.now()
    with database() as db:
        db.execute("BEGIN")
        cache_key = None
        if not include_activity:
            cache_key = (str(store.DATA), state_signature(db),
                         start.replace(second=0, microsecond=0))
            with _STATE_CACHE_LOCK:
                cached = _STATE_CACHE
            if cached and cached[0] == cache_key and cached[1] > time.monotonic():
                return cached[2]
        playlists = collect(db, "playlist")
        workspace_ids = discovery.workspace_channel_ids(db)
        item_audit_ids = {(playlist["id"], item["itemId"]): epg_verification.playlist_audit_id(playlist, item)
                          for playlist in playlists for item in playlist["items"]}
        audits = epg_verification.audit_map(db, workspace_ids | set(item_audit_ids.values()))
        channels = {}
        channel_assessments = {}
        channel_cache = {}
        assessment_cache = {}
        enriched_cache = {}
        timeline_cache = {}
        provider_names = {}
        classification_cache = {}
        programme_map = {}
        coverage = []

        def load_channel(cid):
            if cid not in channel_cache:
                channel_cache[cid] = channel(db, cid)
            return channel_cache[cid]

        def provider_name(provider):
            if provider not in provider_names:
                provider_names[provider] = schedules.provider_name(db, provider)
            return provider_names[provider]

        def assessment_for(ch, cid, item, mode):
            key = epg_verification.playlist_scope(ch, item, mode)
            cache_key = (cid, key)
            if cache_key not in assessment_cache:
                assessment_cache[cache_key] = (
                    channel_assessments[cid] if key == "global"
                    else discovery.assess_epg(db, ch, start, item, mode))
            return key, assessment_cache[cache_key]

        def enriched_for(ch, cid, key, assessment):
            cache_key = (cid, key)
            if cache_key not in enriched_cache:
                enriched_cache[cache_key] = discovery.with_epg(
                    db, ch, start, assessment,
                    audit=audits.get(cid) if key == "global" else None)
            return enriched_cache[cache_key]

        def timeline_for(cid, key, assessment):
            cache_key = (cid, key)
            if cache_key not in timeline_cache:
                timeline_cache[cache_key] = schedules.timeline(
                    cid, assessment.schedule, assessment.provider, provider_name)
            return timeline_cache[cache_key]

        for pl in playlists:
            for item in pl["items"]:
                cid = item["channelId"]
                ch = load_channel(cid)
                mode = pl.get("epgMatchingMode", "automatic")
                if not ch:
                    coverage.append(dict(itemId=item["itemId"], playlistId=pl["id"], channelId=cid,
                                         status="missing", countryCode="", locked=False))
                    continue
                if cid not in channels:
                    channel_assessments[cid] = discovery.assess_epg(db, ch, start)
                    channels[cid] = enriched_for(ch, cid, "global", channel_assessments[cid])
                key, assessment = assessment_for(ch, cid, item, mode)
                config = item.get("epgOverride") or ch.get("epgOverride") or {}
                provider = assessment.provider
                name = provider_name(provider)
                programme_map[item["itemId"]] = timeline_for(cid, key, assessment)
                if cid not in programme_map:
                    programme_map[cid] = timeline_for(cid, "global", channel_assessments[cid])
                feed = ch.get("feed") or {}
                country_codes = feed.get("countryCodes") or []
                country = feed.get("countryCode") or (country_codes[0] if len(country_codes) == 1 else "")
                classification_key = (cid, key)
                if classification_key not in classification_cache:
                    classification_cache[classification_key] = discovery.classification(
                        assessment.schedule, start, config)
                item_audit = audits.get(item_audit_ids[pl["id"], item["itemId"]])
                cache_key = ((cid, key) if key == "global" else
                             (cid, key, item_audit.get("evidenceRevision") if item_audit else False))
                if cache_key not in enriched_cache:
                    enriched_cache[cache_key] = epg_verification.current(
                        db, ch, start, provider, assessment.key, assessment.schedule,
                        assessment.fetched, config, item_audit, compare=True)
                verification = enriched_cache[cache_key]
                if key == "global" and item_audit and not audits.get(cid):
                    verification = {**verification, "epgAuditStatus": "stale"}
                coverage.append(dict(itemId=item["itemId"], playlistId=pl["id"], channelId=cid,
                                     status=assessment.status,
                                     classification=classification_cache[classification_key],
                                     countryCode=country, providerId=provider,
                                     providerName=name, xmltvId=assessment.key,
                                     confidence=verification.get("epgConfidence"),
                                     confidenceScore=verification.get("epgConfidenceScore"),
                                     confidenceEvidence=verification.get("epgConfidenceEvidence"),
                                     mismatchWarnings=verification.get("epgMismatchWarnings"),
                                     agreement=verification.get("epgAgreement"),
                                     providerComparisons=verification.get("epgProviderComparisons"),
                                     contributors=verification.get("epgContributors"),
                                     mappingId=verification.get("epgMappingId"),
                                     auditStatus=verification.get("epgAuditStatus"),
                                     auditedAt=verification.get("epgAuditedAt"),
                                     potentialMismatch=verification.get("epgPotentialMismatch", False),
                                     userVerified=verification.get("epgUserVerified", False),
                                     lastRefresh=assessment.fetched, locked=bool(config.get("locked"))))
        for cid in sorted(workspace_ids - channels.keys()):
            ch = load_channel(cid)
            if ch:
                assessment = discovery.assess_epg(db, ch, start)
                channel_assessments[cid] = assessment
                channels[cid] = enriched_for(ch, cid, "global", assessment)
                if (ch.get("epgOverride") or {}).get("approved"):
                    programme_map[cid] = timeline_for(cid, "global", assessment)
        catalog_total = db.execute("SELECT COUNT(*) FROM catalog").fetchone()[0]
        provider_refresh = db.execute("SELECT MAX(successful) FROM epg_bulk_sources WHERE generation IS NOT NULL").fetchone()[0]
        auth_username, auth_password = security.admin_credentials()
        response = dict(channels=list(channels.values()), playlists=playlists,
                        deployments=collect(db, "deployment"),
                        settings={**(get(db, "settings", "user") or {}),
                                  "authEnabled": bool(auth_password),
                                  "authUsername": auth_username},
                        programmesByChannel=programme_map, epgCoverage=coverage,
                        lastBulkEpgRefresh=provider_refresh,
                        catalog=get(db, "settings", "catalog"), catalogTotal=catalog_total,
                        **(activity_snapshot(db) if include_activity else {}))
        if cache_key:
            with _STATE_CACHE_LOCK:
                _STATE_CACHE = (cache_key, time.monotonic() + _STATE_CACHE_SECONDS, response)
        return response


def catalog_query(db, countries="", q="", category="All", language="All", scope="All",
                  stream_status="All", epg_status="All", resolution="All", page=0, limit=50,
                  include_international=False, sort="name_asc"):
    return discovery.query(db, dict(countries=countries, q=q, category=category, language=language,
                                    scope=scope, stream_status=stream_status, epg_status=epg_status,
                                    resolution=resolution, include_international=include_international),
                           page, limit, sort)


@app.get(API + "/catalog")
def discover(countries: str = "", q: str = "", category: str = "All", language: str = "All",
             scope: str = "All", stream_status: str = "All", epg_status: str = "All",
             resolution: str = "All", include_international: bool = False, page: int = 0,
             sort: Literal["name_asc", "name_desc"] = "name_asc"):
    with database() as db:
        db.execute("BEGIN")
        return catalog_query(db, countries, q, category, language, scope, stream_status, epg_status,
                             resolution, max(0, min(page, 2000)), include_international=include_international,
                             sort=sort)


@app.get(API + "/catalog/ids")
def discover_ids(countries: str = "", q: str = "", category: str = "All", language: str = "All",
                 scope: str = "All", stream_status: str = "All", epg_status: str = "All",
                 resolution: str = "All", include_international: bool = False):
    with database() as db:
        db.execute("BEGIN")
        result = discovery.ids(db, dict(countries=countries, q=q, category=category, language=language,
                                        scope=scope, stream_status=stream_status, epg_status=epg_status,
                                        resolution=resolution, include_international=include_international))
    return {"ids": result, "total": len(result)}


def workspace_epg_filters(countries, q, category, stream_status):
    return dict(countries=[code.strip() for code in countries.split(",") if code.strip()],
                q=q.strip()[:200], category=category, stream_status=stream_status)


@app.get(API + "/workspace/epg-channels")
def workspace_epg_channels(countries: str = "", q: str = "", category: str = "All",
                           stream_status: str = "All", page: int = 0,
                           sort: Literal["name_asc", "name_desc"] = "name_asc"):
    with database() as db:
        db.execute("BEGIN")
        result = discovery.workspace_epg_query(
            db, workspace_epg_filters(countries, q, category, stream_status),
            max(0, min(page, 100000)), 50, sort)
    return result


@app.get(API + "/workspace/epg-channels/ids")
def workspace_epg_channel_ids(countries: str = "", q: str = "", category: str = "All",
                              stream_status: str = "All"):
    with database() as db:
        db.execute("BEGIN")
        matches = discovery.workspace_epg_matches(
            db, workspace_epg_filters(countries, q, category, stream_status))
    ids = sorted(ch["id"] for ch, _ in matches)
    return {"ids": ids, "total": len(ids)}


@app.post(API + "/discovery/preview")
def preview_discovery(value: dict):
    kind = value.get("type")
    if kind not in {"find_working_channels", "channel_discovery"}:
        raise HTTPException(422, "Unsupported discovery type")
    batch_size = value.get("batchSize", 50)
    if batch_size not in {25, 50, 100}:
        raise HTTPException(422, "Batch size must be 25, 50 or 100")
    selected_ids = value.get("ids") or []
    if not isinstance(selected_ids, list) or any(not isinstance(cid, str) for cid in selected_ids):
        raise HTTPException(422, "Selected feeds must be a list of IDs")
    with database() as db:
        result = discovery.scope(db, value.get("filters") or {}, kind, selected_ids,
                                 batch_size, bool(value.get("exhaustive", False)))
    return {**{key: item for key, item in result.items() if key != "eligibleIds"},
            "eligibleIdsCount": len(result["eligibleIds"])}


@app.post(API + "/discovery/{run_id}/results")
def discovery_results(run_id: str, value: dict = Body(default={})):
    filter = value.get("filter", "all")
    page = int(value.get("page", 0))
    page_size = int(value.get("pageSize", 50))
    select_all = bool(value.get("all", False))
    if filter not in {"all", "working", "verified_epg", "verified_stream", "failed", "missing", "potential", "untested"}:
        raise HTTPException(422, "Unsupported discovery result filter")
    page_size = 50 if select_all else max(1, min(page_size, 200))
    with database() as db:
        run = get(db, "discovery", run_id)
        if not run:
            missing("Discovery run not found")
        results = list(run.get("results", {}).values())
        if filter == "working":
            results = [item for item in results if item.get("bothVerified")]
        elif filter == "verified_epg":
            results = [item for item in results if item.get("epgVerified")]
        elif filter == "verified_stream":
            results = [item for item in results if item.get("streamVerified")]
        elif filter == "failed":
            results = [item for item in results if item.get("streamStatus") in discovery.FAILED_STREAMS]
        elif filter == "missing":
            results = [item for item in results if not item.get("epgVerified") and item.get("epgStatus") != "potential"]
        elif filter == "potential":
            results = [item for item in results if item.get("epgStatus") == "potential"]
        elif filter == "untested":
            results = [item for item in results if item.get("streamStatus") == "not_tested"]
        if select_all:
            return {"runId": run_id, "filter": filter, "total": len(results),
                    "results": results}
        start = max(0, page) * page_size
        return {"runId": run_id, "filter": filter, "total": len(results),
                "results": results[start:start + page_size], "page": page, "pageSize": page_size}


@app.get(API + "/backup")
def backup():
    descriptor, filename = tempfile.mkstemp(suffix=".sqlite3")
    os.close(descriptor)
    target = Path(filename)
    try:
        with database() as source:
            copy = sqlite3.connect(target)
            try:
                source.backup(copy)
                if copy.execute("PRAGMA quick_check").fetchone()[0] != "ok":
                    raise ValueError("Backup snapshot failed its integrity check")
            finally:
                copy.close()
    except Exception:
        target.unlink(missing_ok=True)
        raise
    return FileResponse(target, media_type="application/vnd.sqlite3", filename="iptv-manager.sqlite3",
                        headers={"Cache-Control": "no-store"}, background=BackgroundTask(target.unlink))


@app.put(API + "/settings")
def settings(value: dict):
    with database() as db:
        if "streamValidationTimeoutSec" in value and (
                type(value["streamValidationTimeoutSec"]) is not int or not 2 <= value["streamValidationTimeoutSec"] <= 30):
            raise HTTPException(422, "Invalid stream timeout")
        if "concurrentValidationLimit" in value and (
                type(value["concurrentValidationLimit"]) is not int or not 1 <= value["concurrentValidationLimit"] <= 4):
            raise HTTPException(422, "Use a probe concurrency of 1 to 4")
        for name, low, high in (("streamRevalidateWorkingHours", 1, 168),
                                ("streamRevalidateUnstableHours", 1, 24),
                                ("streamFailedBackoffMinutes", 15, 240),
                                ("streamFailedBackoffMaxHours", 1, 72),
                                ("epgAuditIntervalHours", 1, 168)):
            if name in value and (type(value[name]) is not int or not low <= value[name] <= high):
                raise HTTPException(422, f"Invalid value for {name}")
        if "epgAuditEnabled" in value and type(value["epgAuditEnabled"]) is not bool:
            raise HTTPException(422, "epgAuditEnabled must be true or false")
        put(db, "settings", value, "user")
    return value


@app.put(API + "/playlists/{pid}")
def save_playlist(pid: str, value: dict):
    if pid != value.get("id") or not isinstance(value.get("name"), str) or not value["name"].strip():
        raise HTTPException(422, "A playlist must have an ID and name")
    items = value.get("items")
    if not isinstance(items, list) or len(items) > 10000 or any(not isinstance(i, dict) for i in items):
        raise HTTPException(422, "Invalid playlist items")
    if any(not isinstance(item.get("itemId"), str) or not isinstance(item.get("channelId"), str) for item in items):
        raise HTTPException(422, "Each playlist item requires its own ID and feed ID")
    with database() as db:
        existing = get(db, "playlist", pid)
    previous_items = set() if not existing else {item.get("itemId") for item in existing.get("items", [])}
    new_ids = list(dict.fromkeys(item["channelId"] for item in items
                                 if item.get("itemId") not in previous_items))
    if new_ids:
        with database() as db:
            channels = [ch for cid in new_ids if (ch := channel(db, cid))]
        chosen = revalidate_stale_before_addition(channels)
        for item in items:
            if item.get("itemId") not in previous_items and item["channelId"] in chosen:
                item["preferredStreamId"] = chosen[item["channelId"]]
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        existing = get(db, "playlist", pid)
        if value.get("baseUpdatedAt") != (existing["updatedAt"] if existing else None):
            raise HTTPException(409, "Playlist changed on another device. Reload and retry.")
        value.pop("baseUpdatedAt", None)
        organization_only = value.pop("organizationOnly", False) is True
        persist_playlist(db, value, existing, refresh_epg=not organization_only)
    return value


def persist_playlist(db, playlist, existing, *, verified_items=None, publication_jobs=None,
                     refresh_epg=True):
    try:
        validate_organization(playlist)
    except ValueError as error:
        raise HTTPException(422, str(error)) from None
    pid = playlist["id"]
    previous_items = {i["itemId"]: i for i in existing["items"]} if existing else {}
    published_ids = {i.get("publishedId") for i in previous_items.values()}
    used_item_ids = set()
    channels = {}
    for index, item in enumerate(playlist["items"]):
        if item["itemId"] in used_item_ids:
            raise HTTPException(422, "Duplicate playlist item ID")
        used_item_ids.add(item["itemId"])
        cid = item["channelId"]
        if cid not in channels:
            channels[cid] = channel_or_404(db, cid)
        ch = channels[cid]
        config = item.get("epgOverride")
        if config is not None:
            if not isinstance(config, dict):
                raise HTTPException(422, "Invalid EPG override")
            old_item = previous_items.get(item["itemId"], {})
            previous = (old_item.get("epgOverride") or ch.get("epgOverride") or {}
                        if old_item.get("channelId", cid) == cid else {})
            if config != previous:
                save_epg_verification(ch, config, previous)
        published = previous_items.get(item["itemId"], {}).get("publishedId")
        if not published:
            feed = ch.get("sourceFeedId") or ch["id"]
            published = feed if feed not in published_ids else f"{feed}~{uuid4().hex}"
        item.update(publishedId=published, order=index)
        published_ids.add(published)
    playlist.update(updatedAt=timestamp(), provenance="verified_backend")
    put(db, "playlist", playlist)
    for dep in collect(db, "deployment"):
        if dep["playlistId"] != pid or (verified_items is not None and dep["status"] == "paused"):
            continue
        args = {"id": dep["id"]}
        if verified_items is not None:
            args.update(requiredEpgItems=verified_items, preserveGuide=True)
        if not refresh_epg:
            args.update(preserveSchedules=True, preserveGuide=True)
        job = enqueue(db, "deployment_refresh", "Publish playlist changes", args, dep["id"])
        if publication_jobs is not None:
            publication_jobs.append(job)
    return channels


def playlist_addition_ids(value):
    ids = value.get("channelIds")
    if not isinstance(ids, list) or len(ids) > 10000 or any(not isinstance(cid, str) for cid in ids):
        raise HTTPException(422, "Provide up to 10000 feed IDs")
    return list(dict.fromkeys(ids))


REVALIDATE_ADD_LIMIT = 50


def revalidate_stale_before_addition(channels, *, strict=False):
    """Probe stale selected streams before a feed is added to a playlist.

    The check is intentionally bounded and only applies to streams that already
    carry an explicit timestamp. Legacy documents without a check history are
    left to the normal background validation cadence.
    """
    now = engine.now()
    stale = []
    for ch in channels:
        source = reliability.selected_stream(ch)
        if not source:
            continue
        checked = source.get("lastCheckedAt") or source.get("checkedAt") or ch.get("lastValidatedAt")
        if checked and reliability.is_stale(source, now):
            stale.append((ch, source))
    if not stale:
        return {}
    if len(stale) > REVALIDATE_ADD_LIMIT:
        if strict:
            raise HTTPException(409, f"{len(stale)} selected channels need a stream recheck. "
                                     "Run Force Recheck and try again.")
        return {}
    with database() as db:
        prefs = get(db, "settings", "user") or {}
    timeout = max(2, min(int(prefs.get("streamValidationTimeoutSec", 8)), 30))
    concurrency = max(1, min(int(prefs.get("concurrentValidationLimit", 2)), 4))

    def check(item):
        ch, source = item
        result = probe(source, timeout=timeout)
        record_probe(ch["id"], source["id"], result, prefs)
        if result.get("status") == "verified":
            return ch["id"], source["id"]
        for alternative in reliability.ranked_streams(ch):
            if alternative["id"] == source["id"] or alternative.get("status") in reliability.FAILED_STATUSES:
                continue
            alternative_result = probe(alternative, timeout=timeout)
            record_probe(ch["id"], alternative["id"], alternative_result, prefs)
            if alternative_result.get("status") == "verified":
                return ch["id"], alternative["id"]
        return ch["id"], None

    results = []
    with ThreadPoolExecutor(max_workers=concurrency) as executor:
        futures = [executor.submit(check, item) for item in stale]
        for future in futures:
            results.append(future.result())

    failures = []
    chosen = {}
    blocked_cache = {}
    with database() as db:
        for cid, _ in results:
            ch = channel(db, cid)
            if not ch:
                continue
            verified = reliability.best_stream(ch, verified_only=True)
            if not verified:
                failures.append(cid)
                continue
            chosen[cid] = verified["id"]
            ch["bestStreamId"] = verified["id"]
            # A global channel change must not silently move an existing
            # deployment. New playlist items pin the verified source instead.
            if not deployment_failover_blocked(db, cid, blocked_cache):
                ch["selectedStreamId"] = verified["id"]
                ch["streamStatus"] = "verified"
                ch["lastValidatedAt"] = verified.get("lastCheckedAt") or verified.get("checkedAt")
                ch.pop("pendingFailoverStreamId", None)
            ch["streamReliability"] = reliability.summary(ch)
            put(db, "channel", ch)
    if failures and strict:
        raise HTTPException(409, f"{len(failures)} stale stream(s) failed revalidation and have no verified alternative.")
    return chosen


def playlist_item_feed(db, item):
    """Stable feed identity for an existing item, even if its channel doc is gone."""
    cid = item.get("channelId")
    ch = channel(db, cid) if isinstance(cid, str) else None
    if ch:
        return (ch.get("sourceFeedId") or item.get("sourceFeedId")
                or ch.get("id") or cid)
    for key in ("sourceFeedId", "publishedId"):
        value = item.get(key)
        if isinstance(value, str) and value:
            return value.split("~", 1)[0]
    return cid


def stream_health_bucket(ch):
    status = ch.get("streamStatus")
    if status == "verified":
        return "working"
    if status in discovery.FAILED_STREAMS:
        return "unavailable"
    if status == "not_tested":
        return "untested"
    return "unverified"


def verified_addition_preview(db, playlist, ids):
    present = {playlist_item_feed(db, item) for item in playlist["items"]}
    start = engine.now()
    new_ids = []
    seen = set()
    existing_count = repeated = 0
    selected_health = {"working": 0, "unavailable": 0, "untested": 0, "unverified": 0}
    new_health = dict(selected_health)
    for cid in ids:
        ch = channel_or_404(db, cid)
        if discovery.assess_epg(db, ch, start, consider_potential=False).status not in discovery.VERIFIED_EPG_STATUSES:
            raise HTTPException(409, "A selected feed no longer has verified EPG. Refresh the selection and try again.")
        health = stream_health_bucket(ch)
        selected_health[health] += 1
        feed = discovery.feed_id(ch)
        if feed in present:
            existing_count += 1
        elif feed in seen:
            repeated += 1
        else:
            new_ids.append(cid)
            new_health[health] += 1
        seen.add(feed)
    return {"selected": len(ids), "existing": existing_count, "repeated": repeated,
            "newCount": len(new_ids), "newIds": new_ids,
            "working": selected_health["working"], "unavailable": selected_health["unavailable"],
            "untested": selected_health["untested"], "unverified": selected_health["unverified"],
            "workingNew": new_health["working"], "unavailableNew": new_health["unavailable"],
            "untestedNew": new_health["untested"], "unverifiedNew": new_health["unverified"],
            "finalCount": len(playlist["items"]) + len(new_ids), "playlistUpdatedAt": playlist["updatedAt"]}


@app.post(API + "/playlists/{pid}/items/preview")
def preview_verified_additions(pid: str, value: dict):
    ids = playlist_addition_ids(value)
    with database() as db:
        require(db, "playlist", pid)
        channels = [ch for cid in ids if (ch := channel(db, cid))]
    revalidate_stale_before_addition(channels, strict=True)
    with database() as db:
        db.execute("BEGIN")
        return verified_addition_preview(db, require(db, "playlist", pid), ids)


@app.post(API + "/playlists/{pid}/items")
def append_playlist_channels(pid: str, value: dict):
    ids = playlist_addition_ids(value)
    verified = value.get("verifiedWorkspace") is True
    with database() as db:
        channels = [ch for cid in ids if (ch := channel(db, cid))]
    chosen_streams = revalidate_stale_before_addition(channels, strict=verified)
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        existing = require(db, "playlist", pid)
        if verified:
            preview = verified_addition_preview(db, existing, ids)
            if preview["newIds"] and preview != value.get("expectedPreview"):
                raise HTTPException(409, "The playlist or selection changed. Review a new preview before adding.")
            ids = preview["newIds"]
        else:
            present = {playlist_item_feed(db, item) for item in existing["items"]}
            seen = set()
            additions = []
            for cid in ids:
                if cid in present:
                    continue
                ch = channel(db, cid)
                if ch:
                    feed = discovery.feed_id(ch)
                    if feed in present or feed in seen:
                        continue
                    seen.add(feed)
                # A missing feed reaches persist_playlist so organization
                # validation and the existing 404 response remain unchanged.
                additions.append(cid)
            ids = additions
        assignment = {"organization": value.get("organization", "country_category"), "folderId": value.get("folderId")}
        additions = []
        for cid in ids:
            item = dict(itemId=uuid4().hex, channelId=cid, **assignment)
            pinned = chosen_streams.get(cid)
            if not pinned and verified:
                current = channel(db, cid)
                best = reliability.best_stream(current, verified_only=True) if current else None
                pinned = best["id"] if best else None
            if pinned:
                item["preferredStreamId"] = pinned
            additions.append(item)
        playlist = existing
        added_channels = []
        publication_jobs = []
        if additions:
            if verified:
                for item in additions:
                    item["followVerifiedFeedEpg"] = True
            items = [*existing["items"], *additions]
            if len(items) > 10000:
                raise HTTPException(422, "Invalid playlist items")
            playlist = {**existing, "items": items}
            if verified:
                channels = persist_playlist(db, playlist, existing, verified_items=[item["itemId"] for item in additions],
                                            publication_jobs=publication_jobs)
            else:
                channels = persist_playlist(db, playlist, existing)
            added_channels = [channels[item["channelId"]] for item in additions]
    result = {"playlist": playlist, "added": len(additions), "channels": added_channels}
    if verified:
        result["jobs"] = publication_jobs
    return result


@app.post(API + "/playlists/{pid}/sync-epg")
def sync_playlist_epg(pid: str):
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        playlist = require(db, "playlist", pid)
        if not any(item.get("enabled") is not False for item in playlist["items"]):
            raise HTTPException(422, "The playlist has no enabled channels.")
        targets = [dep for dep in collect(db, "deployment")
                   if dep["playlistId"] == pid and dep["status"] != "paused"]
        specifications = [("deployment_refresh", dep["id"], {"id": dep["id"], "preserveGuide": True})
                          for dep in targets] or [("epg_retrieval", pid, {"playlistId": pid})]
        jobs = []
        for kind, related, args in specifications:
            pending = db.execute("""SELECT body FROM jobs WHERE status IN ('queued','running')
                AND json_extract(body,'$.relatedId')=? AND json_extract(body,'$.title')='Sync playlist EPG'
                AND json_extract(body,'$.type')=? LIMIT 1""", (related, kind)).fetchone()
            jobs.append(json.loads(pending[0]) if pending else enqueue(db, kind, "Sync playlist EPG", args, related))
    return {"jobs": jobs}


@app.delete(API + "/playlists/{pid}")
def remove_playlist(pid: str):
    paused = []
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        for dep in collect(db, "deployment"):
            if dep["playlistId"] == pid and dep["status"] != "paused":
                dep.update(status="paused", updatedAt=timestamp())
                put(db, "deployment", dep)
                paused.append(dep)
        db.execute("DELETE FROM documents WHERE kind='playlist' AND id=?", (pid,))
    return {"deployments": paused}


@app.post(API + "/import")
def import_playlist(value: dict):
    try:
        starter = value.get("starter") is True
        data = (ASSETS.joinpath("XLab-USA-Mexico-Starter.m3u").read_bytes() if starter else
                download(value["url"]) if value.get("url") else value.get("text", "").encode())
        with database() as db:
            return import_m3u(db, "XLab USA & Mexico" if starter else value.get("name", "Imported M3U"),
                              data, starter=starter)
    except (ValueError, OSError) as exc:
        raise HTTPException(400, str(exc) if type(exc) is ValueError else "Source download failed") from None


@app.post(API + "/playlists/{pid}/custom-channel")
def custom_channel(pid: str, value: dict):
    name, url = value.get("name"), value.get("url")
    if not isinstance(name, str) or not name.strip() or not isinstance(url, str):
        raise HTTPException(422, "Provide a channel name and stream URL")
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        pl = require(db, "playlist", pid)
        imported = import_m3u(db, name, f"#EXTM3U\n#EXTINF:-1,{name.strip().replace(chr(10), ' ').replace(chr(13), ' ')}\n{url}".encode())
        item = imported["items"][0]
        item.update(organization=value.get("organization", "country_category"), folderId=value.get("folderId"))
        playlist = {**pl, "items": [*pl["items"], item]}
        channels = persist_playlist(db, playlist, pl)
        db.execute("DELETE FROM documents WHERE kind='playlist' AND id=?", (imported["id"],))
    return {**item, "playlist": playlist, "channel": channels[item["channelId"]]}


@app.get(API + "/playlists/{pid}/preview")
def preview(pid: str):
    start = engine.now()
    with database() as db:
        pl = require(db, "playlist", pid)
        entries = []
        for item in ordered_items(pl["items"], pl.get("folders", [])):
            if item.get("enabled") is False:
                continue
            ch = channel_or_404(db, item["channelId"])
            source = selected_stream(ch, item)
            if source is None:
                raise HTTPException(422, "A playlist item lacks a selected stream")
            guide, _, _ = schedules.selected(db, ch, item, pl.get("epgMatchingMode", "automatic"),
                                              start, schedules.window(start, 3))
            entries.append((item, ch, item.get("publishedId") or ch["id"], source, guide))
        countries = catalog_country_names(db)
    m3u, guide = render(entries, "", pl.get("m3uHeader"), pl.get("folders", []), countries,
                        pl.get("organizationMode"))
    return {"m3u": m3u, "xmltv": schedules.unpack(guide).decode()}


@app.post(API + "/epg/custom/{cid}")
def custom_epg(cid: str, value: dict):
    with database() as db:
        ch = channel_or_404(db, cid)
    feed = ch.get("sourceFeedId") or cid
    url, key = value.get("url"), value.get("xmltvId")
    payload = None
    if not isinstance(key, str) or not key or len(key) > 500:
        raise HTTPException(422, "Provide the exact XMLTV channel ID")
    if value.get("file"):
        try:
            payload = base64.b64decode(value["file"], validate=True)
        except (ValueError, binascii.Error):
            raise HTTPException(422, "Invalid XMLTV upload") from None
        if len(payload) > 16 * 1024 * 1024:
            raise HTTPException(413, "XMLTV upload exceeds 16 MiB")
        url = "upload:" + schedules.identity("upload", key, feed, base64.b64encode(payload[:64]).decode() + uuid4().hex)
    elif not isinstance(url, str) or len(url) > 2048 or not url.startswith(("https://", "http://")):
        raise HTTPException(422, "Provide an HTTP or HTTPS XMLTV URL")
    start = engine.now()
    try:
        found = schedules.retrieve_custom(url, feed, key, start, 7, payload)
    except Exception as exc:
        raise HTTPException(422, f"XMLTV source could not be read ({type(exc).__name__})") from None
    if not found:
        raise HTTPException(422, "No usable programmes found for the exact XMLTV ID")
    with database() as db:
        guide, fetched = schedules.cached(db, "custom", feed, key, start, schedules.window(start, 7), url)
    programmes = [schedules.programme(cid, guide[slot], "Custom XMLTV") for slot in sorted(guide)]
    return dict(suggestionId=schedules.identity("custom", key, feed, url), providerId="custom",
                providerName=value.get("name") or "Custom XMLTV", providerChannelName=key, exactXmltvId=key,
                providerChannelId=key, countryCode=ch["countryCode"], countryName=ch["countryName"],
                countryFlag=ch["countryFlag"], language=ch["language"], regionalFeed=ch["feed"]["regionLabel"],
                timezone=ch["feed"]["timezone"], timezoneOffsetHours=ch["feed"]["timezoneOffsetHours"],
                identityConfidence=0, scheduleAvailable=True, scheduleCoverageHours=round(sum(
                    p["durationMin"] for p in programmes)/60, 1),
                availableScheduleDates=[(start+timedelta(days=d)).date().isoformat()
                                        for d in sorted(engine.schedule_days(guide, start, days=7))],
                currentProgramme=next((p for p in programmes if p["startTime"] <= start.isoformat() < p["endTime"]), None),
                upcomingProgramme=next((p for p in programmes if p["startTime"] > start.isoformat()), None),
                lastSuccessfulRetrieval=fetched, matchStatus="possible_match", isCustom=True,
                matchReason="Schedule verified. Review the station and regional feed before applying.",
                rankScore=50, customXmltvUrl=url, provenance="verified_backend", programmes=programmes[:50])


@app.put(API + "/channels/{cid}")
def save_channel(cid: str, value: dict):
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        ch = channel_or_404(db, cid)
        allowed = {"selectedStreamId", "epgOverride"}
        if "selectedStreamId" in value:
            source = next((s for s in ch["streams"] if s["id"] == value["selectedStreamId"]), None)
            if not source:
                raise HTTPException(422, "Unknown stream")
            ch["streamStatus"] = source["status"]
        if isinstance(value.get("epgOverride"), dict):
            save_epg_verification(ch, value["epgOverride"], ch.get("epgOverride") or {},
                                  explicit=value["epgOverride"].get("userVerified") is True
                                  and not (ch.get("epgOverride") or {}).get("userVerified"))
        elif "epgOverride" in value and value["epgOverride"] is not None:
            raise HTTPException(422, "Invalid EPG override")
        ch.update({k: v for k, v in value.items() if k in allowed})
        put(db, "channel", ch)
        if isinstance(value.get("epgOverride"), dict):
            schedules.remember_verified_alias(db, ch, value["epgOverride"], engine.now())
    return ch


@app.patch(API + "/channels/{cid}/epg")
def update_feed_epg(cid: str, patch: dict):
    start = engine.now()
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        ch = channel_or_404(db, cid)
        previous = ch.get("epgOverride") or {}
        config = {**previous, **patch, "lastUpdatedAt": start.isoformat()}
        save_epg_verification(ch, config, previous, explicit="userVerified" in patch)
        changed = verify_epg_selection(db, ch, config, previous, start)
        ch["epgOverride"] = config
        put(db, "channel", ch)
        if config["scheduleAvailable"]:
            schedules.remember_verified_alias(db, ch, config, start)
        result = channel_guide(db, ch, start)
        if config["scheduleAvailable"] and (changed or not previous.get("scheduleAvailable")):
            affected = {playlist["id"] for playlist in collect(db, "playlist") if any(
                item["channelId"] == cid and item.get("enabled") is not False and not item.get("epgOverride")
                for item in playlist["items"])}
            for deployment in collect(db, "deployment"):
                if deployment["playlistId"] in affected and deployment["status"] != "paused":
                    enqueue(db, "deployment_refresh", "Publish verified EPG mapping", {"id": deployment["id"]}, deployment["id"])
    return result


@app.post(API + "/channels/{cid}/streams/{sid}/probe")
def stream_probe(cid: str, sid: str):
    with database() as db:
        ch = channel_or_404(db, cid)
    source = next((source for source in ch["streams"] if source["id"] == sid), None)
    if not source:
        missing("Stream not found")
    with database() as db:
        prefs = get(db, "settings", "user") or {}
    if not PROBE_SLOTS.acquire(blocking=False):
        raise HTTPException(429, "Stream check capacity reached. Retry shortly.")
    try:
        result = probe(source, timeout=max(2, min(int(prefs.get("streamValidationTimeoutSec", 8)), 30)))
    finally:
        PROBE_SLOTS.release()
    record_probe(cid, sid, result)
    return {**result, "channelId": cid, "streamId": sid}


@app.post(API + "/streams/recheck")
def recheck_streams(value: dict = Body(default={})):
    """Queue an explicit bounded recheck of workspace streams (never the catalog)."""
    ids = value.get("ids")
    if ids is None:
        with database() as db:
            ids = sorted(discovery.workspace_channel_ids(db))
    if not isinstance(ids, list) or len(ids) > 100000 or any(not isinstance(cid, str) for cid in ids):
        raise HTTPException(422, "Provide up to 100000 channel IDs")
    with database() as db:
        ids = list(dict.fromkeys(ids))
        job = enqueue(db, "stream_revalidation", value.get("title", "Force stream recheck"),
                      {"ids": ids, "force": True})
    return job


@app.get(API + "/channels/{cid}/replacements")
def replacements(cid: str):
    with database() as db:
        ch = channel_or_404(db, cid)
        row = db.execute("SELECT body FROM catalog WHERE id=?", (ch.get("sourceFeedId") or cid,)).fetchone()
        sources = json.loads(row[0])["streams"] if row else []
        additions = [s for s in sources if s["id"] not in {x["id"] for x in ch["streams"]}]
        ch["streams"] += additions
        put(db, "channel", ch)
    return additions


def bulk_source(db, source_id):
    return db.execute("SELECT * FROM epg_bulk_sources WHERE id=?", (source_id,)).fetchone() or missing("XMLTV source not found")


@app.get(API + "/epg/sources")
def bulk_sources():
    with database() as db:
        rows = db.execute("SELECT * FROM epg_bulk_sources ORDER BY json_extract(body,'$.priority'),id").fetchall()
        return [bulk_epg.public_source(db, row) for row in rows]


@app.post(API + "/epg/sources/test")
def test_bulk_source(value: dict):
    url, options = bulk_epg.config(value)
    if not BULK_TEST_SLOT.acquire(blocking=False):
        raise HTTPException(429, "Another XMLTV test is already running")
    owner = uuid4().hex
    leased = False
    try:
        with database() as db:
            db.execute("BEGIN IMMEDIATE")
            existing = db.execute("SELECT * FROM epg_bulk_sources WHERE url=?", (url,)).fetchone()
            if existing and existing["generation"] and not existing["error"]:
                stats = json.loads(existing["stats"])
                stats.pop("digest", None)
                return {**stats, "reused": True}
            if existing and existing["lease_until"] > time.time():
                raise HTTPException(409, "This source is already refreshing")
            if existing and existing["next"] > time.time() and existing["error"]:
                raise HTTPException(429, "This source will retry after its current backoff")
            if existing and not existing["generation"] and json.loads(existing["body"])["enabled"]:
                raise HTTPException(409, "This source is registered. Use Refresh to queue a download.")
            db.execute("DELETE FROM epg_bulk_test_leases WHERE expires<=?", (time.time(),))
            if not db.execute("INSERT OR IGNORE INTO epg_bulk_test_leases VALUES (?,?,?)",
                              (url, owner, time.time() + 1200)).rowcount:
                raise HTTPException(409, "This source is already being tested")
            leased = True
        try:
            return bulk_epg.test_source(url, options["timeout"])
        except Exception as error:
            raise HTTPException(422, str(error)[:240] if isinstance(error, (ValueError, TimeoutError))
                                else "XMLTV could not be downloaded or parsed") from None
    finally:
        try:
            if leased:
                with database() as db:
                    db.execute("DELETE FROM epg_bulk_test_leases WHERE url=? AND owner=?", (url, owner))
        finally:
            BULK_TEST_SLOT.release()


@app.post(API + "/epg/sources")
@app.put(API + "/epg/sources/{source_id}")
def save_bulk_source(value: dict, source_id: str | None = None):
    url, options = bulk_epg.config(value)
    try:
        endpoint(url, public_only=True)
    except ValueError as error:
        raise HTTPException(422, str(error)) from None
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        existing = bulk_source(db, source_id) if source_id else None
        source_id = source_id or uuid4().hex
        alias = db.execute("SELECT id FROM epg_bulk_sources WHERE url=? AND id<>?", (url, source_id)).fetchone()
        if alias:
            raise HTTPException(409, "This XMLTV URL is already registered")
        if existing and existing["lease_until"] > time.time():
            raise HTTPException(409, "Wait for the current refresh to finish")
        if existing and existing["url"] == url:
            db.execute("UPDATE epg_bulk_sources SET body=? WHERE id=?", (json.dumps(options), source_id))
        elif existing:
            db.execute("""UPDATE epg_bulk_sources SET url=?,body=?,etag=NULL,modified=NULL,next=0,
                status='pending',error=NULL,failures=0 WHERE id=?""", (url, json.dumps(options), source_id))
        else:
            db.execute("INSERT INTO epg_bulk_sources(id,url,body) VALUES (?,?,?)", (source_id, url, json.dumps(options)))
        return bulk_epg.public_source(db, bulk_source(db, source_id))


@app.delete(API + "/epg/sources/{source_id}")
def delete_bulk_source(source_id: str):
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        source = bulk_source(db, source_id)
        if source["lease_until"] > time.time():
            raise HTTPException(409, "Wait for the current refresh to finish")
        db.execute("DELETE FROM epg_bulk_sources WHERE id=?", (source_id,))
    return {}


@app.post(API + "/epg/sources/{source_id}/refresh")
def refresh_bulk_source(source_id: str):
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        source = bulk_source(db, source_id)
        if source["lease_until"] > time.time():
            return {"queued": False}
        options = json.loads(source["body"])
        if not options["enabled"]:
            raise HTTPException(409, "Enable the source before refreshing")
        if source["error"] and source["next"] > time.time():
            raise HTTPException(429, "This source will retry after its current backoff")
        if source["successful"] and engine.now() - datetime.fromisoformat(source["successful"]) < timedelta(minutes=15):
            raise HTTPException(429, "This source was refreshed within the last 15 minutes")
        db.execute("UPDATE epg_bulk_sources SET next=0,status='pending' WHERE id=?", (source_id,))
    return {"queued": True}


@app.get(API + "/epg/sources/{source_id}/channels")
def bulk_source_channels(source_id: str, q: str = "", page: int = 0):
    page = max(0, min(page, 10000))
    q = q.strip()[:120]
    with database() as db:
        source = bulk_source(db, source_id)
        rows = db.execute("""SELECT id,name,language FROM epg_bulk_channels WHERE source=? AND generation=?
            AND (instr(lower(name),lower(?))>0 OR instr(lower(id),lower(?))>0) ORDER BY id LIMIT 51 OFFSET ?""",
            (source_id, source["generation"], q, q, page * 50)).fetchall()
    return {"channels": [dict(row) for row in rows[:50]], "more": len(rows) > 50}


@app.get(API + "/epg/match/{cid}")
def match(cid: str, mode: str = "automatic", q: str = ""):
    with database() as db:
        ch = channel_or_404(db, cid)
        start = engine.now()
        results = schedules.candidates(db, ch, start, query=q[:120], manual=mode == "manual")
        feed = ch.get("sourceFeedId") or cid
        if q:
            results = [candidate for candidate in results if q.casefold() in " ".join(
                str(candidate[key]) for key in ("providerName", "providerChannelName", "providerChannelId")).casefold()]
        for candidate in results[:60]:
            guide, _ = schedules.cached(db, candidate["providerId"], feed, candidate["providerChannelId"],
                                        start, schedules.window(start, 3))
            preview_limit = 12 if candidate["providerId"].startswith("bulk:") else 50
            candidate["programmes"] = [schedules.programme(cid, guide[slot], candidate["providerName"])
                                        for slot in sorted(guide)[:preview_limit]]
        return {"channelId": cid, "mode": mode, "suggestions": results[:60], "provenance": "verified_backend"}


@app.post(API + "/jobs")
def create_job(value: dict):
    kind = value.get("type")
    with database() as db:
        ids = value.get("ids", [])
        filters = value.get("filters")
        if filters is not None and not isinstance(filters, dict):
            raise HTTPException(422, "Invalid discovery filters")
        if kind in {"find_working_channels", "channel_discovery"}:
            batch_size = value.get("batchSize", 50)
            if batch_size not in {25, 50, 100}:
                raise HTTPException(422, "Batch size must be 25, 50 or 100")
            exhaustive = bool(value.get("exhaustive", False))
            signature = discovery_signature(kind, filters or {}, ids, batch_size, exhaustive)
            for row in db.execute("SELECT body FROM jobs WHERE status IN ('queued','running')"):
                existing = json.loads(row[0])
                if (existing.get("type") == kind and
                        (existing.get("args") or {}).get("signature") == signature):
                    return {**existing, "deduplicated": True}
            try:
                scope = discovery.scope(db, filters or {}, kind, ids, batch_size, exhaustive)
            except ValueError:
                raise HTTPException(422, "Select at least one country, category, language, resolution, region or search filter")
            run = create_discovery_run(db, kind, value.get("title", "Discovery"), scope)
            job = enqueue(db, kind, value.get("title", "Discovery"),
                          {"runId": run["id"], "signature": signature,
                           "filters": scope["filters"], "ids": ids,
                           "batchSize": batch_size, "exhaustive": exhaustive})
            run["jobId"] = job["id"]
            put(db, "discovery", run)
            update(db, job, totalItems=scope["eligible"], processedItems=0,
                   detail=f"Batch 1/{scope['batches'] or 1}")
            return job
        if kind == "channel_discovery" and not ids and not filters:
            result = catalog_query(db, countries=",".join(value.get("countries", [])),
                                   category=value.get("category", "All"), epg_status="potential")
            ids = [ch["id"] for ch in result["channels"]]
        if kind not in {"channel_discovery", "epg_retrieval", "smart_epg_matching", "stream_validation",
                        "stream_revalidation", "epg_audit", "find_working_channels", "catalog_refresh"}:
            raise HTTPException(422, "Unsupported job type")
        if not isinstance(ids, list) or len(ids) > 100000 or any(not isinstance(cid, str) for cid in ids):
            raise HTTPException(422, "Job supports up to 100000 selected feed IDs")
        if not ids and not filters and kind not in {"catalog_refresh", "epg_audit"}:
            raise HTTPException(422, "Select at least one feed or provide discovery filters")
        args = {"ids": list(dict.fromkeys(ids)), "filters": filters}
        if kind in SEARCH_JOB_TYPES:
            # Repeated button clicks must join the existing search instead of
            # queueing an identical provider/stream sweep.
            key = json.dumps({"type": kind, "args": args}, sort_keys=True, separators=(",", ":"))
            for row in db.execute("SELECT body FROM jobs WHERE status IN ('queued','running')"):
                existing = json.loads(row[0])
                if (existing.get("type") == kind and json.dumps(
                        {"type": existing.get("type"), "args": existing.get("args") or {}},
                        sort_keys=True, separators=(",", ":")) == key):
                    return {**existing, "deduplicated": True}
        return enqueue(db, kind, value.get("title", "Refresh"), args)


@app.post(API + "/discovery/{run_id}/pause")
def pause_discovery_run(run_id: str):
    try:
        run = pause_discovery(run_id)
    except ValueError:
        missing("Discovery run not found")
    return discovery_summary(run)


@app.post(API + "/discovery/{run_id}/resume")
def resume_discovery_run(run_id: str):
    try:
        run = resume_discovery(run_id)
    except ValueError:
        missing("Discovery run not found")
    return discovery_summary(run)


@app.post(API + "/jobs/cancel-all")
def cancel_all_jobs():
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        cancelled = 0
        for row in db.execute("SELECT body FROM jobs WHERE status IN ('queued','running')").fetchall():
            job = json.loads(row[0])
            if job["type"] in SEARCH_JOB_TYPES:
                update(db, job, status="cancelled", completedAt=timestamp())
                cancelled += 1
    return {"cancelled": cancelled}


@app.delete(API + "/jobs/history")
def clear_job_history():
    with database() as db:
        deleted = db.execute(
            "DELETE FROM jobs WHERE status IN ('completed','failed','cancelled')").rowcount
    return {"deleted": deleted}


@app.delete(API + "/jobs/{jid}")
def cancel_job(jid: str):
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute("SELECT body FROM jobs WHERE id=? AND status IN ('queued','running')", (jid,)).fetchone()
        if row:
            job = json.loads(row[0])
            update(db, job, status="cancelled", completedAt=timestamp())
            return {**job, "cancelled": True}
    return {"cancelled": False}


@app.post(API + "/playlists/{pid}/validate")
def validate(pid: str):
    with database() as db:
        playlist = require(db, "playlist", pid)
        items = [i for i in playlist["items"] if i.get("enabled") is not False]
        start = engine.now()
        covered = working = unavailable = 0
        seen, duplicates = set(), set()
        for item in items:
            cid = item["channelId"]
            ch = channel_or_404(db, cid)
            source = selected_stream(ch, item)
            guide, _, _ = schedules.selected(db, ch, item, playlist.get("epgMatchingMode", "automatic"),
                                              start, schedules.window(start, 3))
            covered += bool(guide)
            working += bool(source and source["status"] == "verified")
            unavailable += not source or source["status"] == "unavailable"
            if cid in seen:
                duplicates.add(cid)
            seen.add(cid)
    total = len(items)
    with database() as db:
        job = enqueue(db, "playlist_validation", "Validate playlist", {}, pid)
        update(db, job, status="completed", totalItems=total, processedItems=total, progress=100,
               completedAt=timestamp(), summary=f"{covered}/{total} feeds with schedules; {working}/{total} verified streams")
    return dict(playlistId=pid, totalChannels=total, checkedAt=timestamp(), workingStreams=working,
                unavailableStreams=unavailable, untestedStreams=total-working-unavailable,
                verifiedEpgChannels=covered, partialEpgChannels=0, missingEpgChannels=total-covered,
                epgCoveragePct=round(100*covered/max(1,total)), duplicateChannelIds=sorted(duplicates), warnings=[])


@app.put(API + "/deployments/{did}")
def save_deployment(did: str, value: dict):
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        old = get(db, "deployment", did)
        if old:
            edits = {"name", "autoStreamUpdates", "autoEpgUpdates", "autoFailover",
                     "refreshIntervalHours", "epgDurationDays", "accessTokenEnabled",
                     "preserveLastKnownGood", "selfHealingEnabled", "selfHealingMode", "status"}
            dep = {**old, **{k:v for k,v in value.items() if k in edits}}
            if not get(db, "playlist", dep["playlistId"]) and dep["status"] != "paused":
                raise HTTPException(409, "The source playlist was deleted")
        else:
            require(db, "playlist", value.get("playlistId"))
            slug = value.get("slug")
            if not isinstance(slug, str) or not SLUG.fullmatch(slug):
                raise HTTPException(422, "URL slug must be 1-80 characters using lowercase letters, "
                                         "numbers or hyphens, and start with a letter or number.")
            owner = next((d for d in collect(db, "deployment") if d["slug"] == slug), None)
            if owner:
                raise HTTPException(409, f"URL slug '{slug}' is already used by '{owner['name']}'. "
                                         "Edit that deployment or choose a different slug.")
            dep = {**value, "id": did,
                   "accessToken": secrets.token_urlsafe(32), "createdAt": timestamp(),
                   "provenance": "verified_backend", "status": "active", "versions": [], "currentVersion": 0,
                   "channelCount": 0, "workingStreams": 0, "epgCoveragePct": 0, "lastRefreshedAt": "",
                   "nextScheduledRefreshAt": (engine.now()+timedelta(hours=12)).isoformat()}
            dep.setdefault("autoFailover", False)
            dep["selfHealingEnabled"] = value.get("selfHealingEnabled", False)
            dep["selfHealingMode"] = value.get("selfHealingMode", self_healing.DEFAULT_MODE)
            dep["selfHealingState"] = {}
            dep["selfHealingEvents"] = []
        if "autoFailover" in dep and type(dep["autoFailover"]) is not bool:
            raise HTTPException(422, "autoFailover must be true or false")
        if dep.get("selfHealingEnabled") is not None and type(dep["selfHealingEnabled"]) is not bool:
            raise HTTPException(422, "selfHealingEnabled must be true or false")
        if dep.get("selfHealingMode", self_healing.DEFAULT_MODE) not in self_healing.MODES:
            raise HTTPException(422, "Invalid Self-Healing mode")
        if dep.get("refreshIntervalHours") not in {6, 12, 24} or dep.get("epgDurationDays") not in {1, 3, 7}:
            raise HTTPException(422, "Invalid deployment refresh interval or guide duration")
        dep["updatedAt"] = timestamp()
        put(db, "deployment", dep)
        if value.get("rotateToken") is True and old:
            dep["accessToken"] = secrets.token_urlsafe(32)
            put(db, "deployment", dep)
        if get(db, "playlist", dep["playlistId"]) and (not old or set(value) - {"status", "rotateToken"}):
            enqueue(db, "deployment_refresh", "Publish playlist", {"id": did}, did)
    return dep


@app.post(API + "/deployments/{did}/refresh")
def refresh_deployment(did: str, value: dict = Body(default={})):
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        dep = require(db, "deployment", did)
        if not get(db, "playlist", dep["playlistId"]):
            raise HTTPException(409, "The source playlist was deleted")
        pending = db.execute("""SELECT body FROM jobs WHERE status IN ('queued','running')
            AND json_extract(body,'$.relatedId')=? AND json_extract(body,'$.type')='deployment_refresh'
            LIMIT 1""", (did,)).fetchone()
        if pending:
            return json.loads(pending[0])
        args = {"id": did}
        if value.get("revalidateStreams") is True:
            args["revalidateStreams"] = True
            return enqueue(db, "deployment_refresh",
                           "Revalidate Self-Healing playlist", args, did)
        return enqueue(db, "deployment_refresh", "Refresh playlist now", args, did)


@app.post(API + "/deployments/{did}/sync-epg")
def sync_deployment_epg(did: str):
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        dep = require(db, "deployment", did)
        if not get(db, "playlist", dep["playlistId"]):
            raise HTTPException(409, "The source playlist was deleted")
        pending = db.execute("""SELECT body FROM jobs WHERE status IN ('queued','running')
            AND json_extract(body,'$.relatedId')=? AND json_extract(body,'$.type')='deployment_refresh'
            AND json_extract(body,'$.title')='Sync deployment EPG' LIMIT 1""", (did,)).fetchone()
        job = json.loads(pending[0]) if pending else enqueue(
            db, "deployment_refresh", "Sync deployment EPG",
            {"id": did, "preserveGuide": True}, did)
    return {"jobs": [job]}


@app.post(API + "/deployments/{did}/restore/{version}")
def restore(did: str, version: int):
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        dep = require(db, "deployment", did)
        snapshot = next((v for v in dep["versions"] if v["versionNumber"] == version), None)
        if not snapshot or not db.execute(
                "SELECT 1 FROM releases WHERE deployment=? AND version=?", (did, version)).fetchone():
            missing()
        dep.update(currentVersion=version, channelCount=snapshot["channelCount"],
                   workingStreams=snapshot["workingStreams"], epgCoveragePct=snapshot["epgCoveragePct"],
                   updatedAt=timestamp())
        put(db, "deployment", dep)
    return dep


def delete_deployment(db, did):
    db.execute("DELETE FROM releases WHERE deployment=?", (did,))
    db.execute("DELETE FROM documents WHERE kind='deployment' AND id=?", (did,))


@app.delete(API + "/deployments/{did}")
def remove_deployment(did: str):
    with database() as db:
        delete_deployment(db, did)
    return {}


@app.api_route("/playlists/{slug}/{filename}", methods=["GET", "HEAD"], name="artifact")
def artifact(slug: str, filename: str, request: Request, token: str = ""):
    with database() as db:
        dep = next((d for d in collect(db, "deployment") if d["slug"] == slug), None)
        if not dep:
            missing()
        secret = dep.get("accessToken")
        if dep.get("accessTokenEnabled") and (not isinstance(secret, str) or not secret
                                              or not hmac.compare_digest(secret.encode(), token.encode())):
            missing()
        release = db.execute("SELECT * FROM releases WHERE deployment=? AND version=?",
                             (dep["id"], dep["currentVersion"])).fetchone()
        if not release:
            raise HTTPException(503, "Playlist publication is pending")
        public_base = (get(db, "settings", "user") or {}).get("serverBaseUrl") if filename == "playlist.m3u" else None
    headers = {"Cache-Control": "private, no-cache", "Referrer-Policy": "no-referrer"}
    if filename == "playlist.m3u":
        route = urlsplit(str(request.url_for("artifact", slug=slug, filename="guide.xml")))
        base = route
        if isinstance(public_base, str):
            try:
                configured = urlsplit(public_base.strip())
                if (configured.port != 0 and configured.scheme in {"http", "https"} and configured.hostname
                        and configured.username is None and configured.password is None):
                    base = configured
            except ValueError:
                pass
        query = urlencode({"token": dep["accessToken"]}) if dep["accessTokenEnabled"] else ""
        guide = urlunsplit((base.scheme, base.netloc, route.path, query, ""))
        return Response(release["m3u"].replace("__DEPLOYMENT_GUIDE_URL__", guide, 2),
                        media_type="audio/x-mpegurl", headers=headers)
    if filename == "guide.xml":
        return Response(schedules.unpack(release["guide"]), media_type="application/xml", headers=headers)
    if filename == "guide.xml.gz":
        return Response(release["guide"], media_type="application/gzip", headers=headers)
    if filename == "health.json":
        return JSONResponse({**json.loads(release["health"]), "status": dep["status"],
                             "version": dep["currentVersion"]}, headers=headers)
    missing()


PWA_ICONS = {"icon-192.png", "icon-512.png", "maskable-192.png", "maskable-512.png",
             "apple-touch-icon.png"}


def register_frontend_routes(target, directory):
    """Serve the built SPA and the public PWA files from one build directory."""
    target.mount("/assets", StaticFiles(directory=directory / "assets"), name="assets")

    def public_file(relative, media_type, headers=None):
        path = directory / relative
        if not path.is_file():
            raise HTTPException(404, "Resource not found")
        return FileResponse(path, media_type=media_type, headers=headers or {})

    @target.get("/manifest.webmanifest", include_in_schema=False)
    def pwa_manifest():
        return public_file("manifest.webmanifest", "application/manifest+json",
                           {"Cache-Control": "public, max-age=3600"})

    @target.get("/sw.js", include_in_schema=False)
    def pwa_service_worker():
        return public_file("sw.js", "application/javascript", {
            "Cache-Control": "no-cache, no-store, must-revalidate",
            "Service-Worker-Allowed": "/",
        })

    @target.get("/offline.html", include_in_schema=False)
    def pwa_offline():
        return public_file("offline.html", "text/html",
                           {"Cache-Control": "no-cache"})

    @target.get("/pwa/{filename}", include_in_schema=False)
    def pwa_icon(filename: str):
        if filename not in PWA_ICONS:
            raise HTTPException(404, "Resource not found")
        return public_file(f"pwa/{filename}", "image/png",
                           {"Cache-Control": "public, max-age=86400"})

    @target.get("/")
    def frontend():
        return FileResponse(directory / "index.html")


dist = Path(os.getenv("FRONTEND_DIR", "/app/dist"))
if dist.is_dir():
    register_frontend_routes(app, dist)
