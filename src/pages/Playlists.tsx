import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  CalendarSearch,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FolderInput,
  FolderPlus,
  Code,
  Copy,
  Download,
  Edit3,
  FileCode2,
  GripVertical,
  Lock,
  Plus,
  RefreshCw,
  Rocket,
  Search,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Tv,
  Upload,
  X,
} from 'lucide-react';
import {
  ChannelLogo,
  EpgStatusIndicator,
  MatchStatusIndicator,
  StreamStatusIndicator,
  formatRelativeTime,
} from '../components/ChannelVisuals';
import {
  PlaylistModeSelect, PlaylistOrganizationSelect, PLAYLIST_ORGANIZATION_LABELS,
} from '../components/PlaylistOrganizationSelect';
import { usePreference } from '../services/preferences';
import { DEFAULT_ASSIGNMENT, feedCountry, movePlaylistItems, organizationPreviewRows,
  playlistRows, removeFolder, reorderFolder } from '../services/playlistFolders';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { useApp } from '../context/AppContext';
import { apiClient, request } from '../services/apiClient';
import {
  computePlaylistStats,
  slugify,
  triggerFileDownload,
} from '../services/playlistSerializer';
import { resolvePlaylistItemEpgConfig } from '../services/smartEpgMatcher';
import {
  Channel, CountryInfo, EpgMatchingMode, Playlist, PlaylistAssignment, PlaylistFolder, PlaylistItem,
  PlaylistOrganizationMode,
} from '../types/iptv';

const ACCENT_SWATCHES = ['#10B981', '#3B82F6', '#F59E0B', '#EC4899', '#8B5CF6', '#14B8A6', '#EF4444'];

const OrganizationPreview: React.FC<{
  playlist: Playlist;
  channelMap: Record<string, Channel>;
  countries: CountryInfo[];
}> = ({ playlist, channelMap, countries }) => {
  const preview = useMemo(
    () => organizationPreviewRows(playlist, channelMap, countries),
    [playlist, channelMap, countries],
  );
  const withVirtualAll = useMemo(() => preview.rows.flatMap(row => {
    if (playlist.organizationMode !== 'country_category_hierarchy' || row.depth !== 0) return [row];
    return [row, { ...row, key: `${row.key}:all`, label: `All ${row.label} Channels`, depth: 1 }];
  }), [preview.rows, playlist.organizationMode]);
  const shown = withVirtualAll.slice(0, 14);
  return (
    <div className="rounded-lg border border-neutral-200 dark:border-[#2D333B] bg-neutral-50 dark:bg-[#111315] p-3 text-xs">
      <p className="flex items-center justify-between font-medium text-neutral-800 dark:text-neutral-200">
        <span>All Channels</span>
        <span className="font-mono tabular-nums">{preview.total}</span>
      </p>
      <div className="mt-2 space-y-1 text-neutral-600 dark:text-neutral-400">
        {shown.map(row => (
          <p key={row.key} className="flex items-center justify-between gap-2 font-mono tabular-nums"
            style={{ paddingLeft: `${row.depth * 12}px` }}>
            <span className="truncate">{row.label}</span>
            <span>{row.count}</span>
          </p>
        ))}
        {preview.rows.length === 0 && <p>No channels yet. The selected structure will apply as channels are added.</p>}
        {withVirtualAll.length > shown.length && (
          <p className="pt-1 text-neutral-500">+{withVirtualAll.length - shown.length} more groups</p>
        )}
      </div>
      <p className="mt-2 border-t border-neutral-200 dark:border-[#2D333B] pt-2 text-[11px] leading-relaxed text-neutral-500">
        Group titles are exported as flat M3U strings. Players that support hierarchy can split the country/category
        path into nested folders; “All Channels” and country “All” folders are virtual views and are never duplicated
        into the M3U.
      </p>
    </div>
  );
};

export const Playlists: React.FC = () => {
  const {
    channels,
    channelMap,
    epgCoverage,
    countries,
    programmesByChannel,
    playlists,
    stateReady,
    deployments,
    settings,
    selectedPlaylistId,
    setSelectedPlaylistId,
    createPlaylist,
    importPlaylist,
    updatePlaylist,
    addChannelsToPlaylist,
    syncPlaylistEpg,
    addCustomChannel,
    duplicatePlaylist,
    deletePlaylist,
    openDeployWizardForPlaylist,
    openChannelDetails,
    openSmartEpgMatcher,
    runBulkStreamValidation,
    runPlaylistSmartEpgBulkAction,
    addChannelStreamSources,
    addChannelEpgProviders,
    selectChannelStream,
    selectChannelEpgProvider,
    pushToast,
    setActivePage,
  } = useApp();

  // Directory modals
  const [creating, setCreating] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Playlist | null>(null);

  // Create form
  const [formName, setFormName] = useState('');
  const [formDesc, setFormDesc] = useState('');
  const [formSlug, setFormSlug] = useState('');
  const [formAccent, setFormAccent] = useState(ACCENT_SWATCHES[0]);
  const [formOrganization, setFormOrganization] = useState<PlaylistOrganizationMode>('country_category_hierarchy');

  // Import M3U state
  const [m3uRaw, setM3uRaw] = useState('');
  const [customName, setCustomName] = useState('');
  const [customStreamUrl, setCustomStreamUrl] = useState('');
  const [addingCustom, setAddingCustom] = useState(false);
  const [importName, setImportName] = useState('Imported M3U Playlist');

  // Editor state
  const activePlaylist = useMemo(
    () => playlists.find((p) => p.id === selectedPlaylistId) ?? null,
    [playlists, selectedPlaylistId]
  );

  const [collapsedGroups, setCollapsedGroups] = usePreference<Record<string, string[]>>('playlist-folders:collapsed', {});
  const [folderDraft, setFolderDraft] = useState<{ id?: string; name: string; parentId: string | null } | null>(null);
  const [folderToDelete, setFolderToDelete] = useState<PlaylistFolder | null>(null);
  const [savingOrganization, setSavingOrganization] = useState(false);
  const [moveTarget, setMoveTarget] = useState<Set<string> | null>(null);
  const [moveAssignment, setMoveAssignment] = useState<PlaylistAssignment>({ organization: 'ungrouped' });
  const [addAssignment, setAddAssignment] = useState(DEFAULT_ASSIGNMENT);
  const [selectedItemIds, setSelectedItemIds] = useState<Set<string>>(new Set());
  const [draggedItemId, setDraggedItemId] = useState<string | null>(null);
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [editItemDraft, setEditItemDraft] = useState<{
    customName: string;
    customGroup: string;
    customLogoText: string;
    customLogoUrl: string;
    customLogoAccent: string;
  }>({ customName: '', customGroup: '', customLogoText: '', customLogoUrl: '', customLogoAccent: '#10B981' });

  const [bulkGroupInput, setBulkGroupInput] = useState('');
  const [bulkGroupOpen, setBulkGroupOpen] = useState(false);
  const [editMetaOpen, setEditMetaOpen] = useState(false);
  const [metaDraft, setMetaDraft] = useState<{
    name: string; description: string; slug: string; coverAccent: string;
    organizationMode: PlaylistOrganizationMode;
  }>({ name: '', description: '', slug: '', coverAccent: '#10B981',
       organizationMode: 'country_category_hierarchy' });
  const [previewModalOpen, setPreviewModalOpen] = useState(false);
  const [previewTab, setPreviewTab] = useState<'m3u' | 'xmltv'>('m3u');
  const [addChannelDrawerOpen, setAddChannelDrawerOpen] = useState(false);
  const [addChannelSearch, setAddChannelSearch] = useState('');
  const [copiedPreview, setCopiedPreview] = useState(false);

  // Replacement Stream / Alternative EPG mini-modal
  const [fixModal, setFixModal] = useState<{
    mode: 'stream' | 'epg';
    channelId: string;
    loading: boolean;
    itemId?: string;
  } | null>(null);

  // Smart EPG bulk audit state inside playlist editor
  const [flaggedItemIds, setFlaggedItemIds] = useState<Set<string>>(new Set());
  const [epgAuditBanner, setEpgAuditBanner] = useState<string | null>(null);
  const [showFlaggedOnly, setShowFlaggedOnly] = useState(false);

  const handleCreatePlaylist = async (e: React.FormEvent) => {
    e.preventDefault();
    if (creating || !formName.trim()) return;
    setCreating(true);
    const pl = await createPlaylist({
      name: formName,
      description: formDesc,
      slug: formSlug || formName,
      coverAccent: formAccent,
      channelIds: [],
      organizationMode: formOrganization,
    });
    setCreating(false);
    if (!pl) return;
    setCreateOpen(false);
    setFormName('');
    setFormDesc('');
    setFormSlug('');
    setSelectedPlaylistId(pl.id);
  };

  const importInput = async (input: { starter?: boolean; url?: string; text?: string }) => {
    try {
      const pl = await importPlaylist({ name: importName, ...input });
      setImportOpen(false);
      setM3uRaw('');
      setSelectedPlaylistId(pl.id);
    } catch (error) {
      pushToast('Import failed', 'error', String(error));
    }
  };

  const handleImportM3u = (e: React.FormEvent) => {
    e.preventDefault();
    const input = m3uRaw.trim();
    void importInput(/^https?:\/\//i.test(input) ? { url: input } : { text: m3uRaw });
  };

  const handleFileUploadM3u = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportName(file.name.replace(/\.(m3u8?|txt)$/i, ''));
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') setM3uRaw(reader.result);
    };
    reader.readAsText(file);
  };

  const [preview, setPreview] = useState({ m3u: 'Loading…', xmltv: 'Loading…' });
  useEffect(() => {
    if (!previewModalOpen || !activePlaylist) return;
    const controller = new AbortController();
    request<{ m3u: string; xmltv: string }>(`/playlists/${activePlaylist.id}/preview`, 'GET', undefined, controller.signal)
      .then(result => { if (!controller.signal.aborted) setPreview(result); })
      .catch(error => { if (!controller.signal.aborted) pushToast('Preview could not be refreshed', 'error', error.message); });
    return () => controller.abort();
  }, [previewModalOpen, activePlaylist?.id, activePlaylist?.updatedAt]);

  const exportPlaylist = async (pl: Playlist, type: 'm3u' | 'xmltv') => {
    try {
      const files = await request<{ m3u: string; xmltv: string }>(`/playlists/${pl.id}/preview`);
      const isM3u = type === 'm3u';
      triggerFileDownload(isM3u ? `${pl.slug}.m3u` : `${pl.slug}-guide.xml`,
        files[type], isM3u ? 'audio/x-mpegurl' : 'application/xml');
    } catch (error) {
      pushToast('Export failed', 'error', String(error));
    }
  };
  const handleExportM3u = (pl: Playlist) => exportPlaylist(pl, 'm3u');
  const handleExportXmltv = (pl: Playlist) => exportPlaylist(pl, 'xmltv');

  // --- Playlist Editor Operations ---
  const sortedItems = useMemo(() => {
    if (!activePlaylist) return [];
    return [...activePlaylist.items].sort((a, b) => a.order - b.order);
  }, [activePlaylist]);

  const rows = useMemo(() => activePlaylist ? playlistRows(activePlaylist, channelMap, countries,
    new Set(collapsedGroups[activePlaylist.id] ?? []), showFlaggedOnly && flaggedItemIds.size ? flaggedItemIds : undefined)
    : [], [activePlaylist, channelMap, countries, collapsedGroups, showFlaggedOnly, flaggedItemIds]);

  const toggleFolder = (key: string) => {
    if (!activePlaylist) return;
    setCollapsedGroups(previous => {
      const collapsed = new Set(previous[activePlaylist.id] ?? []);
      if (collapsed.has(key)) collapsed.delete(key);
      else collapsed.add(key);
      return { ...previous, [activePlaylist.id]: [...collapsed] };
    });
  };

  const saveFolder = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!activePlaylist || !folderDraft?.name.trim() || savingOrganization) return;
    const folder: PlaylistFolder = { ...folderDraft, id: folderDraft.id ?? (crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint32Array(4)), word => word.toString(16).padStart(8, '0')).join('')), name: folderDraft.name.trim() };
    setSavingOrganization(true);
    const saved = await updatePlaylist(activePlaylist.id, playlist => {
      const folders = playlist.folders ?? [];
      return { ...playlist, folders: folderDraft.id
        ? folders.map(entry => entry.id === folder.id ? folder : entry)
        : [...folders, folder] };
    });
    setSavingOrganization(false);
    if (saved) setFolderDraft(null);
  };

  const deleteFolder = async () => {
    if (!activePlaylist || !folderToDelete || savingOrganization) return;
    setSavingOrganization(true);
    const saved = await updatePlaylist(activePlaylist.id, playlist => removeFolder(playlist, folderToDelete.id));
    setSavingOrganization(false);
    if (saved) setFolderToDelete(null);
  };

  const startMove = (ids: Set<string>) => {
    setMoveAssignment({ organization: 'ungrouped' });
    setMoveTarget(ids);
  };

  const activeStats = useMemo(
    () => (activePlaylist ? computePlaylistStats(activePlaylist, channelMap, epgCoverage) : null),
    [activePlaylist, channelMap, epgCoverage]
  );

  const editItems = (edit: (items: PlaylistItem[]) => PlaylistItem[]) => {
    if (!activePlaylist) return Promise.resolve(false);
    return updatePlaylist(activePlaylist.id, playlist => ({
      ...playlist,
      items: edit([...playlist.items].sort((a, b) => a.order - b.order)),
    }));
  };

  const moveRelative = (itemId: string, targetId: string) => editItems(items => {
    const from = items.findIndex(item => item.itemId === itemId);
    const to = items.findIndex(item => item.itemId === targetId);
    if (from >= 0 && to >= 0) items.splice(to, 0, ...items.splice(from, 1));
    return items;
  });

  const dropInFolder = (folderId: string, beforeId?: string) => {
    const id = draggedItemId;
    setDraggedItemId(null);
    if (!id || id === beforeId) return;
    void editItems(items => movePlaylistItems(items, new Set([id]), { organization: 'folder', folderId }, beforeId));
  };

  const handleDropOnItem = (targetItemId: string, targetGroup: typeof rows[number]['group']) => {
    const movedId = draggedItemId;
    const moved = rows.find(row => row.kind === 'item' && row.item.itemId === movedId);
    if (movedId && moved && movedId !== targetItemId) {
      if (moved.group.key === targetGroup.key) void moveRelative(movedId, targetItemId);
      else if (targetGroup.folder) dropInFolder(targetGroup.folder.id, targetItemId);
      else if (targetGroup.key === JSON.stringify(['', 'ungrouped'])) {
        void editItems(items => movePlaylistItems(items, new Set([movedId]), { organization: 'ungrouped' }, targetItemId));
      }
    }
    setDraggedItemId(null);
  };

  const submitMove = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!moveTarget || savingOrganization) return;
    setSavingOrganization(true);
    const saved = await editItems(items => movePlaylistItems(items, moveTarget, moveAssignment));
    setSavingOrganization(false);
    if (saved) setMoveTarget(null);
  };

  const handleSortBy = async (key: 'country' | 'category' | 'name') => {
    const saved = await editItems(items => items.sort((a, b) => {
      const ca = channelMap[a.channelId];
      const cb = channelMap[b.channelId];
      if (!ca || !cb) return 0;
      if (key === 'country') return ca.countryName.localeCompare(cb.countryName) || ca.name.localeCompare(cb.name);
      if (key === 'category') {
        const ga = a.customGroup || ca.category;
        const gb = b.customGroup || cb.category;
        return ga.localeCompare(gb) || ca.name.localeCompare(cb.name);
      }
      return (a.customName || ca.name).localeCompare(b.customName || cb.name);
    }));
    if (saved) pushToast(`Sorted playlist by ${key}`, 'info');
  };

  const handleRemoveDuplicates = async () => {
    let removed = 0;
    const saved = await editItems(items => {
      const seen = new Set<string>();
      return items.filter(item => {
        if (seen.has(item.channelId)) {
          removed++;
          return false;
        }
        seen.add(item.channelId);
        return true;
      });
    });
    if (saved) pushToast(`Removed ${removed} duplicate channel${removed === 1 ? '' : 's'}`, 'success');
  };

  const handleRemoveSelected = async () => {
    if (!selectedItemIds.size) return;
    const saved = await editItems(items => items.filter(item => !selectedItemIds.has(item.itemId)));
    if (saved) setSelectedItemIds(previous => new Set([...previous].filter(id => !selectedItemIds.has(id))));
  };

  const handleApplyBulkGroup = async () => {
    const customGroup = bulkGroupInput.trim();
    if (!customGroup) return;
    const saved = await editItems(items => items.map(item =>
      selectedItemIds.has(item.itemId) ? { ...item, customGroup, organization: undefined, folderId: null } : item,
    ));
    if (!saved) return;
    setBulkGroupOpen(false);
    setBulkGroupInput('');
    pushToast(`Updated custom group for ${selectedItemIds.size} channels`, 'success');
  };

  const openInlineEdit = (item: PlaylistItem) => {
    const ch = channelMap[item.channelId];
    setEditingItemId(item.itemId);
    setEditItemDraft({
      customName: item.customName ?? ch?.name ?? '',
      customGroup: item.organization ? '' : item.customGroup ?? '',
      customLogoText: item.customLogoText ?? ch?.logoText ?? '',
      customLogoUrl: item.customLogoUrl ?? '',
      customLogoAccent: item.customLogoAccent ?? ch?.logoAccent ?? '#10B981',
    });
  };

  const saveInlineEdit = async (itemId: string) => {
    if (!activePlaylist) return;
    if (editItemDraft.customLogoUrl.trim() && !/^https?:\/\//i.test(editItemDraft.customLogoUrl.trim())) {
      pushToast('Enter an HTTP or HTTPS logo URL', 'error');
      return;
    }
    const saved = await editItems(items => items.map((i) =>
      i.itemId === itemId
        ? {
            ...i,
            customName: editItemDraft.customName.trim() || undefined,
            ...(editItemDraft.customGroup.trim() !== (i.organization ? '' : i.customGroup ?? '') && {
              customGroup: editItemDraft.customGroup.trim() || undefined, organization: undefined, folderId: null,
            }),
            customLogoText: editItemDraft.customLogoText.trim().slice(0, 5) || undefined,
            customLogoAccent: editItemDraft.customLogoAccent,
            customLogoUrl: editItemDraft.customLogoUrl.trim() || undefined,
          }
        : i
    ));
    if (!saved) return;
    setEditingItemId(null);
    pushToast('Channel customization saved', 'success');
  };

  const handleOpenFixModal = async (mode: 'stream' | 'epg', channelId: string, itemId?: string) => {
    const ch = channelMap[channelId];
    if (!ch) return;
    setFixModal({ mode, channelId, itemId, loading: true });
    try {
      if (mode === 'stream') addChannelStreamSources(channelId, await apiClient.findReplacementStreams(ch), false);
      else {
        const providers = await apiClient.findAlternativeEpgProviders(ch);
        if (providers.length) addChannelEpgProviders(channelId, providers, false);
      }
    } catch (error) {
      pushToast('Replacement lookup failed', 'error', String(error));
    } finally {
      setFixModal({ mode, channelId, itemId, loading: false });
    }
  };

  const handleSetPlaylistMatchingMode = (mode?: EpgMatchingMode) => {
    if (!activePlaylist) return;
    updatePlaylist(activePlaylist.id, (pl) => ({ ...pl, epgMatchingMode: mode }));
    pushToast(
      mode
        ? `Playlist EPG matching mode set to ${mode.replace('_', ' ')}`
        : 'Playlist reset to global EPG matching mode',
      'info'
    );
  };

  const handleSmartBulkAction = (
    action: 'find_missing' | 'validate_existing' | 'approve_exact' | 'identify_incorrect'
  ) => {
    if (!activePlaylist) return;
    const res = runPlaylistSmartEpgBulkAction(activePlaylist.id, action);
    setFlaggedItemIds(new Set(res.flaggedItemIds));
    setEpgAuditBanner(res.summary);
    if (res.flaggedItemIds.length === 0) {
      setShowFlaggedOnly(false);
    }
  };

  const handleReviewUncertainMatches = () => {
    if (!activePlaylist) return;
    const uncertainItems = sortedItems.filter((item) => {
      const ch = channelMap[item.channelId];
      if (!ch) return false;
      const cfg = resolvePlaylistItemEpgConfig(ch, item);
      return (
        !cfg.approved ||
        cfg.removed ||
        !cfg.scheduleAvailable ||
        cfg.matchStatus === 'possible_match' ||
        cfg.matchStatus === 'regional_mismatch' ||
        cfg.matchStatus === 'country_mismatch' ||
        cfg.matchStatus === 'timezone_mismatch' ||
        cfg.matchStatus === 'unverified_source' ||
        cfg.matchStatus === 'missing_schedule'
      );
    });

    if (uncertainItems.length === 0) {
      setFlaggedItemIds(new Set());
      setShowFlaggedOnly(false);
      setEpgAuditBanner('All channels in this playlist have approved verified EPG mappings.');
      pushToast('No uncertain EPG matches found in this playlist', 'success');
      return;
    }

    setFlaggedItemIds(new Set(uncertainItems.map((i) => i.itemId)));
    setShowFlaggedOnly(true);
    setEpgAuditBanner(
      `${uncertainItems.length} channel${uncertainItems.length === 1 ? '' : 's'} require review or have uncertain/missing EPG.`
    );
    const first = uncertainItems[0];
    openSmartEpgMatcher({
      channelId: first.channelId,
      playlistId: activePlaylist.id,
      itemId: first.itemId,
    });
  };

  // ==================== PLAYLIST EDITOR VIEW ====================
  if (activePlaylist && activeStats) {
    const linkedDeployment = deployments.find((d) => d.playlistId === activePlaylist.id);
    const allSelected =
      sortedItems.length > 0 && sortedItems.every((i) => selectedItemIds.has(i.itemId));

    const addableChannels = channels.filter((c) => {
      const q = addChannelSearch.trim().toLowerCase();
      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        c.countryName.toLowerCase().includes(q) ||
        c.category.toLowerCase().includes(q)
      );
    });

    const m3uOutput = preview.m3u;
    const xmltvOutput = preview.xmltv;

    return (
      <div className="space-y-6">
        {/* Back + Header */}
        <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
          <div>
            <button
              onClick={() => {
                setSelectedPlaylistId(null);
                setSelectedItemIds(new Set());
                setFlaggedItemIds(new Set());
                setEpgAuditBanner(null);
                setShowFlaggedOnly(false);
              }}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-neutral-500 hover:text-neutral-900 dark:hover:text-neutral-100 mb-2"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Back to My Playlists</span>
            </button>

            <div className="flex items-center gap-3">
              <span
                className="w-3.5 h-3.5 rounded-sm shrink-0"
                style={{ backgroundColor: activePlaylist.coverAccent }}
              />
              <h1 className="text-2xl font-display font-bold text-neutral-900 dark:text-neutral-100">
                {activePlaylist.name}
              </h1>
              <button
                onClick={() => {
                  setMetaDraft({
                    name: activePlaylist.name,
                    description: activePlaylist.description,
                    slug: activePlaylist.slug,
                    coverAccent: activePlaylist.coverAccent,
                    organizationMode: activePlaylist.organizationMode ?? 'custom',
                  });
                  setEditMetaOpen(true);
                }}
                className="p-1.5 rounded-lg text-neutral-500 hover:text-neutral-900 dark:hover:text-neutral-100 hover:bg-neutral-100 dark:hover:bg-[#232830]"
                title="Edit playlist details"
              >
                <Edit3 className="w-4 h-4" />
              </button>
            </div>
            <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">
              {activePlaylist.description || 'No description provided.'}
            </p>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-2 text-xs text-neutral-500 dark:text-neutral-400 font-mono">
              <span>/{activePlaylist.slug}</span>
              <span>·</span>
              <span>Updated {formatRelativeTime(activePlaylist.updatedAt)}</span>
              <span>·</span>
              <span>{PLAYLIST_ORGANIZATION_LABELS[activePlaylist.organizationMode ?? 'custom']}</span>
              {linkedDeployment && (
                <>
                  <span>·</span>
                  <span className="text-emerald-600 dark:text-emerald-400">
                    Deployed (URLs stay permanent on edit)
                  </span>
                </>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => { setAddAssignment(DEFAULT_ASSIGNMENT); setAddChannelDrawerOpen(true); }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-neutral-200 dark:border-[#2D333B] bg-white dark:bg-[#171A1D] text-neutral-700 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-[#1F242A] whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Channels</span>
            </button>
            <button
              onClick={() => { setPreview({ m3u: 'Loading…', xmltv: 'Loading…' }); setPreviewModalOpen(true); }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-neutral-200 dark:border-[#2D333B] bg-white dark:bg-[#171A1D] text-neutral-700 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-[#1F242A] whitespace-nowrap"
            >
              <Code className="w-3.5 h-3.5" />
              <span>Preview M3U / XMLTV</span>
            </button>
            <button
              onClick={() => void syncPlaylistEpg(activePlaylist.id)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-neutral-200 dark:border-[#2D333B] bg-white dark:bg-[#171A1D] text-neutral-700 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-[#1F242A] whitespace-nowrap"
              title="Refresh verified EPG schedules and the published guide without changing playlist membership"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Sync EPG</span>
            </button>
            <button
              onClick={() => handleExportM3u(activePlaylist)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-neutral-200 dark:border-[#2D333B] bg-white dark:bg-[#171A1D] text-neutral-700 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-[#1F242A] whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export M3U</span>
            </button>
            <button
              onClick={() => openDeployWizardForPlaylist(activePlaylist.id)}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white whitespace-nowrap"
            >
              <Rocket className="w-3.5 h-3.5" />
              <span>{linkedDeployment ? 'Manage Deployment' : 'Deploy Playlist'}</span>
            </button>
          </div>
        </div>

        {/* Live Coverage & Health Strip */}
        <div className="rounded-xl bg-white dark:bg-[#171A1D] border border-neutral-200 dark:border-[#242930] p-5 space-y-5">
          <div className="grid grid-cols-1 md:grid-cols-12 gap-5 items-center">
            <div className="md:col-span-5">
              <div className="flex items-center justify-between text-xs mb-1.5">
                <span className="font-medium text-neutral-700 dark:text-neutral-300">
                  Live EPG Coverage
                </span>
                <span className="font-mono tabular-nums font-bold text-emerald-600 dark:text-emerald-400">
                  {activeStats.epgCoveragePct}%
                </span>
              </div>
              <div className="h-2 w-full rounded-full bg-neutral-200 dark:bg-[#272C33] overflow-hidden">
                <div
                  className="h-full bg-emerald-500 transition-all duration-300"
                  style={{ width: `${activeStats.epgCoveragePct}%` }}
                />
              </div>
              <p className="mt-1.5 text-xs text-neutral-500 dark:text-neutral-400 tabular-nums">
                {activeStats.verifiedEpg} verified · {activeStats.partialEpg} partial ·{' '}
                {activeStats.uncertainEpg} uncertain · {activeStats.missingEpg} missing
              </p>
            </div>

            <div className="md:col-span-4 flex items-center gap-6 text-xs tabular-nums">
              <div>
                <p className="text-neutral-500 dark:text-neutral-400">Channels</p>
                <p className="mt-0.5 text-lg font-mono font-bold text-neutral-900 dark:text-neutral-100">
                  {activeStats.total}
                </p>
              </div>
              <div>
                <p className="text-neutral-500 dark:text-neutral-400">Working Streams</p>
                <p className="mt-0.5 text-lg font-mono font-bold text-emerald-600 dark:text-emerald-400">
                  {activeStats.workingStreams}/{activeStats.total}
                </p>
              </div>
              <div>
                <p className="text-neutral-500 dark:text-neutral-400">Countries</p>
                <p className="mt-0.5 text-lg font-mono font-bold text-neutral-900 dark:text-neutral-100">
                  {activeStats.countries.length}
                </p>
              </div>
            </div>

            <div className="md:col-span-3 flex flex-wrap md:justify-end gap-2">
              <button
                onClick={() =>
                  runBulkStreamValidation(
                    activePlaylist.items.map((i) => i.channelId),
                    `Validate "${activePlaylist.name}" Streams`
                  )
                }
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-neutral-200 dark:border-[#2D333B] text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-[#232830] whitespace-nowrap"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Validate Streams</span>
              </button>
              <select
                aria-label="Playlist Smart EPG matching mode"
                value={activePlaylist.epgMatchingMode ?? 'default'}
                onChange={(e) => {
                  const val = e.target.value;
                  handleSetPlaylistMatchingMode(
                    val === 'default' ? undefined : (val as EpgMatchingMode)
                  );
                }}
                className="px-2.5 py-1.5 text-xs font-medium rounded-lg bg-neutral-50 dark:bg-[#111315] border border-neutral-200 dark:border-[#2D333B] text-neutral-700 dark:text-neutral-300"
              >
                <option value="default">
                  Mode: Global ({settings.epgMatchingMode.replace('_', ' ')})
                </option>
                <option value="automatic">Mode: Automatic (exact feeds only)</option>
                <option value="review_required">Mode: Review required</option>
                <option value="manual">Mode: Manual</option>
              </select>
            </div>
          </div>

          {/* Smart EPG Bulk Actions Toolbar */}
          <div className="pt-4 border-t border-neutral-200 dark:border-[#242930] flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-medium text-neutral-500 dark:text-neutral-400 mr-1 inline-flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-emerald-500" />
                Smart EPG Actions:
              </span>
              <button
                onClick={() => handleSmartBulkAction('find_missing')}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-neutral-200 dark:border-[#2D333B] text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-[#232830] whitespace-nowrap"
              >
                <CalendarSearch className="w-3.5 h-3.5 text-emerald-500" />
                <span>Find missing EPG</span>
              </button>
              <button
                onClick={handleReviewUncertainMatches}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-neutral-200 dark:border-[#2D333B] text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-[#232830] whitespace-nowrap"
              >
                <SlidersHorizontal className="w-3.5 h-3.5 text-sky-500" />
                <span>Review uncertain matches</span>
              </button>
              <button
                onClick={() => handleSmartBulkAction('validate_existing')}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-neutral-200 dark:border-[#2D333B] text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-[#232830] whitespace-nowrap"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Validate existing mappings</span>
              </button>
              <button
                onClick={() => handleSmartBulkAction('approve_exact')}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-lg bg-emerald-600/12 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-600/20 whitespace-nowrap"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>Approve verified exact matches</span>
              </button>
              <button
                onClick={() => handleSmartBulkAction('identify_incorrect')}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-neutral-200 dark:border-[#2D333B] text-amber-700 dark:text-amber-400 hover:bg-amber-500/10 whitespace-nowrap"
              >
                <ShieldAlert className="w-3.5 h-3.5" />
                <span>Identify potentially incorrect mappings</span>
              </button>
            </div>

            {flaggedItemIds.size > 0 && (
              <div className="flex items-center gap-2 text-xs">
                <button
                  onClick={() => setShowFlaggedOnly((v) => !v)}
                  className={`px-2.5 py-1 rounded-md border font-medium whitespace-nowrap ${
                    showFlaggedOnly
                      ? 'border-amber-500 bg-amber-500/15 text-amber-700 dark:text-amber-300'
                      : 'border-neutral-200 dark:border-[#2D333B] text-neutral-700 dark:text-neutral-300'
                  }`}
                >
                  {showFlaggedOnly
                    ? `Showing ${flaggedItemIds.size} flagged`
                    : `Filter flagged (${flaggedItemIds.size})`}
                </button>
                <button
                  onClick={() => {
                    setFlaggedItemIds(new Set());
                    setShowFlaggedOnly(false);
                    setEpgAuditBanner(null);
                  }}
                  className="text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200"
                >
                  Clear
                </button>
              </div>
            )}
          </div>

          {epgAuditBanner && (
            <div className="text-xs text-neutral-600 dark:text-neutral-300 flex items-center justify-between gap-3 pt-1">
              <span>{epgAuditBanner}</span>
            </div>
          )}
        </div>

        {/* Duplicate Warning */}
        {activeStats.duplicates.length > 0 && (
          <div className="rounded-xl bg-amber-500/10 border border-amber-500/30 p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 text-sm text-amber-800 dark:text-amber-300">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>
                Detected {activeStats.duplicates.length} duplicate channel
                {activeStats.duplicates.length > 1 ? 's' : ''} in this playlist.
              </span>
            </div>
            <button
              onClick={handleRemoveDuplicates}
              className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-amber-600 hover:bg-amber-700 text-white"
            >
              Remove Duplicates
            </button>
          </div>
        )}

        {/* Editor Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex items-center gap-2 text-xs font-medium text-neutral-700 dark:text-neutral-300 cursor-pointer mr-2">
              <input
                type="checkbox"
                checked={allSelected}
                onChange={() => {
                  if (allSelected) setSelectedItemIds(new Set());
                  else setSelectedItemIds(new Set(sortedItems.map((i) => i.itemId)));
                }}
                className="w-4 h-4 rounded accent-emerald-600"
              />
              <span>Select all</span>
            </label>

            {selectedItemIds.size > 0 && (
              <>
                <span className="text-xs font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
                  {selectedItemIds.size} selected
                </span>
                <button onClick={() => startMove(selectedItemIds)}
                  className="px-2.5 py-1 text-xs font-medium rounded-lg border border-neutral-200 dark:border-[#2D333B]">
                  Move to Folder
                </button>
                <button
                  onClick={() => setBulkGroupOpen(true)}
                  className="px-2.5 py-1 text-xs font-medium rounded-lg border border-neutral-200 dark:border-[#2D333B] text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-[#232830]"
                >
                  Assign Custom Group
                </button>
                <button
                  onClick={handleRemoveSelected}
                  className="px-2.5 py-1 text-xs font-medium rounded-lg bg-rose-600/12 text-rose-700 dark:text-rose-400 hover:bg-rose-600/20"
                >
                  Remove Selected
                </button>
              </>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <button onClick={() => setFolderDraft({ name: '', parentId: null })}
              className="px-2.5 py-1 rounded-md border border-neutral-200 dark:border-[#2D333B]">
              New folder
            </button>
            <button
              onClick={() => void updatePlaylist(
                activePlaylist.id,
                pl => ({ ...pl, organizationMode: 'country' }),
                { organizationOnly: true },
              )}
              className="px-2.5 py-1 rounded-md border border-neutral-200 dark:border-[#2D333B]">
              Organize by Country
            </button>
            <span className="text-neutral-500 dark:text-neutral-400 mr-1">Sort by:</span>
            {(['country', 'category', 'name'] as const).map((key) => (
              <button
                key={key}
                onClick={() => handleSortBy(key)}
                className="px-2.5 py-1 rounded-md border border-neutral-200 dark:border-[#2D333B] text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-[#232830] capitalize"
              >
                {key}
              </button>
            ))}
          </div>
        </div>

        {/* Channel Order Table (Drag-and-Drop enabled) */}
        {rows.length === 0 ? (
          <div className="rounded-xl bg-white dark:bg-[#171A1D] border border-neutral-200 dark:border-[#242930] p-12 text-center">
            <p className="text-base font-display font-semibold text-neutral-900 dark:text-neutral-100">
              This playlist has no channels yet
            </p>
            <p className="mt-1 text-sm text-neutral-500 dark:text-neutral-400">
              Add channels from the quick catalog drawer or head to Discover Channels.
            </p>
            <div className="mt-4 flex items-center justify-center gap-2.5">
              <button
                onClick={() => { setAddAssignment(DEFAULT_ASSIGNMENT); setAddChannelDrawerOpen(true); }}
                className="px-4 py-2 text-xs font-semibold rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white"
              >
                + Add Channels Now
              </button>
              <button
                onClick={() => setActivePage('discover')}
                className="px-4 py-2 text-xs font-medium rounded-lg border border-neutral-200 dark:border-[#2D333B] text-neutral-700 dark:text-neutral-300"
              >
                Open Discover Channels
              </button>
            </div>
          </div>
        ) : (
          <div className="rounded-xl bg-white dark:bg-[#171A1D] border border-neutral-200 dark:border-[#242930] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-neutral-200 dark:border-[#242930] bg-neutral-50/70 dark:bg-[#14171A] text-xs font-medium text-neutral-500 dark:text-neutral-400">
                    <th className="py-3 pl-4 pr-2 w-16">#</th>
                    <th className="py-3 px-3">Channel (Drag to Reorder)</th>
                    <th className="py-3 px-3">Group / Country</th>
                    <th className="py-3 px-3">Stream</th>
                    <th className="py-3 px-3">EPG Source</th>
                    <th className="py-3 pl-3 pr-4 text-right">Channel Tools</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-200 dark:divide-[#242930] text-sm">
                  {rows.map(row => {
                    if (row.kind === 'group') {
                      const { group, depth } = row;
                      const folder = group.folder;
                      const open = !collapsedGroups[activePlaylist.id]?.includes(group.key);
                      const siblings = folder ? (activePlaylist.folders ?? []).filter(entry => entry.parentId === folder.parentId) : [];
                      const position = siblings.findIndex(entry => entry.id === folder?.id);
                      return (
                        <tr key={group.key} className="bg-neutral-50 dark:bg-[#1B1F24]"
                          onDragOver={event => { if (folder) event.preventDefault(); }}
                          onDrop={event => { if (folder) { event.preventDefault(); dropInFolder(folder.id); } }}>
                          <td colSpan={6} className="py-2 pr-3" style={{ paddingInlineStart: 16 + Math.min(depth, 12) * 16 }}>
                            <div className="flex flex-wrap items-center gap-2">
                              <button aria-expanded={open} onClick={() => toggleFolder(group.key)}
                                className="inline-flex items-center gap-1.5 font-semibold text-sm py-1">
                                {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                                {group.label}
                              </button>
                              {folder && <>
                                <button aria-label={`Create subfolder in ${folder.name}`} title="New subfolder"
                                  onClick={() => setFolderDraft({ name: '', parentId: folder.id })}><FolderPlus size={15} /></button>
                                <button aria-label={`Rename ${folder.name}`} title="Rename folder"
                                  onClick={() => setFolderDraft(folder)}><Edit3 size={15} /></button>
                                {([-1, 1] as const).map(offset => (
                                  <button key={offset} aria-label={`Move folder ${folder.name} ${offset < 0 ? 'up' : 'down'}`}
                                    disabled={position + offset < 0 || position + offset >= siblings.length}
                                    className="disabled:opacity-30"
                                    onClick={() => void updatePlaylist(activePlaylist.id, playlist => ({
                                      ...playlist, folders: reorderFolder(playlist.folders ?? [], folder.id, offset),
                                    }))}>{offset < 0 ? <ArrowUp size={15} /> : <ArrowDown size={15} />}</button>
                                ))}
                                <button aria-label={`Delete folder ${folder.name}`} title="Delete folder"
                                  onClick={() => setFolderToDelete(folder)}><Trash2 size={15} /></button>
                              </>}
                            </div>
                          </td>
                        </tr>
                      );
                    }
                    const { item, index: idx, group } = row;
                    const ch = channelMap[item.channelId];
                    if (!ch) return null;
                    const isChecked = selectedItemIds.has(item.itemId);
                    const isEditing = editingItemId === item.itemId;
                    const isFlagged = flaggedItemIds.has(item.itemId);
                    const epgCfg = resolvePlaylistItemEpgConfig(ch, item);

                    return (
                      <tr
                        key={item.itemId}
                        draggable={!isEditing}
                        onDragStart={event => {
                          event.dataTransfer.setData('text/plain', item.itemId);
                          setDraggedItemId(item.itemId);
                        }}
                        onDragEnd={() => setDraggedItemId(null)}
                        onDragOver={event => event.preventDefault()}
                        onDrop={event => { event.preventDefault(); handleDropOnItem(item.itemId, group); }}
                        className={`transition-colors ${
                          draggedItemId === item.itemId
                            ? 'opacity-40'
                            : isFlagged
                            ? 'bg-amber-500/8 dark:bg-amber-500/10'
                            : isChecked
                            ? 'bg-emerald-500/6 dark:bg-emerald-500/8'
                            : 'hover:bg-neutral-50 dark:hover:bg-[#1B1F24]'
                        }`}
                      >
                        <td className="py-3 pl-4 pr-2 align-middle">
                          <div className="flex items-center gap-2">
                            <input
                              type="checkbox"
                              checked={isChecked}
                              aria-label={`Select ${ch.name}`}
                              onChange={() =>
                                setSelectedItemIds((prev) => {
                                  const next = new Set(prev);
                                  if (next.has(item.itemId)) next.delete(item.itemId);
                                  else next.add(item.itemId);
                                  return next;
                                })
                              }
                              className="w-4 h-4 rounded accent-emerald-600"
                            />
                            <input type="checkbox" title="Enable channel" aria-label="Enable channel"
                              checked={item.enabled !== false}
                              onChange={event => {
                                const enabled = event.target.checked;
                                updatePlaylist(activePlaylist.id, pl => ({ ...pl,
                                  items: pl.items.map(i => i.itemId === item.itemId ? { ...i, enabled } : i) }));
                              }} />
                            <GripVertical className="w-4 h-4 text-neutral-400 cursor-grab shrink-0" />
                            <span className="font-mono tabular-nums text-xs text-neutral-400 w-5">
                              {idx + 1}
                            </span>
                          </div>
                        </td>

                        <td className="py-3 px-3 align-middle">
                          {isEditing ? (
                            <div className="flex flex-wrap items-center gap-2">
                              <input
                                type="text"
                                value={editItemDraft.customLogoText}
                                onChange={(e) =>
                                  setEditItemDraft((d) => ({ ...d, customLogoText: e.target.value }))
                                }
                                placeholder="Logo"
                                maxLength={5}
                                className="w-16 px-2 py-1 text-xs font-mono rounded bg-neutral-50 dark:bg-[#111315] border border-neutral-300 dark:border-[#343C46]"
                              />
                              <input
                                type="color"
                                value={editItemDraft.customLogoAccent}
                                onChange={(e) =>
                                  setEditItemDraft((d) => ({ ...d, customLogoAccent: e.target.value }))
                                }
                                className="w-7 h-7 rounded cursor-pointer border-0 bg-transparent"
                                title="Logo accent color"
                              />
                              <input
                                type="text"
                                value={editItemDraft.customName}
                                onChange={(e) =>
                                  setEditItemDraft((d) => ({ ...d, customName: e.target.value }))
                                }
                                placeholder="Channel display name"
                                className="flex-1 min-w-[160px] px-2.5 py-1 text-xs rounded bg-neutral-50 dark:bg-[#111315] border border-neutral-300 dark:border-[#343C46]"
                              />
                              <input
                                type="text"
                                value={editItemDraft.customGroup}
                                onChange={(e) =>
                                  setEditItemDraft((d) => ({ ...d, customGroup: e.target.value }))
                                }
                                placeholder="Custom group/category"
                                className="w-36 px-2.5 py-1 text-xs rounded bg-neutral-50 dark:bg-[#111315] border border-neutral-300 dark:border-[#343C46]"
                              />
                              <input
                                type="url"
                                value={editItemDraft.customLogoUrl}
                                onChange={event => setEditItemDraft(draft => ({ ...draft, customLogoUrl: event.target.value }))}
                                placeholder="Logo URL"
                                aria-label="Logo URL"
                                className="w-36 px-2.5 py-1 text-xs rounded bg-neutral-50 dark:bg-[#111315] border border-neutral-300 dark:border-[#343C46]"
                              />
                              <button
                                onClick={() => saveInlineEdit(item.itemId)}
                                className="px-2.5 py-1 text-xs font-medium rounded bg-emerald-600 text-white"
                              >
                                Save
                              </button>
                              <button
                                onClick={() => setEditingItemId(null)}
                                className="px-2 py-1 text-xs text-neutral-500"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <div className="flex items-center gap-3">
                              <ChannelLogo
                                logoText={item.customLogoText || ch.logoText}
                                url={item.customLogoUrl || ch.logoUrl}
                                accent={item.customLogoAccent || ch.logoAccent}
                                bg={ch.logoBg}
                                size="sm"
                              />
                              <div className="min-w-0">
                                <button
                                  onClick={() => openChannelDetails(ch.id)}
                                  className="font-semibold text-neutral-900 dark:text-neutral-100 hover:text-emerald-600 dark:hover:text-emerald-400 text-left truncate block"
                                >
                                  {item.customName || ch.name}
                                </button>
                                <p className="text-xs font-mono text-neutral-400 dark:text-neutral-500">
                                  {ch.id} · {ch.resolution}
                                </p>
                              </div>
                            </div>
                          )}
                        </td>

                        <td className="py-3 px-3 align-middle text-xs">
                          <p className="font-medium text-neutral-800 dark:text-neutral-200">
                            {group.label}
                          </p>
                          <p className="text-neutral-500 dark:text-neutral-400">
                            {ch.feed?.countryFlag} {feedCountry(ch, countries).name}
                          </p>
                        </td>

                        <td className="py-3 px-3 align-middle">
                          <div className="flex flex-col gap-1">
                            <StreamStatusIndicator status={ch.streamStatus} compact />
                            <EpgStatusIndicator
                              status={
                                epgCfg.removed || !epgCfg.scheduleAvailable
                                  ? 'missing'
                                  : ch.epgStatus === 'partial'
                                  ? 'partial'
                                  : 'verified'
                              }
                              classification={ch.epgClassification}
                              compact
                            />
                          </div>
                        </td>

                        {/* Dedicated EPG Source Column with Change EPG action */}
                        <td className="py-3 px-3 align-middle">
                          <div className="flex items-start justify-between gap-2 min-w-[230px]">
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                                <span className="font-medium text-neutral-900 dark:text-neutral-100 truncate">
                                  {epgCfg.removed || !epgCfg.providerName
                                    ? 'Unmapped'
                                    : epgCfg.providerName}
                                </span>
                                {epgCfg.locked && (
                                  <span
                                    className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400"
                                    title="Locked mapping is protected from automatic refreshes"
                                  >
                                    <Lock className="w-3 h-3" />
                                    Locked
                                  </span>
                                )}
                              </div>
                              <p className="text-[11px] font-mono text-neutral-500 dark:text-neutral-400 truncate">
                                {epgCfg.exactXmltvId} · {epgCfg.timezone}
                              </p>
                              <div className="mt-1 flex flex-wrap items-center gap-1.5">
                                <MatchStatusIndicator status={epgCfg.matchStatus} compact />
                                {!epgCfg.approved && !epgCfg.removed && (
                                  <span className="text-[11px] text-amber-600 dark:text-amber-400">
                                    · Pending review
                                  </span>
                                )}
                                {item.epgOverride && (
                                  <span className="text-[11px] text-sky-600 dark:text-sky-400">
                                    · Playlist override
                                  </span>
                                )}
                              </div>
                            </div>
                            <button
                              onClick={() =>
                                openSmartEpgMatcher({
                                  channelId: ch.id,
                                  playlistId: activePlaylist.id,
                                  itemId: item.itemId,
                                })
                              }
                              className="px-2.5 py-1 text-xs font-medium rounded-md border border-neutral-200 dark:border-[#2D333B] text-neutral-700 dark:text-neutral-200 hover:border-emerald-500 hover:text-emerald-600 dark:hover:text-emerald-400 whitespace-nowrap shrink-0"
                            >
                              Change EPG
                            </button>
                          </div>
                        </td>

                        <td className="py-3 pl-3 pr-4 align-middle text-right">
                          <div className="inline-flex items-center gap-1">
                            <button
                              onClick={() => void moveRelative(item.itemId, group.items[idx - 1].itemId)}
                              disabled={idx === 0}
                              className="p-1.5 rounded text-neutral-500 hover:bg-neutral-100 dark:hover:bg-[#232830] disabled:opacity-30"
                              title="Move up"
                            >
                              <ArrowUp className="w-3.5 h-3.5" />
                            </button>
                            <button
                              onClick={() => void moveRelative(item.itemId, group.items[idx + 1].itemId)}
                              disabled={idx === group.items.length - 1}
                              className="p-1.5 rounded text-neutral-500 hover:bg-neutral-100 dark:hover:bg-[#232830] disabled:opacity-30"
                              title="Move down"
                            >
                              <ArrowDown className="w-3.5 h-3.5" />
                            </button>
                            <button onClick={() => startMove(new Set([item.itemId]))}
                              className="p-1.5 rounded text-neutral-500 hover:bg-neutral-100 dark:hover:bg-[#232830]"
                              aria-label={`Move ${ch.name} to Folder`} title="Move to Folder">
                              <FolderInput size={15} />
                            </button>
                            <button
                              onClick={() => openInlineEdit(item)}
                              className="p-1.5 rounded text-neutral-500 hover:text-neutral-900 dark:hover:text-neutral-100 hover:bg-neutral-100 dark:hover:bg-[#232830]"
                              title="Edit name, logo, and group"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>
                            <button
                              onClick={() => handleOpenFixModal('stream', ch.id, item.itemId)}
                              className="px-2 py-1 text-xs font-medium rounded text-neutral-600 dark:text-neutral-400 hover:bg-neutral-100 dark:hover:bg-[#232830] whitespace-nowrap"
                              title="Find replacement streams"
                            >
                              Alt Stream
                            </button>
                            <button
                              onClick={() => {
                                void editItems(items => items.filter(i => i.itemId !== item.itemId));
                              }}
                              className="p-1.5 rounded text-neutral-400 hover:text-rose-600 hover:bg-rose-500/10"
                              title="Remove from playlist"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {folderDraft && (
          <div role="dialog" aria-modal="true" aria-label={folderDraft.id ? 'Rename folder' : 'New folder'}
            className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4">
            <form onSubmit={saveFolder} className="w-full max-w-sm space-y-4 rounded-xl bg-white dark:bg-[#171A1D] p-5">
              <h3 className="font-semibold">{folderDraft.id ? 'Rename folder' : folderDraft.parentId ? 'New subfolder' : 'New folder'}</h3>
              <input aria-label="Folder name" autoFocus required value={folderDraft.name}
                onChange={event => setFolderDraft({ ...folderDraft, name: event.target.value })}
                className="w-full rounded border bg-transparent p-2" />
              <div className="flex justify-end gap-3 text-sm">
                <button type="button" disabled={savingOrganization} onClick={() => setFolderDraft(null)}>Cancel</button>
                <button disabled={savingOrganization} className="rounded bg-emerald-700 px-3 py-1.5 text-white">Save folder</button>
              </div>
            </form>
          </div>
        )}
        <ConfirmDialog open={Boolean(folderToDelete)} destructive title={`Delete folder ${folderToDelete?.name ?? ''}?`}
          description="Channels in this folder and its subfolders will move to the parent folder, or to Ungrouped at the top level."
          confirmLabel="Delete folder" onConfirm={() => void deleteFolder()}
          onCancel={() => { if (!savingOrganization) setFolderToDelete(null); }} />
        {moveTarget && (
          <div role="dialog" aria-modal="true" aria-label="Move to Folder"
            className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4">
            <form onSubmit={submitMove} className="w-full max-w-sm space-y-4 rounded-xl bg-white dark:bg-[#171A1D] p-5">
              <h3 className="font-semibold">Move to Folder ({moveTarget.size})</h3>
              <PlaylistOrganizationSelect value={moveAssignment} onChange={setMoveAssignment} folders={activePlaylist.folders} />
              <div className="flex justify-end gap-3 text-sm">
                <button type="button" disabled={savingOrganization} onClick={() => setMoveTarget(null)}>Cancel</button>
                <button disabled={savingOrganization} className="rounded bg-emerald-700 px-3 py-1.5 text-white">Move channels</button>
              </div>
            </form>
          </div>
        )}

        {/* Bulk Group Modal */}
        {bulkGroupOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
            <div className="w-full max-w-sm rounded-xl bg-white dark:bg-[#171A1D] border border-neutral-200 dark:border-[#272C33] p-5 shadow-xl space-y-4">
              <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
                Assign Custom Group ({selectedItemIds.size} channels)
              </h3>
              <input
                type="text"
                value={bulkGroupInput}
                onChange={(e) => setBulkGroupInput(e.target.value)}
                placeholder="e.g., International News"
                className="w-full px-3 py-2 text-sm rounded-lg bg-neutral-50 dark:bg-[#111315] border border-neutral-200 dark:border-[#2A3038]"
                autoFocus
              />
              <div className="flex justify-end gap-2">
                <button
                  onClick={() => setBulkGroupOpen(false)}
                  className="px-3 py-1.5 text-xs rounded-lg border border-neutral-200 dark:border-[#2D333B]"
                >
                  Cancel
                </button>
                <button
                  onClick={handleApplyBulkGroup}
                  className="px-3.5 py-1.5 text-xs font-semibold rounded-lg bg-emerald-600 text-white"
                >
                  Apply Group
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Edit Playlist Metadata Modal */}
        {editMetaOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                const saved = await updatePlaylist(activePlaylist.id, (pl) => ({
                  ...pl,
                  name: metaDraft.name.trim() || pl.name,
                  description: metaDraft.description.trim(),
                  slug: slugify(metaDraft.slug || metaDraft.name),
                  coverAccent: metaDraft.coverAccent,
                  organizationMode: metaDraft.organizationMode,
                }), { organizationOnly: true });
                if (!saved) return;
                setEditMetaOpen(false);
                pushToast('Playlist organization updated', 'success',
                  'The deployed M3U will be republished without revalidating streams or EPG providers.');
              }}
              className="w-full max-w-md rounded-xl bg-white dark:bg-[#171A1D] border border-neutral-200 dark:border-[#272C33] p-6 shadow-xl space-y-4"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-base font-display font-semibold">Edit Playlist Settings</h3>
                <button type="button" onClick={() => setEditMetaOpen(false)}>
                  <X className="w-4 h-4 text-neutral-500" />
                </button>
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">Name</label>
                <input
                  type="text"
                  required
                  value={metaDraft.name}
                  onChange={(e) => setMetaDraft((d) => ({ ...d, name: e.target.value }))}
                  className="w-full px-3 py-2 text-sm rounded-lg bg-neutral-50 dark:bg-[#111315] border border-neutral-200 dark:border-[#2A3038]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">URL Slug</label>
                <input
                  type="text"
                  value={metaDraft.slug}
                  onChange={(e) => setMetaDraft((d) => ({ ...d, slug: e.target.value }))}
                  className="w-full px-3 py-2 text-sm font-mono rounded-lg bg-neutral-50 dark:bg-[#111315] border border-neutral-200 dark:border-[#2A3038]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">Description</label>
                <textarea
                  rows={2}
                  value={metaDraft.description}
                  onChange={(e) => setMetaDraft((d) => ({ ...d, description: e.target.value }))}
                  className="w-full px-3 py-2 text-sm rounded-lg bg-neutral-50 dark:bg-[#111315] border border-neutral-200 dark:border-[#2A3038]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1.5">Organization</label>
                <PlaylistModeSelect
                  value={metaDraft.organizationMode}
                  onChange={(organizationMode) => setMetaDraft(d => ({ ...d, organizationMode }))}
                />
                <div className="mt-2">
                  <OrganizationPreview
                    playlist={{ ...activePlaylist, organizationMode: metaDraft.organizationMode }}
                    channelMap={channelMap}
                    countries={countries}
                  />
                </div>
                <p className="mt-1.5 text-[11px] text-neutral-500">
                  Selected mode: {PLAYLIST_ORGANIZATION_LABELS[metaDraft.organizationMode]}. Existing channels,
                  IDs, logos, EPG mappings, URLs and tokens are preserved on save. Automatic modes override
                  folder/custom-group layout for export; folder definitions and assignments remain stored and
                  return when Custom Folders is selected.
                </p>
              </div>
              <div>
                <label className="block text-xs font-medium mb-1.5">Cover Accent</label>
                <div className="flex items-center gap-2">
                  {ACCENT_SWATCHES.map((hex) => (
                    <button
                      type="button"
                      key={hex}
                      onClick={() => setMetaDraft((d) => ({ ...d, coverAccent: hex }))}
                      className={`w-6 h-6 rounded-md ${
                        metaDraft.coverAccent === hex ? 'ring-2 ring-offset-2 ring-emerald-500 dark:ring-offset-[#171A1D]' : ''
                      }`}
                      style={{ backgroundColor: hex }}
                    />
                  ))}
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditMetaOpen(false)}
                  className="px-4 py-2 text-xs font-medium rounded-lg border border-neutral-200 dark:border-[#2D333B]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 text-xs font-semibold rounded-lg bg-emerald-600 text-white"
                >
                  Save Changes
                </button>
              </div>
            </form>
          </div>
        )}

        {/* Quick Add Channel Drawer */}
        {addChannelDrawerOpen && (
          <div className="fixed inset-0 z-50 flex justify-end bg-black/60">
            <div className="w-full max-w-md h-full bg-white dark:bg-[#14171A] border-l border-neutral-200 dark:border-[#242930] p-5 flex flex-col">
              <div className="flex items-center justify-between pb-3 border-b border-neutral-200 dark:border-[#242930]">
                <h3 className="text-base font-display font-semibold">Add Channels to Playlist</h3>
                <button onClick={() => setAddChannelDrawerOpen(false)}>
                  <X className="w-4 h-4 text-neutral-500" />
                </button>
              </div>
              <div className="mt-3">
                <PlaylistOrganizationSelect value={addAssignment} onChange={setAddAssignment} folders={activePlaylist.folders} />
              </div>
              <div className="relative mt-3">
                <Search className="w-4 h-4 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <form className="flex flex-wrap items-end gap-2 pb-3" onSubmit={async event => {
                event.preventDefault();
                if (addingCustom) return;
                setAddingCustom(true);
                const saved = await addCustomChannel(activePlaylist.id, customName, customStreamUrl, addAssignment);
                setAddingCustom(false);
                if (saved) {
                  setCustomName('');
                  setCustomStreamUrl('');
                }
              }}>
                <input required value={customName} onChange={event => setCustomName(event.target.value)}
                  aria-label="Custom channel name" placeholder="Custom channel name"
                  className="px-2 py-1.5 text-xs border rounded dark:bg-[#111315]" />
                <input required type="url" value={customStreamUrl} onChange={event => setCustomStreamUrl(event.target.value)}
                  aria-label="Stream URL" placeholder="Stream URL"
                  className="px-2 py-1.5 text-xs border rounded dark:bg-[#111315]" />
                <button disabled={addingCustom} className="px-2 py-1.5 text-xs bg-emerald-600 text-white rounded">Add custom channel</button>
              </form>
              <input
                  type="text"
                  value={addChannelSearch}
                  onChange={(e) => setAddChannelSearch(e.target.value)}
                  placeholder="Search channels by name, country, category…"
                  className="w-full pl-9 pr-3 py-2 text-sm rounded-lg bg-neutral-50 dark:bg-[#111315] border border-neutral-200 dark:border-[#2A3038]"
                  autoFocus
                />
              </div>
              <div className="mt-3 flex-1 overflow-y-auto divide-y divide-neutral-200 dark:divide-[#242930]">
                {addableChannels.map((ch) => {
                  const alreadyIn = activePlaylist.items.some((i) => i.channelId === ch.id);
                  return (
                    <div key={ch.id} className="py-2.5 flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <ChannelLogo logoText={ch.logoText} accent={ch.logoAccent} bg={ch.logoBg} size="xs" />
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-neutral-900 dark:text-neutral-100 truncate">
                            {ch.name}
                          </p>
                          <p className="text-[11px] text-neutral-500 truncate">
                            {ch.countryFlag} {ch.countryName} · {ch.category} · EPG: {ch.epgStatus}
                          </p>
                        </div>
                      </div>
                      <button
                        disabled={alreadyIn}
                        onClick={() => void addChannelsToPlaylist(activePlaylist.id, [ch.id], addAssignment)}
                        className={`px-2.5 py-1 text-xs font-medium rounded-md shrink-0 ${
                          alreadyIn
                            ? 'bg-neutral-100 dark:bg-[#232830] text-neutral-500'
                            : 'bg-emerald-600/12 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-600/20'
                        }`}
                      >
                        {alreadyIn ? 'Added' : '+ Add'}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {/* Preview Generated M3U / XMLTV Modal */}
        {previewModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4">
            <div className="w-full max-w-3xl max-h-[85vh] rounded-xl bg-white dark:bg-[#171A1D] border border-neutral-200 dark:border-[#272C33] flex flex-col shadow-2xl">
              <div className="px-6 py-4 border-b border-neutral-200 dark:border-[#242930] flex items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <FileCode2 className="w-5 h-5 text-emerald-500" />
                  <div>
                    <h3 className="text-base font-display font-semibold">
                      Generated Playlist Preview
                    </h3>
                    <p className="text-xs text-neutral-500">
                      {activePlaylist.name} · /{activePlaylist.slug}
                    </p>
                  </div>
                </div>
                <button onClick={() => setPreviewModalOpen(false)}>
                  <X className="w-4 h-4 text-neutral-500" />
                </button>
              </div>

              <div className="px-6 py-3 border-b border-neutral-200 dark:border-[#242930] flex items-center justify-between gap-3">
                <div className="inline-flex p-1 rounded-lg bg-neutral-100 dark:bg-[#111315]">
                  <button
                    onClick={() => setPreviewTab('m3u')}
                    className={`px-3 py-1 text-xs font-medium rounded-md ${
                      previewTab === 'm3u'
                        ? 'bg-white dark:bg-[#232830] text-neutral-900 dark:text-neutral-100 shadow-xs'
                        : 'text-neutral-500'
                    }`}
                  >
                    playlist.m3u
                  </button>
                  <button
                    onClick={() => setPreviewTab('xmltv')}
                    className={`px-3 py-1 text-xs font-medium rounded-md ${
                      previewTab === 'xmltv'
                        ? 'bg-white dark:bg-[#232830] text-neutral-900 dark:text-neutral-100 shadow-xs'
                        : 'text-neutral-500'
                    }`}
                  >
                    guide.xml (XMLTV)
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    onClick={() => {
                      navigator.clipboard?.writeText(previewTab === 'm3u' ? m3uOutput : xmltvOutput);
                      setCopiedPreview(true);
                      window.setTimeout(() => setCopiedPreview(false), 1600);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-neutral-200 dark:border-[#2D333B]"
                  >
                    {copiedPreview ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedPreview ? 'Copied' : 'Copy'}</span>
                  </button>
                  <button
                    onClick={() =>
                      previewTab === 'm3u'
                        ? handleExportM3u(activePlaylist)
                        : handleExportXmltv(activePlaylist)
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-emerald-600 text-white"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Download</span>
                  </button>
                </div>
              </div>

              <pre className="flex-1 overflow-auto p-5 text-xs font-mono text-neutral-800 dark:text-neutral-200 bg-neutral-50 dark:bg-[#111315] leading-relaxed">
                {previewTab === 'm3u'
                  ? m3uOutput
                  : xmltvOutput.slice(0, 12000) +
                    (xmltvOutput.length > 12000
                      ? '\n\n<!-- Preview truncated for display; Download includes full 72h XMLTV file -->'
                      : '')}
              </pre>
            </div>
          </div>
        )}

        {/* Replacement Stream / Alternative EPG Modal */}
        {fixModal && channelMap[fixModal.channelId] && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
            <div className="w-full max-w-lg rounded-xl bg-white dark:bg-[#171A1D] border border-neutral-200 dark:border-[#272C33] p-6 shadow-xl">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h3 className="text-base font-display font-semibold">
                    {fixModal.mode === 'stream'
                      ? 'Replacement Public Streams'
                      : 'Alternative EPG Providers'}
                  </h3>
                  <p className="text-xs text-neutral-500 mt-0.5">
                    {channelMap[fixModal.channelId].name} ({fixModal.channelId})
                  </p>
                </div>
                <button onClick={() => setFixModal(null)}>
                  <X className="w-4 h-4 text-neutral-500" />
                </button>
              </div>

              {fixModal.loading ? (
                <div className="py-10 text-center text-xs text-neutral-500">
                  <RefreshCw className="w-5 h-5 mx-auto animate-spin text-emerald-500 mb-2" />
                  Searching public catalogs and adapters…
                </div>
              ) : fixModal.mode === 'stream' ? (
                <div className="mt-4 space-y-2 max-h-72 overflow-y-auto">
                  {channelMap[fixModal.channelId].streams.map(source => {
                    const item = activePlaylist.items.find(i => i.itemId === fixModal.itemId);
                    if (!item) return null;
                    const preferred = item.preferredStreamId || channelMap[fixModal.channelId].selectedStreamId;
                    const fallback = item.fallbackStreamIds ?? [];
                    const edit = (update: Partial<PlaylistItem>) => updatePlaylist(activePlaylist.id, pl => ({
                      ...pl, items: pl.items.map(i => i.itemId === item.itemId ? { ...i, ...update } : i),
                    }));
                    return <div key={source.id} className="p-3 rounded-lg border border-neutral-200 dark:border-[#2A3038] space-y-2">
                      <div className="flex justify-between gap-3 text-xs">
                        <span>{source.label}</span><StreamStatusIndicator status={source.status} compact />
                      </div>
                      <p className="text-[11px] font-mono text-neutral-500 truncate">{source.url}</p>
                      <div className="flex gap-3 text-xs">
                        <label><input type="radio" name="primary-stream" checked={preferred === source.id}
                          disabled={item.streamLocked} onChange={() => edit({ preferredStreamId: source.id,
                            fallbackStreamIds: fallback.filter(id => id !== source.id) })} /> Preferred</label>
                        {preferred === source.id ? <label><input type="checkbox" checked={Boolean(item.streamLocked)}
                          onChange={event => edit({ streamLocked: event.target.checked, preferredStreamId: source.id })} /> Lock</label> :
                          <label><input type="checkbox" checked={fallback.includes(source.id)}
                            onChange={event => edit({ fallbackStreamIds: event.target.checked
                              ? [...fallback, source.id] : fallback.filter(id => id !== source.id) })} />
                            {fallback.includes(source.id) ? `Fallback ${fallback.indexOf(source.id) + 1}` : 'Add fallback'}</label>}
                      </div>
                    </div>;
                  })}
                </div>
              ) : (
                <div className="mt-4 space-y-2 max-h-72 overflow-y-auto">
                  {channelMap[fixModal.channelId].epgProviders.map((p) => (
                    <button
                      key={p.providerId}
                      onClick={() => {
                        selectChannelEpgProvider(fixModal.channelId, p.providerId);
                        setFixModal(null);
                      }}
                      className="w-full text-left p-3 rounded-lg border border-neutral-200 dark:border-[#2A3038] hover:border-emerald-500 flex items-center justify-between gap-3"
                    >
                      <div>
                        <p className="text-xs font-semibold text-neutral-900 dark:text-neutral-100">
                          {p.providerName}
                        </p>
                        <p className="text-[11px] font-mono text-neutral-500">
                          {p.xmltvId} · {p.coverageHours}h · {p.matchConfidence}% match
                        </p>
                      </div>
                      <span className="text-xs font-medium text-emerald-600 dark:text-emerald-400">
                        Select
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    );
  }

  // ==================== PLAYLIST DIRECTORY VIEW ====================
  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-display font-bold tracking-tight text-neutral-900 dark:text-neutral-100">
            My Playlists
          </h1>
          <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">
            Build unlimited independent M3U playlists, customize groups, validate streams, and export XMLTV guides.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            onClick={() => setImportOpen(true)}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-sm font-medium rounded-lg border border-neutral-200 dark:border-[#2D333B] bg-white dark:bg-[#171A1D] text-neutral-700 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-[#1F242A] whitespace-nowrap"
          >
            <Upload className="w-4 h-4" />
            <span>Import M3U</span>
          </button>
          <button
            onClick={() => setCreateOpen(true)}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            <span>Create Playlist</span>
          </button>
        </div>
      </div>

      {!stateReady && playlists.length === 0 ? (
        <p role="status" className="text-sm text-neutral-500">Loading playlists…</p>
      ) : playlists.length === 0 ? (
        <div className="rounded-xl bg-white dark:bg-[#171A1D] border border-neutral-200 dark:border-[#242930] p-12 text-center">
          <Tv className="w-8 h-8 text-neutral-400 mx-auto" />
          <h2 className="mt-3 text-base font-display font-semibold text-neutral-900 dark:text-neutral-100">
            No custom playlists yet
          </h2>
          <p className="mt-1 text-sm text-neutral-500 dark:text-neutral-400">
            Create an empty playlist, import an existing M3U file, or select channels from Discover Channels.
          </p>
          <div className="mt-5 flex items-center justify-center gap-2.5">
            <button
              onClick={() => setCreateOpen(true)}
              className="px-4 py-2 text-sm font-semibold rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white"
            >
              Create Playlist
            </button>
            <button
              onClick={() => setActivePage('discover')}
              className="px-4 py-2 text-sm font-medium rounded-lg border border-neutral-200 dark:border-[#2D333B]"
            >
              Discover Channels
            </button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {playlists.map((pl) => {
            const st = computePlaylistStats(pl, channelMap, epgCoverage);
            const dep = deployments.find((d) => d.playlistId === pl.id);

            return (
              <div
                key={pl.id}
                className="rounded-xl bg-white dark:bg-[#171A1D] border border-neutral-200 dark:border-[#242930] p-6 flex flex-col justify-between gap-5"
              >
                <div>
                  <div className="flex items-start justify-between gap-4">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2.5">
                        <span
                          className="w-3 h-3 rounded-xs shrink-0"
                          style={{ backgroundColor: pl.coverAccent }}
                        />
                        <button
                          onClick={() => setSelectedPlaylistId(pl.id)}
                          className="text-lg font-display font-bold text-neutral-900 dark:text-neutral-100 hover:text-emerald-600 dark:hover:text-emerald-400 truncate text-left"
                        >
                          {pl.name}
                        </button>
                      </div>
                      <p className="mt-1 text-xs text-neutral-600 dark:text-neutral-400 line-clamp-2">
                        {pl.description || 'Custom IPTV playlist'}
                      </p>
                    </div>

                    <span
                      className={`text-xs font-medium whitespace-nowrap shrink-0 ${
                        dep
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-neutral-500 dark:text-neutral-400'
                      }`}
                    >
                      {dep ? `Deployed · ${dep.status}` : 'Not deployed'}
                    </span>
                  </div>

                  {/* Metadata Line */}
                  <div className="mt-4 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-neutral-500 dark:text-neutral-400 font-mono tabular-nums">
                    <span>/{pl.slug}</span>
                    <span>·</span>
                    <span>{st.total} channels</span>
                    <span>·</span>
                    <span>{st.countries.length} countries</span>
                    <span>·</span>
                    <span>{st.categories.length} categories</span>
                    <span>·</span>
                    <span>Updated {formatRelativeTime(pl.updatedAt)}</span>
                  </div>

                  {/* Coverage Progress */}
                  <div className="mt-4">
                    <div className="flex items-center justify-between text-xs mb-1">
                      <span className="text-neutral-600 dark:text-neutral-400">EPG Coverage</span>
                      <span className="font-mono tabular-nums font-semibold text-neutral-900 dark:text-neutral-100">
                        {st.epgCoveragePct}% ({st.verifiedEpg} verified, {st.partialEpg} partial, {st.uncertainEpg} uncertain)
                      </span>
                    </div>
                    <div className="h-1.5 w-full rounded-full bg-neutral-200 dark:bg-[#272C33] overflow-hidden">
                      <div
                        className="h-full bg-emerald-500"
                        style={{ width: `${st.epgCoveragePct}%` }}
                      />
                    </div>
                  </div>
                </div>

                {/* Actions Footer */}
                <div className="pt-4 border-t border-neutral-200 dark:border-[#242930] flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      onClick={() => setSelectedPlaylistId(pl.id)}
                      className="px-3.5 py-1.5 text-xs font-semibold rounded-lg bg-neutral-900 dark:bg-neutral-100 text-white dark:text-neutral-900 hover:opacity-90 whitespace-nowrap"
                    >
                      Edit Playlist
                    </button>
                    <button
                      onClick={() => openDeployWizardForPlaylist(pl.id)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-emerald-600/12 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-600/20 whitespace-nowrap"
                    >
                      <Rocket className="w-3.5 h-3.5" />
                      <span>Deploy</span>
                    </button>
                    <button
                      onClick={() => void syncPlaylistEpg(pl.id)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-neutral-200 dark:border-[#2D333B] text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-[#232830] whitespace-nowrap"
                      title="Refresh verified EPG schedules and preserve playlist membership"
                    >
                      <CalendarSearch className="w-3.5 h-3.5" />
                      <span>Sync EPG</span>
                    </button>
                  </div>

                  <div className="flex items-center gap-1">
                    <button
                      onClick={() => handleExportM3u(pl)}
                      className="px-2 py-1.5 text-xs font-medium rounded-md text-neutral-600 dark:text-neutral-400 hover:bg-neutral-100 dark:hover:bg-[#232830]"
                      title="Export M3U"
                    >
                      M3U
                    </button>
                    <button
                      onClick={() => handleExportXmltv(pl)}
                      className="px-2 py-1.5 text-xs font-medium rounded-md text-neutral-600 dark:text-neutral-400 hover:bg-neutral-100 dark:hover:bg-[#232830]"
                      title="Export XMLTV"
                    >
                      XMLTV
                    </button>
                    <button
                      onClick={() => duplicatePlaylist(pl.id)}
                      className="p-1.5 rounded-md text-neutral-500 hover:text-neutral-900 dark:hover:text-neutral-100 hover:bg-neutral-100 dark:hover:bg-[#232830]"
                      title="Duplicate playlist"
                    >
                      <Copy className="w-3.5 h-3.5" />
                    </button>
                    <button
                      onClick={() => setDeleteTarget(pl)}
                      className="p-1.5 rounded-md text-neutral-400 hover:text-rose-600 hover:bg-rose-500/10"
                      title="Delete playlist"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Create Playlist Modal */}
      {createOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <form
            onSubmit={handleCreatePlaylist}
            className="w-full max-w-md rounded-xl bg-white dark:bg-[#171A1D] border border-neutral-200 dark:border-[#272C33] p-6 shadow-xl space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-display font-semibold">Create New Playlist</h3>
              <button type="button" onClick={() => setCreateOpen(false)}>
                <X className="w-4 h-4 text-neutral-500" />
              </button>
            </div>
            <div>
              <label className="block text-xs font-medium mb-1">Playlist Name</label>
              <input
                type="text"
                required
                value={formName}
                onChange={(e) => {
                  setFormName(e.target.value);
                  if (!formSlug) setFormSlug(slugify(e.target.value));
                }}
                placeholder="e.g., European Documentaries"
                className="w-full px-3 py-2 text-sm rounded-lg bg-neutral-50 dark:bg-[#111315] border border-neutral-200 dark:border-[#2A3038]"
                autoFocus
              />
            </div>
            <div>
              <label className="block text-xs font-medium mb-1">Unique URL Slug</label>
              <input
                type="text"
                value={formSlug}
                onChange={(e) => setFormSlug(e.target.value)}
                placeholder="european-documentaries"
                className="w-full px-3 py-2 text-sm font-mono rounded-lg bg-neutral-50 dark:bg-[#111315] border border-neutral-200 dark:border-[#2A3038]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium mb-1">Description</label>
              <textarea
                rows={2}
                value={formDesc}
                onChange={(e) => setFormDesc(e.target.value)}
                placeholder="Optional summary of included channels…"
                className="w-full px-3 py-2 text-sm rounded-lg bg-neutral-50 dark:bg-[#111315] border border-neutral-200 dark:border-[#2A3038]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium mb-1.5">Organization</label>
              <PlaylistModeSelect value={formOrganization} onChange={setFormOrganization} />
              <div className="mt-2">
                <OrganizationPreview
                  playlist={{
                    id: 'preview', name: 'Preview', description: '', slug: '', coverAccent: formAccent,
                    iconName: 'tv', organizationMode: formOrganization, items: [], folders: [],
                    createdAt: '', updatedAt: '', provenance: 'verified_backend',
                  }}
                  channelMap={channelMap}
                  countries={countries}
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium mb-1.5">Cover Accent</label>
              <div className="flex items-center gap-2">
                {ACCENT_SWATCHES.map((hex) => (
                  <button
                    type="button"
                    key={hex}
                    onClick={() => setFormAccent(hex)}
                    className={`w-6 h-6 rounded-md ${
                      formAccent === hex ? 'ring-2 ring-offset-2 ring-emerald-500 dark:ring-offset-[#171A1D]' : ''
                    }`}
                    style={{ backgroundColor: hex }}
                  />
                ))}
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="px-4 py-2 text-sm font-medium rounded-lg border border-neutral-200 dark:border-[#2D333B]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={creating}
                className="px-4 py-2 text-sm font-semibold rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white"
              >
                Create Playlist
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Import M3U Modal */}
      {importOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <form
            onSubmit={handleImportM3u}
            className="w-full max-w-lg rounded-xl bg-white dark:bg-[#171A1D] border border-neutral-200 dark:border-[#272C33] p-6 shadow-xl space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-display font-semibold">Import Existing M3U</h3>
              <button type="button" onClick={() => setImportOpen(false)}>
                <X className="w-4 h-4 text-neutral-500" />
              </button>
            </div>
            <div>
              <label className="block text-xs font-medium mb-1">Playlist Name</label>
              <input
                type="text"
                required
                value={importName}
                onChange={(e) => setImportName(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-lg bg-neutral-50 dark:bg-[#111315] border border-neutral-200 dark:border-[#2A3038]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium mb-1">Upload .m3u / .m3u8 File</label>
              <input
                type="file"
                accept=".m3u,.m3u8,.txt"
                onChange={handleFileUploadM3u}
                className="block w-full text-xs text-neutral-500 file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:text-xs file:font-medium file:bg-neutral-200 dark:file:bg-[#252B33] file:text-neutral-800 dark:file:text-neutral-200"
              />
            </div>
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-xs font-medium">Or paste M3U content or URL</label>
                <button type="button" onClick={() => void importInput({ starter: true })}
                  className="text-xs text-emerald-600 dark:text-emerald-400 hover:underline">
                  Import XLab USA &amp; Mexico
                </button>
              </div>
              <textarea
                rows={6}
                required
                value={m3uRaw}
                onChange={(e) => setM3uRaw(e.target.value)}
                placeholder="#EXTM3U&#10;#EXTINF:-1 tvg-id=&quot;BBCNews.uk&quot;,BBC News&#10;https://..."
                className="w-full px-3 py-2 text-xs font-mono rounded-lg bg-neutral-50 dark:bg-[#111315] border border-neutral-200 dark:border-[#2A3038]"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setImportOpen(false)}
                className="px-4 py-2 text-sm font-medium rounded-lg border border-neutral-200 dark:border-[#2D333B]"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 text-sm font-semibold rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white"
              >
                Parse & Import
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Delete Confirm Dialog */}
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title={`Delete "${deleteTarget?.name}"?`}
        description="This removes the playlist from your workspace. Linked deployments will pause and keep serving their last published version."
        confirmLabel="Delete Playlist"
        destructive
        onCancel={() => setDeleteTarget(null)}
        onConfirm={async () => {
          if (deleteTarget && await deletePlaylist(deleteTarget.id)) setDeleteTarget(null);
        }}
      />
    </div>
  );
};
