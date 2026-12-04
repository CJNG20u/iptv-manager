import type { Channel, Playlist, PlaylistEpgCoverage } from '../types/iptv';
import { resolvePlaylistItemEpgConfig } from './smartEpgMatcher';

export function triggerFileDownload(filename: string, content: string, mimeType = 'text/plain;charset=utf-8') {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function computePlaylistStats(playlist: Playlist, channelMap: Record<string, Channel>,
                                     coverage: PlaylistEpgCoverage[] = []) {
  const pairs = playlist.items
    .map((i) => ({ item: i, ch: channelMap[i.channelId] }))
    .filter((x) => Boolean(x.ch) && x.item.enabled !== false);

  const total = pairs.length;
  const countries = Array.from(new Set(pairs.map((x) => x.ch.countryCode)));
  const categories = Array.from(new Set(pairs.map((x) => x.ch.category)));

  let verifiedEpg = 0;
  let partialEpg = 0;
  let uncertainEpg = 0;
  let missingEpg = 0;

  const byItem = new Map(coverage.filter(entry => entry.playlistId === playlist.id)
    .map(entry => [entry.itemId, entry.status]));
  for (const { item, ch } of pairs) {
    const cfg = resolvePlaylistItemEpgConfig(ch, item);
    const status = byItem.get(item.itemId) ?? (!item.epgOverride && !ch.epgOverride ? ch.epgStatus : undefined);
    if (status === 'verified') verifiedEpg++;
    else if (status === 'partial') partialEpg++;
    else if (status === 'potential' || !status && cfg.providerId && !cfg.removed) uncertainEpg++;
    else missingEpg++;
  }

  const workingStreams = pairs.filter((x) => x.ch.streamStatus === 'verified').length;
  const unavailableStreams = pairs.filter((x) => x.ch.streamStatus === 'unavailable').length;
  const epgCoveragePct =
    total === 0 ? 0 : Math.round((verifiedEpg / total) * 100);

  // Duplicate detection
  const counts: Record<string, number> = {};
  const duplicates: string[] = [];
  for (const item of playlist.items) {
    counts[item.channelId] = (counts[item.channelId] || 0) + 1;
    if (counts[item.channelId] === 2) {
      duplicates.push(item.channelId);
    }
  }

  return {
    total,
    countries,
    categories,
    verifiedEpg,
    partialEpg,
    uncertainEpg,
    missingEpg,
    workingStreams,
    unavailableStreams,
    epgCoveragePct,
    duplicates,
  };
}

export function slugify(input: string): string {
  return input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'my-playlist';
}
