# Adaptive stream validation and failover

Stream validation is adaptive. Each probe records success/failure counters,
latency, the last checked time and a bounded 0–100 reliability score. The
worker then schedules the next check from the stream's current state instead of
using one fixed interval for everything.

## Default cadence

| Stream state | Default next check | Setting |
| --- | --- | --- |
| Verified and stable | 24 hours | `streamRevalidateWorkingHours` |
| Verified but unstable, or only reachable | 6 hours | `streamRevalidateUnstableHours` |
| Failed | exponential backoff from 60 minutes | `streamFailedBackoffMinutes` |
| Failed backoff ceiling | 24 hours | `streamFailedBackoffMaxHours` |

"Unstable" means a verified stream that previously failed, has a reliability
score below 80, or is only `reachable` (HTTP response without verified media
packets). A failed stream backs off as
`base × 2^(consecutive failures − 1)`, clamped to the maximum. These are
database-backed UI settings, not new environment variables, so existing
deployments keep working without a `.env` change.

The reliability score starts from a conservative prior and is reduced by
failures, consecutive failures and slow probes. Values are always clamped to
0–100. The raw counters (`successCount`, `failureCount`,
`consecutiveFailures`), `latencyMs`, `lastCheckedAt`, `lastSuccessAt`,
`lastFailureAt` and `nextValidationAt` are stored alongside each stream.

## What is revalidated automatically

The persistent worker schedules a `stream_revalidation` job only for channel
documents that already belong to the workspace (playlists, verified discoveries
or channels with EPG overrides) and whose stored `nextValidationAt` is due. It
never walks the worldwide IPTV-org catalog. Each job processes a bounded batch
(500 channel documents); if more are due, the next worker iteration queues the
next batch instead of one unbounded scan.

Jobs are stored in the existing SQLite job queue. They are cancellable while
queued or running, are deduplicated, and are requeued by the restart-recovery
path if the worker stopped mid-job. The existing probe concurrency setting
(1–4) remains the hard bound.

## Alternatives and failover

When the selected stream fails, a bounded set of alternative sources from the
same feed is tested. Verified sources are ranked by reliability score, then
latency. Failed sources remain in the database and are never deleted
automatically.

Publishing is intentionally conservative:

- A deployment only switches to another source when **Automatic failover in
  this published playlist (opt-in)** is enabled. New and existing deployments
  default to `false`, so a validation sweep cannot silently change a deployed
  M3U URL.
- When failover is enabled, the published playlist uses a verified alternative
  from the same channel. If no alternative is verified, the previous URL is
  retained.
- Adding a channel to a playlist pins the verified source on that playlist item.
  It does not rewrite another deployment's URL.

## Stale streams before adding

The verified Workspace addition flow revalidates stale selected streams before
adding them. If a stale stream fails and a verified alternative exists, the new
playlist item is pinned to that alternative. If no alternative is verified, the
addition is rejected with HTTP 409 and the playlist is left unchanged. The
inline check is bounded to 50 stale channels per request; larger selections ask
you to run **Force Recheck** first. Legacy channel documents without a check
timestamp are left to the normal background cadence rather than probed
immediately.

## Dashboard controls

- **Force Recheck** queues an explicit `stream_revalidation` job for workspace
  channels, ignoring the next-check timestamps.
- The Stream health card shows compact average reliability, and channel rows
  show a dot plus reliability percentage. Amber indicates an unstable cadence;
  red indicates low reliability.

## Data safety

The new stream telemetry is additive JSON inside existing channel documents.
No column or table is removed, and `SCHEMA_VERSION` is unchanged. EPG overrides,
XMLTV provider settings, cached schedules, releases, deployment tokens,
playlists and PWA assets are independent of the stream probe path and are not
rewritten when a stream fails or changes URL.
