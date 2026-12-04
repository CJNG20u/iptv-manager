import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CalendarSearch,
  Clock,
  Globe,
  Lock,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Sparkles,
  X,
} from 'lucide-react';
import {
  ChannelLogo,
  EpgStatusIndicator,
  MatchStatusIndicator,
  formatChannelProviderLabel,
  formatClockTime,
} from '../components/ChannelVisuals';
import { useApp } from '../context/AppContext';
import { apiClient, request } from '../services/apiClient';
import { usePreference } from '../services/preferences';
import { useLiveRefresh } from '../services/useLiveRefresh';
import { Channel, EpgProgramme } from '../types/iptv';

const HOUR_WIDTH_PX = 180; // 3px per minute
const DAY_HOURS = Array.from({ length: 24 }, (_, i) => i);

export const EpgManager: React.FC = () => {
  const {
    countries: COUNTRIES, workspaceChannels, stateReady, epgRevision, epgCoverage, rememberChannels, epgSearchSnapshot, saveEpgSearchSnapshot,
    programmesByChannel,
    playlists,
    jobs,
    findChannelEpg,
    runFindMissingEpgJob,
    cancelJob,
    selectChannelEpgProvider,
    updateChannelMapping,
    addChannelEpgProviders,
    openChannelDetails,
    openSmartEpgMatcher,
    pushToast,
  } = useApp();

  const [dayOffset, setDayOffset] = useState<0 | 1 | 2>(0);
  const [countryFilter, setCountryFilter] = usePreference('epg:country', 'ALL', true);
  const [playlistFilter, setPlaylistFilter] = usePreference('epg:playlist', 'ALL', true);
  const [issueFilter, setIssueFilter] = usePreference<'all' | 'verified' | 'issues' | 'missing'>('epg:issue', 'all', true);
  const [searchQuery, setSearchQuery] = usePreference('epg:search', '', true);

  // Selected programme detail & mapping drawer
  const [selectedProgramme, setSelectedProgramme] = useState<{
    programme: EpgProgramme;
    channel: Channel;
  } | null>(null);

  const [mappingChannelId, setMappingChannelId] = useState<string | null>(null);
  const [mappingXmltvId, setMappingXmltvId] = useState('');
  const [mappingTzOffset, setMappingTzOffset] = useState<number>(0);
  const [mappingTzName, setMappingTzName] = useState('');
  const [discoveringAltFor, setDiscoveringAltFor] = useState<string | null>(null);

  const timelineScrollRef = useRef<HTMLDivElement | null>(null);

  const activeEpgJob = jobs.find(
    (j) => j.type === 'epg_retrieval' && j.status === 'running'
  );

  // Day boundaries
  const dayOptions = useMemo(() => {
    const base = new Date();
    base.setHours(0, 0, 0, 0);
    return [0, 1, 2].map((off) => {
      const d = new Date(base.getTime() + off * 24 * 60 * 60 * 1000);
      return {
        offset: off as 0 | 1 | 2,
        label:
          off === 0
            ? 'Today'
            : off === 1
            ? 'Tomorrow'
            : d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }),
        startMs: d.getTime(),
        endMs: d.getTime() + 24 * 60 * 60 * 1000,
      };
    });
  }, []);

  const currentDay = dayOptions[dayOffset];

  // Now playing indicator X offset
  const nowDate = new Date();
  const nowMinutesSinceMidnight = nowDate.getHours() * 60 + nowDate.getMinutes();
  const nowLinePx = (nowMinutesSinceMidnight / 60) * HOUR_WIDTH_PX;

  const scrollToNow = () => {
    setDayOffset(0);
    window.setTimeout(() => {
      if (timelineScrollRef.current) {
        const target = Math.max(0, nowLinePx - 220);
        timelineScrollRef.current.scrollTo({ left: target, behavior: 'smooth' });
      }
    }, 30);
  };

  useEffect(() => {
    if (timelineScrollRef.current) {
      const target = Math.max(0, nowLinePx - 180);
      timelineScrollRef.current.scrollLeft = target;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const query = searchQuery.trim();
  const searchResult = epgSearchSnapshot;
  const [searchError, setSearchError] = useState('');
  const lookupKey = query && playlistFilter === 'ALL'
    ? new URLSearchParams({ q: query, countries: countryFilter === 'ALL' ? '' : countryFilter,
      include_international: 'true', epg_revision: String(epgRevision) }).toString() : null;
  useLiveRefresh(lookupKey, '', 0,
    async (key, signal) => (await request<{ channels: Channel[] }>(`/catalog?${key}`, 'GET', undefined, signal)).channels,
    results => {
      saveEpgSearchSnapshot({ query, country: countryFilter, channels: results });
      rememberChannels(results);
      setSearchError('');
    },
    error => setSearchError(error instanceof Error ? error.message : String(error)),
  );
  const matchingSearch = searchResult?.query === query && searchResult.country === countryFilter ? searchResult : null;
  const searchPending = Boolean(lookupKey && !matchingSearch && !searchError);
  const statsReady = stateReady && !searchPending;
  const channels = useMemo(() => Array.from(new Map([
    ...(lookupKey ? matchingSearch?.channels ?? [] : []), ...workspaceChannels,
  ].map(channel => [channel.id, channel])).values()), [lookupKey, matchingSearch, workspaceChannels]);
  const activePlaylist = playlists.find(playlist => playlist.id === playlistFilter);
  const playlistStatus = useMemo(() => new Map(epgCoverage.filter(row => row.playlistId === playlistFilter)
    .map(row => [row.itemId, row.status])), [epgCoverage, playlistFilter]);
  const statusFor = (ch: Channel) => {
    const item = activePlaylist?.items.find(item => item.channelId === ch.id);
    return (item && playlistStatus.get(item.itemId)) || ch.epgStatus;
  };
  const openMatcher = (ch: Channel) => {
    const item = activePlaylist?.items.find(item => item.channelId === ch.id);
    openSmartEpgMatcher({ channelId: ch.id, playlistId: activePlaylist?.id, itemId: item?.itemId });
  };

  const filteredChannels = useMemo(() => {
    const pl = playlistFilter !== 'ALL' ? playlists.find((p) => p.id === playlistFilter) : null;
    const plIds = pl ? new Set(pl.items.map((i) => i.channelId)) : null;
    const q = searchQuery.trim().toLowerCase();

    return channels.filter((c) => {
      if (plIds && !plIds.has(c.id)) return false;
      if (countryFilter !== 'ALL' && c.countryCode !== countryFilter) return false;
      const status = statusFor(c);
      if (issueFilter === 'verified' && status !== 'verified') return false;
      if (issueFilter === 'missing' && status === 'verified') return false;
      if (
        issueFilter === 'issues' &&
        c.epgStatus !== 'partial' &&
        c.epgStatus !== 'missing' &&
        c.epgStatus !== 'not_tested' &&
        c.epgIssue === 'none'
      ) {
        return false;
      }
      if (q) {
        const hay = `${c.name} ${c.id} ${c.xmltvChannelId} ${c.countryName} ${c.category}`.toLowerCase();
        if (!hay.replace(/\s/g, '').includes(q.replace(/\s/g, ''))) return false;
      }
      return true;
    });
  }, [channels, playlists, playlistFilter, countryFilter, issueFilter, searchQuery, playlistStatus]);

  const missingEpgIds = filteredChannels
    .filter((c) => statusFor(c) !== 'verified')
    .map((c) => c.id);

  const epgStats = useMemo(() => {
    const total = filteredChannels.length;
    const verified = filteredChannels.filter((c) => statusFor(c) === 'verified').length;
    const partial = filteredChannels.filter((c) => statusFor(c) === 'partial').length;
    const missing = filteredChannels.filter(
      (c) => statusFor(c) !== 'verified'
    ).length;
    const issues = filteredChannels.filter(
      (c) => c.epgIssue === 'incomplete_gaps' || c.epgIssue === 'timezone_mismatch'
    ).length;
    const coveragePct = total ? Math.round((verified / total) * 100) : 0;
    return { total, verified, partial, missing, issues, coveragePct };
  }, [filteredChannels, playlistStatus]);

  const mappingChannel = mappingChannelId
    ? channels.find((c) => c.id === mappingChannelId) ?? null
    : null;

  const openMappingModal = (ch: Channel) => {
    setMappingChannelId(ch.id);
    setMappingXmltvId(ch.xmltvChannelId);
    setMappingTzOffset(ch.feed.timezoneOffsetHours);
    setMappingTzName(ch.feed.timezone);
  };

  const handleDiscoverAlternativeProviders = async (ch: Channel) => {
    setDiscoveringAltFor(ch.id);
    const alts = await apiClient.findAlternativeEpgProviders(ch);
    if (alts.length > 0) {
      addChannelEpgProviders(ch.id, alts, false);
      pushToast(`Discovered ${alts.length} alternative EPG adapters for ${ch.name}`, 'success');
    } else {
      pushToast('No additional EPG adapters found', 'info');
    }
    setDiscoveringAltFor(null);
  };

  const availableCountries = useMemo(() => {
    const codes = new Set(channels.map((c) => c.countryCode));
    return COUNTRIES.filter((c) => codes.has(c.code));
  }, [channels]);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-display font-bold tracking-tight text-neutral-900 dark:text-neutral-100">
            EPG Manager
          </h1>
          <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">
            Inspect 3-day television guides, detect missing or incomplete schedules, and map exact XMLTV channel IDs.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            onClick={scrollToNow}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-neutral-200 dark:border-[#2D333B] bg-white dark:bg-[#171A1D] text-neutral-700 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-[#1F242A] whitespace-nowrap"
          >
            <Clock className="w-3.5 h-3.5 text-emerald-500" />
            <span>Jump to Now</span>
          </button>
          <button
            onClick={() =>
              runFindMissingEpgJob(
                missingEpgIds,
                'Find Missing EPG Schedules'
              )
            }
            disabled={missingEpgIds.length === 0}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white transition-colors whitespace-nowrap"
          >
            <CalendarSearch className="w-4 h-4" />
            <span>Find Missing EPG ({missingEpgIds.length.toLocaleString()})</span>
          </button>
        </div>
      </div>

      {/* Live EPG Retrieval Progress Bar */}
      {activeEpgJob && (
        <div className="rounded-xl bg-white dark:bg-[#171A1D] border border-emerald-500/40 p-4">
          <div className="flex items-center justify-between gap-4 text-xs">
            <span className="font-medium text-neutral-900 dark:text-neutral-100">
              {activeEpgJob.title} — {activeEpgJob.detail}
            </span>
            <div className="flex items-center gap-3 shrink-0">
              <span className="font-mono tabular-nums font-semibold text-emerald-600 dark:text-emerald-400">
                {activeEpgJob.progress}%
              </span>
              <button
                type="button"
                onClick={() => cancelJob(activeEpgJob.id)}
                className="rounded-md border border-rose-200 dark:border-rose-500/30 px-2.5 py-1 text-xs font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-500/10"
              >
                Cancel
              </button>
            </div>
          </div>
          <div className="mt-2 h-1.5 w-full rounded-full bg-neutral-200 dark:bg-[#272C33] overflow-hidden">
            <div
              className="h-full bg-emerald-500 transition-all duration-150"
              style={{ width: `${activeEpgJob.progress}%` }}
            />
          </div>
        </div>
      )}

      {/* Coverage Statistics Bar */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-px bg-neutral-200 dark:bg-[#242930] rounded-xl overflow-hidden border border-neutral-200 dark:border-[#242930]">
        <div className="bg-white dark:bg-[#171A1D] p-4">
          <p className="text-xs text-neutral-500 dark:text-neutral-400">View EPG Coverage</p>
          <p className="mt-1 text-xl font-display font-bold font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
            {statsReady ? epgStats.coveragePct : '—'}%
          </p>
        </div>
        <div className="bg-white dark:bg-[#171A1D] p-4">
          <p className="text-xs text-neutral-500 dark:text-neutral-400">Verified Guides</p>
          <p className="mt-1 text-xl font-display font-bold font-mono tabular-nums text-neutral-900 dark:text-neutral-100">
            {statsReady ? epgStats.verified : '—'}
          </p>
        </div>
        <div className="bg-white dark:bg-[#171A1D] p-4">
          <p className="text-xs text-neutral-500 dark:text-neutral-400">Partial / Gaps</p>
          <p className="mt-1 text-xl font-display font-bold font-mono tabular-nums text-amber-600 dark:text-amber-400">
            {statsReady ? epgStats.partial : '—'}
          </p>
        </div>
        <div className="bg-white dark:bg-[#171A1D] p-4">
          <p className="text-xs text-neutral-500 dark:text-neutral-400">Needs verified EPG</p>
          <p className="mt-1 text-xl font-display font-bold font-mono tabular-nums text-rose-600 dark:text-rose-400">
            {statsReady ? epgStats.missing : '—'}
          </p>
        </div>
        <div className="bg-white dark:bg-[#171A1D] p-4 col-span-2 lg:col-span-1">
          <p className="text-xs text-neutral-500 dark:text-neutral-400">Schedule Alerts</p>
          <p className="mt-1 text-xl font-display font-bold font-mono tabular-nums text-neutral-900 dark:text-neutral-100">
            {statsReady ? epgStats.issues : '—'}
          </p>
        </div>
      </div>

      {/* Filters & 3-Day Schedule Navigation */}
      <div className="rounded-xl bg-white dark:bg-[#171A1D] border border-neutral-200 dark:border-[#242930] p-4 flex flex-wrap items-center justify-between gap-3">
        {/* 3-Day Switcher */}
        <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-neutral-100 dark:bg-[#111315] border border-neutral-200 dark:border-[#2A3038]">
          {dayOptions.map((d) => (
            <button
              key={d.offset}
              onClick={() => setDayOffset(d.offset)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                dayOffset === d.offset
                  ? 'bg-white dark:bg-[#232830] text-neutral-900 dark:text-neutral-100 shadow-xs'
                  : 'text-neutral-600 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-neutral-100'
              }`}
            >
              {d.label}
            </button>
          ))}
        </div>

        {/* Filters */}
        <div className="flex flex-wrap items-center gap-2.5 flex-1 justify-end">
          <div className="relative min-w-[180px] flex-1 max-w-xs">
            <Search className="w-3.5 h-3.5 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => { setSearchError(''); setSearchQuery(e.target.value); }}
              placeholder="Search channel or XMLTV ID…"
              className="w-full pl-8 pr-3 py-1.5 text-xs rounded-lg bg-neutral-50 dark:bg-[#111315] border border-neutral-200 dark:border-[#2A3038]"
            />
          </div>

          <select
            aria-label="Filter by playlist"
            value={playlistFilter}
            onChange={(e) => setPlaylistFilter(e.target.value)}
            className="px-2.5 py-1.5 text-xs rounded-lg bg-neutral-50 dark:bg-[#111315] border border-neutral-200 dark:border-[#2A3038]"
          >
            <option value="ALL">All Playlists</option>
            {playlists.map((pl) => (
              <option key={pl.id} value={pl.id}>
                Playlist: {pl.name}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter by country"
            value={countryFilter}
            onChange={(e) => { setSearchError(''); setCountryFilter(e.target.value); }}
            className="px-2.5 py-1.5 text-xs rounded-lg bg-neutral-50 dark:bg-[#111315] border border-neutral-200 dark:border-[#2A3038]"
          >
            <option value="ALL">All Countries</option>
            {availableCountries.map((c) => (
              <option key={c.code} value={c.code}>
                {c.flag} {c.name}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter by EPG status"
            value={issueFilter}
            onChange={(e) => setIssueFilter(e.target.value as typeof issueFilter)}
            className="px-2.5 py-1.5 text-xs rounded-lg bg-neutral-50 dark:bg-[#111315] border border-neutral-200 dark:border-[#2A3038]"
          >
            <option value="all">All EPG States</option>
            <option value="verified">Verified Only</option>
            <option value="issues">Missing or Incomplete</option>
            <option value="missing">Missing EPG Only</option>
          </select>
        </div>
      </div>

      {/* Traditional TV Guide Timeline Grid */}
      <div className="rounded-xl bg-white dark:bg-[#171A1D] border border-neutral-200 dark:border-[#242930] overflow-hidden">
        {searchError && lookupKey && <p role="status" className="px-4 py-2 text-xs text-amber-600">{searchError}</p>}
        {(!stateReady || searchPending) && filteredChannels.length === 0 ? (
          <div className="p-8 text-center text-sm text-neutral-500" role="status">Loading channels…</div>
        ) : filteredChannels.length === 0 ? (
          <div className="p-12 text-center text-sm text-neutral-500">
            No channels match the current EPG filters.
          </div>
        ) : (
          <div className="flex">
            {/* Sticky Left Channel Column */}
            <div className="w-[230px] sm:w-[270px] shrink-0 border-r border-neutral-200 dark:border-[#242930] bg-neutral-50/70 dark:bg-[#14171A] z-20">
              {/* Corner Header */}
              <div className="h-11 px-4 flex items-center justify-between border-b border-neutral-200 dark:border-[#242930] text-xs font-medium text-neutral-500 dark:text-neutral-400">
                <span>Channel ({filteredChannels.length})</span>
                <span className="font-mono text-[11px]">XMLTV</span>
              </div>

              {/* Channel Rows */}
              <div className="divide-y divide-neutral-200 dark:divide-[#242930]">
                {filteredChannels.map((ch) => (
                  <div
                    key={ch.id}
                    className="h-[72px] px-3.5 flex items-center justify-between gap-2 hover:bg-neutral-100/70 dark:hover:bg-[#1C2026] transition-colors"
                  >
                    <button
                      onClick={() => openChannelDetails(ch.id)}
                      className="flex items-center gap-2.5 min-w-0 text-left group"
                    >
                      <ChannelLogo
                        logoText={ch.logoText}
                          url={ch.logoUrl}
                        accent={ch.logoAccent}
                        bg={ch.logoBg}
                        size="sm"
                      />
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <p className="text-xs font-semibold text-neutral-900 dark:text-neutral-100 group-hover:text-emerald-600 dark:group-hover:text-emerald-400 truncate">
                            {ch.name}
                          </p>
                          {ch.epgMappingLocked && (
                            <Lock
                              className="w-3 h-3 text-emerald-500 shrink-0"
                              aria-label="Locked EPG mapping"
                            />
                          )}
                        </div>
                        <p className="text-[11px] text-neutral-500 dark:text-neutral-400 truncate">
                          {ch.countryFlag} {formatChannelProviderLabel(ch)}
                        </p>
                      </div>
                    </button>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        onClick={() => openMatcher(ch)}
                        className="px-2 py-1 text-[11px] font-medium rounded-md border border-neutral-200 dark:border-[#2D333B] text-neutral-700 dark:text-neutral-300 hover:border-emerald-500/60 hover:text-emerald-600 dark:hover:text-emerald-400 inline-flex items-center gap-1"
                        title="Open Smart EPG Matching & schedule comparison"
                        aria-label={`Smart EPG match for ${ch.name}`}
                      >
                        <Sparkles className="w-3 h-3 text-emerald-500" />
                        <span>Match</span>
                      </button>
                      <button
                        onClick={() => openMappingModal(ch)}
                        className={`p-1.5 rounded-md shrink-0 transition-colors ${
                          ch.epgStatus === 'missing' || ch.epgIssue !== 'none'
                            ? 'text-amber-600 dark:text-amber-400 hover:bg-amber-500/12'
                            : 'text-neutral-400 hover:text-neutral-900 dark:hover:text-neutral-100 hover:bg-neutral-200/70 dark:hover:bg-[#272C33]'
                        }`}
                        title="Quick XMLTV ID & timezone edit"
                        aria-label={`Map EPG for ${ch.name}`}
                      >
                        <SlidersHorizontal className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Horizontally Scrollable Programme Timeline */}
            <div ref={timelineScrollRef} className="flex-1 overflow-x-auto relative">
              <div style={{ width: `${24 * HOUR_WIDTH_PX}px` }} className="relative">
                {/* Time Ruler Header */}
                <div className="h-11 flex border-b border-neutral-200 dark:border-[#242930] bg-neutral-50/70 dark:bg-[#14171A] sticky top-0 z-10">
                  {DAY_HOURS.map((hr) => (
                    <div
                      key={hr}
                      style={{ width: `${HOUR_WIDTH_PX}px` }}
                      className="shrink-0 px-2.5 flex items-center border-r border-neutral-200/70 dark:border-[#242930] text-xs font-mono tabular-nums text-neutral-500 dark:text-neutral-400"
                    >
                      {String(hr).padStart(2, '0')}:00
                    </div>
                  ))}
                </div>

                {/* Now Playing Vertical Indicator (shown on Today) */}
                {dayOffset === 0 && (
                  <div
                    className="absolute top-0 bottom-0 w-0.5 bg-emerald-500 z-20 pointer-events-none"
                    style={{ left: `${nowLinePx}px` }}
                  >
                    <div className="w-2.5 h-2.5 -ml-[4px] rounded-full bg-emerald-500" />
                  </div>
                )}

                {/* Timeline Rows */}
                <div className="divide-y divide-neutral-200 dark:divide-[#242930]">
                  {filteredChannels.map((ch) => {
                    const selectedItem = playlists.find(pl => pl.id === playlistFilter)?.items.find(item => item.channelId === ch.id);
                    const progs = (programmesByChannel[selectedItem?.itemId ?? ch.id] ?? []).filter((p) => {
                      const s = new Date(p.startTime).getTime();
                      const e = new Date(p.endTime).getTime();
                      return e > currentDay.startMs && s < currentDay.endMs;
                    });

                    const isMissing = statusFor(ch) !== 'verified';

                    return (
                      <div
                        key={ch.id}
                        className="h-[72px] relative bg-white dark:bg-[#171A1D]"
                      >
                        {/* Hour vertical grid hairlines */}
                        <div className="absolute inset-0 flex pointer-events-none">
                          {DAY_HOURS.map((hr) => (
                            <div
                              key={hr}
                              style={{ width: `${HOUR_WIDTH_PX}px` }}
                              className="h-full border-r border-neutral-100 dark:border-[#1E2329]"
                            />
                          ))}
                        </div>

                        {isMissing || progs.length === 0 ? (
                          /* Strictly NEVER display fabricated programmes as verified EPG */
                          <div className="absolute inset-0 flex items-center px-6 z-10">
                            <div className="sticky left-6 inline-flex items-center gap-3 text-xs text-neutral-500 dark:text-neutral-400">
                              <AlertTriangle className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                              <span>
                                {isMissing
                                  ? ch.epgVerificationReason || 'No verified EPG listings available.'
                                  : 'No verified listings in this 24-hour window.'}
                              </span>
                              <button
                                onClick={() => openMatcher(ch)}
                                className="font-medium text-emerald-600 dark:text-emerald-400 hover:underline whitespace-nowrap"
                              >
                                Smart EPG Match
                              </button>
                              <span>·</span>
                              <button
                                onClick={() => findChannelEpg(ch.id)}
                                className="font-medium text-neutral-700 dark:text-neutral-300 hover:underline whitespace-nowrap"
                              >
                                Quick Auto-Find
                              </button>
                              <span>·</span>
                              <button
                                onClick={() => openMappingModal(ch)}
                                className="font-medium text-neutral-700 dark:text-neutral-300 hover:underline whitespace-nowrap"
                              >
                                Manual XMLTV ID
                              </button>
                            </div>
                          </div>
                        ) : (
                          progs.map((prog) => {
                            const startMs = Math.max(
                              currentDay.startMs,
                              new Date(prog.startTime).getTime()
                            );
                            const endMs = Math.min(
                              currentDay.endMs,
                              new Date(prog.endTime).getTime()
                            );
                            const leftPx = ((startMs - currentDay.startMs) / 3600000) * HOUR_WIDTH_PX;
                            const widthPx = Math.max(
                              36,
                              ((endMs - startMs) / 3600000) * HOUR_WIDTH_PX - 4
                            );
                            const nowMs = Date.now();
                            const isAiringNow =
                              dayOffset === 0 &&
                              nowMs >= new Date(prog.startTime).getTime() &&
                              nowMs < new Date(prog.endTime).getTime();
                            const isSelected = selectedProgramme?.programme.id === prog.id;

                            return (
                              <button
                                key={prog.id}
                                onClick={() => setSelectedProgramme({ programme: prog, channel: ch })}
                                style={{
                                  left: `${leftPx + 2}px`,
                                  width: `${widthPx}px`,
                                }}
                                className={`absolute top-2 bottom-2 px-2.5 py-1.5 rounded-lg text-left overflow-hidden border transition-colors ${
                                  isSelected
                                    ? 'bg-emerald-600/18 border-emerald-500 text-neutral-900 dark:text-white z-10'
                                    : isAiringNow
                                    ? 'bg-emerald-500/12 border-emerald-500/50 text-neutral-900 dark:text-neutral-100 hover:bg-emerald-500/18'
                                    : 'bg-neutral-50 dark:bg-[#1D2228] border-neutral-200 dark:border-[#2B313A] text-neutral-800 dark:text-neutral-200 hover:border-neutral-300 dark:hover:border-[#3D4652]'
                                }`}
                              >
                                <p className="text-xs font-semibold truncate">{prog.title}</p>
                                <p className="text-[11px] font-mono tabular-nums text-neutral-500 dark:text-neutral-400 truncate mt-0.5">
                                  {formatClockTime(prog.startTime)}–{formatClockTime(prog.endTime)}
                                  {prog.episodeNum ? ` · ${prog.episodeNum}` : ''}
                                </p>
                              </button>
                            );
                          })
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Selected Programme Details Panel */}
      {selectedProgramme && (
        <div className="rounded-xl bg-white dark:bg-[#171A1D] border border-neutral-200 dark:border-[#242930] p-6">
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-start gap-3.5 min-w-0">
              <ChannelLogo
                logoText={selectedProgramme.channel.logoText}
                accent={selectedProgramme.channel.logoAccent}
                bg={selectedProgramme.channel.logoBg}
                size="md"
              />
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2 text-xs text-neutral-500 dark:text-neutral-400">
                  <span className="font-semibold text-neutral-900 dark:text-neutral-100">
                    {selectedProgramme.channel.name}
                  </span>
                  <span>·</span>
                  <span className="font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
                    {formatClockTime(selectedProgramme.programme.startTime)} –{' '}
                    {formatClockTime(selectedProgramme.programme.endTime)} ({selectedProgramme.programme.durationMin}m)
                  </span>
                  <span>·</span>
                  <span>Provider: {selectedProgramme.programme.providerName}</span>
                  <span>·</span>
                  <span className="font-mono">{selectedProgramme.channel.xmltvChannelId}</span>
                </div>
                <h3 className="mt-1 text-lg font-display font-bold text-neutral-900 dark:text-neutral-100">
                  {selectedProgramme.programme.title}
                  {selectedProgramme.programme.episodeNum && (
                    <span className="ml-2 text-xs font-mono font-normal text-neutral-500">
                      {selectedProgramme.programme.episodeNum}
                    </span>
                  )}
                </h3>
                <p className="mt-1.5 text-sm text-neutral-600 dark:text-neutral-400 max-w-3xl leading-relaxed">
                  {selectedProgramme.programme.description}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {selectedProgramme.channel.epgMatchStatus && (
                <MatchStatusIndicator status={selectedProgramme.channel.epgMatchStatus} compact />
              )}
              <button
                onClick={() => openSmartEpgMatcher({ channelId: selectedProgramme.channel.id })}
                className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-emerald-600/12 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-600/20 whitespace-nowrap"
              >
                Smart EPG Match
              </button>
              <button
                onClick={() => openMappingModal(selectedProgramme.channel)}
                className="px-3 py-1.5 text-xs font-medium rounded-lg border border-neutral-200 dark:border-[#2D333B] text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-[#232830] whitespace-nowrap"
              >
                Quick Edit
              </button>
              <button
                onClick={() => setSelectedProgramme(null)}
                className="p-1.5 rounded-lg text-neutral-400 hover:text-neutral-900 dark:hover:text-neutral-100"
                aria-label="Close programme details"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Channel EPG Mapping & Provider Selection Modal */}
      {mappingChannel && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-[2px] p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-xl rounded-xl bg-white dark:bg-[#171A1D] border border-neutral-200 dark:border-[#272C33] p-6 shadow-2xl space-y-5 max-h-[90vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-center gap-3">
                <ChannelLogo
                  logoText={mappingChannel.logoText}
                  accent={mappingChannel.logoAccent}
                  bg={mappingChannel.logoBg}
                  size="md"
                />
                <div>
                  <h3 className="text-base font-display font-semibold text-neutral-900 dark:text-neutral-100">
                    EPG Mapping — {mappingChannel.name}
                  </h3>
                  <div className="mt-0.5 flex items-center gap-2 text-xs">
                    <EpgStatusIndicator status={mappingChannel.epgStatus} classification={mappingChannel.epgClassification} />
                    <span className="text-neutral-400">·</span>
                    <span className="text-neutral-500">{mappingChannel.feed.regionLabel}</span>
                  </div>
                </div>
              </div>
              <button onClick={() => setMappingChannelId(null)}>
                <X className="w-4 h-4 text-neutral-500" />
              </button>
            </div>

            {mappingChannel.epgIssue && mappingChannel.epgIssue !== 'none' && (
              <div className="p-3.5 rounded-lg bg-amber-500/10 border border-amber-500/30 text-xs text-amber-800 dark:text-amber-300 flex items-start gap-2.5">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <div>
                  <p className="font-semibold">
                    {mappingChannel.epgIssue === 'missing'
                      ? 'Missing EPG Schedule Detected'
                      : mappingChannel.epgIssue === 'incomplete_gaps'
                      ? 'Incomplete Schedule Blocks Detected'
                      : 'Regional Timezone Alignment Alert'}
                  </p>
                  <p className="mt-0.5 opacity-90">
                    Select an alternative verified provider below or adjust the exact XMLTV channel ID and UTC offset.
                  </p>
                </div>
              </div>
            )}

            {/* Exact Channel ID & Timezone Form */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                  Exact XMLTV Channel ID
                </label>
                <input
                  type="text"
                  value={mappingXmltvId}
                  onChange={(e) => setMappingXmltvId(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-mono rounded-lg bg-neutral-50 dark:bg-[#111315] border border-neutral-200 dark:border-[#2A3038]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                  Regional Timezone & Offset (Hours)
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={mappingTzName}
                    onChange={(e) => setMappingTzName(e.target.value)}
                    className="flex-1 px-2.5 py-2 text-xs font-mono rounded-lg bg-neutral-50 dark:bg-[#111315] border border-neutral-200 dark:border-[#2A3038]"
                  />
                  <input
                    type="number"
                    step={0.5}
                    min={-12}
                    max={14}
                    value={mappingTzOffset}
                    onChange={(e) => setMappingTzOffset(Number(e.target.value))}
                    className="w-20 px-2.5 py-2 text-xs font-mono tabular-nums rounded-lg bg-neutral-50 dark:bg-[#111315] border border-neutral-200 dark:border-[#2A3038]"
                  />
                </div>
              </div>
            </div>

            {/* Provider Selection */}
            <div>
              <div className="flex items-center justify-between gap-2 mb-2.5">
                <span className="text-xs font-semibold text-neutral-800 dark:text-neutral-200">
                  EPG Providers ({mappingChannel.epgProviders.length})
                </span>
                <button
                  type="button"
                  onClick={() => handleDiscoverAlternativeProviders(mappingChannel)}
                  disabled={discoveringAltFor === mappingChannel.id}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-600 dark:text-emerald-400 hover:underline disabled:opacity-50"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${discoveringAltFor === mappingChannel.id ? 'animate-spin' : ''}`}
                  />
                  <span>Auto-Discover Alternative Providers</span>
                </button>
              </div>

              {mappingChannel.epgProviders.length === 0 ? (
                <div className="p-5 rounded-lg border border-neutral-200 dark:border-[#2A3038] text-center text-xs text-neutral-500">
                  No verified providers currently attached. Click "Auto-Discover Alternative Providers" above.
                </div>
              ) : (
                <div className="space-y-2">
                  {mappingChannel.epgProviders.map((prov) => {
                    const isSelected = prov.providerId === mappingChannel.selectedEpgProviderId;
                    return (
                      <button
                        type="button"
                        key={prov.providerId}
                        onClick={() => selectChannelEpgProvider(mappingChannel.id, prov.providerId)}
                        className={`w-full text-left p-3 rounded-lg border transition-colors flex items-center justify-between gap-3 ${
                          isSelected
                            ? 'border-emerald-500 bg-emerald-500/8'
                            : 'border-neutral-200 dark:border-[#2A3038] hover:border-neutral-300 dark:hover:border-[#3A424D]'
                        }`}
                      >
                        <div>
                          <p className="text-xs font-semibold text-neutral-900 dark:text-neutral-100">
                            {prov.providerName}
                          </p>
                          <p className="text-[11px] font-mono text-neutral-500 mt-0.5">
                            {prov.xmltvId} · {prov.coverageHours}h · Confidence {prov.matchConfidence}%
                          </p>
                        </div>
                        <span className="text-xs font-medium text-emerald-600 dark:text-emerald-400">
                          {isSelected ? 'Active' : 'Use'}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="pt-3 border-t border-neutral-200 dark:border-[#242930] flex items-center justify-between gap-3">
              <span className="text-xs text-neutral-500 inline-flex items-center gap-1.5">
                <Globe className="w-3.5 h-3.5" />
                Feed: {mappingChannel.feed.feedId}
              </span>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setMappingChannelId(null)}
                  className="px-3.5 py-2 text-xs font-medium rounded-lg border border-neutral-200 dark:border-[#2D333B]"
                >
                  Close
                </button>
                <button
                  onClick={() => {
                    updateChannelMapping(mappingChannel.id, {
                      xmltvChannelId: mappingXmltvId.trim() || mappingChannel.id,
                      timezone: mappingTzName.trim() || mappingChannel.feed.timezone,
                      timezoneOffsetHours: mappingTzOffset,
                    });
                    setMappingChannelId(null);
                  }}
                  className="px-4 py-2 text-xs font-semibold rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white"
                >
                  Save Mapping
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
