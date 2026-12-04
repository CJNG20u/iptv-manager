# Performance notes and benchmark

Measurements are from `scripts/benchmark.py`, a synthetic and reproducible
micro-benchmark. It creates a temporary SQLite workspace with 20,000 catalog
feeds across 20 countries, a 381-channel playlist, and a 72-hour guide. It then
measures median wall-clock time over 3–5 runs.

Environment: Python 3.13.5, Linux, local SSD, no network access during the
benchmark. Baseline is commit `74e63c0` (the start of
`feature/global-production-readiness`).

| Path | Baseline | After | Change |
| --- | ---: | ---: | ---: |
| Catalog country filter, 5 countries, page 1 | 24.6 ms | 17.7 ms | −28% |
| Catalog Unicode search | 21.9 ms | 22.8 ms | noise (±1 ms) |
| Catalog category filter | 105.1 ms | 54.7 ms | −48% |
| Catalog ID resolution for 5 countries | 16.9 ms | 18.9 ms | noise (±2 ms) |
| `/api/v1/state`, 381 channels with 72 h EPG | 797.6 ms | 351.4 ms | −56% |
| Parse/select 10,000 XMLTV programmes | 96.8 ms | 21.9 ms | −77% |
| Initial JavaScript bundle (gzip) | 155.3 kB | 82.6 kB | −47% |

The initial bundle is measured by `npm run build`; pages and both large modals
are now loaded on demand instead of being part of the first download.

## What changed

- Country and region filters now use indexed association tables instead of
  `instr()` scans over every feed row.
- Catalog search uses a precomputed Unicode NFKD/casefold key that removes
  accents while preserving CJK and other scripts.
- Category, language and scope columns are backfilled by a safe migration and
  indexed; legacy rows still fall back to JSON extraction.
- XMLTV timestamp parsing is memoized, removing the dominant cost in the state
  endpoint and in guide health checks.
- The state endpoint reuses channel lookups, provider names, assessments,
  enriched channel projections and programme timelines within one request.
- SQLite connections use WAL, a 30-second busy timeout, a 20 MB page cache and
  `synchronous=NORMAL`.

## Interpreting the numbers

These are backend micro-benchmarks, not a promise for every host or provider.
Real latency also depends on disk speed, SQLite volume size, provider response
times and the number of schedule documents. Stream probes and XMLTV downloads
are network-bound and are deliberately bounded by configuration.

Run the same benchmark on your host:

```sh
python scripts/benchmark.py
```

For a real deployment, compare `/api/v1/state` timings before and after an
upgrade on the same database and hardware.
