import { useMemo, useState } from 'react';
import { useApp } from '../context/AppContext';
import { coverageStats, filterCoverage, type CoverageFilter } from '../services/epgCoverage';
import { EpgStatusIndicator } from './ChannelVisuals';

const PAGE_SIZE = 25;
const CONTROL = 'rounded-lg border border-neutral-200 dark:border-[#2D333B] px-3 py-2 text-xs disabled:opacity-50';

export function EpgCoverageDashboard() {
  const { epgCoverage, lastBulkEpgRefresh, channelMap, playlists, stateReady, openSmartEpgMatcher } = useApp();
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
    <section aria-labelledby="playlist-epg-coverage" className="rounded-xl bg-white dark:bg-[#171A1D] border border-neutral-200 dark:border-[#242930] p-5 space-y-4">
      <div>
        <h2 id="playlist-epg-coverage" className="text-base font-display font-semibold">Playlist EPG Coverage</h2>
        <p className="text-xs text-neutral-500 dark:text-neutral-400">
          Each playlist entry is counted separately. Verified entries have usable programmes in the current three-day guide window.
          {refreshed && <> Last successful provider refresh <time dateTime={refreshed}>{new Date(refreshed).toLocaleString()}</time>.</>}
        </p>
      </div>
      {!stateReady ? <p role="status" className="text-sm text-neutral-500">Loading playlist coverage…</p> : (
        <>
          <div className="flex flex-wrap gap-2">
            <button className={CONTROL} aria-pressed={filter.type === 'all'} onClick={() => choose({ type: 'all' })}>
              Total playlist channels <strong>{stats.total}</strong>
            </button>
            {(['verified', 'potential', 'missing'] as const).map(status => (
              <button key={status} className={CONTROL} aria-pressed={filter.type === 'status' && filter.value === status}
                onClick={() => choose({ type: 'status', value: status })}>
                <span className="capitalize">{status}</span> EPG <strong>{stats[status]}</strong>
              </button>
            ))}
            <span className="rounded-lg px-3 py-2 text-xs font-medium text-emerald-700 dark:text-emerald-400">
              <strong>{stats.percent}%</strong> verified coverage
            </span>
          </div>
          <div className="flex flex-wrap gap-2" aria-label="Coverage by country and provider">
            {([['US', 'USA'], ['MX', 'Mexico']] as const).map(([code, name]) => {
              const country = stats.countries.get(code);
              return (
                <button key={code} className={CONTROL} aria-pressed={filter.type === 'country' && filter.value === code}
                  onClick={() => choose({ type: 'country', value: code })}>
                  {name} coverage <strong>{country?.verified ?? 0}/{country?.total ?? 0}</strong>
                </button>
              );
            })}
            {[...stats.providers].map(([id, provider]) => (
              <button key={id} className={CONTROL} aria-pressed={filter.type === 'provider' && filter.value === id}
                onClick={() => choose({ type: 'provider', value: id })}>
                {provider.name} <strong>{provider.verified}</strong>
              </button>
            ))}
          </div>
          {rows.length ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="text-neutral-500"><tr>
                  {['Channel', 'Playlist', 'EPG status', 'Provider', 'XMLTV channel ID', 'Mapping'].map(label =>
                    <th key={label} className="px-2 py-2 font-medium">{label}</th>)}
                </tr></thead>
                <tbody className="divide-y divide-neutral-200 dark:divide-[#242930]">
                  {rows.slice(visiblePage * PAGE_SIZE, (visiblePage + 1) * PAGE_SIZE).map(row => {
                    const channel = channelMap[row.channelId];
                    return (
                      <tr key={`${row.playlistId}:${row.itemId}`}>
                        <td className="px-2 py-2">{channel?.name ?? row.channelId}</td>
                        <td className="px-2 py-2">{playlistNames.get(row.playlistId) ?? row.playlistId}</td>
                        <td className="px-2 py-2"><EpgStatusIndicator status={row.status} classification={row.classification} compact /></td>
                        <td className="px-2 py-2">{row.providerName || '—'}</td>
                        <td className="px-2 py-2 font-mono">{row.xmltvId || '—'}</td>
                        <td className="px-2 py-2 whitespace-nowrap">
                          {row.locked && <span className="mr-2 text-neutral-500">Locked</span>}
                          <button className={CONTROL} disabled={!channel} onClick={() => openSmartEpgMatcher({
                            channelId: row.channelId, playlistId: row.playlistId, itemId: row.itemId,
                          })}>Change Provider</button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : <p className="text-sm text-neutral-500">No playlist channels match this coverage filter.</p>}
          {lastPage > 0 && <div className="flex justify-between items-center text-xs">
            <button className={CONTROL} disabled={!visiblePage} onClick={() => setPage(visiblePage - 1)}>Previous</button>
            <span>Page {visiblePage + 1} of {lastPage + 1}</span>
            <button className={CONTROL} disabled={visiblePage === lastPage} onClick={() => setPage(visiblePage + 1)}>Next</button>
          </div>}
        </>
      )}
    </section>
  );
}
