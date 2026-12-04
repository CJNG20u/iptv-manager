# Performance notes and benchmark

Measurements are from `scripts/benchmark.py` and
`scripts/validate_release_load.py`. Both create a temporary SQLite workspace;
they never touch `/data`. The benchmark creates 20,000 catalog feeds and a
381-channel playlist with a 72-hour guide.

Environment: Python 3.13.5, Linux, local SSD, no network access during the
benchmark. Baseline is commit `74e63c0` (the start of
`feature/global-production-readiness`). Final figures are from the
release-validation branch.

## Backend paths

| Path | Baseline | Final | Change |
| --- | ---: | ---: | ---: |
| Catalog country filter, 5 countries, page 1 | 29.1 ms | 17.7 ms | −39% |
| Catalog Unicode search | 22.8 ms | 13.2 ms | −42% |
| Catalog category filter | 107.8 ms | 28.9 ms | −73% |
| Catalog ID resolution for 5 countries | 16.9 ms | 18.4 ms | noise (±2 ms) |
| `/api/v1/state`, 381 channels with 72 h EPG, cold | 796.7 ms | 342.8 ms | −57% |
| Parse/select 10,000 XMLTV programmes | 96.7 ms | 21.7 ms | −78% |
| Initial JavaScript bundle (gzip) | 155.3 kB | 82.6 kB | −47% |

The initial bundle is measured by `npm run build`; pages and both large modals
are loaded on demand.

## 520-channel load validation

`scripts/validate_release_load.py` also exercises concurrency and background
paths with 20,000 catalog feeds and a 520-channel playlist:

| Check | Result |
| --- | --- |
| Country filter over 20k feeds | 4.3 ms median |
| Category filter over 20k feeds | 53.5 ms median |
| 20 parallel catalog reads | 49.9 ms wall, 0 errors |
| 20 parallel settings writes | 0 failures |
| 10 parallel cold `/state` reads | 2.41 s wall, 0 errors |
| Memory growth over 15 state reads | 5.8 kB |
| Discovery scope over 20k feeds | 20.6 ms |
| Stream validation, 520 channels (synthetic probe) | 271 ms |
| Deployment publish, 520 channels with guide | 166 ms |
| Worker recovery after interruption | running job → queued, checkpoint retained |

The 10-parallel state figure is total wall time for all ten responses, not
per-request latency. A five-second in-process snapshot cache serves repeated
workspace reads after the first projection; the benchmark clears it before each
cold measurement.

## What changed

- Country and region filters use indexed association tables populated by the
  catalog refresh and the migration, not `instr()` scans over every row.
- Catalog search uses a precomputed Unicode NFKD/casefold key that removes
  accents while preserving CJK and other scripts.
- Category, language and scope columns are backfilled by a safe migration and
  indexed.
- XMLTV timestamp parsing is memoized, removing the dominant cost in the state
  endpoint and in guide health checks.
- The state endpoint reuses channel lookups, provider names, assessments,
  enriched channel projections, programme timelines and EPG classifications
  within one request, with a short-lived invalidated snapshot cache.
- SQLite connections use WAL, a 30-second busy timeout, a 20 MB page cache and
  `synchronous=NORMAL`.
- Schema objects avoid SQL functions so integrity checks work with
  `PRAGMA trusted_schema=OFF`.

## Interpreting the numbers

These are backend micro-benchmarks, not a promise for every host or provider.
Real latency also depends on disk speed, SQLite volume size, provider response
times and the number of schedule documents. Stream probes and XMLTV downloads
are network-bound and are deliberately bounded by configuration.

Run the same benchmark on your host:

```sh
python scripts/benchmark.py
python scripts/validate_release_load.py
```
