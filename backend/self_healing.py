"""Self-healing publication policy for existing deployments.

The policy only projects data already produced by the adaptive stream
reliability system and the EPG cache. It never mutates channels or playlists;
publish() uses its decisions to include or temporarily exclude saved items.
"""
from datetime import timedelta

from . import engine, reliability

MODES = ("stream", "stream_epg", "epg")
DEFAULT_MODE = "stream_epg"
FAILURE_EVIDENCE = 2
RECOVERY_COOLDOWN = timedelta(minutes=15)
MAX_EXCLUSION_RATIO = 0.5
MAX_EXCLUSION_RATIO_WITH_FAILURES = 0.3

ACTIVE = "active"
PENDING = "pending"
EXCLUDED = "excluded"
RECOVERING = "recovering"
HEALTHY = "healthy"
UNAVAILABLE = "unavailable"


def configuration(deployment):
    enabled = deployment.get("selfHealingEnabled") is True
    mode = deployment.get("selfHealingMode")
    return enabled, mode if mode in MODES else DEFAULT_MODE


def _time(value):
    return reliability.parse_time(value)


def _last_success(sources):
    values = [reliability.successful_at(source) for source in sources]
    return max((value for value in values if value), default="")


def _last_retry(sources):
    values = [source.get("lastCheckedAt") or source.get("checkedAt") for source in sources]
    return max((value for value in values if value), default="")


def _failure_evidence(source):
    """Require more than one failed probe before treating a source as down."""
    try:
        failures = int(source.get("consecutiveFailures", source.get("failureCount")) or 0)
    except (TypeError, ValueError):
        failures = 0
    return failures >= FAILURE_EVIDENCE


def _stream_health(ch, source):
    sources = ch.get("streams") or []
    if source and source.get("status") in reliability.VERIFIED_STATUSES:
        return HEALTHY, "working stream verified", _last_success([source]), _last_retry([source])
    if not sources:
        return UNAVAILABLE, "no stream source configured", "", ""
    if all(item.get("status") in reliability.FAILED_STATUSES and _failure_evidence(item)
           for item in sources):
        return UNAVAILABLE, "no verified working stream", _last_success(sources), _last_retry(sources)
    return PENDING, "stream verification pending", _last_success(sources), _last_retry(sources)


def _epg_health(guide, start, provider_failures):
    if guide and (engine.has_current_programme(guide, start) or any(slot > start for slot in guide)):
        return HEALTHY, "EPG available"
    if provider_failures:
        return PENDING, "EPG provider unavailable"
    return UNAVAILABLE, "no usable EPG in the guide window"


def evaluate(ch, source, guide, start, provider_failures, mode, epg_fetched=""):
    """Return a policy decision for one saved playlist item."""
    if not ch.get("streams"):
        return dict(state=UNAVAILABLE, reason="no stream source configured",
                    streamState=UNAVAILABLE, epgState=HEALTHY,
                    lastSuccessAt="", lastRetryAt="", lastFailureAt="",
                    lastEpgSuccessAt=epg_fetched or "")
    stream_state, stream_reason, stream_success, stream_retry = _stream_health(ch, source)
    epg_state, epg_reason = _epg_health(guide, start, provider_failures)
    selected = [stream_state] if mode == "stream" else [epg_state] if mode == "epg" else [
        stream_state, epg_state]
    reasons = []
    if "stream" in (mode, "stream_epg") and stream_state != HEALTHY:
        reasons.append(stream_reason)
    if "epg" in (mode, "stream_epg") and epg_state != HEALTHY:
        reasons.append(epg_reason)
    if UNAVAILABLE in selected:
        state = UNAVAILABLE
    elif PENDING in selected:
        state = PENDING
    else:
        state = HEALTHY
    return dict(
        state=state,
        reason="; ".join(reasons),
        streamState=stream_state,
        epgState=epg_state,
        lastSuccessAt=stream_success or "",
        lastRetryAt=stream_retry or "",
        lastFailureAt=max(filter(None, (reliability.failed_at(item) for item in ch["streams"])), default=""),
        lastEpgSuccessAt=epg_fetched or "",
    )


def transition(previous, decision, now, item_id, name, cooldown=RECOVERY_COOLDOWN):
    """Apply hysteresis and return (state entry, include, event)."""
    previous = previous or {}
    prior = previous.get("state", ACTIVE)
    stamp = now.isoformat()
    base = dict(previous)
    base.update(
        reason=decision["reason"],
        streamStatus=decision["streamState"],
        epgStatus=decision["epgState"],
        lastSuccessAt=decision["lastSuccessAt"],
        lastRetryAt=decision["lastRetryAt"],
        lastFailureAt=decision.get("lastFailureAt", ""),
        lastEpgSuccessAt=decision.get("lastEpgSuccessAt") or previous.get("lastEpgSuccessAt", ""),
        lastEvaluatedAt=stamp,
    )
    if decision["state"] == UNAVAILABLE:
        if prior in {EXCLUDED, RECOVERING} and previous.get("excludedAt"):
            base.update(state=EXCLUDED)
        else:
            base.update(state=EXCLUDED, excludedAt=stamp,
                        eventAt=stamp, event="excluded")
        event = None
        if prior not in {EXCLUDED, RECOVERING}:
            event = dict(itemId=item_id, name=name, event="excluded",
                         reason=decision["reason"] or "unavailable", at=stamp)
        return base, False, event
    if decision["state"] == PENDING:
        if prior in {EXCLUDED, RECOVERING} and previous.get("excludedAt"):
            base.update(state=RECOVERING,
                        reason="waiting for verified recovery" if not decision["reason"]
                        else decision["reason"])
            return base, False, None
        base.update(state=PENDING, excludedAt="")
        return base, True, None
    if prior in {EXCLUDED, RECOVERING} and previous.get("excludedAt"):
        excluded_at = _time(previous.get("excludedAt"))
        if excluded_at and now < excluded_at + cooldown:
            base.update(state=RECOVERING, reason="recovery cooldown")
            return base, False, None
        base.update(state=ACTIVE, reason="", excludedAt="", restoredAt=stamp,
                    eventAt=stamp, event="restored")
        return base, True, dict(itemId=item_id, name=name,
                                event="restored", reason="availability recovered", at=stamp)
    base.update(state=ACTIVE, reason="", excludedAt="")
    return base, True, None


def publication_guard(configured, included, excluded, failures):
    """Reject accidental mass or empty publications without weakening recovery."""
    if configured and not included:
        return ("Self-Healing publication postponed: no verified channels remain. "
                "Previous release retained.")
    if not configured:
        return "Self-Healing publication postponed: no enabled channels. Previous release retained."
    ratio = excluded / configured
    if ratio > MAX_EXCLUSION_RATIO:
        return ("Self-Healing publication postponed: abnormal mass exclusion "
                f"({excluded}/{configured}). Previous release retained.")
    if failures and ratio > MAX_EXCLUSION_RATIO_WITH_FAILURES:
        return ("Self-Healing publication postponed: widespread provider outage "
                f"({excluded}/{configured} excluded). Previous release retained.")
    return None
