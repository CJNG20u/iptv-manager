# Upgrade and rollback

## Before upgrading

1. Download a database backup from **Settings → Workspace Backup**.
2. Record the current image tag or commit SHA.
3. Read the release notes in `CHANGELOG.md`.
4. Keep the old image available locally.

## Upgrade with Docker Compose

```sh
git fetch --all
git checkout main
git pull --ff-only
docker compose build
docker compose up -d
docker compose ps
```

The application applies safe, idempotent SQLite migrations at startup. Existing
catalog rows, playlists, deployments, tokens and job history are preserved.
Database migrations never drop user data.

Check **Activity Logs** and `docker compose logs worker` after the upgrade.

## Rollback

Code rollback:

```sh
git checkout <previous-tag-or-sha>
docker compose build
docker compose up -d
```

Database rollback is only needed if a new schema is incompatible with the old
code. Restore the backup taken before the upgrade:

```sh
docker compose stop worker app
docker compose run --rm -T --no-deps app python -m backend.restore < backup.sqlite3
docker compose up -d
```

Do not restore an old database over a running container. Do not use
`docker compose down --volumes`; it destroys the `iptv-data` volume.

## Published playlist stability

Deployments keep permanent URLs and tokens across upgrades. A failed refresh
retains the last-known-good release. Use **Deployment History** to restore a
previous release without touching the editable playlist.

## Rollback limitations

- Restoring an older database discards data written after that backup.
- A rollback does not downgrade Docker images automatically; pin the previous
  image tag if you use a registry.
- The upstream IPTV-org grabber revision is pinned in the Dockerfile and does
  not change unless you rebuild from a different commit.
