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
import { createRefreshQueue, reconcileCollection, retainEqual } from '../services/liveRefresh';
import { useLiveRefresh } from '../services/useLiveRefresh';
import { usePreference } from '../services/preferences';
import { slugify } from '../services/playlistSerializer';
import { resolvePlaylistItemEpgConfig } from '../services/smartEpgMatcher';
import { hashForPage, pageFromHash } from '../services/navigation';
import { applyTheme, persistTheme, resolveInitialTheme } from '../services/theme';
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
  PlaylistEpgCoverage,
  PlaylistAssignment,
  PlaylistOrganizationMode,
  StreamSource,
  ThemeId,
  VerifiedAdditionPreview,
  VerifiedAdditionResult,
} from '../types/iptv';

export interface ToastMessage {
  id: string;
  title: string;
  description?: string;
  tone: 'success' | 'info' | 'warning' | 'error';
}

export interface CatalogBrowseSnapshot {
  channels: Channel[];
  total: number;
  more: boolean;
  key: string;
  page: number;
}

interface EpgSearchSnapshot {
  query: string;
  country: string;
  channels: Channel[];
}

interface AppContextValue {
  activePage: PageId;
  setActivePage: (page: PageId) => void;
  theme: ThemeId;
  setTheme: (theme: ThemeId) => void;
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
  workspaceChannels: Channel[];
  catalogTotal: number | null;
  epgRevision: number;
  catalogBrowseSnapshot: CatalogBrowseSnapshot | null;
  saveCatalogBrowseSnapshot: (snapshot: CatalogBrowseSnapshot) => void;
  epgSearchSnapshot: EpgSearchSnapshot | null;
  saveEpgSearchSnapshot: (snapshot: EpgSearchSnapshot) => void;
  countries: CountryInfo[];
  catalogCategories: string[];
  catalogLanguages: string[];
  rememberChannels: (channels: Channel[]) => void;
  importPlaylist: (input: { name?: string; text?: string; url?: string; starter?: boolean }) => Promise<Playlist>;

  channelMap: Record<string, Channel>;
  programmesByChannel: Record<string, EpgProgramme[]>;
  epgCoverage: PlaylistEpgCoverage[];
  lastBulkEpgRefresh: string | null;
  playlists: Playlist[];
  stateReady: boolean;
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
  }) => Promise<boolean>;
  updateSmartEpgConfig: (params: {
    channelId: string;
    playlistId?: string;
    itemId?: string;
    patch: Partial<ChannelEpgMappingConfig>;
  }) => Promise<boolean>;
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
  runStreamRevalidation: (channelIds: string[], label?: string) => string;
  runFindMissingEpgJob: (channelIds?: string[], label?: string, filters?: Record<string, unknown>) => string;
  runEpgAudit: (channelIds?: string[]) => string;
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
    folders?: Playlist['folders'];
    assignment?: PlaylistAssignment;
    organizationMode?: PlaylistOrganizationMode;
  }) => Promise<Playlist | null>;
  updatePlaylist: (
    playlistId: string,
    updater: (prev: Playlist) => Playlist,
    options?: { organizationOnly?: boolean },
  ) => Promise<boolean>;
  addChannelsToPlaylist: (playlistId: string, channelIds: string[], assignment?: PlaylistAssignment) => Promise<number | null>;
  addVerifiedChannelsToPlaylist: (
    playlistId: string,
    channelIds: string[],
    expectedPreview: VerifiedAdditionPreview,
    assignment?: PlaylistAssignment,
  ) => Promise<VerifiedAdditionResult | null>;
  syncPlaylistEpg: (playlistId: string) => Promise<number>;
  syncDeploymentEpg: (deploymentId: string) => Promise<number>;
  addCustomChannel: (id: string, name: string, url: string, assignment?: PlaylistAssignment) => Promise<boolean>;
  duplicatePlaylist: (playlistId: string) => Promise<Playlist | null>;
  deletePlaylist: (playlistId: string) => Promise<boolean>;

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
  ) => Promise<boolean>;
  updateDeployment: (deploymentId: string, patch: Partial<Deployment>) => Promise<boolean>;
  refreshDeploymentNow: (deploymentId: string) => void;
  revalidateDeployment: (deploymentId: string) => void;
  togglePauseDeployment: (deploymentId: string) => void;
  restoreDeploymentVersion: (deploymentId: string, versionId: string) => void;
  deleteDeployment: (deploymentId: string) => void;

  // Settings & backup
  updateSettings: (patch: Partial<AppSettings>) => void;
  refreshCatalog: () => void;
}

function upsert<T extends { id: string }>(rows: T[], value: T): T[] {
  const index = rows.findIndex(row => row.id === value.id);
  if (index < 0) return [...rows, value];
  const row = retainEqual(rows[index], value);
  if (row === rows[index]) return rows;
  return rows.map((previous, i) => i === index ? row : previous);
}

const AppContext = createContext<AppContextValue | null>(null);

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [storedPage, setStoredPage] = usePreference<PageId>('active-page', 'dashboard', true);
  const [activePage, setActivePageState] = useState<PageId>(() => pageFromHash(window.location.hash) ?? storedPage);
  const setActivePage = useCallback((page: PageId) => {
    setActivePageState(page);
    setStoredPage(page);
    if (window.location.hash !== hashForPage(page)) {
      window.history.pushState(null, '', hashForPage(page));
    }
  }, [setStoredPage]);
  useEffect(() => {
    const sync = () => {
      const page = pageFromHash(window.location.hash);
      if (page) setActivePageState(page);
    };
    window.addEventListener('popstate', sync);
    window.addEventListener('hashchange', sync);
    return () => {
      window.removeEventListener('popstate', sync);
      window.removeEventListener('hashchange', sync);
    };
  }, []);
  useEffect(() => {
    if (!window.location.hash) window.history.replaceState(null, '', hashForPage(activePage));
  }, [activePage]);
  const [theme, setThemeState] = useState<ThemeId>(() => resolveInitialTheme());
  const setTheme = useCallback((next: ThemeId) => setThemeState(next), []);
  useEffect(() => {
    applyTheme(theme);
    persistTheme(theme);
  }, [theme]);
  const [selectedPlaylistId, setSelectedPlaylistId] = usePreference<string | null>('selected-playlist', null, true);
  const [deployWizardPlaylistId, setDeployWizardPlaylistId] = useState<string | null>(null);
  const [logFilterRelatedId, setLogFilterRelatedId] = useState<string | null>(null);
  const [detailChannelId, setDetailChannelId] = useState<string | null>(null);
  const [smartMatchTarget, setSmartMatchTarget] = useState<{
    channelId: string;
    playlistId?: string;
    itemId?: string;
  } | null>(null);

  const defaults: AppSettings = {
    theme: 'midnight', apiMode: 'backend', apiBasePath: '/api/v1', serverBaseUrl: window.location.origin,
    defaultCountryCode: '', defaultLanguage: 'All', defaultEpgDurationDays: 3,
    autoRefreshIntervalHours: 12, streamValidationTimeoutSec: 8, concurrentValidationLimit: 2,
    streamRevalidateWorkingHours: 24, streamRevalidateUnstableHours: 6,
    streamFailedBackoffMinutes: 60, streamFailedBackoffMaxHours: 24,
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
    epgCoverage: PlaylistEpgCoverage[];
    lastBulkEpgRefresh: string | null;
    catalogTotal?: number;
    catalog?: { countries: CountryInfo[]; categories: {name: string}[]; languages: {name: string}[] };
  };
  const [server, setServer] = useState<ServerState>({
    channels: [], playlists: [], deployments: [], settings: {}, programmesByChannel: {}, epgCoverage: [], lastBulkEpgRefresh: null,
  });
  const [catalogBrowseSnapshot, saveCatalogBrowseSnapshot] = useState<CatalogBrowseSnapshot | null>(null);
  const [epgSearchSnapshot, saveEpgSearchSnapshot] = useState<EpgSearchSnapshot | null>(null);
  const [epgRevision, setEpgRevision] = useState(0);
  const [stateReady, setStateReady] = useState(false);
  const [discovered, setDiscovered] = useState<Record<string, Channel>>({});
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const pending = useRef(Promise.resolve());
  const mutationCount = useRef(0);
  const stateRef = useRef(server);
  const commit = useCallback((update: (previous: ServerState) => ServerState) => {
    const previous = stateRef.current;
    const next = update(previous);
    if (next !== previous) {
      stateRef.current = next;
      setServer(next);
    }
  }, []);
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
        if (!Array.isArray(value.playlists) || !Array.isArray(value.deployments) || !Array.isArray(value.channels)) {
          throw new Error('The server returned an incomplete snapshot');
        }
        errorShown = false;
        return value;
      },
      value => {
        if (!value || mutationCount.current) return;
        setStateReady(true);
        commit(previous => {
          const next = {
            channels: retainEqual(previous.channels, value.channels),
            playlists: reconcileCollection(previous.playlists, value.playlists),
            deployments: reconcileCollection(previous.deployments, value.deployments),
            settings: retainEqual(previous.settings, value.settings),
            programmesByChannel: retainEqual(previous.programmesByChannel, value.programmesByChannel),
            epgCoverage: retainEqual(previous.epgCoverage, value.epgCoverage ?? []),
            lastBulkEpgRefresh: value.lastBulkEpgRefresh ?? null,
            catalog: retainEqual(previous.catalog, value.catalog),
            catalogTotal: value.catalogTotal,
          };
          return (Object.keys(next) as (keyof ServerState)[]).some(key => next[key] !== previous[key]) ? next : previous;
        });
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

  function enqueueMutation<T>(work: () => Promise<T>): Promise<T> {
    mutationCount.current++;
    snapshot.cancel();
    const result = pending.current.then(work).finally(() => {
      mutationCount.current--;
      if (!mutationCount.current) {
        setActivityRevision(previous => previous + 1);
        void refresh();
      }
    });
    pending.current = result.then(() => {}, () => {});
    return result;
  }

  async function mutate(work: () => Promise<unknown>): Promise<boolean> {
    try {
      await enqueueMutation(work);
      return true;
    } catch (error) {
      report(error);
      return false;
    }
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
  }, [detailChannelId, lastEpgJob, epgRevision, report]);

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

  function savePlaylist(playlist: Playlist) {
    commit(previous => {
      const playlists = upsert(previous.playlists, playlist);
      return playlists === previous.playlists ? previous : { ...previous, playlists };
    });
  }
  const createPlaylist: AppContextValue['createPlaylist'] = async data => {
    const id = makeId();
    const pl: Playlist = {
      id, name: data.name.trim(), description: data.description, slug: slugify(data.slug || data.name),
      coverAccent: data.coverAccent || '#6366f1', iconName: data.iconName || 'tv',
      epgMatchingMode: settings.epgMatchingMode,
      organizationMode: data.organizationMode ?? 'country_category_hierarchy',
      items: data.items ?? [...new Set(data.channelIds ?? [])].map((channelId, order) => ({
        itemId: makeId(), channelId, order, ...(data.assignment ?? { organization: 'country_category' }),
      })),
      folders: data.folders, createdAt: time(), updatedAt: time(),
      provenance: 'verified_backend',
    };
    try {
      return await enqueueMutation(async () => {
        const saved = await request<Playlist>(`/playlists/${id}`, 'PUT', pl);
        savePlaylist(saved);
        return saved;
      });
    } catch (error) {
      report(error);
      return null;
    }
  };
  const updatePlaylist: AppContextValue['updatePlaylist'] = (id, updater, options) => mutate(async () => {
    const old = stateRef.current.playlists.find(pl => pl.id === id);
    if (!old) throw new Error('Playlist is unavailable');
    const saved = await request<Playlist>(`/playlists/${encodeURIComponent(id)}`, 'PUT', {
      ...updater(old), baseUpdatedAt: old.updatedAt,
      ...(options?.organizationOnly ? { organizationOnly: true } : {}),
    });
    savePlaylist(saved);
  });
  const addChannelsToPlaylist: AppContextValue['addChannelsToPlaylist'] = async (id, channelIds, assignment) => {
    let added = 0;
    const success = await mutate(async () => {
      const result = await request<{ playlist: Playlist; added: number; channels: Channel[] }>(
        `/playlists/${encodeURIComponent(id)}/items`, 'POST', { channelIds: [...new Set(channelIds)], ...assignment });
      if (result.channels.length) {
        setDiscovered(previous => ({ ...Object.fromEntries(result.channels.map(channel => [channel.id, channel])), ...previous }));
      }
      savePlaylist(result.playlist);
      added = result.added;
      pushToast(added ? `Added ${added} channel${added === 1 ? '' : 's'} to ${result.playlist.name}`
        : 'These channels are already in the playlist', added ? 'success' : 'info');
    });
    return success ? added : null;
  };
  const addVerifiedChannelsToPlaylist: AppContextValue['addVerifiedChannelsToPlaylist'] = async (
    id, channelIds, expectedPreview, assignment,
  ) => {
    let result: VerifiedAdditionResult | null = null;
    const success = await mutate(async () => {
      result = await request<VerifiedAdditionResult>(
        `/playlists/${encodeURIComponent(id)}/items`, 'POST', {
          channelIds, verifiedWorkspace: true, expectedPreview, ...assignment,
        });
      if (result.channels.length) {
        setDiscovered(previous => ({
          ...Object.fromEntries(result!.channels.map(channel => [channel.id, channel])), ...previous,
        }));
      }
      savePlaylist(result.playlist);
      const added = result.added;
      pushToast(added ? `Added ${added} verified EPG channel${added === 1 ? '' : 's'} to ${result.playlist.name}`
        : 'These channels are already in the playlist', added ? 'success' : 'info');
    });
    return success ? result : null;
  };
  const syncPlaylistEpg: AppContextValue['syncPlaylistEpg'] = async id => {
    let jobs = 0;
    const success = await mutate(async () => {
      const result = await request<{ jobs: BackgroundJob[] }>(
        `/playlists/${encodeURIComponent(id)}/sync-epg`, 'POST', {});
      jobs = result.jobs.length;
      pushToast('EPG synchronization queued', 'info',
        `${jobs} publishing job${jobs === 1 ? '' : 's'} will refresh the guide while preserving URLs.`);
    });
    return success ? jobs : 0;
  };
  const syncDeploymentEpg: AppContextValue['syncDeploymentEpg'] = async id => {
    let jobs = 0;
    const success = await mutate(async () => {
      const result = await request<{ jobs: BackgroundJob[] }>(
        `/deployments/${encodeURIComponent(id)}/sync-epg`, 'POST', {});
      jobs = result.jobs.length;
      pushToast('Deployment EPG synchronization queued', 'info',
        'The published XMLTV guide will refresh while the permanent URLs stay unchanged.');
    });
    return success ? jobs : 0;
  };
  const addCustomChannel: AppContextValue['addCustomChannel'] = (id, name, url, assignment) => mutate(async () => {
    const { playlist, channel } = await request<{ playlist: Playlist; channel: Channel }>(
      `/playlists/${encodeURIComponent(id)}/custom-channel`, 'POST', { name, url, ...assignment });
    rememberChannels([channel]);
    savePlaylist(playlist);
    pushToast('Custom channel added', 'success');
  });
  const duplicatePlaylist: AppContextValue['duplicatePlaylist'] = async id => {
    const pl = stateRef.current.playlists.find(p => p.id === id);
    return pl ? createPlaylist({ ...pl, name: `${pl.name} (Copy)`, items: pl.items.map(i => ({ ...i, itemId: makeId() })) }) : null;
  };
  const setChannel = (cid: string, patch: Partial<Channel>) => mutate(async () => {
    const saved = await request<Channel>(`/channels/${encodeURIComponent(cid)}`, 'PUT', patch);
    rememberChannels([saved]);
    commit(previous => ({
      ...previous,
      channels: previous.channels.map(channel => channel.id === cid ? { ...channel, ...patch } : channel),
    }));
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
  const updateSmartEpgConfig: AppContextValue['updateSmartEpgConfig'] = async ({ channelId, playlistId, itemId, patch }) => {
    const ch = channelMap[channelId];
    if (!ch) return false;
    if (playlistId && itemId) {
      const saved = await updatePlaylist(playlistId, pl => ({ ...pl, items: pl.items.map(item => item.itemId === itemId
        ? { ...item, epgOverride: { ...resolvePlaylistItemEpgConfig(ch, item), ...patch, lastUpdatedAt: time() } }
        : item) }));
      if (saved) setEpgRevision(previous => previous + 1);
      return saved;
    }
    return mutate(async () => {
      const { channel, programmes } = await request<{ channel: Channel; programmes: EpgProgramme[] }>(
        `/channels/${encodeURIComponent(channelId)}/epg`, 'PATCH', patch);
      rememberChannels([channel]);
      commit(previous => ({
        ...previous,
        channels: upsert(previous.channels, channel),
        programmesByChannel: { ...previous.programmesByChannel, [channelId]: programmes },
      }));
      setEpgRevision(previous => previous + 1);
      if (patch.selectedSuggestionId) {
        pushToast(channel.epgStatus === 'verified' ? 'EPG source verified' : 'EPG mapping saved',
          channel.epgStatus === 'verified' ? 'success' : 'info', channel.epgVerificationReason ?? undefined);
      }
    });
  };
  const applySmartEpgMapping: AppContextValue['applySmartEpgMapping'] = ({ suggestion: s, lock, fallbackProviderIds, ...target }) =>
    updateSmartEpgConfig({ ...target, patch: {
      selectedSuggestionId: s.suggestionId, providerId: s.providerId, providerName: s.providerName,
      providerChannelName: s.providerChannelName, providerChannelId: s.providerChannelId, exactXmltvId: s.exactXmltvId,
      customXmltvUrl: s.customXmltvUrl ?? null, regionalFeed: s.regionalFeed, timezone: s.timezone,
      timezoneOffsetHours: s.timezoneOffsetHours, matchStatus: s.matchStatus, identityConfidence: s.identityConfidence,
      approved: true, removed: false, userVerified: true,
      ...(lock === undefined ? {} : { locked: lock }),
      ...(fallbackProviderIds ? { fallbackProviderIds } : {}),
    } });
  function saveDeployment(deployment: Deployment) {
    commit(previous => ({ ...previous, deployments: upsert(previous.deployments, deployment) }));
  }
  const updateDeployment: AppContextValue['updateDeployment'] = (id, patch) => mutate(async () => {
    saveDeployment(await request<Deployment>(`/deployments/${encodeURIComponent(id)}`, 'PUT', patch));
  });
  const createDeployment: AppContextValue['createDeployment'] = config => updateDeployment(makeId(), config);

  const fetchDiscoveryResults: AppContextValue['fetchDiscoveryResults'] = useCallback(
    (runId, filter, page = 0, pageSize = 50, selectAll = false, signal) =>
      request(`/discovery/${encodeURIComponent(runId)}/results`, 'POST', {
        filter, page, pageSize, all: selectAll,
      }, signal), []);
  const programmesByChannel = useMemo(() => ({ ...detailProgrammes, ...server.programmesByChannel }),
    [server.programmesByChannel, detailProgrammes]);
  const value: AppContextValue = {
    activePage, setActivePage, theme, setTheme, selectedPlaylistId, setSelectedPlaylistId, deployWizardPlaylistId,
    openDeployWizardForPlaylist: id => { setDeployWizardPlaylistId(id); if (id) setActivePage('deployments'); },
    logFilterRelatedId, openLogsForRelated: id => { setLogFilterRelatedId(id); setActivePage('logs'); },
    detailChannelId, openChannelDetails: setDetailChannelId, smartMatchTarget,
    openSmartEpgMatcher: setSmartMatchTarget,
    channels, workspaceChannels: server.channels, catalogTotal: server.catalogTotal ?? null, epgRevision,
    channelMap, programmesByChannel, playlists: server.playlists, stateReady,
    catalogBrowseSnapshot, saveCatalogBrowseSnapshot, epgSearchSnapshot, saveEpgSearchSnapshot,
    epgCoverage: server.epgCoverage, lastBulkEpgRefresh: server.lastBulkEpgRefresh,
    countries: server.catalog?.countries ?? [],
    catalogCategories: (server.catalog?.categories ?? []).map(c => c.name),
    catalogLanguages: (server.catalog?.languages ?? []).map(l => l.name),
    rememberChannels, deployments: server.deployments, jobs: activity.jobs,
    discovery: activity.discovery, activityReady,
    logs: activity.logs.filter(log => !dismissedLogs.current.has(log.id)),
    settings, toasts, pushToast, dismissToast, addLog, clearLogs, testChannelStream, findChannelEpg,
    selectChannelStream: (cid, sid) => setChannel(cid, { selectedStreamId: sid }),
    selectChannelEpgProvider: async (cid, sid) => {
      try {
        const { suggestions } = await apiClient.fetchSmartEpgSuggestions(channelMap[cid], 'manual');
        const suggestion = suggestions.find(s => s.suggestionId === sid || s.providerId === sid);
        if (suggestion) await applySmartEpgMapping({ channelId: cid, suggestion });
      } catch (error) { report(error); }
    },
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
    removeSmartEpgMapping: target => updateSmartEpgConfig({ ...target, patch: {
      removed: true, approved: false, userVerified: false,
    } }),
    resetToAutoSmartEpgMapping: target => updateSmartEpgConfig({ ...target, patch: {
      removed: false, locked: false, approved: false, userVerified: false,
      selectedSuggestionId: null, customXmltvUrl: null, fallbackProviderIds: [],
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
    runStreamRevalidation: (ids, title = 'Force stream recheck') => startJob(
      'stream_revalidation', title, { ids, force: true }),
    runFindMissingEpgJob: (ids = channels.map(c => c.id), title = 'Retrieve EPG', filters) => startJob(
      'epg_retrieval', title, filters ? { ids, filters } : { ids }),
    runEpgAudit: ids => startJob('epg_audit', 'EPG accuracy audit', { ids: ids ?? [] }),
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
    createPlaylist, updatePlaylist, addChannelsToPlaylist, addVerifiedChannelsToPlaylist,
    syncPlaylistEpg, syncDeploymentEpg, addCustomChannel, duplicatePlaylist,
    deletePlaylist: id => mutate(async () => {
      const result = await request<{ deployments: Deployment[] }>(`/playlists/${encodeURIComponent(id)}`, 'DELETE');
      commit(previous => ({ ...previous,
        playlists: previous.playlists.filter(playlist => playlist.id !== id),
        deployments: result.deployments.reduce(upsert<Deployment>, previous.deployments),
      }));
      setSelectedPlaylistId(previous => previous === id ? null : previous);
    }),
    importPlaylist: input => enqueueMutation(async () => {
      const pl = await request<Playlist>('/import', 'POST', input);
      savePlaylist(pl);
      return pl;
    }),
    createDeployment, updateDeployment,
    refreshDeploymentNow: id => mutate(() => request(`/deployments/${id}/refresh`, 'POST', {})),
    revalidateDeployment: id => mutate(() => request(`/deployments/${id}/refresh`, 'POST', {
      revalidateStreams: true,
    })),
    togglePauseDeployment: id => {
      const dep = stateRef.current.deployments.find(d => d.id === id);
      if (dep) void updateDeployment(id, { status: dep.status === 'paused' ? 'active' : 'paused' });
    },
    restoreDeploymentVersion: (id, version) => mutate(async () => {
      saveDeployment(await request<Deployment>(`/deployments/${id}/restore/${version}`, 'POST', {}));
    }),
    deleteDeployment: id => mutate(async () => {
      await request(`/deployments/${id}`, 'DELETE');
      commit(previous => ({ ...previous, deployments: previous.deployments.filter(dep => dep.id !== id) }));
    }),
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
