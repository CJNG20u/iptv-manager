import { useMemo, useState } from 'react';
import { CalendarRange, ExternalLink, LockKeyhole } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { coverageStats, filterCoverage, type CoverageFilter } from '../services/epgCoverage';
import { EpgConfidenceIndicator, EpgStatusIndicator } from './ChannelVisuals';

const PAGE_SIZE = 25;
const CONTROL = 'rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text)] disabled:opacity-50';

export function EpgCoverageDashboard() {
  const {
    epgCoverage, lastBulkEpgRefresh, channelMap, playlists, stateReady,
    openSmartEpgMatcher, runEpgAudit,
  } = useApp();
  const [filter, setFilter] = useState<CoverageFilter>({ type: 'all' });
  const [page, setPage] = useState(0);
  const stats = useMemo(() => coverageStats(epgCoverage), [epgCoverage]);
  const rows = useMemo(() => filterCoverage(epgCoverage, filter), [epgCoverage, filter]);
  const playlistNames = useMemo(() => new Map(playlists.map(playlist => [playlist.id, playlist.name])), [playlists]);
  const lastPage = Math.max(0, Math.ceil(rows.length / PAGE_SIZE) - 1);
  const visiblePage = Math.min(page, lastPage);
  const choose = (value: CoverageFilter) => { setFilter(value); setPage(0); };
  const refreshed = [stats.lastRefresh, lastBulkEpgRefresh].filter((value): value is string => !!value)
    .sort((a, b) => Date.parse(b) - Date.parse(a))[0];

  return (
    <section aria-labelledby="playlist-epg-coverage" className="premium-card overflow-hidden">
      <div className="flex flex-col gap-4 border-b border-[var(--border)] p-5 lg:flex-row lg:items-start lg:justify-between">
        <div className="flex items-start gap-3">
          <span className="icon-tile h-10 w-10 shrink-0"><CalendarRange className="h-[18px] w-[18px]" /></span>
          <div>
            <h2 id="playlist-epg-coverage" className="font-display text-base font-semibold text-[var(--text)]">Playlist EPG Coverage</h2>
            <p className="mt-0.5 max-w-3xl text-xs leading-5 text-[var(--muted)]">
              Each playlist entry is counted separately. Verified entries have usable programmes in the current three-day guide window.
              {refreshed && <> Last successful provider refresh <time dateTime={refreshed}>{new Date(refreshed).toLocaleString()}</time>.</>}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="status-chip status-chip-success">{stats.verified} verified</span>
          <span className="status-chip status-chip-warning">{stats.partial} partial</span>
          <span className="status-chip status-chip-danger">{stats.missing} missing</span>
          <span className="status-chip status-chip-info">{stats.percent}% coverage</span>
          <button className={CONTROL} onClick={() => runEpgAudit()}>
            Audit EPG accuracy
          </button>
        </div>
      </div>

      {!stateReady ? (
        <div className="flex items-center gap-3 p-6 text-sm text-[var(--muted)]" role="status">
          <span className="skeleton h-2.5 w-24" /><span className="skeleton h-2.5 w-40" /><span className="skeleton h-2.5 w-20" />
          Loading playlist coverage…
        </div>
      ) : (
        <div className="space-y-4 p-5">
          <div className="flex flex-wrap gap-2" role="group" aria-label="Coverage filters">
            <button className={CONTROL} aria-pressed={filter.type === 'all'} onClick={() => choose({ type: 'all' })}>
              Total channels <strong className="ml-1 text-[var(--text)]">{stats.total}</strong>
            </button>
            {(['verified', 'potential', 'missing'] as const).map(status => (
              <button key={status} className={CONTROL} aria-pressed={filter.type === 'status' && filter.value === status}
                onClick={() => choose({ type: 'status', value: status })}>
                <span className="capitalize">{status}</span> EPG <strong className="ml-1 text-[var(--text)]">{stats[status]}</strong>
              </button>
            ))}
            <span className="badge-soft"><span className="h-1.5 w-1.5 rounded-full bg-[var(--success)]" />{stats.percent}% verified</span>
          </div>

          <div className="flex flex-wrap gap-2" role="group" aria-label="EPG confidence filters">
            {([
              ['high', 'High'],
              ['medium', 'Medium'],
              ['low', 'Low'],
              ['unverified', 'Unverified'],
            ] as const).map(([value, label]) => (
              <button key={value} className={CONTROL}
                aria-pressed={filter.type === 'confidence' && filter.value === value}
                onClick={() => choose({ type: 'confidence', value })}>
                {label} confidence <strong className="ml-1 text-[var(--text)]">{stats.confidence[value]}</strong>
              </button>
            ))}
            <button className={CONTROL} aria-pressed={filter.type === 'mismatch'}
              onClick={() => choose({ type: 'mismatch' })}>
              Potential mismatch <strong className="ml-1 text-[var(--text)]">{stats.confidence.mismatch}</strong>
            </button>
            <span className="badge-soft">
              {stats.confidence.userVerified} user verified
            </span>
          </div>

          <div className="flex flex-wrap gap-2" aria-label="Coverage by country and provider">
            {([['US', 'USA'], ['MX', 'Mexico']] as const).map(([code, name]) => {
              const country = stats.countries.get(code);
              return (
                <button key={code} className={CONTROL} aria-pressed={filter.type === 'country' && filter.value === code}
                  onClick={() => choose({ type: 'country', value: code })}>
                  {name} <strong className="ml-1 text-[var(--text)]">{country?.verified ?? 0}/{country?.total ?? 0}</strong>
                </button>
              );
            })}
            {[...stats.providers].map(([id, provider]) => (
              <button key={id} className={CONTROL} aria-pressed={filter.type === 'provider' && filter.value === id}
                onClick={() => choose({ type: 'provider', value: id })}>
                {provider.name} <strong className="ml-1 text-[var(--text)]">{provider.verified}</strong>
              </button>
            ))}
          </div>

          {rows.length ? (
            <>
              <div className="table-shell overflow-x-auto">
                <table className="premium-table min-w-[900px]">
                  <thead>
                    <tr>
                      {['Channel', 'Playlist', 'EPG status', 'Confidence', 'Provider',
                        'XMLTV channel ID', 'Mapping'].map(label => <th key={label}>{label}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.slice(visiblePage * PAGE_SIZE, (visiblePage + 1) * PAGE_SIZE).map(row => {
                      const channel = channelMap[row.channelId];
                      return (
                        <tr key={`${row.playlistId}:${row.itemId}`}>
                          <td>
                            <span className="block max-w-[240px] truncate font-medium text-[var(--text)]" title={channel?.name ?? row.channelId}>
                              {channel?.name ?? row.channelId}
                            </span>
                          </td>
                          <td><span className="block max-w-[180px] truncate" title={playlistNames.get(row.playlistId) ?? row.playlistId}>{playlistNames.get(row.playlistId) ?? row.playlistId}</span></td>
                          <td><EpgStatusIndicator status={row.status} classification={row.classification} compact /></td>
                          <td>
                            <EpgConfidenceIndicator
                              confidence={row.confidence}
                              potentialMismatch={row.potentialMismatch}
                              userVerified={row.userVerified}
                              compact
                            />
                            <div className="text-[11px] text-[var(--muted)]"
                              title={row.mismatchWarnings?.map(warning => warning.detail).join('\n')}>
                              {row.auditStatus === 'stale' ? 'Audit stale' : row.auditStatus === 'current' ? 'Audited' : 'Cached assessment'}
                              {row.agreement && ` · ${row.agreement}`}
                            </div>
                          </td>
                          <td>
                            <span className="block max-w-[180px] truncate" title={row.providerName || '—'}>{row.providerName || '—'}</span>
                            {(row.contributors?.length ?? 0) > 1 && (
                              <span className="text-[11px] text-[var(--muted)]"
                                title={row.contributors?.map(source => `${source.providerId} · ${source.providerChannelId}`).join('\n')}>
                                {row.contributors?.length} contributing mappings
                              </span>
                            )}
                          </td>
                          <td>
                            <span className="block max-w-[220px] truncate font-mono text-[11px] text-[var(--muted)]" title={[row.xmltvId, row.mappingId].filter(Boolean).join('\n') || '—'}>
                              {row.xmltvId || '—'}
                            </span>
                          </td>
                          <td>
                            <div className="flex items-center gap-2 whitespace-nowrap">
                              {row.locked && <span className="badge-soft"><LockKeyhole className="h-3 w-3 text-[var(--warning)]" /> Locked</span>}
                              <button className={CONTROL} disabled={!channel} onClick={() => openSmartEpgMatcher({
                                channelId: row.channelId, playlistId: row.playlistId, itemId: row.itemId,
                              })}>
                                <ExternalLink className="mr-1 inline h-3 w-3" /> Change Provider
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {lastPage > 0 && (
                <div className="flex items-center justify-between text-xs text-[var(--muted)]">
                  <button className={CONTROL} disabled={!visiblePage} onClick={() => setPage(visiblePage - 1)}>Previous</button>
                  <span>Page {visiblePage + 1} of {lastPage + 1}</span>
                  <button className={CONTROL} disabled={visiblePage === lastPage} onClick={() => setPage(visiblePage + 1)}>Next</button>
                </div>
              )}
            </>
          ) : (
            <div className="rounded-xl border border-dashed border-[var(--border)] bg-[var(--surface-muted)] p-8 text-center text-sm text-[var(--muted)]">
              No playlist channels match this coverage filter.
            </div>
          )}
        </div>
      )}
    </section>
  );
}
