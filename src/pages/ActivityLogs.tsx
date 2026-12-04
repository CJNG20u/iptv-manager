import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  Info,
  Play,
  Search,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { formatRelativeTime } from '../components/ChannelVisuals';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { useApp } from '../context/AppContext';
import { triggerFileDownload } from '../services/playlistSerializer';
import { LogCategory, LogSeverity } from '../types/iptv';

export const ActivityLogs: React.FC = () => {
  const {
    logs,
    jobs,
    channels,
    logFilterRelatedId,
    openLogsForRelated,
    clearLogs,
    cancelJob,
    cancelAllSearches,
    clearJobHistory,
    runBulkStreamValidation,
    runFindMissingEpgJob,
    pushToast,
  } = useApp();

  const [searchQuery, setSearchQuery] = useState('');
  const [severityFilter, setSeverityFilter] = useState<'all' | LogSeverity>('all');
  const [categoryFilter, setCategoryFilter] = useState<'all' | LogCategory>('all');
  const [expandedLogIds, setExpandedLogIds] = useState<Set<string>>(new Set());
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [confirmClearHistoryOpen, setConfirmClearHistoryOpen] = useState(false);

  const activeJobs = jobs.filter((job) => job.status === 'running' || job.status === 'queued');
  const terminalJobs = jobs.filter(
    (job) => job.status === 'completed' || job.status === 'failed' || job.status === 'cancelled'
  );
  const searchJobTypes = new Set([
    'channel_discovery',
    'epg_retrieval',
    'smart_epg_matching',
    'stream_validation',
    'find_working_channels',
    'catalog_refresh',
  ]);
  const activeSearches = activeJobs.filter((job) => searchJobTypes.has(job.type));
  const displayedJobs = [...activeJobs, ...terminalJobs.slice(0, 6)];

  const toggleExpand = (id: string) => {
    setExpandedLogIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const filteredLogs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return logs.filter((entry) => {
      if (logFilterRelatedId && entry.relatedId !== logFilterRelatedId) return false;
      if (severityFilter !== 'all' && entry.severity !== severityFilter) return false;
      if (categoryFilter !== 'all' && entry.category !== categoryFilter) return false;
      if (q) {
        const detailsText = entry.details ? JSON.stringify(entry.details) : '';
        const hay = `${entry.title} ${entry.message} ${entry.category} ${detailsText}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [logs, logFilterRelatedId, severityFilter, categoryFilter, searchQuery]);

  const handleExportLogs = () => {
    triggerFileDownload(
      `iptv-epg-activity-logs-${new Date().toISOString().slice(0, 10)}.json`,
      JSON.stringify(filteredLogs, null, 2),
      'application/json'
    );
    pushToast('Exported activity logs as JSON', 'success');
  };

  const renderSeverityIcon = (sev: LogSeverity) => {
    if (sev === 'success') return <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />;
    if (sev === 'error') return <XCircle className="w-4 h-4 text-rose-500 shrink-0" />;
    if (sev === 'warning') return <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0" />;
    return <Info className="w-4 h-4 text-sky-500 shrink-0" />;
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-display font-bold tracking-tight text-neutral-900 dark:text-neutral-100">
            Activity Logs & Background Tasks
          </h1>
          <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">
            Track long-running discovery, stream probes, EPG retrieval jobs, and deployment refresh events in real time.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() =>
              runBulkStreamValidation(
                channels.slice(0, 14).map((c) => c.id),
                'Background Stream Health Sweep'
              )
            }
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-neutral-200 dark:border-[#2D333B] bg-white dark:bg-[#171A1D] text-neutral-700 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-[#1F242A] whitespace-nowrap"
          >
            <Play className="w-3.5 h-3.5 text-emerald-500" />
            <span>Run Stream Probe</span>
          </button>
          <button
            onClick={() => runFindMissingEpgJob(undefined, 'Background Missing EPG Sweep')}
            disabled={channels.length === 0}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-neutral-200 dark:border-[#2D333B] bg-white dark:bg-[#171A1D] text-neutral-700 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-[#1F242A] disabled:opacity-40 whitespace-nowrap"
          >
            <Play className="w-3.5 h-3.5 text-emerald-500" />
            <span>Run EPG Sweep ({channels.length.toLocaleString()})</span>
          </button>
          <button
            onClick={cancelAllSearches}
            disabled={activeSearches.length === 0}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-neutral-200 dark:border-[#2D333B] text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 disabled:opacity-40 whitespace-nowrap"
          >
            <X className="w-3.5 h-3.5" />
            <span>Cancel All Searches</span>
          </button>
          <button
            onClick={() => setConfirmClearHistoryOpen(true)}
            disabled={terminalJobs.length === 0}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-neutral-200 dark:border-[#2D333B] text-neutral-700 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-[#1F242A] disabled:opacity-40 whitespace-nowrap"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Clear History</span>
          </button>
          <button
            onClick={handleExportLogs}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-neutral-200 dark:border-[#2D333B] bg-white dark:bg-[#171A1D] text-neutral-700 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-[#1F242A] whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export JSON</span>
          </button>
          <button
            onClick={() => setConfirmClearOpen(true)}
            disabled={logs.length === 0}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-neutral-200 dark:border-[#2D333B] text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 disabled:opacity-40 whitespace-nowrap"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Clear</span>
          </button>
        </div>
      </div>

      {/* Background Tasks Panel */}
      <section className="rounded-xl bg-white dark:bg-[#171A1D] border border-neutral-200 dark:border-[#242930] overflow-hidden">
        <div className="px-6 py-4 border-b border-neutral-200 dark:border-[#242930] flex items-center justify-between gap-4">
          <div>
            <h2 className="text-sm font-display font-semibold text-neutral-900 dark:text-neutral-100">
              Background Tasks
            </h2>
            <p className="text-xs text-neutral-500 dark:text-neutral-400">
              Tasks continue running smoothly while you navigate to other pages
            </p>
          </div>
          <span className="text-xs font-mono tabular-nums text-neutral-500">
            {jobs.filter((j) => j.status === 'running').length} running ·{' '}
            {jobs.filter((j) => j.status === 'queued').length} queued · {jobs.length} recent
          </span>
        </div>

        {jobs.length === 0 ? (
          <div className="px-6 py-8 text-center text-xs text-neutral-500 dark:text-neutral-400">
            No background tasks have run in this session yet. Trigger a stream probe, EPG lookup, or deployment refresh to watch real-time task progress.
          </div>
        ) : (
          <div className="divide-y divide-neutral-200 dark:divide-[#242930]">
            {displayedJobs.map((job) => (
              <div key={job.id} className="px-6 py-4 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-sm">
                      <span className="font-semibold text-neutral-900 dark:text-neutral-100">
                        {job.title}
                      </span>
                      <span className="text-neutral-300 dark:text-neutral-700">·</span>
                      <span
                        className={`text-xs font-medium capitalize ${
                          job.status === 'running'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : job.status === 'completed'
                            ? 'text-neutral-600 dark:text-neutral-300'
                            : 'text-amber-600 dark:text-amber-400'
                        }`}
                      >
                        {job.status}
                      </span>
                    </div>
                    <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
                      {job.detail}
                    </p>
                  </div>

                  <div className="flex items-center gap-3 shrink-0">
                    <span className="text-xs font-mono tabular-nums text-neutral-600 dark:text-neutral-300">
                      {job.processedItems}/{job.totalItems} ({job.progress}%)
                    </span>
                    <span className="text-xs font-mono tabular-nums text-neutral-400">
                      {formatRelativeTime(job.startedAt)}
                    </span>
                    {(job.status === 'running' || job.status === 'queued') && (
                      <button
                        onClick={() => cancelJob(job.id)}
                        className="px-2.5 py-1 text-xs font-medium rounded-md border border-neutral-200 dark:border-[#2D333B] text-rose-600 dark:text-rose-400 hover:bg-rose-500/10"
                      >
                        Cancel
                      </button>
                    )}
                  </div>
                </div>
                <div className="h-1.5 w-full rounded-full bg-neutral-200 dark:bg-[#272C33] overflow-hidden">
                  <div
                    className={`h-full transition-all duration-200 ${
                      job.status === 'cancelled'
                        ? 'bg-amber-500'
                        : job.status === 'failed'
                        ? 'bg-rose-500'
                        : 'bg-emerald-500'
                    }`}
                    style={{ width: `${job.progress}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Filter Bar */}
      <div className="rounded-xl bg-white dark:bg-[#171A1D] border border-neutral-200 dark:border-[#242930] p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="relative flex-1 min-w-[220px] max-w-md">
          <Search className="w-4 h-4 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search event title, channel ID, provider, or error…"
            className="w-full pl-9 pr-3 py-2 text-xs rounded-lg bg-neutral-50 dark:bg-[#111315] border border-neutral-200 dark:border-[#2A3038]"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Severity Segmented Filter */}
          <div className="inline-flex items-center p-0.5 rounded-lg bg-neutral-100 dark:bg-[#111315] border border-neutral-200 dark:border-[#2A3038]">
            {(['all', 'info', 'success', 'warning', 'error'] as const).map((sev) => (
              <button
                key={sev}
                onClick={() => setSeverityFilter(sev)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md capitalize transition-colors whitespace-nowrap ${
                  severityFilter === sev
                    ? 'bg-white dark:bg-[#232830] text-neutral-900 dark:text-neutral-100 shadow-xs'
                    : 'text-neutral-600 dark:text-neutral-400'
                }`}
              >
                {sev}
              </button>
            ))}
          </div>

          <select
            aria-label="Filter by log category"
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value as 'all' | LogCategory)}
            className="px-2.5 py-1.5 text-xs rounded-lg bg-neutral-50 dark:bg-[#111315] border border-neutral-200 dark:border-[#2A3038]"
          >
            <option value="all">Category: All</option>
            <option value="Discovery">Discovery</option>
            <option value="Streams">Streams</option>
            <option value="EPG">EPG</option>
            <option value="Deployment">Deployment</option>
            <option value="System">System</option>
          </select>

          {logFilterRelatedId && (
            <button
              onClick={() => openLogsForRelated(null)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-mono rounded-lg bg-emerald-500/12 text-emerald-700 dark:text-emerald-400"
            >
              <span>Filter: {logFilterRelatedId}</span>
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Log Stream */}
      <div className="rounded-xl bg-white dark:bg-[#171A1D] border border-neutral-200 dark:border-[#242930] overflow-hidden">
        {filteredLogs.length === 0 ? (
          <div className="p-12 text-center text-sm text-neutral-500 dark:text-neutral-400">
            No log entries match your current filter.
          </div>
        ) : (
          <div className="divide-y divide-neutral-200 dark:divide-[#242930]">
            {filteredLogs.map((entry) => {
              const hasDetails = entry.details && Object.keys(entry.details).length > 0;
              const isExpanded = expandedLogIds.has(entry.id);
              const ts = new Date(entry.timestamp);
              const formattedTs = `${ts.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${ts.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })}`;

              return (
                <div key={entry.id} className="px-5 py-3.5 hover:bg-neutral-50/70 dark:hover:bg-[#1B1F24] transition-colors">
                  <div className="flex items-start gap-3">
                    <div className="mt-0.5">{renderSeverityIcon(entry.severity)}</div>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <span className="font-semibold text-neutral-900 dark:text-neutral-100 text-sm">
                            {entry.title}
                          </span>
                          <span className="text-neutral-300 dark:text-neutral-700">·</span>
                          <span className="text-neutral-500 dark:text-neutral-400">
                            {entry.category}
                          </span>
                        </div>
                        <span className="text-xs font-mono tabular-nums text-neutral-400 dark:text-neutral-500 shrink-0">
                          {formattedTs}
                        </span>
                      </div>

                      <p className="mt-1 text-xs text-neutral-600 dark:text-neutral-400 leading-relaxed">
                        {entry.message}
                      </p>

                      {hasDetails && (
                        <div className="mt-2">
                          <button
                            onClick={() => toggleExpand(entry.id)}
                            className="inline-flex items-center gap-1 text-xs font-medium text-neutral-500 hover:text-neutral-900 dark:hover:text-neutral-100"
                          >
                            {isExpanded ? (
                              <ChevronDown className="w-3.5 h-3.5" />
                            ) : (
                              <ChevronRight className="w-3.5 h-3.5" />
                            )}
                            <span>{isExpanded ? 'Hide diagnostic details' : 'Expand diagnostic details'}</span>
                          </button>

                          {isExpanded && entry.details && (
                            <div className="mt-2 p-3 rounded-lg bg-neutral-50 dark:bg-[#111315] border border-neutral-200 dark:border-[#272C33] font-mono text-xs grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1.5">
                              {Object.entries(entry.details).map(([k, v]) => (
                                <div key={k} className="flex items-center justify-between gap-2">
                                  <span className="text-neutral-500">{k}</span>
                                  <span className="text-neutral-900 dark:text-neutral-100 truncate">
                                    {String(v)}
                                  </span>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <ConfirmDialog
        open={confirmClearHistoryOpen}
        title="Clear completed, failed and cancelled job history?"
        description="This permanently deletes terminal background job records from the database. Queued and running jobs are kept. Existing playlists, deployments, schedules and EPG cache are not affected."
        confirmLabel="Clear Job History"
        destructive
        onCancel={() => setConfirmClearHistoryOpen(false)}
        onConfirm={() => {
          clearJobHistory();
          setConfirmClearHistoryOpen(false);
        }}
      />

      <ConfirmDialog
        open={confirmClearOpen}
        title="Clear all activity logs?"
        description="This hides the currently displayed entries in this browser session. The server keeps the job history."
        confirmLabel="Clear Logs"
        destructive
        onCancel={() => setConfirmClearOpen(false)}
        onConfirm={() => {
          clearLogs();
          setConfirmClearOpen(false);
        }}
      />
    </div>
  );
};
