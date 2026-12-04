import assert from 'node:assert/strict';
import test from 'node:test';
import type { Channel, Playlist } from '../src/types/iptv.ts';
import { assignmentForPlaylist, movePlaylistItems, organizationPreviewRows, organizeByCountry, playlistRows,
  removeFolder, reorderFolder } from '../src/services/playlistFolders.ts';
import { buildDeploymentUrls } from '../src/services/deploymentUrls.ts';

const items = [
  { itemId: 'a', channelId: 'east', order: 0 },
  { itemId: 'b', channelId: 'west', order: 1, customGroup: 'Original favorites' },
  { itemId: 'c', channelId: 'east', order: 2 },
];
const playlist = { id: 'playlist', items, folders: [
  { id: 'favorites', name: 'Favorites', parentId: null },
  { id: 'news', name: 'News', parentId: 'favorites' },
  { id: 'later', name: 'Later', parentId: null },
] } as Playlist;

test('country organization uses feed metadata and preserves existing custom groups', () => {
  const channel = { id: 'east', countryCode: 'US', language: 'Spanish', category: 'Movies',
    feed: { countryCode: 'CA', countryName: 'Canada' } } as Channel;
  const original = playlistRows(playlist, { east: channel }, [], new Set());
  assert.ok(original.some(row => row.kind === 'group' && row.depth === 0 && row.group.label === 'Movies'));
  const organized = organizeByCountry(playlist);
  assert.equal(organized.items[1], playlist.items[1]);
  const rows = playlistRows(organized, { east: channel }, [], new Set());
  assert.ok(rows.some(row => row.kind === 'group' && row.depth === 0 && row.group.label === 'Canada'));
  assert.ok(rows.some(row => row.kind === 'group' && row.depth === 1 && row.group.label === 'Movies'));
  assert.ok(rows.some(row => row.kind === 'group' && row.group.label === 'Original favorites'));
});

test('hierarchical country/category mode is dynamic, sorted and includes every country', () => {
  const channels: Record<string, Channel> = {
    usAlpha: { id: 'usAlpha', name: 'Alpha News', category: 'News', countryCode: 'US',
      feed: { countryCode: 'US', countryName: 'United States' } } as Channel,
    usBeta: { id: 'usBeta', name: 'Beta Kids', category: 'Kids', countryCode: 'US',
      feed: { countryCode: 'US', countryName: 'United States' } } as Channel,
    mxNews: { id: 'mxNews', name: 'Azteca News', category: 'News', countryCode: 'MX',
      feed: { countryCode: 'MX', countryName: 'Mexico' } } as Channel,
    arComedy: { id: 'arComedy', name: 'Argentina Comedy', category: 'Comedy', countryCode: 'AR',
      feed: { countryCode: 'AR', countryName: 'Argentina' } } as Channel,
  };
  const hierarchical = {
    ...playlist,
    folders: [],
    organizationMode: 'country_category_hierarchy',
    items: [
      { itemId: 'usBeta', channelId: 'usBeta', order: 0 },
      { itemId: 'mxNews', channelId: 'mxNews', order: 1 },
      { itemId: 'usAlpha', channelId: 'usAlpha', order: 2 },
      { itemId: 'arComedy', channelId: 'arComedy', order: 3 },
    ],
  } as Playlist;
  const rows = playlistRows(hierarchical, channels, [], new Set());
  const groups = rows.filter(row => row.kind === 'group').map(row => `${row.depth}:${row.group.label}`);
  assert.deepEqual(groups, [
    '0:Argentina', '1:Comedy', '0:Mexico', '1:News', '0:United States', '1:Kids', '1:News',
  ]);
  const usNews = rows.filter(row => row.kind === 'item' && row.group.label === 'News')
    .map(row => row.kind === 'item' ? row.item.channelId : '');
  assert.deepEqual(usNews, ['mxNews', 'usAlpha']);
  const preview = organizationPreviewRows(hierarchical, channels, []);
  assert.equal(preview.total, 4);
  assert.deepEqual(preview.rows.filter(row => row.depth === 0).map(row => [row.label, row.count]), [
    ['Argentina', 1], ['Mexico', 1], ['United States', 2],
  ]);

  const byCountry = playlistRows({ ...hierarchical, organizationMode: 'country' }, channels, [], new Set());
  assert.deepEqual(byCountry.filter(row => row.kind === 'group').map(row => row.group.label),
    ['Argentina', 'Mexico', 'United States']);
  const byCategory = playlistRows({ ...hierarchical, organizationMode: 'category' }, channels, [], new Set());
  assert.deepEqual(byCategory.filter(row => row.kind === 'group').map(row => row.group.label),
    ['Comedy', 'Kids', 'News']);
});

test('bulk moves keep item identity and folder deletion moves all descendants safely', () => {
  const moved = movePlaylistItems(items, new Set(['a', 'c']), { organization: 'folder', folderId: 'news' });
  assert.deepEqual(moved.map(item => item.itemId), ['b', 'a', 'c']);
  assert.equal(moved[0], items[1]);
  const childDeleted = removeFolder({ ...playlist, items: moved }, 'news');
  assert.deepEqual(childDeleted.items.map(item => item.folderId), [undefined, 'favorites', 'favorites']);
  const rootDeleted = removeFolder({ ...playlist, items: moved }, 'favorites');
  assert.deepEqual(rootDeleted.items.map(item => item.organization), [undefined, 'ungrouped', 'ungrouped']);
  assert.deepEqual(rootDeleted.items.map(item => item.channelId), ['west', 'east', 'east']);
  assert.deepEqual(reorderFolder(playlist.folders!, 'favorites', 1).map(folder => folder.id), ['later', 'news', 'favorites']);
  assert.equal(playlistRows({ ...playlist, items: moved }, {}, [], new Set(['folder:favorites']))
    .some(row => row.kind === 'item' && row.item.itemId === 'a'), false);
  assert.equal(assignmentForPlaylist({ organization: 'folder', folderId: '["playlist","news"]' }, 'other'), null);
});

test('all deployment URLs are rooted at the registered artifact route', () => {
  assert.deepEqual(buildDeploymentUrls('https://example.org/old/settings/?q=1', 'main', true, 'x & y'), {
    m3u: 'https://example.org/playlists/main/playlist.m3u?token=x%20%26%20y',
    xmltv: 'https://example.org/playlists/main/guide.xml?token=x%20%26%20y',
    xmltvGz: 'https://example.org/playlists/main/guide.xml.gz?token=x%20%26%20y',
    health: 'https://example.org/playlists/main/health.json?token=x%20%26%20y',
  });
  assert.equal(buildDeploymentUrls('', 'main', false, 'secret', 'http://localhost:8080').m3u,
    'http://localhost:8080/playlists/main/playlist.m3u');
});
