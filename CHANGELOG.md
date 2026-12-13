# Changelog

## Unreleased — EPG accuracy and verification

- Added evidence-based EPG confidence classifications (high, medium, low,
  unverified), separate from guide coverage and distinct from measured accuracy.
- Added mismatch warnings for conflicting metadata, country/language/feed-variant
  conflicts, weak names, incomplete windows and independently conflicting
  schedules. Cross-border schedules are downgraded when programmes agree.
- Added cached cross-provider agreement checks, duplicate-upstream detection and
  timezone-normalized programme comparison without new downloads or dependencies.
- Added manual and optional scheduled EPG accuracy audits using the existing job
  queue, progress, cancellation, deduplication and provider caches.
- Extended channel details, Smart EPG Matching, and Playlist EPG Coverage with
  confidence evidence, warnings, User Verified state and confidence/mismatch
  filters. Audits are additive and never alter mappings, channels, releases or
  Self-Healing decisions.

## Unreleased — Self-Healing Playlist Publishing

- Added optional per-deployment Self-Healing with Stream only, Stream + EPG and
  EPG only policies. Existing deployments remain disabled by default.
- Unhealthy channels are temporarily omitted from published M3U/XMLTV files but
  remain in the saved playlist with their IDs, order, groups, logos, stream
  selections and EPG mappings. Recovery restores the original position.
- Reused adaptive stream reliability, alternative sources, EPG cache and
  provider recovery. Stream exclusion requires repeated failed probes; EPG
  provider outages remain pending rather than mass-excluding channels.
- Added restart-safe exclusion state, transition events, recovery cooldown,
  empty-playlist prevention, mass-exclusion/provider-outage safeguards and
  manual revalidation through the existing deployment job.
- Extended deployment and dashboard views with configured/published/excluded/
  pending/restored counts and excluded-channel diagnostics.

## Unreleased — adaptive stream validation and opt-in failover

- Added adaptive revalidation: verified streams every 24 hours, unstable streams
  every 6 hours, and failed streams with exponential backoff (60 minutes by
  default, capped at 24 hours). Intervals are configurable in Settings.
- Added per-stream success/failure counters, latency, last checked time and a
  bounded 0–100 reliability score, plus compact dashboard/channel indicators.
- Added bounded alternative-stream probing within the same channel and reliable
  source ranking. Deployed playlist failover is opt-in per deployment; existing
  deployments keep their published URLs until enabled.
- Added stale-stream revalidation before verified Workspace additions, with
  alternative selection and a 409 rejection when no verified source remains.
- Added a persistent `stream_revalidation` job for due workspace channels only,
  never the worldwide catalog, and a **Force Recheck** dashboard action.
- Preserved EPG overrides, XMLTV settings, schedules, playlists, releases,
  tokens and PWA behavior. Stream telemetry is additive JSON; no destructive
  migration is required.
- Added tests for adaptive caching, failover opt-in, EPG preservation,
  multi-country discovery, duplicate prevention and restart recovery.

## Unreleased — installable PWA dashboard

- Added a root-scoped web manifest with IPTV Manager branding, 192/512 and
  maskable icons, standalone display, app shortcuts and theme colors.
- Added a versioned service worker with an offline shell, static-asset cache,
  network-only handling for APIs, playlists, guides, streams and authenticated
  requests, and safe cache cleanup.
- Added in-app install and update affordances, hash deep links, safe-area
  spacing and standalone navigation support.
- Added PWA manifest, service-worker, icon, offline-shell, cache-policy,
  installability, deep-link and deployment-URL regression tests.
- Documented HTTPS/Caddy requirements and Android/desktop installation.

## Unreleased — premium UI and multi-theme system

- Added a token-based design system with Midnight Purple, Emerald Dark, OLED
  Black and Light Mode themes.
- Added a Settings theme gallery with keyboard-operable preview cards,
  localStorage persistence, pre-paint theme restoration and legacy-value
  fallback.
- Redesigned the sidebar, top bar, dashboard metrics, playlist EPG coverage
  panel, settings appearance section, cards, tables, buttons, badges, dialogs
  and toasts.
- Added reduced-motion, increased-contrast and visible-focus support.
- Added theme, persistence, fallback and navigation regression tests.

## Unreleased — global production readiness

### Performance

- Indexed country/region catalog associations and common filter columns.
- Unicode NFKD/casefold search keys with accent-insensitive matching.
- Memoized XMLTV timestamp parsing and per-request state deduplication.
- WAL/busy-timeout/cache tuning for SQLite connections.
- Synthetic benchmark added in `scripts/benchmark.py`.

### International support

- Verified worldwide country, region, category and language filters.
- Added honest `epgClassification` values: `verified`, `partial`, `expired`
  and `missing`.
- Added international offset/DST and Unicode tests across six regions.
- Documented multi-provider priorities, fallbacks and XMLTV limitations.

### Security

- Public-address guard for an unauthenticated management interface, including
  requests arriving through an untrusted local reverse proxy.
- `ADMIN_PASSWORD_FILE` and constant-time credential checks.
- `REQUIRE_ADMIN_PASSWORD` production startup policy with minimum length and
  well-known-password rejection.
- Trusted-proxy handling, reverse-proxy-compatible same-origin checks.
- Per-client write rate limiting, security headers and stricter upload bounds.
- Non-root Docker runtime with dropped capabilities and no-new-privileges.
- Updated FastAPI, Starlette and AnyIO pins to versions without known OSV
  advisories; CI audits Python and production npm dependencies.
- Backup restore works with `PRAGMA trusted_schema=OFF`; XMLTV and SQLite
  schema restrictions remain in place.

### Reliability

- Idempotent schema migrations that preserve existing rows.
- Restore validates backups, accepts older core schemas, and runs migrations.
- Backup snapshots are integrity-checked before download.
- Atomic catalog refresh keeps the previous catalog on download failure.
- Interrupted worker jobs are recovered as queued or paused without losing
  discovery checkpoints.
- State snapshot cache invalidates on playlist, deployment, settings, catalog,
  channel and EPG changes.

### Release validation

- Added a 2 MB fixture built with the `main` 74e63c0 schema: 430 feeds,
  381-channel playlist, second playlist, active and paused deployments, tokens,
  release history, verified/locked EPG, 287 channel overrides, six job states
  and a paused discovery checkpoint.
- Upgrade, idempotency, restart, partial-migration recovery, integrity,
  deployment URL/token/guide compatibility, backup/restore and old-image
  rollback artifact tests.
- Docker fresh-install, existing-install upgrade, restart, backup/restore,
  non-root and worker-recovery checks.
- 520-channel load validation and real-provider XMLTV checks documented in
  `docs/release-validation.md`.

### Reliability

- Idempotent schema migrations that preserve existing rows.
- Restore validates backups, accepts older core schemas, and runs migrations.
- Backup snapshots are integrity-checked before download.
- Atomic catalog refresh keeps the previous catalog on download failure.

### Documentation

- Added configuration, international EPG, backup/restore, upgrade,
  troubleshooting and performance guides.
- Added security policy, contribution guide, MIT license and `.env.example`.
- Updated Docker Compose defaults, health checks, logging and memory limits.

## 0.1.0

- Initial self-hosted IPTV playlist and XMLTV manager.
