import { buildDeploymentUrls } from '../services/deploymentUrls';
import React, { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CalendarSearch,
  Check,
  CheckCircle2,
  Copy,
  Download,
  Edit3,
  History,
  KeyRound,
  Pause,
  Play,
  Plus,
  QrCode,
  RefreshCw,
  Rocket,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { formatRelativeTime } from '../components/ChannelVisuals';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { QrCodeModal } from '../components/QrCodeModal';
import { useApp } from '../context/AppContext';
import { copyText } from '../services/clipboard';
import { apiClient } from '../services/apiClient';
import {
  computePlaylistStats,
  slugify,
  triggerFileDownload,
} from '../services/playlistSerializer';
import {
  Deployment,
  EpgDurationDays,
  PlaylistValidationReport,
  RefreshIntervalHours,
  SelfHealingMode,
} from '../types/iptv';

const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,79}$/;

export const Deployments: React.FC = () => {
  const {
    playlists,
    deployments,
    channelMap,
    programmesByChannel,
    settings,
    jobs,
    deployWizardPlaylistId,
    openDeployWizardForPlaylist,
    createDeployment,
    updateDeployment,
    refreshDeploymentNow,
    revalidateDeployment,
    syncDeploymentEpg,
    togglePauseDeployment,
    restoreDeploymentVersion,
    deleteDeployment,
    openLogsForRelated,
    pushToast,
  } = useApp();

  // Wizard State (4 Steps)
  const [savingDeployment, setSavingDeployment] = useState(false);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [wizardStep, setWizardStep] = useState<1 | 2 | 3 | 4>(1);
  const [editingDepId, setEditingDepId] = useState<string | null>(null);

  const [selectedPlaylistId, setSelectedPlaylistId] = useState<string>(playlists[0]?.id ?? '');
  const [depName, setDepName] = useState('');
  const [depSlug, setDepSlug] = useState('');
  const [autoStreamUpdates, setAutoStreamUpdates] = useState(true);
  const [autoEpgUpdates, setAutoEpgUpdates] = useState(true);
  const [autoFailover, setAutoFailover] = useState(false);
  const [selfHealingEnabled, setSelfHealingEnabled] = useState(false);
  const [selfHealingMode, setSelfHealingMode] = useState<SelfHealingMode>('stream_epg');
  const [refreshIntervalHours, setRefreshIntervalHours] = useState<RefreshIntervalHours>(
    settings.autoRefreshIntervalHours
  );
  const [epgDurationDays, setEpgDurationDays] = useState<EpgDurationDays>(
    settings.defaultEpgDurationDays
  );
  const [preserveLastKnownGood, setPreserveLastKnownGood] = useState(true);
  const [accessTokenEnabled, setAccessTokenEnabled] = useState(false);
  const [accessToken, setAccessToken] = useState('');

  // Step 3 Validation
  const [validating, setValidating] = useState(false);
  const [validationReport, setValidationReport] = useState<PlaylistValidationReport | null>(null);

  // Utility modals
  const [copiedUrlKey, setCopiedUrlKey] = useState<string | null>(null);
  const [qrState, setQrState] = useState<{ label: string; url: string } | null>(null);
  const [versionsModalDep, setVersionsModalDep] = useState<Deployment | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Deployment | null>(null);

  // Automatically open wizard when routed from Playlist/Dashboard "Deploy" button
  useEffect(() => {
    if (deployWizardPlaylistId !== null) {
      const targetPl =
        playlists.find((p) => p.id === deployWizardPlaylistId) ?? playlists[0] ?? null;
      if (targetPl) {
        const linked = deployments.find((dep) => dep.playlistId === targetPl.id);
        if (linked) {
          // Deploying a playlist that already has an endpoint opens its
          // existing deployment instead of creating a duplicate slug.
          setEditingDepId(linked.id);
          setSelectedPlaylistId(linked.playlistId);
          setDepName(linked.name);
          setDepSlug(linked.slug);
          setAutoStreamUpdates(linked.autoStreamUpdates);
          setAutoEpgUpdates(linked.autoEpgUpdates);
          setAutoFailover(linked.autoFailover === true);
          setSelfHealingEnabled(linked.selfHealingEnabled === true);
          setSelfHealingMode(linked.selfHealingMode ?? 'stream_epg');
          setRefreshIntervalHours(linked.refreshIntervalHours);
          setEpgDurationDays(linked.epgDurationDays);
          setPreserveLastKnownGood(linked.preserveLastKnownGood);
          setAccessTokenEnabled(linked.accessTokenEnabled);
          setAccessToken(linked.accessToken);
          setValidationReport(null);
          setWizardStep(2);
        } else {
          setEditingDepId(null);
          setSelectedPlaylistId(targetPl.id);
          setDepName(`${targetPl.name} Feed`);
          setDepSlug(targetPl.slug);
          setWizardStep(1);
          setValidationReport(null);
        }
        setWizardOpen(true);
      }
      openDeployWizardForPlaylist(null);
    }
  }, [deployWizardPlaylistId, openDeployWizardForPlaylist, playlists, deployments]);

  const wizardSlug = slugify(depSlug || depName);
  const slugFormatValid = SLUG_PATTERN.test(wizardSlug);
  const slugConflict = deployments.find(
    (dep) => dep.slug === wizardSlug && dep.id !== editingDepId
  );
  const linkedWizardDeployment = deployments.find(
    (dep) => dep.playlistId === selectedPlaylistId && dep.id !== editingDepId
  );
  const slugBlocked = !editingDepId && (!slugFormatValid || Boolean(slugConflict));

  const startNewWizard = () => {
    const first = playlists[0];
    setEditingDepId(null);
    setSelectedPlaylistId(first?.id ?? '');
    setDepName(first ? `${first.name} Feed` : 'My Live TV Feed');
    setDepSlug(first ? first.slug : 'my-playlist');
    setAutoStreamUpdates(true);
    setAutoEpgUpdates(true);
    setAutoFailover(false);
    setSelfHealingEnabled(false);
    setSelfHealingMode('stream_epg');
    setRefreshIntervalHours(settings.autoRefreshIntervalHours);
    setEpgDurationDays(settings.defaultEpgDurationDays);
    setPreserveLastKnownGood(true);
    setAccessTokenEnabled(false);
    setAccessToken('');
    setValidationReport(null);
    setWizardStep(1);
    setWizardOpen(true);
  };

  const openEditDeployment = (dep: Deployment) => {
    setEditingDepId(dep.id);
    setSelectedPlaylistId(dep.playlistId);
    setDepName(dep.name);
    setDepSlug(dep.slug);
    setAutoStreamUpdates(dep.autoStreamUpdates);
    setAutoEpgUpdates(dep.autoEpgUpdates);
    setAutoFailover(dep.autoFailover === true);
    setSelfHealingEnabled(dep.selfHealingEnabled === true);
    setSelfHealingMode(dep.selfHealingMode ?? 'stream_epg');
    setRefreshIntervalHours(dep.refreshIntervalHours);
    setEpgDurationDays(dep.epgDurationDays);
    setPreserveLastKnownGood(dep.preserveLastKnownGood);
    setAccessTokenEnabled(dep.accessTokenEnabled);
    setAccessToken(dep.accessToken);
    setValidationReport(null);
    setWizardStep(2);
    setWizardOpen(true);
  };

  const runStep3Validation = async () => {
    const pl = playlists.find((p) => p.id === selectedPlaylistId);
    if (!pl) return;
    setWizardStep(3);
    setValidating(true);
    try {
      setValidationReport(await apiClient.validatePlaylist(pl, channelMap));
    } catch (error) {
      pushToast('Playlist validation failed', 'error', String(error));
    } finally {
      setValidating(false);
    }
  };

  const handleFinalizeDeploy = async () => {
    if (savingDeployment) return;
    if (!editingDepId) {
      if (!slugFormatValid) {
        pushToast('Invalid URL slug', 'error',
          'Use 1-80 lowercase letters, numbers or hyphens, starting with a letter or number.');
        return;
      }
      if (slugConflict) {
        pushToast('URL slug already in use', 'error',
          `The slug "${wizardSlug}" belongs to "${slugConflict.name}". Edit that deployment or choose a different slug.`);
        return;
      }
    }
    setSavingDeployment(true);
    if (editingDepId) {
      const saved = await updateDeployment(editingDepId, {
        name: depName.trim() || 'Untitled Deployment',
        autoStreamUpdates,
        autoEpgUpdates,
        autoFailover,
        selfHealingEnabled,
        selfHealingMode,
        refreshIntervalHours,
        epgDurationDays,
        preserveLastKnownGood,
        accessTokenEnabled,
        accessToken,
      });
      setSavingDeployment(false);
      if (!saved) return;
      setWizardOpen(false);
      setEditingDepId(null);
      return;
    }

    const saved = await createDeployment({
      playlistId: selectedPlaylistId,
      name: depName.trim() || 'Untitled Deployment',
      slug: wizardSlug,
      autoStreamUpdates,
      autoEpgUpdates,
      autoFailover,
      selfHealingEnabled,
      selfHealingMode,
      refreshIntervalHours,
      epgDurationDays,
      preserveLastKnownGood,
      accessTokenEnabled,
      accessToken,
    });
    setSavingDeployment(false);
    if (saved) setWizardOpen(false);
  };

  const handleCopyUrl = async (key: string, url: string) => {
    try {
      await copyText(url);
    } catch (error) {
      pushToast('Could not copy the URL', 'error', String(error));
      return;
    }
    setCopiedUrlKey(key);
    pushToast('Permanent URL copied to clipboard', 'success');
    window.setTimeout(() => setCopiedUrlKey(null), 1800);
  };

  const handleDownloadEndpoint = async (dep: Deployment, kind: 'm3u' | 'xmltv' | 'xmltvGz' | 'health') => {
    const urls = buildDeploymentUrls(settings.serverBaseUrl, dep.slug, dep.accessTokenEnabled, dep.accessToken);
    try {
      const publicUrl = new URL(urls[kind]);
      const response = await fetch(publicUrl.pathname + publicUrl.search);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement('a');
      link.href = url;
      link.download = publicUrl.pathname.split('/').at(-1) ?? 'playlist';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      pushToast('Download failed', 'error', String(error));
    }
  };

  const selectedWizardPlaylist = playlists.find((p) => p.id === selectedPlaylistId) ?? null;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="min-w-0">
          <div className="mb-2 inline-flex items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1 text-[10px] font-semibold uppercase tracking-[0.16em] text-[var(--muted)]">
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--primary)]" /> Published endpoints
          </div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-[var(--text)] sm:text-3xl">
            Deployments
          </h1>
          <p className="mt-1.5 max-w-3xl text-sm text-[var(--muted)]">
            Publish permanent M3U and XMLTV URLs for TiviMate, Jellyfin, Kodi, VLC, and other IPTV players.
          </p>
        </div>

        <button
          onClick={startNewWizard}
          disabled={playlists.length === 0}
          className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-semibold rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white transition-colors disabled:opacity-40 whitespace-nowrap"
        >
          <Plus className="w-4 h-4" />
          <span>Deploy Playlist</span>
        </button>
      </div>

      {/* Permanent URL Guarantee Banner */}
      <div className="premium-card border border-neutral-200 dark:border-[#242930] px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 text-xs text-neutral-600 dark:text-neutral-400">
        <div className="flex items-center gap-2.5">
          <ShieldCheck className="w-4 h-4 text-emerald-500 shrink-0" />
          <span>
            Permanent endpoint URLs remain identical when you edit channels or when scheduled refreshes run.
            Base server host: <span className="font-mono text-neutral-900 dark:text-neutral-100">{settings.serverBaseUrl}</span>
          </span>
        </div>
        <span className="font-mono text-[11px] text-neutral-500">
          {deployments.length} active deployment{deployments.length === 1 ? '' : 's'}
        </span>
      </div>

      {/* Deployments List */}
      {deployments.length === 0 ? (
        <div className="premium-card border border-neutral-200 dark:border-[#242930] p-12 text-center">
          <Rocket className="w-8 h-8 text-neutral-400 mx-auto" />
          <h2 className="mt-3 text-base font-display font-semibold text-neutral-900 dark:text-neutral-100">
            No deployed playlists yet
          </h2>
          <p className="mt-1 text-sm text-neutral-500 dark:text-neutral-400 max-w-md mx-auto">
            Launch the 4-step deployment wizard to validate a playlist and generate permanent M3U and XMLTV endpoints.
          </p>
          <button
            onClick={startNewWizard}
            className="mt-4 px-4 py-2 text-sm font-semibold rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white"
          >
            Start Deployment Wizard
          </button>
        </div>
      ) : (
        <div className="space-y-5">
          {deployments.map((dep) => {
            const urls = buildDeploymentUrls(
              settings.serverBaseUrl,
              dep.slug,
              dep.accessTokenEnabled,
              dep.accessToken
            );
            const refreshJob = jobs.find(
              (j) => j.type === 'deployment_refresh' && j.relatedId === dep.id && j.status === 'running'
            );
            const linkedPlaylist = playlists.find((p) => p.id === dep.playlistId);
            const healingStates = Object.values(dep.selfHealingState ?? {});
            const excludedHealing = healingStates.filter(
              (entry) => entry.state === 'excluded' || entry.state === 'recovering'
            );
            const pendingHealing = healingStates.filter((entry) => entry.state === 'pending');
            const restoredHealing = [...(dep.selfHealingEvents ?? [])]
              .filter((event) => event.event === 'restored')
              .sort((a, b) => String(b.at).localeCompare(String(a.at)));
            const configuredChannels = linkedPlaylist
              ? linkedPlaylist.items.filter((item) => item.enabled !== false).length
              : dep.channelCount;

            const urlRows: Array<{
              key: 'm3u' | 'xmltv' | 'xmltvGz' | 'health';
              label: string;
              url: string;
            }> = [
              { key: 'm3u', label: 'M3U Playlist', url: urls.m3u },
              { key: 'xmltv', label: 'XMLTV EPG', url: urls.xmltv },
              { key: 'xmltvGz', label: 'Compressed EPG', url: urls.xmltvGz },
              { key: 'health', label: 'Health Status', url: urls.health },
            ];

            return (
              <div
                key={dep.id}
                className="premium-card border border-neutral-200 dark:border-[#242930] overflow-hidden"
              >
                {/* Deployment Header */}
                <div className="p-6 border-b border-neutral-200 dark:border-[#242930] flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <h2 className="text-lg font-display font-bold text-neutral-900 dark:text-neutral-100">
                        {dep.name}
                      </h2>
                      <span className="text-neutral-300 dark:text-neutral-700">·</span>
                      <span
                        className={`text-xs font-semibold capitalize ${
                          dep.status === 'active'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : dep.status === 'refreshing'
                            ? 'text-sky-600 dark:text-sky-400'
                            : dep.status === 'paused'
                            ? 'text-amber-600 dark:text-amber-400'
                            : 'text-rose-600 dark:text-rose-400'
                        }`}
                      >
                        {dep.status}
                      </span>
                      <span className="text-neutral-300 dark:text-neutral-700">·</span>
                      <span className="text-xs font-mono text-neutral-500">v{dep.currentVersion}</span>
                      {dep.accessTokenEnabled && (
                        <>
                          <span className="text-neutral-300 dark:text-neutral-700">·</span>
                          <span className="inline-flex items-center gap-1 text-xs text-neutral-600 dark:text-neutral-400">
                            <KeyRound className="w-3 h-3 text-emerald-500" />
                            Token protected
                          </span>
                        </>
                      )}
                    </div>

                    <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-neutral-500 dark:text-neutral-400 tabular-nums">
                      <span>Playlist: {linkedPlaylist?.name ?? 'Detached'}</span>
                      <span>·</span>
                      <span>{dep.channelCount} channels ({dep.workingStreams} verified)</span>
                      <span>·</span>
                      <span className="text-emerald-600 dark:text-emerald-400 font-medium">
                        {dep.epgCoveragePct}% EPG ({dep.epgDurationDays}d)
                      </span>
                      <span>·</span>
                      <span>Refreshed {formatRelativeTime(dep.lastRefreshedAt)}</span>
                      <span>·</span>
                      <span>
                        Next: {dep.status === 'paused' ? 'Paused' : formatRelativeTime(dep.nextScheduledRefreshAt)} (every {dep.refreshIntervalHours}h)
                      </span>
                    </div>
                  </div>

                  {/* Deployment Actions */}
                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    <button
                      onClick={() => refreshDeploymentNow(dep.id)}
                      disabled={Boolean(refreshJob)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-50 whitespace-nowrap"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${refreshJob ? 'animate-spin' : ''}`} />
                      <span>Refresh Now</span>
                    </button>
                    <button
                      onClick={() => void syncDeploymentEpg(dep.id)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-neutral-200 dark:border-[#2D333B] text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-[#232830] whitespace-nowrap"
                      title="Refresh verified EPG schedules and the published XMLTV guide while preserving URLs, tokens and membership"
                    >
                      <CalendarSearch className="w-3.5 h-3.5" />
                      <span>Sync EPG</span>
                    </button>
                    <button
                      onClick={() => openEditDeployment(dep)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-neutral-200 dark:border-[#2D333B] text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-[#232830] whitespace-nowrap"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                      <span>Edit</span>
                    </button>
                    <button
                      onClick={() => togglePauseDeployment(dep.id)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-neutral-200 dark:border-[#2D333B] text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-[#232830] whitespace-nowrap"
                    >
                      {dep.status === 'paused' ? (
                        <>
                          <Play className="w-3.5 h-3.5" />
                          <span>Resume</span>
                        </>
                      ) : (
                        <>
                          <Pause className="w-3.5 h-3.5" />
                          <span>Pause</span>
                        </>
                      )}
                    </button>
                    <button
                      onClick={() => setVersionsModalDep(dep)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-neutral-200 dark:border-[#2D333B] text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-[#232830] whitespace-nowrap"
                    >
                      <History className="w-3.5 h-3.5" />
                      <span>Versions ({dep.versions.length})</span>
                    </button>
                    <button
                      onClick={() => openLogsForRelated(dep.id)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-neutral-200 dark:border-[#2D333B] text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-[#232830] whitespace-nowrap"
                    >
                      <Activity className="w-3.5 h-3.5" />
                      <span>Logs</span>
                    </button>
                    <button
                      onClick={() => setDeleteTarget(dep)}
                      className="p-1.5 rounded-lg text-neutral-400 hover:text-rose-600 hover:bg-rose-500/10"
                      title="Delete deployment"
                      aria-label={`Delete ${dep.name}`}
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                {/* Self-Healing status */}
                {dep.selfHealingEnabled && (
                  <div className="px-6 py-4 border-b border-emerald-500/20 bg-emerald-500/5">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="flex items-center gap-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                          <ShieldCheck className="w-3.5 h-3.5" />
                          Self-Healing enabled · {dep.selfHealingMode === 'stream' ? 'Stream only'
                            : dep.selfHealingMode === 'epg' ? 'EPG only' : 'Stream + EPG'}
                        </p>
                        <p className="mt-0.5 text-[11px] text-neutral-500 dark:text-neutral-400">
                          Last update: {dep.selfHealingUpdatedAt
                            ? formatRelativeTime(dep.selfHealingUpdatedAt)
                            : 'Waiting for first publication'}
                        </p>
                      </div>
                      <button
                        onClick={() => revalidateDeployment(dep.id)}
                        disabled={Boolean(refreshJob)}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-semibold rounded-lg border border-emerald-500/40 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/10 disabled:opacity-50"
                      >
                        <RefreshCw className={`w-3 h-3 ${refreshJob ? 'animate-spin' : ''}`} />
                        <span>Revalidate excluded</span>
                      </button>
                    </div>

                    <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-5 text-center">
                      {[
                        ['Configured', configuredChannels],
                        ['Published', dep.channelCount],
                        ['Excluded', excludedHealing.length],
                        ['Pending', pendingHealing.length],
                        ['Restored', restoredHealing.length],
                      ].map(([label, value]) => (
                        <div key={label} className="rounded-lg bg-[var(--surface)]/70 border border-[var(--border)] px-2 py-2">
                          <p className="text-[10px] uppercase tracking-wide text-[var(--muted)]">{label}</p>
                          <p className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-[var(--text)]">
                            {value}
                          </p>
                        </div>
                      ))}
                    </div>

                    {excludedHealing.length > 0 ? (
                      <div className="mt-3">
                        <p className="text-[11px] font-semibold text-neutral-700 dark:text-neutral-300">
                          Temporarily excluded channels
                        </p>
                        <div className="mt-1.5 max-h-52 overflow-y-auto divide-y divide-neutral-200 dark:divide-[#2A3038] rounded-lg border border-neutral-200 dark:border-[#2A3038] bg-[var(--surface)]/60">
                          {excludedHealing.map((entry) => (
                            <div key={entry.itemId} className="px-3 py-2 text-[11px]">
                              <div className="flex flex-wrap items-center justify-between gap-1.5">
                                <span className="font-semibold text-neutral-800 dark:text-neutral-200">
                                  {entry.channelName}
                                </span>
                                <span className={`font-medium ${
                                  entry.state === 'recovering'
                                    ? 'text-sky-600 dark:text-sky-400'
                                    : 'text-amber-600 dark:text-amber-400'
                                }`}>
                                  {entry.state === 'recovering' ? 'Recovering' : 'Temporarily excluded'}
                                </span>
                              </div>
                              <p className="mt-0.5 text-neutral-500 dark:text-neutral-400">{entry.reason}</p>
                              <p className="mt-0.5 font-mono text-[10px] text-neutral-400">
                                Stream verified: {entry.lastSuccessAt ? formatRelativeTime(entry.lastSuccessAt) : 'unknown'}
                                {' · '}Last attempt: {entry.lastRetryAt ? formatRelativeTime(entry.lastRetryAt) : 'unknown'}
                                {' · '}Last failure: {entry.lastFailureAt ? formatRelativeTime(entry.lastFailureAt) : 'unknown'}
                                {' · '}EPG retrieved: {entry.lastEpgSuccessAt ? formatRelativeTime(entry.lastEpgSuccessAt) : 'unknown'}
                              </p>
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : (
                      <p className="mt-3 text-[11px] text-neutral-500 dark:text-neutral-400">
                        All saved channels are currently eligible for publication.
                      </p>
                    )}

                    {restoredHealing.length > 0 && (
                      <p className="mt-2 truncate text-[11px] text-emerald-700 dark:text-emerald-300">
                        Recently restored: {restoredHealing.slice(0, 4).map((event) => event.name).join(', ')}
                      </p>
                    )}
                  </div>
                )}

                {/* Live Refresh Progress Bar */}
                {refreshJob && (
                  <div className="px-6 py-3 bg-emerald-500/8 border-b border-emerald-500/20">
                    <div className="flex items-center justify-between text-xs mb-1.5">
                      <span className="font-medium text-emerald-700 dark:text-emerald-300">
                        {refreshJob.detail}
                      </span>
                      <span className="font-mono tabular-nums font-semibold text-emerald-700 dark:text-emerald-300">
                        {refreshJob.progress}%
                      </span>
                    </div>
                    <div className="h-1.5 w-full rounded-full bg-neutral-200 dark:bg-[#272C33] overflow-hidden">
                      <div
                        className="h-full bg-emerald-500 transition-all duration-150"
                        style={{ width: `${refreshJob.progress}%` }}
                      />
                    </div>
                  </div>
                )}

                {/* Permanent URLs List */}
                <div className="divide-y divide-neutral-200 dark:divide-[#242930]">
                  {urlRows.map((row) => {
                    const copyKey = `${dep.id}-${row.key}`;
                    const isCopied = copiedUrlKey === copyKey;
                    return (
                      <div
                        key={row.key}
                        className="px-6 py-3 flex flex-col md:flex-row md:items-center justify-between gap-2.5 hover:bg-neutral-50/70 dark:hover:bg-[#1A1E24] transition-colors"
                      >
                        <div className="flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-4 min-w-0 flex-1">
                          <span className="text-xs font-semibold text-neutral-700 dark:text-neutral-300 w-32 shrink-0">
                            {row.label}
                          </span>
                          <code className="text-xs font-mono text-neutral-600 dark:text-neutral-300 truncate">
                            {row.url}
                          </code>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            onClick={() => handleCopyUrl(copyKey, row.url)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md border border-neutral-200 dark:border-[#2D333B] text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-[#232830] whitespace-nowrap"
                          >
                            {isCopied ? (
                              <Check className="w-3.5 h-3.5 text-emerald-500" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                            <span>{isCopied ? 'Copied' : 'Copy'}</span>
                          </button>
                          <button
                            onClick={() =>
                              setQrState({ label: `${dep.name} — ${row.label}`, url: row.url })
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md border border-neutral-200 dark:border-[#2D333B] text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-[#232830] whitespace-nowrap"
                            title="Show QR code"
                          >
                            <QrCode className="w-3.5 h-3.5" />
                            <span>QR</span>
                          </button>
                          <button
                            onClick={() => handleDownloadEndpoint(dep, row.key)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md border border-neutral-200 dark:border-[#2D333B] text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-[#232830] whitespace-nowrap"
                            title="Download file"
                          >
                            <Download className="w-3.5 h-3.5" />
                            <span>Download</span>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* 4-Step Deployment Wizard Modal */}
      {wizardOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-[2px] p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-2xl premium-card border border-neutral-200 dark:border-[#272C33] shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
            {/* Wizard Header */}
            <div className="px-6 py-4 border-b border-neutral-200 dark:border-[#242930] flex items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-display font-bold text-neutral-900 dark:text-neutral-100">
                  {editingDepId ? 'Edit Deployment Configuration' : 'Deploy Playlist Wizard'}
                </h2>
                <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
                  Step {wizardStep} of 4 —{' '}
                  {wizardStep === 1
                    ? 'Select a playlist'
                    : wizardStep === 2
                    ? 'Configure permanent URL and refresh cadence'
                    : wizardStep === 3
                    ? 'Validate streams and EPG coverage'
                    : 'Review and deploy permanent endpoints'}
                </p>
              </div>
              <button onClick={() => setWizardOpen(false)}>
                <X className="w-4 h-4 text-neutral-500" />
              </button>
            </div>

            {/* Step Indicator */}
            <div className="px-6 py-3 bg-neutral-50 dark:bg-[#131619] border-b border-neutral-200 dark:border-[#242930] grid grid-cols-4 gap-2 text-xs">
              {[
                { num: 1, label: '1. Playlist' },
                { num: 2, label: '2. Configure' },
                { num: 3, label: '3. Validate' },
                { num: 4, label: '4. Deploy' },
              ].map((s) => (
                <div
                  key={s.num}
                  className={`font-medium pb-1 border-b-2 transition-colors ${
                    wizardStep === s.num
                      ? 'border-emerald-500 text-emerald-600 dark:text-emerald-400'
                      : wizardStep > s.num
                      ? 'border-emerald-500/40 text-neutral-700 dark:text-neutral-300'
                      : 'border-neutral-200 dark:border-[#272C33] text-neutral-400'
                  }`}
                >
                  {s.label}
                </div>
              ))}
            </div>

            {/* Step Body */}
            <div className="p-6 overflow-y-auto flex-1 space-y-4">
              {/* STEP 1 */}
              {wizardStep === 1 && (
                <div className="space-y-2.5">
                  {linkedWizardDeployment && (
                    <div className="p-3 rounded-lg border border-sky-500/30 bg-sky-500/8 text-xs text-sky-800 dark:text-sky-300 flex flex-wrap items-center justify-between gap-2">
                      <span>
                        This playlist is already deployed as "{linkedWizardDeployment.name}" at
                        <span className="font-mono"> /{linkedWizardDeployment.slug}</span>.
                      </span>
                      <button
                        type="button"
                        onClick={() => openEditDeployment(linkedWizardDeployment)}
                        className="font-semibold underline underline-offset-2 whitespace-nowrap"
                      >
                        Edit that deployment
                      </button>
                    </div>
                  )}
                  {playlists.map((pl) => {
                    const st = computePlaylistStats(pl, channelMap);
                    const isPicked = selectedPlaylistId === pl.id;
                    return (
                      <button
                        type="button"
                        key={pl.id}
                        onClick={() => {
                          setSelectedPlaylistId(pl.id);
                          setDepName(`${pl.name} Feed`);
                          setDepSlug(pl.slug);
                        }}
                        className={`w-full text-left p-4 rounded-xl border transition-colors flex items-center justify-between gap-4 ${
                          isPicked
                            ? 'border-emerald-500 bg-emerald-500/8'
                            : 'border-neutral-200 dark:border-[#2A3038] hover:border-neutral-300 dark:hover:border-[#3A424D]'
                        }`}
                      >
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
                            {pl.name}
                          </p>
                          <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5 truncate">
                            {st.total} channels · {st.countries.length} countries · /{pl.slug}
                          </p>
                        </div>
                        <div className="text-right shrink-0">
                          <p className="text-sm font-mono tabular-nums font-bold text-emerald-600 dark:text-emerald-400">
                            {st.epgCoveragePct}% EPG
                          </p>
                          <p className="text-[11px] font-mono tabular-nums text-neutral-500">
                            {st.workingStreams}/{st.total} streams
                          </p>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}

              {/* STEP 2 */}
              {wizardStep === 2 && (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-medium mb-1">Deployment Name</label>
                      <input
                        type="text"
                        value={depName}
                        onChange={(e) => setDepName(e.target.value)}
                        className="w-full px-3 py-2 text-sm rounded-lg bg-neutral-50 dark:bg-[#111315] border border-neutral-200 dark:border-[#2A3038]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium mb-1">
                        Custom URL Slug {editingDepId && '(immutable after deploy)'}
                      </label>
                      <input
                        type="text"
                        value={depSlug}
                        disabled={Boolean(editingDepId)}
                        onChange={(e) => setDepSlug(slugify(e.target.value))}
                        aria-invalid={!editingDepId && (Boolean(slugConflict) || !slugFormatValid)}
                        className={`w-full px-3 py-2 text-sm font-mono rounded-lg bg-neutral-50 dark:bg-[#111315] border disabled:opacity-60 ${
                          !editingDepId && (slugConflict || !slugFormatValid)
                            ? 'border-rose-400 dark:border-rose-500'
                            : 'border-neutral-200 dark:border-[#2A3038]'
                        }`}
                      />
                      {!editingDepId && !slugFormatValid && (
                        <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">
                          Use 1-80 lowercase letters, numbers or hyphens, starting with a letter or number.
                        </p>
                      )}
                      {!editingDepId && slugConflict && (
                        <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">
                          "{wizardSlug}" is already used by "{slugConflict.name}".
                          {' '}
                          <button
                            type="button"
                            onClick={() => openEditDeployment(slugConflict)}
                            className="font-semibold underline underline-offset-2"
                          >
                            Edit that deployment
                          </button>
                          {' '}or choose a different slug.
                        </p>
                      )}
                      {!editingDepId && linkedWizardDeployment && !slugConflict && (
                        <p className="mt-1 text-xs text-sky-700 dark:text-sky-300">
                          This playlist is already deployed. Editing that deployment keeps its URL and
                          token unchanged; a new slug creates an additional endpoint.
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="p-3 rounded-lg bg-neutral-50 dark:bg-[#111315] border border-neutral-200 dark:border-[#272C33] text-xs font-mono text-neutral-600 dark:text-neutral-300 break-all">
                    {buildDeploymentUrls(settings.serverBaseUrl, depSlug || 'my-playlist', accessTokenEnabled, accessToken).m3u}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-medium mb-1.5">
                        Automatic Refresh Interval
                      </label>
                      <div className="grid grid-cols-3 gap-1.5">
                        {([6, 12, 24] as const).map((hr) => (
                          <button
                            type="button"
                            key={hr}
                            onClick={() => setRefreshIntervalHours(hr)}
                            className={`py-2 text-xs font-mono font-medium rounded-lg border transition-colors ${
                              refreshIntervalHours === hr
                                ? 'border-emerald-500 bg-emerald-500/12 text-emerald-700 dark:text-emerald-400'
                                : 'border-neutral-200 dark:border-[#2A3038] text-neutral-600 dark:text-neutral-400'
                            }`}
                          >
                            {hr} hours
                          </button>
                        ))}
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-medium mb-1.5">
                        XMLTV EPG Duration
                      </label>
                      <div className="grid grid-cols-3 gap-1.5">
                        {([1, 3, 7] as const).map((days) => (
                          <button
                            type="button"
                            key={days}
                            onClick={() => setEpgDurationDays(days)}
                            className={`py-2 text-xs font-mono font-medium rounded-lg border transition-colors ${
                              epgDurationDays === days
                                ? 'border-emerald-500 bg-emerald-500/12 text-emerald-700 dark:text-emerald-400'
                                : 'border-neutral-200 dark:border-[#2A3038] text-neutral-600 dark:text-neutral-400'
                            }`}
                          >
                            {days} {days === 1 ? 'day' : 'days'}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  {/* Toggles */}
                  <div className="space-y-3 pt-2 border-t border-neutral-200 dark:border-[#242930] text-sm">
                    <label className="flex items-start justify-between gap-4 cursor-pointer">
                      <div>
                        <p className="text-xs font-semibold text-neutral-900 dark:text-neutral-100">
                          Automatic stream updates
                        </p>
                        <p className="text-xs text-neutral-500">
                          Re-validate streams during scheduled refreshes. A source switch requires the opt-in below.
                        </p>
                      </div>
                      <input
                        type="checkbox"
                        checked={autoStreamUpdates}
                        onChange={(e) => setAutoStreamUpdates(e.target.checked)}
                        className="mt-1 w-4 h-4 accent-emerald-600"
                      />
                    </label>

                    <label className="flex items-start justify-between gap-4 cursor-pointer">
                      <div>
                        <p className="text-xs font-semibold text-neutral-900 dark:text-neutral-100">
                          Failover in this published playlist (opt-in)
                        </p>
                        <p className="text-xs text-neutral-500">
                          When the selected stream fails, publish a verified alternative from the same channel.
                          Disabled by default so existing deployed URLs never change silently.
                        </p>
                      </div>
                      <input
                        type="checkbox"
                        checked={autoFailover}
                        onChange={(e) => setAutoFailover(e.target.checked)}
                        className="mt-1 w-4 h-4 accent-emerald-600"
                      />
                    </label>

                    <div className="rounded-xl border border-neutral-200 dark:border-[#2A3038] p-3 space-y-3">
                      <label className="flex items-start justify-between gap-4 cursor-pointer">
                        <div>
                          <p className="text-xs font-semibold text-neutral-900 dark:text-neutral-100">
                            Enable Self-Healing Playlist
                          </p>
                          <p className="text-xs text-neutral-500">
                            Temporarily omit unhealthy channels from the published M3U/XMLTV while keeping
                            them saved in your playlist. Permanent URLs never change.
                          </p>
                        </div>
                        <input
                          type="checkbox"
                          checked={selfHealingEnabled}
                          onChange={(e) => setSelfHealingEnabled(e.target.checked)}
                          className="mt-1 w-4 h-4 accent-emerald-600"
                        />
                      </label>
                      {selfHealingEnabled && (
                        <div>
                          <p className="text-[11px] font-medium text-neutral-700 dark:text-neutral-300 mb-1.5">
                            Availability policy
                          </p>
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-1.5">
                            {([
                              ['stream', 'Stream only'],
                              ['stream_epg', 'Stream + EPG'],
                              ['epg', 'EPG only'],
                            ] as const).map(([mode, label]) => (
                              <button
                                type="button"
                                key={mode}
                                onClick={() => setSelfHealingMode(mode)}
                                className={`py-2 px-2 text-[11px] font-medium rounded-lg border transition-colors ${
                                  selfHealingMode === mode
                                    ? 'border-emerald-500 bg-emerald-500/12 text-emerald-700 dark:text-emerald-400'
                                    : 'border-neutral-200 dark:border-[#2A3038] text-neutral-600 dark:text-neutral-400'
                                }`}
                              >
                                {label}
                              </button>
                            ))}
                          </div>
                          <p className="mt-2 text-[11px] text-neutral-500">
                            Recommended: Stream + EPG. Channels recover automatically when their streams
                            and/or guide data become usable again.
                          </p>
                        </div>
                      )}
                    </div>

                    <label className="flex items-start justify-between gap-4 cursor-pointer">
                      <div>
                        <p className="text-xs font-semibold text-neutral-900 dark:text-neutral-100">
                          Automatic EPG updates
                        </p>
                        <p className="text-xs text-neutral-500">
                          Refresh XMLTV programme schedules automatically using configured adapters.
                        </p>
                      </div>
                      <input
                        type="checkbox"
                        checked={autoEpgUpdates}
                        onChange={(e) => setAutoEpgUpdates(e.target.checked)}
                        className="mt-1 w-4 h-4 accent-emerald-600"
                      />
                    </label>

                    <label className="flex items-start justify-between gap-4 cursor-pointer">
                      <div>
                        <p className="text-xs font-semibold text-neutral-900 dark:text-neutral-100">
                          Preserve last known working streams and schedules
                        </p>
                        <p className="text-xs text-neutral-500">
                          Never drop working channels or valid cached guides during temporary upstream outages.
                        </p>
                      </div>
                      <input
                        type="checkbox"
                        checked={preserveLastKnownGood}
                        onChange={(e) => setPreserveLastKnownGood(e.target.checked)}
                        className="mt-1 w-4 h-4 accent-emerald-600"
                      />
                    </label>

                    <label className="flex items-start justify-between gap-4 cursor-pointer">
                      <div>
                        <p className="text-xs font-semibold text-neutral-900 dark:text-neutral-100">
                          Optional access token protection
                        </p>
                        <p className="text-xs text-neutral-500">
                          Require a secret query token on all published endpoints.
                        </p>
                      </div>
                      <input
                        type="checkbox"
                        checked={accessTokenEnabled}
                        onChange={(e) => setAccessTokenEnabled(e.target.checked)}
                        className="mt-1 w-4 h-4 accent-emerald-600"
                      />
                    </label>

                    {accessTokenEnabled && (
                      <p className="text-xs text-neutral-500">The server generates the token. Copy the protected links after publishing.</p>
                    )}
                  </div>
                </div>
              )}

              {/* STEP 3 */}
              {wizardStep === 3 && (
                <div className="space-y-4">
                  {validating ? (
                    <div className="py-12 text-center">
                      <RefreshCw className="w-6 h-6 mx-auto animate-spin text-emerald-500" />
                      <p className="mt-3 text-sm font-medium text-neutral-900 dark:text-neutral-100">
                        Validating streams and XMLTV EPG mappings…
                      </p>
                      <p className="mt-1 text-xs text-neutral-500">
                        Checking playlist integrity before generating permanent endpoints
                      </p>
                    </div>
                  ) : validationReport ? (
                    <>
                      <div className="grid grid-cols-3 gap-3">
                        <div className="p-4 rounded-xl border border-neutral-200 dark:border-[#272C33] bg-neutral-50 dark:bg-[#111315]">
                          <p className="text-xs text-neutral-500">Total Channels</p>
                          <p className="mt-1 text-xl font-mono font-bold tabular-nums">
                            {validationReport.totalChannels}
                          </p>
                        </div>
                        <div className="p-4 rounded-xl border border-neutral-200 dark:border-[#272C33] bg-neutral-50 dark:bg-[#111315]">
                          <p className="text-xs text-neutral-500">Verified Streams</p>
                          <p className="mt-1 text-xl font-mono font-bold tabular-nums text-emerald-600 dark:text-emerald-400">
                            {validationReport.workingStreams}/{validationReport.totalChannels}
                          </p>
                        </div>
                        <div className="p-4 rounded-xl border border-neutral-200 dark:border-[#272C33] bg-neutral-50 dark:bg-[#111315]">
                          <p className="text-xs text-neutral-500">Verified EPG Coverage</p>
                          <p className="mt-1 text-xl font-mono font-bold tabular-nums text-emerald-600 dark:text-emerald-400">
                            {validationReport.epgCoveragePct}%
                          </p>
                        </div>
                      </div>

                      {validationReport.warnings.length === 0 ? (
                        <div className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/30 flex items-center gap-3 text-xs text-emerald-700 dark:text-emerald-300">
                          <CheckCircle2 className="w-4 h-4 shrink-0" />
                          <span>
                            All streams and EPG schedules passed validation with zero warnings.
                          </span>
                        </div>
                      ) : (
                        <div className="p-4 rounded-xl bg-amber-500/10 border border-amber-500/30 space-y-2 text-xs text-amber-800 dark:text-amber-300">
                          <p className="font-semibold flex items-center gap-1.5">
                            <AlertTriangle className="w-4 h-4" />
                            Validation Notes ({validationReport.warnings.length})
                          </p>
                          <ul className="list-disc pl-5 space-y-1">
                            {validationReport.warnings.map((w, i) => (
                              <li key={i}>{w}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </>
                  ) : null}
                </div>
              )}

              {/* STEP 4 */}
              {wizardStep === 4 && (
                <div className="space-y-4">
                  {slugBlocked && (
                    <div className="p-4 rounded-xl bg-rose-500/10 border border-rose-500/30 space-y-2 text-xs text-rose-700 dark:text-rose-300">
                      <p className="font-semibold flex items-center gap-1.5">
                        <AlertTriangle className="w-4 h-4" />
                        {slugConflict ? 'Choose a unique URL slug' : 'Invalid URL slug'}
                      </p>
                      {slugConflict ? (
                        <p>
                          "{wizardSlug}" is already used by "{slugConflict.name}". Edit that
                          deployment instead of creating a duplicate, or go back and choose a
                          different slug.
                        </p>
                      ) : (
                        <p>
                          Use 1-80 lowercase letters, numbers or hyphens, starting with a letter or number.
                        </p>
                      )}
                      <div className="flex flex-wrap gap-3 pt-1">
                        {slugConflict && (
                          <button
                            type="button"
                            onClick={() => openEditDeployment(slugConflict)}
                            className="font-semibold underline underline-offset-2"
                          >
                            Edit "{slugConflict.name}"
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setWizardStep(2)}
                          className="font-semibold underline underline-offset-2"
                        >
                          Back to configuration
                        </button>
                      </div>
                    </div>
                  )}
                  <div className="p-4 rounded-xl border border-emerald-500/30 bg-emerald-500/8">
                    <p className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
                      Ready to publish "{depName}"
                    </p>
                    <p className="mt-1 text-xs text-neutral-600 dark:text-neutral-400">
                      Source playlist: {selectedWizardPlaylist?.name} · Refresh every {refreshIntervalHours}h · {epgDurationDays}-day XMLTV guide
                    </p>
                    {selfHealingEnabled && (
                      <p className="mt-1 text-xs text-emerald-700 dark:text-emerald-300">
                        Self-Healing: {selfHealingMode === 'stream' ? 'Stream only'
                          : selfHealingMode === 'epg' ? 'EPG only' : 'Stream + EPG'} · unhealthy channels are
                        temporarily omitted and restored automatically.
                      </p>
                    )}
                  </div>

                  <div className="space-y-2 text-xs">
                    <p className="font-semibold text-neutral-700 dark:text-neutral-300">
                      Permanent Endpoints to be Generated:
                    </p>
                    {Object.entries(
                      buildDeploymentUrls(
                        settings.serverBaseUrl,
                        wizardSlug,
                        accessTokenEnabled,
                        accessToken
                      )
                    ).map(([k, u]) => (
                      <div
                        key={k}
                        className="p-2.5 rounded-lg bg-neutral-50 dark:bg-[#111315] border border-neutral-200 dark:border-[#272C33] font-mono break-all text-neutral-700 dark:text-neutral-300"
                      >
                        {u}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Wizard Footer */}
            <div className="px-6 py-4 border-t border-neutral-200 dark:border-[#242930] flex items-center justify-between gap-3 bg-neutral-50/70 dark:bg-[#131619]">
              <button
                type="button"
                onClick={() => {
                  if (wizardStep === 1 || (editingDepId && wizardStep === 2)) {
                    setWizardOpen(false);
                  } else {
                    setWizardStep((s) => (s - 1) as 1 | 2 | 3 | 4);
                  }
                }}
                className="px-4 py-2 text-xs font-medium rounded-lg border border-neutral-200 dark:border-[#2D333B]"
              >
                {wizardStep === 1 || (editingDepId && wizardStep === 2) ? 'Cancel' : 'Back'}
              </button>

              {wizardStep === 1 && (
                <button
                  type="button"
                  disabled={!selectedPlaylistId}
                  onClick={() => setWizardStep(2)}
                  className="px-4 py-2 text-xs font-semibold rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-40"
                >
                  Continue to Configure →
                </button>
              )}

              {wizardStep === 2 && (
                <button
                  type="button"
                  disabled={!depName.trim() || slugBlocked}
                  onClick={runStep3Validation}
                  className="px-4 py-2 text-xs font-semibold rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-40"
                >
                  Validate Playlist & EPG →
                </button>
              )}

              {wizardStep === 3 && (
                <button
                  type="button"
                  disabled={validating}
                  onClick={() => setWizardStep(4)}
                  className="px-4 py-2 text-xs font-semibold rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-40"
                >
                  Continue to Deploy →
                </button>
              )}

              {wizardStep === 4 && (
                <button
                  type="button"
                  onClick={handleFinalizeDeploy}
                  disabled={savingDeployment || slugBlocked}
                  className="inline-flex items-center gap-1.5 px-5 py-2 text-xs font-semibold rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-40"
                >
                  <Rocket className="w-3.5 h-3.5" />
                  <span>{editingDepId ? 'Save Deployment' : 'Deploy Now'}</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Restore Previous Version Modal */}
      {versionsModalDep && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-lg premium-card border border-neutral-200 dark:border-[#272C33] p-6 shadow-xl">
            <div className="flex items-center justify-between mb-4">
              <div>
                <h3 className="text-base font-display font-semibold">
                  Version History — {versionsModalDep.name}
                </h3>
                <p className="text-xs text-neutral-500 mt-0.5">
                  Restore any prior snapshot without changing deployed URLs
                </p>
              </div>
              <button onClick={() => setVersionsModalDep(null)}>
                <X className="w-4 h-4 text-neutral-500" />
              </button>
            </div>

            <div className="space-y-2.5 max-h-80 overflow-y-auto">
              {versionsModalDep.versions.map((ver) => {
                const isCurrent = ver.versionNumber === versionsModalDep.currentVersion;
                return (
                  <div
                    key={ver.versionId}
                    className="p-3.5 rounded-lg border border-neutral-200 dark:border-[#2A3038] flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-neutral-900 dark:text-neutral-100">
                        Version {ver.versionNumber}{' '}
                        {isCurrent && (
                          <span className="text-emerald-600 dark:text-emerald-400 font-normal">
                            · Current
                          </span>
                        )}
                      </p>
                      <p className="text-xs text-neutral-500 mt-0.5">{ver.note}</p>
                      <p className="text-[11px] font-mono tabular-nums text-neutral-400 mt-1">
                        {formatRelativeTime(ver.createdAt)} · {ver.channelCount} ch · {ver.epgCoveragePct}% EPG
                      </p>
                    </div>
                    {!isCurrent && (
                      <button
                        onClick={() => {
                          restoreDeploymentVersion(versionsModalDep.id, ver.versionId);
                          setVersionsModalDep(null);
                        }}
                        className="px-3 py-1.5 text-xs font-medium rounded-lg border border-neutral-200 dark:border-[#2D333B] hover:border-emerald-500 whitespace-nowrap"
                      >
                        Restore
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* QR Code Modal */}
      <QrCodeModal
        open={Boolean(qrState)}
        label={qrState?.label ?? ''}
        url={qrState?.url ?? ''}
        onClose={() => setQrState(null)}
      />

      {/* Delete Confirm Dialog */}
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title={`Delete deployment "${deleteTarget?.name}"?`}
        description="Permanent URLs under this slug will stop serving playlists to connected IPTV players. Your source playlist will remain untouched."
        confirmLabel="Delete Deployment"
        destructive
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => {
          if (deleteTarget) deleteDeployment(deleteTarget.id);
          setDeleteTarget(null);
        }}
      />
    </div>
  );
};
