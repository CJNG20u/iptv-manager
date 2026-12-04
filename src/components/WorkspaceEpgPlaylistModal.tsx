import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Globe,
  ListPlus,
  Loader2,
  RefreshCw,
  Search,
  Tv,
  X,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { apiClient } from '../services/apiClient';
import {
  mergeSelection,
  pageSelectionCount,
  previewIsAddable,
  previewWarnings,
  removeSelection,
  toggleSelection,
} from '../services/workspaceEpg';
import {
  ALL_CATEGORIES,
  type VerifiedAdditionPreview,
  type VerifiedAdditionResult,
  type WorkspaceEpgChannel,
  type WorkspaceEpgPage,
} from '../types/iptv';
import { ChannelLogo, EpgStatusIndicator, StreamStatusIndicator } from './ChannelVisuals';

const PAGE_SIZE = 50;
const CONTROL =
  'rounded-lg border border-neutral-200 dark:border-[#2D333B] bg-white dark:bg-[#171A1D] px-3 py-2 text-xs text-neutral-700 dark:text-neutral-200 disabled:opacity-50';

interface Props {
  open: boolean;
  onClose: () => void;
  metricCount: number;
}

export const WorkspaceEpgPlaylistModal: React.FC<Props> = ({ open, onClose, metricCount }) => {
  const {
    countries,
    workspaceChannels,
    catalogCategories,
    playlists,
    jobs,
    addVerifiedChannelsToPlaylist,
  } = useApp();

  const [query, setQuery] = useState('');
  const [countryCodes, setCountryCodes] = useState<string[]>([]);
  const [category, setCategory] = useState('All');
  const [streamStatus, setStreamStatus] = useState('All');
  const [page, setPage] = useState(0);
  const [rows, setRows] = useState<WorkspaceEpgPage | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [reloadToken, setReloadToken] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [selectingAll, setSelectingAll] = useState(false);
  const [destinationId, setDestinationId] = useState('');
  const [preview, setPreview] = useState<{ ids: string[]; value: VerifiedAdditionPreview } | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState('');
  const [acknowledged, setAcknowledged] = useState(false);
  const [adding, setAdding] = useState(false);
  const [publishResult, setPublishResult] = useState<VerifiedAdditionResult | null>(null);

  const listRef = useRef<HTMLDivElement | null>(null);
  const activePageRef = useRef(page);
  activePageRef.current = page;

  const countriesKey = countryCodes.join(',');
  const categories = useMemo(
    () => Array.from(new Set([...ALL_CATEGORIES, ...catalogCategories])).sort(),
    [catalogCategories],
  );
  const countryOptions = useMemo(() => {
    const byCode = new Map(countries.map(country => [country.code, country]));
    for (const channel of workspaceChannels) {
      if (channel.countryCode && !byCode.has(channel.countryCode)) {
        byCode.set(channel.countryCode, {
          code: channel.countryCode,
          name: channel.countryName || channel.countryCode,
          flag: channel.countryFlag,
          region: 'Americas',
          defaultTimezone: 'UTC',
        });
      }
    }
    return [...byCode.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [countries, workspaceChannels]);
  const selectedIds = useMemo(() => Array.from(selected), [selected]);
  const selectionKey = selectedIds.sort().join('\u0000');

  const destination = playlists.find(playlist => playlist.id === destinationId) ?? null;

  useEffect(() => {
    if (!open) return;
    if (!destinationId && playlists[0]) setDestinationId(playlists[0].id);
    if (destinationId && !playlists.some(playlist => playlist.id === destinationId)) {
      setDestinationId(playlists[0]?.id ?? '');
    }
  }, [open, playlists, destinationId]);

  useEffect(() => {
    if (!open) return;
    let controller: AbortController | null = null;
    const timer = window.setTimeout(() => {
      controller = new AbortController();
      setLoading(true);
      setError('');
      apiClient.workspaceEpgChannels({
        q: query,
        countries: countryCodes,
        category,
        streamStatus,
      }, page, controller.signal).then(result => {
        if (controller?.signal.aborted) return;
        setRows(result);
        setLoading(false);
      }).catch(reason => {
        if (controller?.signal.aborted) return;
        setError(reason instanceof Error ? reason.message : String(reason));
        setLoading(false);
      });
    }, 220);
    return () => {
      window.clearTimeout(timer);
      controller?.abort();
    };
    // countryCodes is represented by countriesKey so array identity does not refetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, query, countriesKey, category, streamStatus, page, reloadToken]);

  useEffect(() => {
    if (!open || !destinationId || selectedIds.length === 0) {
      setPreview(null);
      setPreviewLoading(false);
      setPreviewError('');
      return;
    }
    const ids = [...selectedIds].sort();
    let controller: AbortController | null = null;
    setPreview(null);
    setAcknowledged(false);
    const timer = window.setTimeout(() => {
      controller = new AbortController();
      setPreviewLoading(true);
      setPreviewError('');
      apiClient.previewVerifiedAdditions(destinationId, ids, controller.signal).then(value => {
        if (controller?.signal.aborted) return;
        setPreview({ ids, value });
        setPreviewLoading(false);
      }).catch(reason => {
        if (controller?.signal.aborted) return;
        setPreview(null);
        setPreviewError(reason instanceof Error ? reason.message : String(reason));
        setPreviewLoading(false);
      });
    }, 260);
    return () => {
      window.clearTimeout(timer);
      controller?.abort();
    };
  }, [open, destinationId, selectionKey, reloadToken]);

  const pageIds = rows?.channels.map(channel => channel.id) ?? [];
  const selectedOnPage = pageSelectionCount(selected, pageIds);
  const allOnPageSelected = pageIds.length > 0 && selectedOnPage === pageIds.length;
  const previewKey = preview?.ids.join('\u0000') ?? '';
  const currentPreview = preview && previewKey === selectionKey ? preview : null;
  const warnings = previewWarnings(currentPreview?.value ?? null);
  const canAdd = Boolean(
    currentPreview && previewIsAddable(currentPreview.value) && destination && !adding &&
    (warnings.length === 0 || acknowledged),
  );

  const close = () => {
    setPublishResult(null);
    onClose();
  };

  const changeQuery = (value: string) => {
    setQuery(value);
    setPage(0);
  };
  const toggleCountry = (code: string) => {
    setCountryCodes(previous => previous.includes(code)
      ? previous.filter(value => value !== code)
      : [...previous, code]);
    setPage(0);
  };
  const goToPage = (next: number) => {
    setPage(Math.max(0, next));
    listRef.current?.scrollTo({ top: 0 });
  };
  const selectCurrentPage = () => {
    setSelected(previous => allOnPageSelected ? removeSelection(previous, pageIds) : mergeSelection(previous, pageIds));
  };
  const selectAllMatching = async () => {
    setSelectingAll(true);
    try {
      const result = await apiClient.workspaceEpgIds({
        q: query,
        countries: countryCodes,
        category,
        streamStatus,
      });
      setSelected(previous => mergeSelection(previous, result.ids));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setSelectingAll(false);
    }
  };
  const confirmAdd = async () => {
    if (!canAdd || !currentPreview || !destination) return;
    setAdding(true);
    const result = await addVerifiedChannelsToPlaylist(
      destination.id, currentPreview.ids, currentPreview.value, { organization: 'country_category' });
    setAdding(false);
    if (!result) {
      setPreview(null);
      setReloadToken(previous => previous + 1);
      return;
    }
    setPublishResult(result);
    setSelected(new Set());
    setPreview(null);
    setAcknowledged(false);
    setReloadToken(previous => previous + 1);
  };

  const publicationJobs = publishResult?.jobs.map(job =>
    jobs.find(current => current.id === job.id) ?? job) ?? [];

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-3 sm:p-6"
      role="dialog" aria-modal="true" aria-labelledby="workspace-epg-title">
      <div className="w-full max-w-6xl h-[92vh] rounded-xl bg-white dark:bg-[#171A1D] border border-neutral-200 dark:border-[#272C33] shadow-xl flex flex-col overflow-hidden">
        <header className="px-5 py-4 border-b border-neutral-200 dark:border-[#242930] flex items-start justify-between gap-4 shrink-0">
          <div>
            <h2 id="workspace-epg-title" className="text-lg font-display font-semibold text-neutral-900 dark:text-neutral-100">
              Verified EPG Channels
            </h2>
            <p className="mt-0.5 text-xs text-neutral-500 dark:text-neutral-400">
              Same live verification as the Workspace Overview card · {metricCount.toLocaleString()} channels with EPG · all countries
            </p>
          </div>
          <button onClick={close} className="p-1.5 rounded-lg text-neutral-500 hover:bg-neutral-100 dark:hover:bg-[#232830]"
            aria-label="Close verified EPG channels">
            <X className="w-4 h-4" />
          </button>
        </header>

        <div className="px-5 py-3 border-b border-neutral-200 dark:border-[#242930] flex flex-wrap items-center gap-2 shrink-0">
          <label className="relative flex-1 min-w-52">
            <Search className="w-3.5 h-3.5 absolute left-3 top-2.5 text-neutral-400" />
            <input value={query} onChange={event => changeQuery(event.target.value)}
              placeholder="Search by channel name"
              className="w-full rounded-lg border border-neutral-200 dark:border-[#2D333B] bg-white dark:bg-[#111315] pl-8 pr-3 py-2 text-xs" />
          </label>

          <details className="relative">
            <summary className={`${CONTROL} inline-flex cursor-pointer list-none items-center gap-1.5`}>
              <Globe className="w-3.5 h-3.5" />
              {countryCodes.length ? `${countryCodes.length} countries` : 'All countries'}
            </summary>
            <div className="absolute z-20 mt-1 w-64 max-h-72 overflow-y-auto rounded-lg border border-neutral-200 dark:border-[#2D333B] bg-white dark:bg-[#171A1D] p-2 shadow-xl">
              <button className="w-full rounded px-2 py-1.5 text-left text-xs font-medium text-emerald-700 dark:text-emerald-400 hover:bg-neutral-100 dark:hover:bg-[#232830]"
                onClick={() => { setCountryCodes([]); setPage(0); }}>
                All countries
              </button>
              {countryOptions.map(country => (
                <label key={country.code} className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-xs hover:bg-neutral-100 dark:hover:bg-[#232830]">
                  <input type="checkbox" checked={countryCodes.includes(country.code)}
                    onChange={() => toggleCountry(country.code)} />
                  <span>{country.flag} {country.name}</span>
                </label>
              ))}
              {countryOptions.length === 0 && <p className="px-2 py-2 text-xs text-neutral-500">Country data is loading…</p>}
            </div>
          </details>

          <select value={category} onChange={event => { setCategory(event.target.value); setPage(0); }}
            className={CONTROL} aria-label="Filter verified EPG channels by category">
            <option value="All">All categories</option>
            {categories.map(value => <option key={value} value={value}>{value}</option>)}
          </select>

          <select value={streamStatus} onChange={event => { setStreamStatus(event.target.value); setPage(0); }}
            className={CONTROL} aria-label="Filter verified EPG channels by stream health">
            <option value="All">All stream health</option>
            <option value="verified">Verified streams</option>
            <option value="unavailable">Unavailable / failed streams</option>
            <option value="untested">Untested streams</option>
            <option value="unverified">Not verified</option>
          </select>

          <div className="ml-auto flex flex-wrap items-center gap-1.5">
            <button className={CONTROL} onClick={selectCurrentPage} disabled={!pageIds.length}>
              {allOnPageSelected ? 'Clear Current Page' : 'Select Current Page'}
            </button>
            <button className={CONTROL} onClick={() => void selectAllMatching()} disabled={selectingAll || !rows?.total}>
              {selectingAll ? 'Selecting…' : 'Select All Matching Results'}
            </button>
            <button className={CONTROL} onClick={() => setSelected(new Set())} disabled={!selected.size}>
              Clear Selection
            </button>
          </div>
        </div>

        <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_330px]">
          <div className="flex min-h-0 flex-col">
            <div className="px-5 py-2 border-b border-neutral-200 dark:border-[#242930] flex items-center justify-between gap-3 text-xs text-neutral-500 dark:text-neutral-400 shrink-0">
              <span>
                {rows ? `${rows.total.toLocaleString()} verified EPG channels match` : 'Loading verified EPG channels…'}
                {selected.size > 0 && <strong className="ml-2 text-emerald-600 dark:text-emerald-400">{selected.size.toLocaleString()} selected</strong>}
              </span>
              <span className="font-mono tabular-nums">{selectedOnPage}/{pageIds.length} on page</span>
            </div>

            <div ref={listRef} className="flex-1 overflow-auto">
              {error && (
                <div className="m-4 rounded-lg border border-rose-500/30 bg-rose-500/5 p-3 text-xs text-rose-700 dark:text-rose-300">
                  {error}
                  <button className="ml-2 underline" onClick={() => setReloadToken(previous => previous + 1)}>Retry</button>
                </div>
              )}
              {!error && loading && !rows && (
                <div className="p-10 text-center text-sm text-neutral-500">
                  <Loader2 className="w-5 h-5 animate-spin mx-auto mb-2" /> Loading verified EPG channels…
                </div>
              )}
              {!error && !loading && rows?.channels.length === 0 && (
                <div className="p-10 text-center">
                  <Tv className="w-7 h-7 mx-auto text-neutral-400" />
                  <p className="mt-2 text-sm font-medium text-neutral-700 dark:text-neutral-300">No verified EPG channels match these filters.</p>
                  <p className="mt-1 text-xs text-neutral-500">Clear a filter or wait for a new EPG verification to finish.</p>
                </div>
              )}
              {rows && rows.channels.length > 0 && (
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 z-10 bg-neutral-50 dark:bg-[#14171A] text-neutral-500 dark:text-neutral-400">
                    <tr>
                      {['', 'Channel', 'Country', 'Category', 'EPG status', 'Provider', 'Stream health', 'Playlists'].map(label => (
                        <th key={label || 'select'} className="px-3 py-2 font-medium whitespace-nowrap">{label}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-neutral-200 dark:divide-[#242930]">
                    {rows.channels.map(channel => (
                      <EpgRow key={channel.id} channel={channel} checked={selected.has(channel.id)}
                        onToggle={() => setSelected(previous => toggleSelection(previous, channel.id))}
                        destinationId={destinationId} />
                    ))}
                  </tbody>
                </table>
              )}
              {loading && rows && (
                <div className="pointer-events-none sticky bottom-0 flex justify-center bg-gradient-to-t from-white dark:from-[#171A1D] py-2">
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-white dark:bg-[#171A1D] border border-neutral-200 dark:border-[#2D333B] px-3 py-1 text-xs text-neutral-500">
                    <Loader2 className="w-3 h-3 animate-spin" /> Updating results
                  </span>
                </div>
              )}
            </div>

            <div className="px-5 py-2.5 border-t border-neutral-200 dark:border-[#242930] flex items-center justify-between gap-2 shrink-0">
              <button className={CONTROL} onClick={() => goToPage(page - 1)} disabled={page <= 0 || loading}>
                <ChevronLeft className="inline w-3.5 h-3.5" /> Previous
              </button>
              <span className="text-xs text-neutral-500 dark:text-neutral-400 font-mono tabular-nums">
                Page {page + 1} of {Math.max(1, rows?.pages ?? 1)}
              </span>
              <button className={CONTROL} onClick={() => goToPage(page + 1)} disabled={!rows?.more || loading}>
                Next <ChevronRight className="inline w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <aside className="border-t lg:border-t-0 lg:border-l border-neutral-200 dark:border-[#242930] overflow-y-auto p-4 space-y-4">
            {publishResult ? (
              <PublishPanel result={publishResult} jobs={publicationJobs} onDone={close} />
            ) : (
              <>
                <div>
                  <h3 className="text-sm font-display font-semibold text-neutral-900 dark:text-neutral-100">Add to existing playlist</h3>
                  <p className="mt-0.5 text-xs text-neutral-500 dark:text-neutral-400">
                    Duplicate feeds are skipped. Existing order, folders, overrides and published IDs are preserved.
                  </p>
                </div>
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-neutral-700 dark:text-neutral-300">Destination playlist</span>
                  <select value={destinationId} onChange={event => setDestinationId(event.target.value)}
                    className={`${CONTROL} w-full`} disabled={playlists.length === 0}>
                    <option value="">Choose a playlist</option>
                    {playlists.map(playlist => (
                      <option key={playlist.id} value={playlist.id}>{playlist.name} ({playlist.items.length})</option>
                    ))}
                  </select>
                </label>

                <div className="rounded-lg border border-neutral-200 dark:border-[#2D333B] bg-neutral-50 dark:bg-[#14171A] p-3 space-y-2 text-xs">
                  <p className="flex justify-between"><span className="text-neutral-500">Selected channels</span><strong className="font-mono tabular-nums">{selected.size}</strong></p>
                  {previewLoading && <p className="flex items-center gap-1.5 text-neutral-500"><Loader2 className="w-3 h-3 animate-spin" /> Calculating exact additions…</p>}
                  {previewError && <p className="text-rose-600 dark:text-rose-400">{previewError}</p>}
                  {currentPreview && !previewLoading && (
                    <>
                      <p className="flex justify-between"><span className="text-neutral-500">Already in destination</span><span className="font-mono tabular-nums">{currentPreview.value.existing}</span></p>
                      <p className="flex justify-between"><span className="text-neutral-500">New channels to add</span><strong className="font-mono tabular-nums text-emerald-600 dark:text-emerald-400">{currentPreview.value.newCount}</strong></p>
                      <p className="flex justify-between"><span className="text-neutral-500">New with verified streams</span><span className="font-mono tabular-nums">{currentPreview.value.workingNew}</span></p>
                      <p className="flex justify-between"><span className="text-neutral-500">New unavailable / untested</span><span className="font-mono tabular-nums">{currentPreview.value.unavailableNew + currentPreview.value.untestedNew + currentPreview.value.unverifiedNew}</span></p>
                      {currentPreview.value.repeated > 0 && (
                        <p className="flex justify-between"><span className="text-neutral-500">Repeated selections skipped</span><span className="font-mono tabular-nums">{currentPreview.value.repeated}</span></p>
                      )}
                      <div className="border-t border-neutral-200 dark:border-[#2D333B] pt-2 flex justify-between">
                        <span className="text-neutral-500">Expected final playlist count</span>
                        <strong className="font-mono tabular-nums">{currentPreview.value.finalCount}</strong>
                      </div>
                    </>
                  )}
                  {!previewLoading && !currentPreview && !previewError && (
                    <p className="text-neutral-500">Select channels and a destination to review the exact additions.</p>
                  )}
                </div>

                {warnings.length > 0 && (
                  <div className="rounded-lg border border-amber-500/30 bg-amber-500/8 p-3 text-xs text-amber-800 dark:text-amber-300 space-y-1.5">
                    <p className="flex items-center gap-1.5 font-semibold"><AlertTriangle className="w-3.5 h-3.5" /> Stream warning</p>
                    {warnings.map(warning => <p key={warning}>{warning}</p>)}
                    <label className="flex items-start gap-2 pt-1 font-medium cursor-pointer">
                      <input type="checkbox" checked={acknowledged} onChange={event => setAcknowledged(event.target.checked)}
                        className="mt-0.5" />
                      <span>Add them anyway. I understand these streams may not play.</span>
                    </label>
                  </div>
                )}

                {currentPreview && currentPreview.value.newCount === 0 && !previewLoading && (
                  <p className="flex items-center gap-1.5 text-xs text-neutral-500">
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
                    Every selected feed is already in this playlist.
                  </p>
                )}

                <button onClick={() => void confirmAdd()} disabled={!canAdd}
                  className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-40">
                  {adding ? <Loader2 className="w-4 h-4 animate-spin" /> : <ListPlus className="w-4 h-4" />}
                  {adding ? 'Adding channels…' : currentPreview && currentPreview.value.newCount > 0
                    ? `Add ${currentPreview.value.newCount} & Publish`
                    : 'Add channels'}
                </button>
                <p className="text-[11px] leading-relaxed text-neutral-500 dark:text-neutral-400">
                  Deployed playlists publish the updated M3U and XMLTV at the same permanent URLs. A failed publish keeps the last working release.
                </p>
              </>
            )}
          </aside>
        </div>
      </div>
    </div>
  );
};

const EpgRow: React.FC<{
  channel: WorkspaceEpgChannel;
  checked: boolean;
  onToggle: () => void;
  destinationId: string;
}> = ({ channel, checked, onToggle, destinationId }) => {
  const provider = channel.epgProviders?.[0]?.providerName || channel.selectedEpgProviderId || '—';
  const membership = channel.playlistIds ?? [];
  return (
    <tr className={checked ? 'bg-emerald-500/5' : 'hover:bg-neutral-50 dark:hover:bg-[#1B1F24]'}>
      <td className="px-3 py-2 align-middle">
        <input type="checkbox" checked={checked} onChange={onToggle}
          aria-label={`Select ${channel.name}`} />
      </td>
      <td className="px-3 py-2">
        <div className="flex items-center gap-2.5 min-w-52">
          <ChannelLogo logoText={channel.logoText} url={channel.logoUrl} accent={channel.logoAccent}
            bg={channel.logoBg} size="sm" />
          <div className="min-w-0">
            <p className="font-medium text-neutral-900 dark:text-neutral-100 truncate">{channel.name}</p>
            <p className="font-mono text-[11px] text-neutral-500 truncate">{channel.id}</p>
          </div>
        </div>
      </td>
      <td className="px-3 py-2 whitespace-nowrap">{channel.countryFlag} {channel.countryName}</td>
      <td className="px-3 py-2 whitespace-nowrap">{channel.category}</td>
      <td className="px-3 py-2 whitespace-nowrap"><EpgStatusIndicator status={channel.epgStatus} classification={channel.epgClassification} compact /></td>
      <td className="px-3 py-2 whitespace-nowrap max-w-40 truncate" title={provider}>{provider}</td>
      <td className="px-3 py-2 whitespace-nowrap"><StreamStatusIndicator status={channel.streamStatus} compact /></td>
      <td className="px-3 py-2 whitespace-nowrap text-neutral-500">
        {membership.length === 0 ? 'Not in a playlist' : (
          <span className={membership.includes(destinationId) ? 'text-amber-600 dark:text-amber-400 font-medium' : ''}>
            {membership.includes(destinationId) ? 'In destination' : `${membership.length} playlist${membership.length === 1 ? '' : 's'}`}
          </span>
        )}
      </td>
    </tr>
  );
};

const PublishPanel: React.FC<{
  result: VerifiedAdditionResult;
  jobs: VerifiedAdditionResult['jobs'];
  onDone: () => void;
}> = ({ result, jobs, onDone }) => {
  const publishing = jobs.some(job => job.status === 'queued' || job.status === 'running');
  const failed = jobs.some(job => job.status === 'failed');
  return (
    <>
      <div className="flex items-center gap-2">
        {failed ? <AlertTriangle className="w-5 h-5 text-rose-500" /> :
          publishing ? <RefreshCw className="w-5 h-5 text-emerald-500 animate-spin" /> :
          <CheckCircle2 className="w-5 h-5 text-emerald-500" />}
        <h3 className="text-sm font-display font-semibold text-neutral-900 dark:text-neutral-100">
          {failed ? 'Additions saved; publishing needs attention'
            : publishing ? 'Publishing updated playlist…' : 'Playlist updated'}
        </h3>
      </div>
      <div className="rounded-lg border border-neutral-200 dark:border-[#2D333B] bg-neutral-50 dark:bg-[#14171A] p-3 text-xs space-y-2">
        <p className="flex justify-between"><span className="text-neutral-500">Channels added</span><strong className="font-mono tabular-nums">{result.added}</strong></p>
        <p className="flex justify-between"><span className="text-neutral-500">Final playlist count</span><strong className="font-mono tabular-nums">{result.playlist.items.length}</strong></p>
        <p className="flex justify-between"><span className="text-neutral-500">Permanent URLs</span><span>Preserved</span></p>
      </div>
      {jobs.length === 0 ? (
        <p className="text-xs text-neutral-500 dark:text-neutral-400">
          This playlist is not deployed yet. Deploy it when you are ready to publish M3U and XMLTV files.
        </p>
      ) : (
        <div className="space-y-2">
          {jobs.map(job => (
            <div key={job.id} className="rounded-lg border border-neutral-200 dark:border-[#2D333B] p-3 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-neutral-800 dark:text-neutral-200">{job.title}</span>
                <span className="font-mono tabular-nums capitalize text-neutral-500">{job.status}</span>
              </div>
              <p className="mt-0.5 text-neutral-500 dark:text-neutral-400 line-clamp-2">{job.detail}</p>
              <div className="mt-2 h-1.5 w-full rounded-full bg-neutral-200 dark:bg-[#272C33] overflow-hidden">
                <div className={`h-full ${job.status === 'failed' ? 'bg-rose-500' : 'bg-emerald-500'}`}
                  style={{ width: `${job.progress}%` }} />
              </div>
            </div>
          ))}
          <p className="text-[11px] text-neutral-500 dark:text-neutral-400">
            {failed
              ? 'The previously published M3U and XMLTV release is still available. Check Activity Logs and retry the publish.'
              : 'Progress continues in the background. The deployment keeps its access token, settings and permanent URLs.'}
          </p>
        </div>
      )}
      <button onClick={onDone}
        className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-neutral-900 dark:bg-neutral-100 px-4 py-2.5 text-sm font-semibold text-white dark:text-neutral-900">
        <Check className="w-4 h-4" /> Done
      </button>
    </>
  );
};
