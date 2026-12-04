# Changelog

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

- Public-address guard for an unauthenticated management interface.
- `ADMIN_PASSWORD_FILE` and constant-time credential checks.
- Trusted-proxy handling, reverse-proxy-compatible same-origin checks.
- Per-client write rate limiting, security headers and stricter upload bounds.
- Non-root Docker runtime with dropped capabilities and no-new-privileges.
- Updated FastAPI, Starlette and AnyIO pins to versions without known OSV
  advisories; CI audits Python and production npm dependencies.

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
