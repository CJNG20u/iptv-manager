import type { VerifiedAdditionPreview } from '../types/iptv';

/** Selection helpers keep IDs stable while pages and filters change. */
export function toggleSelection(selected: ReadonlySet<string>, channelId: string): Set<string> {
  const next = new Set(selected);
  if (next.has(channelId)) next.delete(channelId);
  else next.add(channelId);
  return next;
}

export function mergeSelection(selected: ReadonlySet<string>, channelIds: readonly string[]): Set<string> {
  const next = new Set(selected);
  for (const channelId of channelIds) next.add(channelId);
  return next;
}

export function removeSelection(selected: ReadonlySet<string>, channelIds: readonly string[]): Set<string> {
  const next = new Set(selected);
  for (const channelId of channelIds) next.delete(channelId);
  return next;
}

export function pageSelectionCount(selected: ReadonlySet<string>, pageIds: readonly string[]): number {
  return pageIds.reduce((count, channelId) => count + (selected.has(channelId) ? 1 : 0), 0);
}

export function previewWarnings(preview: VerifiedAdditionPreview | null) {
  if (!preview) return [] as string[];
  const warnings: string[] = [];
  const unavailable = preview.unavailableNew;
  const untested = preview.untestedNew;
  const unverified = preview.unverifiedNew;
  if (unavailable) warnings.push(`${unavailable} new channel${unavailable === 1 ? ' has' : 's have'} an unavailable selected stream.`);
  if (untested) warnings.push(`${untested} new channel${untested === 1 ? ' has' : 's have'} an untested selected stream.`);
  if (unverified) warnings.push(`${unverified} new channel${unverified === 1 ? ' has' : 's have'} a stream that is not verified.`);
  return warnings;
}

export function previewIsAddable(preview: VerifiedAdditionPreview | null): boolean {
  return Boolean(preview && preview.newCount > 0);
}
