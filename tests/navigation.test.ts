import assert from 'node:assert/strict';
import test from 'node:test';
import { PAGE_NAVIGATION, PAGE_TITLES } from '../src/services/navigation.ts';

test('all workspace navigation entries remain present and ordered', () => {
  assert.deepEqual(PAGE_NAVIGATION.map(item => item.id), [
    'dashboard', 'discover', 'playlists', 'epg', 'deployments', 'logs', 'settings',
  ]);
  assert.deepEqual(PAGE_NAVIGATION.map(item => item.label), [
    'Dashboard', 'Discover Channels', 'My Playlists', 'EPG Manager', 'Deployments', 'Activity Logs', 'Settings',
  ]);
  for (const item of PAGE_NAVIGATION) assert.equal(PAGE_TITLES[item.id], item.label);
});
