# Troubleshooting

## The UI does not load

```sh
docker compose ps
docker compose logs --tail=100 app
curl -v http://127.0.0.1:8080/healthz
```

- Confirm port `8080` (or `APP_PORT`) is free.
- Confirm the `iptv-data` volume is writable by UID/GID `10001`.
- If the browser reports a 403, set `ADMIN_PASSWORD` or access from a private
  network address.

## 401 after setting a password

HTTP Basic credentials are required for `/` and `/api/v1/*`. Clear the browser
credential cache or open a private window. Verify the username matches
`ADMIN_USERNAME` and that the password file contains only the password.

## Catalog is empty

Check **Activity Logs** and:

```sh
docker compose logs --tail=200 worker
```

The worker indexes IPTV-org on first start and every 12 hours. A failed
download keeps the existing catalog. Ensure the host can reach
`https://iptv-org.github.io`.

## No EPG for a channel

1. Check whether the provider is enabled and its cache state is fresh.
2. Run **Find Channels with EPG** for the feed.
3. Confirm the exact XMLTV ID or select a verified mapping manually.
4. Check provider time zones; a future-only guide is valid but may look empty
   during the current hour.
5. Some providers publish partial horizons. The UI marks those as partial.

Do not expect every provider to have every channel. The application will not
fabricate programmes.

## A playlist update did not publish

A failed EPG refresh or a materially degraded guide keeps the previous release.
Check the deployment's Activity Log entry and the `health.json` file:

```sh
curl -f "http://127.0.0.1:8080/playlists/<slug>/health.json?token=<token>"
```

Restore a previous version from **Deployment History** if needed.

## Reverse proxy returns the wrong scheme or host

- Preserve `Host` and `X-Forwarded-Proto` in the proxy.
- Set **Settings → serverBaseUrl** to the externally reachable origin.
- Add a non-standard proxy address to `TRUSTED_PROXY_IPS` only if it sets
  `X-Forwarded-For`.
- Add the public origin to `TRUSTED_ORIGINS` only if writes are rejected.

## Stream validation says unsupported

The probe inspects bounded HLS/MPEG-TS/fMP4 payloads. Encrypted, DRM-protected,
geo-blocked or non-media responses may remain unverified. A source that returns
HTTP 200 is not automatically considered playable.

## Memory or CPU pressure

- Lower `concurrentValidationLimit` to 1–2.
- Use smaller discovery batches.
- Set `WORKER_MEMORY_LIMIT` and `APP_MEMORY_LIMIT` in `.env`.
- Run stream sweeps in the background rather than as many interactive probes.

## Logs contain a source URL

Stream URLs can include provider credentials. Treat logs as sensitive, restrict
access to the Docker host, and rotate provider credentials if a log is leaked.
The application does not log the management password or deployment token.
