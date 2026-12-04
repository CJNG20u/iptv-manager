# PWA installation and HTTPS

IPTV Manager is installable as a standalone Progressive Web App. The PWA
frontend is served by the existing FastAPI container; no backend service,
internal IP address, playlist URL, XMLTV URL or deployment token is changed.

## Requirements

- Access the dashboard through **HTTPS** (or `localhost` during development).
  Browsers only register service workers in a secure context.
- Serve the app at the **root of an origin**, for example
  `https://iptv.example.com/`, not under a subpath. The manifest and service
  worker scope are `/`.
- Keep the existing same-origin `/api/v1`, `/playlists/{slug}/...` and
  `/healthz` routes reachable through the reverse proxy.
- Preserve `Host` and `X-Forwarded-Proto` in Caddy or another TLS terminator.
  The application already handles trusted proxy headers and same-origin writes.

### Caddy example

```caddyfile
iptv.example.com {
    encode zstd gzip
    reverse_proxy 127.0.0.1:8080
}
```

Do not create separate public routes for the internal IPTV services. The
public HTTPS domain is only the administrative dashboard entry point. Keep the
existing **serverBaseUrl** setting pointed at the internal management origin if
published M3U/XMLTV links must remain internal.

## Install on Android

1. Open the HTTPS dashboard in Chrome and sign in.
2. Use the browser menu → **Install app** / **Add to Home screen**, or tap
   **Install app** in the dashboard top bar when Chrome offers it.
3. Launch **IPTV Manager** from the home screen. It opens in standalone mode
   without browser chrome.
4. The last selected theme is restored. The app shell can open offline, but
   API data, playlists, guides and streams always require the internal server.

Android may show an install prompt automatically after the first meaningful
visit. The manifest includes 192×192, 512×512 and maskable icons plus app
shortcuts for Discover Channels, Playlists and Deployments.

## Desktop installation

Chrome, Edge and compatible Chromium browsers offer **Install IPTV Manager**
from the address bar or application menu. Safari on macOS supports
**Add to Dock** from the Share menu.

## Offline behavior

The service worker precaches the branded offline page, manifest and icons.
Successful navigation responses are cached as an offline application shell.
Authenticated API responses, published M3U/XMLTV files, health checks, media
streams, requests with `Authorization` headers and Range requests are always
network-only and are never stored in a cache.

## Updates

Every production build stamps a content-derived service-worker version in
`dist/sw.js`. Installing a new release creates new cache names and removes
older `iptv-manager-*` caches on activation. The page shows **Update available**
when a new worker is waiting; choose **Reload** to activate it. Updates never
auto-reload an open form.

## Troubleshooting

- **No install option:** confirm HTTPS, root scope, and that the manifest and
  icons return 200. Check DevTools → Application → Manifest.
- **Service worker not registered:** confirm `/sw.js` returns
  `Service-Worker-Allowed: /` and is not blocked by the proxy.
- **Old UI after upgrade:** use the in-app update prompt or close all app
  windows; the next launch activates the new worker. The service worker clears
  old cache prefixes automatically.
- **Published links changed:** this PWA does not rewrite deployment URLs. Check
  the existing `serverBaseUrl` setting and deployment token configuration.
- **401/403 inside the installed app:** authentication is unchanged. HTTPS
  reverse proxies must pass the existing Basic-authentication headers.
