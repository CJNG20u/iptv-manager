# Free IPTV EPG Manager

Free IPTV EPG Manager 0.1.0 is a self-hosted web application for discovering public IPTV feeds, building independent playlists and publishing M3U and XMLTV links for IPTV players. It runs with one HTTP port and requires no AI service, account or API key.

## Install with Docker Compose

Requirements: Docker Engine with the Compose plugin, on a Linux host. A
4-core / 4 GB host is enough for the default settings.

```sh
git clone https://github.com/CJNG20u/iptv-manager.git
cd iptv-manager
cp .env.example .env
# Set ADMIN_PASSWORD in .env. Keep the file private.
docker compose up -d --build
```

Open `http://<host>:8080`. The worker starts indexing the official IPTV-org
catalogs automatically. Check **Activity Logs** for progress and errors.

The management interface and API use HTTP Basic authentication when
`ADMIN_PASSWORD` is set. Without a password, unauthenticated management
requests are only accepted from private network addresses. Set a password
before publishing the port through a reverse proxy.

In Dockge, create a stack such as `iptv-manager` and clone the repository into
that stack's directory so `compose.yaml`, `Dockerfile`, the frontend and the
backend share the same build context. Start the stack from Dockge or run the
command above in the stack directory. Docker must already be functional inside
the Debian or Proxmox LXC host.

To update, take a database backup and run:

```sh
git pull --ff-only
docker compose up -d --build
```

See [docs/docker.md](docs/docker.md) for the Docker Compose deployment guide,
[docs/configuration.md](docs/configuration.md) for every environment variable
and reverse-proxy examples, [docs/upgrade.md](docs/upgrade.md) for upgrade and
rollback, and [docs/backup-restore.md](docs/backup-restore.md) for backup and
restore.

## Worldwide compatibility

The catalog is not limited to a default country. Browse all countries or select
any combination, including regional and international feeds. Search is
Unicode-aware and accent-insensitive. XMLTV timestamps from any provider offset
are normalized to UTC, so daylight-saving transitions compare correctly.
Multiple bulk XMLTV providers can be ordered by priority with automatic
fallback; user-provided URLs and files are supported. See
[docs/international-epg.md](docs/international-epg.md) for source setup,
classification and tested regions.

## Performance

The backend uses indexed country/region associations, precomputed Unicode
search keys, memoized XMLTV parsing, WAL SQLite, bounded provider downloads and
bounded stream-probe concurrency. On the synthetic benchmark in
`scripts/benchmark.py` (20,000 feeds, 381-channel workspace, 72-hour guide),
the cold workspace state read dropped from 797 ms to 343 ms, Unicode search
from 23 ms to 13 ms, and XMLTV parsing from 97 ms to 22 ms. See
[docs/performance.md](docs/performance.md) for the full
before/after table and methodology, and
[docs/release-validation.md](docs/release-validation.md) for the upgrade,
security, international, Docker and rollback validation report. These are
micro-benchmarks, not guarantees for every provider or host.

## Premium themes

The interface ships with four complete themes, selectable from **Settings →
Appearance** or the palette button in the top bar:

- **Midnight Purple** — the default deep navy, violet and cyan theme.
- **Emerald Dark** — charcoal green with emerald accents.
- **OLED Black** — true-black surfaces with restrained indigo accents.
- **Light Mode** — clean white surfaces with accessible indigo actions.

Theme tokens cover backgrounds, surfaces, borders, typography, buttons,
badges, tables, forms and dialogs. The selection is stored in browser
`localStorage`, restored before first paint to avoid a theme flash, and
respects reduced-motion and increased-contrast preferences.

Theme screenshots: [Midnight Purple](docs/screenshots/dashboard-midnight.png) ·
[Emerald Dark](docs/screenshots/dashboard-emerald.png) ·
[OLED Black](docs/screenshots/dashboard-oled.png) ·
[Light Mode](docs/screenshots/dashboard-light.png) ·
[Settings](docs/screenshots/settings-midnight.png).

## Installable PWA

IPTV Manager can be installed from a compatible Chromium browser or Android
Chrome as a standalone app. It uses a root-scoped manifest, 192/512 and maskable
icons, safe-area spacing, app shortcuts and a versioned service worker.

The service worker caches only the public offline shell, manifest and static
assets. It never caches `/api/`, `/playlists/`, health checks, media streams,
requests with authorization headers or Range requests. Updates use a waiting
worker and an in-app **Update available** prompt.

PWA installation requires HTTPS and a root-scoped origin. See
[docs/pwa.md](docs/pwa.md) for Caddy requirements, Android/desktop install
steps and update/offline behavior. Existing internal addresses, M3U/XMLTV URLs,
tokens and deployments are unchanged.

## Architecture

FastAPI serves the existing React interface and API on port 8080. A separate worker processes the persistent SQLite job queue. The `iptv-data` volume contains the database, catalog, provider schedules and versioned release artifacts. The `grabber-cache` volume holds the pinned IPTV-org grabber's cache. Both containers restart automatically. The public health check is `/healthz`.

The worker refreshes catalogs every 12 hours and supports 6, 12 or 24 hour deployment refresh intervals. Each provider or media request has limits. The IPTV-org grabber runs with two concurrent connections, and the worker processes up to four media probes concurrently according to Settings. Per-provider schedule caches are shared across playlists. Release publication stores the M3U, compressed guide and health report in one SQLite transaction. The plaintext guide is produced from the same compressed artifact.

Background tasks are durable and can be cancelled while queued or running. Cancelling an EPG search terminates the active provider grabber process group and stops further provider/media batches. Repeated identical search submissions join the existing job instead of queueing duplicates. Large searches are confirmed before starting, and terminal job history can be cleared without touching playlists, deployments, schedules or the EPG cache.

Stream validation is adaptive. Verified streams are rechecked after 24 hours, unstable streams after 6 hours and failed streams with exponential backoff. Each source stores success/failure counts, latency, the last check and a bounded reliability score. A bounded worker job revalidates only workspace channels that are due, never the whole worldwide catalog. Published playlist failover is opt-in per deployment, so a background recheck cannot silently change a deployed M3U URL. See [docs/stream-validation.md](docs/stream-validation.md) for the cadence, reliability score, stale stream checks before playlist additions and limits.

Self-Healing Playlist Publishing is an optional per-deployment policy. When enabled, the existing refresh job temporarily omits channels whose configured stream and/or EPG availability is confirmed unavailable, while keeping every channel in the saved playlist. Recovered channels return to their original order automatically and permanent M3U/XMLTV URLs never change. Existing deployments default to off. See [docs/self-healing.md](docs/self-healing.md) for the three policies, safeguards, state and recovery behavior.

EPG verification adds confidence classifications and mismatch evidence without changing mappings automatically. It distinguishes usable guide coverage from the strength of the evidence that the guide belongs to the correct channel, cross-checks cached provider schedules, and keeps manually locked mappings intact. Audits are manual or optionally scheduled and never block publication. See [docs/epg-verification.md](docs/epg-verification.md) for confidence levels, safeguards, audit behavior and the verification filters.

Automatic batch discovery builds a stable scope from the active country, category, language, resolution and regional filters, then processes every eligible feed across all pages in configurable 25/50/100-feed batches. The scope preview shows matching feeds, feeds with stream URLs, potential EPG mappings, already verified feeds, excluded feeds, remaining eligible feeds and batch count before the search starts. Combined stream-and-EPG discovery validates playable sources first, tries alternative streams for the same feed, retrieves EPG only for playable feeds, and marks a feed fully verified only when both stream and schedule validation succeed. Results and checkpoints persist after every batch, so paused or interrupted searches resume without repeating completed feeds, and cancelled searches never restart automatically. Discovery results remain available after the job and after container restarts, with one-click Working Channels with EPG filtering and cross-page selection for playlist creation.

## Create and publish a playlist

1. Open **Discover Channels**, filter by country, category or language, and select feeds. Country filtering uses the feed's actual IPTV-org broadcast area (`c/`, `s/` and `ct/`), not only the parent channel country, so foreign regional variants stay out of USA/Mexico results. **Include international feeds** is disabled by default. **Find Channels with EPG** checks potential mappings. **Potential mapping** means an exact provider association exists. **EPG verified** means the service retrieved usable programme data; Now & Next shows real current or upcoming airings, and a future-only guide is labelled separately instead of being treated as missing. **Find Working Channels with EPG** rechecks stale streams, tests bounded alternatives within the same channel, validates the EPG of playable feeds, and reports feeds where both stream and guide are verified.
2. Create a playlist from the selection or start from **Playlists**. Import M3U text, an M3U file or an HTTP(S) playlist URL. The import panel also offers **XLab USA & Mexico**, an optional 84-feed starter. Imported stream URLs remain as supplied. Use sources you are authorized to access.
3. In the playlist, enable or disable entries, reorder them, edit their labels and groups, and select replacement streams. Validate streams individually or in background jobs to distinguish verified media packets from reachability, timeouts, authentication errors and unsupported sources. Probes inspect bounded HLS/MPEG-TS/fMP4 payloads; an HTTP 200 response alone is never treated as playable. Results and last-tested timestamps persist, and discovery can filter by verified, failed or untested streams. A failed probe leaves the entry and every discovered source in place.
4. Open **Smart EPG Matching** for a playlist item to retrieve and compare actual schedules, select the preferred mapping and set ordered fallbacks. Locking pins the selected identity. Custom XMLTV requires a URL or file and an exact channel ID. The service validates schedule presence, and the operator reviews whether the station and feed are correct.
5. Use **Deployments** to choose a unique slug, validate, and publish. The Activity Logs show when the worker has finished. Copy or scan the M3U link into the player. Edits to an already deployed playlist enqueue a release at the same URL. A failed generation retains the previous working files. To restore a previous release, select its version in Deployment History.
6. In **Workspace Overview**, the **Channels with EPG** card includes **View & Add to Playlist**. It opens the same live verified-EPG set used by the dashboard, with search, country, category and stream-health filters, pagination and cross-page selection. Review the exact new, duplicate and unavailable/untested additions before confirming. Deployed destinations publish M3U and XMLTV automatically while keeping permanent URLs, tokens and existing identifiers. Use **Sync EPG** on a playlist or deployment to refresh only the guide mappings while preserving membership, locked overrides and the last-known-good release on failure.

### Playlist organization

Create and edit playlist dialogs expose four organization modes: **By Country**, **By Category**, **Country → Category (Hierarchical)** and **Custom Folders**. The dialog previews the resulting groups before saving. Changing the mode of an existing deployed playlist republishes it at the same permanent URL without revalidating streams or contacting EPG providers. All channels, logos, stream URLs, `tvg-id` values, EPG overrides, deployment slugs and access tokens are retained.

The hierarchical M3U export uses `group-title="Country / Category"` (for example, `group-title="United States / News"`). Legacy `country_category` items keep their existing `"Country | Category"` form. Standard M3U has no native nested-folder model, so the export does not duplicate entries to create country-level or **All Channels** nodes. A compatible player derives those parent nodes from the exported group titles. If xStreamLab's M3U parser does not already split hierarchical group titles, its parser/navigation must be updated to split `group-title` on `" / "` and build a country/category tree; it can then synthesize **All Channels** from all entries and **All <Country> Channels** from each country subtree without receiving duplicate channel entries. This repository does not modify xStreamLab.

Each deployment exposes:

- `/playlists/{slug}/playlist.m3u`
- `/playlists/{slug}/guide.xml`
- `/playlists/{slug}/guide.xml.gz`
- `/playlists/{slug}/health.json`

The request origin supplies the absolute guide URL inside the served M3U. When operating behind a reverse proxy, preserve the external Host and scheme, and use the externally reachable origin in Settings for copied links. Tokens, if enabled, apply to all four paths. A restore selects the previous published artifact set, independently of the editable playlist.

Health reports distinguish exact mappings, feeds with schedule data, current airing, upcoming airing and each requested UTC date. Date coverage means at least one overlapping airing each date. Check the timeline for gaps. A provider can supply less than the requested duration.

## Backup and restore

Use **Settings → Workspace Backup** to download a consistent SQLite snapshot. Keep backups private because they contain playlist links and deployment tokens. The grabber cache is rebuildable. To restore a trusted backup, first save the current database, then run:

```sh
docker compose stop worker app
docker compose run --rm -T --no-deps app python -m backend.restore < iptv-manager.sqlite3
docker compose up -d
```

Container recreation preserves both named volumes. Avoid `docker compose down --volumes` on the production stack.

## Security and troubleshooting

- Set `ADMIN_PASSWORD` (or `ADMIN_PASSWORD_FILE`) before exposing the service. Without it the management API is restricted to private network addresses, but it is still unauthenticated for those clients. Production deployments should set `REQUIRE_ADMIN_PASSWORD=true`; the container will then refuse to start with a missing, short, or well-known password. See [SECURITY.md](SECURITY.md).
- Keep the service behind HTTPS at a reverse proxy for credentials and tokens on untrusted networks. Caddy and Cloudflare Tunnel work without extra configuration; set `TRUSTED_PROXY_IPS` only for proxies that overwrite `X-Forwarded-For`. See [docs/configuration.md](docs/configuration.md).
- Writes are rate-limited per client (`RATE_LIMIT_WRITE_PER_MINUTE`, default 600). Request bodies are capped at 20 MiB and XMLTV uploads at 16 MiB. Security headers and same-origin checks are applied to the management UI and API.
- Keep `PRIVATE_SOURCE_HOSTS` empty unless you intentionally authorize a specific local HTTP source. Set a comma-separated list of exact hostnames if needed. User-supplied URLs are checked on redirects and connected using checked DNS addresses. Link-local, multicast, private and unspecified addresses are blocked unless explicitly allow-listed.
- A deployment token protects the manager's published files. IPTV players connect directly to the original media origin. Browser previews depend on browser support and origin behavior. Stream probes inspect bounded HLS and MPEG-TS payloads, and unsupported or encrypted media may remain unverified.
- If a catalog refresh or EPG provider fails, check `docker compose logs worker` and **Activity Logs**. The worker uses backoff and keeps eligible cached schedules. An availability result is a point-in-time observation.
- Check `docker compose ps` if the UI fails to load. Confirm port `APP_PORT` (default 8080) is unused before installation and open it on the LAN firewall if needed. See [docs/troubleshooting.md](docs/troubleshooting.md).

## Verification

Run `npm ci && npm run lint && npm run test:frontend && npm run build` for the
frontend. Install `backend/requirements.txt` and `httpx==0.28.1`, then run
`python -m unittest discover -s tests -v` for the backend, migration,
authentication, international EPG and backup/restore tests. `python
scripts/benchmark.py` prints reproducible backend timings. CI also builds and
starts the Compose stack and checks `docker compose config`.

The application targets small LAN deployments. Sustained 500+ channel stream sweeps should use the background worker and are intentionally bounded by the configured probe concurrency and timeout. Discovery totals and “select all matching results” cover every page, and filtered bulk jobs keep running after the browser closes because they are executed by the worker. Some provider adapters offer fewer than seven days. The source grabber is pinned, so refreshing the catalogs does not update the upstream adapter definitions.

## Known limitations

- Not every provider or IPTV stream works. Availability is a point-in-time
  observation, and some streams are encrypted, geo-blocked or unsupported.
- Provider metadata can be wrong or incomplete. The application validates
  XMLTV structure and schedule presence, not editorial accuracy.
- Some providers publish partial or expired guides. Those are classified
  honestly and never filled with invented programmes.
- Standard M3U has no native nested-folder model. Hierarchical group titles
  require a player that understands `"Country / Category"` groups; entries are
  never duplicated to simulate folders.
- The IPTV-org grabber is pinned; adapter updates require a new image build.
- HTTP Basic authentication requires HTTPS outside a trusted network.

## Contributing and security

See [CONTRIBUTING.md](CONTRIBUTING.md) for development and test commands,
[SECURITY.md](SECURITY.md) for the vulnerability reporting process and
hardening checklist, and [CHANGELOG.md](CHANGELOG.md) for release notes. The
project is released under the [MIT License](LICENSE).

## Upstream attribution

The starter lineup, curated EPG mappings, regional schedules and feed regression cases come from CJNG20u's XLab IPTV EPG engine at revision `4d3748b0059c38fc1b788fd073857dd0ffde1671`. The source checkout and production deployment were used as read-only references. [XLab IPTV EPG](https://github.com/CJNG20u/xlab-iptv-epg)

Channel, feed, stream and logo metadata come from IPTV-org. The bundled guide grabber comes from IPTV-org EPG at revision `d551d6552680b080c063de573ce61c056001f17c` with its upstream license and notices. The XMLTV project maintains the published guide format. [IPTV-org API](https://github.com/iptv-org/api) · [IPTV-org EPG](https://github.com/iptv-org/epg) · [XMLTV DTD](https://github.com/XMLTV/xmltv/blob/master/xmltv.dtd)
