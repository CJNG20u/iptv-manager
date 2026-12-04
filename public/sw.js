/* IPTV Manager service worker.
 *
 * Static frontend assets may be cached. Authenticated API responses, published
 * playlists/guides, media streams, requests with authorization headers and
 * Range requests are always network-only.
 */
const VERSION = '__PWA_VERSION__';
const SHELL_CACHE = `iptv-manager-shell-${VERSION}`;
const STATIC_CACHE = `iptv-manager-static-${VERSION}`;
const CACHE_PREFIX = 'iptv-manager-';
const SHELL_ASSETS = [
  '/offline.html',
  '/manifest.webmanifest',
  '/pwa/icon-192.png',
  '/pwa/icon-512.png',
  '/pwa/maskable-192.png',
  '/pwa/maskable-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE)
      .then((cache) => cache.addAll(SHELL_ASSETS))
      .then(() => {
        // Do not skipWaiting automatically. The page shows an update prompt and
        // sends SKIP_WAITING when the user chooses to reload.
      }),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith(CACHE_PREFIX) && key !== SHELL_CACHE && key !== STATIC_CACHE)
          .map((key) => caches.delete(key)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

function isNetworkOnly(url, request) {
  if (request.method !== 'GET') return true;
  if (request.headers.has('authorization')) return true;
  if (request.headers.has('range')) return true;
  if (request.destination === 'audio' || request.destination === 'video') return true;
  if (url.pathname === '/sw.js' || url.pathname === '/healthz') return true;
  if (url.pathname.startsWith('/api/')) return true;
  if (url.pathname.startsWith('/playlists/')) return true;
  return false;
}

function isCacheable(response) {
  if (!response || !response.ok || response.type !== 'basic') return false;
  if (response.headers.has('set-cookie')) return false;
  const control = (response.headers.get('cache-control') || '').toLowerCase();
  return !control.includes('no-store') && !control.includes('private');
}

async function cacheFirst(request) {
  const cached = await caches.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (isCacheable(response)) {
    const cache = await caches.open(STATIC_CACHE);
    cache.put(request, response.clone());
  }
  return response;
}

async function networkFirstNavigation(request) {
  try {
    const response = await fetch(request);
    if (isCacheable(response)) {
      const cache = await caches.open(SHELL_CACHE);
      cache.put('/', response.clone());
    }
    return response;
  } catch (error) {
    const shell = await caches.match('/');
    if (shell) return shell;
    const offline = await caches.match('/offline.html');
    if (offline) return offline;
    throw error;
  }
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (isNetworkOnly(url, request)) return;

  if (request.mode === 'navigate' || request.destination === 'document') {
    event.respondWith(networkFirstNavigation(request));
    return;
  }

  if (
    url.pathname.startsWith('/assets/') ||
    url.pathname.startsWith('/pwa/') ||
    url.pathname === '/manifest.webmanifest' ||
    url.pathname === '/offline.html'
  ) {
    event.respondWith(cacheFirst(request));
  }
});
