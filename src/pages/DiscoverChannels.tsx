import { PlaylistOrganizationSelect } from '../components/PlaylistOrganizationSelect';
import { DEFAULT_ASSIGNMENT, assignmentForPlaylist, playlistPickerFolders } from '../services/playlistFolders';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  CalendarSearch,
  Check,
  ChevronDown,
  Eye,
  Filter,
  Globe,
  LayoutGrid,
  ListPlus,
  Lock,
  Play,
  Plus,
  RefreshCw,
  Search,
  SearchCheck,
  Sparkles,
  Table as TableIcon,
  X,
} from 'lucide-react';
import {
  ChannelLogo,
  EpgConfidenceIndicator,
  EpgStatusIndicator,
  MatchStatusIndicator,
  ReliabilityIndicator,
  StreamStatusIndicator,
  formatChannelProviderLabel,
  formatClockTime,
  formatRelativeTime,
} from '../components/ChannelVisuals';
import { useApp } from '../context/AppContext';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { DiscoveryResultsPanel } from '../components/DiscoveryResultsPanel';
import { usePreference } from '../services/preferences';
import { reconcileRows } from '../services/liveRefresh';
import { useLiveRefresh } from '../services/useLiveRefresh';
import { useDiscoveryScroll } from '../services/useDiscoveryScroll';
import { getChannelCurrentAndNext } from '../services/programmes';
import { apiClient, request } from '../services/apiClient';
import {
  Channel,
  ChannelCategory,
  ChannelScope,
  DiscoveryPreview,
  EpgStatus,
  StreamResolution,
  StreamStatus,
} from '../types/iptv';

export const DiscoverChannels: React.FC = () => {
  const {
    countries: COUNTRIES, catalogCategories, catalogLanguages: languages, rememberChannels, epgRevision, catalogBrowseSnapshot, saveCatalogBrowseSnapshot,
    programmesByChannel,
    playlists,
    stateReady,
    jobs,
    openChannelDetails,
    openSmartEpgMatcher,
    testChannelStream,
    findChannelEpg,
    addChannelsToPlaylist,
    createPlaylist,
    runBulkStreamValidation,
    runFindMissingEpgJob,
    runDiscoverChannelsWithEpgJob,
    runFindWorkingChannelsWithEpg,
    pauseDiscovery,
    resumeDiscovery,
    fetchDiscoveryResults,
    discovery, activityReady,
    cancelJob,
    setSelectedPlaylistId,
    setActivePage,
    settings,
    pushToast,
  } = useApp();

  // Filter states
  const [sort, setSort] = usePreference<'name_asc' | 'name_desc'>('discover:sort', 'name_asc');
  const [searchQuery, setSearchQuery] = usePreference('discover:search', '');
  const [selectedCountries, setSelectedCountries] = usePreference<string[]>('discover:countries', []);
  const [countryDropdownOpen, setCountryDropdownOpen] = useState(false);
  const [countrySearch, setCountrySearch] = useState('');
  const [selectedCategory, setSelectedCategory] = usePreference<'All' | ChannelCategory>('discover:category', 'All');
  const [selectedLanguage, setSelectedLanguage] = usePreference<string>('discover:language', 'All');
  const [selectedResolution, setSelectedResolution] = usePreference<'All' | StreamResolution>('discover:resolution', 'All');
  const [selectedEpgFilter, setSelectedEpgFilter] = usePreference<'All' | 'has_epg' | EpgStatus>('discover:epg', 'All');
  const [selectedStreamFilter, setSelectedStreamFilter] = usePreference<'All' | 'available' | StreamStatus>('discover:stream', 'All');
  const [selectedScope, setSelectedScope] = usePreference<'All' | ChannelScope>('discover:scope', 'All');
  const [internationalPreference, setIncludeInternational] = usePreference<boolean | null>('discover:international', null);
  const includeInternational = internationalPreference ?? settings.includeInternationalFeeds;
  const [batchSize, setBatchSize] = usePreference<25 | 50 | 100>('discover:batch-size', 50);
  const [exhaustiveDiscovery, setExhaustiveDiscovery] = usePreference('discover:exhaustive', false);
  const [viewMode, setViewMode] = usePreference<'table' | 'grid'>('discover:view', 'table');

  // Selection & modals
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [testingChannelId, setTestingChannelId] = useState<string | null>(null);
  const [findingEpgId, setFindingEpgId] = useState<string | null>(null);

  // Add to playlist / Create playlist modals
  const [addModalChannelIds, setAddModalChannelIds] = useState<string[] | null>(null);
  const [createModalChannelIds, setCreateModalChannelIds] = useState<string[] | null>(null);
  const [assignment, setAssignment] = useState(DEFAULT_ASSIGNMENT);
  const [savingPlaylist, setSavingPlaylist] = useState(false);
  const [newPlaylistName, setNewPlaylistName] = useState('');
  const [newPlaylistDesc, setNewPlaylistDesc] = useState('');
  const [categorySelectOpen, setCategorySelectOpen] = useState(false);

  const countryBtnRef = useRef<HTMLDivElement | null>(null);

  const [catalog, setCatalog] = useState(catalogBrowseSnapshot);
  const [catalogPosition, setCatalogPosition] = usePreference('discover:catalog-page', { query: '', page: 0 }, true);
  const [selectAllLoading, setSelectAllLoading] = useState(false);
  const selectAllRequest = useRef<AbortController | null>(null);
  const [loadError, setLoadError] = useState('');
  const [preparingDiscoverySearch, setPreparingDiscoverySearch] = useState(false);
  const [pendingSearch, setPendingSearch] = useState<{
    title: string;
    description: string;
    confirmLabel: string;
    start: () => void;
  } | null>(null);
  const query = new URLSearchParams({
    q: searchQuery.trim(), countries: selectedCountries.join(','), category: selectedCategory,
    language: selectedLanguage, resolution: selectedResolution, scope: selectedScope,
    stream_status: selectedStreamFilter, epg_status: selectedEpgFilter,
    include_international: String(includeInternational), sort,
  }).toString();
  const page = catalogPosition.query === query ? catalogPosition.page : 0;
  const setPage = (nextPage: number) => setCatalogPosition({ query, page: nextPage });
  useEffect(() => {
    if (catalogPosition.query !== query) setCatalogPosition({ query, page: 0 });
  }, [catalogPosition.query, query, setCatalogPosition]);

  const completedJobs = jobs.filter(job => job.completedAt).map(job => job.id).join(',');
  const catalogKey = `${query}&page=${page}&epg_revision=${epgRevision}`;
  const updatingCatalog = jobs.some(job => job.status === 'running' || job.status === 'queued');
  const refreshCatalogPage = useLiveRefresh(catalogKey, completedJobs, updatingCatalog ? 20000 : 60000,
    async (key, signal) => ({
      ...await request<{ channels: Channel[]; more: boolean; total: number }>(`/catalog?${key}`, 'GET', undefined, signal),
      key, page: Number(new URLSearchParams(key).get('page')),
    }),
    result => {
      const nextPage = Math.max(0, Math.ceil(result.total / 50) - 1);
      if (result.page > nextPage) {
        setPage(nextPage);
        return;
      }
      setCatalog(previous => {
        const channels = reconcileRows(previous?.channels ?? [], result.channels);
        return previous?.channels === channels && previous.total === result.total &&
          previous.more === result.more && previous.key === result.key ? previous : { ...result, channels };
      });
      setLoadError('');
    },
    error => setLoadError(error instanceof Error ? error.message : String(error)),
  );
  useEffect(() => {
    if (catalog) {
      rememberChannels(catalog.channels);
      saveCatalogBrowseSnapshot(catalog);
    }
  }, [catalog, rememberChannels, saveCatalogBrowseSnapshot]);
  const channels = catalog?.channels ?? [];
  const total = catalog?.total ?? 0;
  const more = catalog?.more ?? false;
  const loading = !catalog && !loadError;
  const catalogPending = catalog?.key !== catalogKey;
  const selectDiscoveryResults = useCallback((ids: string[]) => setSelectedIds(new Set(ids)), []);
  const [loadedRun, setLoadedRun] = useState<string | null>(null);
  useDiscoveryScroll(Boolean(catalog && activityReady && (!discovery || loadedRun === discovery.runId)));

  const filteredCountries = COUNTRIES.filter(c =>
    `${c.name} ${c.code}`.toLowerCase().includes(countrySearch.trim().toLowerCase()));
  const countryChannelCounts: Record<string, number> = {};
  for (const ch of channels) countryChannelCounts[ch.countryCode] = (countryChannelCounts[ch.countryCode] || 0) + 1;
  const filteredChannels = channels;
  const displayedPage = catalog?.page ?? page;
  const pageStart = total === 0 ? 0 : displayedPage * 50 + 1;
  const pageEnd = displayedPage * 50 + filteredChannels.length;
  const activeFilters = {
    q: searchQuery.trim(), countries: selectedCountries, category: selectedCategory,
    language: selectedLanguage, resolution: selectedResolution, scope: selectedScope,
    stream_status: selectedStreamFilter, epg_status: selectedEpgFilter,
    include_international: includeInternational,
  };

  const activeDiscoveryJob = jobs.find(
    (j) => ['channel_discovery', 'stream_validation', 'find_working_channels', 'epg_retrieval'].includes(j.type)
      && j.status === 'running'
  );
  const discoverySearchActive = jobs.some(
    (j) => j.type === 'channel_discovery' && ['queued', 'running'].includes(j.status)
  );
  const workingSearchActive = jobs.some(
    (j) => j.type === 'find_working_channels' && ['queued', 'running'].includes(j.status)
  );

  const confirmLargeSearch = (title: string, count: number, start: () => void, confirmLabel: string) => {
    if (count > 500) {
      setPendingSearch({
        title: `Confirm large search`,
        description: `${title} will inspect ${count.toLocaleString()} channels. Large searches run in the background and can be cancelled from the progress panel or Activity Logs.`,
        confirmLabel,
        start,
      });
      return;
    }
    start();
  };

  const toggleCountry = (code: string) => {
    setSelectedCountries((prev) =>
      prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code]
    );
  };

  const toggleChannelSelection = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const allFilteredSelected =
    filteredChannels.length > 0 && filteredChannels.every((c) => selectedIds.has(c.id));

  const handleToggleSelectAllFiltered = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allFilteredSelected) {
        filteredChannels.forEach((c) => next.delete(c.id));
      } else {
        filteredChannels.forEach((c) => next.add(c.id));
      }
      return next;
    });
  };

  useLayoutEffect(() => {
    setSelectAllLoading(false);
    return () => {
      selectAllRequest.current?.abort();
      selectAllRequest.current = null;
    };
  }, [query]);

  const handleSelectAllMatching = async () => {
    if (selectAllRequest.current) return;
    const controller = new AbortController();
    selectAllRequest.current = controller;
    setSelectAllLoading(true);
    try {
      const result = await apiClient.matchingIds(query, controller.signal);
      if (controller.signal.aborted) return;
      setSelectedIds(new Set(result.ids));
      pushToast(`Selected all ${result.ids.length} matching feeds`, 'success');
    } catch (error) {
      if (!controller.signal.aborted) {
        pushToast('Could not select matching feeds', 'error', error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (selectAllRequest.current === controller) {
        selectAllRequest.current = null;
        setSelectAllLoading(false);
      }
    }
  };

  const handleSelectEntireCategory = (cat: ChannelCategory) => {
    const matching = channels.filter(
      (c) =>
        c.category === cat &&
        (selectedCountries.length === 0 || selectedCountries.includes(c.countryCode))
    );
    setSelectedIds((prev) => {
      const next = new Set(prev);
      matching.forEach((c) => next.add(c.id));
      return next;
    });
    setCategorySelectOpen(false);
    pushToast(`Selected ${matching.length} channels in ${cat}`, 'info');
  };

  const formatDiscoveryPreview = (preview: DiscoveryPreview) => {
    const countriesLabel = selectedCountries.length
      ? selectedCountries.join(', ')
      : 'All selected countries';
    const categoryLabel = selectedCategory === 'All' ? 'All categories' : selectedCategory;
    const languageLabel = selectedLanguage === 'All' ? 'All languages' : selectedLanguage;
    const resolutionLabel = selectedResolution === 'All' ? 'All resolutions' : selectedResolution;
    const regionLabel = selectedScope === 'All' ? 'All regions' : selectedScope;
    return [
      `Scope: ${preview.mode === 'selected' ? 'Selected feeds' : 'All matching feeds'}`,
      `Countries: ${countriesLabel}`,
      `Categories: ${categoryLabel}`,
      `Languages: ${languageLabel}`,
      `Resolutions: ${resolutionLabel}`,
      `Regional filter: ${regionLabel}`,
      `Total matching feeds: ${preview.total.toLocaleString()}`,
      `Feeds with stream URLs: ${preview.withStreams.toLocaleString()}`,
      `Feeds with potential EPG mappings: ${preview.withEpgMappings.toLocaleString()}`,
      `Already verified feeds: ${preview.alreadyVerified.toLocaleString()}`,
      `Excluded feeds: ${preview.excluded.toLocaleString()}`,
      `Remaining eligible feeds: ${preview.eligible.toLocaleString()}`,
      `Batches: ${preview.batches.toLocaleString()}`,
      `Configured batch size: ${preview.batchSize}`,
      preview.exhaustive ? 'Exhaustive discovery: enabled' : 'Exhaustive discovery: disabled',
    ].join('\n');
  };

  const requestDiscoveryPreview = async (
    kind: 'channel_discovery' | 'find_working_channels',
    title: string,
    start: (preview: DiscoveryPreview) => void,
  ) => {
    if (preparingDiscoverySearch) return;
    setPreparingDiscoverySearch(true);
    try {
      const preview = await request<DiscoveryPreview>('/discovery/preview', 'POST', {
        type: kind,
        filters: activeFilters,
        batchSize,
        exhaustive: exhaustiveDiscovery,
      });
      setPendingSearch({
        title: `Confirm ${title}`,
        description: formatDiscoveryPreview(preview),
        confirmLabel: 'Start discovery',
        start: () => start(preview),
      });
    } catch (error) {
      pushToast('Could not prepare discovery', 'error', error instanceof Error ? error.message : String(error));
    } finally {
      setPreparingDiscoverySearch(false);
    }
  };

  const handleFindChannelsWithEpg = () => {
    if (discoverySearchActive) return;
    requestDiscoveryPreview('channel_discovery', 'EPG-only discovery', (preview) => {
      runDiscoverChannelsWithEpgJob(
        selectedCountries,
        selectedCategory,
        activeFilters,
        `Find channels with EPG (${preview.eligible.toLocaleString()} feeds)`,
        batchSize,
        exhaustiveDiscovery,
      );
    });
  };

  const handleFindWorkingChannels = () => {
    if (workingSearchActive) return;
    requestDiscoveryPreview('find_working_channels', 'working channels with EPG', (preview) => {
      runFindWorkingChannelsWithEpg(
        activeFilters,
        `Find working channels with EPG (${preview.eligible.toLocaleString()} feeds)`,
        [],
        batchSize,
        exhaustiveDiscovery,
      );
    });
  };

  const handleTestAllFiltered = () => {
    if (total === 0) return;
    confirmLargeSearch('Testing streams for filtered feeds', total, () => {
      runBulkStreamValidation([], `Validate ${total} filtered feeds`, activeFilters);
    }, 'Start stream tests');
  };

  const resetFilters = () => {
    setSearchQuery('');
    setSelectedCountries([]);
    setSelectedCategory('All');
    setSelectedLanguage('All');
    setSelectedResolution('All');
    setSelectedEpgFilter('All');
    setSelectedStreamFilter('All');
    setSelectedScope('All');
    setIncludeInternational(false);
  };

  const hasActiveFilters =
    searchQuery.trim() !== '' ||
    selectedCountries.length > 0 ||
    selectedCategory !== 'All' ||
    selectedLanguage !== 'All' ||
    selectedResolution !== 'All' ||
    selectedEpgFilter !== 'All' ||
    selectedStreamFilter !== 'All' ||
    selectedScope !== 'All' ||
    includeInternational;

  const handleSingleTestStream = async (ch: Channel) => {
    setTestingChannelId(ch.id);
    await testChannelStream(ch.id);
    await refreshCatalogPage();
    setTestingChannelId(null);
  };

  const handleSingleFindEpg = async (ch: Channel) => {
    setFindingEpgId(ch.id);
    await findChannelEpg(ch.id);
    setFindingEpgId(null);
  };

  const openAddToPlaylist = useCallback((ids: string[]) => {
    setAssignment(DEFAULT_ASSIGNMENT);
    setAddModalChannelIds(ids);
  }, []);

  const handleCreatePlaylistSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingPlaylist || !createModalChannelIds || !newPlaylistName.trim()) return;
    setSavingPlaylist(true);
    const pl = await createPlaylist({
      name: newPlaylistName,
      description:
        newPlaylistDesc.trim() ||
        `Created from Discover Channels (${createModalChannelIds.length} channels).`,
      channelIds: createModalChannelIds,
      assignment,
    });
    setSavingPlaylist(false);
    if (!pl) return;
    setCreateModalChannelIds(null);
    setNewPlaylistName('');
    setNewPlaylistDesc('');
    setSelectedIds(new Set());
    setSelectedPlaylistId(pl.id);
    setActivePage('playlists');
  };

  const selectedArray = Array.from(selectedIds);

  return (
    <div className="space-y-6 pb-20">
      {/* Header & Primary Action */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div className="min-w-0">
          <div className="mb-2 inline-flex items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1 text-[10px] font-semibold uppercase tracking-[0.16em] text-[var(--muted)]">
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--primary)]" /> Channel discovery
          </div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-[var(--text)] sm:text-3xl">
            Discover Public Channels
          </h1>
          <p className="mt-1.5 max-w-3xl text-sm text-[var(--muted)]">
            Filter worldwide free-to-air channels by country, category, resolution, and verified EPG availability.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            onClick={handleFindChannelsWithEpg}
            disabled={total === 0 || discoverySearchActive || preparingDiscoverySearch}
            className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-semibold rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed text-white transition-colors whitespace-nowrap shadow-xs"
            title={discoverySearchActive ? 'A discovery search is already queued or running' : undefined}
          >
            <SearchCheck className="w-4 h-4" />
            <span>
              {preparingDiscoverySearch
                ? 'Counting matching feeds…'
                : `Find Channels with EPG — all matching (${total.toLocaleString()})`}
            </span>
          </button>
          <button
            onClick={handleFindWorkingChannels}
            disabled={total === 0 || workingSearchActive || preparingDiscoverySearch}
            className="btn-secondary disabled:cursor-not-allowed"
            title={workingSearchActive ? 'A working-channel search is already queued or running' : 'Validate both verified schedule availability and actual stream playback for every matching feed across all pages'}
          >
            <Play className="w-4 h-4" />
            <span>
              {preparingDiscoverySearch
                ? 'Counting eligible feeds…'
                : `Find Working Channels with EPG — all matching (${total.toLocaleString()})`}
            </span>
          </button>

          {/* View Switcher */}
          <div className="inline-flex items-center p-1 rounded-lg bg-white dark:bg-[#171A1D] border border-neutral-200 dark:border-[#272C33]">
            <button
              onClick={() => setViewMode('table')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                viewMode === 'table'
                  ? 'bg-neutral-900 dark:bg-neutral-100 text-white dark:text-neutral-900'
                  : 'text-neutral-600 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-neutral-100'
              }`}
              aria-label="Table view"
            >
              <TableIcon className="w-3.5 h-3.5" />
              <span>Table</span>
            </button>
            <button
              onClick={() => setViewMode('grid')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                viewMode === 'grid'
                  ? 'bg-neutral-900 dark:bg-neutral-100 text-white dark:text-neutral-900'
                  : 'text-neutral-600 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-neutral-100'
              }`}
              aria-label="Grid view"
            >
              <LayoutGrid className="w-3.5 h-3.5" />
              <span>Grid</span>
            </button>
          </div>
        </div>
      </div>

      {/* Live Discovery Progress */}
      {activeDiscoveryJob && (
        <div className="premium-card border border-emerald-500/40 p-4">
          <div className="flex items-center justify-between gap-4 text-xs">
            <span className="font-medium text-neutral-900 dark:text-neutral-100">
              {activeDiscoveryJob.title} — {activeDiscoveryJob.detail}
            </span>
            <div className="flex items-center gap-3 shrink-0">
              <span className="font-mono tabular-nums font-semibold text-emerald-600 dark:text-emerald-400">
                {activeDiscoveryJob.progress}%
              </span>
              <button
                type="button"
                onClick={() => cancelJob(activeDiscoveryJob.id)}
                className="inline-flex items-center gap-1 rounded-md border border-rose-200 dark:border-rose-500/30 px-2.5 py-1 text-xs font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-500/10"
              >
                <X className="w-3.5 h-3.5" />
                <span>Cancel</span>
              </button>
            </div>
          </div>
          <div className="mt-2 h-1.5 w-full rounded-full bg-neutral-200 dark:bg-[#272C33] overflow-hidden">
            <div
              className="h-full bg-emerald-500 transition-all duration-150"
              style={{ width: `${activeDiscoveryJob.progress}%` }}
            />
          </div>
        </div>
      )}

      <DiscoveryResultsPanel
        discovery={discovery}
        jobs={jobs}
        onLoaded={setLoadedRun}
        onSelectAll={selectDiscoveryResults}
        onAddToPlaylist={openAddToPlaylist}
      />

      {/* Filter Panel */}
      <div className="premium-card border border-neutral-200 dark:border-[#242930] p-4 space-y-4">
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-12 gap-3">
          {/* Channel Search */}
          <div className="lg:col-span-4 relative">
            <Search className="w-4 h-4 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search channel name, ID, or network…"
              className="w-full pl-9 pr-3 py-2 text-sm rounded-lg bg-neutral-50 dark:bg-[#111315] border border-neutral-200 dark:border-[#2A3038] text-neutral-900 dark:text-neutral-100 placeholder:text-neutral-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/40 focus:border-emerald-500"
            />
          </div>

          {/* Searchable Multi-Select Country Selector */}
          <div className="lg:col-span-3 relative" ref={countryBtnRef}>
            <button
              type="button"
              onClick={() => setCountryDropdownOpen((o) => !o)}
              className="w-full flex items-center justify-between gap-2 px-3 py-2 text-sm rounded-lg bg-neutral-50 dark:bg-[#111315] border border-neutral-200 dark:border-[#2A3038] text-neutral-800 dark:text-neutral-200 hover:border-neutral-300 dark:hover:border-[#3A424D] transition-colors"
            >
              <span className="inline-flex items-center gap-2 truncate">
                <Globe className="w-4 h-4 text-neutral-400 shrink-0" />
                {selectedCountries.length === 0 ? (
                  <span className="truncate">All Countries ({COUNTRIES.length})</span>
                ) : selectedCountries.length === 1 ? (
                  <span className="truncate">
                    {COUNTRIES.find((c) => c.code === selectedCountries[0])?.flag}{' '}
                    {COUNTRIES.find((c) => c.code === selectedCountries[0])?.name}
                  </span>
                ) : (
                  <span className="truncate">
                    {selectedCountries
                      .slice(0, 3)
                      .map((code) => COUNTRIES.find((c) => c.code === code)?.flag)
                      .join(' ')}{' '}
                    {selectedCountries.length} countries selected
                  </span>
                )}
              </span>
              <ChevronDown className="w-4 h-4 text-neutral-400 shrink-0" />
            </button>

            {countryDropdownOpen && (
              <div className="absolute left-0 right-0 mt-1.5 z-40 rounded-xl bg-white dark:bg-[#191D21] border border-neutral-200 dark:border-[#2D333B] shadow-xl p-2.5">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-neutral-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={countrySearch}
                    onChange={(e) => setCountrySearch(e.target.value)}
                    placeholder="Filter country or region…"
                    className="w-full pl-8 pr-2.5 py-1.5 text-xs rounded-lg bg-neutral-50 dark:bg-[#111315] border border-neutral-200 dark:border-[#2A3038] text-neutral-900 dark:text-neutral-100 focus:outline-none focus:border-emerald-500"
                    autoFocus
                  />
                </div>

                {/* Quick region actions */}
                <div className="mt-2 flex items-center justify-between gap-1 text-[11px] px-1">
                  <button
                    type="button"
                    onClick={() => setSelectedCountries([])}
                    className="text-neutral-500 hover:text-neutral-900 dark:hover:text-neutral-100"
                  >
                    Clear selection
                  </button>
                  <button
                    type="button"
                    onClick={() => setCountryDropdownOpen(false)}
                    className="font-medium text-emerald-600 dark:text-emerald-400"
                  >
                    Done
                  </button>
                </div>

                <div className="mt-2 max-h-60 overflow-y-auto divide-y divide-neutral-100 dark:divide-[#242930]">
                  {filteredCountries.map((country) => {
                    const checked = selectedCountries.includes(country.code);
                    return (
                      <button
                        type="button"
                        key={country.code}
                        onClick={() => toggleCountry(country.code)}
                        className="w-full flex items-center justify-between gap-2 px-2 py-2 text-xs hover:bg-neutral-100 dark:hover:bg-[#232830] rounded-md text-left"
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <span
                            className={`w-4 h-4 rounded flex items-center justify-center border shrink-0 ${
                              checked
                                ? 'bg-emerald-600 border-emerald-600 text-white'
                                : 'border-neutral-300 dark:border-[#3A424D]'
                            }`}
                          >
                            {checked && <Check className="w-3 h-3" />}
                          </span>
                          <span className="text-sm">{country.flag}</span>
                          <span className="text-neutral-800 dark:text-neutral-200 truncate">
                            {country.name}
                          </span>
                        </span>
                        <span className="font-mono tabular-nums text-neutral-400 dark:text-neutral-500 shrink-0">
                          {countryChannelCounts[country.code] || 0}
                        </span>
                      </button>
                    );
                  })}
                  {filteredCountries.length === 0 && (
                    <p className="py-4 text-center text-xs text-neutral-500">No countries match</p>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Category */}
          <div className="lg:col-span-2">
            <select
              aria-label="Filter by category"
              value={selectedCategory}
              onChange={(e) => setSelectedCategory(e.target.value as 'All' | ChannelCategory)}
              className="w-full px-3 py-2 text-sm rounded-lg bg-neutral-50 dark:bg-[#111315] border border-neutral-200 dark:border-[#2A3038] text-neutral-800 dark:text-neutral-200 focus:outline-none focus:border-emerald-500"
            >
              <option value="All">All Categories ({catalogCategories.length})</option>
              {(catalogCategories as ChannelCategory[]).map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>
          </div>

          {/* EPG Availability */}
          <div className="lg:col-span-3">
            <select
              aria-label="Filter by EPG availability"
              value={selectedEpgFilter === 'not_tested' ? 'potential' : selectedEpgFilter}
              onChange={(e) => setSelectedEpgFilter(e.target.value as 'All' | 'has_epg' | EpgStatus)}
              className="w-full px-3 py-2 text-sm rounded-lg bg-neutral-50 dark:bg-[#111315] border border-neutral-200 dark:border-[#2A3038] text-neutral-800 dark:text-neutral-200 focus:outline-none focus:border-emerald-500"
            >
              <option value="All">EPG: Any status</option>
              <option value="verified">EPG: Verified only</option>
              <option value="potential">Potential mapping</option>
              <option value="has_epg">EPG: Verified + Partial</option>
              <option value="partial">EPG: Partial only</option>
              <option value="missing">EPG: Missing</option>
            </select>
          </div>
        </div>

        {/* Secondary Filter Row */}
        <div className="flex flex-wrap items-center gap-2.5 pt-3 border-t border-neutral-200 dark:border-[#242930]">
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-neutral-500 dark:text-neutral-400 mr-1">
            <Filter className="w-3.5 h-3.5" />
            <span>Refine:</span>
          </span>

          <select
            aria-label="Filter by language"
            value={selectedLanguage}
            onChange={(e) => setSelectedLanguage(e.target.value)}
            className="px-2.5 py-1.5 text-xs rounded-lg bg-neutral-50 dark:bg-[#111315] border border-neutral-200 dark:border-[#2A3038] text-neutral-700 dark:text-neutral-300"
          >
            <option value="All">Language: All</option>
            {languages.map((lang) => (
              <option key={lang} value={lang}>
                {lang}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter by resolution"
            value={selectedResolution}
            onChange={(e) => setSelectedResolution(e.target.value as 'All' | StreamResolution)}
            className="px-2.5 py-1.5 text-xs rounded-lg bg-neutral-50 dark:bg-[#111315] border border-neutral-200 dark:border-[#2A3038] text-neutral-700 dark:text-neutral-300"
          >
            <option value="All">Resolution: All</option>
            <option value="4K">4K UHD</option>
            <option value="1080p">1080p Full HD</option>
            <option value="720p">720p HD</option>
            <option value="576i">576i SD</option>
            <option value="480p">480p SD</option>
          </select>

          <select
            aria-label="Filter by stream status"
            value={selectedStreamFilter}
            onChange={(e) => setSelectedStreamFilter(e.target.value as 'All' | 'available' | StreamStatus)}
            className="px-2.5 py-1.5 text-xs rounded-lg bg-neutral-50 dark:bg-[#111315] border border-neutral-200 dark:border-[#2A3038] text-neutral-700 dark:text-neutral-300"
          >
            <option value="All">Stream: Any status</option>
            <option value="available">Has stream URL</option>
            <option value="verified">Stream verified</option>
            <option value="reachable">Reachable, playback unverified</option>
            <option value="failed">Failed streams</option>
            <option value="timeout">Timeout</option>
            <option value="unsupported">Unsupported format</option>
            <option value="authentication_required">Authentication required</option>
            <option value="unavailable">Stream unavailable</option>
            <option value="untested">Untested streams</option>
            <option value="not_tested">Not tested</option>
          </select>

          <div className="inline-flex items-center p-0.5 rounded-lg bg-neutral-100 dark:bg-[#111315] border border-neutral-200 dark:border-[#2A3038]">
            {(['All', 'national', 'local'] as const).map((sc) => (
              <button
                key={sc}
                type="button"
                onClick={() => setSelectedScope(sc)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  selectedScope === sc
                    ? 'bg-white dark:bg-[#232830] text-neutral-900 dark:text-neutral-100 shadow-xs'
                    : 'text-neutral-600 dark:text-neutral-400'
                }`}
              >
                {sc === 'All' ? 'All Feeds' : sc === 'national' ? 'National' : 'Local'}
              </button>
            ))}
          </div>

          <label className="inline-flex items-center gap-2 px-2.5 py-1.5 text-xs rounded-lg border border-neutral-200 dark:border-[#2A3038] text-neutral-700 dark:text-neutral-300 cursor-pointer select-none whitespace-nowrap">
            <input
              type="checkbox"
              checked={includeInternational}
              onChange={(event) => setIncludeInternational(event.target.checked)}
              className="w-3.5 h-3.5 rounded accent-emerald-600"
            />
            <span>Include international feeds</span>
          </label>

          <select
            aria-label="Discovery batch size"
            value={batchSize}
            onChange={(e) => setBatchSize(Number(e.target.value) as 25 | 50 | 100)}
            className="px-2.5 py-1.5 text-xs rounded-lg bg-neutral-50 dark:bg-[#111315] border border-neutral-200 dark:border-[#2A3038] text-neutral-700 dark:text-neutral-300"
          >
            <option value={25}>Batch: 25 feeds</option>
            <option value={50}>Batch: 50 feeds</option>
            <option value={100}>Batch: 100 feeds</option>
          </select>

          <label className="inline-flex items-center gap-2 px-2.5 py-1.5 text-xs rounded-lg border border-neutral-200 dark:border-[#2A3038] text-neutral-700 dark:text-neutral-300 cursor-pointer select-none whitespace-nowrap">
            <input
              type="checkbox"
              checked={exhaustiveDiscovery}
              onChange={(event) => setExhaustiveDiscovery(event.target.checked)}
              className="w-3.5 h-3.5 rounded accent-emerald-600"
            />
            <span>Exhaustive discovery</span>
          </label>

          <div className="flex-1" />

          {/* Select Entire Category Dropdown */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setCategorySelectOpen((o) => !o)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-neutral-200 dark:border-[#2D333B] text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-[#232830] whitespace-nowrap"
            >
              <span>Select category</span>
              <ChevronDown className="w-3.5 h-3.5" />
            </button>
            {categorySelectOpen && (
              <div className="absolute right-0 mt-1.5 z-30 w-48 max-h-64 overflow-y-auto rounded-xl bg-white dark:bg-[#191D21] border border-neutral-200 dark:border-[#2D333B] shadow-xl p-1.5">
                {(catalogCategories as ChannelCategory[]).map((cat) => {
                  const count = channels.filter(
                    (c) =>
                      c.category === cat &&
                      (selectedCountries.length === 0 || selectedCountries.includes(c.countryCode))
                  ).length;
                  if (count === 0) return null;
                  return (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => handleSelectEntireCategory(cat)}
                      className="w-full flex items-center justify-between px-2.5 py-1.5 text-xs rounded-md hover:bg-neutral-100 dark:hover:bg-[#232830] text-neutral-800 dark:text-neutral-200"
                    >
                      <span>{cat}</span>
                      <span className="font-mono tabular-nums text-neutral-400">{count}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {hasActiveFilters && (
            <button
              type="button"
              onClick={resetFilters}
              className="inline-flex items-center gap-1 text-xs font-medium text-neutral-500 hover:text-neutral-900 dark:hover:text-neutral-100 px-2 py-1 whitespace-nowrap"
            >
              <X className="w-3.5 h-3.5" />
              <span>Reset filters</span>
            </button>
          )}
        </div>
      </div>

      {/* Results Summary Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-neutral-600 dark:text-neutral-400">
        <div className="flex flex-wrap items-center gap-3">
          <label className="inline-flex items-center gap-2 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={allFilteredSelected}
              onChange={handleToggleSelectAllFiltered}
              className="w-4 h-4 rounded border-neutral-300 dark:border-[#3A424D] accent-emerald-600"
            />
            <span className="font-medium text-neutral-800 dark:text-neutral-200">
              Select current page ({filteredChannels.length})
            </span>
          </label>
          <button
            type="button"
            onClick={handleSelectAllMatching}
            disabled={selectAllLoading || catalogPending || total === 0}
            className="font-medium text-emerald-700 dark:text-emerald-400 hover:underline disabled:opacity-50 whitespace-nowrap"
          >
            {selectAllLoading ? 'Loading matching feeds…' : `Select all ${total} matching results`}
          </button>
          <span className="text-neutral-300 dark:text-neutral-700">·</span>
          <span className="tabular-nums">
            {loading ? 'Loading catalog…' : (!catalog && loadError) ||
              (total > 0 ? `Showing ${pageStart}–${pageEnd} of ${total} feeds · Page ${displayedPage + 1}` : 'No matching feeds')}
          </span>
        </div>

        {selectedCountries.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <span>Countries:</span>
            {selectedCountries.map((code) => {
              const info = COUNTRIES.find((c) => c.code === code);
              return (
                <button
                  key={code}
                  onClick={() => toggleCountry(code)}
                  className="inline-flex items-center gap-1 text-xs text-neutral-800 dark:text-neutral-200 hover:text-rose-600 dark:hover:text-rose-400"
                >
                  <span>
                    {info?.flag} {info?.name}
                  </span>
                  <X className="w-3 h-3" />
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Pagination & filtered bulk actions */}
      <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={total === 0}
            onClick={handleTestAllFiltered}
            className="px-3 py-1.5 text-xs font-medium rounded-lg border border-neutral-200 dark:border-[#2D333B] text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-[#232830] disabled:opacity-40"
          >
            Test all {total.toLocaleString()} filtered feeds
          </button>
          <span className="text-neutral-400 dark:text-neutral-500">
            Background validation keeps running when you change pages or close this browser.
          </span>
        </div>
        <div className="flex items-center gap-3">
          <select
            aria-label="Sort channels"
            value={sort}
            onChange={event => setSort(event.target.value as typeof sort)}
            className="rounded-lg border border-neutral-200 dark:border-[#2D333B] bg-white dark:bg-[#171A1D] px-2 py-1"
          >
            <option value="name_asc">Name A–Z</option>
            <option value="name_desc">Name Z–A</option>
          </select>
          <button disabled={page === 0 || catalogPending} onClick={() => setPage(page - 1)}>Previous</button>
          <button disabled={!more || catalogPending} onClick={() => setPage(page + 1)}>Next</button>
        </div>
      </div>
      {!catalog ? null : filteredChannels.length === 0 ? (
        <div className="premium-card border border-neutral-200 dark:border-[#242930] p-12 text-center">
          <p className="text-base font-display font-semibold text-neutral-900 dark:text-neutral-100">
            No channels match your filters
          </p>
          <p className="mt-1.5 text-sm text-neutral-500 dark:text-neutral-400 max-w-md mx-auto">
            Try clearing one or more country, category, or EPG status filters to broaden your discovery results.
          </p>
          <button
            onClick={resetFilters}
            className="mt-4 px-4 py-2 text-sm font-medium rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white transition-colors"
          >
            Reset all filters
          </button>
        </div>
      ) : viewMode === 'table' ? (
        /* Table View */
        <div className="premium-card border border-neutral-200 dark:border-[#242930] overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-neutral-200 dark:border-[#242930] bg-neutral-50/70 dark:bg-[#14171A] text-xs font-medium text-neutral-500 dark:text-neutral-400">
                  <th className="py-3 pl-4 pr-2 w-10">
                    <span className="sr-only">Select</span>
                  </th>
                  <th className="py-3 px-3">Channel</th>
                  <th className="py-3 px-3">Region & Metadata</th>
                  <th className="py-3 px-3">Stream & EPG Status</th>
                  <th className="py-3 px-3">Now & Next Programme</th>
                  <th className="py-3 px-3 text-right">Guide Span</th>
                  <th className="py-3 pl-3 pr-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-200 dark:divide-[#242930] text-sm">
                {filteredChannels.map((ch) => {
                  const isSelected = selectedIds.has(ch.id);
                  const progs = programmesByChannel[ch.id] ?? [];
                  const { current, next } = getChannelCurrentAndNext(ch, progs);
                  const providerLabel = formatChannelProviderLabel(ch);
                  const feedFlag = ch.feed.countryFlag || ch.countryFlag;
                  const feedCountry = ch.feed.countryName || ch.countryName;
                  const feedRegion = [feedCountry, ch.feed.regionLabel].filter(Boolean).join(' · ');
                  const foreignFeed = Boolean(ch.feed.countryCode && ch.feed.countryCode !== ch.countryCode);

                  return (
                    <tr
                      key={ch.id}
                      className={`transition-colors ${
                        isSelected
                          ? 'bg-emerald-500/6 dark:bg-emerald-500/8'
                          : 'hover:bg-neutral-50 dark:hover:bg-[#1B1F24]'
                      }`}
                    >
                      <td className="py-3 pl-4 pr-2 align-middle">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => toggleChannelSelection(ch.id)}
                          aria-label={`Select ${ch.name}`}
                          className="w-4 h-4 rounded border-neutral-300 dark:border-[#3A424D] accent-emerald-600 cursor-pointer"
                        />
                      </td>

                      {/* Channel */}
                      <td className="py-3 px-3 align-middle">
                        <button
                          onClick={() => openChannelDetails(ch.id)}
                          className="flex items-center gap-3 text-left group min-w-[190px]"
                        >
                          <ChannelLogo
                            logoText={ch.logoText}
                          url={ch.logoUrl}
                            accent={ch.logoAccent}
                            bg={ch.logoBg}
                            size="sm"
                          />
                          <div className="min-w-0">
                            <p className="font-semibold text-neutral-900 dark:text-neutral-100 group-hover:text-emerald-600 dark:group-hover:text-emerald-400 truncate">
                              {ch.name}
                            </p>
                            <p className="text-xs text-neutral-500 dark:text-neutral-400 font-mono truncate">
                              {ch.id}
                            </p>
                          </div>
                        </button>
                      </td>

                      {/* Feed country / channel parent / category / lang / res */}
                      <td className="py-3 px-3 align-middle">
                        <div className="text-xs text-neutral-800 dark:text-neutral-200 whitespace-nowrap">
                          <span>{feedFlag}</span>{' '}
                          <span className="font-medium">Feed: {feedRegion || 'Unknown region'}</span>
                          {foreignFeed && (
                            <span className="ml-1.5 text-[10px] font-medium text-amber-700 dark:text-amber-400">
                              international
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 text-xs text-neutral-500 dark:text-neutral-400 whitespace-nowrap">
                          <span>{ch.countryFlag} {ch.countryName}</span>
                          <span className="mx-1.5">·</span>
                          <span>{ch.category}</span>
                        </div>
                        <div className="mt-0.5 text-xs text-neutral-500 dark:text-neutral-400 whitespace-nowrap font-mono tabular-nums">
                          <span>{ch.language}</span>
                          <span className="mx-1.5">·</span>
                          <span>{ch.resolution}</span>
                          <span className="mx-1.5">·</span>
                          <span className="capitalize">{ch.scope}</span>
                        </div>
                      </td>

                      {/* Stream & EPG Status */}
                      <td className="py-3 px-3 align-middle">
                        <div className="flex flex-col gap-1">
                          <div className="flex items-center gap-2">
                            <StreamStatusIndicator status={ch.streamStatus} />
                            <ReliabilityIndicator score={ch.streamReliability?.score}
                              unstable={ch.streamReliability?.unstable} />
                          </div>
                          {ch.lastValidatedAt && (
                            <span className="text-[11px] text-neutral-400 dark:text-neutral-500">
                              Tested {formatRelativeTime(ch.lastValidatedAt)}
                            </span>
                          )}
                          <div className="flex flex-wrap items-center gap-1.5">
                            <EpgStatusIndicator status={ch.epgStatus} classification={ch.epgClassification} />
                            <EpgConfidenceIndicator
                              confidence={ch.epgConfidence}
                              potentialMismatch={ch.epgPotentialMismatch}
                              userVerified={ch.epgUserVerified}
                              compact
                            />
                            {providerLabel !== 'None' && (
                              <span className="text-xs text-neutral-400 dark:text-neutral-500">
                                · {providerLabel}
                              </span>
                            )}
                          </div>
                          {ch.epgMatchStatus && (
                            <div className="flex items-center gap-1.5">
                              <MatchStatusIndicator status={ch.epgMatchStatus} compact />
                              {ch.epgMappingLocked && (
                                <span className="inline-flex items-center gap-0.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                                  <Lock className="w-3 h-3" />
                                  Locked
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      </td>

                      {/* Current & Next Programme */}
                      <td className="py-3 px-3 align-middle max-w-[280px]">
                        {current ? (
                          <div className="space-y-0.5">
                            <p className="text-xs font-medium text-neutral-900 dark:text-neutral-100 truncate">
                              <span className="font-mono tabular-nums text-emerald-600 dark:text-emerald-400 mr-1.5">
                                {formatClockTime(current.startTime)}
                              </span>
                              {current.title}
                            </p>
                            {next && (
                              <p className="text-xs text-neutral-500 dark:text-neutral-400 truncate">
                                <span className="font-mono tabular-nums mr-1.5">
                                  Next {formatClockTime(next.startTime)}
                                </span>
                                {next.title}
                              </p>
                            )}
                          </div>
                        ) : next ? (
                          <div className="space-y-0.5">
                            <p className="text-xs font-medium text-neutral-500 dark:text-neutral-400">
                              No programme airing now
                            </p>
                            <p className="text-xs text-neutral-700 dark:text-neutral-300 truncate">
                              <span className="font-mono tabular-nums mr-1.5">
                                Next {formatClockTime(next.startTime)}
                              </span>
                              {next.title}
                            </p>
                            <p className="text-[11px] text-emerald-700 dark:text-emerald-400">
                              Verified future schedule
                            </p>
                          </div>
                        ) : ch.scheduleDurationHours > 0 || ch.epgStatus === 'verified' ? (
                          <div className="space-y-0.5">
                            <p className="text-xs font-medium text-neutral-600 dark:text-neutral-300">
                              Verified guide available
                            </p>
                            <p className="text-[11px] text-neutral-400 dark:text-neutral-500">
                              No current or upcoming programme in the cached window
                            </p>
                          </div>
                        ) : (
                          <p className="text-xs text-neutral-400 dark:text-neutral-500">
                            No verified schedule available
                          </p>
                        )}
                      </td>

                      {/* Schedule Span */}
                      <td className="py-3 px-3 align-middle text-right font-mono tabular-nums text-xs text-neutral-700 dark:text-neutral-300 whitespace-nowrap">
                        {ch.scheduleDurationHours > 0 ? `${ch.scheduleDurationHours}h` : '—'}
                      </td>

                      {/* Actions */}
                      <td className="py-3 pl-3 pr-4 align-middle text-right">
                        <div className="inline-flex items-center gap-1">
                          <button
                            onClick={() => openChannelDetails(ch.id)}
                            className="p-1.5 rounded-lg text-neutral-500 hover:text-neutral-900 dark:hover:text-neutral-100 hover:bg-neutral-100 dark:hover:bg-[#232830]"
                            title="Preview channel & 3-day EPG"
                            aria-label={`Preview ${ch.name}`}
                          >
                            <Eye className="w-4 h-4" />
                          </button>
                          <button
                            onClick={() => handleSingleTestStream(ch)}
                            disabled={testingChannelId === ch.id}
                            className="p-1.5 rounded-lg text-neutral-500 hover:text-emerald-600 dark:hover:text-emerald-400 hover:bg-neutral-100 dark:hover:bg-[#232830] disabled:opacity-40"
                            title="Test stream availability"
                            aria-label={`Test stream for ${ch.name}`}
                          >
                            <RefreshCw
                              className={`w-4 h-4 ${testingChannelId === ch.id ? 'animate-spin' : ''}`}
                            />
                          </button>
                          <button
                            onClick={() => openSmartEpgMatcher({ channelId: ch.id })}
                            className="p-1.5 rounded-lg text-neutral-500 hover:text-emerald-600 dark:hover:text-emerald-400 hover:bg-neutral-100 dark:hover:bg-[#232830]"
                            title="Smart EPG Matching & schedule comparison"
                            aria-label={`Smart EPG matching for ${ch.name}`}
                          >
                            <Sparkles className="w-4 h-4" />
                          </button>
                          <button
                            onClick={() => handleSingleFindEpg(ch)}
                            disabled={findingEpgId === ch.id}
                            className="p-1.5 rounded-lg text-neutral-500 hover:text-emerald-600 dark:hover:text-emerald-400 hover:bg-neutral-100 dark:hover:bg-[#232830] disabled:opacity-40"
                            title="Quick auto-find verified EPG"
                            aria-label={`Find EPG for ${ch.name}`}
                          >
                            <CalendarSearch
                              className={`w-4 h-4 ${findingEpgId === ch.id ? 'animate-pulse' : ''}`}
                            />
                          </button>
                          <button
                            onClick={() => openAddToPlaylist([ch.id])}
                            className="p-1.5 rounded-lg text-neutral-500 hover:text-emerald-600 dark:hover:text-emerald-400 hover:bg-neutral-100 dark:hover:bg-[#232830]"
                            title="Add to playlist"
                            aria-label={`Add ${ch.name} to playlist`}
                          >
                            <Plus className="w-4 h-4" />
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
      ) : (
        /* Grid View */
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {filteredChannels.map((ch) => {
            const isSelected = selectedIds.has(ch.id);
            const progs = programmesByChannel[ch.id] ?? [];
            const { current, next } = getChannelCurrentAndNext(ch, progs);
            const providerLabel = formatChannelProviderLabel(ch);
            const feedFlag = ch.feed.countryFlag || ch.countryFlag;
            const feedCountry = ch.feed.countryName || ch.countryName;
            const feedRegion = [feedCountry, ch.feed.regionLabel].filter(Boolean).join(' · ');

            return (
              <div
                key={ch.id}
                className={`premium-card border transition-colors p-5 flex flex-col justify-between ${
                  isSelected
                    ? 'border-emerald-500 ring-1 ring-emerald-500/30'
                    : 'border-neutral-200 dark:border-[#242930] hover:border-neutral-300 dark:hover:border-[#323942]'
                }`}
              >
                <div>
                  <div className="flex items-start justify-between gap-3">
                    <button
                      onClick={() => openChannelDetails(ch.id)}
                      className="flex items-center gap-3 text-left min-w-0 group"
                    >
                      <ChannelLogo
                        logoText={ch.logoText}
                          url={ch.logoUrl}
                        accent={ch.logoAccent}
                        bg={ch.logoBg}
                        size="md"
                      />
                      <div className="min-w-0">
                        <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 group-hover:text-emerald-600 dark:group-hover:text-emerald-400 truncate">
                          {ch.name}
                        </h3>
                        <p className="mt-0.5 text-xs text-neutral-500 dark:text-neutral-400 truncate">
                          {feedFlag} Feed: {feedRegion} · {ch.category} · {ch.resolution}
                        </p>
                        <p className="text-[11px] text-neutral-400 dark:text-neutral-500 truncate">
                          Channel: {ch.countryFlag} {ch.countryName}
                        </p>
                      </div>
                    </button>

                    <input
                      type="checkbox"
                      checked={isSelected}
                      onChange={() => toggleChannelSelection(ch.id)}
                      aria-label={`Select ${ch.name}`}
                      className="mt-1 w-4 h-4 rounded border-neutral-300 dark:border-[#3A424D] accent-emerald-600 cursor-pointer shrink-0"
                    />
                  </div>

                  {/* Metadata Line */}
                  <div className="mt-3 text-xs text-neutral-500 dark:text-neutral-400 flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span>{ch.language}</span>
                    <span>·</span>
                    <span className="capitalize">{ch.scope}</span>
                    <span>·</span>
                    <span>EPG: {providerLabel}</span>
                    {ch.scheduleDurationHours > 0 && (
                      <>
                        <span>·</span>
                        <span className="font-mono tabular-nums">{ch.scheduleDurationHours}h guide</span>
                      </>
                    )}
                  </div>

                  {/* Statuses */}
                  <div className="mt-3 pt-3 border-t border-neutral-100 dark:border-[#22272E] flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-col gap-0.5">
                      <div className="flex items-center gap-2">
                        <StreamStatusIndicator status={ch.streamStatus} />
                        <ReliabilityIndicator score={ch.streamReliability?.score}
                          unstable={ch.streamReliability?.unstable} />
                      </div>
                      {ch.lastValidatedAt && (
                        <span className="text-[11px] text-neutral-400 dark:text-neutral-500">
                          Tested {formatRelativeTime(ch.lastValidatedAt)}
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <EpgStatusIndicator status={ch.epgStatus} />
                      <EpgConfidenceIndicator
                        confidence={ch.epgConfidence}
                        potentialMismatch={ch.epgPotentialMismatch}
                        userVerified={ch.epgUserVerified}
                        compact
                      />
                    </div>
                  </div>
                  {ch.epgMatchStatus && (
                    <div className="mt-2 flex items-center justify-between gap-2 text-xs">
                      <MatchStatusIndicator status={ch.epgMatchStatus} compact />
                      {ch.epgMappingLocked && (
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                          <Lock className="w-3 h-3" />
                          Locked
                        </span>
                      )}
                    </div>
                  )}

                  {/* Current & Next Programme */}
                  <div className="mt-3 pt-3 border-t border-neutral-100 dark:border-[#22272E] min-h-[44px]">
                    {current ? (
                      <>
                        <p className="text-xs font-medium text-neutral-900 dark:text-neutral-100 truncate">
                          <span className="font-mono tabular-nums text-emerald-600 dark:text-emerald-400 mr-1.5">
                            {formatClockTime(current.startTime)}
                          </span>
                          {current.title}
                        </p>
                        {next && (
                          <p className="mt-0.5 text-xs text-neutral-500 dark:text-neutral-400 truncate">
                            Next {formatClockTime(next.startTime)} · {next.title}
                          </p>
                        )}
                      </>
                    ) : next ? (
                      <>
                        <p className="text-xs font-medium text-neutral-500 dark:text-neutral-400">
                          No programme airing now
                        </p>
                        <p className="mt-0.5 text-xs text-neutral-700 dark:text-neutral-300 truncate">
                          Next {formatClockTime(next.startTime)} · {next.title}
                        </p>
                        <p className="mt-0.5 text-[11px] text-emerald-700 dark:text-emerald-400">
                          Verified future schedule
                        </p>
                      </>
                    ) : ch.scheduleDurationHours > 0 || ch.epgStatus === 'verified' ? (
                      <p className="text-xs text-neutral-500 dark:text-neutral-400">
                        Verified guide · no current or upcoming programme in the cached window
                      </p>
                    ) : (
                      <p className="text-xs text-neutral-400 dark:text-neutral-500">
                        No verified EPG schedule available
                      </p>
                    )}
                  </div>
                </div>

                {/* Card Actions */}
                <div className="mt-4 pt-3 border-t border-neutral-100 dark:border-[#22272E] flex items-center justify-between gap-2">
                  <button
                    onClick={() => openChannelDetails(ch.id)}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-neutral-700 dark:text-neutral-300 hover:text-emerald-600 dark:hover:text-emerald-400 whitespace-nowrap"
                  >
                    <Play className="w-3.5 h-3.5" />
                    <span>Preview & EPG</span>
                  </button>

                  <div className="flex items-center gap-1">
                    <button
                      onClick={() => handleSingleTestStream(ch)}
                      disabled={testingChannelId === ch.id}
                      className="px-2 py-1 text-xs font-medium rounded-md text-neutral-600 dark:text-neutral-400 hover:bg-neutral-100 dark:hover:bg-[#232830] whitespace-nowrap"
                    >
                      Test
                    </button>
                    <button
                      onClick={() => openSmartEpgMatcher({ channelId: ch.id })}
                      className="px-2 py-1 text-xs font-medium rounded-md text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-[#232830] whitespace-nowrap"
                    >
                      Match EPG
                    </button>
                    <button
                      onClick={() => openAddToPlaylist([ch.id])}
                      className="px-2.5 py-1 text-xs font-medium rounded-md bg-emerald-600/12 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-600/20 whitespace-nowrap"
                    >
                      + Playlist
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Floating Selection Toolbar */}
      {selectedArray.length > 0 && (
        <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-40 w-[calc(100%-2rem)] max-w-3xl rounded-xl bg-neutral-900 dark:bg-[#1D2228] text-white border border-neutral-700 dark:border-[#343C46] shadow-2xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className="text-sm font-semibold font-mono tabular-nums text-emerald-400">
              {selectedArray.length} selected
            </span>
            <button
              onClick={() => setSelectedIds(new Set())}
              className="text-xs text-neutral-400 hover:text-white underline-offset-2 hover:underline whitespace-nowrap"
            >
              Clear
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => runBulkStreamValidation(selectedArray, `Validate ${selectedArray.length} Selected Streams`)}
              className="px-3 py-1.5 text-xs font-medium rounded-lg bg-white/10 hover:bg-white/15 text-neutral-100 transition-colors whitespace-nowrap"
            >
              Test Streams
            </button>
            <button
              onClick={() => runFindWorkingChannelsWithEpg(
                { ...activeFilters, epg_status: 'All', stream_status: 'All' },
                `Find working channels with EPG among ${selectedArray.length} selected`,
                selectedArray,
                batchSize,
                exhaustiveDiscovery
              )}
              className="px-3 py-1.5 text-xs font-medium rounded-lg bg-white/10 hover:bg-white/15 text-neutral-100 transition-colors whitespace-nowrap"
            >
              Find Working + EPG
            </button>
            <button
              onClick={() => runFindMissingEpgJob(selectedArray, `Find EPG for ${selectedArray.length} Channels`)}
              className="px-3 py-1.5 text-xs font-medium rounded-lg bg-white/10 hover:bg-white/15 text-neutral-100 transition-colors whitespace-nowrap"
            >
              Find EPG
            </button>
            <button
              onClick={() => openAddToPlaylist(selectedArray)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg bg-white/12 hover:bg-white/20 text-white transition-colors whitespace-nowrap"
            >
              <ListPlus className="w-3.5 h-3.5" />
              <span>Add to Playlist</span>
            </button>
            <button
              onClick={() => {
                setAssignment(DEFAULT_ASSIGNMENT);
                setCreateModalChannelIds(selectedArray);
                setNewPlaylistName('');
                setNewPlaylistDesc('');
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-lg bg-emerald-500 hover:bg-emerald-600 text-neutral-950 transition-colors whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Create New Playlist</span>
            </button>
          </div>
        </div>
      )}

      {/* Add to Existing Playlist Modal */}
      {addModalChannelIds && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-[2px] p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md premium-card border border-neutral-200 dark:border-[#272C33] p-6 shadow-xl">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-display font-semibold text-neutral-900 dark:text-neutral-100">
                  Add to Existing Playlist
                </h3>
                <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
                  Adding {addModalChannelIds.length} channel{addModalChannelIds.length === 1 ? '' : 's'}
                </p>
              </div>
              <button
                disabled={savingPlaylist}
                onClick={() => setAddModalChannelIds(null)}
                className="p-1.5 rounded-lg text-neutral-500 hover:bg-neutral-100 dark:hover:bg-[#232830]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="mt-4">
              <PlaylistOrganizationSelect value={assignment} onChange={setAssignment}
                folders={playlistPickerFolders(playlists)} disabled={savingPlaylist} />
            </div>
            <div className="mt-4 space-y-2 max-h-64 overflow-y-auto">
              {playlists.map((pl) => {
                const destination = assignmentForPlaylist(assignment, pl.id);
                return (
                <button
                  key={pl.id}
                  disabled={savingPlaylist || !destination}
                  onClick={async () => {
                    if (!destination) return;
                    setSavingPlaylist(true);
                    const added = await addChannelsToPlaylist(pl.id, addModalChannelIds, destination);
                    setSavingPlaylist(false);
                    if (added !== null) setAddModalChannelIds(null);
                  }}
                  className="w-full flex items-center justify-between gap-3 p-3 rounded-lg border border-neutral-200 dark:border-[#2A3038] hover:border-emerald-500/60 hover:bg-neutral-50 dark:hover:bg-[#1F242A] text-left transition-colors"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-neutral-900 dark:text-neutral-100 truncate">
                      {pl.name}
                    </p>
                    <p className="text-xs text-neutral-500 dark:text-neutral-400 font-mono tabular-nums">
                      {pl.items.length} channels · /{pl.slug}
                    </p>
                  </div>
                  <Plus className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                </button>
                );
              })}
              {playlists.length === 0 && (
                <p className="text-xs text-neutral-500 py-4 text-center">
                  {stateReady ? 'No playlists exist yet. Create one below.' : 'Loading playlists…'}
                </p>
              )}
            </div>

            <div className="mt-4 pt-4 border-t border-neutral-200 dark:border-[#242930] flex items-center justify-between">
              <button
                onClick={() => {
                  if (savingPlaylist) return;
                  const ids = addModalChannelIds;
                  setAddModalChannelIds(null);
                  if (assignment.organization === 'folder') setAssignment(DEFAULT_ASSIGNMENT);
                  setCreateModalChannelIds(ids);
                }}
                className="text-xs font-medium text-emerald-600 dark:text-emerald-400 hover:underline"
              >
                + Create new playlist instead
              </button>
              <button
                disabled={savingPlaylist}
                onClick={() => setAddModalChannelIds(null)}
                className="px-3.5 py-1.5 text-xs font-medium rounded-lg border border-neutral-200 dark:border-[#2D333B] text-neutral-700 dark:text-neutral-300"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Create New Playlist Modal */}
      {createModalChannelIds && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-[2px] p-4"
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={handleCreatePlaylistSubmit}
            className="w-full max-w-md premium-card border border-neutral-200 dark:border-[#272C33] p-6 shadow-xl space-y-4"
          >
            <div className="flex items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-display font-semibold text-neutral-900 dark:text-neutral-100">
                  Create Playlist
                </h3>
                <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
                  Including {createModalChannelIds.length} selected channel
                  {createModalChannelIds.length === 1 ? '' : 's'}
                </p>
              </div>
              <button
                type="button"
                disabled={savingPlaylist}
                onClick={() => setCreateModalChannelIds(null)}
                className="p-1.5 rounded-lg text-neutral-500 hover:bg-neutral-100 dark:hover:bg-[#232830]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div>
              <label className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1.5">
                Playlist Name
              </label>
              <input
                type="text"
                required
                value={newPlaylistName}
                onChange={(e) => setNewPlaylistName(e.target.value)}
                placeholder="e.g., Weekend Sports & World News"
                className="w-full px-3 py-2 text-sm rounded-lg bg-neutral-50 dark:bg-[#111315] border border-neutral-200 dark:border-[#2A3038] text-neutral-900 dark:text-neutral-100 focus:outline-none focus:border-emerald-500"
                autoFocus
              />
            </div>
            <PlaylistOrganizationSelect value={assignment} onChange={setAssignment} disabled={savingPlaylist} />


            <div>
              <label className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1.5">
                Description (optional)
              </label>
              <textarea
                rows={2}
                value={newPlaylistDesc}
                onChange={(e) => setNewPlaylistDesc(e.target.value)}
                placeholder="Notes about included regions or target IPTV player…"
                className="w-full px-3 py-2 text-sm rounded-lg bg-neutral-50 dark:bg-[#111315] border border-neutral-200 dark:border-[#2A3038] text-neutral-900 dark:text-neutral-100 focus:outline-none focus:border-emerald-500"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={savingPlaylist}
                onClick={() => setCreateModalChannelIds(null)}
                className="px-4 py-2 text-sm font-medium rounded-lg border border-neutral-200 dark:border-[#2D333B] text-neutral-700 dark:text-neutral-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingPlaylist}
                className="px-4 py-2 text-sm font-medium rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white"
              >
                Create & Open Editor
              </button>
            </div>
          </form>
        </div>
      )}
      <ConfirmDialog
        open={pendingSearch !== null}
        title={pendingSearch?.title ?? ''}
        description={pendingSearch?.description ?? ''}
        confirmLabel={pendingSearch?.confirmLabel ?? 'Start'}
        onCancel={() => setPendingSearch(null)}
        onConfirm={() => {
          const action = pendingSearch;
          setPendingSearch(null);
          action?.start();
        }}
      />
    </div>
  );
};
