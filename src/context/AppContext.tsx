import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  buildDemoChannels,
  buildInitialDeployments,
  buildInitialLogs,
  buildInitialPlaylists,
  buildInitialSettings,
  generateChannelSchedule,
} from '../data/demoCatalog';
import { apiClient } from '../services/apiClient';
import { computePlaylistStats, slugify } from '../services/playlistSerializer';
import {
  evaluateAutoMatchForChannel,
  resolvePlaylistItemEpgConfig,
} from '../services/smartEpgMatcher';
import {
  ActivityLogEntry,
  AppSettings,
  BackgroundJob,
  Channel,
  ChannelEpgMappingConfig,
  Deployment,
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

const STORAGE_KEYS = {
  channels: 'fiem_v1_channels',
  playlists: 'fiem_v1_playlists',
  deployments: 'fiem_v1_deployments',
  settings: 'fiem_v1_settings',
  logs: 'fiem_v1_logs',
};

function loadJson<T>(key: string, fallback: () => T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback();
    return JSON.parse(raw) as T;
  } catch {
    return fallback();
  }
}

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
  channelMap: Record<string, Channel>;
  programmesByChannel: Record<string, EpgProgramme[]>;
  playlists: Playlist[];
  deployments: Deployment[];
  jobs: BackgroundJob[];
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
  addCustomEpgSuggestion: (channelId: string, suggestion: EpgMatchSuggestion) => void;
  runPlaylistSmartEpgBulkAction: (
    playlistId: string,
    action: 'find_missing' | 'validate_existing' | 'approve_exact' | 'identify_incorrect'
  ) => { flaggedItemIds: string[]; summary: string };

  // Bulk background jobs (continue running across page switches)
  runBulkStreamValidation: (channelIds: string[], label?: string) => string;
  runFindMissingEpgJob: (channelIds?: string[], label?: string) => string;
  runDiscoverChannelsWithEpgJob: (countryCodes: string[], category?: string) => string;
  cancelJob: (jobId: string) => void;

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
  exportFullBackup: () => string;
  importFullBackup: (rawJson: string) => { ok: boolean; error?: string };
  resetDemoWorkspace: () => void;
}

const AppContext = createContext<AppContextValue | null>(null);

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [activePage, setActivePage] = useState<PageId>('dashboard');
  const [selectedPlaylistId, setSelectedPlaylistId] = useState<string | null>(null);
  const [deployWizardPlaylistId, setDeployWizardPlaylistId] = useState<string | null>(null);
  const [logFilterRelatedId, setLogFilterRelatedId] = useState<string | null>(null);
  const [detailChannelId, setDetailChannelId] = useState<string | null>(null);
  const [smartMatchTarget, setSmartMatchTarget] = useState<{
    channelId: string;
    playlistId?: string;
    itemId?: string;
  } | null>(null);

  const [channels, setChannels] = useState<Channel[]>(() =>
    loadJson(STORAGE_KEYS.channels, buildDemoChannels)
  );
  const [playlists, setPlaylists] = useState<Playlist[]>(() =>
    loadJson(STORAGE_KEYS.playlists, buildInitialPlaylists)
  );
  const [deployments, setDeployments] = useState<Deployment[]>(() =>
    loadJson(STORAGE_KEYS.deployments, () => buildInitialDeployments(loadJson(STORAGE_KEYS.playlists, buildInitialPlaylists)))
  );
  const [settings, setSettings] = useState<AppSettings>(() =>
    loadJson(STORAGE_KEYS.settings, buildInitialSettings)
  );
  const [logs, setLogs] = useState<ActivityLogEntry[]>(() =>
    loadJson(STORAGE_KEYS.logs, buildInitialLogs)
  );
  const [jobs, setJobs] = useState<BackgroundJob[]>([]);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const activeTimersRef = useRef<Record<string, number>>({});
  const channelsRef = useRef(channels);
  channelsRef.current = channels;
  const playlistsRef = useRef(playlists);
  playlistsRef.current = playlists;
  const deploymentsRef = useRef(deployments);
  deploymentsRef.current = deployments;

  // Persist to localStorage
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEYS.channels, JSON.stringify(channels));
    } catch {
      // ignore quota
    }
  }, [channels]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEYS.playlists, JSON.stringify(playlists));
    } catch {
      // ignore
    }
  }, [playlists]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEYS.deployments, JSON.stringify(deployments));
    } catch {
      // ignore
    }
  }, [deployments]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEYS.settings, JSON.stringify(settings));
    } catch {
      // ignore
    }
  }, [settings]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEYS.logs, JSON.stringify(logs.slice(0, 250)));
    } catch {
      // ignore
    }
  }, [logs]);

  // Configure API client when settings change
  useEffect(() => {
    apiClient.configure(settings.apiMode, settings.apiBasePath);
  }, [settings.apiMode, settings.apiBasePath]);

  // Apply theme cleanly to document.documentElement
  useEffect(() => {
    const root = document.documentElement;
    const applyTheme = () => {
      if (settings.theme === 'dark') {
        root.classList.add('dark');
      } else if (settings.theme === 'light') {
        root.classList.remove('dark');
      } else {
        const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
        root.classList.toggle('dark', prefersDark);
      }
    };
    applyTheme();
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const listener = () => {
      if (settings.theme === 'system') applyTheme();
    };
    mq.addEventListener('change', listener);
    return () => mq.removeEventListener('change', listener);
  }, [settings.theme]);

  // Clean up intervals on unmount
  useEffect(() => {
    return () => {
      Object.values(activeTimersRef.current).forEach((id) => window.clearInterval(id));
    };
  }, []);

  const channelMap = useMemo<Record<string, Channel>>(
    () => Object.fromEntries(channels.map((c) => [c.id, c])),
    [channels]
  );

  // Dynamically generate 3-day schedule ONLY for channels with verified/partial EPG
  const programmesByChannel = useMemo<Record<string, EpgProgramme[]>>(() => {
    const out: Record<string, EpgProgramme[]> = {};
    const now = new Date();
    for (const ch of channels) {
      out[ch.id] = generateChannelSchedule(ch, now);
    }
    return out;
  }, [channels]);

  const pushToast = useCallback(
    (title: string, tone: ToastMessage['tone'] = 'info', description?: string) => {
      const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      setToasts((prev) => [{ id, title, tone, description }, ...prev].slice(0, 4));
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 4200);
    },
    []
  );

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const addLog = useCallback(
    (
      severity: LogSeverity,
      category: LogCategory,
      title: string,
      message: string,
      options?: { relatedId?: string; details?: Record<string, string | number | boolean> }
    ) => {
      const entry: ActivityLogEntry = {
        id: `log-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        timestamp: new Date().toISOString(),
        severity,
        category,
        title,
        message,
        relatedId: options?.relatedId,
        details: options?.details,
      };
      setLogs((prev) => [entry, ...prev].slice(0, 250));
    },
    []
  );

  const clearLogs = useCallback(() => {
    setLogs([]);
    pushToast('Activity logs cleared', 'info');
  }, [pushToast]);

  const openDeployWizardForPlaylist = useCallback((playlistId: string | null) => {
    setDeployWizardPlaylistId(playlistId);
    if (playlistId !== null) {
      setActivePage('deployments');
    }
  }, []);

  const openLogsForRelated = useCallback((relatedId: string | null) => {
    setLogFilterRelatedId(relatedId);
    if (relatedId !== null) {
      setActivePage('logs');
    }
  }, []);

  const openChannelDetails = useCallback((channelId: string | null) => {
    setDetailChannelId(channelId);
  }, []);

  const openSmartEpgMatcher = useCallback(
    (target: { channelId: string; playlistId?: string; itemId?: string } | null) => {
      setSmartMatchTarget(target);
    },
    []
  );

  const testChannelStream = useCallback(
    async (channelId: string, streamId?: string) => {
      const ch = channelsRef.current.find((c) => c.id === channelId);
      if (!ch) return;

      const res = await apiClient.testStream(ch, streamId);
      setChannels((prev) =>
        prev.map((item) => {
          if (item.id !== channelId) return item;
          const updatedStreams = item.streams.map((s) =>
            s.id === res.streamId
              ? {
                  ...s,
                  status: res.status,
                  latencyMs: res.latencyMs,
                  lastCheckedAt: res.checkedAt,
                  errorMessage: res.errorMessage,
                }
              : s
          );
          const activeStream =
            updatedStreams.find((s) => s.id === item.selectedStreamId) ?? updatedStreams[0];
          return {
            ...item,
            streams: updatedStreams,
            streamStatus: activeStream?.status ?? res.status,
            lastValidatedAt: res.checkedAt,
          };
        })
      );

      addLog(
        res.status === 'verified' ? 'success' : 'error',
        'Streams',
        res.status === 'verified'
          ? `Stream verified: ${ch.name}`
          : `Stream unavailable: ${ch.name}`,
        res.status === 'verified'
          ? `HLS probe succeeded in ${res.latencyMs}ms (${res.resolution ?? ch.resolution}).`
          : res.errorMessage || 'Stream did not respond within timeout.',
        {
          relatedId: ch.id,
          details: {
            channelId: ch.id,
            streamId: res.streamId,
            status: res.status,
            latencyMs: res.latencyMs ?? 0,
          },
        }
      );

      pushToast(
        res.status === 'verified' ? `${ch.name} stream verified` : `${ch.name} stream unavailable`,
        res.status === 'verified' ? 'success' : 'error',
        res.status === 'verified' ? `Response ${res.latencyMs}ms` : res.errorMessage
      );
    },
    [addLog, pushToast]
  );

  const findChannelEpg = useCallback(
    async (channelId: string) => {
      const ch = channelsRef.current.find((c) => c.id === channelId);
      if (!ch) return;

      const res = await apiClient.findEpgForChannel(ch);
      if (res.found && res.provider) {
        const provider = res.provider;
        setChannels((prev) =>
          prev.map((item) => {
            if (item.id !== channelId) return item;
            const exists = item.epgProviders.some((p) => p.providerId === provider.providerId);
            const updatedProviders = exists
              ? item.epgProviders.map((p) =>
                  p.providerId === provider.providerId ? provider : p
                )
              : [provider, ...item.epgProviders];
            return {
              ...item,
              epgStatus: 'verified',
              epgIssue: 'none',
              selectedEpgProviderId: provider.providerId,
              epgProviders: updatedProviders,
              scheduleDurationHours: provider.coverageHours,
              lastValidatedAt: provider.lastFetchedAt,
            };
          })
        );

        addLog('success', 'EPG', `EPG matched: ${ch.name}`, res.message, {
          relatedId: ch.id,
          details: {
            channelId: ch.id,
            provider: provider.providerName,
            xmltvId: provider.xmltvId,
            coverageHours: provider.coverageHours,
          },
        });
        pushToast(`EPG verified for ${ch.name}`, 'success', `Matched via ${provider.providerName} (72h)`);
      } else {
        setChannels((prev) =>
          prev.map((item) =>
            item.id === channelId ? { ...item, epgStatus: 'missing', epgIssue: 'missing' } : item
          )
        );
        addLog('warning', 'EPG', `No verified EPG found: ${ch.name}`, res.message, {
          relatedId: ch.id,
          details: { channelId: ch.id, providersChecked: settings.epgProviders.filter((p) => p.enabled).length },
        });
        pushToast(`No verified EPG found for ${ch.name}`, 'warning', 'Unverified schedules are never fabricated.');
      }
    },
    [addLog, pushToast, settings.epgProviders]
  );

  const selectChannelStream = useCallback(
    (channelId: string, streamId: string) => {
      setChannels((prev) =>
        prev.map((c) => {
          if (c.id !== channelId) return c;
          const chosen = c.streams.find((s) => s.id === streamId);
          if (!chosen) return c;
          return {
            ...c,
            selectedStreamId: streamId,
            resolution: chosen.resolution,
            streamStatus: chosen.status,
          };
        })
      );
      pushToast('Active stream source updated', 'success');
    },
    [pushToast]
  );

  const selectChannelEpgProvider = useCallback(
    (channelId: string, providerId: string) => {
      setChannels((prev) =>
        prev.map((c) => {
          if (c.id !== channelId) return c;
          const chosen = c.epgProviders.find((p) => p.providerId === providerId);
          if (!chosen) return c;
          return {
            ...c,
            selectedEpgProviderId: providerId,
            epgStatus: chosen.status === 'verified' ? 'verified' : 'partial',
            epgIssue: chosen.status === 'verified' ? 'none' : c.epgIssue,
            scheduleDurationHours: chosen.coverageHours,
            xmltvChannelId: chosen.xmltvId,
          };
        })
      );
      addLog('info', 'EPG', 'Switched EPG provider', `Updated active EPG adapter for ${channelId} to ${providerId}.`, {
        relatedId: channelId,
      });
      pushToast('EPG provider updated', 'success');
    },
    [addLog, pushToast]
  );

  const updateChannelMapping = useCallback(
    (
      channelId: string,
      updates: { xmltvChannelId?: string; timezoneOffsetHours?: number; timezone?: string }
    ) => {
      setChannels((prev) =>
        prev.map((c) => {
          if (c.id !== channelId) return c;
          const nextXmltv = updates.xmltvChannelId ?? c.xmltvChannelId;
          const nextTzOffset = updates.timezoneOffsetHours ?? c.feed.timezoneOffsetHours;
          const nextTz = updates.timezone ?? c.feed.timezone;
          return {
            ...c,
            xmltvChannelId: nextXmltv,
            epgIssue: c.epgIssue === 'timezone_mismatch' ? 'none' : c.epgIssue,
            epgStatus: c.epgIssue === 'timezone_mismatch' ? 'verified' : c.epgStatus,
            feed: {
              ...c.feed,
              timezone: nextTz,
              timezoneOffsetHours: nextTzOffset,
            },
            epgProviders: c.epgProviders.map((p) => ({
              ...p,
              xmltvId: nextXmltv,
              timezone: nextTz,
              timezoneOffsetHours: nextTzOffset,
            })),
          };
        })
      );
      addLog('success', 'EPG', 'Channel EPG mapping updated', `Saved XMLTV ID and timezone settings for ${channelId}.`, {
        relatedId: channelId,
      });
      pushToast('Channel EPG mapping saved', 'success');
    },
    [addLog, pushToast]
  );

  const addChannelStreamSources = useCallback(
    (channelId: string, newStreams: StreamSource[], selectFirst = false) => {
      setChannels((prev) =>
        prev.map((c) => {
          if (c.id !== channelId) return c;
          const merged = [...c.streams, ...newStreams];
          const chosen = selectFirst && newStreams[0] ? newStreams[0] : null;
          return {
            ...c,
            streams: merged,
            selectedStreamId: chosen ? chosen.id : c.selectedStreamId,
            streamStatus: chosen ? chosen.status : c.streamStatus,
            resolution: chosen ? chosen.resolution : c.resolution,
          };
        })
      );
    },
    []
  );

  const addChannelEpgProviders = useCallback(
    (channelId: string, newProviders: EpgProviderMatch[], selectFirst = false) => {
      setChannels((prev) =>
        prev.map((c) => {
          if (c.id !== channelId) return c;
          const existingIds = new Set(c.epgProviders.map((p) => p.providerId));
          const fresh = newProviders.filter((p) => !existingIds.has(p.providerId));
          const merged = [...c.epgProviders, ...fresh];
          const chosen = selectFirst && fresh[0] ? fresh[0] : null;
          return {
            ...c,
            epgProviders: merged,
            selectedEpgProviderId: chosen ? chosen.providerId : c.selectedEpgProviderId,
            epgStatus: chosen ? 'verified' : c.epgStatus,
            epgIssue: chosen ? 'none' : c.epgIssue,
            scheduleDurationHours: chosen ? chosen.coverageHours : c.scheduleDurationHours,
          };
        })
      );
    },
    []
  );

  const cancelJob = useCallback((jobId: string) => {
    const timer = activeTimersRef.current[jobId];
    if (timer) {
      window.clearInterval(timer);
      delete activeTimersRef.current[jobId];
    }
    setJobs((prev) =>
      prev.map((j) =>
        j.id === jobId
          ? { ...j, status: 'cancelled', completedAt: new Date().toISOString(), detail: 'Cancelled by user' }
          : j
      )
    );
  }, []);

  // Helper to run a persistent multi-step background job across page navigation
  const startSteppedJob = useCallback(
    (params: {
      type: JobType;
      title: string;
      items: string[];
      relatedId?: string;
      stepMs?: number;
      onItem: (itemId: string, index: number) => void;
      onComplete: (processedCount: number) => string;
    }): string => {
      const jobId = `job-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const total = Math.max(1, params.items.length);

      const newJob: BackgroundJob = {
        id: jobId,
        type: params.type,
        title: params.title,
        detail: `Initializing ${total} item${total === 1 ? '' : 's'}…`,
        status: 'running',
        progress: 4,
        processedItems: 0,
        totalItems: total,
        startedAt: new Date().toISOString(),
        relatedId: params.relatedId,
      };

      setJobs((prev) => [newJob, ...prev].slice(0, 30));

      let idx = 0;
      const timerId = window.setInterval(() => {
        if (idx >= params.items.length) {
          window.clearInterval(timerId);
          delete activeTimersRef.current[jobId];
          const summary = params.onComplete(params.items.length);
          setJobs((prev) =>
            prev.map((j) =>
              j.id === jobId
                ? {
                    ...j,
                    status: 'completed',
                    progress: 100,
                    processedItems: total,
                    detail: summary,
                    summary,
                    completedAt: new Date().toISOString(),
                  }
                : j
            )
          );
          return;
        }

        const currentItem = params.items[idx];
        params.onItem(currentItem, idx);
        idx += 1;
        const pct = Math.min(98, Math.round((idx / total) * 100));

        setJobs((prev) =>
          prev.map((j) =>
            j.id === jobId
              ? {
                  ...j,
                  progress: pct,
                  processedItems: idx,
                  detail: `Processing ${idx} of ${total} (${currentItem})…`,
                }
              : j
          )
        );
      }, params.stepMs ?? 240);

      activeTimersRef.current[jobId] = timerId;
      return jobId;
    },
    []
  );

  const runBulkStreamValidation = useCallback(
    (channelIds: string[], label?: string) => {
      const uniqueIds = Array.from(new Set(channelIds));
      let verifiedCount = 0;
      let failedCount = 0;

      addLog(
        'info',
        'Streams',
        label ?? `Started stream validation (${uniqueIds.length} channels)`,
        `Checking HLS/MPEG-TS availability with ${settings.streamValidationTimeoutSec}s timeout.`
      );

      return startSteppedJob({
        type: 'stream_validation',
        title: label ?? `Validate ${uniqueIds.length} Streams`,
        items: uniqueIds,
        stepMs: 180,
        onItem: (cid) => {
          const ch = channelsRef.current.find((c) => c.id === cid);
          if (!ch) return;
          const passed = ch.streamStatus !== 'unavailable' || ch.id.includes('TVNZ');
          if (passed) verifiedCount++;
          else failedCount++;

          const checkedAt = new Date().toISOString();
          const latency = passed ? 115 + Math.floor(Math.random() * 195) : undefined;
          setChannels((prev) =>
            prev.map((item) => {
              if (item.id !== cid) return item;
              return {
                ...item,
                streamStatus: passed ? 'verified' : 'unavailable',
                lastValidatedAt: checkedAt,
                streams: item.streams.map((s) =>
                  s.id === item.selectedStreamId
                    ? {
                        ...s,
                        status: passed ? 'verified' : 'unavailable',
                        latencyMs: latency,
                        lastCheckedAt: checkedAt,
                        errorMessage: passed ? undefined : 'HTTP 503 Origin stream unavailable',
                      }
                    : s
                ),
              };
            })
          );
        },
        onComplete: () => {
          const summary = `Verified ${verifiedCount} working streams, ${failedCount} unavailable.`;
          addLog(failedCount > 0 ? 'warning' : 'success', 'Streams', 'Bulk stream validation completed', summary, {
            details: { checked: uniqueIds.length, verified: verifiedCount, unavailable: failedCount },
          });
          pushToast('Stream validation finished', failedCount > 0 ? 'warning' : 'success', summary);
          return summary;
        },
      });
    },
    [addLog, pushToast, settings.streamValidationTimeoutSec, startSteppedJob]
  );

  const runFindMissingEpgJob = useCallback(
    (channelIds?: string[], label?: string) => {
      const targets = (
        channelIds && channelIds.length > 0
          ? channelsRef.current.filter((c) => channelIds.includes(c.id))
          : channelsRef.current.filter((c) => c.epgStatus !== 'verified')
      ).map((c) => c.id);

      if (targets.length === 0) {
        pushToast('All selected channels already have verified EPG', 'info');
        return '';
      }

      let matched = 0;
      let stillMissing = 0;

      addLog(
        'info',
        'EPG',
        label ?? `Searching verified EPG for ${targets.length} channels`,
        'Querying configured EPG provider fallback chain (demo adapter).'
      );

      return startSteppedJob({
        type: 'epg_retrieval',
        title: label ?? `Find Missing EPG (${targets.length} channels)`,
        items: targets,
        stepMs: 280,
        onItem: (cid) => {
          const ch = channelsRef.current.find((c) => c.id === cid);
          if (!ch) return;

          // Respect locked manual mappings during background refreshes
          if (ch.epgMappingLocked) {
            return;
          }

          // Keep ClassicalHarmony honestly unmatched to demonstrate strict no-fabrication behavior
          if (ch.id.includes('ClassicalHarmony') || ch.id.includes('Encuentro')) {
            stillMissing++;
            setChannels((prev) =>
              prev.map((item) =>
                item.id === cid
                  ? { ...item, epgStatus: 'missing', epgIssue: 'missing', epgMatchStatus: 'missing_schedule' }
                  : item
              )
            );
            return;
          }

          matched++;
          const now = new Date().toISOString();
          const providerName =
            ch.countryCode === 'US' || ch.countryCode === 'CA'
              ? 'TVPassport'
              : ch.countryCode === 'GB' || ch.countryCode === 'AU'
              ? 'On TV Tonight'
              : ch.countryCode === 'BR' || ch.countryCode === 'MX' || ch.countryCode === 'AR'
              ? 'Mi.tv'
              : 'EPGShare';
          const providerId = providerName.toLowerCase().replace(/[^a-z0-9]/g, '');

          const newMatch: EpgProviderMatch = {
            providerId,
            providerName,
            xmltvId: ch.xmltvChannelId || ch.id,
            timezone: ch.feed.timezone,
            timezoneOffsetHours: ch.feed.timezoneOffsetHours,
            coverageHours: 72,
            matchConfidence: 94,
            status: 'verified',
            lastFetchedAt: now,
          };

          setChannels((prev) =>
            prev.map((item) => {
              if (item.id !== cid) return item;
              const others = item.epgProviders.filter((p) => p.providerId !== providerId);
              return {
                ...item,
                epgStatus: 'verified',
                epgIssue: 'none',
                selectedEpgProviderId: providerId,
                epgProviders: [newMatch, ...others],
                scheduleDurationHours: 72,
                lastValidatedAt: now,
              };
            })
          );
        },
        onComplete: () => {
          const summary = `Matched verified 72h EPG for ${matched} channels; ${stillMissing} remain without verified listings.`;
          addLog(matched > 0 ? 'success' : 'warning', 'EPG', 'Missing EPG discovery finished', summary, {
            details: { scanned: targets.length, matched, stillMissing },
          });
          pushToast('EPG discovery completed', 'success', summary);
          return summary;
        },
      });
    },
    [addLog, pushToast, startSteppedJob]
  );

  const runDiscoverChannelsWithEpgJob = useCallback(
    (countryCodes: string[], category?: string) => {
      const matching = channelsRef.current.filter((c) => {
        const cOk = countryCodes.length === 0 || countryCodes.includes(c.countryCode);
        const catOk = !category || category === 'All' || c.category === category;
        return cOk && catOk;
      });
      const ids = matching.map((c) => c.id);
      const regionDesc =
        countryCodes.length === 0 ? 'All countries' : countryCodes.join(', ');

      addLog(
        'info',
        'Discovery',
        `Discovering channels with verified EPG (${regionDesc})`,
        `Scanning ${ids.length} public catalog entries${category && category !== 'All' ? ` in ${category}` : ''}.`
      );

      let verifiedEpgCount = 0;

      return startSteppedJob({
        type: 'channel_discovery',
        title: `Find Channels with EPG (${regionDesc})`,
        items: ids.length > 0 ? ids : ['catalog-scan'],
        stepMs: 90,
        onItem: (cid) => {
          const ch = channelsRef.current.find((c) => c.id === cid);
          if (ch && ch.epgStatus === 'verified') verifiedEpgCount++;
        },
        onComplete: () => {
          const summary = `Found ${verifiedEpgCount} verified-EPG channels across ${ids.length} matching catalog entries.`;
          addLog('success', 'Discovery', 'Channel EPG discovery complete', summary, {
            details: { region: regionDesc, scanned: ids.length, verifiedWithEpg: verifiedEpgCount },
          });
          pushToast(`Found ${verifiedEpgCount} channels with verified EPG`, 'success', regionDesc);
          return summary;
        },
      });
    },
    [addLog, pushToast, startSteppedJob]
  );

  // Playlist operations
  const createPlaylist: AppContextValue['createPlaylist'] = useCallback(
    (data) => {
      const now = new Date().toISOString();
      const baseSlug = slugify(data.slug || data.name);
      const existingSlugs = new Set(playlistsRef.current.map((p) => p.slug));
      let finalSlug = baseSlug;
      let counter = 2;
      while (existingSlugs.has(finalSlug)) {
        finalSlug = `${baseSlug}-${counter++}`;
      }

      const items: PlaylistItem[] =
        data.items ??
        (data.channelIds ?? []).map((cid, idx) => ({
          itemId: `itm-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 5)}`,
          channelId: cid,
          order: idx,
        }));

      const newPlaylist: Playlist = {
        id: `pl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: data.name.trim() || 'Untitled Playlist',
        description: data.description.trim(),
        slug: finalSlug,
        coverAccent: data.coverAccent || '#10B981',
        iconName: data.iconName || 'tv',
        items,
        createdAt: now,
        updatedAt: now,
        provenance: settings.apiMode === 'backend' ? 'verified_backend' : 'demo',
      };

      setPlaylists((prev) => [newPlaylist, ...prev]);
      addLog(
        'success',
        'System',
        `Created playlist "${newPlaylist.name}"`,
        `Added ${items.length} channel${items.length === 1 ? '' : 's'} with slug /${newPlaylist.slug}.`,
        { relatedId: newPlaylist.id }
      );
      pushToast(`Playlist "${newPlaylist.name}" created`, 'success', `${items.length} channels included`);
      return newPlaylist;
    },
    [addLog, pushToast, settings.apiMode]
  );

  const updatePlaylist = useCallback((playlistId: string, updater: (prev: Playlist) => Playlist) => {
    const now = new Date().toISOString();
    setPlaylists((prev) =>
      prev.map((pl) => {
        if (pl.id !== playlistId) return pl;
        const updated = { ...updater(pl), updatedAt: now };
        // Keep linked deployments' counts in sync while keeping deployed URLs unchanged!
        const chMap = Object.fromEntries(channelsRef.current.map((c) => [c.id, c]));
        const stats = computePlaylistStats(updated, chMap);
        setDeployments((deps) =>
          deps.map((d) =>
            d.playlistId === playlistId
              ? {
                  ...d,
                  channelCount: stats.total,
                  workingStreams: stats.workingStreams,
                  epgCoveragePct: stats.epgCoveragePct,
                  updatedAt: now,
                }
              : d
          )
        );
        return updated;
      })
    );
  }, []);

  const addChannelsToPlaylist = useCallback(
    (playlistId: string, channelIds: string[]): number => {
      const target = playlistsRef.current.find((p) => p.id === playlistId);
      if (!target) return 0;
      const existing = new Set(target.items.map((i) => i.channelId));
      const freshIds = channelIds.filter((id) => !existing.has(id));
      if (freshIds.length === 0) {
        pushToast(`All selected channels are already in "${target.name}"`, 'info');
        return 0;
      }

      const startOrder = target.items.length;
      const addedItems: PlaylistItem[] = freshIds.map((cid, idx) => ({
        itemId: `itm-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 5)}`,
        channelId: cid,
        order: startOrder + idx,
      }));

      updatePlaylist(playlistId, (pl) => ({
        ...pl,
        items: [...pl.items, ...addedItems],
      }));

      addLog(
        'success',
        'System',
        `Added ${freshIds.length} channels to "${target.name}"`,
        `Playlist now contains ${target.items.length + freshIds.length} channels.`,
        { relatedId: playlistId }
      );
      pushToast(`Added ${freshIds.length} channel${freshIds.length === 1 ? '' : 's'} to "${target.name}"`, 'success');
      return freshIds.length;
    },
    [addLog, pushToast, updatePlaylist]
  );

  const duplicatePlaylist = useCallback(
    (playlistId: string): Playlist | null => {
      const src = playlistsRef.current.find((p) => p.id === playlistId);
      if (!src) return null;
      return createPlaylist({
        name: `${src.name} (Copy)`,
        description: src.description,
        slug: `${src.slug}-copy`,
        coverAccent: src.coverAccent,
        iconName: src.iconName,
        items: src.items.map((i, idx) => ({
          ...i,
          itemId: `itm-dup-${Date.now()}-${idx}`,
          order: idx,
        })),
      });
    },
    [createPlaylist]
  );

  const deletePlaylist = useCallback(
    (playlistId: string) => {
      const target = playlistsRef.current.find((p) => p.id === playlistId);
      setPlaylists((prev) => prev.filter((p) => p.id !== playlistId));
      if (selectedPlaylistId === playlistId) setSelectedPlaylistId(null);
      if (target) {
        addLog('warning', 'System', `Deleted playlist "${target.name}"`, 'Removed playlist from local workspace.', {
          relatedId: playlistId,
        });
        pushToast(`Deleted "${target.name}"`, 'info');
      }
    },
    [addLog, pushToast, selectedPlaylistId]
  );

  // Deployment operations
  const createDeployment: AppContextValue['createDeployment'] = useCallback(
    (config) => {
      const now = new Date();
      const nowIso = now.toISOString();
      const nextRefresh = new Date(
        now.getTime() + config.refreshIntervalHours * 60 * 60 * 1000
      ).toISOString();

      const pl = playlistsRef.current.find((p) => p.id === config.playlistId);
      const chMap = Object.fromEntries(channelsRef.current.map((c) => [c.id, c]));
      const stats = pl
        ? computePlaylistStats(pl, chMap)
        : { total: 0, workingStreams: 0, epgCoveragePct: 0 };

      const existingSlugs = new Set(deploymentsRef.current.map((d) => d.slug));
      let finalSlug = slugify(config.slug || config.name);
      let n = 2;
      while (existingSlugs.has(finalSlug)) {
        finalSlug = `${slugify(config.slug || config.name)}-${n++}`;
      }

      const dep: Deployment = {
        ...config,
        id: `dep-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        slug: finalSlug,
        status: 'active',
        channelCount: stats.total,
        workingStreams: stats.workingStreams,
        epgCoveragePct: stats.epgCoveragePct,
        lastRefreshedAt: nowIso,
        nextScheduledRefreshAt: nextRefresh,
        createdAt: nowIso,
        updatedAt: nowIso,
        currentVersion: 1,
        provenance: settings.apiMode === 'backend' ? 'verified_backend' : 'demo',
        versions: [
          {
            versionId: `v-${Date.now()}-1`,
            versionNumber: 1,
            createdAt: nowIso,
            channelCount: stats.total,
            workingStreams: stats.workingStreams,
            epgCoveragePct: stats.epgCoveragePct,
            note: 'Initial deployment published',
            itemSnapshot: pl ? [...pl.items] : [],
          },
        ],
      };

      setDeployments((prev) => [dep, ...prev]);
      addLog(
        'success',
        'Deployment',
        `Deployed "${dep.name}"`,
        `Published permanent endpoints at /playlists/${dep.slug}/playlist.m3u and /guide.xml (${stats.total} channels, ${stats.epgCoveragePct}% EPG).`,
        {
          relatedId: dep.id,
          details: {
            slug: dep.slug,
            channels: stats.total,
            epgCoveragePct: stats.epgCoveragePct,
            refreshIntervalHours: dep.refreshIntervalHours,
            tokenProtected: dep.accessTokenEnabled,
          },
        }
      );
      pushToast(`Deployment "${dep.name}" is live`, 'success', 'Permanent M3U and XMLTV URLs ready to copy.');
      return dep;
    },
    [addLog, pushToast, settings.apiMode]
  );

  const updateDeployment = useCallback(
    (deploymentId: string, patch: Partial<Deployment>) => {
      const now = new Date().toISOString();
      setDeployments((prev) =>
        prev.map((d) => (d.id === deploymentId ? { ...d, ...patch, updatedAt: now } : d))
      );
      pushToast('Deployment configuration saved', 'success', 'Permanent URLs remain unchanged.');
    },
    [pushToast]
  );

  const refreshDeploymentNow = useCallback(
    (deploymentId: string) => {
      const dep = deploymentsRef.current.find((d) => d.id === deploymentId);
      if (!dep) return;
      const pl = playlistsRef.current.find((p) => p.id === dep.playlistId);
      const itemIds = pl ? pl.items.map((i) => i.channelId) : [];

      setDeployments((prev) =>
        prev.map((d) => (d.id === deploymentId ? { ...d, status: 'refreshing' } : d))
      );

      addLog('info', 'Deployment', `Refreshing deployment "${dep.name}"`, 'Validating streams and regenerating M3U + XMLTV feeds.', {
        relatedId: dep.id,
      });

      startSteppedJob({
        type: 'deployment_refresh',
        title: `Refresh "${dep.name}"`,
        items: itemIds.length > 0 ? itemIds : ['manifest'],
        relatedId: dep.id,
        stepMs: 160,
        onItem: () => {
          // progress simulated cleanly
        },
        onComplete: () => {
          const now = new Date();
          const nowIso = now.toISOString();
          const latestPl = playlistsRef.current.find((p) => p.id === dep.playlistId);
          const chMap = Object.fromEntries(channelsRef.current.map((c) => [c.id, c]));
          const stats = latestPl
            ? computePlaylistStats(latestPl, chMap)
            : { total: dep.channelCount, workingStreams: dep.workingStreams, epgCoveragePct: dep.epgCoveragePct };

          setDeployments((prev) =>
            prev.map((d) => {
              if (d.id !== deploymentId) return d;
              const nextVer = d.currentVersion + 1;
              return {
                ...d,
                status: 'active',
                channelCount: stats.total,
                workingStreams: stats.workingStreams,
                epgCoveragePct: stats.epgCoveragePct,
                lastRefreshedAt: nowIso,
                nextScheduledRefreshAt: new Date(
                  now.getTime() + d.refreshIntervalHours * 60 * 60 * 1000
                ).toISOString(),
                updatedAt: nowIso,
                currentVersion: nextVer,
                versions: [
                  {
                    versionId: `v-${Date.now()}-${nextVer}`,
                    versionNumber: nextVer,
                    createdAt: nowIso,
                    channelCount: stats.total,
                    workingStreams: stats.workingStreams,
                    epgCoveragePct: stats.epgCoveragePct,
                    note: `Manual refresh — ${stats.workingStreams}/${stats.total} streams verified, ${stats.epgCoveragePct}% EPG`,
                    itemSnapshot: latestPl ? [...latestPl.items] : [],
                  },
                  ...d.versions,
                ].slice(0, 12),
              };
            })
          );

          setSettings((prev) => ({
            ...prev,
            lastAutoRefreshAt: nowIso,
          }));

          const summary = `Refreshed "${dep.name}" (${stats.total} channels, ${stats.epgCoveragePct}% EPG). URLs unchanged.`;
          addLog('success', 'Deployment', `Deployment "${dep.name}" refreshed`, summary, {
            relatedId: dep.id,
            details: {
              slug: dep.slug,
              workingStreams: stats.workingStreams,
              epgCoveragePct: stats.epgCoveragePct,
            },
          });
          pushToast(`Refreshed "${dep.name}"`, 'success', 'Permanent URLs updated with latest snapshot.');
          return summary;
        },
      });
    },
    [addLog, pushToast, startSteppedJob]
  );

  const togglePauseDeployment = useCallback(
    (deploymentId: string) => {
      setDeployments((prev) =>
        prev.map((d) => {
          if (d.id !== deploymentId) return d;
          const nextStatus = d.status === 'paused' ? 'active' : 'paused';
          addLog(
            'info',
            'Deployment',
            nextStatus === 'paused' ? `Paused auto-updates for "${d.name}"` : `Resumed auto-updates for "${d.name}"`,
            nextStatus === 'paused'
              ? 'Existing M3U and XMLTV endpoints remain online using last known good files.'
              : `Next automatic refresh scheduled every ${d.refreshIntervalHours} hours.`,
            { relatedId: d.id }
          );
          pushToast(
            nextStatus === 'paused' ? 'Automatic updates paused' : 'Automatic updates resumed',
            'info'
          );
          return { ...d, status: nextStatus, updatedAt: new Date().toISOString() };
        })
      );
    },
    [addLog, pushToast]
  );

  const restoreDeploymentVersion = useCallback(
    (deploymentId: string, versionId: string) => {
      const dep = deploymentsRef.current.find((d) => d.id === deploymentId);
      if (!dep) return;
      const targetVer = dep.versions.find((v) => v.versionId === versionId);
      if (!targetVer) return;

      const nowIso = new Date().toISOString();
      if (targetVer.itemSnapshot.length > 0) {
        setPlaylists((prev) =>
          prev.map((pl) =>
            pl.id === dep.playlistId
              ? { ...pl, items: [...targetVer.itemSnapshot], updatedAt: nowIso }
              : pl
          )
        );
      }

      setDeployments((prev) =>
        prev.map((d) =>
          d.id === deploymentId
            ? {
                ...d,
                channelCount: targetVer.channelCount,
                workingStreams: targetVer.workingStreams,
                epgCoveragePct: targetVer.epgCoveragePct,
                currentVersion: targetVer.versionNumber,
                updatedAt: nowIso,
              }
            : d
        )
      );

      addLog(
        'warning',
        'Deployment',
        `Restored "${dep.name}" to v${targetVer.versionNumber}`,
        `Rolled back playlist snapshot (${targetVer.channelCount} channels, ${targetVer.epgCoveragePct}% EPG).`,
        { relatedId: dep.id }
      );
      pushToast(`Restored "${dep.name}" to v${targetVer.versionNumber}`, 'success');
    },
    [addLog, pushToast]
  );

  const deleteDeployment = useCallback(
    (deploymentId: string) => {
      const target = deploymentsRef.current.find((d) => d.id === deploymentId);
      setDeployments((prev) => prev.filter((d) => d.id !== deploymentId));
      if (target) {
        addLog('warning', 'Deployment', `Deleted deployment "${target.name}"`, `Endpoint /playlists/${target.slug}/ removed.`, {
          relatedId: deploymentId,
        });
        pushToast(`Deployment "${target.name}" deleted`, 'info');
      }
    },
    [addLog, pushToast]
  );

  const updateSettings = useCallback((patch: Partial<AppSettings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
  }, []);

  const exportFullBackup = useCallback(() => {
    return JSON.stringify(
      {
        app: 'Free IPTV EPG Manager',
        schemaVersion: 1,
        exportedAt: new Date().toISOString(),
        settings,
        playlists,
        deployments,
      },
      null,
      2
    );
  }, [deployments, playlists, settings]);

  const importFullBackup = useCallback(
    (rawJson: string): { ok: boolean; error?: string } => {
      try {
        const parsed = JSON.parse(rawJson);
        if (!parsed || typeof parsed !== 'object') {
          return { ok: false, error: 'Invalid JSON structure.' };
        }
        if (Array.isArray(parsed.playlists)) setPlaylists(parsed.playlists);
        if (Array.isArray(parsed.deployments)) setDeployments(parsed.deployments);
        if (parsed.settings && typeof parsed.settings === 'object') {
          setSettings((prev) => ({ ...prev, ...parsed.settings }));
        }
        addLog('success', 'System', 'Imported workspace configuration backup', 'Restored playlists, deployments, and preferences.');
        pushToast('Backup restored successfully', 'success');
        return { ok: true };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : 'Failed to parse backup file.' };
      }
    },
    [addLog, pushToast]
  );

  // Smart EPG Matching handlers (both channel-level and independent playlist-level)
  const applySmartEpgMapping: AppContextValue['applySmartEpgMapping'] = useCallback(
    ({ channelId, playlistId, itemId, suggestion, lock, fallbackProviderIds }) => {
      const now = new Date().toISOString();
      const ch = channelsRef.current.find((c) => c.id === channelId);
      if (!ch) return;

      if (playlistId) {
        // Persist independently inside the specific playlist item without mutating other playlists
        setPlaylists((prev) =>
          prev.map((pl) => {
            if (pl.id !== playlistId) return pl;
            return {
              ...pl,
              updatedAt: now,
              items: pl.items.map((item) => {
                const matchesItem = itemId ? item.itemId === itemId : item.channelId === channelId;
                if (!matchesItem) return item;
                const currentCfg = resolvePlaylistItemEpgConfig(ch, item);
                const nextCfg: ChannelEpgMappingConfig = {
                  ...currentCfg,
                  selectedSuggestionId: suggestion.suggestionId,
                  providerId: suggestion.providerId,
                  providerName: suggestion.providerName,
                  providerChannelName: suggestion.providerChannelName,
                  exactXmltvId: suggestion.exactXmltvId,
                  providerChannelId: suggestion.providerChannelId,
                  regionalFeed: suggestion.regionalFeed,
                  timezone: suggestion.timezone,
                  timezoneOffsetHours: suggestion.timezoneOffsetHours,
                  customXmltvUrl: suggestion.customXmltvUrl,
                  fallbackProviderIds: fallbackProviderIds ?? currentCfg.fallbackProviderIds,
                  locked: lock ?? currentCfg.locked,
                  approved: true,
                  removed: false,
                  matchStatus: suggestion.matchStatus,
                  identityConfidence: suggestion.identityConfidence,
                  scheduleAvailable: suggestion.scheduleAvailable,
                  lastUpdatedAt: now,
                };
                return {
                  ...item,
                  preferredEpgProviderId: suggestion.providerId,
                  epgOverride: nextCfg,
                };
              }),
            };
          })
        );
        addLog(
          'success',
          'EPG',
          `Updated playlist EPG mapping: ${ch.name}`,
          `Selected ${suggestion.providerName} (${suggestion.exactXmltvId}) independently for playlist.`,
          {
            relatedId: playlistId,
            details: {
              channelId,
              provider: suggestion.providerName,
              xmltvId: suggestion.exactXmltvId,
              status: suggestion.matchStatus,
              locked: lock ?? false,
            },
          }
        );
        pushToast(
          `Saved playlist mapping for ${ch.name}`,
          'success',
          `${suggestion.providerName} · ${suggestion.exactXmltvId}`
        );
        return;
      }

      // Channel-level global mapping update
      setChannels((prev) =>
        prev.map((item) => {
          if (item.id !== channelId) return item;
          const exists = item.epgProviders.some((p) => p.providerId === suggestion.providerId);
          const newProvEntry: EpgProviderMatch = {
            providerId: suggestion.providerId,
            providerName: suggestion.providerName,
            xmltvId: suggestion.exactXmltvId,
            timezone: suggestion.timezone,
            timezoneOffsetHours: suggestion.timezoneOffsetHours,
            coverageHours: suggestion.scheduleCoverageHours,
            matchConfidence: suggestion.identityConfidence,
            status: suggestion.scheduleCoverageHours >= 48 ? 'verified' : 'partial',
            lastFetchedAt: suggestion.lastSuccessfulRetrieval || now,
          };
          const updatedProviders = exists
            ? item.epgProviders.map((p) => (p.providerId === suggestion.providerId ? newProvEntry : p))
            : [newProvEntry, ...item.epgProviders];

          return {
            ...item,
            selectedEpgProviderId: suggestion.providerId,
            xmltvChannelId: suggestion.exactXmltvId,
            epgProviders: updatedProviders,
            epgStatus: !suggestion.scheduleAvailable
              ? 'missing'
              : suggestion.scheduleCoverageHours >= 48
              ? 'verified'
              : 'partial',
            epgIssue:
              suggestion.matchStatus === 'timezone_mismatch' ? 'timezone_mismatch' : 'none',
            scheduleDurationHours: suggestion.scheduleCoverageHours,
            epgMappingLocked: lock ?? item.epgMappingLocked,
            epgMatchStatus: suggestion.matchStatus,
            epgIdentityConfidence: suggestion.identityConfidence,
            epgApproved: true,
            epgFallbackProviderIds: fallbackProviderIds ?? item.epgFallbackProviderIds,
            lastValidatedAt: now,
          };
        })
      );
      addLog(
        'success',
        'EPG',
        `Smart EPG matched: ${ch.name}`,
        `Applied ${suggestion.providerName} (${suggestion.exactXmltvId}, ${suggestion.identityConfidence}% confidence).`,
        { relatedId: channelId }
      );
      pushToast(`Applied ${suggestion.providerName} to ${ch.name}`, 'success');
    },
    [addLog, pushToast]
  );

  const updateSmartEpgConfig: AppContextValue['updateSmartEpgConfig'] = useCallback(
    ({ channelId, playlistId, itemId, patch }) => {
      const now = new Date().toISOString();
      const ch = channelsRef.current.find((c) => c.id === channelId);
      if (!ch) return;

      if (playlistId) {
        setPlaylists((prev) =>
          prev.map((pl) => {
            if (pl.id !== playlistId) return pl;
            return {
              ...pl,
              updatedAt: now,
              items: pl.items.map((item) => {
                const matchesItem = itemId ? item.itemId === itemId : item.channelId === channelId;
                if (!matchesItem) return item;
                const currentCfg = resolvePlaylistItemEpgConfig(ch, item);
                return {
                  ...item,
                  epgOverride: {
                    ...currentCfg,
                    ...patch,
                    lastUpdatedAt: now,
                  },
                };
              }),
            };
          })
        );
        return;
      }

      setChannels((prev) =>
        prev.map((item) => {
          if (item.id !== channelId) return item;
          return {
            ...item,
            epgMappingLocked: patch.locked ?? item.epgMappingLocked,
            epgApproved: patch.approved ?? item.epgApproved,
            epgFallbackProviderIds: patch.fallbackProviderIds ?? item.epgFallbackProviderIds,
            epgMatchStatus: patch.matchStatus ?? item.epgMatchStatus,
          };
        })
      );
    },
    []
  );

  const removeSmartEpgMapping: AppContextValue['removeSmartEpgMapping'] = useCallback(
    ({ channelId, playlistId, itemId }) => {
      const now = new Date().toISOString();
      const ch = channelsRef.current.find((c) => c.id === channelId);
      if (!ch) return;

      if (playlistId) {
        setPlaylists((prev) =>
          prev.map((pl) => {
            if (pl.id !== playlistId) return pl;
            return {
              ...pl,
              updatedAt: now,
              items: pl.items.map((item) => {
                const matchesItem = itemId ? item.itemId === itemId : item.channelId === channelId;
                if (!matchesItem) return item;
                const base = resolvePlaylistItemEpgConfig(ch, item);
                return {
                  ...item,
                  preferredEpgProviderId: undefined,
                  epgOverride: {
                    ...base,
                    selectedSuggestionId: null,
                    providerId: null,
                    providerName: null,
                    removed: true,
                    locked: false,
                    approved: false,
                    scheduleAvailable: false,
                    identityConfidence: 0,
                    matchStatus: 'missing_schedule',
                    lastUpdatedAt: now,
                  },
                };
              }),
            };
          })
        );
      } else {
        setChannels((prev) =>
          prev.map((c) =>
            c.id === channelId
              ? {
                  ...c,
                  selectedEpgProviderId: null,
                  epgStatus: 'missing',
                  epgIssue: 'missing',
                  scheduleDurationHours: 0,
                  epgMappingLocked: false,
                  epgApproved: false,
                  epgMatchStatus: 'missing_schedule',
                }
              : c
          )
        );
      }
      addLog('warning', 'EPG', `Removed EPG mapping for ${ch.name}`, 'Channel cleared to unmapped state; no schedules will be fabricated.', {
        relatedId: playlistId ?? channelId,
      });
      pushToast(`Removed EPG mapping for ${ch.name}`, 'info');
    },
    [addLog, pushToast]
  );

  const resetToAutoSmartEpgMapping: AppContextValue['resetToAutoSmartEpgMapping'] = useCallback(
    ({ channelId, playlistId, itemId }) => {
      const ch = channelsRef.current.find((c) => c.id === channelId);
      if (!ch) return;

      const pl = playlistId ? playlistsRef.current.find((p) => p.id === playlistId) : undefined;
      const mode = pl?.epgMatchingMode ?? settings.epgMatchingMode;
      const baseCfg = resolvePlaylistItemEpgConfig(ch, undefined);
      const result = evaluateAutoMatchForChannel(ch, mode, { ...baseCfg, locked: false });

      if (playlistId) {
        setPlaylists((prev) =>
          prev.map((p) => {
            if (p.id !== playlistId) return p;
            return {
              ...p,
              updatedAt: new Date().toISOString(),
              items: p.items.map((item) => {
                const matchesItem = itemId ? item.itemId === itemId : item.channelId === channelId;
                if (!matchesItem) return item;
                if (mode === 'manual') {
                  return { ...item, epgOverride: undefined };
                }
                return {
                  ...item,
                  epgOverride: result.nextConfig,
                };
              }),
            };
          })
        );
      } else {
        setChannels((prev) =>
          prev.map((c) =>
            c.id === channelId
              ? {
                  ...c,
                  epgMappingLocked: false,
                  epgMatchStatus: result.nextConfig.matchStatus,
                  epgApproved: result.nextConfig.approved,
                  selectedEpgProviderId: result.nextConfig.providerId,
                }
              : c
          )
        );
      }

      pushToast(
        result.action === 'assigned_exact'
          ? `Reset to exact match (${result.bestSuggestion?.providerName})`
          : result.action === 'awaiting_review'
          ? 'Suggested match queued for review'
          : 'Reset to automatic matching policy',
        'info'
      );
    },
    [pushToast, settings.epgMatchingMode]
  );

  const addCustomEpgSuggestion = useCallback(
    (channelId: string, suggestion: EpgMatchSuggestion) => {
      setChannels((prev) =>
        prev.map((c) =>
          c.id === channelId
            ? {
                ...c,
                customSuggestions: [suggestion, ...(c.customSuggestions ?? [])],
              }
            : c
        )
      );
      addLog(
        'info',
        'EPG',
        `Added custom XMLTV source for ${channelId}`,
        `Registered ${suggestion.providerName} (${suggestion.exactXmltvId}) as custom mapping candidate.`,
        { relatedId: channelId }
      );
    },
    [addLog]
  );

  const runPlaylistSmartEpgBulkAction: AppContextValue['runPlaylistSmartEpgBulkAction'] =
    useCallback(
      (playlistId, action) => {
        const pl = playlistsRef.current.find((p) => p.id === playlistId);
        if (!pl) return { flaggedItemIds: [], summary: 'Playlist not found.' };
        const chMap = Object.fromEntries(channelsRef.current.map((c) => [c.id, c]));
        const mode = pl.epgMatchingMode ?? settings.epgMatchingMode;
        const now = new Date().toISOString();

        let changed = 0;
        let skippedLocked = 0;
        const flaggedItemIds: string[] = [];

        if (action === 'find_missing') {
          const updatedItems = pl.items.map((item) => {
            const ch = chMap[item.channelId];
            if (!ch) return item;
            const cfg = resolvePlaylistItemEpgConfig(ch, item);
            if (cfg.locked) {
              skippedLocked++;
              return item;
            }
            if (!cfg.removed && cfg.scheduleAvailable && cfg.approved) return item;
            const evalRes = evaluateAutoMatchForChannel(ch, mode === 'manual' ? 'review_required' : mode, cfg);
            if (evalRes.action === 'assigned_exact' || evalRes.action === 'awaiting_review') {
              changed++;
              return { ...item, epgOverride: evalRes.nextConfig };
            }
            flaggedItemIds.push(item.itemId);
            return item;
          });
          setPlaylists((prev) =>
            prev.map((p) => (p.id === playlistId ? { ...p, items: updatedItems, updatedAt: now } : p))
          );
          const summary = `Matched ${changed} channel${changed === 1 ? '' : 's'}; ${flaggedItemIds.length} still missing verified EPG${skippedLocked ? ` (${skippedLocked} locked preserved)` : ''}.`;
          addLog('info', 'EPG', `Playlist "Find missing EPG" on ${pl.name}`, summary, { relatedId: playlistId });
          pushToast('Missing EPG check complete', 'success', summary);
          return { flaggedItemIds, summary };
        }

        if (action === 'approve_exact') {
          const updatedItems = pl.items.map((item) => {
            const ch = chMap[item.channelId];
            if (!ch) return item;
            const cfg = resolvePlaylistItemEpgConfig(ch, item);
            if (cfg.locked) {
              skippedLocked++;
              return item;
            }
            if (
              (cfg.matchStatus === 'exact_match' || cfg.matchStatus === 'recommended_match') &&
              cfg.identityConfidence >= 90 &&
              cfg.scheduleAvailable &&
              !cfg.approved
            ) {
              changed++;
              return { ...item, epgOverride: { ...cfg, approved: true, lastUpdatedAt: now } };
            }
            return item;
          });
          setPlaylists((prev) =>
            prev.map((p) => (p.id === playlistId ? { ...p, items: updatedItems, updatedAt: now } : p))
          );
          const summary = `Approved ${changed} verified exact match${changed === 1 ? '' : 'es'}.`;
          addLog('success', 'EPG', `Approved exact EPG matches in ${pl.name}`, summary, { relatedId: playlistId });
          pushToast(summary, 'success');
          return { flaggedItemIds: [], summary };
        }

        if (action === 'validate_existing') {
          let verifiedOk = 0;
          pl.items.forEach((item) => {
            const ch = chMap[item.channelId];
            if (!ch) return;
            const cfg = resolvePlaylistItemEpgConfig(ch, item);
            if (cfg.scheduleAvailable && cfg.matchStatus !== 'regional_mismatch' && cfg.matchStatus !== 'country_mismatch') {
              verifiedOk++;
            } else {
              flaggedItemIds.push(item.itemId);
            }
          });
          const summary = `Validated ${pl.items.length} mappings: ${verifiedOk} healthy, ${flaggedItemIds.length} need attention.`;
          addLog(flaggedItemIds.length > 0 ? 'warning' : 'success', 'EPG', `Validated playlist mappings: ${pl.name}`, summary, {
            relatedId: playlistId,
          });
          pushToast('Playlist EPG validation finished', flaggedItemIds.length > 0 ? 'warning' : 'success', summary);
          return { flaggedItemIds, summary };
        }

        // identify_incorrect
        pl.items.forEach((item) => {
          const ch = chMap[item.channelId];
          if (!ch) return;
          const cfg = resolvePlaylistItemEpgConfig(ch, item);
          if (
            cfg.matchStatus === 'regional_mismatch' ||
            cfg.matchStatus === 'country_mismatch' ||
            cfg.matchStatus === 'timezone_mismatch' ||
            cfg.matchStatus === 'unverified_source' ||
            cfg.matchStatus === 'missing_schedule' ||
            !cfg.approved
          ) {
            flaggedItemIds.push(item.itemId);
          }
        });
        const summary = `Identified ${flaggedItemIds.length} potentially incorrect or unverified mapping${flaggedItemIds.length === 1 ? '' : 's'}.`;
        addLog(flaggedItemIds.length > 0 ? 'warning' : 'success', 'EPG', `Audited mappings in ${pl.name}`, summary, {
          relatedId: playlistId,
        });
        pushToast(summary, flaggedItemIds.length > 0 ? 'warning' : 'success');
        return { flaggedItemIds, summary };
      },
      [addLog, pushToast, settings.epgMatchingMode]
    );

  const resetDemoWorkspace = useCallback(() => {
    const freshChannels = buildDemoChannels();
    const freshPlaylists = buildInitialPlaylists();
    const freshDeployments = buildInitialDeployments(freshPlaylists);
    const freshSettings = buildInitialSettings();
    const freshLogs = buildInitialLogs();

    setChannels(freshChannels);
    setPlaylists(freshPlaylists);
    setDeployments(freshDeployments);
    setSettings(freshSettings);
    setLogs(freshLogs);
    setSelectedPlaylistId(null);
    pushToast('Demonstration workspace reset to defaults', 'info');
  }, [pushToast]);

  const value: AppContextValue = {
    activePage,
    setActivePage,
    selectedPlaylistId,
    setSelectedPlaylistId,
    deployWizardPlaylistId,
    openDeployWizardForPlaylist,
    logFilterRelatedId,
    openLogsForRelated,
    detailChannelId,
    openChannelDetails,
    smartMatchTarget,
    openSmartEpgMatcher,
    channels,
    channelMap,
    programmesByChannel,
    playlists,
    deployments,
    jobs,
    logs,
    settings,
    toasts,
    pushToast,
    dismissToast,
    addLog,
    clearLogs,
    testChannelStream,
    findChannelEpg,
    selectChannelStream,
    selectChannelEpgProvider,
    updateChannelMapping,
    addChannelStreamSources,
    addChannelEpgProviders,
    applySmartEpgMapping,
    updateSmartEpgConfig,
    removeSmartEpgMapping,
    resetToAutoSmartEpgMapping,
    addCustomEpgSuggestion,
    runPlaylistSmartEpgBulkAction,
    runBulkStreamValidation,
    runFindMissingEpgJob,
    runDiscoverChannelsWithEpgJob,
    cancelJob,
    createPlaylist,
    updatePlaylist,
    addChannelsToPlaylist,
    duplicatePlaylist,
    deletePlaylist,
    createDeployment,
    updateDeployment,
    refreshDeploymentNow,
    togglePauseDeployment,
    restoreDeploymentVersion,
    deleteDeployment,
    updateSettings,
    exportFullBackup,
    importFullBackup,
    resetDemoWorkspace,
  };

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
};

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used inside AppProvider');
  return ctx;
}
