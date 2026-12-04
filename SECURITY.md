# Security policy

## Supported versions

Security fixes are applied to the current `main` branch and the latest tagged
release. Older branches may not receive fixes.

## Reporting a vulnerability

Do not open a public issue for an unpatched vulnerability. Contact the
maintainer privately through the security contact on the GitHub profile
(`CJNG20u`) or use GitHub's private vulnerability reporting. Include:

- affected version or commit,
- a minimal reproduction,
- whether the deployment is reachable from the internet,
- any evidence that credentials, tokens or stream URLs were exposed.

Please allow a reasonable disclosure window before publishing details.

## Deployment hardening checklist

- Set a long, unique `ADMIN_PASSWORD` (or `ADMIN_PASSWORD_FILE`) before
  publishing the port. Without it the management API is restricted to private
  network addresses, but it is still unauthenticated for those clients. For
  production, also set `REQUIRE_ADMIN_PASSWORD=true` so the container refuses
  to start with a missing or weak password.
- Keep the service behind HTTPS when it is reachable outside a trusted LAN.
  Caddy, Cloudflare Tunnel and other TLS-terminating proxies are supported.
- Never set `ADMIN_ALLOW_INSECURE_REMOTE=true` on an internet-facing host
  unless another authentication layer protects the whole application.
- Leave `PRIVATE_SOURCE_HOSTS` empty unless a specific local source is trusted.
- Set `TRUSTED_PROXY_IPS` only to the proxy addresses that overwrite
  `X-Forwarded-For`; do not trust arbitrary client-supplied forwarding headers.
- Keep backups private. They contain playlist URLs, deployment tokens and
  source credentials.
- Do not publish the SQLite database, `.env`, Docker secrets or logs.
- Run `npm audit --omit=dev` and review the pinned Python requirements before
  releasing a deployment. CI runs `npm audit` and `pip-audit` on every push.
  The production-readiness dependency update moved FastAPI/Starlette/AnyIO to
  versions with no known OSV advisories at the time of the branch.

## What the application protects

- HTTP Basic authentication on the management interface and API when a
  password is configured.
- Constant-time credential and deployment-token comparison.
- Public-address rejection for an unauthenticated management interface.
- Same-origin enforcement for write requests, including reverse-proxy hosts.
- Request body size limits, bounded XMLTV uploads, and write rate limiting.
- SSRF checks with DNS pinning on every redirect, blocking loopback,
  link-local, multicast, unspecified and private destinations unless explicitly
  allow-listed for trusted sources.
- XMLTV parsing with DTD, entity and external-entity restrictions, decompressed
  size limits and element-depth limits.
- Non-root Docker execution, dropped Linux capabilities and
  `no-new-privileges`.

## Known limitations

- HTTP Basic authentication sends credentials with every request. HTTPS is
  required outside a trusted network.
- Published playlist tokens are bearer secrets. Anyone with the token can read
  the playlist and guide until the token is rotated.
- The application does not validate the copyright or legality of user-supplied
  streams and XMLTV sources. Operators are responsible for authorized use.
- A malicious upstream provider can still serve incorrect or misleading
  programme metadata. The application validates structure and presence, not
  editorial accuracy.
