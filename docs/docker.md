# Docker Compose deployment

## Prerequisites

- Docker Engine 24+ with the Compose plugin.
- A Linux host with at least 2 cores and 2 GB RAM; 4 cores / 4 GB is the
  recommended baseline for background discovery and EPG indexing.
- Outbound HTTPS access to IPTV-org and your EPG providers.
- A free host port (default `8080`).

## Install

```sh
git clone https://github.com/CJNG20u/iptv-manager.git
cd iptv-manager
cp .env.example .env
# Edit .env: set ADMIN_PASSWORD and keep REQUIRE_ADMIN_PASSWORD=true
docker compose up -d --build
docker compose ps
```

Wait for the `app` health check. The worker starts after the API is healthy and
begins indexing the catalog. Open `http://<host>:8080` and sign in with
`ADMIN_USERNAME` / `ADMIN_PASSWORD`.

## Containers

- `app` runs Uvicorn on port 8080 (published as `APP_PORT`), serves the built
  React UI and API, and runs as UID/GID `10001`.
- `worker` runs the durable SQLite job loop and the bulk XMLTV worker. It has
  no published port and starts only after the app is healthy.

Both containers use `init: true`, `no-new-privileges`, dropped capabilities,
bounded PIDs, log rotation and configurable memory limits.

## Volumes

- `iptv-data` — required; database, playlists, releases and job history.
- `grabber-cache` — rebuildable upstream cache.

Never run `docker compose down --volumes` on a production stack.

## Health and logs

```sh
curl -f http://127.0.0.1:8080/healthz
docker compose logs --tail=200 app
docker compose logs --tail=200 worker
```

A `401` for `/api/v1/state` without credentials is expected when a password is
set. `/healthz` is always public.

## Resource tuning

Set `APP_MEMORY_LIMIT`, `WORKER_MEMORY_LIMIT`, `concurrentValidationLimit` (in
the UI) and discovery batch size for smaller hosts. The worker is intentionally
bounded to two upstream EPG connections and four media probes by default.

## Upgrade

```sh
git pull --ff-only
docker compose build
docker compose up -d
```

Migrations run automatically and preserve data. See [upgrade.md](upgrade.md)
for rollback.

## Uninstall

```sh
docker compose down
```

This keeps the volumes. Remove them only after exporting a backup and with
explicit intent.
