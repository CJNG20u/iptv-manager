import type {
  Channel, CountryInfo, Playlist, PlaylistAssignment, PlaylistFolder, PlaylistItem,
  PlaylistOrganizationMode,
} from '../types/iptv';

export const DEFAULT_ASSIGNMENT: PlaylistAssignment = { organization: 'country_category' };
export const AUTO_PLAYLIST_MODES: PlaylistOrganizationMode[] = [
  'country', 'category', 'country_category_hierarchy',
];

export function isAutomaticOrganization(mode?: PlaylistOrganizationMode) {
  return Boolean(mode && AUTO_PLAYLIST_MODES.includes(mode));
}

export function feedCountry(channel: Channel | undefined, countries: CountryInfo[]) {
  const feed = channel?.feed;
  const codes = [...new Set(feed?.countryCodes ?? [])];
  const code = feed?.countryCode || (codes.length === 1 ? codes[0] : '');
  if (!code) {
    const name = feed?.isInternational || codes.length > 1 ? 'International' : 'Unknown country';
    return { code: name, name };
  }
  const name = countries.find(country => country.code === code)?.name || feed?.countryName;
  return { code, name: name && !['Unknown', 'International'].includes(name) ? name : code };
}

export function folderPath(id: string, folders: PlaylistFolder[]): string {
  const byId = new Map(folders.map(folder => [folder.id, folder]));
  const names: string[] = [];
  let folder = byId.get(id);
  while (folder) {
    names.unshift(folder.name);
    byId.delete(folder.id);
    folder = folder.parentId ? byId.get(folder.parentId) : undefined;
  }
  return names.join(' | ');
}

type Group = { key: string; label: string; items: PlaylistItem[]; children: Group[]; folder?: PlaylistFolder };
export type PlaylistRow =
  | { kind: 'group'; group: Group; depth: number }
  | { kind: 'item'; item: PlaylistItem; group: Group; index: number };

function groupPath(item: PlaylistItem, channel: Channel | undefined, countries: CountryInfo[],
                    mode?: PlaylistOrganizationMode) {
  const category = channel?.category || 'General';
  const country = feedCountry(channel, countries);
  const categoryPart = { key: `category:${category}`, label: category };
  const countryPart = { key: `country:${country.code}`, label: country.name };
  if (mode && isAutomaticOrganization(mode)) {
    if (mode === 'country') return [countryPart];
    if (mode === 'category') return [categoryPart];
    return [countryPart, categoryPart];
  }
  switch (item.organization) {
    case 'country_category': return [countryPart, categoryPart];
    case 'country': return [countryPart];
    case 'ungrouped': return [{ key: 'ungrouped', label: 'Ungrouped' }];
    case 'folder': return [{ key: 'ungrouped', label: 'Ungrouped' }];
    case 'category': return [categoryPart];
    default: return [item.customGroup ? { key: `category:${item.customGroup}`, label: item.customGroup } : categoryPart];
  }
}

function channelSortName(item: PlaylistItem, channelMap: Record<string, Channel>) {
  const channel = channelMap[item.channelId];
  return (item.customName || channel?.name || item.channelId).toLocaleLowerCase();
}

function sortAutomaticGroups(root: Group, channelMap: Record<string, Channel>) {
  root.children.sort((a, b) => a.label.localeCompare(b.label));
  for (const group of root.children) {
    group.items.sort((a, b) => channelSortName(a, channelMap).localeCompare(channelSortName(b, channelMap))
      || a.channelId.localeCompare(b.channelId));
    sortAutomaticGroups(group, channelMap);
  }
}

export function playlistRows(playlist: Playlist, channelMap: Record<string, Channel>, countries: CountryInfo[],
                             collapsed: Set<string>, visible?: Set<string>): PlaylistRow[] {
  const root: Group = { key: '', label: '', items: [], children: [] };
  const folders = playlist.folders ?? [];
  const automatic = isAutomaticOrganization(playlist.organizationMode);
  const customGroups = new Map<string, Group>();
  if (!automatic) {
    for (const folder of folders) {
      customGroups.set(folder.id, {
        key: `folder:${folder.id}`, label: folder.name, folder, items: [], children: [],
      } as Group);
    }
    for (const folder of folders) {
      const group = customGroups.get(folder.id)!;
      const parent = folder.parentId ? customGroups.get(folder.parentId) : root;
      (parent ?? root).children.push(group);
    }
  }
  const autoGroups = new Map<string, Group>();
  for (const item of [...playlist.items].sort((a, b) => a.order - b.order)) {
    if (visible && !visible.has(item.itemId)) continue;
    const custom = !automatic && item.organization === 'folder' && item.folderId
      ? customGroups.get(item.folderId) : undefined;
    if (custom) {
      custom.items.push(item);
      continue;
    }
    let parent = root;
    for (const part of groupPath(item, channelMap[item.channelId], countries, playlist.organizationMode)) {
      const key = JSON.stringify([parent.key, part.key]);
      let group = autoGroups.get(key);
      if (!group) {
        group = { ...part, key, items: [], children: [] };
        autoGroups.set(key, group);
        parent.children.push(group);
      }
      parent = group;
    }
    parent.items.push(item);
  }
  if (automatic) sortAutomaticGroups(root, channelMap);

  const rows: PlaylistRow[] = [];
  const stack = [...root.children].reverse().map(group => ({ group, depth: 0 }));
  while (stack.length) {
    const { group, depth } = stack.pop()!;
    rows.push({ kind: 'group', group, depth });
    if (collapsed.has(group.key)) continue;
    group.items.forEach((item, index) => rows.push({ kind: 'item', item, group, index }));
    for (const child of [...group.children].reverse()) stack.push({ group: child, depth: depth + 1 });
  }
  return rows;
}

function groupItemCount(group: Group): number {
  return group.items.length + group.children.reduce((total, child) => total + groupItemCount(child), 0);
}

export interface OrganizationPreviewRow {
  key: string;
  label: string;
  depth: number;
  count: number;
}

export function organizationPreviewRows(
  playlist: Playlist, channelMap: Record<string, Channel>, countries: CountryInfo[],
): { total: number; rows: OrganizationPreviewRow[] } {
  const rows = playlistRows(playlist, channelMap, countries, new Set());
  return {
    total: playlist.items.length,
    rows: rows.filter((row): row is Extract<PlaylistRow, { kind: 'group' }> => row.kind === 'group')
      .map(row => ({ key: row.group.key, label: row.group.label, depth: row.depth,
        count: groupItemCount(row.group) })),
  };
}

export function removeFolder(playlist: Playlist, id: string): Playlist {
  const folders = playlist.folders ?? [];
  const folder = folders.find(entry => entry.id === id);
  if (!folder) return playlist;
  const children = new Map<string, string[]>();
  for (const entry of folders) {
    if (entry.parentId) children.set(entry.parentId, [...(children.get(entry.parentId) ?? []), entry.id]);
  }
  const removed = new Set<string>();
  const pending = [id];
  while (pending.length) {
    const current = pending.pop()!;
    if (removed.has(current)) continue;
    removed.add(current);
    pending.push(...(children.get(current) ?? []));
  }
  return {
    ...playlist,
    folders: folders.filter(entry => !removed.has(entry.id)),
    items: playlist.items.map(item => item.organization === 'folder' && item.folderId && removed.has(item.folderId)
      ? { ...item, organization: folder.parentId ? 'folder' : 'ungrouped', folderId: folder.parentId }
      : item),
  };
}

export function organizeByCountry(playlist: Playlist): Playlist {
  return { ...playlist, items: playlist.items.map(item => !item.organization && !item.customGroup
    ? { ...item, organization: 'country_category' } : item) };
}

export function playlistPickerFolders(playlists: Playlist[]): PlaylistFolder[] {
  return playlists.flatMap(playlist => (playlist.folders ?? []).map(folder => ({
    id: JSON.stringify([playlist.id, folder.id]),
    parentId: folder.parentId ? JSON.stringify([playlist.id, folder.parentId]) : null,
    name: folder.parentId ? folder.name : `${playlist.name} / ${folder.name}`,
  })));
}

export function assignmentForPlaylist(assignment: PlaylistAssignment, playlistId: string): PlaylistAssignment | null {
  if (assignment.organization !== 'folder' || !assignment.folderId) return assignment;
  const [owner, folderId] = JSON.parse(assignment.folderId) as [string, string];
  return owner === playlistId ? { organization: 'folder', folderId } : null;
}

export function movePlaylistItems(items: PlaylistItem[], ids: Set<string>, assignment: PlaylistAssignment,
                                  beforeId?: string): PlaylistItem[] {
  const moving = items.filter(item => ids.has(item.itemId)).map(item => ({ ...item, ...assignment,
    folderId: assignment.folderId ?? null }));
  const rest = items.filter(item => !ids.has(item.itemId));
  const index = beforeId ? rest.findIndex(item => item.itemId === beforeId) : -1;
  rest.splice(index < 0 ? rest.length : index, 0, ...moving);
  return rest;
}

export function reorderFolder(folders: PlaylistFolder[], id: string, offset: number): PlaylistFolder[] {
  const index = folders.findIndex(folder => folder.id === id);
  if (index < 0) return folders;
  const siblings = folders.map((folder, position) => ({ folder, position }))
    .filter(({ folder }) => folder.parentId === folders[index].parentId);
  const target = siblings[siblings.findIndex(entry => entry.position === index) + offset];
  if (!target) return folders;
  const next = [...folders];
  [next[index], next[target.position]] = [next[target.position], next[index]];
  return next;
}
