import assert from 'node:assert/strict';
import test from 'node:test';
import type { PlaylistEpgCoverage } from '../src/types/iptv.ts';
import { coverageStats, filterCoverage } from '../src/services/epgCoverage.ts';

test('playlist coverage counts verified entries only and respects independent overrides', () => {
  const base = { playlistId: 'one', channelId: 'same-feed', countryCode: 'US', locked: false } as const;
  const rows: PlaylistEpgCoverage[] = [
    { ...base, itemId: 'verified', status: 'verified', providerId: 'bulk:us', providerName: 'USA cache',
      lastRefresh: '2026-12-04T10:00:00Z' },
    { ...base, itemId: 'potential', status: 'potential', playlistId: 'two', locked: true, providerId: 'bulk:us' },
    { ...base, itemId: 'missing', status: 'missing', countryCode: 'MX' },
  ];
  const stats = coverageStats(rows);
  assert.deepEqual([stats.total, stats.verified, stats.potential, stats.missing, stats.percent], [3, 1, 1, 1, 33]);
  assert.deepEqual(stats.countries.get('US'), { verified: 1, total: 2 });
  assert.deepEqual(stats.countries.get('MX'), { verified: 0, total: 1 });
  assert.deepEqual(stats.providers.get('bulk:us'), { name: 'USA cache', verified: 1 });
  assert.deepEqual(filterCoverage(rows, { type: 'provider', value: 'bulk:us' }).map(row => row.itemId), ['verified']);
  assert.deepEqual(filterCoverage(rows, { type: 'status', value: 'potential' }).map(row => row.itemId), ['potential']);
  assert.deepEqual(filterCoverage(rows, { type: 'country', value: 'MX' }).map(row => row.itemId), ['missing']);
  assert.equal(stats.lastRefresh, '2026-12-04T10:00:00Z');
  assert.equal(coverageStats([]).percent, 0);
});
