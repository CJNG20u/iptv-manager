# Release validation report

This report records the release-blocking validation performed on
`feature/global-production-readiness`. It is not a claim of universal IPTV or
provider coverage.

## Baseline and fixture

- **Baseline application:** `main` at `74e63c0`.
- **Validation candidate:** the release-validation commits on
  `feature/global-production-readiness`.
- **Fixture:** `tests/fixtures/main-74e63c0.sqlite3`, 2.0 MB, created by running
  `scripts/build_main_upgrade_fixture.py` against the `main` worktree.
- **Fixture contents:** 430 catalog feeds, a 381-channel playlist, a 40-item
  second playlist, two deployments (one active with token and two release
  versions, one paused), three release artifacts, 287 channel documents with
  stream validation results, verified and locked custom EPG mappings,
  108 verified EPG aliases, completed/failed/cancelled/queued/running jobs and a
  paused discovery checkpoint at index 100/200.

## Database migration results

Automated in `tests/test_release_validation.py`:

- Upgrade from the `main` schema preserves every document, job, release,
  schedule, bulk EPG row, catalog row and old catalog column byte-for-byte.
- The only intentional changes are new catalog columns, the two association
  tables, new indexes, and `PRAGMA user_version` advancing to 5.
- A second initialization is a no-op for user data.
- Reopening the database after upgrade is a no-op for user data.
- An interrupted migration with partial columns and missing country
  associations is recovered and backfilled.
- `PRAGMA quick_check` is `ok` after upgrade, restore and restart.
- The pre-upgrade backup remains an old-schema artifact with
  `user_version=0`; it was successfully opened and queried by the old `main`
  application after direct replacement, without running the new schema against
  the old app.
- Existing deployment URL, token and guide compatibility: the active
  deployment's M3U, XMLTV and health endpoints return 200 with the original
  token; the paused deployment remains readable when its token is disabled.
- A deliberately degraded publication fails and leaves version 2 as the
  last-known-good release.

## Security results

- Management routes return `401` without credentials when a password is set;
  `/healthz` remains public.
- `ADMIN_PASSWORD_FILE` works for Docker secrets.
- `REQUIRE_ADMIN_PASSWORD=true` refuses startup for a missing, short, equal-to-
  username or well-known password. Verified in Docker: startup exits with code
  3 and a clear policy error.
- Unauthenticated management access from a public address is rejected.
- A request carrying proxy headers from an untrusted loopback proxy is treated
  as potentially public and rejected.
- Reverse-proxy origin checks accept the public `Host`/`Origin` pair and emit
  HSTS when `X-Forwarded-Proto: https` is present.
- Request bodies over 20 MiB and XMLTV uploads over 16 MiB are rejected.
- Per-client write rate limiting returns `429` with `Retry-After`.
- SSRF tests reject loopback, link-local, multicast, credentials-in-URL and
  non-HTTP schemes; DNS is pinned on every redirect.
- XMLTV parsing rejects entity declarations and external resolution, accepts a
  harmless plain DOCTYPE, and enforces size/depth limits.
- A failed XMLTV source does not log its URL or token.
- Python and production npm dependency audits are clean in CI.

## International validation

Automated fixtures cover:

- all six inhabited continents for catalog country filters;
- Unicode search and output: `Zürich`, `São Paulo`, `東京`, `मुंबई`, Greek,
  Cyrillic and Arabic text;
- `+0000`, `+0200`, `+0530`, `-0400`, `+1100` and `-0300` provider offsets;
- a DST transition and future-only/partial/expired classification;
- custom XMLTV URL and file mapping with no invented schedules;
- world-wide catalog with no country filter and multiple-country selection.

Real provider checks performed during this validation (not CI fixtures):

| Source | Result |
| --- | --- |
| `iptv-epg.org/files/epg-mx.xml` | 174 channels, 17,333 programmes parsed, 0.6 s |
| `iptv-epg.org/files/epg-us.xml.gz` | 12,595 channels, 1,099,638 programmes parsed, 36.6 s, 56 MB compressed |
| `i.mjh.nz/all/epg.xml.gz` | 282 channels, 38,162 programmes parsed, 1.7 s, 3.3 MB |
| IPTV-org API | 250 countries, 32,002 channels, 45,601 feeds, 19,110 streams, 254 guide sites |

The 205 MB `epgshare01.online` combined source exceeds the application's
128 MB download limit and was not used. Provider availability and editorial
accuracy are not guaranteed.

## Performance results

See `docs/performance.md` for the full table. Key cold-path medians:

- 381-channel `/state` with 72 h EPG: 797 ms → 343 ms.
- 10,000-programme XMLTV parse/select: 97 ms → 22 ms.
- Catalog category filter: 108 ms → 29 ms.
- Unicode search: 23 ms → 13 ms.
- Initial JS bundle gzip: 155 kB → 83 kB.

520-channel load validation: 20 parallel catalog reads in 50 ms with 0 errors,
20 parallel writes with 0 failures, 10 parallel state reads in 2.4 s total,
5.8 kB retained growth over 15 state reads, 271 ms synthetic stream validation,
166 ms publication with a full guide, and clean worker recovery.

## Docker results

All checks used isolated project names, ports and temporary volumes:

- Fresh Compose install built and became healthy; unauthenticated API 401,
  authenticated API 200, container UID/GID 10001.
- Existing main-schema fixture mounted into a temporary named volume upgraded
  in place: 2 playlists, 381 items, 2 deployments, 3 releases, 6 jobs,
  `user_version=5`, `quick_check=ok`.
- Container restart preserved all data.
- Backup downloaded from the upgraded container passed integrity checks.
- Restore into a fresh temporary volume succeeded; the restored container
  served the 381-item playlist and the original tokenized M3U.
- Worker-only container recovered an interrupted running job to queued,
  executed it and recorded `Recovered after restart`.
- Data directory and database are owned by `10001:10001`; container runs as
  non-root.

## Remaining risks

- Not every stream or provider works; IPTV-org and XMLTV sources change.
- A public reverse proxy must set a password. The application rejects
  untrusted proxy headers but cannot inspect traffic before a transparent
  network proxy.
- HTTP Basic authentication requires HTTPS outside a trusted network.
- Published playlist tokens are bearer secrets.
- Provider adapters remain pinned to the IPTV-org EPG revision.
- The 205 MB combined EPG source exceeds the configured download limit.
- Real-provider checks were point-in-time observations.
