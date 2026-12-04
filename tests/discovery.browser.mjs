// Run after npm run build with PLAYWRIGHT_MODULE pointing to an installed Playwright package.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
const dist = process.argv[2] ?? 'dist';
const server = createServer(async (request, response) => {
  const path = request.url === '/' ? '/index.html' : request.url;
  if (path !== '/index.html' && !/^\/assets\/[\w.-]+$/.test(path)) {
    response.writeHead(404).end();
    return;
  }
  const type = path.endsWith('.js') ? 'text/javascript' : path.endsWith('.css') ? 'text/css' : 'text/html';
  try {
    const body = await readFile(resolve(dist, '.' + path));
    response.writeHead(200, { 'Content-Type': type }).end(body);
  } catch {
    response.writeHead(404).end();
  }
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');

let browser;
try {
  browser = await chromium.launch({ args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 800 } });
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const rows = Array.from({ length: 24 }, (_, i) => ({
    id: `feed-${i}@HD`, name: `Verified feed ${i}`, countryCode: 'US', category: 'News',
    streamStatus: 'verified', streamVerified: true, epgStatus: 'verified', epgVerified: true, bothVerified: true,
  }));
  const catalogFeed = {
    ...rows[0], id: 'catalog@HD', name: 'Catalog feed', feed: {}, streams: [], epgProviders: [],
    countryName: 'USA', countryFlag: '🇺🇸', scope: 'national', language: 'English', resolution: 'HD',
  };
  let processed = 18;
  let fail = false;
  let resultDelay = 0;
  let catalogRequests = 0;
  const providerSources = [];
  let showCoverage = false;
  const getActivity = () => ({
    jobs: [{ id: 'job', type: 'channel_discovery', title: 'Batch scan', status: 'running', progress: processed }],
    logs: [],
    discovery: {
      runId: 'run', jobId: 'job', title: 'Batch scan', state: 'active', progress: processed,
      eligible: 100, processed, workingStreams: processed, verifiedEpg: processed, bothVerified: processed,
      failedStreams: 0, missingEpg: 0, currentBatch: 1, totalBatches: 2, cachedReused: 0, remaining: 100 - processed,
    },
  });
  await page.route('**/api/v1/**', async route => {
    const { pathname, searchParams } = new URL(route.request().url());
    const send = json => route.fulfill({ json });
    if (pathname.endsWith('/epg/sources/test')) return send({ channels: 1, programmes: 12, downloadBytes: 16384 });
    if (pathname.endsWith('/epg/sources')) {
      if (route.request().method() === 'GET') return send(providerSources);
      const source = { ...route.request().postDataJSON(), id: 'fixture', stats: { channels: 1, programmes: 12 },
        cache: 'fresh', status: 'ready', matchedFeeds: 1, verifiedMappings: 1 };
      providerSources.push(source);
      return send(source);
    }
    if (pathname.endsWith('/epg/sources/fixture/channels')) {
      const channels = searchParams.get('q') === 'no-match' ? [] : [{ id: 'fixture.mx', name: 'Fixture channel' }];
      return send({ channels, more: false });
    }
    if (pathname.endsWith('/epg/sources/fixture') && route.request().method() === 'DELETE') {
      providerSources.length = 0;
      return send({});
    }
    if (pathname.includes('/epg/match/')) return send({ suggestions: [] });
    if (pathname.endsWith('/state') && showCoverage) return send({
      channels: [{ ...catalogFeed, feed: { countryCode: 'US', timezone: 'UTC', regionLabel: 'National' } }],
      playlists: [{ id: 'coverage', name: 'Coverage lineup', items: [] }], deployments: [],
      settings: { authEnabled: true }, programmesByChannel: {},
      lastBulkEpgRefresh: '2026-12-04T00:00:00Z',
      epgCoverage: [
        { itemId: 'v', playlistId: 'coverage', channelId: catalogFeed.id, status: 'verified', countryCode: 'US',
          providerId: 'bulk:fixture', providerName: 'Fixture guide', xmltvId: 'fixture.us', locked: true },
        { itemId: 'p', playlistId: 'coverage', channelId: catalogFeed.id, status: 'potential', countryCode: 'MX', locked: false },
      ],
    });
    if (pathname.endsWith('/state')) return send({
      channels: [], playlists: [], deployments: [], settings: { authEnabled: true }, programmesByChannel: {},
      catalog: { countries: [{ code: 'US', name: 'USA', flag: '🇺🇸' }], languages: [{ name: 'English' }], categories: [{ name: 'News' }] },
      ...getActivity(),
    });
    if (pathname.endsWith('/activity')) return send(getActivity());
    if (pathname.endsWith('/catalog')) {
      catalogRequests++;
      if (searchParams.get('q') === 'offline') return route.fulfill({ status: 503, json: {} });
      const currentPage = Number(searchParams.get('page'));
      return send({ channels: [{ ...catalogFeed, name: currentPage ? 'Catalog page two' : 'Catalog feed' }], total: 51, more: !currentPage });
    }
    if (pathname.endsWith('/results')) {
      const results = rows.slice(0, processed);
      const unavailable = fail;
      if (resultDelay) await new Promise(resolve => setTimeout(resolve, resultDelay));
      return unavailable ? route.fulfill({ status: 503, json: { detail: 'Temporarily unavailable' } })
        : send({ runId: 'run', results, total: results.length });
    }
    return route.fulfill({ status: 404, json: {} });
  });
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.getByRole('button', { name: 'Discover Channels', exact: true }).first().click();
  const panel = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Discovery results' }) });
  const selected = panel.getByRole('checkbox').nth(15);
  await selected.check();
  await page.mouse.wheel(0, -200);
  await page.waitForTimeout(300);
  const before = await page.evaluate(() => scrollY);
  assert.ok(before > 0);
  resultDelay = 900;
  processed = 20;
  await page.waitForFunction(() => document.body.textContent.includes('Remaining 80 feeds'));
  const scrollDuringRefresh = await page.evaluate(() => scrollY);
  assert.equal(await selected.count(), 1, `polling removed the results rows (scroll ${before} → ${scrollDuringRefresh})`);
  assert.ok(await selected.isChecked());
  assert.ok(await selected.evaluate(input => input === document.activeElement));
  assert.equal(await page.evaluate(() => scrollY), before);
  await panel.getByText('Verified feed 19', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => scrollY), before);
  assert.equal(catalogRequests, 1, 'discovery progress fetched the catalog unnecessarily');

  fail = true;
  processed = 21;
  await page.waitForResponse(response => response.url().endsWith('/results') && response.status() === 503);
  assert.equal(await panel.getByRole('checkbox').count(), 20);
  assert.ok(await selected.isChecked());
  assert.equal(await page.evaluate(() => scrollY), before);

  fail = false;
  resultDelay = 0;
  const search = page.getByPlaceholder('Search channel name, ID, or network…');
  const catalogRow = page.getByRole('checkbox', { name: 'Select Catalog feed', exact: true });
  await catalogRow.check();
  await Promise.all([
    page.waitForResponse(response => response.url().includes('/catalog?q=offline') && response.status() === 503),
    search.fill('offline'),
  ]);
  assert.ok(await catalogRow.isChecked());
  assert.ok(await selected.isChecked());
  await Promise.all([
    page.waitForResponse(response => response.url().includes('/catalog?q=example')),
    search.fill('example'),
  ]);
  const sorting = page.getByRole('combobox', { name: 'Sort channels' });
  await Promise.all([
    page.waitForResponse(response => response.url().includes('sort=name_desc')),
    sorting.selectOption('name_desc'),
  ]);
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await page.getByRole('checkbox', { name: 'Select Catalog page two', exact: true }).waitFor();
  await Promise.all([
    page.waitForResponse(response => response.url().endsWith('/results')),
    panel.getByRole('button', { name: 'Verified EPG', exact: true }).click(),
  ]);
  await page.evaluate(() => scrollTo(0, 730));
  await page.reload();
  await page.getByRole('checkbox', { name: 'Select Catalog page two', exact: true }).waitFor();
  await panel.getByText('Verified feed 20', { exact: true }).waitFor();
  assert.equal(await search.inputValue(), 'example');
  assert.equal(await sorting.inputValue(), 'name_desc');
  assert.match(await panel.getByRole('button', { name: 'Verified EPG', exact: true }).getAttribute('class'), /border-emerald/);
  assert.equal(await page.evaluate(() => scrollY), 730);
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.getByRole('button', { name: 'Add XMLTV source' }).click();
  const editor = page.getByRole('dialog', { name: 'XMLTV source' });
  await editor.getByLabel('Provider name').fill('Fixture source');
  await editor.getByLabel('XMLTV URL').fill('https://example.org/guide.xml.gz');
  await editor.getByLabel('Country codes (blank for worldwide)').fill('MX, US');
  await editor.getByRole('button', { name: 'Test source' }).click();
  await editor.getByText(/12 programme entries/).waitFor();
  await editor.getByRole('button', { name: 'Save source' }).click();
  const providerCard = page.locator('article').filter({ hasText: 'Fixture source' });
  await providerCard.getByRole('button', { name: 'Browse channels' }).click();
  const browserDialog = page.getByRole('dialog', { name: 'Browse XMLTV channels' });
  await browserDialog.getByText('fixture.mx').waitFor();
  await browserDialog.getByRole('textbox').fill('no-match');
  await browserDialog.getByText('No matching cached channels.').waitFor();
  await browserDialog.getByRole('button', { name: 'Close' }).click();
  await providerCard.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.getByRole('button', { name: 'Delete source', exact: true }).click();
  await providerCard.waitFor({ state: 'hidden' });
  showCoverage = true;
  await page.getByRole('button', { name: 'Dashboard', exact: true }).first().click();
  await page.reload();
  const coverage = page.getByRole('region', { name: 'Playlist EPG Coverage' });
  await coverage.getByText('50%').waitFor();
  assert.equal(await coverage.getByRole('row').count(), 3);
  await coverage.getByRole('button', { name: /Mexico coverage/ }).click();
  assert.equal(await coverage.getByRole('row').count(), 2);
  await coverage.getByRole('button', { name: /Fixture guide 1/ }).click();
  await coverage.getByText('fixture.us').waitFor();
  await coverage.getByText('Locked', { exact: true }).waitFor();
  await coverage.getByRole('button', { name: 'Change Provider' }).click();
  await page.getByRole('dialog').getByText(/Smart EPG Matching/).waitFor();
  assert.deepEqual(errors, []);
  console.log('Chromium discovery polling, focus, selection, API failure, reload, XMLTV source management, and playlist coverage checks passed');
} finally {
  await browser?.close();
  server.close();
}
