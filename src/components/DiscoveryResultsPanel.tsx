import React, { useEffect, useMemo, useState } from 'react';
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
import { useApp } from '../context/AppContext';
import {
  BackgroundJob,
  DiscoveryResult,
  DiscoverySummary,
} from '../types/iptv';

interface Props {
  discovery: DiscoverySummary | null;
  jobs: BackgroundJob[];
  onSelectAll: (ids: string[]) => void;
  onAddToPlaylist: (ids: string[]) => void;
}

type ResultFilter = 'all' | 'working' | 'verified_epg' | 'verified_stream' | 'failed' | 'missing' | 'untested';

const FILTER_LABELS: Record<ResultFilter, string> = {
  all: 'All results',
  working: 'Working Channels with EPG',
  verified_epg: 'Verified EPG',
  verified_stream: 'Verified streams',
  failed: 'Failed streams',
  missing: 'Missing EPG',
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
  onSelectAll,
  onAddToPlaylist,
}) => {
  const { pauseDiscovery, resumeDiscovery, fetchDiscoveryResults, cancelJob, pushToast } = useApp();
  const [filter, setFilter] = useState<ResultFilter>('working');
  const [page, setPage] = useState(0);
  const [results, setResults] = useState<DiscoveryResult[]>([]);
  const [totalResults, setTotalResults] = useState(0);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const activeJob = useMemo(
    () => jobs.find(job => job.id === discovery?.jobId),
    [jobs, discovery],
  );

  useEffect(() => {
    setPage(0);
    setSelected(new Set());
  }, [discovery?.runId, filter]);

  useEffect(() => {
    if (!discovery?.runId) return;
    let current = true;
    const load = () => {
      setLoading(true);
      fetchDiscoveryResults(discovery.runId, filter, page, 100)
        .then(response => {
          if (!current) return;
          setResults(response.results);
          setTotalResults(response.total);
        })
        .catch(() => {
          if (current) {
            setResults([]);
            setTotalResults(0);
          }
        })
        .finally(() => {
          if (current) setLoading(false);
        });
    };
    load();
    const interval = window.setInterval(load, 5000);
    return () => {
      current = false;
      window.clearInterval(interval);
    };
  }, [discovery?.runId, discovery?.processed, discovery?.updatedAt, filter, page, fetchDiscoveryResults]);

  if (!discovery?.runId) return null;

  const toggle = (id: string) => {
    setSelected(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectAllFiltered = async () => {
    if (!discovery?.runId) return;
    setLoading(true);
    try {
      const response = await fetchDiscoveryResults(discovery.runId, filter, 0, 50, true);
      const ids = response.results.map(result => result.id);
      setSelected(new Set(ids));
      onSelectAll(ids);
      pushToast(`Selected ${ids.length} ${FILTER_LABELS[filter]}`, 'success');
    } catch (error) {
      pushToast('Could not select results', 'error', error instanceof Error ? error.message : String(error));
    } finally {
      setLoading(false);
    }
  };

  const addFilteredToPlaylist = async () => {
    if (!discovery?.runId) return;
    setLoading(true);
    try {
      const response = await fetchDiscoveryResults(discovery.runId, filter, 0, 50, true);
      const ids = response.results.map(result => result.id);
      onAddToPlaylist(ids);
    } catch (error) {
      pushToast('Could not add results', 'error', error instanceof Error ? error.message : String(error));
    } finally {
      setLoading(false);
    }
  };

  const pageCount = Math.ceil(totalResults / 100);

  return (
    <section className="rounded-xl bg-white dark:bg-[#171A1D] border border-neutral-200 dark:border-[#242930] overflow-hidden">
      <div className="px-5 py-4 border-b border-neutral-200 dark:border-[#242930] flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-sm font-display font-semibold text-neutral-900 dark:text-neutral-100">
            Discovery results
          </h2>
          <p className="mt-0.5 text-xs text-neutral-500 dark:text-neutral-400">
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

      <div className="px-5 py-4 grid grid-cols-2 md:grid-cols-4 xl:grid-cols-8 gap-3 text-xs">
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
          onClick={selectAllFiltered}
          disabled={loading || totalResults === 0}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-neutral-200 dark:border-[#2D333B] text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-[#232830] disabled:opacity-40"
        >
          <Filter className="w-3.5 h-3.5" />
          <span>Select all {FILTER_LABELS[filter]}</span>
        </button>
        <button
          type="button"
          onClick={addFilteredToPlaylist}
          disabled={loading || totalResults === 0}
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
          No {FILTER_LABELS[filter]} yet.
        </div>
      ) : (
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
                      No EPG
                    </span>
                  )}
                  {result.bothVerified && (
                    <span className="text-emerald-700 dark:text-emerald-400">Verified</span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {pageCount > 1 && (
        <div className="px-5 py-3 border-t border-neutral-200 dark:border-[#242930] flex items-center justify-between text-xs">
          <button
            type="button"
            disabled={page === 0}
            onClick={() => setPage(page - 1)}
            className="px-3 py-1.5 rounded-lg border border-neutral-200 dark:border-[#2D333B] text-neutral-600 dark:text-neutral-400 disabled:opacity-40"
          >
            Previous
          </button>
          <span>
            Page {page + 1} of {pageCount}
          </span>
          <button
            type="button"
            disabled={(page + 1) * 100 >= totalResults}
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
