# Backup and restore

## Create a backup

Use **Settings → Workspace Backup** in the UI, or:

```sh
curl -f -u "$ADMIN_USERNAME:$ADMIN_PASSWORD" \
  -o iptv-manager-$(date +%F).sqlite3 \
  http://127.0.0.1:8080/api/v1/backup
```

The endpoint creates a consistent SQLite snapshot with `sqlite3.backup` and
runs `PRAGMA quick_check` before serving it. The file contains playlists,
channels, deployments, tokens, verified results, job history and XMLTV cache.

Keep backups private. Do not commit them or upload them to public storage.

## Restore a backup

Restore while the application and worker are stopped:

```sh
docker compose stop worker app
docker compose run --rm -T --no-deps app python -m backend.restore < iptv-manager.sqlite3
docker compose up -d
```

The restore command:

1. writes the upload to a temporary file inside the data volume,
2. rejects files larger than 8 GiB,
3. verifies the SQLite header, required workspace tables and `quick_check`,
4. refuses to overwrite a database with active `-wal`/`-shm` files,
5. atomically replaces `manager.sqlite3`,
6. runs schema migrations before the app starts.

If the restore fails, the temporary file is removed and the existing database
is untouched. Keep a copy of the current database before restoring.

## Upgrade backup

Always take a backup before upgrading. See [upgrade.md](upgrade.md).

If you are rolling back to an older application version, restore with the old
image's restore command, not the new image's command. See
[upgrade.md](upgrade.md#rollback). The new restore command migrates the file to
the new schema, which must not be placed in front of an old application.

## What is not backed up

The `grabber-cache` volume is a rebuildable upstream cache. It is not required
for a restore. Stripe, AI or cloud credentials are not used by this project;
only the values in `.env` and the SQLite database need protection.
