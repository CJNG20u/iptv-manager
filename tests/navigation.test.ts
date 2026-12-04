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

import { hashForPage, pageFromHash } from '../src/services/navigation.ts';

test('PWA deep links map to valid pages and invalid hashes fall back safely', () => {
  assert.equal(pageFromHash('#/dashboard'), 'dashboard');
  assert.equal(pageFromHash('#/playlists'), 'playlists');
  assert.equal(pageFromHash('#/deployments'), 'deployments');
  assert.equal(pageFromHash('#/not-a-page'), null);
  assert.equal(pageFromHash(''), null);
  assert.equal(hashForPage('settings'), '#/settings');
});
