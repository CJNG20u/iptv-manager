import assert from 'node:assert/strict';
import test from 'node:test';
import type { Channel, Playlist } from '../src/types/iptv.ts';
import { assignmentForPlaylist, movePlaylistItems, organizeByCountry, playlistRows, removeFolder,
  reorderFolder } from '../src/services/playlistFolders.ts';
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
