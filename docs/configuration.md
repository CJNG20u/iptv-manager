# Configuration reference

Docker Compose reads variables from the environment or a private `.env` file
next to `compose.yaml`. Start from `.env.example`.

| Variable | Default | Purpose |
| --- | --- | --- |
| `ADMIN_USERNAME` | `admin` | HTTP Basic username for the management UI/API. |
| `ADMIN_PASSWORD` | empty | Management password. Required before public exposure. |
| `ADMIN_PASSWORD_FILE` | empty | Read the password from a file (Docker secret). |
| `ADMIN_ALLOW_INSECURE_REMOTE` | `false` | Allow unauthenticated management access from public addresses. Avoid. |
| `REQUIRE_ADMIN_PASSWORD` | `false` | Refuse to start without a strong admin password. Set `true` for production. |
| `MIN_ADMIN_PASSWORD_LENGTH` | `12` | Minimum length enforced when `REQUIRE_ADMIN_PASSWORD=true`. |
| `PRIVATE_SOURCE_HOSTS` | empty | Comma-separated exact hostnames allowed to resolve to private addresses for trusted stream/XMLTV sources. |
| `TRUSTED_PROXY_IPS` | empty | Comma-separated proxy peer addresses allowed to set `X-Forwarded-For`. |
| `TRUSTED_ORIGINS` | empty | Extra exact origins allowed to send write requests. |
| `RATE_LIMIT_WRITE_PER_MINUTE` | `600` | Per-client write limit. `0` disables it. |
| `APP_PORT` | `8080` | Host port for the web application. |
| `APP_MEMORY_LIMIT` | `512m` | Compose memory limit for the API/UI container. |
| `WORKER_MEMORY_LIMIT` | `2g` | Compose memory limit for the background worker. |
| `TZ` | `UTC` | Container time zone. Programme matching remains UTC-normalized. |
| `DATA_DIR` | `/data` | Internal SQLite volume path. Do not change when using Compose. |
| `GRABBER_DIR` | `/opt/epg` | Pinned IPTV-org grabber checkout. |

## Volumes

- `iptv-data` stores `manager.sqlite3`, including playlists, channels,
  releases, job history, settings and verified results. Back it up.
- `grabber-cache` stores the IPTV-org grabber's downloaded page/schedule
  cache. It is rebuildable and can be omitted from backups.

Container recreation preserves both named volumes. Avoid
`docker compose down --volumes` on a production stack.

## Settings in the UI

Settings stored in the database are merged with environment defaults. The UI
controls stream validation timeout (2–30 s), probe concurrency (1–4), adaptive
recheck intervals for verified/unstable streams, the failed-stream backoff base,
optional scheduled EPG accuracy audits, EPG duration, refresh interval, the
externally reachable base URL used in copied playlist links, and default catalog
filters. See [docs/stream-validation.md](stream-validation.md) for the adaptive
cadence and opt-in deployment failover rules, and
[docs/epg-verification.md](epg-verification.md) for confidence evidence,
mismatch warnings and audit-only behavior.

## Reverse proxies

### Caddy

```caddyfile
iptv.example.com {
    reverse_proxy 127.0.0.1:8080
}
```

Caddy sets `X-Forwarded-Proto` and `Host`; no extra application setting is
needed. Set `serverBaseUrl` in Settings if copied links should use a different
public origin.

### Cloudflare Tunnel

Point the tunnel at `http://127.0.0.1:8080`. Cloudflare terminates TLS and
sets the forwarded headers. If Cloudflare runs in front of a local proxy, add
that proxy's address to `TRUSTED_PROXY_IPS`; otherwise leave it empty so client
addresses cannot be spoofed.

If a proxy rewrites `X-Forwarded-For`, list only the proxy address. The
application trusts the first forwarded address only when the direct peer is in
that list.

Without `ADMIN_PASSWORD`, a request that carries proxy headers is treated as
potentially public unless its direct peer is listed in `TRUSTED_PROXY_IPS`.
This prevents a local TLS terminator from accidentally publishing an
unauthenticated management interface. Set a password for any proxied
deployment.
