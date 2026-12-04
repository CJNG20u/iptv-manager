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
  const channels = Array.from({ length: 30 }, (_, index) => ({
    id: `feed-${index}@HD`, name: `Channel ${index}`, feed: { countryCode: index === 12 ? 'CA' : 'US', countryName: index === 12 ? 'Canada' : 'USA' }, streams: [], epgProviders: [],
    countryCode: 'US', countryName: 'USA', category: 'News', language: 'English', resolution: '720p',
    scope: 'national', streamStatus: 'verified', epgStatus: 'verified',
  }));
  const stamp = '2026-12-04T12:00:00.000Z';
  const item = (index, order) => ({ itemId: `item-${index}`, channelId: channels[index].id, order });
  let playlists = [
    { id: 'target', name: 'Main lineup', slug: 'main', items: [item(0, 0)] },
    { id: 'other', name: 'Weekend lineup', slug: 'weekend', items: [item(2, 0), item(3, 1)] },
    { id: 'spare', name: 'News lineup', slug: 'news', items: [item(4, 0)] },
  ].map(playlist => ({ ...playlist, description: '', coverAccent: '#6366f1', iconName: 'tv',
    createdAt: stamp, updatedAt: stamp }));
  let rejectWrite = false;
  let writeCount = 0;
  let activeWrite;
  let staleRead;
  let blockRead = false;
  let completed = false;

  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/state')) {
      const value = { playlists, channels, deployments: [], settings: {}, programmesByChannel: {} };
      if (blockRead) {
        blockRead = false;
        await new Promise(resolve => { staleRead = resolve; });
      }
      return route.fulfill({ json: value }).catch(() => {});
    }
    if (path.endsWith('/activity')) {
      const jobs = [{ id: 'active', status: 'running', type: 'catalog_refresh', title: 'Catalog refresh', progress: 25 }];
      if (completed) jobs.push({ id: 'completed', status: 'completed', completedAt: stamp });
      return route.fulfill({ json: { jobs, logs: [], discovery: null } });
    }
    if (path.endsWith('/catalog')) return route.fulfill({ json: { channels, total: channels.length, more: false } });
    if (/\/playlists\/target(?:\/items)?$/.test(path)) {
      const payload = route.request().postDataJSON();
      if (route.request().method() === 'PUT' && payload.folders) {
        const playlist = { ...payload, updatedAt: new Date(Date.parse(stamp) + (++writeCount) * 1000).toISOString(),
          items: payload.items.map((entry, order) => ({ ...entry, order })) };
        delete playlist.baseUpdatedAt;
        playlists = [playlist, ...playlists.slice(1)];
        return route.fulfill({ json: playlist });
      }
      writeCount++;
      await new Promise(resolve => { activeWrite = resolve; });
      if (rejectWrite) return route.fulfill({ status: 503, json: { detail: 'Write temporarily unavailable' } });
      const existing = playlists[0];
      const ids = new Set(existing.items.map(entry => entry.channelId));
      const additions = (payload.channelIds ?? payload.items.map(entry => entry.channelId))
        .filter(id => !ids.has(id));
      const playlist = { ...existing, updatedAt: new Date(Date.parse(stamp) + writeCount * 1000).toISOString(),
        items: [...existing.items, ...additions.map((id, index) =>
          ({ ...item(channels.findIndex(channel => channel.id === id), existing.items.length + index),
            organization: payload.organization ?? 'country_category', folderId: payload.folderId }))] };
      playlists = [playlist, ...playlists.slice(1)];
      return route.fulfill({ json: path.endsWith('/items') ? { playlist, added: additions.length, channels: channels.filter(channel => additions.includes(channel.id)) } : playlist });
    }
    return route.fulfill({ status: 404, json: {} });
  });
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.getByRole('button', { name: 'Discover Channels', exact: true }).first().click();
  const catalogFeed = index => page.getByRole('checkbox', { name: `Select Channel ${index}`, exact: true });
  const picker = page.getByRole('dialog').filter({ hasText: 'Add to Existing Playlist' });
  const target = picker.getByRole('button', { name: /Main lineup/ });
  const others = picker.getByRole('button', { name: /Weekend lineup.*2 channels|News lineup.*1 channels/ });
  const add = page.getByRole('button', { name: 'Add to Playlist', exact: true });
  await catalogFeed(10).check();
  await add.click();
  await target.waitFor();
  const scroll = await page.evaluate(() => scrollY);
  assert.ok(scroll > 0);
  blockRead = true;
  completed = true;
  await expectCondition(() => Boolean(staleRead), 'background snapshot started');
  await page.evaluate(() => {
    window.pickerSamples = [];
    window.pickerObserver = new MutationObserver(() => {
      const dialog = [...document.querySelectorAll('[role=dialog]')]
        .find(node => node.textContent.includes('Add to Existing Playlist'));
      window.pickerSamples.push(dialog?.textContent ?? '');
    });
    window.pickerObserver.observe(document.body, { childList: true, subtree: true, characterData: true });
  });
  await target.click();
  await expectCondition(() => Boolean(activeWrite), 'first write started');
  assert.equal(await others.count(), 2, 'existing playlist choices disappeared during the pending add');
  await page.waitForTimeout(150);
  assert.equal(await others.count(), 2);
  assert.ok((await page.evaluate(() => window.pickerSamples)).every(sample =>
    sample.includes('Weekend lineup') && sample.includes('News lineup')));
  await page.evaluate(() => window.pickerObserver.disconnect());
  assert.equal(await page.evaluate(() => scrollY), scroll);
  activeWrite();
  activeWrite = null;
  await page.getByText('Added 1 channel to Main lineup', { exact: true }).waitFor();
  await picker.waitFor({ state: 'hidden' });
  staleRead();
  assert.ok(await catalogFeed(10).isChecked());

  await catalogFeed(11).check();
  await catalogFeed(12).check();
  await add.click();
  assert.match(await target.innerText(), /2 channels/);
  rejectWrite = true;
  await target.click();
  await expectCondition(() => Boolean(activeWrite), 'failed write started');
  assert.equal(await others.count(), 2);
  activeWrite();
  activeWrite = null;
  await page.getByText('Write temporarily unavailable', { exact: true }).waitFor();
  assert.match(await target.innerText(), /2 channels/);
  assert.ok(await catalogFeed(12).isChecked());
  rejectWrite = false;
  await target.click();
  await expectCondition(() => Boolean(activeWrite), 'bulk retry started');
  activeWrite();
  await page.getByText('Added 2 channels to Main lineup', { exact: true }).waitFor();
  await picker.waitFor({ state: 'hidden' });
  assert.equal(writeCount, 3);
  await page.getByRole('button', { name: 'My Playlists', exact: true }).first().click();
  await page.getByRole('button', { name: 'Weekend lineup', exact: true }).waitFor();
  await page.getByRole('button', { name: 'News lineup', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Main lineup', exact: true }).click();
  await page.getByText('Channel 12', { exact: true }).first().waitFor();
  await page.reload();
  await page.getByRole('heading', { name: 'Main lineup', exact: true }).waitFor();
  for (const index of [0, 10, 11, 12]) await page.getByText(`Channel ${index}`, { exact: true }).first().waitFor();
  assert.deepEqual(playlists.map(playlist => playlist.items.length), [4, 2, 1]);
  await page.getByRole('button', { name: 'Canada', exact: true }).waitFor();
  const folder = name => page.getByRole('button', { name, exact: true });
  const enterFolderName = async name => {
    await page.getByRole('textbox', { name: 'Folder name' }).fill(name);
    await page.getByRole('button', { name: 'Save folder' }).click();
    await folder(name).waitFor();
  };
  await folder('New folder').click();
  await enterFolderName('Favorites');
  await page.getByRole('button', { name: 'Create subfolder in Favorites' }).click();
  await enterFolderName('Weekend');
  await page.getByRole('button', { name: 'Rename Weekend' }).click();
  await enterFolderName('Tonight');

  await page.setViewportSize({ width: 430, height: 850 });
  for (const index of [10, 12]) {
    await page.getByRole('checkbox', { name: `Select Channel ${index}`, exact: true }).check();
  }
  await page.getByRole('button', { name: 'Move to Folder', exact: true }).click();
  const movement = page.getByRole('dialog', { name: 'Move to Folder' });
  await movement.getByRole('combobox', { name: 'Organization' }).selectOption({ label: 'Favorites | Tonight' });
  await movement.getByRole('button', { name: 'Move channels' }).click();
  await movement.waitFor({ state: 'hidden' });
  await page.setViewportSize({ width: 1440, height: 800 });
  const nested = playlists[0].folders.find(entry => entry.name === 'Tonight');
  assert.equal(playlists[0].items.filter(entry => entry.folderId === nested.id).length, 2);
  await folder('Favorites').click();
  assert.equal(await page.getByRole('checkbox', { name: 'Select Channel 12', exact: true }).count(), 0);
  await folder('Favorites').click();
  const row = index => page.getByRole('row').filter({ has: page.getByRole('checkbox', { name: `Select Channel ${index}`, exact: true }) });
  await row(11).dragTo(folder('Tonight'));
  await expectCondition(() => playlists[0].items.filter(entry => entry.folderId === nested.id).length === 3, 'drag moved channel into folder');
  await page.reload();
  await folder('Tonight').waitFor();
  await page.getByRole('button', { name: 'Delete folder Tonight' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete folder', exact: true }).click();
  await folder('Tonight').waitFor({ state: 'hidden' });
  assert.equal(playlists[0].items.filter(entry => entry.folderId === nested.parentId).length, 3);
  assert.deepEqual(playlists.map(playlist => playlist.items.length), [4, 2, 1]);
  assert.deepEqual(errors, []);
  console.log('Chromium passed playlist refresh, country grouping, folder creation, renaming, bulk moves, drag-and-drop, reload, and deletion');
} finally {
  await browser?.close();
  server.close();
}

async function expectCondition(condition, description) {
  const end = Date.now() + 12000;
  while (!condition() && Date.now() < end) await new Promise(resolve => setTimeout(resolve, 25));
  assert.ok(condition(), description);
}
