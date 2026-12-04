import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { apiClient, request } from '../services/apiClient';
import { createRefreshQueue, retainEqual } from '../services/liveRefresh';
import { useLiveRefresh } from '../services/useLiveRefresh';
import { usePreference } from '../services/preferences';
import { slugify } from '../services/playlistSerializer';
import { resolvePlaylistItemEpgConfig } from '../services/smartEpgMatcher';
import type { CountryInfo } from '../types/iptv';
import {
  ActivityLogEntry,
  AppSettings,
  BackgroundJob,
  Channel,
  ChannelEpgMappingConfig,
  Deployment,
  DiscoveryResult,
  DiscoverySummary,
  EpgMatchSuggestion,
  EpgProgramme,
  EpgProviderMatch,
  JobType,
  LogCategory,
  LogSeverity,
  PageId,
  Playlist,
  PlaylistItem,
  StreamSource,
} from '../types/iptv';

export interface ToastMessage {
  id: string;
  title: string;
  description?: string;
  tone: 'success' | 'info' | 'warning' | 'error';
}

interface AppContextValue {
  activePage: PageId;
  setActivePage: (page: PageId) => void;
  // Contextual navigation helpers
  selectedPlaylistId: string | null;
  setSelectedPlaylistId: (id: string | null) => void;
  deployWizardPlaylistId: string | null;
  openDeployWizardForPlaylist: (playlistId: string | null) => void;
  logFilterRelatedId: string | null;
  openLogsForRelated: (relatedId: string | null) => void;
  detailChannelId: string | null;
  openChannelDetails: (channelId: string | null) => void;
  smartMatchTarget: { channelId: string; playlistId?: string; itemId?: string } | null;
  openSmartEpgMatcher: (
    target: { channelId: string; playlistId?: string; itemId?: string } | null
  ) => void;

  // Data collections
  channels: Channel[];
  countries: CountryInfo[];
  catalogCategories: string[];
  catalogLanguages: string[];
  rememberChannels: (channels: Channel[]) => void;
  importPlaylist: (input: { name?: string; text?: string; url?: string; starter?: boolean }) => Promise<Playlist>;

  channelMap: Record<string, Channel>;
  programmesByChannel: Record<string, EpgProgramme[]>;
  playlists: Playlist[];
  deployments: Deployment[];
  jobs: BackgroundJob[];
  discovery: DiscoverySummary | null;
  activityReady: boolean;
  logs: ActivityLogEntry[];
  settings: AppSettings;
  toasts: ToastMessage[];

  // Toast actions
  pushToast: (title: string, tone?: ToastMessage['tone'], description?: string) => void;
  dismissToast: (id: string) => void;

  // Logging
  addLog: (
    severity: LogSeverity,
    category: LogCategory,
    title: string,
    message: string,
    options?: { relatedId?: string; details?: Record<string, string | number | boolean> }
  ) => void;
  clearLogs: () => void;

  // Channel mutations & jobs
  testChannelStream: (channelId: string, streamId?: string) => Promise<void>;
  findChannelEpg: (channelId: string) => Promise<void>;
  selectChannelStream: (channelId: string, streamId: string) => void;
  selectChannelEpgProvider: (channelId: string, providerId: string) => void;
  updateChannelMapping: (
    channelId: string,
    updates: { xmltvChannelId?: string; timezoneOffsetHours?: number; timezone?: string }
  ) => void;
  addChannelStreamSources: (channelId: string, newStreams: StreamSource[], selectFirst?: boolean) => void;
  addChannelEpgProviders: (channelId: string, newProviders: EpgProviderMatch[], selectFirst?: boolean) => void;

  // Smart EPG Matching (channel-level & independent playlist-level)
  applySmartEpgMapping: (params: {
    channelId: string;
    playlistId?: string;
    itemId?: string;
    suggestion: EpgMatchSuggestion;
    lock?: boolean;
    fallbackProviderIds?: string[];
  }) => void;
  updateSmartEpgConfig: (params: {
    channelId: string;
    playlistId?: string;
    itemId?: string;
    patch: Partial<ChannelEpgMappingConfig>;
  }) => void;
  removeSmartEpgMapping: (params: {
    channelId: string;
    playlistId?: string;
    itemId?: string;
  }) => void;
  resetToAutoSmartEpgMapping: (params: {
    channelId: string;
    playlistId?: string;
    itemId?: string;
  }) => void;
  runPlaylistSmartEpgBulkAction: (
    playlistId: string,
    action: 'find_missing' | 'validate_existing' | 'approve_exact' | 'identify_incorrect'
  ) => { flaggedItemIds: string[]; summary: string };

  // Bulk background jobs (continue running across page switches)
  runBulkStreamValidation: (channelIds: string[], label?: string, filters?: Record<string, unknown>) => string;
  runFindMissingEpgJob: (channelIds?: string[], label?: string, filters?: Record<string, unknown>) => string;
  runDiscoverChannelsWithEpgJob: (countryCodes: string[], category?: string, filters?: Record<string, unknown>, label?: string, batchSize?: number, exhaustive?: boolean) => string;
  runFindWorkingChannelsWithEpg: (filters: Record<string, unknown>, label?: string, channelIds?: string[], batchSize?: number, exhaustive?: boolean) => string;
  pauseDiscovery: (runId: string) => void;
  resumeDiscovery: (runId: string) => void;
  fetchDiscoveryResults: (runId: string, filter: string, page?: number, pageSize?: number, selectAll?: boolean, signal?: AbortSignal) =>
    Promise<{ runId: string; filter: string; total: number; results: DiscoveryResult[]; page?: number; pageSize?: number }>;
  cancelJob: (jobId: string) => void;
  cancelAllSearches: () => void;
  clearJobHistory: () => void;

  // Playlist actions
  createPlaylist: (data: {
    name: string;
    description: string;
    slug?: string;
    coverAccent?: string;
    iconName?: Playlist['iconName'];
    channelIds?: string[];
    items?: PlaylistItem[];
  }) => Playlist;
  updatePlaylist: (playlistId: string, updater: (prev: Playlist) => Playlist) => void;
  addChannelsToPlaylist: (playlistId: string, channelIds: string[]) => number;
  duplicatePlaylist: (playlistId: string) => Playlist | null;
  deletePlaylist: (playlistId: string) => void;

  // Deployment actions
  createDeployment: (
    config: Omit<
      Deployment,
      | 'id'
      | 'status'
      | 'channelCount'
      | 'workingStreams'
      | 'epgCoveragePct'
      | 'lastRefreshedAt'
      | 'nextScheduledRefreshAt'
      | 'createdAt'
      | 'updatedAt'
      | 'currentVersion'
      | 'versions'
      | 'provenance'
    >
  ) => Deployment;
  updateDeployment: (deploymentId: string, patch: Partial<Deployment>) => void;
  refreshDeploymentNow: (deploymentId: string) => void;
  togglePauseDeployment: (deploymentId: string) => void;
  restoreDeploymentVersion: (deploymentId: string, versionId: string) => void;
  deleteDeployment: (deploymentId: string) => void;

  // Settings & backup
  updateSettings: (patch: Partial<AppSettings>) => void;
  refreshCatalog: () => void;
}

const AppContext = createContext<AppContextValue | null>(null);

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [activePage, setActivePage] = usePreference<PageId>('active-page', 'dashboard', true);
  const [selectedPlaylistId, setSelectedPlaylistId] = useState<string | null>(null);
  const [deployWizardPlaylistId, setDeployWizardPlaylistId] = useState<string | null>(null);
  const [logFilterRelatedId, setLogFilterRelatedId] = useState<string | null>(null);
  const [detailChannelId, setDetailChannelId] = useState<string | null>(null);
  const [smartMatchTarget, setSmartMatchTarget] = useState<{
    channelId: string;
    playlistId?: string;
    itemId?: string;
  } | null>(null);

  const defaults: AppSettings = {
    theme: 'system', apiMode: 'backend', apiBasePath: '/api/v1', serverBaseUrl: window.location.origin,
    defaultCountryCode: '', defaultLanguage: 'All', defaultEpgDurationDays: 3,
    autoRefreshIntervalHours: 12, streamValidationTimeoutSec: 8, concurrentValidationLimit: 2,
    includeInternationalFeeds: false,
    epgMatchingMode: 'automatic', authEnabled: false, authUsername: 'admin',
    epgProviders: [], lastAutoRefreshAt: '', nextScheduledRefreshAt: '',
  };
  type ServerState = {
    channels: Channel[];
    playlists: Playlist[];
    deployments: Deployment[];
    settings: Partial<AppSettings>;
    programmesByChannel: Record<string, EpgProgramme[]>;
    catalog?: { countries: CountryInfo[]; categories: {name: string}[]; languages: {name: string}[] };
  };
  const [server, setServer] = useState<ServerState>({
    channels: [], playlists: [], deployments: [], settings: {}, programmesByChannel: {},
  });
  const [discovered, setDiscovered] = useState<Record<string, Channel>>({});
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const pending = useRef(Promise.resolve());
  const mutationCount = useRef(0);
  const stateRef = useRef(server);
  stateRef.current = server;
  const [activity, setActivity] = useState<{
    jobs: BackgroundJob[]; logs: ActivityLogEntry[]; discovery: DiscoverySummary | null;
  }>({ jobs: [], logs: [], discovery: null });
  const [activityReady, setActivityReady] = useState(false);
  const [activityRevision, setActivityRevision] = useState(0);
  const dismissedLogs = useRef(new Set<string>());
  const channelMap = useMemo(() => ({
    ...discovered, ...Object.fromEntries(server.channels.map(channel => [channel.id, channel])),
  }), [server.channels, discovered]);
  const channels = useMemo(() => Object.values(channelMap), [channelMap]);
  const settings = useMemo(() => ({ ...defaults, ...server.settings, apiMode: 'backend' as const,
    apiBasePath: '/api/v1' }), [server.settings]);
  const time = () => new Date().toISOString();
  const pushToast: AppContextValue['pushToast'] = useCallback((title, tone = 'info', description) => {
    const id = crypto.randomUUID?.() ?? `toast-${Date.now()}-${Math.random()}`;
    setToasts(prev => [{ id, title, tone, description }, ...prev].slice(0, 4));
    window.setTimeout(() => setToasts(prev => prev.filter(toast => toast.id !== id)), 5500);
  }, []);
  const dismissToast = (id: string) => setToasts(prev => prev.filter(toast => toast.id !== id));
  const report = useCallback((error: unknown) =>
    pushToast('Request failed', 'error', error instanceof Error ? error.message : String(error)), [pushToast]);
  const [snapshot] = useState(() => {
    let errorShown = false;
    return createRefreshQueue(
      async signal => {
        if (mutationCount.current) return;
        const value = await request<ServerState>('/state?include_activity=false', 'GET', undefined, signal);
        errorShown = false;
        return value;
      },
      value => {
        if (!value || mutationCount.current) return;
        const previous = stateRef.current;
        const next = {
          channels: retainEqual(previous.channels, value.channels),
          playlists: retainEqual(previous.playlists, value.playlists),
          deployments: retainEqual(previous.deployments, value.deployments),
          settings: retainEqual(previous.settings, value.settings),
          programmesByChannel: retainEqual(previous.programmesByChannel, value.programmesByChannel),
          catalog: retainEqual(previous.catalog, value.catalog),
        };
        if ((Object.keys(next) as (keyof ServerState)[]).some(key => next[key] !== previous[key])) {
          stateRef.current = next;
          setServer(next);
        }
      },
      error => {
        if (!errorShown) report(error);
        errorShown = true;
      },
    );
  });
  const refresh = snapshot.refresh;
  const jobsActive = activity.jobs.some(job => job.status === 'running' || job.status === 'queued');
  const terminalJobs = activity.jobs.filter(job => job.completedAt).map(job => job.id).join(',');
  useLiveRefresh('activity', String(activityRevision), jobsActive ? 5000 : 20000,
    (key, signal) => request<typeof activity>(`/${key}`, 'GET', undefined, signal),
    value => {
      setActivityReady(true);
      setActivity(previous => {
        const jobs = retainEqual(previous.jobs, value.jobs);
        const logs = retainEqual(previous.logs, value.logs);
        const discovery = retainEqual(previous.discovery, value.discovery);
        return jobs === previous.jobs && logs === previous.logs && discovery === previous.discovery
          ? previous : { jobs, logs, discovery };
      });
    },
    () => { /* Retain activity and retry on the next tick. */ },
  );
  useEffect(() => {
    let active = true;
    let timer: number;
    const poll = async () => {
      await refresh();
      if (active) timer = window.setTimeout(poll, 60000);
    };
    void poll();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [refresh, terminalJobs]);
  useEffect(() => () => snapshot.cancel(), [snapshot]);
  useEffect(() => {
    const media = matchMedia('(prefers-color-scheme: dark)');
    const apply = () => document.documentElement.classList.toggle('dark',
      settings.theme === 'dark' || (settings.theme === 'system' && media.matches));
    apply();
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, [settings.theme]);

  function mutate(work: () => Promise<unknown>) {
    mutationCount.current++;
    snapshot.cancel();
    pending.current = pending.current.then(async () => {
      try { await work(); }
      catch (error) { report(error); }
      finally { mutationCount.current--; }
      if (!mutationCount.current) {
        setActivityRevision(previous => previous + 1);
        await refresh();
      }
    });
  }

  const [detailProgrammes, setDetailProgrammes] = useState<Record<string, EpgProgramme[]>>({});
  const lastEpgJob = activity.jobs.find(job => job.type === 'epg_retrieval' && job.status === 'completed')?.id;
  useEffect(() => {
    if (!detailChannelId) return;
    const controller = new AbortController();
    request<{ channel: Channel; programmes: EpgProgramme[] }>(
      `/channels/${encodeURIComponent(detailChannelId)}`, 'GET', undefined, controller.signal,
    ).then(({ channel, programmes }) => {
      if (controller.signal.aborted) return;
      setDetailProgrammes(previous => retainEqual(previous, { [detailChannelId]: programmes }));
      setDiscovered(prev => ({ ...prev, [channel.id]: channel }));
    }).catch(error => {
      if (!controller.signal.aborted) report(error);
    });
    return () => controller.abort();
  }, [detailChannelId, lastEpgJob, report]);

  const rememberChannels = useCallback((list: Channel[]) => {
    setDiscovered(previous => ({ ...previous, ...Object.fromEntries(list.map(ch => [ch.id, ch])) }));
  }, []);
  const addLog: AppContextValue['addLog'] = (severity, _category, title, message) => {
    if (severity === 'error') pushToast(title, 'error', message);
  };
  const clearLogs = () => {
    dismissedLogs.current = new Set(activity.logs.map(log => log.id));
    setActivity(prev => ({ ...prev, logs: [] }));
  };
  const makeId = () => crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint32Array(4)),
    value => value.toString(16).padStart(8, '0')).join('');
  const newItem = (channelId: string, order: number) => ({ itemId: makeId(), channelId, order });
  const createPlaylist: AppContextValue['createPlaylist'] = data => {
    const id = makeId();
    const pl: Playlist = {
      id, name: data.name.trim(), description: data.description, slug: slugify(data.slug || data.name),
      coverAccent: data.coverAccent || '#6366f1', iconName: data.iconName || 'tv',
      epgMatchingMode: settings.epgMatchingMode,
      items: data.items ?? (data.channelIds ?? []).map(newItem), createdAt: time(), updatedAt: time(),
      provenance: 'verified_backend',
    };
    setServer(prev => ({ ...prev, playlists: [...prev.playlists, pl] }));
    mutate(async () => {
      const saved = await request<Playlist>(`/playlists/${id}`, 'PUT', pl);
      const next = { ...stateRef.current, playlists: stateRef.current.playlists.map(p => p.id === id ? saved : p) };
      stateRef.current = next;
      setServer(next);
    });
    return pl;
  };
  const updatePlaylist: AppContextValue['updatePlaylist'] = (id, updater) => {
    mutate(async () => {
      const old = stateRef.current.playlists.find(pl => pl.id === id);
      if (!old) throw new Error('Playlist is unavailable');
      const saved = await request<Playlist>(`/playlists/${id}`, 'PUT', {
        ...updater(old), baseUpdatedAt: old.updatedAt,
      });
      const next = { ...stateRef.current, playlists: stateRef.current.playlists.map(pl => pl.id === id ? saved : pl) };
      stateRef.current = next;
      setServer(next);
    });
  };
  const addChannelsToPlaylist: AppContextValue['addChannelsToPlaylist'] = (id, ids) => {
    const pl = server.playlists.find(p => p.id === id);
    if (!pl) return 0;
    const additions = Array.from(new Set(ids)).filter(cid => !pl.items.some(i => i.channelId === cid));
    updatePlaylist(id, p => ({ ...p, items: [...p.items, ...additions
      .filter(cid => !p.items.some(i => i.channelId === cid)).map((cid, i) => newItem(cid, p.items.length + i))] }));
    return additions.length;
  };
  const duplicatePlaylist = (id: string) => {
    const pl = server.playlists.find(p => p.id === id);
    return pl ? createPlaylist({ ...pl, name: `${pl.name} (Copy)`, items: pl.items.map(i => ({ ...i, itemId: makeId() })) }) : null;
  };
  const setChannel = (cid: string, patch: Partial<Channel>) => mutate(async () => {
    const saved = await request<Channel>(`/channels/${encodeURIComponent(cid)}`, 'PUT', patch);
    rememberChannels([saved]);
  });
  const testChannelStream = async (cid: string, sid?: string) => {
    try {
      const ch = channelMap[cid];
      if (!ch) return;
      const result = await apiClient.testStream(ch, sid);
      const selected = sid ?? ch.selectedStreamId;
      rememberChannels([{ ...ch, streamStatus: selected === ch.selectedStreamId ? result.status ?? ch.streamStatus : ch.streamStatus,
        streams: ch.streams.map(s => s.id === selected ? { ...s, ...result } : s) }]);
      await refresh();
      pushToast('Stream check complete', result.status === 'verified' ? 'success' : 'info', result.status?.replaceAll('_', ' '));
    } catch (error) { report(error); }
  };
  const startJob = (type: string, title: string, input: Record<string, unknown>) => {
    const requested = Array.isArray(input.ids) ? input.ids.length : 0;
    if (requested > 500 && !window.confirm(
      `${title} will inspect ${requested.toLocaleString()} channels. Large searches run in the background and can be cancelled. Continue?`
    )) return '';
    mutate(async () => {
      const job = await request<BackgroundJob>('/jobs', 'POST', { type, title, ...input });
      if (job.deduplicated) {
        pushToast('Job already queued', 'info', `${job.title} is already queued or running.`);
      } else {
        pushToast('Job queued', 'info', title);
      }
    });
    return '';
  };
  const findChannelEpg = async (id: string) => { startJob('epg_retrieval', 'Retrieve feed schedules', { ids: [id] }); };
  const updateSmartEpgConfig: AppContextValue['updateSmartEpgConfig'] = ({ channelId, playlistId, itemId, patch }) => {
    const ch = channelMap[channelId];
    if (!ch) return;
    if (playlistId && itemId) {
      updatePlaylist(playlistId, pl => ({ ...pl, items: pl.items.map(item => item.itemId === itemId
        ? { ...item, epgOverride: { ...resolvePlaylistItemEpgConfig(ch, item), ...patch, lastUpdatedAt: time() } }
        : item) }));
    } else setChannel(channelId, { epgOverride: { ...resolvePlaylistItemEpgConfig(ch), ...patch } });
  };
  const applySmartEpgMapping: AppContextValue['applySmartEpgMapping'] = ({ suggestion: s, lock, fallbackProviderIds, ...target }) => {
    updateSmartEpgConfig({ ...target, patch: {
      selectedSuggestionId: s.suggestionId, providerId: s.providerId, providerName: s.providerName,
      providerChannelName: s.providerChannelName, providerChannelId: s.providerChannelId, exactXmltvId: s.exactXmltvId,
      customXmltvUrl: s.customXmltvUrl, regionalFeed: s.regionalFeed, timezone: s.timezone,
      timezoneOffsetHours: s.timezoneOffsetHours, matchStatus: s.matchStatus, identityConfidence: s.identityConfidence,
      scheduleAvailable: s.scheduleAvailable, approved: true, removed: false,
      ...(lock === undefined ? {} : { locked: lock }),
      ...(fallbackProviderIds ? { fallbackProviderIds } : {}),
    } });
  };
  const createDeployment: AppContextValue['createDeployment'] = config => {
    const id = makeId();
    const dep: Deployment = { ...config, id, status: 'refreshing', channelCount: 0, workingStreams: 0,
      epgCoveragePct: 0, lastRefreshedAt: '', nextScheduledRefreshAt: '', createdAt: time(), updatedAt: time(),
      currentVersion: 0, versions: [], provenance: 'verified_backend' };
    mutate(() => request(`/deployments/${id}`, 'PUT', config));
    return dep;
  };

  const fetchDiscoveryResults: AppContextValue['fetchDiscoveryResults'] = useCallback(
    (runId, filter, page = 0, pageSize = 50, selectAll = false, signal) =>
      request(`/discovery/${encodeURIComponent(runId)}/results`, 'POST', {
        filter, page, pageSize, all: selectAll,
      }, signal), []);
  const programmesByChannel = useMemo(() => ({ ...server.programmesByChannel, ...detailProgrammes }),
    [server.programmesByChannel, detailProgrammes]);
  const value: AppContextValue = {
    activePage, setActivePage, selectedPlaylistId, setSelectedPlaylistId, deployWizardPlaylistId,
    openDeployWizardForPlaylist: id => { setDeployWizardPlaylistId(id); if (id) setActivePage('deployments'); },
    logFilterRelatedId, openLogsForRelated: id => { setLogFilterRelatedId(id); setActivePage('logs'); },
    detailChannelId, openChannelDetails: setDetailChannelId, smartMatchTarget,
    openSmartEpgMatcher: setSmartMatchTarget,
    channels, channelMap, programmesByChannel, playlists: server.playlists,
    countries: server.catalog?.countries ?? [],
    catalogCategories: (server.catalog?.categories ?? []).map(c => c.name),
    catalogLanguages: (server.catalog?.languages ?? []).map(l => l.name),
    rememberChannels, deployments: server.deployments, jobs: activity.jobs,
    discovery: activity.discovery, activityReady,
    logs: activity.logs.filter(log => !dismissedLogs.current.has(log.id)),
    settings, toasts, pushToast, dismissToast, addLog, clearLogs, testChannelStream, findChannelEpg,
    selectChannelStream: (cid, sid) => setChannel(cid, { selectedStreamId: sid }),
    selectChannelEpgProvider: (cid, sid) => mutate(async () => {
      const { suggestions } = await apiClient.fetchSmartEpgSuggestions(channelMap[cid], 'manual');
      const suggestion = suggestions.find(s => s.suggestionId === sid || s.providerId === sid);
      if (suggestion) applySmartEpgMapping({ channelId: cid, suggestion });
    }),
    updateChannelMapping: (cid, updates) => updateSmartEpgConfig({ channelId: cid, patch: {
      exactXmltvId: updates.xmltvChannelId, timezone: updates.timezone, timezoneOffsetHours: updates.timezoneOffsetHours,
    } }),
    addChannelStreamSources: (cid, sources, select) => {
      const ch = channelMap[cid];
      if (ch) rememberChannels([{ ...ch, streams: [...ch.streams, ...sources.filter(s => !ch.streams.some(v => v.id === s.id))] }]);
      if (select && sources.length) setChannel(cid, { selectedStreamId: sources[0].id });
    },
    addChannelEpgProviders: (cid, _providers) => { void findChannelEpg(cid); },
    applySmartEpgMapping, updateSmartEpgConfig,
    removeSmartEpgMapping: target => updateSmartEpgConfig({ ...target, patch: { removed: true, approved: false } }),
    resetToAutoSmartEpgMapping: target => updateSmartEpgConfig({ ...target, patch: {
      removed: false, locked: false, approved: false, selectedSuggestionId: null, customXmltvUrl: undefined,
      fallbackProviderIds: [],
    } }),
    runPlaylistSmartEpgBulkAction: (id, action) => {
      const pl = server.playlists.find(p => p.id === id);
      const flagged = pl?.items.filter(i => !channelMap[i.channelId] ||
        !resolvePlaylistItemEpgConfig(channelMap[i.channelId], i).scheduleAvailable) ?? [];
      if (action === 'find_missing' || action === 'validate_existing') {
        startJob('epg_retrieval', 'Retrieve playlist schedules', { ids: (pl?.items ?? []).map(i => i.channelId) });
      }
      if (action === 'approve_exact') {
        updatePlaylist(id, p => ({ ...p, items: p.items.map(item => {
          const config = item.epgOverride;
          return config?.matchStatus === 'exact_match' && config.scheduleAvailable && !config.locked
            ? { ...item, epgOverride: { ...config, approved: true } } : item;
        }) }));
      }
      return { flaggedItemIds: flagged.map(i => i.itemId), summary: `${flagged.length} items lack a verified schedule` };
    },
    runBulkStreamValidation: (ids, title = 'Validate streams', filters) => startJob(
      'stream_validation', title, filters ? { ids, filters } : { ids }),
    runFindMissingEpgJob: (ids = channels.map(c => c.id), title = 'Retrieve EPG', filters) => startJob(
      'epg_retrieval', title, filters ? { ids, filters } : { ids }),
    runDiscoverChannelsWithEpgJob: (countries, category, filters, label = 'Find channels with EPG',
                                     batchSize = 50, exhaustive = false) => startJob(
      'channel_discovery', label, { filters, batchSize, exhaustive }),
    runFindWorkingChannelsWithEpg: (filters, title = 'Find working channels with EPG', ids = [],
                                    batchSize = 50, exhaustive = false) => startJob(
      'find_working_channels', title, { filters, ids, batchSize, exhaustive }),
    pauseDiscovery: runId => mutate(() =>
      request(`/discovery/${encodeURIComponent(runId)}/pause`, 'POST', {})),
    resumeDiscovery: runId => mutate(() =>
      request(`/discovery/${encodeURIComponent(runId)}/resume`, 'POST', {})),
    fetchDiscoveryResults,
    cancelJob: id => mutate(async () => {
      await request(`/jobs/${encodeURIComponent(id)}`, 'DELETE', {});
      pushToast('Job cancelled', 'info');
    }),
    cancelAllSearches: () => mutate(async () => {
      const result = await request<{ cancelled: number }>('/jobs/cancel-all', 'POST', {});
      pushToast('Searches cancelled', result.cancelled ? 'success' : 'info',
        `${result.cancelled} queued or running search${result.cancelled === 1 ? '' : 'es'} cancelled.`);
    }),
    clearJobHistory: () => mutate(async () => {
      const result = await request<{ deleted: number }>('/jobs/history', 'DELETE');
      pushToast('Job history cleared', 'success', `${result.deleted} terminal job records removed.`);
    }),
    createPlaylist, updatePlaylist, addChannelsToPlaylist, duplicatePlaylist,
    deletePlaylist: id => mutate(() => request(`/playlists/${id}`, 'DELETE', {})),
    importPlaylist: async input => {
      const pl = await request<Playlist>('/import', 'POST', input);
      await refresh();
      return pl;
    },
    createDeployment,
    updateDeployment: (id, patch) => mutate(() => request(`/deployments/${id}`, 'PUT', patch)),
    refreshDeploymentNow: id => mutate(() => request(`/deployments/${id}/refresh`, 'POST', {})),
    togglePauseDeployment: id => {
      const dep = server.deployments.find(d => d.id === id);
      if (dep) mutate(() => request(`/deployments/${id}`, 'PUT', { status: dep.status === 'paused' ? 'active' : 'paused' }));
    },
    restoreDeploymentVersion: (id, version) => mutate(() => request(`/deployments/${id}/restore/${version}`, 'POST', {})),
    deleteDeployment: id => mutate(() => request(`/deployments/${id}`, 'DELETE', {})),
    updateSettings: patch => mutate(() => request('/settings', 'PUT', { ...settings, ...patch })),
    refreshCatalog: () => { startJob('catalog_refresh', 'Refresh IPTV-org catalogs', {}); },
  };

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
};

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used inside AppProvider');
  return ctx;
}
