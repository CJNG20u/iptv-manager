import { PlaylistOrganizationSelect } from './PlaylistOrganizationSelect';
import { DEFAULT_ASSIGNMENT, assignmentForPlaylist, playlistPickerFolders } from '../services/playlistFolders';
import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  Calendar,
  Check,
  Clock,
  Copy,
  Globe,
  Lock,
  Play,
  Radio,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Tv,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { getChannelCurrentAndNext } from '../services/programmes';
import { apiClient } from '../services/apiClient';
import {
  ChannelLogo,
  EpgConfidenceIndicator,
  EpgStatusIndicator,
  MatchStatusIndicator,
  ReliabilityIndicator,
  StreamStatusIndicator,
  formatClockTime,
  formatRelativeTime,
} from './ChannelVisuals';

export const ChannelDetailsModal: React.FC = () => {
  const {
    detailChannelId,
    openChannelDetails,
    openSmartEpgMatcher,
    channelMap,
    programmesByChannel,
    playlists,
    testChannelStream,
    findChannelEpg,
    selectChannelStream,
    selectChannelEpgProvider,
    addChannelEpgProviders,
    addChannelStreamSources,
    addChannelsToPlaylist,
    pushToast,
  } = useApp();

  const channel = detailChannelId ? channelMap[detailChannelId] : null;

  const [activeTab, setActiveTab] = useState<'overview' | 'schedule' | 'sources'>('overview');
  const [scheduleDayIdx, setScheduleDayIdx] = useState<0 | 1 | 2>(0);
  const [testingStreamId, setTestingStreamId] = useState<string | null>(null);
  const [searchingEpg, setSearchingEpg] = useState(false);
  const [searchingStreams, setSearchingStreams] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [previewState, setPreviewState] = useState<'idle' | 'playing_test' | 'unsupported'>('idle');
  const [muted, setMuted] = useState(true);
  const [assignment, setAssignment] = useState(DEFAULT_ASSIGNMENT);
  const [addingToPlaylist, setAddingToPlaylist] = useState(false);
  const [playlistPickerOpen, setPlaylistPickerOpen] = useState(false);

  const programmes = useMemo(
    () => (channel ? programmesByChannel[channel.id] ?? [] : []),
    [channel, programmesByChannel]
  );

  const { current, next, progressPct } = useMemo(
    () => channel ? getChannelCurrentAndNext(channel, programmes)
      : { current: null, next: null, progressPct: 0 },
    [channel, programmes]
  );

  const dayTabs = useMemo(() => {
    const base = new Date();
    base.setHours(0, 0, 0, 0);
    return [0, 1, 2].map((offset) => {
      const d = new Date(base.getTime() + offset * 24 * 60 * 60 * 1000);
      return {
        offset: offset as 0 | 1 | 2,
        label:
          offset === 0
            ? 'Today'
            : offset === 1
            ? 'Tomorrow'
            : d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }),
        startMs: d.getTime(),
        endMs: d.getTime() + 24 * 60 * 60 * 1000,
      };
    });
  }, []);

  const dayProgrammes = useMemo(() => {
    const tab = dayTabs[scheduleDayIdx];
    return programmes.filter((p) => {
      const s = new Date(p.startTime).getTime();
      return s >= tab.startMs && s < tab.endMs;
    });
  }, [dayTabs, scheduleDayIdx, programmes]);

  if (!channel) return null;

  const activeStream =
    channel.streams.find((s) => s.id === channel.selectedStreamId) ?? channel.streams[0];

  const handleCopy = (key: string, text: string) => {
    navigator.clipboard?.writeText(text);
    setCopiedId(key);
    window.setTimeout(() => setCopiedId(null), 1600);
  };

  const handleTestStream = async (streamId: string) => {
    setTestingStreamId(streamId);
    await testChannelStream(channel.id, streamId);
    setTestingStreamId(null);
  };

  const handleFindAltEpg = async () => {
    setSearchingEpg(true);
    if (channel.epgProviders.length === 0) {
      await findChannelEpg(channel.id);
    } else {
      const alts = await apiClient.findAlternativeEpgProviders(channel);
      if (alts.length > 0) {
        addChannelEpgProviders(channel.id, alts, false);
        pushToast(`Found ${alts.length} alternative EPG provider${alts.length > 1 ? 's' : ''}`, 'success');
      } else {
        pushToast('No additional EPG providers available', 'info');
      }
    }
    setSearchingEpg(false);
  };

  const handleFindAltStreams = async () => {
    setSearchingStreams(true);
    const alts = await apiClient.findReplacementStreams(channel);
    addChannelStreamSources(channel.id, alts, false);
    pushToast(`Discovered ${alts.length} replacement public stream sources`, 'success');
    setSearchingStreams(false);
  };

  const handleStartPreview = () => setPreviewState(activeStream ? 'playing_test' : 'unsupported');

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="channel-detail-title"
    >
      <div
        className="fixed inset-0"
        onClick={() => openChannelDetails(null)}
        aria-hidden="true"
      />
      <div className="relative z-10 w-full max-w-2xl h-full bg-white dark:bg-[#14171A] border-l border-neutral-200 dark:border-[#242930] shadow-2xl flex flex-col">
        {/* Drawer Header */}
        <div className="p-6 border-b border-neutral-200 dark:border-[#242930] flex items-start justify-between gap-4 shrink-0">
          <div className="flex items-start gap-4 min-w-0">
            <ChannelLogo
              logoText={channel.logoText}
              accent={channel.logoAccent}
              bg={channel.logoBg}
              size="lg"
            />
            <div className="min-w-0">
              <h2
                id="channel-detail-title"
                className="text-xl font-display font-bold text-neutral-900 dark:text-neutral-100 truncate"
              >
                {channel.name}
              </h2>
              <p className="mt-0.5 text-xs text-neutral-500 dark:text-neutral-400">
                {channel.countryFlag} {channel.countryName} · {channel.category} · {channel.language} ·{' '}
                {channel.resolution}
              </p>
              <div className="mt-2.5 flex flex-wrap items-center gap-3">
                <StreamStatusIndicator status={channel.streamStatus} />
                <span className="text-neutral-300 dark:text-neutral-700">·</span>
                <EpgStatusIndicator status={channel.epgStatus} classification={channel.epgClassification} />
                <EpgConfidenceIndicator
                  confidence={channel.epgConfidence}
                  potentialMismatch={channel.epgPotentialMismatch}
                  userVerified={channel.epgUserVerified}
                  compact
                />
                {channel.epgMatchStatus && (
                  <>
                    <span className="text-neutral-300 dark:text-neutral-700">·</span>
                    <MatchStatusIndicator status={channel.epgMatchStatus} compact />
                  </>
                )}
                {channel.epgMappingLocked && (
                  <>
                    <span className="text-neutral-300 dark:text-neutral-700">·</span>
                    <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-600 dark:text-emerald-400">
                      <Lock className="w-3 h-3" />
                      Locked
                    </span>
                  </>
                )}
                <span className="text-neutral-300 dark:text-neutral-700">·</span>
                <span className="text-xs text-neutral-500 dark:text-neutral-400">
                  Validated {formatRelativeTime(channel.lastValidatedAt)}
                </span>
              </div>
            </div>
          </div>

          <button
            onClick={() => openChannelDetails(null)}
            className="p-2 rounded-lg text-neutral-500 hover:text-neutral-900 dark:hover:text-neutral-100 hover:bg-neutral-100 dark:hover:bg-[#1F242A] shrink-0"
            aria-label="Close channel details"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Navigation Tabs & Quick Add */}
        <div className="px-6 py-3 border-b border-neutral-200 dark:border-[#242930] flex flex-wrap items-center justify-between gap-3 shrink-0 bg-neutral-50/70 dark:bg-[#111315]">
          <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-neutral-200/60 dark:bg-[#1A1E24]">
            {(
              [
                { id: 'overview', label: 'Preview & Info' },
                { id: 'schedule', label: '3-Day EPG' },
                { id: 'sources', label: 'Streams & EPG Sources' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  activeTab === tab.id
                    ? 'bg-white dark:bg-[#252B33] text-neutral-900 dark:text-neutral-100 shadow-xs'
                    : 'text-neutral-600 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-neutral-100'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => openSmartEpgMatcher({ channelId: channel.id })}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-neutral-200 dark:border-[#2D333B] bg-white dark:bg-[#171A1D] text-neutral-800 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-[#232830] whitespace-nowrap"
            >
              <SlidersHorizontal className="w-3.5 h-3.5 text-emerald-500" />
              <span>Smart EPG Match</span>
            </button>

            <div className="relative">
              <button
                onClick={() => {
                  if (!playlistPickerOpen) setAssignment(DEFAULT_ASSIGNMENT);
                  setPlaylistPickerOpen(!playlistPickerOpen);
                }}
                className="px-3.5 py-1.5 text-xs font-semibold rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white transition-colors whitespace-nowrap"
              >
                + Add to Playlist
              </button>
              {playlistPickerOpen && (
                <div className="absolute right-0 mt-1.5 z-30 w-56 rounded-xl bg-white dark:bg-[#191D21] border border-neutral-200 dark:border-[#2D333B] shadow-xl p-1.5">
                  <PlaylistOrganizationSelect value={assignment} onChange={setAssignment}
                    folders={playlistPickerFolders(playlists)} disabled={addingToPlaylist} />
                  {playlists.map((pl) => {
                    const destination = assignmentForPlaylist(assignment, pl.id);
                    return (
                    <button
                      key={pl.id}
                      disabled={addingToPlaylist || !destination}
                      onClick={async () => {
                        if (!destination) return;
                        setAddingToPlaylist(true);
                        const added = await addChannelsToPlaylist(pl.id, [channel.id], destination);
                        setAddingToPlaylist(false);
                        if (added !== null) setPlaylistPickerOpen(false);
                      }}
                      className="w-full text-left px-3 py-2 text-xs rounded-lg hover:bg-neutral-100 dark:hover:bg-[#232830] text-neutral-800 dark:text-neutral-200 flex items-center justify-between"
                    >
                      <span className="truncate">{pl.name}</span>
                      <span className="font-mono text-neutral-400 ml-2">{pl.items.length}</span>
                    </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {activeTab === 'overview' && (
            <>
              <div className="rounded-xl overflow-hidden border border-neutral-200 dark:border-[#272C33] bg-[#0D0F12] text-white">
                {previewState === 'playing_test' && activeStream ? (
                  <video src={activeStream.url} controls autoPlay className="aspect-video w-full"
                    onError={() => setPreviewState('unsupported')} />
                ) : (
                  <div className="aspect-video flex flex-col items-center justify-center gap-3">
                    <ChannelLogo logoText={channel.logoText} accent={channel.logoAccent} bg={channel.logoBg} url={channel.logoUrl} size="xl" />
                    <p>{previewState === 'unsupported' ? 'Playback unavailable in this browser' : 'Stream preview'}</p>
                    {activeStream && <button className="rounded-lg bg-emerald-600 px-4 py-2 text-sm" onClick={handleStartPreview}>Launch Preview</button>}
                  </div>
                )}
              </div>

              {(channel.epgConfidence || channel.epgMismatchWarnings?.length) && (
                <div className="rounded-xl border border-neutral-200 dark:border-[#242930] bg-neutral-50/50 dark:bg-[#171A1D] p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-xs font-semibold text-neutral-900 dark:text-neutral-100">
                        EPG Verification
                      </p>
                      <EpgConfidenceIndicator
                        confidence={channel.epgConfidence}
                        potentialMismatch={channel.epgPotentialMismatch}
                        userVerified={channel.epgUserVerified}
                      />
                      {channel.epgLocked && <span className="badge-soft">Locked</span>}
                    </div>
                    <span className="text-[11px] text-neutral-500 dark:text-neutral-400">
                      {channel.epgAuditStatus === 'stale' ? 'Audit stale' : channel.epgAuditedAt
                        ? `Audited ${formatRelativeTime(channel.epgAuditedAt)}`
                        : 'Confidence from cached metadata'}
                    </span>
                  </div>
                  <div className="mt-2 grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px]">
                    <div>
                      <span className="text-neutral-500 dark:text-neutral-400">Provider</span>
                      <p className="font-medium text-neutral-800 dark:text-neutral-200 truncate">
                        {channel.epgProviders[0]?.providerName || 'Not mapped'}
                      </p>
                    </div>
                    <div>
                      <span className="text-neutral-500 dark:text-neutral-400">Matched channel ID</span>
                      <p className="font-mono text-neutral-800 dark:text-neutral-200 truncate" title={channel.epgMappingId ?? undefined}>
                        {channel.epgProviders[0]?.providerChannelId || '—'}
                      </p>
                    </div>
                    <div>
                      <span className="text-neutral-500 dark:text-neutral-400">Schedule coverage</span>
                      <p className="font-medium text-neutral-800 dark:text-neutral-200">
                        {channel.scheduleDurationHours ? `${channel.scheduleDurationHours}h` : 'No usable guide'}
                      </p>
                    </div>
                  </div>
                  {(channel.epgContributors?.length ?? 0) > 1 && (
                    <p className="mt-2 text-[11px] text-neutral-600 dark:text-neutral-400">
                      Contributing mappings · {channel.epgContributors?.map(source =>
                        `${source.providerId} / ${source.providerChannelId}`).join(', ')}
                    </p>
                  )}
                  {Boolean(channel.epgConfidenceEvidence?.length) && (
                    <ul className="mt-2 space-y-1 text-[11px] text-neutral-600 dark:text-neutral-400">
                      {channel.epgConfidenceEvidence!.slice(0, 4).map((item) => (
                        <li key={item.code}>• {item.detail}</li>
                      ))}
                    </ul>
                  )}
                  {Boolean(channel.epgMismatchWarnings?.length) && (
                    <div className="mt-2 rounded-lg border border-amber-500/30 bg-amber-500/8 p-2.5 text-[11px] text-amber-800 dark:text-amber-300">
                      {channel.epgMismatchWarnings!.map((warning) => (
                        <p key={warning.code}>⚠ {warning.label}: {warning.detail}</p>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Technical Identifiers & Regional Feed Info */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
                <div className="p-4 rounded-xl border border-neutral-200 dark:border-[#242930] bg-neutral-50/50 dark:bg-[#171A1D]">
                  <p className="text-xs font-medium text-neutral-500 dark:text-neutral-400">
                    Exact Channel & Feed ID
                  </p>
                  <div className="mt-2 space-y-1.5 font-mono text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-neutral-500">Channel ID</span>
                      <button
                        onClick={() => handleCopy('cid', channel.id)}
                        className="inline-flex items-center gap-1 text-neutral-900 dark:text-neutral-100 hover:text-emerald-600"
                      >
                        <span>{channel.id}</span>
                        {copiedId === 'cid' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                      </button>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-neutral-500">Feed ID</span>
                      <span className="text-neutral-900 dark:text-neutral-100 truncate">
                        {channel.feed.feedId}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-neutral-500">XMLTV ID</span>
                      <span className="text-emerald-600 dark:text-emerald-400">
                        {channel.xmltvChannelId}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="p-4 rounded-xl border border-neutral-200 dark:border-[#242930] bg-neutral-50/50 dark:bg-[#171A1D]">
                  <p className="text-xs font-medium text-neutral-500 dark:text-neutral-400">
                    Regional Feed & Broadcast Info
                  </p>
                  <div className="mt-2 space-y-1.5 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-neutral-500">Regional feed</span>
                      <span className="text-neutral-900 dark:text-neutral-100 font-medium">
                        {channel.feed.countryFlag || channel.countryFlag} {channel.feed.countryName || channel.countryName}
                        {' · '}{channel.feed.regionLabel}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-neutral-500">Timezone</span>
                      <span className="font-mono text-neutral-900 dark:text-neutral-100">
                        {channel.feed.timezone} (UTC{channel.feed.timezoneOffsetHours >= 0 ? '+' : ''}
                        {channel.feed.timezoneOffsetHours})
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-neutral-500">Network</span>
                      <span className="text-neutral-900 dark:text-neutral-100">
                        {channel.network || 'Public Broadcaster'}
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Current & Upcoming Programmes */}
              <div className="rounded-xl border border-neutral-200 dark:border-[#242930] p-5 bg-white dark:bg-[#171A1D]">
                <div className="flex items-center justify-between gap-3">
                  <h3 className="text-sm font-display font-semibold text-neutral-900 dark:text-neutral-100">
                    Current & Upcoming Programmes
                  </h3>
                  <button
                    onClick={() => setActiveTab('schedule')}
                    className="text-xs font-medium text-emerald-600 dark:text-emerald-400 hover:underline"
                  >
                    Full 3-day schedule →
                  </button>
                </div>

                {current ? (
                  <div className="mt-4 space-y-4">
                    <div>
                      <div className="flex items-center justify-between text-xs text-neutral-500 dark:text-neutral-400">
                        <span className="font-medium text-emerald-600 dark:text-emerald-400">
                          Now airing · {current.providerName}
                        </span>
                        <span className="font-mono tabular-nums">
                          {formatClockTime(current.startTime)} – {formatClockTime(current.endTime)} ({current.durationMin}m)
                        </span>
                      </div>
                      <p className="mt-1 text-base font-semibold text-neutral-900 dark:text-neutral-100">
                        {current.title}
                        {current.episodeNum && (
                          <span className="ml-2 text-xs font-mono font-normal text-neutral-500">
                            {current.episodeNum}
                          </span>
                        )}
                      </p>
                      <p className="mt-1 text-xs text-neutral-600 dark:text-neutral-400 leading-relaxed">
                        {current.description}
                      </p>
                      <div className="mt-3 h-1.5 w-full rounded-full bg-neutral-200 dark:bg-[#272C33] overflow-hidden">
                        <div
                          className="h-full bg-emerald-500"
                          style={{ width: `${progressPct}%` }}
                        />
                      </div>
                    </div>

                    {next && (
                      <div className="pt-3 border-t border-neutral-200 dark:border-[#242930]">
                        <div className="flex items-center justify-between text-xs text-neutral-500 dark:text-neutral-400">
                          <span>Up next</span>
                          <span className="font-mono tabular-nums">
                            {formatClockTime(next.startTime)} – {formatClockTime(next.endTime)}
                          </span>
                        </div>
                        <p className="mt-1 text-sm font-medium text-neutral-900 dark:text-neutral-100">
                          {next.title}
                        </p>
                        <p className="mt-0.5 text-xs text-neutral-500 dark:text-neutral-400">
                          {next.description}
                        </p>
                      </div>
                    )}
                  </div>
                ) : next ? (
                  <div className="mt-4 space-y-3">
                    <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-3">
                      <p className="text-xs font-medium text-emerald-700 dark:text-emerald-400">
                        No programme airing now
                      </p>
                      <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
                        The verified schedule starts later. Coverage is not fabricated.
                      </p>
                    </div>
                    <div>
                      <div className="flex items-center justify-between text-xs text-neutral-500 dark:text-neutral-400">
                        <span>Up next</span>
                        <span className="font-mono tabular-nums">
                          {formatClockTime(next.startTime)} – {formatClockTime(next.endTime)}
                        </span>
                      </div>
                      <p className="mt-1 text-sm font-medium text-neutral-900 dark:text-neutral-100">
                        {next.title}
                      </p>
                      <p className="mt-0.5 text-xs text-neutral-500 dark:text-neutral-400">
                        {next.description}
                      </p>
                    </div>
                  </div>
                ) : (
                  <div className="mt-4 py-4 text-center">
                    <p className="text-sm font-medium text-neutral-700 dark:text-neutral-300">
                      {channel.epgStatus === 'verified' || channel.scheduleDurationHours > 0
                        ? 'Verified guide available, but no current or upcoming programme in the cached window'
                        : channel.epgVerificationReason || 'No verified EPG schedule available'}
                    </p>
                    <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
                      Unverified schedules are never fabricated. Search EPG adapters to locate a verified XMLTV match.
                    </p>
                    <button
                      onClick={handleFindAltEpg}
                      disabled={searchingEpg}
                      className="mt-3 inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-50"
                    >
                      <Search className="w-3.5 h-3.5" />
                      <span>{searchingEpg ? 'Searching providers…' : 'Find Verified EPG'}</span>
                    </button>
                  </div>
                )}
              </div>
            </>
          )}

          {activeTab === 'schedule' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-neutral-100 dark:bg-[#1A1E24]">
                  {dayTabs.map((t) => (
                    <button
                      key={t.offset}
                      onClick={() => setScheduleDayIdx(t.offset)}
                      className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                        scheduleDayIdx === t.offset
                          ? 'bg-white dark:bg-[#252B33] text-neutral-900 dark:text-neutral-100 shadow-xs'
                          : 'text-neutral-600 dark:text-neutral-400'
                      }`}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>
                <span className="text-xs text-neutral-500 dark:text-neutral-400 inline-flex items-center gap-1.5">
                  <Globe className="w-3.5 h-3.5" />
                  <span>{channel.feed.timezone}</span>
                </span>
              </div>

              {dayProgrammes.length === 0 ? (
                <div className="rounded-xl border border-neutral-200 dark:border-[#242930] p-10 text-center">
                  <Calendar className="w-6 h-6 mx-auto text-neutral-400" />
                  <p className="mt-2 text-sm font-medium text-neutral-800 dark:text-neutral-200">
                    No verified listings for this day
                  </p>
                  <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
                    {channel.epgStatus === 'partial'
                      ? 'This provider currently supplies a partial schedule horizon.'
                      : 'No verified EPG adapter is mapped to this channel.'}
                  </p>
                  <button
                    onClick={handleFindAltEpg}
                    disabled={searchingEpg}
                    className="mt-4 px-3.5 py-2 text-xs font-medium rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white"
                  >
                    {searchingEpg ? 'Searching…' : 'Search EPG Providers'}
                  </button>
                </div>
              ) : (
                <div className="rounded-xl border border-neutral-200 dark:border-[#242930] divide-y divide-neutral-200 dark:divide-[#242930] overflow-hidden">
                  {dayProgrammes.map((prog) => {
                    const isNow = current?.id === prog.id;
                    return (
                      <div
                        key={prog.id}
                        className={`p-4 flex items-start gap-4 ${
                          isNow
                            ? 'bg-emerald-500/8 dark:bg-emerald-500/10'
                            : 'bg-white dark:bg-[#171A1D]'
                        }`}
                      >
                        <div className="w-24 shrink-0 font-mono tabular-nums text-xs">
                          <p className="font-semibold text-neutral-900 dark:text-neutral-100">
                            {formatClockTime(prog.startTime)}
                          </p>
                          <p className="text-neutral-400 dark:text-neutral-500">
                            {formatClockTime(prog.endTime)} · {prog.durationMin}m
                          </p>
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <p className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
                              {prog.title}
                            </p>
                            {isNow && (
                              <span className="text-xs font-medium text-emerald-600 dark:text-emerald-400">
                                · On now
                              </span>
                            )}
                          </div>
                          <p className="mt-1 text-xs text-neutral-600 dark:text-neutral-400 leading-relaxed">
                            {prog.description}
                          </p>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {activeTab === 'sources' && (
            <div className="space-y-6">
              {/* Stream Sources */}
              <div>
                <div className="flex items-center justify-between gap-3 mb-3">
                  <div>
                    <h3 className="text-sm font-display font-semibold text-neutral-900 dark:text-neutral-100">
                      Available Stream Sources ({channel.streams.length})
                    </h3>
                    <p className="text-xs text-neutral-500 dark:text-neutral-400">
                      Select the primary public stream included in exported M3U playlists
                    </p>
                  </div>
                  <button
                    onClick={handleFindAltStreams}
                    disabled={searchingStreams}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-neutral-200 dark:border-[#2D333B] text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-[#232830] whitespace-nowrap"
                  >
                    <Tv className="w-3.5 h-3.5" />
                    <span>{searchingStreams ? 'Searching…' : 'Find Replacement Streams'}</span>
                  </button>
                </div>

                <div className="space-y-2.5">
                  {channel.streams.map((stream) => {
                    const isSelected = stream.id === channel.selectedStreamId;
                    return (
                      <div
                        key={stream.id}
                        className={`p-4 rounded-xl border transition-colors ${
                          isSelected
                            ? 'border-emerald-500 bg-emerald-500/6 dark:bg-emerald-500/8'
                            : 'border-neutral-200 dark:border-[#242930] bg-white dark:bg-[#171A1D]'
                        }`}
                      >
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <input
                                type="radio"
                                name="selected-stream"
                                checked={isSelected}
                                onChange={() => selectChannelStream(channel.id, stream.id)}
                                className="accent-emerald-600 cursor-pointer"
                              />
                              <span className="text-sm font-medium text-neutral-900 dark:text-neutral-100">
                                {stream.label}
                              </span>
                            </div>
                            <p className="mt-1 text-xs font-mono text-neutral-500 dark:text-neutral-400 break-all pl-5">
                              {stream.url}
                            </p>
                            <div className="mt-2 pl-5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                              <StreamStatusIndicator status={stream.status} />
                              <ReliabilityIndicator score={stream.reliabilityScore} />
                              <span className="text-neutral-400 font-mono tabular-nums">
                                {stream.format} · {stream.resolution} · {stream.codec}
                              </span>
                              {stream.latencyMs && (
                                <span className="text-neutral-400 font-mono tabular-nums">
                                  {stream.latencyMs}ms
                                </span>
                              )}
                              {stream.lastCheckedAt && (
                                <span className="text-neutral-400">
                                  Checked {formatRelativeTime(stream.lastCheckedAt)}
                                </span>
                              )}
                            </div>
                          </div>

                          <button
                            onClick={() => handleTestStream(stream.id)}
                            disabled={testingStreamId === stream.id}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-neutral-200 dark:border-[#2D333B] text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-[#232830] whitespace-nowrap"
                          >
                            <RefreshCw
                              className={`w-3.5 h-3.5 ${testingStreamId === stream.id ? 'animate-spin' : ''}`}
                            />
                            <span>Test</span>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Verified EPG Providers */}
              <div className="pt-4 border-t border-neutral-200 dark:border-[#242930]">
                <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
                  <div>
                    <h3 className="text-sm font-display font-semibold text-neutral-900 dark:text-neutral-100">
                      Available EPG Providers ({channel.epgProviders.length})
                    </h3>
                    <p className="text-xs text-neutral-500 dark:text-neutral-400">
                      Choose the preferred verified XMLTV schedule adapter or open Smart EPG Matching to compare feeds
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => openSmartEpgMatcher({ channelId: channel.id })}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-emerald-600/12 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-600/20 whitespace-nowrap"
                    >
                      <SlidersHorizontal className="w-3.5 h-3.5" />
                      <span>Open Smart Matcher</span>
                    </button>
                    <button
                      onClick={handleFindAltEpg}
                      disabled={searchingEpg}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-neutral-200 dark:border-[#2D333B] text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-[#232830] whitespace-nowrap"
                    >
                      <Search className="w-3.5 h-3.5" />
                      <span>{searchingEpg ? 'Searching…' : 'Discover Providers'}</span>
                    </button>
                  </div>
                </div>

                {channel.epgProviders.length === 0 ? (
                  <div className="p-6 rounded-xl border border-neutral-200 dark:border-[#242930] text-center text-xs text-neutral-500">
                    No EPG providers currently matched for this channel.
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {channel.epgProviders.map((prov) => {
                      const isSelected = prov.providerId === channel.selectedEpgProviderId;
                      return (
                        <div
                          key={prov.providerId}
                          className={`p-4 rounded-xl border transition-colors ${
                            isSelected
                              ? 'border-emerald-500 bg-emerald-500/6 dark:bg-emerald-500/8'
                              : 'border-neutral-200 dark:border-[#242930] bg-white dark:bg-[#171A1D]'
                          }`}
                        >
                          <div className="flex items-start justify-between gap-3">
                            <div>
                              <label className="flex items-center gap-2 cursor-pointer">
                                <input
                                  type="radio"
                                  name="selected-epg"
                                  checked={isSelected}
                                  onChange={() => selectChannelEpgProvider(channel.id, prov.providerId)}
                                  className="accent-emerald-600 cursor-pointer"
                                />
                                <span className="text-sm font-medium text-neutral-900 dark:text-neutral-100">
                                  {prov.providerName}
                                </span>
                                <span className="text-xs font-mono text-neutral-500">
                                  · {prov.xmltvId}
                                </span>
                              </label>
                              <div className="mt-1.5 pl-5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-neutral-500 dark:text-neutral-400">
                                <span className="inline-flex items-center gap-1 font-mono tabular-nums">
                                  <Clock className="w-3 h-3" />
                                  {prov.coverageHours}h horizon
                                </span>
                                <span className="font-mono tabular-nums">
                                  Match: {prov.matchConfidence}%
                                </span>
                                <span>{prov.timezone}</span>
                              </div>
                              {prov.issueNote && (
                                <p className="mt-1.5 pl-5 text-xs text-amber-600 dark:text-amber-400">
                                  Note: {prov.issueNote}
                                </p>
                              )}
                            </div>
                            <span
                              className={`text-xs font-medium capitalize shrink-0 ${
                                prov.status === 'verified'
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-amber-600 dark:text-amber-400'
                              }`}
                            >
                              {prov.status}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
