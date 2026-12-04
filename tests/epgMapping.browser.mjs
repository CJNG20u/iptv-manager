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
  const cid = 'ADN40.mx@SD';
  const suggestionId = 'fixture-suggestion';
  const site = 'bulk:iptv-epg-mx';
  const programme = { id: 'news', channelId: cid, title: 'ADN Noticias', description: '',
    startTime: new Date(Date.now() - 60000).toISOString(),
    endTime: new Date(Date.now() + 3600000).toISOString(), providerName: 'IPTV-EPG.org' };
  const baseChannel = {
    id: cid, name: 'ADN40', countryCode: 'MX', countryName: 'Mexico', category: 'News', language: 'Spanish',
    feed: { countryCode: 'MX', timezone: 'UTC', timezoneOffsetHours: 0, regionLabel: 'SD' },
    streams: [], epgProviders: [], streamStatus: 'verified', epgStatus: 'potential', xmltvChannelId: cid,
    epgVerificationReason: 'No usable programmes are mapped.',
  };
  const browseOnly = { ...baseChannel, id: 'browse.mx@SD', name: 'Browse-only channel' };
  let override = null;
  let terminalJob = false;
  let heldSnapshot;
  let writes = 0;
  let requestError;
  const channel = () => override ? {
    ...baseChannel, epgOverride: override, epgStatus: 'verified', scheduleDurationHours: 1, currentProgramme: programme,
    epgVerificationReason: null, selectedEpgProviderId: suggestionId,
    epgProviders: [{ providerId: suggestionId, providerSite: site, providerChannelId: 'adn40.mx',
      providerName: 'IPTV-EPG.org', xmltvId: cid, status: 'verified' }],
  } : baseChannel;
  await page.route('**/api/v1/**', async route => {
    const { pathname, searchParams } = new URL(route.request().url());
    const fulfill = json => route.fulfill({ json });
    if (pathname.endsWith('/state')) {
      const value = { channels: [channel()], catalogTotal: 410, playlists: [], deployments: [], settings: {},
        programmesByChannel: override ? { [cid]: [programme] } : {}, epgCoverage: [],
        catalog: { countries: [{ code: 'MX', name: 'Mexico', flag: '🇲🇽' }], categories: [], languages: [] } };
      if (terminalJob && !heldSnapshot && !override) await new Promise(resolve => { heldSnapshot = resolve; });
      return fulfill(value).catch(() => {});
    }
    if (pathname.endsWith('/activity')) return fulfill({ logs: [], discovery: null, jobs: [
      { id: 'active', type: 'epg_retrieval', title: 'Cached EPG refresh', status: 'running', progress: 25 },
      ...(terminalJob ? [{ id: 'finished', type: 'stream_validation', status: 'completed', completedAt: programme.startTime }] : []),
    ] });
    if (pathname.endsWith('/catalog')) return fulfill({
      channels: searchParams.has('countries') && searchParams.get('q') ? [channel()] : [channel(), browseOnly],
      total: 2, more: false,
    });
    if (pathname.includes('/epg/match/')) return fulfill({ suggestions: [{
      suggestionId, providerId: site, providerName: 'IPTV-EPG.org', providerChannelId: 'adn40.mx',
      providerChannelName: 'ADN40', exactXmltvId: cid, matchStatus: 'exact_match', identityConfidence: 100,
      scheduleAvailable: true, scheduleCoverageHours: 1, programmes: [programme],
      countryCode: 'MX', countryName: 'Mexico', regionalFeed: 'SD', availableScheduleDates: [],
    }] });
    if (pathname.endsWith('/epg') && route.request().method() === 'PATCH') {
      const patch = route.request().postDataJSON();
      writes++;
      if (writes === 2 && (patch.selectedSuggestionId || !patch.locked)) requestError = patch;
      override = { ...override, ...patch, scheduleAvailable: true };
      return fulfill({ channel: channel(), programmes: [programme] });
    }
    if (pathname.includes('/channels/')) return fulfill({ channel: channel(), programmes: override ? [programme] : [] });
    return route.fulfill({ status: 404, json: {} });
  });
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  const overview = page.getByRole('region', { name: 'Overview statistics' });
  const workspaceCount = overview.getByText('Workspace channels', { exact: true }).locator('..');
  await workspaceCount.getByText('1', { exact: true }).waitFor();
  await workspaceCount.getByText('410 feeds in the full catalog').waitFor();

  await page.getByRole('button', { name: 'Discover Channels', exact: true }).first().click();
  await page.getByText('Browse-only channel', { exact: true }).first().waitFor();
  await page.getByRole('button', { name: 'Dashboard', exact: true }).first().click();
  assert.equal(await workspaceCount.getByText('1', { exact: true }).count(), 1);

  await page.getByRole('button', { name: 'EPG Manager', exact: true }).first().click();
  const search = page.getByPlaceholder('Search channel or XMLTV ID…');
  const filter = page.getByRole('combobox', { name: 'Filter by EPG status' });
  await search.fill('ADN 40');
  await filter.selectOption('missing');
  await page.getByText('ADN40', { exact: true }).first().waitFor();
  await page.getByRole('button', { name: 'Smart EPG Match', exact: true }).first().click();
  const modal = page.getByRole('dialog').filter({ hasText: 'Smart EPG Matching' });
  await modal.getByText('ADN Noticias', { exact: true }).first().waitFor();
  terminalJob = true;
  const deadline = Date.now() + 12000;
  while (!heldSnapshot && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25));
  assert.ok(heldSnapshot, 'Started a stale state refresh before saving the mapping');
  await modal.getByRole('button', { name: 'Select Source', exact: true }).click();
  await modal.getByText('Verified listings present').waitFor();
  heldSnapshot();
  await modal.getByRole('button', { name: 'Lock Mapping', exact: true }).click();
  await modal.getByRole('button', { name: 'Locked', exact: true }).waitFor();
  assert.equal(requestError, undefined);
  assert.equal(override.providerChannelId, 'adn40.mx');
  await modal.getByRole('button', { name: 'Close Smart EPG Matching' }).click();
  assert.equal(await page.getByText('ADN40', { exact: true }).count(), 0);
  await filter.selectOption('verified');
  await page.getByText('ADN40', { exact: true }).first().waitFor();
  await page.getByText('ADN Noticias', { exact: true }).first().waitFor();
  await page.getByRole('button', { name: 'Dashboard', exact: true }).first().click();
  assert.equal(await workspaceCount.getByText('1', { exact: true }).count(), 1);
  await overview.getByText('1 verified · 0 partial').waitFor();
  await page.getByRole('button', { name: 'EPG Manager', exact: true }).first().click();
  assert.equal(await search.inputValue(), 'ADN 40');
  assert.equal(await filter.inputValue(), 'verified');
  await page.getByText('ADN Noticias', { exact: true }).first().waitFor();
  assert.deepEqual(errors, []);
  console.log('Chromium passed ADN40 verification, locking, stale-response protection, navigation counts, and search restoration');
} finally {
  await browser?.close();
  server.close();
}
