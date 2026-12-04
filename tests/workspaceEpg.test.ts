import assert from 'node:assert/strict';
import test from 'node:test';
import type { VerifiedAdditionPreview } from '../src/types/iptv.ts';
import {
  mergeSelection,
  pageSelectionCount,
  previewIsAddable,
  previewWarnings,
  removeSelection,
  toggleSelection,
} from '../src/services/workspaceEpg.ts';

test('selection survives page navigation and can span every matching page', () => {
  const firstPage = ['a', 'b', 'c'];
  const secondPage = ['d', 'e', 'f'];
  let selected = new Set<string>();
  selected = toggleSelection(selected, 'b');
  selected = mergeSelection(selected, firstPage);
  assert.deepEqual([...selected], ['b', 'a', 'c']);
  assert.equal(pageSelectionCount(selected, firstPage), 3);
  assert.equal(pageSelectionCount(selected, secondPage), 0);

  selected = mergeSelection(selected, secondPage);
  assert.equal(selected.size, 6);
  assert.equal(pageSelectionCount(selected, secondPage), 3);

  // Selecting page two again must not duplicate IDs.
  selected = mergeSelection(selected, secondPage);
  assert.equal(selected.size, 6);

  selected = removeSelection(selected, firstPage);
  assert.equal(selected.size, 3);
  assert.deepEqual([...selected], ['d', 'e', 'f']);
  assert.equal(toggleSelection(selected, 'd').has('d'), false);
});

test('playlist preview warns about unavailable and untested additions without hiding them', () => {
  const preview: VerifiedAdditionPreview = {
    selected: 5, existing: 1, repeated: 0, newCount: 3, newIds: ['b', 'c', 'd'],
    working: 3, unavailable: 1, untested: 1, unverified: 0,
    workingNew: 1, unavailableNew: 1, untestedNew: 1, unverifiedNew: 0,
    finalCount: 4, playlistUpdatedAt: '2026-12-04T12:00:00Z',
  };
  assert.equal(previewIsAddable(preview), true);
  const warnings = previewWarnings(preview);
  assert.equal(warnings.length, 2);
  assert.match(warnings[0], /unavailable/);
  assert.match(warnings[1], /untested/);
  assert.equal(previewIsAddable({ ...preview, newCount: 0, newIds: [] }), false);
  assert.equal(previewWarnings(null).length, 0);
});
