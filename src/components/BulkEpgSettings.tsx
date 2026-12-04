import { useState } from 'react';
import { request } from '../services/apiClient';
import { useLiveRefresh } from '../services/useLiveRefresh';
import { useApp } from '../context/AppContext';
import { ConfirmDialog } from './ConfirmDialog';

type Stats = {
  channels?: number; programmes?: number; coverageStart?: number; coverageEnd?: number;
  cacheBytes?: number; downloadBytes?: number; durationSeconds?: number; downloadSeconds?: number; reused?: boolean;
};
type Source = {
  id: string; name: string; url: string; countries: string[]; enabled: boolean; intervalHours: number;
  priority: number; timeout: number; status: string; stats: Stats;
  cache: string; matchedFeeds: number; verifiedMappings: number;
  lastError?: string; lastSuccessfulRefresh?: string; nextRefresh?: number;
};
type Draft = Pick<Source, 'id' | 'name' | 'url' | 'enabled' | 'intervalHours' | 'priority' | 'timeout'> & { countries: string };
type ChannelPage = { channels: { id: string; name: string; language: string }[]; more: boolean };
const NEW_SOURCE: Draft = { id: '', name: '', url: '', countries: '', enabled: true, intervalHours: 4, priority: 100, timeout: 150 };
const PATH = '/epg/sources';
const BUTTON = 'rounded-lg border border-neutral-200 dark:border-[#2D333B] px-3 py-1.5 text-xs font-medium disabled:opacity-50';
const INPUT = 'w-full rounded-lg border border-neutral-200 dark:border-[#2D333B] bg-transparent p-2 text-sm';
const date = (value?: number | string) => value ? new Date(typeof value === 'number' ? value * 1000 : value).toLocaleString() : '—';
const number = (value?: number) => value?.toLocaleString() ?? '—';
const size = (value?: number) => value === undefined ? '—' : `${(value / 1048576).toFixed(2)} MiB`;
const freshness: Record<string, string> = { empty: 'No valid cache', expired: 'Expired', last_known_good: 'Last-known-good cache', fresh: 'Fresh schedules' };

export function BulkEpgSettings() {
  const { settings, pushToast } = useApp();
  const [sources, setSources] = useState<Source[] | null>(null);
  const [loadError, setLoadError] = useState('');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Source | null>(null);
  const [testResult, setTestResult] = useState<Stats | null>(null);
  const [busy, setBusy] = useState(false);
  const [browse, setBrowse] = useState<Source | null>(null);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const [listing, setListing] = useState<{ key: string; data: ChannelPage } | null>(null);
  const [browseError, setBrowseError] = useState('');
  const browseKey = browse ? `${PATH}/${encodeURIComponent(browse.id)}/channels?${new URLSearchParams({ q: search, page: String(page) })}` : null;
  const reload = useLiveRefresh(settings.authEnabled ? PATH : null, '', 30000,
    (key, signal) => request<Source[]>(key, 'GET', undefined, signal),
    value => { setSources(value); setLoadError(''); },
    error => setLoadError(error instanceof Error ? error.message : String(error)));
  useLiveRefresh(browseKey, '', 0,
    async (key, signal) => ({ key, data: await request<ChannelPage>(key, 'GET', undefined, signal) }),
    value => { setListing(value); setBrowseError(''); },
    error => setBrowseError(error instanceof Error ? error.message : String(error)));

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    try {
      await action();
    } catch (error) {
      pushToast('XMLTV source request failed', 'error', error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  const edit = (source?: Source) => {
    setDraft(source ? { ...source, countries: source.countries.join(', ') } : NEW_SOURCE);
    setTestResult(null);
  };
  const update = (patch: Partial<Draft>) => {
    setDraft(previous => previous ? { ...previous, ...patch } : previous);
    setTestResult(null);
  };
  const payload = () => draft && { ...draft, countries: draft.countries.toUpperCase().split(/[\s,]+/).filter(Boolean) };

  return (
    <section className="rounded-xl bg-white dark:bg-[#171A1D] border border-neutral-200 dark:border-[#242930] p-6 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-display font-semibold">Custom EPG Sources</h2>
        {settings.authEnabled && <button className={BUTTON} onClick={() => edit()}>Add XMLTV source</button>}
      </div>
      {!settings.authEnabled ? (
        <p className="text-xs text-neutral-500">Set ADMIN_PASSWORD to manage XMLTV sources.</p>
      ) : (
        <>
          {loadError && <p role="status" className="text-sm text-amber-600">{loadError}</p>}
          {!sources && !loadError && <p role="status" className="text-xs text-neutral-500">Loading providers…</p>}
          {sources?.map(source => (
            <article key={source.id} className="space-y-2 rounded-lg border border-neutral-200 dark:border-[#2D333B] p-3">
              <div className="flex flex-wrap justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold">{source.name}</h3>
                  <p className="text-xs text-neutral-500">
                    {source.countries.join(', ') || 'Worldwide'} · {source.enabled ? 'Enabled' : 'Disabled'} · {source.status}
                    {' · '}{freshness[source.cache]}
                  </p>
                </div>
                <div className="flex flex-wrap gap-1">
                  <button className={BUTTON} onClick={() => edit(source)} disabled={busy}>Edit</button>
                  <button className={BUTTON} disabled={!source.enabled || source.status === 'downloading' || busy} onClick={() => void run(async () => {
                    const result = await request<{ queued: boolean }>(`${PATH}/${source.id}/refresh`, 'POST', {});
                    pushToast(result.queued ? 'XMLTV refresh queued' : 'XMLTV refresh already running', 'info');
                    void reload();
                  })}>Refresh</button>
                  <button className={BUTTON} onClick={() => { setBrowse(source); setSearch(''); setPage(0); setBrowseError(''); }}>
                    Browse channels
                  </button>
                  <button className={BUTTON} onClick={() => setDeleteTarget(source)} disabled={busy}>Delete</button>
                </div>
              </div>
              <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4 text-xs">
                {[
                  ['XMLTV channels', number(source.stats.channels)], ['Cached programmes', number(source.stats.programmes)],
                  ['Matched catalog feeds', number(source.matchedFeeds)], ['Exact feeds with usable schedules', number(source.verifiedMappings)],
                  ['Schedule coverage', source.stats.coverageStart ? `${date(source.stats.coverageStart)} – ${date(source.stats.coverageEnd)}` : '—'],
                  ['Programme cache size', size(source.stats.cacheBytes)], ['Download size', size(source.stats.downloadBytes)],
                  ['Last successful refresh', date(source.lastSuccessfulRefresh)], ['Next scheduled refresh', date(source.nextRefresh)],
                  ['Refresh interval', `${source.intervalHours} hours`], ['Priority', number(source.priority)],
                  ['Download duration', source.stats.downloadSeconds === undefined ? '—' : `${source.stats.downloadSeconds} s`],
                  ['Refresh duration', source.stats.durationSeconds === undefined ? '—' : `${source.stats.durationSeconds} s`],
                ].map(([label, value]) => <div key={label}><dt className="text-neutral-500">{label}</dt><dd>{value}</dd></div>)}
              </dl>
              {source.lastError && <p className="text-xs text-amber-600">Last error · {source.lastError}</p>}
            </article>
          ))}
        </>
      )}
      {draft && (
        <div role="dialog" aria-modal="true" aria-label="XMLTV source" className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4">
          <form className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-xl bg-white dark:bg-[#171A1D] p-5 space-y-3"
            onSubmit={event => {
              event.preventDefault();
              void run(async () => {
                const saved = await request<Source>(draft.id ? `${PATH}/${draft.id}` : PATH, draft.id ? 'PUT' : 'POST', payload());
                setSources(previous => previous?.some(source => source.id === saved.id)
                  ? previous.map(source => source.id === saved.id ? saved : source) : [...(previous ?? []), saved]);
                setDraft(null);
                pushToast('XMLTV source saved', 'success');
                void reload();
              });
            }}>
            <h3 className="font-semibold">{draft.id ? 'Edit XMLTV source' : 'Add XMLTV source'}</h3>
            <label className="block text-xs">Provider name<input required className={INPUT} value={draft.name}
              onChange={event => update({ name: event.target.value })} /></label>
            <label className="block text-xs">XMLTV URL<input required type="url" className={INPUT} value={draft.url}
              onChange={event => update({ url: event.target.value })} /></label>
            <label className="block text-xs">Country codes (blank for worldwide)<input className={INPUT} value={draft.countries}
              placeholder="US, MX" onChange={event => update({ countries: event.target.value })} /></label>
            <div className="grid grid-cols-3 gap-2">
              <label className="text-xs">Refresh interval<select className={INPUT} value={draft.intervalHours}
                onChange={event => update({ intervalHours: Number(event.target.value) })}>
                {[1, 4, 6, 12, 24].map(hours => <option key={hours} value={hours}>{hours} h</option>)}
              </select></label>
              <label className="text-xs">Priority<input type="number" min={0} max={1000} required className={INPUT} value={draft.priority}
                onChange={event => update({ priority: Number(event.target.value) })} /></label>
              <label className="text-xs">Timeout (seconds)<input type="number" min={10} max={180} required className={INPUT} value={draft.timeout}
                onChange={event => update({ timeout: Number(event.target.value) })} /></label>
            </div>
            <p className="text-xs text-neutral-500">Lower priority numbers are tried first among bulk sources.</p>
            <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={draft.enabled}
              onChange={event => update({ enabled: event.target.checked })} />Enabled</label>
            {testResult && <p role="status" className="text-xs text-emerald-600">
              {number(testResult.channels)} channels · {number(testResult.programmes)} programme entries · {size(testResult.downloadBytes)}
              {testResult.reused ? ' · existing cache' : ''}
            </p>}
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" className={BUTTON} disabled={busy} onClick={() => setDraft(null)}>Cancel</button>
              <button type="button" className={BUTTON} disabled={busy || !draft.name || !draft.url} onClick={() => void run(async () => {
                setTestResult(await request<Stats>(`${PATH}/test`, 'POST', payload()));
              })}>Test source</button>
              <button className={`${BUTTON} bg-emerald-700 text-white`} disabled={busy}>Save source</button>
            </div>
          </form>
        </div>
      )}
      <ConfirmDialog open={Boolean(deleteTarget)} destructive title={`Delete ${deleteTarget?.name ?? ''}?`}
        description="The provider and its cache will be removed. Published files remain available."
        confirmLabel="Delete source" onCancel={() => setDeleteTarget(null)} onConfirm={() => {
          if (!deleteTarget) return;
          const id = deleteTarget.id;
          void run(async () => {
            await request(`${PATH}/${id}`, 'DELETE');
            setSources(previous => previous?.filter(source => source.id !== id) ?? []);
            setDeleteTarget(null);
            if (browse?.id === id) setBrowse(null);
            void reload();
          });
        }} />
      {browse && (
        <div role="dialog" aria-modal="true" aria-label="Browse XMLTV channels" className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4">
          <div className="w-full max-w-lg rounded-xl bg-white dark:bg-[#171A1D] p-5 space-y-3">
            <div className="flex justify-between"><h3 className="font-semibold">{browse.name}</h3>
              <button className={BUTTON} onClick={() => setBrowse(null)}>Close</button></div>
            <input className={INPUT} aria-label="Search provider channels" placeholder="Search channel names or IDs" value={search}
              onChange={event => { setSearch(event.target.value); setPage(0); setBrowseError(''); }} />
            <div className="max-h-[55vh] overflow-y-auto text-xs divide-y divide-neutral-200 dark:divide-[#2D333B]">
              {browseError ? <p role="status">{browseError}</p> : listing?.key !== browseKey ? <p>Loading channels…</p>
                : listing?.data.channels.length ? listing.data.channels.map(channel => (
                  <p key={channel.id} className="p-2">{channel.name}<span className="block text-neutral-500">{channel.id}</span></p>
                )) : <p>No matching cached channels.</p>}
            </div>
            <div className="flex justify-between">
              <button className={BUTTON} disabled={!page} onClick={() => setPage(page - 1)}>Previous</button>
              <button className={BUTTON} disabled={listing?.key !== browseKey || !listing?.data.more} onClick={() => setPage(page + 1)}>Next</button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
