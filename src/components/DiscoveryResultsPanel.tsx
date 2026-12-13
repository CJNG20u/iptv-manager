import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Filter,
  ListPlus,
  Pause,
  Play,
  RefreshCw,
  XCircle,
} from 'lucide-react';
import { reconcileRows } from '../services/liveRefresh';
import { useLiveRefresh } from '../services/useLiveRefresh';
import { usePreference } from '../services/preferences';
import { useApp } from '../context/AppContext';
import { ReliabilityIndicator } from './ChannelVisuals';
import {
  BackgroundJob,
  DiscoveryResult,
  DiscoverySummary,
} from '../types/iptv';

interface Props {
  discovery: DiscoverySummary | null;
  jobs: BackgroundJob[];
  onLoaded: (runId: string) => void;
  onSelectAll: (ids: string[]) => void;
  onAddToPlaylist: (ids: string[]) => void;
}

type ResultFilter = 'all' | 'working' | 'verified_epg' | 'verified_stream' | 'failed' | 'missing' | 'potential' | 'untested';

const FILTER_LABELS: Record<ResultFilter, string> = {
  all: 'All results',
  working: 'Working Channels with EPG',
  verified_epg: 'Verified EPG',
  verified_stream: 'Verified streams',
  failed: 'Failed streams',
  missing: 'Missing EPG',
  potential: 'Potential EPG',
  untested: 'Untested',
};

function formatDuration(ms?: number | null): string {
  if (!ms || ms <= 0) return '—';
  const totalSeconds = Math.round(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}

export const DiscoveryResultsPanel: React.FC<Props> = ({
  discovery,
  jobs,
  onLoaded,
  onSelectAll,
  onAddToPlaylist,
}) => {
  const { pauseDiscovery, resumeDiscovery, fetchDiscoveryResults, cancelJob, pushToast } = useApp();
  const [filter, setFilter] = usePreference<ResultFilter>('discover:result-filter', 'working');
  const [position, setPosition] = usePreference('discover:result-page', { runId: '', filter: '', page: 0 }, true);
  const [snapshot, setSnapshot] = useState<{
    key: string; results: DiscoveryResult[]; total: number; page: number; filter: ResultFilter;
  } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const bulkRequest = useRef<AbortController | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const runId = discovery?.runId;
  const page = position.runId === runId && position.filter === filter ? position.page : 0;
  const setPage = (nextPage: number) => setPosition({ runId: runId ?? '', filter, page: nextPage });
  const activeJob = jobs.find(job => job.id === discovery?.jobId);
  const key = runId ? JSON.stringify([runId, filter, page]) : null;

  useEffect(() => {
    if (runId && (position.runId !== runId || position.filter !== filter)) {
      setPosition({ runId, filter, page: 0 });
    }
  }, [runId, filter, position.runId, position.filter, setPosition]);

  // Completed checkpoints append feed results. Refresh a filtered page when its count grows.
  const resultRevision = discovery && {
    all: discovery.processed,
    working: discovery.bothVerified,
    verified_epg: discovery.verifiedEpg,
    verified_stream: discovery.workingStreams,
    failed: discovery.failedStreams,
    missing: discovery.missingEpg,
    potential: discovery.potentialEpg,
    untested: discovery.processed,
  }[filter];
  useLiveRefresh(key, String(resultRevision ?? 0), 0,
    async (requestKey, signal) => {
      const [run, resultFilter, resultPage] = JSON.parse(requestKey) as [string, ResultFilter, number];
      return {
        ...await fetchDiscoveryResults(run, resultFilter, resultPage, 100, false, signal),
        key: requestKey, page: resultPage, filter: resultFilter,
      };
    },
    value => {
      const lastPage = Math.max(0, Math.ceil(value.total / 100) - 1);
      if (value.page > lastPage) {
        setPage(lastPage);
        return;
      }
      onLoaded(value.runId);
      setError('');
      setSnapshot(previous => {
        const results = reconcileRows(previous?.results ?? [], value.results);
        return previous?.key === value.key && previous.results === results && previous.total === value.total
          ? previous : { ...value, results };
      });
    },
    failure => setError(failure instanceof Error ? failure.message : String(failure)),
  );

  useLayoutEffect(() => {
    setBusy(false);
    return () => {
      bulkRequest.current?.abort();
      bulkRequest.current = null;
    };
  }, [key]);

  const toggle = useCallback((id: string) => {
    setSelected(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  if (!discovery?.runId) return null;

  const results = snapshot?.results ?? [];
  const totalResults = snapshot?.total ?? 0;
  const loading = !snapshot && !error;
  const changingView = snapshot?.key !== key;
  const displayedPage = snapshot?.page ?? page;

  const applyToFiltered = async (action: 'select' | 'add') => {
    if (bulkRequest.current || !runId) return;
    const controller = new AbortController();
    bulkRequest.current = controller;
    setBusy(true);
    try {
      const response = await fetchDiscoveryResults(runId, filter, 0, 50, true, controller.signal);
      if (controller.signal.aborted) return;
      const ids = response.results.map(result => result.id);
      if (action === 'add') {
        onAddToPlaylist(ids);
      } else {
        setSelected(new Set(ids));
        onSelectAll(ids);
        pushToast(`Selected ${ids.length} ${FILTER_LABELS[filter]}`, 'success');
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        pushToast(action === 'add' ? 'Could not add results' : 'Could not select results',
          'error', error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (bulkRequest.current === controller) {
        bulkRequest.current = null;
        setBusy(false);
      }
    }
  };

  const pageCount = Math.ceil(totalResults / 100);

  return (
    <section className="premium-card border border-neutral-200 dark:border-[#242930] overflow-hidden">
      <div className="px-5 py-4 border-b border-neutral-200 dark:border-[#242930] flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-sm font-display font-semibold text-neutral-900 dark:text-neutral-100">
            Discovery results
          </h2>
          <p className="mt-0.5 text-xs text-neutral-500 dark:text-neutral-400"
            title="Stream and EPG status are recorded at each feed’s last check.">
            {discovery.title} · {discovery.state ?? 'idle'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {discovery.state === 'active' && (
            <>
              <button
                type="button"
                onClick={() => pauseDiscovery(discovery.runId)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-neutral-200 dark:border-[#2D333B] text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-[#232830]"
              >
                <Pause className="w-3.5 h-3.5" />
                <span>Pause</span>
              </button>
              {activeJob?.id && (
                <button
                  type="button"
                  onClick={() => cancelJob(activeJob.id)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-rose-200 dark:border-rose-500/30 text-rose-600 dark:text-rose-400 hover:bg-rose-500/10"
                >
                  <XCircle className="w-3.5 h-3.5" />
                  <span>Cancel</span>
                </button>
              )}
            </>
          )}
          {discovery.state === 'paused' && (
            <button
              type="button"
              onClick={() => resumeDiscovery(discovery.runId)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-emerald-200 dark:border-emerald-500/30 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/10"
            >
              <Play className="w-3.5 h-3.5" />
              <span>Resume</span>
            </button>
          )}
        </div>
      </div>

      <div className="px-5 py-4 grid grid-cols-2 md:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-10 gap-3 text-xs">
        <div>
          <p className="text-neutral-500 dark:text-neutral-400">Eligible</p>
          <p className="mt-1 font-mono tabular-nums text-neutral-900 dark:text-neutral-100">
            {discovery.eligible.toLocaleString()}
          </p>
        </div>
        <div>
          <p className="text-neutral-500 dark:text-neutral-400">Processed</p>
          <p className="mt-1 font-mono tabular-nums text-neutral-900 dark:text-neutral-100">
            {discovery.processed.toLocaleString()}
          </p>
        </div>
        <div>
          <p className="text-neutral-500 dark:text-neutral-400">Working streams</p>
          <p className="mt-1 font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
            {discovery.workingStreams.toLocaleString()}
          </p>
        </div>
        <div>
          <p className="text-neutral-500 dark:text-neutral-400">Verified EPG</p>
          <p className="mt-1 font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
            {discovery.verifiedEpg.toLocaleString()}
          </p>
        </div>
        <div>
          <p className="text-neutral-500 dark:text-neutral-400">Both verified</p>
          <p className="mt-1 font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
            {discovery.bothVerified.toLocaleString()}
          </p>
        </div>
        <div>
          <p className="text-neutral-500 dark:text-neutral-400">Failed streams</p>
          <p className="mt-1 font-mono tabular-nums text-rose-700 dark:text-rose-400">
            {discovery.failedStreams.toLocaleString()}
          </p>
        </div>
        <div>
          <p className="text-neutral-500 dark:text-neutral-400">Potential EPG</p>
          <p className="mt-1 font-mono tabular-nums text-amber-700 dark:text-amber-400">
            {(discovery.potentialEpg ?? 0).toLocaleString()}
          </p>
        </div>
        <div>
          <p className="text-neutral-500 dark:text-neutral-400">Missing EPG</p>
          <p className="mt-1 font-mono tabular-nums text-amber-700 dark:text-amber-400">
            {discovery.missingEpg.toLocaleString()}
          </p>
        </div>
        <div>
          <p className="text-neutral-500 dark:text-neutral-400">Cached reused</p>
          <p className="mt-1 font-mono tabular-nums text-neutral-900 dark:text-neutral-100">
            {discovery.cachedReused.toLocaleString()}
          </p>
        </div>
        <div>
          <p className="text-neutral-500 dark:text-neutral-400">Revalidated</p>
          <p className="mt-1 font-mono tabular-nums text-neutral-900 dark:text-neutral-100">
            {(discovery.revalidatedStreams ?? 0).toLocaleString()}
          </p>
        </div>
        <div>
          <p className="text-neutral-500 dark:text-neutral-400">Alt available</p>
          <p className="mt-1 font-mono tabular-nums text-neutral-900 dark:text-neutral-100">
            {(discovery.failoverAvailable ?? 0).toLocaleString()}
          </p>
        </div>
      </div>

      <div className="px-5 pb-4 flex flex-wrap items-center gap-3 text-xs text-neutral-500 dark:text-neutral-400">
        <span className="inline-flex items-center gap-1.5">
          <Clock className="w-3.5 h-3.5" />
          Elapsed {formatDuration(discovery.elapsedMs)}
        </span>
        <span>·</span>
        <span>
          Remaining {discovery.remaining.toLocaleString()} feeds
        </span>
        <span>·</span>
        <span>
          ETA {formatDuration(discovery.estimatedRemainingMs ?? 0)}
        </span>
        <span>·</span>
        <span>
          Batch {discovery.currentBatch}/{discovery.totalBatches}
        </span>
        {discovery.provider && (
          <>
            <span>·</span>
            <span className="truncate">Provider {discovery.provider}</span>
          </>
        )}
      </div>

      <div className="px-5 pb-4 flex flex-wrap items-center gap-2">
        {(Object.keys(FILTER_LABELS) as ResultFilter[]).map(key => (
          <button
            key={key}
            type="button"
            onClick={() => setFilter(key)}
            className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap ${
              filter === key
                ? 'border-emerald-500 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                : 'border-neutral-200 dark:border-[#2D333B] text-neutral-600 dark:text-neutral-400 hover:bg-neutral-100 dark:hover:bg-[#232830]'
            }`}
          >
            {FILTER_LABELS[key]}
          </button>
        ))}
        <div className="flex-1" />
        <button
          type="button"
          onClick={() => void applyToFiltered('select')}
          disabled={busy || changingView || totalResults === 0}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-neutral-200 dark:border-[#2D333B] text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-[#232830] disabled:opacity-40"
        >
          <Filter className="w-3.5 h-3.5" />
          <span>Select all {FILTER_LABELS[filter]}</span>
        </button>
        <button
          type="button"
          onClick={() => void applyToFiltered('add')}
          disabled={busy || changingView || totalResults === 0}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-40"
        >
          <ListPlus className="w-3.5 h-3.5" />
          <span>Add {FILTER_LABELS[filter]}</span>
        </button>
      </div>

      {loading ? (
        <div className="px-5 py-8 text-center text-xs text-neutral-500 dark:text-neutral-400">
          <RefreshCw className="w-4 h-4 mx-auto animate-spin" />
        </div>
      ) : results.length === 0 ? (
        <div className="px-5 py-8 text-center text-xs text-neutral-500 dark:text-neutral-400">
          {!snapshot && error ? error : `No ${FILTER_LABELS[snapshot?.filter ?? filter]} yet.`}
        </div>
      ) : (
        <ResultRows results={results} selected={selected} toggle={toggle} />
      )}

      {pageCount > 1 && (
        <div className="px-5 py-3 border-t border-neutral-200 dark:border-[#242930] flex items-center justify-between text-xs">
          <button
            type="button"
            disabled={changingView || page === 0}
            onClick={() => setPage(page - 1)}
            className="px-3 py-1.5 rounded-lg border border-neutral-200 dark:border-[#2D333B] text-neutral-600 dark:text-neutral-400 disabled:opacity-40"
          >
            Previous
          </button>
          <span>
            Page {displayedPage + 1} of {pageCount}
          </span>
          <button
            type="button"
            disabled={changingView || (page + 1) * 100 >= totalResults}
            onClick={() => setPage(page + 1)}
            className="px-3 py-1.5 rounded-lg border border-neutral-200 dark:border-[#2D333B] text-neutral-600 dark:text-neutral-400 disabled:opacity-40"
          >
            Next
          </button>
        </div>
      )}
    </section>
  );
};


const ResultRows = React.memo(function ResultRows({ results, selected, toggle }: {
  results: DiscoveryResult[];
  selected: Set<string>;
  toggle: (id: string) => void;
}) {
  return (
    <div className="divide-y divide-neutral-200 dark:divide-[#242930]">
      {results.map(result => {
        const isSelected = selected.has(result.id);
        return (
          <div
            key={result.id}
            className={`px-5 py-3 flex items-center gap-3 ${
              isSelected ? 'bg-emerald-500/5' : 'hover:bg-neutral-50 dark:hover:bg-[#1B1F24]'
            }`}
          >
            <input
              type="checkbox"
              checked={isSelected}
              onChange={() => toggle(result.id)}
              className="w-4 h-4 rounded accent-emerald-600"
            />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <p className="text-sm font-medium text-neutral-900 dark:text-neutral-100 truncate">
                  {result.name}
                </p>
                <span className="text-xs text-neutral-400 dark:text-neutral-500">
                  {result.countryFlag} {result.countryCode}
                </span>
              </div>
              <p className="mt-0.5 text-xs text-neutral-500 dark:text-neutral-400 truncate">
                {result.id} · {result.category}
              </p>
            </div>
            <div className="flex items-center gap-3 text-xs whitespace-nowrap">
              {result.streamVerified ? (
                <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  Stream
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-rose-700 dark:text-rose-400">
                  <AlertTriangle className="w-3.5 h-3.5" />
                  {result.streamStatus}
                </span>
              )}
              {result.epgVerified ? (
                <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  EPG
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-400">
                  <AlertTriangle className="w-3.5 h-3.5" />
                  {result.epgStatus === 'potential' ? 'Potential EPG' : 'No EPG'}
                </span>
              )}
              {result.bothVerified && (
                <span className="text-emerald-700 dark:text-emerald-400">Verified</span>
              )}
              {result.failoverAvailable && (
                <span className="text-sky-700 dark:text-sky-400" title="A verified alternative stream exists">
                  Alt ready
                </span>
              )}
              <ReliabilityIndicator score={result.reliabilityScore} unstable={result.unstable} />
            </div>
          </div>
        );
      })}
    </div>
  );
});
