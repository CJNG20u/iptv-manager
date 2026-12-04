import type { PageId } from '../types/iptv';

export const PAGE_NAVIGATION: ReadonlyArray<{ id: PageId; label: string }> = [
  { id: 'dashboard', label: 'Dashboard' },
  { id: 'discover', label: 'Discover Channels' },
  { id: 'playlists', label: 'My Playlists' },
  { id: 'epg', label: 'EPG Manager' },
  { id: 'deployments', label: 'Deployments' },
  { id: 'logs', label: 'Activity Logs' },
  { id: 'settings', label: 'Settings' },
];

export const PAGE_TITLES = Object.fromEntries(
  PAGE_NAVIGATION.map(item => [item.id, item.label]),
) as Record<PageId, string>;

const PAGE_IDS = new Set<string>(PAGE_NAVIGATION.map(item => item.id));

export function pageFromHash(hash: string): PageId | null {
  const match = /^#\/?([a-z]+)$/.exec(hash);
  return match && PAGE_IDS.has(match[1]) ? match[1] as PageId : null;
}

export function hashForPage(page: PageId) {
  return `#/${page}`;
}
