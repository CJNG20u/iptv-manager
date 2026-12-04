import React, { useMemo, useState } from 'react';
import {
  Activity,
  ArrowRight,
  CalendarCheck,
  Compass,
  ListPlus,
  RefreshCw,
  Rocket,
  SearchCheck,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { EpgCoverageDashboard } from '../components/EpgCoverageDashboard';
import { WorkspaceEpgPlaylistModal } from '../components/WorkspaceEpgPlaylistModal';
import { formatRelativeTime } from '../components/ChannelVisuals';
import { computePlaylistStats } from '../services/playlistSerializer';

export const Dashboard: React.FC = () => {
  const {
    workspaceChannels: channels,
    channels: availableForValidation,
    catalogTotal,
    stateReady,
    channelMap,
    epgCoverage,
    playlists,
    deployments,
    logs,
    settings,
    jobs,
    setActivePage,
    setSelectedPlaylistId,
    openDeployWizardForPlaylist,
    runFindMissingEpgJob,
    runBulkStreamValidation,
    cancelJob,
  } = useApp();

  const [chartDimension, setChartDimension] = useState<'country' | 'category'>('country');
  const [epgPlaylistOpen, setEpgPlaylistOpen] = useState(false);

  const stats = useMemo(() => {
    const totalChannels = channels.length;
    const countriesCount = new Set(channels.map((c) => c.countryCode)).size;
    const verifiedEpg = channels.filter((c) => c.epgStatus === 'verified').length;
    const partialEpg = channels.filter((c) => c.epgStatus === 'partial').length;
    const missingEpg = channels.filter((c) => c.epgStatus === 'missing').length;
    const potentialEpg = channels.filter((c) => c.epgStatus === 'not_tested' || c.epgStatus === 'potential').length;
    const channelsWithEpg = verifiedEpg + partialEpg;
    const overallEpgCoverage = totalChannels
      ? Math.round((verifiedEpg / totalChannels) * 100)
      : 0;
    const workingStreams = channels.filter((c) => c.streamStatus === 'verified').length;
    const unavailableStreams = channels.filter((c) => c.streamStatus === 'unavailable').length;
    const untestedStreams = channels.filter((c) => c.streamStatus === 'not_tested').length;
    const activeDeployments = deployments.filter((d) => d.status === 'active').length;

    return {
      totalChannels,
      countriesCount,
      verifiedEpg,
      partialEpg,
      missingEpg,
      potentialEpg,
      channelsWithEpg,
      overallEpgCoverage,
      workingStreams,
      unavailableStreams,
      untestedStreams,
      activeDeployments,
    };
  }, [channels, deployments]);

  const breakdownRows = useMemo(() => {
    const groups: Record<
      string,
      { key: string; label: string; total: number; verified: number; partial: number }
    > = {};

    for (const ch of channels) {
      const key = chartDimension === 'country' ? ch.countryCode : ch.category;
      const label =
        chartDimension === 'country' ? `${ch.countryFlag} ${ch.countryName}` : ch.category;
      if (!groups[key]) {
        groups[key] = { key, label, total: 0, verified: 0, partial: 0 };
      }
      groups[key].total += 1;
      if (ch.epgStatus === 'verified') groups[key].verified += 1;
      else if (ch.epgStatus === 'partial') groups[key].partial += 1;
    }

    return Object.values(groups)
      .map((g) => ({
        ...g,
        pct: g.total ? Math.round((g.verified / g.total) * 100) : 0,
      }))
      .sort((a, b) => b.total - a.total || b.pct - a.pct)
      .slice(0, 8);
  }, [channels, chartDimension]);

  const runningJobs = jobs.filter((j) => j.status === 'running');
  const missingEpgIds = channels.filter((c) => c.epgStatus !== 'verified').map((c) => c.id);

  // Donut SVG math
  const radius = 48;
  const circumference = 2 * Math.PI * radius;
  const verifiedArc =
    stats.totalChannels > 0 ? (stats.verifiedEpg / stats.totalChannels) * circumference : 0;
  const partialArc =
    stats.totalChannels > 0 ? (stats.partialEpg / stats.totalChannels) * circumference : 0;

  return (
    <div className="space-y-8">
      {/* Page Header & Quick Actions */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-display font-bold tracking-tight text-neutral-900 dark:text-neutral-100">
            Workspace Overview
          </h1>
          <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">
            Monitor channel discovery, verified EPG schedule coverage, playlists, and active deployments.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => setActivePage('discover')}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white transition-colors whitespace-nowrap"
          >
            <SearchCheck className="w-4 h-4" />
            <span>Find Channels with EPG</span>
          </button>
          <button
            onClick={() => runFindMissingEpgJob(missingEpgIds, 'Find Missing EPG Schedules')}
            disabled={missingEpgIds.length === 0}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-sm font-medium rounded-lg border border-neutral-200 dark:border-[#2D333B] bg-white dark:bg-[#171A1D] text-neutral-700 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-[#1F242A] disabled:opacity-50 transition-colors whitespace-nowrap"
          >
            <CalendarCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
            <span>Find Missing EPG ({missingEpgIds.length.toLocaleString()})</span>
          </button>
          <button
            onClick={() => runBulkStreamValidation(availableForValidation.map((c) => c.id), 'Validate All Catalog Streams')}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-sm font-medium rounded-lg border border-neutral-200 dark:border-[#2D333B] bg-white dark:bg-[#171A1D] text-neutral-700 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-[#1F242A] transition-colors whitespace-nowrap"
          >
            <RefreshCw className="w-4 h-4 text-neutral-500" />
            <span>Test Streams</span>
          </button>
          <button
            onClick={() => openDeployWizardForPlaylist(playlists[0]?.id ?? '')}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-sm font-medium rounded-lg border border-neutral-200 dark:border-[#2D333B] bg-white dark:bg-[#171A1D] text-neutral-700 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-[#1F242A] transition-colors whitespace-nowrap"
          >
            <Rocket className="w-4 h-4 text-neutral-500" />
            <span>Deploy Playlist</span>
          </button>
        </div>
      </div>

      {/* Active Background Task Banner (only when tasks are running) */}
      {runningJobs.length > 0 && (
        <div className="rounded-xl bg-white dark:bg-[#171A1D] border border-emerald-500/40 p-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
                {runningJobs[0].title}
              </p>
              <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5 truncate">
                {runningJobs[0].detail}
              </p>
            </div>
            <div className="flex items-center gap-3 shrink-0">
              <span className="text-sm font-mono tabular-nums font-semibold text-emerald-600 dark:text-emerald-400">
                {runningJobs[0].progress}%
              </span>
              <button
                onClick={() => cancelJob(runningJobs[0].id)}
                className="text-xs font-medium text-rose-600 dark:text-rose-400 hover:underline whitespace-nowrap"
              >
                Cancel
              </button>
              <button
                onClick={() => setActivePage('logs')}
                className="text-xs font-medium text-neutral-600 dark:text-neutral-300 hover:text-emerald-600 dark:hover:text-emerald-400 whitespace-nowrap"
              >
                Open Logs →
              </button>
            </div>
          </div>
          <div className="mt-3 h-1.5 w-full rounded-full bg-neutral-200 dark:bg-[#272C33] overflow-hidden">
            <div
              className="h-full bg-emerald-500 transition-all duration-200"
              style={{ width: `${runningJobs[0].progress}%` }}
            />
          </div>
        </div>
      )}

      {/* Primary KPI Grid — single flat elevation with hairline dividers */}
      <section aria-label="Overview statistics">
        <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-px bg-neutral-200 dark:bg-[#242930] rounded-xl overflow-hidden border border-neutral-200 dark:border-[#242930]">
          <div className="bg-white dark:bg-[#171A1D] p-5">
            <p className="text-xs font-medium text-neutral-500 dark:text-neutral-400">
              Workspace channels
            </p>
            <p className="mt-2 text-2xl font-display font-bold font-mono tabular-nums text-neutral-900 dark:text-neutral-100">
              {stateReady ? stats.totalChannels : '—'}
            </p>
            <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
              {catalogTotal === null ? 'Catalog total loading…' : `${catalogTotal.toLocaleString()} feeds in the full catalog`}
            </p>
          </div>

          <div className="bg-white dark:bg-[#171A1D] p-5">
            <p className="text-xs font-medium text-neutral-500 dark:text-neutral-400">
              Channels with EPG
            </p>
            <p className="mt-2 text-2xl font-display font-bold font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
              {stateReady ? stats.channelsWithEpg : '—'}
            </p>
            <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400 tabular-nums">
              {stateReady ? `${stats.verifiedEpg} verified · ${stats.partialEpg} partial` : 'Loading EPG status…'}
            </p>
            <button
              onClick={() => setEpgPlaylistOpen(true)}
              disabled={!stateReady}
              className="mt-3 inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold rounded-lg bg-emerald-600/12 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-600/20 disabled:opacity-50 whitespace-nowrap"
            >
              <ListPlus className="w-3.5 h-3.5" />
              <span>View &amp; Add to Playlist</span>
            </button>
          </div>

          <div className="bg-white dark:bg-[#171A1D] p-5">
            <p className="text-xs font-medium text-neutral-500 dark:text-neutral-400">
              Overall EPG coverage
            </p>
            <p className="mt-2 text-2xl font-display font-bold font-mono tabular-nums text-neutral-900 dark:text-neutral-100">
              {stateReady ? `${stats.overallEpgCoverage}%` : '—'}
            </p>
            <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400 tabular-nums">
              {stateReady ? `${stats.missingEpg + stats.potentialEpg} without verified EPG` : 'Loading EPG status…'}
            </p>
          </div>

          <div className="bg-white dark:bg-[#171A1D] p-5">
            <p className="text-xs font-medium text-neutral-500 dark:text-neutral-400">
              Stream health
            </p>
            <p className="mt-2 text-2xl font-display font-bold font-mono tabular-nums text-neutral-900 dark:text-neutral-100">
              {stateReady ? stats.workingStreams : '—'}
              <span className="text-sm font-normal text-neutral-400 dark:text-neutral-500">
                /{stateReady ? stats.totalChannels : '—'}
              </span>
            </p>
            <p className="mt-1 text-xs tabular-nums">
              <span className="text-emerald-600 dark:text-emerald-400">{stateReady ? stats.workingStreams : '—'} working</span>
              <span className="text-neutral-400 mx-1">·</span>
              <span className="text-rose-600 dark:text-rose-400">{stats.unavailableStreams} down</span>
            </p>
          </div>

          <div className="bg-white dark:bg-[#171A1D] p-5">
            <p className="text-xs font-medium text-neutral-500 dark:text-neutral-400">
              Playlists & deployments
            </p>
            <p className="mt-2 text-2xl font-display font-bold font-mono tabular-nums text-neutral-900 dark:text-neutral-100">
              {playlists.length}
              <span className="text-sm font-normal text-neutral-400 dark:text-neutral-500">
                {' '}
                / {stats.activeDeployments} live
              </span>
            </p>
            <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400 tabular-nums">
              {deployments.length} total deployed feeds
            </p>
          </div>

          <div className="bg-white dark:bg-[#171A1D] p-5">
            <p className="text-xs font-medium text-neutral-500 dark:text-neutral-400">
              Refresh schedule
            </p>
            <p className="mt-2 text-base font-display font-semibold tabular-nums text-neutral-900 dark:text-neutral-100">
              {formatRelativeTime(settings.lastAutoRefreshAt)}
            </p>
            <p className="mt-1.5 text-xs text-neutral-500 dark:text-neutral-400 tabular-nums">
              Next: {formatRelativeTime(settings.nextScheduledRefreshAt)} ({settings.autoRefreshIntervalHours}h)
            </p>
          </div>
        </div>
      </section>

      <EpgCoverageDashboard />

      {/* Main Analytics Row: EPG Coverage Charts */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* Left: Coverage Breakdown by Country / Category */}
        <div className="lg:col-span-7 rounded-xl bg-white dark:bg-[#171A1D] border border-neutral-200 dark:border-[#242930] p-6 flex flex-col">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-display font-semibold text-neutral-900 dark:text-neutral-100">
                Catalog EPG Coverage Breakdown
              </h2>
              <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
                Verified and partial XMLTV coverage across top catalog groups
              </p>
            </div>
            <div className="inline-flex items-center p-1 rounded-lg bg-neutral-100 dark:bg-[#111315] border border-neutral-200 dark:border-[#272C33]">
              <button
                onClick={() => setChartDimension('country')}
                className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  chartDimension === 'country'
                    ? 'bg-white dark:bg-[#232830] text-neutral-900 dark:text-neutral-100 shadow-xs'
                    : 'text-neutral-600 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-neutral-200'
                }`}
              >
                By Country
              </button>
              <button
                onClick={() => setChartDimension('category')}
                className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  chartDimension === 'category'
                    ? 'bg-white dark:bg-[#232830] text-neutral-900 dark:text-neutral-100 shadow-xs'
                    : 'text-neutral-600 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-neutral-200'
                }`}
              >
                By Category
              </button>
            </div>
          </div>

          <div className="mt-6 space-y-3.5 flex-1">
            {breakdownRows.map((row) => (
              <div key={row.key} className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-neutral-800 dark:text-neutral-200 truncate">
                    {row.label}
                  </span>
                  <div className="flex items-center gap-2 font-mono tabular-nums text-neutral-500 dark:text-neutral-400 shrink-0">
                    <span>
                      {row.verified + row.partial}/{row.total} ch
                    </span>
                    <span className="text-neutral-300 dark:text-neutral-700">·</span>
                    <span className="font-semibold text-neutral-900 dark:text-neutral-100 w-9 text-right">
                      {row.pct}%
                    </span>
                  </div>
                </div>
                <div className="h-2 w-full rounded-full bg-neutral-100 dark:bg-[#22262C] overflow-hidden flex">
                  <div
                    className="h-full bg-emerald-500 transition-all duration-300"
                    style={{ width: `${row.total ? (row.verified / row.total) * 100 : 0}%` }}
                  />
                  <div
                    className="h-full bg-amber-500 transition-all duration-300"
                    style={{ width: `${row.total ? (row.partial / row.total) * 100 : 0}%` }}
                  />
                </div>
              </div>
            ))}
          </div>

          <div className="mt-5 pt-4 border-t border-neutral-200 dark:border-[#242930] flex flex-wrap items-center justify-between gap-2 text-xs text-neutral-500 dark:text-neutral-400">
            <div className="flex items-center gap-4">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-xs bg-emerald-500 inline-block" />
                Verified EPG
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-xs bg-amber-500 inline-block" />
                Partial EPG
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-xs bg-neutral-200 dark:bg-[#22262C] inline-block" />
                Missing / Not tested
              </span>
            </div>
            <button
              onClick={() => setActivePage('epg')}
              className="font-medium text-emerald-600 dark:text-emerald-400 hover:underline whitespace-nowrap"
            >
              Open EPG Manager →
            </button>
          </div>
        </div>

        {/* Right: EPG & Stream Verification Distribution */}
        <div className="lg:col-span-5 rounded-xl bg-white dark:bg-[#171A1D] border border-neutral-200 dark:border-[#242930] p-6 flex flex-col justify-between">
          <div>
            <h2 className="text-base font-display font-semibold text-neutral-900 dark:text-neutral-100">
              Schedule & Stream Verification
            </h2>
            <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
              Unverified schedules are excluded from XMLTV exports
            </p>
          </div>

          <div className="my-6 flex flex-col sm:flex-row items-center gap-6">
            <div className="relative w-32 h-32 shrink-0">
              <svg viewBox="0 0 120 120" className="w-full h-full -rotate-90">
                <circle
                  cx="60"
                  cy="60"
                  r={radius}
                  fill="none"
                  className="stroke-neutral-200 dark:stroke-[#262B32]"
                  strokeWidth="12"
                />
                <circle
                  cx="60"
                  cy="60"
                  r={radius}
                  fill="none"
                  stroke="#10B981"
                  strokeWidth="12"
                  strokeDasharray={`${verifiedArc} ${circumference}`}
                  strokeDashoffset="0"
                />
                <circle
                  cx="60"
                  cy="60"
                  r={radius}
                  fill="none"
                  stroke="#F59E0B"
                  strokeWidth="12"
                  strokeDasharray={`${partialArc} ${circumference}`}
                  strokeDashoffset={-verifiedArc}
                />
              </svg>
              <div className="absolute inset-0 flex flex-col items-center justify-center">
                <span className="text-xl font-display font-bold font-mono tabular-nums text-neutral-900 dark:text-neutral-100">
                  {stateReady ? `${stats.overallEpgCoverage}%` : '—'}
                </span>
                <span className="text-[11px] text-neutral-500 dark:text-neutral-400">
                  EPG ratio
                </span>
              </div>
            </div>

            <div className="flex-1 w-full space-y-2.5 text-sm">
              <div className="flex items-center justify-between">
                <span className="text-neutral-600 dark:text-neutral-400">Verified EPG</span>
                <span className="font-mono tabular-nums font-medium text-emerald-600 dark:text-emerald-400">
                  {stats.verifiedEpg}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-neutral-600 dark:text-neutral-400">Partial EPG</span>
                <span className="font-mono tabular-nums font-medium text-amber-600 dark:text-amber-400">
                  {stats.partialEpg}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-neutral-600 dark:text-neutral-400">EPG missing</span>
                <span className="font-mono tabular-nums font-medium text-rose-600 dark:text-rose-400">
                  {stats.missingEpg}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-neutral-600 dark:text-neutral-400">Potential EPG</span>
                <span className="font-mono tabular-nums font-medium text-neutral-500 dark:text-neutral-400">
                  {stats.potentialEpg}
                </span>
              </div>
            </div>
          </div>

          <div className="pt-4 border-t border-neutral-200 dark:border-[#242930] grid grid-cols-3 gap-3 text-center">
            <div>
              <p className="text-lg font-mono tabular-nums font-semibold text-emerald-600 dark:text-emerald-400">
                {stateReady ? stats.workingStreams : '—'}
              </p>
              <p className="text-xs text-neutral-500 dark:text-neutral-400">Working streams</p>
            </div>
            <div>
              <p className="text-lg font-mono tabular-nums font-semibold text-rose-600 dark:text-rose-400">
                {stats.unavailableStreams}
              </p>
              <p className="text-xs text-neutral-500 dark:text-neutral-400">Unavailable</p>
            </div>
            <div>
              <p className="text-lg font-mono tabular-nums font-semibold text-neutral-600 dark:text-neutral-300">
                {stats.untestedStreams}
              </p>
              <p className="text-xs text-neutral-500 dark:text-neutral-400">Untested</p>
            </div>
          </div>
        </div>
      </section>

      {/* Bottom Row: Playlist Summaries & Recent Activity */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Playlist Summaries */}
        <div className="lg:col-span-7 rounded-xl bg-white dark:bg-[#171A1D] border border-neutral-200 dark:border-[#242930] overflow-hidden">
          <div className="px-6 py-4 border-b border-neutral-200 dark:border-[#242930] flex items-center justify-between gap-4">
            <div>
              <h2 className="text-base font-display font-semibold text-neutral-900 dark:text-neutral-100">
                Active Playlists
              </h2>
              <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
                Custom lineups ready for export or permanent deployment
              </p>
            </div>
            <button
              onClick={() => setActivePage('playlists')}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-600 dark:text-emerald-400 hover:underline whitespace-nowrap"
            >
              <span>Manage all</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          {playlists.length === 0 ? (
            <div className="p-10 text-center">
              <p className="text-sm font-medium text-neutral-700 dark:text-neutral-300">
                No playlists created yet
              </p>
              <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
                Discover channels and build your first custom M3U + XMLTV playlist.
              </p>
              <button
                onClick={() => setActivePage('discover')}
                className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white"
              >
                <Compass className="w-3.5 h-3.5" />
                <span>Discover Channels</span>
              </button>
            </div>
          ) : (
            <div className="divide-y divide-neutral-200 dark:divide-[#242930]">
              {playlists.slice(0, 5).map((pl) => {
                const plStats = computePlaylistStats(pl, channelMap, epgCoverage);
                const linkedDeployment = deployments.find((d) => d.playlistId === pl.id);
                return (
                  <div
                    key={pl.id}
                    className="px-6 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 hover:bg-neutral-50 dark:hover:bg-[#1B1F24] transition-colors"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2.5">
                        <span
                          className="w-2.5 h-2.5 rounded-xs shrink-0"
                          style={{ backgroundColor: pl.coverAccent }}
                          aria-hidden="true"
                        />
                        <button
                          onClick={() => {
                            setSelectedPlaylistId(pl.id);
                            setActivePage('playlists');
                          }}
                          className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 hover:text-emerald-600 dark:hover:text-emerald-400 truncate text-left"
                        >
                          {pl.name}
                        </button>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-neutral-500 dark:text-neutral-400 tabular-nums">
                        <span>{plStats.total} channels</span>
                        <span>·</span>
                        <span>{plStats.countries.length} countries</span>
                        <span>·</span>
                        <span className="font-mono">/{pl.slug}</span>
                        <span>·</span>
                        <span
                          className={
                            linkedDeployment
                              ? 'text-emerald-600 dark:text-emerald-400 font-medium'
                              : 'text-neutral-500'
                          }
                        >
                          {linkedDeployment ? `Deployed (${linkedDeployment.status})` : 'Draft'}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-4 shrink-0">
                      <div className="w-24">
                        <div className="flex items-center justify-between text-xs font-mono tabular-nums">
                          <span className="text-neutral-500 dark:text-neutral-400">EPG</span>
                          <span className="font-semibold text-neutral-900 dark:text-neutral-100">
                            {plStats.epgCoveragePct}%
                          </span>
                        </div>
                        <div className="mt-1 h-1.5 w-full rounded-full bg-neutral-200 dark:bg-[#272C33] overflow-hidden">
                          <div
                            className="h-full bg-emerald-500"
                            style={{ width: `${plStats.epgCoveragePct}%` }}
                          />
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <button
                          onClick={() => {
                            setSelectedPlaylistId(pl.id);
                            setActivePage('playlists');
                          }}
                          className="px-3 py-1.5 text-xs font-medium rounded-lg border border-neutral-200 dark:border-[#2D333B] text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-[#232830] whitespace-nowrap"
                        >
                          Edit
                        </button>
                        <button
                          onClick={() => openDeployWizardForPlaylist(pl.id)}
                          className="px-3 py-1.5 text-xs font-medium rounded-lg bg-emerald-600/12 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-600/20 whitespace-nowrap"
                        >
                          {linkedDeployment ? 'Manage' : 'Deploy'}
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Recent Activity */}
        <div className="lg:col-span-5 rounded-xl bg-white dark:bg-[#171A1D] border border-neutral-200 dark:border-[#242930] overflow-hidden">
          <div className="px-6 py-4 border-b border-neutral-200 dark:border-[#242930] flex items-center justify-between gap-4">
            <div>
              <h2 className="text-base font-display font-semibold text-neutral-900 dark:text-neutral-100">
                Recent Activity
              </h2>
              <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
                Discovery, stream probes, EPG updates, and deployments
              </p>
            </div>
            <button
              onClick={() => setActivePage('logs')}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-600 dark:text-emerald-400 hover:underline whitespace-nowrap"
            >
              <span>All logs</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          {logs.length === 0 ? (
            <div className="p-8 text-center text-xs text-neutral-500 dark:text-neutral-400">
              <Activity className="w-5 h-5 mx-auto mb-2 opacity-50" />
              No activity recorded yet.
            </div>
          ) : (
            <div className="divide-y divide-neutral-200 dark:divide-[#242930]">
              {logs.slice(0, 6).map((entry) => (
                <div key={entry.id} className="px-6 py-3.5">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span
                      className={`font-medium ${
                        entry.severity === 'success'
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : entry.severity === 'error'
                          ? 'text-rose-600 dark:text-rose-400'
                          : entry.severity === 'warning'
                          ? 'text-amber-600 dark:text-amber-400'
                          : 'text-neutral-600 dark:text-neutral-300'
                      }`}
                    >
                      {entry.category} · {entry.severity.charAt(0).toUpperCase() + entry.severity.slice(1)}
                    </span>
                    <span className="font-mono tabular-nums text-neutral-400 dark:text-neutral-500 shrink-0">
                      {formatRelativeTime(entry.timestamp)}
                    </span>
                  </div>
                  <p className="mt-1 text-sm font-medium text-neutral-900 dark:text-neutral-100">
                    {entry.title}
                  </p>
                  <p className="mt-0.5 text-xs text-neutral-500 dark:text-neutral-400 line-clamp-2">
                    {entry.message}
                  </p>
                </div>
              ))}
            </div>
          )}

          <div className="px-6 py-3.5 bg-neutral-50 dark:bg-[#14171A] border-t border-neutral-200 dark:border-[#242930] flex items-center justify-between">
            <span className="text-xs text-neutral-500 dark:text-neutral-400">
              Primary workflow: Discover → Playlist → Deploy
            </span>
            <button
              onClick={() => setActivePage('playlists')}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-neutral-700 dark:text-neutral-300 hover:text-emerald-600 dark:hover:text-emerald-400 whitespace-nowrap"
            >
              <ListPlus className="w-3.5 h-3.5" />
              <span>New Playlist</span>
            </button>
          </div>
        </div>
      </section>

      <WorkspaceEpgPlaylistModal
        open={epgPlaylistOpen}
        onClose={() => setEpgPlaylistOpen(false)}
        metricCount={stats.channelsWithEpg}
      />
    </div>
  );
};
