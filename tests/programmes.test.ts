import test from 'node:test';
import assert from 'node:assert/strict';
import { getChannelCurrentAndNext, getCurrentAndNextProgramme } from '../src/services/programmes.ts';
import type { Channel, EpgProgramme } from '../src/types/iptv.ts';

const now = Date.parse('2026-12-04T12:00:00Z');

function programme(id: string, title: string, start: string, end: string): EpgProgramme {
  return {
    id,
    channelId: 'Example.us@East',
    title,
    description: '',
    category: '',
    startTime: start,
    endTime: end,
    durationMin: (Date.parse(end) - Date.parse(start)) / 60000,
    providerName: 'provider',
  };
}

test('selects the current and next programme from a full timeline', () => {
  const timeline = [
    programme('a', 'Earlier', '2026-12-04T10:00:00Z', '2026-12-04T11:00:00Z'),
    programme('b', 'Now', '2026-12-04T11:30:00Z', '2026-12-04T12:30:00Z'),
    programme('c', 'Next', '2026-12-04T12:30:00Z', '2026-12-04T13:00:00Z'),
  ];
  const result = getCurrentAndNextProgramme(timeline, now);
  assert.equal(result.current?.title, 'Now');
  assert.equal(result.next?.title, 'Next');
  assert.ok(result.progressPct > 0 && result.progressPct < 100);
});

test('reports a verified future-only schedule without inventing a current programme', () => {
  const timeline = [
    programme('later', 'Later show', '2026-12-04T14:00:00Z', '2026-12-04T15:00:00Z'),
  ];
  const result = getCurrentAndNextProgramme(timeline, now);
  assert.equal(result.current, null);
  assert.equal(result.next?.title, 'Later show');
});

test('uses the catalog current/upcoming summary when a full timeline is absent', () => {
  const channel = {
    currentProgramme: programme('now', 'Catalog now', '2026-12-04T11:45:00Z', '2026-12-04T12:15:00Z'),
    upcomingProgramme: programme('next', 'Catalog next', '2026-12-04T12:15:00Z', '2026-12-04T13:00:00Z'),
  } as unknown as Channel;
  const result = getChannelCurrentAndNext(channel, [], now);
  assert.equal(result.current?.title, 'Catalog now');
  assert.equal(result.next?.title, 'Catalog next');
});

test('a future-only catalog summary remains labelled as upcoming', () => {
  const channel = {
    currentProgramme: null,
    upcomingProgramme: programme('next', 'Future only', '2026-12-04T14:00:00Z', '2026-12-04T15:00:00Z'),
  } as unknown as Channel;
  const result = getChannelCurrentAndNext(channel, undefined, now);
  assert.equal(result.current, null);
  assert.equal(result.next?.title, 'Future only');
});
