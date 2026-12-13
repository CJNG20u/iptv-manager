"""Adaptive stream validation cadence and bounded reliability scoring.

The functions in this module are deliberately free of database access so they
can be shared by the API, the persistent worker and the discovery pipeline.
Stream documents keep their historical fields; the new counters are additive
and live alongside ``status``, ``latencyMs`` and ``lastCheckedAt``.
"""
from datetime import datetime, timedelta, timezone

FAILED_STATUSES = frozenset({"unavailable", "timeout", "unsupported", "authentication_required"})
VERIFIED_STATUSES = frozenset({"verified"})
NEUTRAL_STATUSES = frozenset({"reachable", "not_tested"})

DEFAULT_WORKING_HOURS = 24
DEFAULT_UNSTABLE_HOURS = 6
DEFAULT_FAILED_BASE_MINUTES = 60
DEFAULT_FAILED_MAX_HOURS = 24
UNSTABLE_SCORE = 80
MAX_ALTERNATIVES = 4


def preferences(settings=None):
    """Clamp user preferences to the ranges accepted by the settings API."""
    settings = settings or {}

    def number(name, default, low, high):
        try:
            value = int(settings.get(name, default))
        except (TypeError, ValueError):
            value = default
        return max(low, min(high, value))

    return {
        "workingHours": number("streamRevalidateWorkingHours", DEFAULT_WORKING_HOURS, 1, 168),
        "unstableHours": number("streamRevalidateUnstableHours", DEFAULT_UNSTABLE_HOURS, 1, 24),
        "failedBaseMinutes": number("streamFailedBackoffMinutes", DEFAULT_FAILED_BASE_MINUTES, 15, 240),
        "failedMaxHours": number("streamFailedBackoffMaxHours", DEFAULT_FAILED_MAX_HOURS, 1, 72),
    }


def parse_time(value):
    if not value:
        return None
    try:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except (TypeError, ValueError):
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


def _integer(value, default=0):
    try:
        return max(0, int(value))
    except (TypeError, ValueError):
        return default


def _latency(source):
    value = source.get("latencyMs")
    if isinstance(value, (int, float)) and value >= 0:
        return float(value)
    return None


def _counts(source):
    successes = _integer(source.get("successCount"))
    failures = _integer(source.get("failureCount"))
    if "successCount" not in source and "failureCount" not in source:
        # Legacy documents predate the counters. Seed an honest baseline from
        # the last known status without rewriting the stream itself.
        if source.get("status") in VERIFIED_STATUSES:
            successes = 1
        elif source.get("status") in FAILED_STATUSES:
            failures = 1
    return successes, failures


def _computed_score(source):
    successes, failures = _counts(source)
    probability = (successes + 3.2) / (successes + failures + 4)
    value = 100 * probability
    consecutive = _integer(source.get("consecutiveFailures"))
    status = source.get("status")
    if status in FAILED_STATUSES:
        value -= 25 + min(25, consecutive * 5)
    elif status == "reachable":
        value -= 10
    latency = _latency(source)
    if latency is not None:
        value -= min(10.0, max(0.0, (latency - 1000.0) / 4000.0 * 10.0))
    return max(0, min(100, int(round(value))))


def score(source):
    """Return a bounded 0-100 reliability score for one stream source.

    A Laplace-style prior of 80 % avoids a brand new source swinging between
    extremes. Consecutive failures and slow probes reduce the score, so the
    UI and failover ordering prefer verified, consistently fast URLs.
    """
    if not source:
        return 0
    stored = source.get("reliabilityScore")
    if stored is not None:
        try:
            return max(0, min(100, int(round(float(stored)))))
        except (TypeError, ValueError):
            pass
    return _computed_score(source)


def interval_hours(source, prefs=None):
    """Validation interval for the next probe of this source."""
    prefs = prefs or preferences()
    status = source.get("status")
    consecutive = _integer(source.get("consecutiveFailures"))
    if status in FAILED_STATUSES:
        exponent = max(0, consecutive - 1)
        minutes = prefs["failedBaseMinutes"] * (2 ** exponent)
        return max(prefs["failedBaseMinutes"] / 60, min(prefs["failedMaxHours"], minutes / 60))
    if status == "verified" and score(source) >= UNSTABLE_SCORE and consecutive == 0:
        return prefs["workingHours"]
    if status in {"verified", "reachable"}:
        return prefs["unstableHours"]
    return prefs["workingHours"]


def next_validation_at(source, now=None, prefs=None):
    now = now or datetime.now(timezone.utc)
    return (now + timedelta(hours=interval_hours(source, prefs))).isoformat()


def record_result(source, result, prefs=None, now=None):
    """Additive result recording used by every probe path.

    Existing keys such as ``status``, ``latencyMs``, ``checkedAt`` and
    ``errorMessage`` keep their meaning. The caller is responsible for
    persisting the enclosing channel document.
    """
    now = now or datetime.now(timezone.utc)
    checked = result.get("checkedAt") or now.isoformat()
    status = result.get("status") or "unavailable"
    successes, failures = _counts(source)
    consecutive = _integer(source.get("consecutiveFailures"))

    old_success = successful_at(source)
    old_failure = failed_at(source)
    if old_success:
        source["lastSuccessAt"] = old_success
    else:
        source.pop("lastSuccessAt", None)
    if old_failure:
        source["lastFailureAt"] = old_failure
    if status in VERIFIED_STATUSES:
        successes += 1
        consecutive = 0
        source["lastSuccessAt"] = checked
        source.pop("errorMessage", None)
    elif status == "reachable":
        successes += 1
        consecutive = 0
    elif status in FAILED_STATUSES:
        failures += 1
        consecutive += 1
        source["lastFailureAt"] = checked
    else:
        # Unknown probe results are neither a success nor a failure.
        consecutive = 0

    source.update(result)
    source.update(lastCheckedAt=checked, successCount=successes, failureCount=failures,
                  consecutiveFailures=consecutive)
    source["reliabilityScore"] = _computed_score(source)
    interval = interval_hours(source, prefs)
    source["validationIntervalHours"] = interval
    source["nextValidationAt"] = next_validation_at(source, now, prefs)
    return source


def successful_at(source):
    last_success = source.get("lastSuccessAt")
    if last_success and (source.get("status") != "reachable" or
                         last_success != (source.get("lastCheckedAt") or source.get("checkedAt"))):
        return last_success
    if source.get("status") in VERIFIED_STATUSES:
        return source.get("lastCheckedAt") or source.get("checkedAt")
    return None


def failed_at(source):
    if source.get("lastFailureAt"):
        return source["lastFailureAt"]
    if source.get("status") in FAILED_STATUSES:
        return source.get("lastCheckedAt") or source.get("checkedAt")
    return None


def is_due(source, now=None):
    """True when a stored source has reached its next scheduled validation."""
    now = now or datetime.now(timezone.utc)
    due = parse_time(source.get("nextValidationAt"))
    if due is not None:
        return due <= now
    checked = parse_time(source.get("lastCheckedAt") or source.get("checkedAt"))
    if checked is None:
        return False
    return checked + timedelta(hours=interval_hours(source)) <= now


def is_fresh(source, now=None):
    """Verified and not yet due for another adaptive validation."""
    if not source or source.get("status") not in VERIFIED_STATUSES:
        return False
    now = now or datetime.now(timezone.utc)
    due = parse_time(source.get("nextValidationAt"))
    if due is not None:
        return due > now
    checked = parse_time(source.get("lastCheckedAt") or source.get("checkedAt"))
    if checked is None:
        return False
    return checked + timedelta(hours=interval_hours(source)) > now


def is_stale(source, now=None):
    return not is_fresh(source, now)


def is_unstable(source):
    if not source:
        return False
    return (source.get("status") == "reachable"
            or score(source) < UNSTABLE_SCORE
            or _integer(source.get("consecutiveFailures")) > 0)


def rank_key(source):
    """Verified and reliable sources sort first; failed ones sort last."""
    status = source.get("status")
    rank = 0 if status in VERIFIED_STATUSES else 1 if status == "reachable" else 2
    latency = _latency(source)
    return (rank, -score(source), latency if latency is not None else 10 ** 9,
            str(source.get("id") or ""))


def ranked_streams(ch):
    return sorted(ch.get("streams") or [], key=rank_key)


def best_stream(ch, *, verified_only=False, exclude=None):
    """Pick the most reliable source, preferring verified playback."""
    excluded = set(exclude or ())
    for source in ranked_streams(ch):
        if source.get("id") in excluded:
            continue
        if verified_only and source.get("status") not in VERIFIED_STATUSES:
            continue
        if source.get("status") in FAILED_STATUSES:
            continue
        return source
    return None


def selected_stream(ch):
    selected = ch.get("selectedStreamId")
    return next((source for source in ch.get("streams") or [] if source.get("id") == selected), None)


def summary(ch):
    """Compact channel-level projection consumed by UI badges."""
    selected = selected_stream(ch) or {}
    best = best_stream(ch)
    verified = [source for source in ch.get("streams") or []
                if source.get("status") in VERIFIED_STATUSES]
    next_dates = sorted(value for value in (
        source.get("nextValidationAt") for source in ch.get("streams") or []) if value)
    return {
        "score": score(best or selected),
        "status": selected.get("status", "not_tested"),
        "successes": _integer(selected.get("successCount")),
        "failures": _integer(selected.get("failureCount")),
        "consecutiveFailures": _integer(selected.get("consecutiveFailures")),
        "latencyMs": _latency(selected) if _latency(selected) is not None else _latency(best or {}),
        "lastCheckedAt": selected.get("lastCheckedAt") or selected.get("checkedAt") or ch.get("lastValidatedAt"),
        "lastSuccessAt": successful_at(selected),
        "lastFailureAt": failed_at(selected),
        "nextValidationAt": selected.get("nextValidationAt") or (next_dates[0] if next_dates else None),
        "unstable": is_unstable(selected) or not verified,
        "verifiedStreams": len(verified),
        "sourceCount": len(ch.get("streams") or []),
        "bestStreamId": best.get("id") if best else None,
    }
