import React, { useMemo, useState } from 'react';
import {
  Activity,
  ArrowRight,
  CalendarCheck,
  CalendarClock,
  Compass,
  Gauge,
  Layers,
  ListPlus,
  PieChart,
  Radio,
  RefreshCw,
  Rocket,
  SearchCheck,
  Tv,
  Wifi,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { EpgCoverageDashboard } from '../components/EpgCoverageDashboard';
import { WorkspaceEpgPlaylistModal } from '../components/WorkspaceEpgPlaylistModal';
import { ReliabilityIndicator, formatRelativeTime } from '../components/ChannelVisuals';
import { computePlaylistStats } from '../services/playlistSerializer';

const MetricCard: React.FC<{
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  value: React.ReactNode;
  detail: React.ReactNode;
  accent?: 'primary' | 'success' | 'warning' | 'cyan' | 'muted';
  children?: React.ReactNode;
}> = ({ icon: Icon, label, value, detail, accent = 'primary', children }) => {
  const glow = {
    primary: 'var(--primary-soft)',
    success: 'var(--success-soft)',
    warning: 'var(--warning-soft)',
    cyan: 'color-mix(in srgb, var(--secondary) 14%, transparent)',
    muted: 'color-mix(in srgb, var(--muted) 14%, transparent)',
  }[accent];
  const iconClass = {
    primary: 'text-[var(--accent)] bg-[var(--primary-soft)]',
    success: 'text-[var(--success)] bg-[var(--success-soft)]',
    warning: 'text-[var(--warning)] bg-[var(--warning-soft)]',
    cyan: 'text-[var(--secondary)] bg-[color-mix(in_srgb,var(--secondary)_14%,transparent)]',
    muted: 'text-[var(--muted)] bg-[var(--surface-muted)]',
  }[accent];

  return (
    <div className="metric-card p-5" style={{ '--metric-glow': glow } as React.CSSProperties}>
      <div className="relative z-10 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[10px] font-semibold uppercase leading-4 tracking-[0.075em] text-[var(--muted)]">{label}</p>
          <p className="mt-2 font-display font-mono text-2xl font-bold tabular-nums text-[var(--text)]">{value}</p>
        </div>
        <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${iconClass}`}>
          <Icon className="h-[18px] w-[18px]" />
        </span>
      </div>
      <div className="relative z-10 mt-2.5 text-xs leading-5 text-[var(--muted)]">{detail}</div>
      {children}
    </div>
  );
};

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
    runStreamRevalidation,
    cancelJob,
  } = useApp();

  const [chartDimension, setChartDimension] = useState<'country' | 'category'>('country');
  const [epgPlaylistOpen, setEpgPlaylistOpen] = useState(false);

  const stats = useMemo(() => {
    const totalChannels = channels.length;
    const countriesCount = new Set(channels.map((channel) => channel.countryCode)).size;
    const verifiedEpg = channels.filter((channel) => channel.epgStatus === 'verified').length;
    const partialEpg = channels.filter((channel) => channel.epgStatus === 'partial').length;
    const missingEpg = channels.filter((channel) => channel.epgStatus === 'missing').length;
    const potentialEpg = channels.filter((channel) => channel.epgStatus === 'not_tested' || channel.epgStatus === 'potential').length;
    const channelsWithEpg = verifiedEpg + partialEpg;
    const overallEpgCoverage = totalChannels ? Math.round((verifiedEpg / totalChannels) * 100) : 0;
    const workingStreams = channels.filter((channel) => channel.streamStatus === 'verified').length;
    const unavailableStreams = channels.filter((channel) => channel.streamStatus === 'unavailable').length;
    const untestedStreams = channels.filter((channel) => channel.streamStatus === 'not_tested').length;
    const reliabilityScores = channels
      .filter((channel) => channel.streamReliability?.status === 'verified')
      .map((channel) => channel.streamReliability?.score)
      .filter((value): value is number => typeof value === 'number');
    const averageReliability = reliabilityScores.length
      ? Math.round(reliabilityScores.reduce((sum, value) => sum + value, 0) / reliabilityScores.length)
      : null;
    const unstableStreams = channels.filter((channel) => channel.streamReliability?.unstable).length;
    const activeDeployments = deployments.filter((deployment) => deployment.status === 'active').length;
    return {
      totalChannels, countriesCount, verifiedEpg, partialEpg, missingEpg, potentialEpg,
      channelsWithEpg, overallEpgCoverage, workingStreams, unavailableStreams, untestedStreams,
      averageReliability, unstableStreams, activeDeployments,
    };
  }, [channels, deployments]);

  const breakdownRows = useMemo(() => {
    const groups: Record<string, { key: string; label: string; total: number; verified: number; partial: number }> = {};
    for (const channel of channels) {
      const key = chartDimension === 'country' ? channel.countryCode : channel.category;
      const label = chartDimension === 'country' ? `${channel.countryFlag} ${channel.countryName}` : channel.category;
      groups[key] ??= { key, label, total: 0, verified: 0, partial: 0 };
      groups[key].total += 1;
      if (channel.epgStatus === 'verified') groups[key].verified += 1;
      else if (channel.epgStatus === 'partial') groups[key].partial += 1;
    }
    return Object.values(groups)
      .map((group) => ({ ...group, pct: group.total ? Math.round((group.verified / group.total) * 100) : 0 }))
      .sort((a, b) => b.total - a.total || b.pct - a.pct)
      .slice(0, 8);
  }, [channels, chartDimension]);

  const runningJobs = jobs.filter((job) => job.status === 'running');
  const missingEpgIds = channels.filter((channel) => channel.epgStatus !== 'verified').map((channel) => channel.id);
  const radius = 48;
  const circumference = 2 * Math.PI * radius;
  const verifiedArc = stats.totalChannels > 0 ? (stats.verifiedEpg / stats.totalChannels) * circumference : 0;
  const partialArc = stats.totalChannels > 0 ? (stats.partialEpg / stats.totalChannels) * circumference : 0;

  return (
    <div className="space-y-7">
      <header className="flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <div className="mb-2 inline-flex items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1 text-[10px] font-semibold uppercase tracking-[0.16em] text-[var(--muted)]">
            <Gauge className="h-3 w-3 text-[var(--accent)]" /> Workspace control
          </div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-[var(--text)] sm:text-3xl">Workspace Overview</h1>
          <p className="mt-1.5 max-w-2xl text-sm text-[var(--muted)]">
            Monitor channel discovery, verified XMLTV coverage, playlists and active deployments from one control surface.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button onClick={() => setActivePage('discover')} className="btn-primary">
            <SearchCheck className="h-4 w-4" />
            <span>Find Channels with EPG</span>
          </button>
          <button
            onClick={() => runFindMissingEpgJob(missingEpgIds, 'Find Missing EPG Schedules')}
            disabled={missingEpgIds.length === 0}
            className="btn-secondary"
          >
            <CalendarCheck className="h-4 w-4 text-[var(--warning)]" />
            <span>Find Missing EPG ({missingEpgIds.length.toLocaleString()})</span>
          </button>
          <button
            onClick={() => runBulkStreamValidation(availableForValidation.map((channel) => channel.id), 'Validate All Catalog Streams')}
            className="btn-secondary"
          >
            <RefreshCw className="h-4 w-4 text-[var(--secondary)]" />
            <span>Test Streams</span>
          </button>
          <button
            onClick={() => runStreamRevalidation(channels.map((channel) => channel.id), 'Force Recheck Workspace Streams')}
            disabled={channels.length === 0}
            className="btn-secondary"
          >
            <Activity className="h-4 w-4 text-[var(--success)]" />
            <span>Force Recheck</span>
          </button>
          <button onClick={() => openDeployWizardForPlaylist(playlists[0]?.id ?? '')} className="btn-secondary">
            <Rocket className="h-4 w-4 text-[var(--accent)]" />
            <span>Deploy Playlist</span>
          </button>
        </div>
      </header>

      {runningJobs.length > 0 && (
        <div className="premium-card border-[var(--border-strong)] p-4">
          <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
            <div className="min-w-0">
              <p className="flex items-center gap-2 text-sm font-semibold text-[var(--text)]">
                <span className="h-2 w-2 animate-pulse rounded-full bg-[var(--primary)]" />
                {runningJobs[0].title}
              </p>
              <p className="mt-0.5 truncate text-xs text-[var(--muted)]">{runningJobs[0].detail}</p>
            </div>
            <div className="flex shrink-0 items-center gap-3">
              <span className="font-mono text-sm font-semibold tabular-nums text-[var(--primary)]">{runningJobs[0].progress}%</span>
              <button onClick={() => cancelJob(runningJobs[0].id)} className="text-xs font-semibold text-[var(--danger)] hover:underline">Cancel</button>
              <button onClick={() => setActivePage('logs')} className="btn-ghost text-xs">Open Logs →</button>
            </div>
          </div>
          <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-[var(--surface-muted)]">
            <div className="h-full rounded-full bg-[image:var(--gradient-primary)] transition-all duration-300" style={{ width: `${runningJobs[0].progress}%` }} />
          </div>
        </div>
      )}

      <section aria-label="Overview statistics" className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-6">
        <MetricCard
          icon={Tv}
          label="Workspace channels"
          value={stateReady ? stats.totalChannels.toLocaleString() : '—'}
          detail={catalogTotal === null ? 'Catalog total loading…' : `${catalogTotal.toLocaleString()} feeds in the full catalog`}
          accent="primary"
        />
        <MetricCard
          icon={CalendarCheck}
          label="Channels with EPG"
          value={stateReady ? stats.channelsWithEpg.toLocaleString() : '—'}
          detail={stateReady ? `${stats.verifiedEpg} verified · ${stats.partialEpg} partial` : 'Loading EPG status…'}
          accent="success"
        >
          <button
            onClick={() => setEpgPlaylistOpen(true)}
            disabled={!stateReady}
            className="relative z-10 mt-3 inline-flex items-center gap-1.5 rounded-lg bg-[var(--primary-soft)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--primary)] transition-colors hover:bg-[color-mix(in_srgb,var(--primary)_20%,transparent)] disabled:opacity-50"
          >
            <ListPlus className="h-3.5 w-3.5" /> View &amp; Add to Playlist
          </button>
        </MetricCard>
        <MetricCard
          icon={PieChart}
          label="Overall EPG coverage"
          value={stateReady ? `${stats.overallEpgCoverage}%` : '—'}
          detail={stateReady ? `${stats.missingEpg + stats.potentialEpg} channels without verified EPG` : 'Loading EPG status…'}
          accent="cyan"
        />
        <MetricCard
          icon={Wifi}
          label="Stream health"
          value={<>{stateReady ? stats.workingStreams.toLocaleString() : '—'}<span className="ml-1 text-sm font-normal text-[var(--muted)]">/{stateReady ? stats.totalChannels.toLocaleString() : '—'}</span></>}
          detail={<><span className="text-[var(--success)]">{stats.workingStreams} working</span><span className="mx-1 text-[var(--border-strong)]">·</span><span className="text-[var(--danger)]">{stats.unavailableStreams} down</span>{stats.averageReliability !== null && <><span className="mx-1 text-[var(--border-strong)]">·</span><ReliabilityIndicator score={stats.averageReliability} unstable={stats.unstableStreams > 0} label="average reliability" /></>}</>}
          accent="success"
        />
        <MetricCard
          icon={Layers}
          label="Library"
          value={<>{playlists.length}<span className="ml-1 text-sm font-normal text-[var(--muted)]">/ {stats.activeDeployments} live</span></>}
          detail={`${deployments.length} deployment${deployments.length === 1 ? '' : 's'} · ${stats.countriesCount} countries`}
          accent="primary"
        />
        <MetricCard
          icon={CalendarClock}
          label="Refresh schedule"
          value={<span className="text-lg">{formatRelativeTime(settings.lastAutoRefreshAt)}</span>}
          detail={`Next: ${formatRelativeTime(settings.nextScheduledRefreshAt)} · every ${settings.autoRefreshIntervalHours}h`}
          accent="muted"
        />
      </section>

      <EpgCoverageDashboard />

      <section className="grid grid-cols-1 items-stretch gap-5 lg:grid-cols-12">
        <div className="premium-card flex flex-col p-5 lg:col-span-7 lg:p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-base font-semibold text-[var(--text)]">Catalog EPG Coverage Breakdown</h2>
              <p className="mt-0.5 text-xs text-[var(--muted)]">Verified and partial XMLTV coverage across top catalog groups</p>
            </div>
            <div className="inline-flex items-center rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] p-1">
              {(['country', 'category'] as const).map((dimension) => (
                <button
                  key={dimension}
                  onClick={() => setChartDimension(dimension)}
                  className={`rounded-md px-3 py-1 text-[11px] font-semibold capitalize transition-colors ${
                    chartDimension === dimension
                      ? 'bg-[var(--surface-elevated)] text-[var(--text)] shadow-sm'
                      : 'text-[var(--muted)] hover:text-[var(--text)]'
                  }`}
                >
                  By {dimension}
                </button>
              ))}
            </div>
          </div>

          <div className="mt-6 flex-1 space-y-3.5">
            {breakdownRows.map((row) => (
              <div key={row.key} className="space-y-1.5">
                <div className="flex items-center justify-between gap-3 text-xs">
                  <span className="truncate font-medium text-[var(--text-secondary)]">{row.label}</span>
                  <div className="flex shrink-0 items-center gap-2 font-mono tabular-nums text-[var(--muted)]">
                    <span>{row.verified + row.partial}/{row.total} ch</span>
                    <span className="text-[var(--border-strong)]">·</span>
                    <span className="w-9 text-right font-semibold text-[var(--text)]">{row.pct}%</span>
                  </div>
                </div>
                <div className="flex h-2 overflow-hidden rounded-full bg-[var(--surface-muted)]">
                  <div className="h-full bg-[var(--success)] transition-all duration-300" style={{ width: `${row.total ? (row.verified / row.total) * 100 : 0}%` }} />
                  <div className="h-full bg-[var(--warning)] transition-all duration-300" style={{ width: `${row.total ? (row.partial / row.total) * 100 : 0}%` }} />
                </div>
              </div>
            ))}
          </div>

          <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] pt-4 text-xs text-[var(--muted)]">
            <div className="flex flex-wrap items-center gap-4">
              <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-[var(--success)]" /> Verified EPG</span>
              <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-[var(--warning)]" /> Partial EPG</span>
              <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-[var(--surface-muted)]" /> Missing</span>
            </div>
            <button onClick={() => setActivePage('epg')} className="font-semibold text-[var(--primary)] hover:underline">Open EPG Manager →</button>
          </div>
        </div>

        <div className="premium-card flex flex-col justify-between p-5 lg:col-span-5 lg:p-6">
          <div>
            <h2 className="font-display text-base font-semibold text-[var(--text)]">Schedule &amp; Stream Verification</h2>
            <p className="mt-0.5 text-xs text-[var(--muted)]">Unverified schedules are excluded from XMLTV exports</p>
          </div>

          <div className="my-6 flex flex-col items-center gap-6 sm:flex-row">
            <div className="relative h-32 w-32 shrink-0">
              <svg viewBox="0 0 120 120" className="h-full w-full -rotate-90">
                <circle cx="60" cy="60" r={radius} fill="none" stroke="var(--surface-muted)" strokeWidth="12" />
                <circle cx="60" cy="60" r={radius} fill="none" stroke="var(--success)" strokeWidth="12" strokeDasharray={`${verifiedArc} ${circumference}`} />
                <circle cx="60" cy="60" r={radius} fill="none" stroke="var(--warning)" strokeWidth="12" strokeDasharray={`${partialArc} ${circumference}`} strokeDashoffset={-verifiedArc} />
              </svg>
              <div className="absolute inset-0 flex flex-col items-center justify-center">
                <span className="font-display font-mono text-xl font-bold tabular-nums text-[var(--text)]">{stateReady ? `${stats.overallEpgCoverage}%` : '—'}</span>
                <span className="text-[10px] uppercase tracking-wide text-[var(--muted)]">EPG ratio</span>
              </div>
            </div>
            <div className="w-full flex-1 space-y-2.5 text-sm">
              {[
                ['Verified EPG', stats.verifiedEpg, 'text-[var(--success)]'],
                ['Partial EPG', stats.partialEpg, 'text-[var(--warning)]'],
                ['EPG missing', stats.missingEpg, 'text-[var(--danger)]'],
                ['Potential EPG', stats.potentialEpg, 'text-[var(--muted)]'],
              ].map(([label, value, color]) => (
                <div key={String(label)} className="flex items-center justify-between">
                  <span className="text-[var(--muted)]">{label}</span>
                  <span className={`font-mono font-semibold tabular-nums ${color}`}>{value}</span>
                </div>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3 border-t border-[var(--border)] pt-4 text-center">
            <div><p className="font-mono text-lg font-semibold text-[var(--success)]">{stateReady ? stats.workingStreams : '—'}</p><p className="text-[10px] uppercase tracking-wide text-[var(--muted)]">Working</p></div>
            <div><p className="font-mono text-lg font-semibold text-[var(--danger)]">{stats.unavailableStreams}</p><p className="text-[10px] uppercase tracking-wide text-[var(--muted)]">Unavailable</p></div>
            <div><p className="font-mono text-lg font-semibold text-[var(--text-secondary)]">{stats.untestedStreams}</p><p className="text-[10px] uppercase tracking-wide text-[var(--muted)]">Untested</p></div>
          </div>
        </div>
      </section>

      <section className="grid grid-cols-1 items-start gap-5 lg:grid-cols-12">
        <div className="premium-card overflow-hidden lg:col-span-7">
          <div className="flex items-center justify-between gap-4 border-b border-[var(--border)] px-5 py-4">
            <div>
              <h2 className="font-display text-base font-semibold text-[var(--text)]">Active Playlists</h2>
              <p className="mt-0.5 text-xs text-[var(--muted)]">Custom lineups ready for export or permanent deployment</p>
            </div>
            <button onClick={() => setActivePage('playlists')} className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--primary)] hover:underline">
              Manage all <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>

          {playlists.length === 0 ? (
            <div className="p-10 text-center">
              <Radio className="mx-auto h-7 w-7 text-[var(--muted)]" />
              <p className="mt-3 text-sm font-semibold text-[var(--text-secondary)]">No playlists created yet</p>
              <p className="mt-1 text-xs text-[var(--muted)]">Discover channels and build your first custom M3U + XMLTV playlist.</p>
              <button onClick={() => setActivePage('discover')} className="btn-primary mt-4"><Compass className="h-3.5 w-3.5" /> Discover Channels</button>
            </div>
          ) : (
            <div className="divide-y divide-[var(--border)]">
              {playlists.slice(0, 5).map((playlist) => {
                const playlistStats = computePlaylistStats(playlist, channelMap, epgCoverage);
                const linkedDeployment = deployments.find((deployment) => deployment.playlistId === playlist.id);
                return (
                  <div key={playlist.id} className="flex flex-col justify-between gap-4 px-5 py-4 transition-colors hover:bg-[color-mix(in_srgb,var(--primary)_5%,transparent)] sm:flex-row sm:items-center">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2.5">
                        <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: playlist.coverAccent }} aria-hidden="true" />
                        <button
                          onClick={() => { setSelectedPlaylistId(playlist.id); setActivePage('playlists'); }}
                          className="truncate text-left text-sm font-semibold text-[var(--text)] hover:text-[var(--primary)]"
                        >{playlist.name}</button>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs tabular-nums text-[var(--muted)]">
                        <span>{playlistStats.total} channels</span><span>·</span><span>{playlistStats.countries.length} countries</span>
                        <span>·</span><span className="font-mono">/{playlist.slug}</span><span>·</span>
                        <span className={linkedDeployment ? 'font-medium text-[var(--success)]' : 'text-[var(--muted)]'}>
                          {linkedDeployment ? `Deployed (${linkedDeployment.status})` : 'Draft'}
                        </span>
                        {linkedDeployment?.selfHealingEnabled && (
                          <>
                            <span>·</span>
                            <span className="font-medium text-[var(--primary)]">
                              Self-Healing {linkedDeployment.channelCount}/{playlistStats.total}
                            </span>
                          </>
                        )}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-3">
                      <div className="w-24">
                        <div className="flex items-center justify-between font-mono text-[11px] tabular-nums">
                          <span className="text-[var(--muted)]">EPG</span>
                          <span className="font-semibold text-[var(--text)]">{playlistStats.epgCoveragePct}%</span>
                        </div>
                        <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-[var(--surface-muted)]">
                          <div className="h-full bg-[image:var(--gradient-primary)]" style={{ width: `${playlistStats.epgCoveragePct}%` }} />
                        </div>
                      </div>
                      <button
                        onClick={() => { setSelectedPlaylistId(playlist.id); setActivePage('playlists'); }}
                        className="btn-secondary px-3 py-1.5 text-[11px]"
                      >Edit</button>
                      <button onClick={() => openDeployWizardForPlaylist(playlist.id)} className="btn-primary px-3 py-1.5 text-[11px]">
                        {linkedDeployment ? 'Manage' : 'Deploy'}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="premium-card overflow-hidden lg:col-span-5">
          <div className="flex items-center justify-between gap-4 border-b border-[var(--border)] px-5 py-4">
            <div>
              <h2 className="font-display text-base font-semibold text-[var(--text)]">Recent Activity</h2>
              <p className="mt-0.5 text-xs text-[var(--muted)]">Discovery, stream probes, EPG updates and deployments</p>
            </div>
            <button onClick={() => setActivePage('logs')} className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--primary)] hover:underline">
              All logs <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>

          {logs.length === 0 ? (
            <div className="p-8 text-center text-xs text-[var(--muted)]">
              <Activity className="mx-auto mb-2 h-5 w-5 opacity-50" /> No activity recorded yet.
            </div>
          ) : (
            <div className="divide-y divide-[var(--border)]">
              {logs.slice(0, 6).map((entry) => (
                <div key={entry.id} className="px-5 py-3.5">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className={`font-medium ${
                      entry.severity === 'success' ? 'text-[var(--success)]'
                        : entry.severity === 'error' ? 'text-[var(--danger)]'
                          : entry.severity === 'warning' ? 'text-[var(--warning)]'
                            : 'text-[var(--text-secondary)]'
                    }`}>{entry.category} · {entry.severity.charAt(0).toUpperCase() + entry.severity.slice(1)}</span>
                    <span className="shrink-0 font-mono tabular-nums text-[var(--muted)]">{formatRelativeTime(entry.timestamp)}</span>
                  </div>
                  <p className="mt-1 text-sm font-medium text-[var(--text)]">{entry.title}</p>
                  <p className="mt-0.5 line-clamp-2 text-xs text-[var(--muted)]">{entry.message}</p>
                </div>
              ))}
            </div>
          )}

          <div className="flex items-center justify-between border-t border-[var(--border)] bg-[var(--surface-muted)] px-5 py-3.5">
            <span className="text-xs text-[var(--muted)]">Discover → Playlist → Deploy</span>
            <button onClick={() => setActivePage('playlists')} className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--primary)]">
              <ListPlus className="h-3.5 w-3.5" /> New Playlist
            </button>
          </div>
        </div>
      </section>

      <WorkspaceEpgPlaylistModal open={epgPlaylistOpen} onClose={() => setEpgPlaylistOpen(false)} metricCount={stats.channelsWithEpg} />
    </div>
  );
};
