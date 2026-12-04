import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { buildDeploymentUrls } from '../src/services/deploymentUrls.ts';

const root = path.resolve(import.meta.dirname, '..');
const read = (relative: string) => readFileSync(path.join(root, relative), 'utf8');

function pngSize(relative: string) {
  const bytes = readFileSync(path.join(root, relative));
  assert.equal(bytes.toString('ascii', 1, 4), 'PNG');
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

test('web manifest satisfies installability requirements', () => {
  const manifest = JSON.parse(read('public/manifest.webmanifest'));
  assert.equal(manifest.name, 'IPTV Manager — EPG Control Center');
  assert.equal(manifest.short_name, 'IPTV Manager');
  assert.equal(manifest.start_url, '/');
  assert.equal(manifest.scope, '/');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.background_color, '#080B1A');
  assert.equal(manifest.theme_color, '#080B1A');
  assert.doesNotMatch(JSON.stringify(manifest), /https?:\/\//);
  const icons = manifest.icons as Array<{ src: string; sizes: string; purpose?: string }>;
  assert.ok(icons.some(icon => icon.sizes === '192x192'));
  assert.ok(icons.some(icon => icon.sizes === '512x512'));
  assert.ok(icons.some(icon => icon.purpose === 'maskable'));
  for (const icon of icons) {
    assert.ok(icon.src.startsWith('/pwa/'));
    assert.ok(statSync(path.join(root, 'public', icon.src.slice(1))).isFile());
  }
  assert.deepEqual(pngSize('public/pwa/icon-192.png'), { width: 192, height: 192 });
  assert.deepEqual(pngSize('public/pwa/icon-512.png'), { width: 512, height: 512 });
  assert.deepEqual(pngSize('public/pwa/maskable-512.png'), { width: 512, height: 512 });
});

test('document links the manifest, icons and standalone metadata', () => {
  const html = read('index.html');
  assert.match(html, /rel="manifest" href="\/manifest\.webmanifest"/);
  assert.match(html, /rel="apple-touch-icon"/);
  assert.match(html, /rel="icon"[^>]+icon-192\.png/);
  assert.match(html, /viewport-fit=cover/);
  assert.match(html, /name="apple-mobile-web-app-capable" content="yes"/);
  assert.match(html, /name="theme-color"/);
});

test('service worker is versioned and never caches authenticated data', () => {
  const worker = read('public/sw.js');
  assert.match(worker, /__PWA_VERSION__/);
  assert.match(worker, /caches\.keys\(\)/);
  assert.match(worker, /caches\.delete/);
  assert.match(worker, /SKIP_WAITING/);
  assert.match(worker, /startsWith\('\/api\/'\)/);
  assert.match(worker, /startsWith\('\/playlists\/'\)/);
  assert.match(worker, /headers\.has\('authorization'\)/);
  assert.match(worker, /headers\.has\('range'\)/);
  assert.match(worker, /no-store/);
  assert.match(worker, /offline\.html/);
  assert.doesNotMatch(worker, /cache\.put\(request, response\.clone\(\)\)[\s\S]{0,200}\/api\//);
  const registration = read('src/services/pwa.ts');
  assert.match(registration, /serviceWorker[\s\S]{0,80}register\('\/sw\.js'/);
  assert.match(registration, /import\.meta\.env\.PROD/);
  assert.match(read('vite.config.ts'), /pwa-build-version/);
});

test('offline shell is public, branded and free of credentials', () => {
  const html = read('public/offline.html');
  assert.match(html, /IPTV Manager/);
  assert.match(html, /You're offline/);
  assert.match(html, /No credentials, playlist data or guide information/);
  assert.doesNotMatch(html, /AUTHORIZATION|accessToken|token=/i);
});

test('PWA does not alter deployment URLs or same-origin API routing', () => {
  const urls = buildDeploymentUrls('http://192.168.1.50:8080', 'news', true, 'secret');
  assert.equal(urls.m3u, 'http://192.168.1.50:8080/playlists/news/playlist.m3u?token=secret');
  assert.equal(urls.xmltv, 'http://192.168.1.50:8080/playlists/news/guide.xml?token=secret');
  assert.equal(urls.xmltvGz, 'http://192.168.1.50:8080/playlists/news/guide.xml.gz?token=secret');
  assert.match(read('src/services/apiClient.ts'), /fetch\('\/api\/v1' \+ path/);
  const manifest = read('public/manifest.webmanifest');
  assert.doesNotMatch(manifest, /192\.168\.|localhost|wireguard|vps/i);
});
