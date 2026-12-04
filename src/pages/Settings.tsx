import React, { useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Database,
  Download,
  HardDrive,
  Lock,
  Monitor,
  Moon,
  Plus,
  RotateCcw,
  Save,
  Server,
  Sun,
  Trash2,
  Upload,
} from 'lucide-react';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { useApp } from '../context/AppContext';
import { COUNTRIES } from '../data/demoCatalog';
import { triggerFileDownload } from '../services/playlistSerializer';
import {
  ApiConnectionMode,
  EpgDurationDays,
  EpgMatchingMode,
  EpgProviderConfig,
  RefreshIntervalHours,
  ThemeMode,
} from '../types/iptv';

export const Settings: React.FC = () => {
  const {
    settings,
    updateSettings,
    playlists,
    deployments,
    channels,
    exportFullBackup,
    importFullBackup,
    resetDemoWorkspace,
    pushToast,
  } = useApp();

  const [serverBaseUrl, setServerBaseUrl] = useState(settings.serverBaseUrl);
  const [apiBasePath, setApiBasePath] = useState(settings.apiBasePath);
  const [customProviderName, setCustomProviderName] = useState('');
  const [customProviderUrl, setCustomProviderUrl] = useState('');
  const [customProviderRegions, setCustomProviderRegions] = useState('Custom XMLTV');
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false);

  const storageInfo = useMemo(() => {
    let totalBytes = 0;
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && key.startsWith('fiem_v1_')) {
          totalBytes += (localStorage.getItem(key) || '').length * 2;
        }
      }
    } catch {
      totalBytes = 0;
    }
    const kb = (totalBytes / 1024).toFixed(1);
    const pct = Math.min(100, Math.round((totalBytes / (5 * 1024 * 1024)) * 100));
    return { kb, pct };
  }, [playlists, deployments, channels, settings]);

  const handleSaveNetwork = (e: React.FormEvent) => {
    e.preventDefault();
    updateSettings({
      serverBaseUrl: serverBaseUrl.trim().replace(/\/+$/, '') || 'http://192.168.1.50:8080',
      apiBasePath: apiBasePath.trim() || '/api/v1',
    });
    pushToast('Server and proxy settings saved', 'success');
  };

  const toggleProvider = (id: string) => {
    const next = settings.epgProviders.map((p) =>
      p.id === id
        ? {
            ...p,
            enabled: !p.enabled,
            status: (!p.enabled ? 'demo_adapter' : 'disabled') as EpgProviderConfig['status'],
          }
        : p
    );
    updateSettings({ epgProviders: next });
  };

  const moveProviderPriority = (index: number, delta: -1 | 1) => {
    const next = [...settings.epgProviders];
    const target = index + delta;
    if (target < 0 || target >= next.length) return;
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    const normalized = next.map((p, idx) => ({ ...p, priority: idx + 1 }));
    updateSettings({ epgProviders: normalized });
  };

  const handleAddCustomProvider = (e: React.FormEvent) => {
    e.preventDefault();
    if (!customProviderName.trim() || !customProviderUrl.trim()) return;
    const nextProvider: EpgProviderConfig = {
      id: `custom-${Date.now()}`,
      name: customProviderName.trim(),
      type: 'custom_xmltv',
      enabled: true,
      priority: settings.epgProviders.length + 1,
      regions: customProviderRegions.trim() || 'Custom XMLTV',
      url: customProviderUrl.trim(),
      status: 'ready',
      channelsSupported: 0,
    };
    updateSettings({ epgProviders: [...settings.epgProviders, nextProvider] });
    setCustomProviderName('');
    setCustomProviderUrl('');
    pushToast(`Added custom XMLTV source "${nextProvider.name}"`, 'success');
  };

  const removeCustomProvider = (id: string) => {
    updateSettings({
      epgProviders: settings.epgProviders
        .filter((p) => p.id !== id)
        .map((p, idx) => ({ ...p, priority: idx + 1 })),
    });
    pushToast('Removed custom XMLTV source', 'info');
  };

  const handleExportBackup = () => {
    const payload = exportFullBackup();
    triggerFileDownload(
      `free-iptv-epg-backup-${new Date().toISOString().slice(0, 10)}.json`,
      payload,
      'application/json'
    );
    pushToast('Exported full workspace backup', 'success');
  };

  const handleImportBackup = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        const res = importFullBackup(reader.result);
        if (!res.ok) {
          pushToast('Backup restore failed', 'error', res.error);
        }
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  return (
    <div className="space-y-8 max-w-5xl">
      <div>
        <h1 className="text-2xl font-display font-bold tracking-tight text-neutral-900 dark:text-neutral-100">
          Settings
        </h1>
        <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">
          Configure appearance, self-hosted server endpoints, validation limits, EPG provider fallback order, and backups.
        </p>
      </div>

      {/* 1. Appearance & Defaults */}
      <section className="rounded-xl bg-white dark:bg-[#171A1D] border border-neutral-200 dark:border-[#242930] p-6 space-y-6">
        <div>
          <h2 className="text-base font-display font-semibold text-neutral-900 dark:text-neutral-100">
            Appearance & Regional Defaults
          </h2>
          <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
            Select your interface theme and default discovery preferences
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
          <div>
            <label className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-2">
              Interface Theme
            </label>
            <div className="grid grid-cols-3 gap-1.5 p-1 rounded-lg bg-neutral-100 dark:bg-[#111315] border border-neutral-200 dark:border-[#2A3038]">
              {(
                [
                  { id: 'dark', label: 'Dark', icon: Moon },
                  { id: 'light', label: 'Light', icon: Sun },
                  { id: 'system', label: 'System', icon: Monitor },
                ] as Array<{ id: ThemeMode; label: string; icon: React.ComponentType<{ className?: string }> }>
              ).map((opt) => {
                const Icon = opt.icon;
                const active = settings.theme === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => updateSettings({ theme: opt.id })}
                    className={`flex items-center justify-center gap-1.5 py-2 text-xs font-medium rounded-md transition-colors ${
                      active
                        ? 'bg-white dark:bg-[#232830] text-neutral-900 dark:text-neutral-100 shadow-xs'
                        : 'text-neutral-600 dark:text-neutral-400'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    <span>{opt.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-2">
              Default Country
            </label>
            <select
              value={settings.defaultCountryCode}
              onChange={(e) => updateSettings({ defaultCountryCode: e.target.value })}
              className="w-full px-3 py-2 text-sm rounded-lg bg-neutral-50 dark:bg-[#111315] border border-neutral-200 dark:border-[#2A3038]"
            >
              <option value="ALL">All Countries (Global)</option>
              {COUNTRIES.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.flag} {c.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-2">
              Default Language
            </label>
            <select
              value={settings.defaultLanguage}
              onChange={(e) => updateSettings({ defaultLanguage: e.target.value })}
              className="w-full px-3 py-2 text-sm rounded-lg bg-neutral-50 dark:bg-[#111315] border border-neutral-200 dark:border-[#2A3038]"
            >
              {['All', 'English', 'Spanish', 'German', 'French', 'Italian', 'Portuguese', 'Japanese', 'Korean', 'Dutch', 'Swedish', 'Hindi'].map(
                (lang) => (
                  <option key={lang} value={lang}>
                    {lang}
                  </option>
                )
              )}
            </select>
          </div>
        </div>
      </section>

      {/* 2. Server, Proxy & Docker Backend Connection */}
      <form
        onSubmit={handleSaveNetwork}
        className="rounded-xl bg-white dark:bg-[#171A1D] border border-neutral-200 dark:border-[#242930] p-6 space-y-5"
      >
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <Server className="w-5 h-5 text-emerald-500 mt-0.5 shrink-0" />
            <div>
              <h2 className="text-base font-display font-semibold text-neutral-900 dark:text-neutral-100">
                Self-Hosted Server & Backend API
              </h2>
              <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
                Configure your LAN/reverse-proxy host URL for permanent M3U & XMLTV links and relative API path for Docker deployments.
              </p>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="md:col-span-2">
            <label className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1.5">
              Server Base URL (used for deployed playlist links)
            </label>
            <input
              type="text"
              value={serverBaseUrl}
              onChange={(e) => setServerBaseUrl(e.target.value)}
              placeholder="http://192.168.1.50:8080"
              className="w-full px-3 py-2 text-sm font-mono rounded-lg bg-neutral-50 dark:bg-[#111315] border border-neutral-200 dark:border-[#2A3038]"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1.5">
              Relative API Base Path
            </label>
            <input
              type="text"
              value={apiBasePath}
              onChange={(e) => setApiBasePath(e.target.value)}
              placeholder="/api/v1"
              className="w-full px-3 py-2 text-sm font-mono rounded-lg bg-neutral-50 dark:bg-[#111315] border border-neutral-200 dark:border-[#2A3038]"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-4 pt-3 border-t border-neutral-200 dark:border-[#242930]">
          <div className="flex items-center gap-3">
            <span className="text-xs font-medium text-neutral-700 dark:text-neutral-300">
              Data Source Mode:
            </span>
            <div className="inline-flex p-0.5 rounded-lg bg-neutral-100 dark:bg-[#111315] border border-neutral-200 dark:border-[#2A3038]">
              {(
                [
                  { id: 'demo', label: 'Demonstration Mode (Local)' },
                  { id: 'backend', label: 'Python Backend API' },
                ] as Array<{ id: ApiConnectionMode; label: string }>
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => updateSettings({ apiMode: m.id })}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    settings.apiMode === m.id
                      ? 'bg-white dark:bg-[#232830] text-neutral-900 dark:text-neutral-100 shadow-xs'
                      : 'text-neutral-600 dark:text-neutral-400'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          <button
            type="submit"
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white whitespace-nowrap"
          >
            <Save className="w-3.5 h-3.5" />
            <span>Save Server Settings</span>
          </button>
        </div>
      </form>

      {/* 3. Refresh & Stream Validation Limits */}
      <section className="rounded-xl bg-white dark:bg-[#171A1D] border border-neutral-200 dark:border-[#242930] p-6 space-y-5">
        <div>
          <h2 className="text-base font-display font-semibold text-neutral-900 dark:text-neutral-100">
            Refresh Schedule & Validation Limits
          </h2>
          <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
            Default settings applied to new deployments and background validation sweeps
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
          <div>
            <label className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1.5">
              Default EPG Duration
            </label>
            <select
              value={settings.defaultEpgDurationDays}
              onChange={(e) =>
                updateSettings({ defaultEpgDurationDays: Number(e.target.value) as EpgDurationDays })
              }
              className="w-full px-3 py-2 text-sm rounded-lg bg-neutral-50 dark:bg-[#111315] border border-neutral-200 dark:border-[#2A3038]"
            >
              <option value={1}>1 day (24h)</option>
              <option value={3}>3 days (72h)</option>
              <option value={7}>7 days (168h)</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1.5">
              Auto-Refresh Interval
            </label>
            <select
              value={settings.autoRefreshIntervalHours}
              onChange={(e) =>
                updateSettings({
                  autoRefreshIntervalHours: Number(e.target.value) as RefreshIntervalHours,
                })
              }
              className="w-full px-3 py-2 text-sm rounded-lg bg-neutral-50 dark:bg-[#111315] border border-neutral-200 dark:border-[#2A3038]"
            >
              <option value={6}>Every 6 hours</option>
              <option value={12}>Every 12 hours</option>
              <option value={24}>Every 24 hours</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1.5">
              Stream Timeout ({settings.streamValidationTimeoutSec}s)
            </label>
            <input
              type="range"
              min={3}
              max={20}
              value={settings.streamValidationTimeoutSec}
              onChange={(e) =>
                updateSettings({ streamValidationTimeoutSec: Number(e.target.value) })
              }
              className="w-full accent-emerald-600 mt-2"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1.5">
              Concurrent Probes ({settings.concurrentValidationLimit})
            </label>
            <input
              type="range"
              min={1}
              max={16}
              value={settings.concurrentValidationLimit}
              onChange={(e) =>
                updateSettings({ concurrentValidationLimit: Number(e.target.value) })
              }
              className="w-full accent-emerald-600 mt-2"
            />
          </div>
        </div>

        {/* Default Smart EPG Matching Mode */}
        <div className="pt-5 border-t border-neutral-200 dark:border-[#242930] space-y-3">
          <div>
            <h3 className="text-sm font-display font-semibold text-neutral-900 dark:text-neutral-100">
              Default Smart EPG Matching Mode
            </h3>
            <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
              Controls how EPG sources are assigned globally and for playlists without an independent override. Incompatible regional feeds are never auto-assigned, and locked mappings are always preserved.
            </p>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {(
              [
                {
                  id: 'automatic',
                  title: 'Automatic',
                  desc: 'Assign only high-confidence, validated exact feed matches with matching country, region, and timezone.',
                },
                {
                  id: 'review_required',
                  title: 'Review required',
                  desc: 'Rank and suggest candidate EPG sources, then wait for explicit user approval before applying.',
                },
                {
                  id: 'manual',
                  title: 'Manual',
                  desc: 'Let users select and lock every EPG source manually without automatic assignments.',
                },
              ] as Array<{ id: EpgMatchingMode; title: string; desc: string }>
            ).map((modeOpt) => {
              const active = settings.epgMatchingMode === modeOpt.id;
              return (
                <button
                  key={modeOpt.id}
                  type="button"
                  onClick={() => {
                    updateSettings({ epgMatchingMode: modeOpt.id });
                    pushToast(`Default Smart EPG mode set to ${modeOpt.title}`, 'success');
                  }}
                  className={`text-left p-3.5 rounded-xl border transition-colors ${
                    active
                      ? 'border-emerald-500 bg-emerald-500/8 dark:bg-emerald-500/10'
                      : 'border-neutral-200 dark:border-[#2A3038] bg-neutral-50/70 dark:bg-[#111315] hover:border-neutral-300 dark:hover:border-[#3A424D]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-neutral-900 dark:text-neutral-100">
                      {modeOpt.title}
                    </span>
                    <span
                      className={`text-[11px] font-medium ${
                        active ? 'text-emerald-600 dark:text-emerald-400' : 'text-neutral-400'
                      }`}
                    >
                      {active ? 'Active' : 'Select'}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400 leading-relaxed">
                    {modeOpt.desc}
                  </p>
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {/* 4. EPG Provider Management */}
      <section className="rounded-xl bg-white dark:bg-[#171A1D] border border-neutral-200 dark:border-[#242930] overflow-hidden">
        <div className="p-6 border-b border-neutral-200 dark:border-[#242930]">
          <h2 className="text-base font-display font-semibold text-neutral-900 dark:text-neutral-100">
            EPG Providers & Fallback Priority
          </h2>
          <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
            Ordered fallback chain queried by the backend EPG worker. Enable, reorder, or register custom XMLTV URLs.
          </p>
        </div>

        <div className="divide-y divide-neutral-200 dark:divide-[#242930]">
          {settings.epgProviders.map((prov, idx) => (
            <div
              key={prov.id}
              className="px-6 py-3.5 flex flex-wrap items-center justify-between gap-4 hover:bg-neutral-50/70 dark:hover:bg-[#1B1F24]"
            >
              <div className="flex items-center gap-3.5 min-w-0 flex-1">
                <span className="font-mono tabular-nums text-xs text-neutral-400 w-5">
                  #{prov.priority}
                </span>
                <input
                  type="checkbox"
                  checked={prov.enabled}
                  onChange={() => toggleProvider(prov.id)}
                  aria-label={`Enable ${prov.name}`}
                  className="w-4 h-4 rounded accent-emerald-600 cursor-pointer"
                />
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
                      {prov.name}
                    </span>
                    <span className="text-xs text-neutral-400">·</span>
                    <span className="text-xs text-neutral-500 dark:text-neutral-400 truncate">
                      {prov.regions}
                    </span>
                  </div>
                  {prov.url && (
                    <p className="text-xs font-mono text-neutral-400 truncate mt-0.5">{prov.url}</p>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-3 shrink-0">
                <span className="text-xs font-mono tabular-nums text-neutral-500 dark:text-neutral-400 hidden sm:inline">
                  {prov.channelsSupported > 0
                    ? `${prov.channelsSupported.toLocaleString()} ch`
                    : 'Custom XMLTV'}
                </span>
                <span
                  className={`text-xs font-medium ${
                    prov.enabled
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-neutral-400'
                  }`}
                >
                  {prov.enabled ? 'Enabled' : 'Disabled'}
                </span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => moveProviderPriority(idx, -1)}
                    disabled={idx === 0}
                    className="p-1 rounded hover:bg-neutral-200/70 dark:hover:bg-[#272C33] disabled:opacity-30"
                    title="Increase priority"
                  >
                    <ArrowUp className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => moveProviderPriority(idx, 1)}
                    disabled={idx === settings.epgProviders.length - 1}
                    className="p-1 rounded hover:bg-neutral-200/70 dark:hover:bg-[#272C33] disabled:opacity-30"
                    title="Decrease priority"
                  >
                    <ArrowDown className="w-3.5 h-3.5" />
                  </button>
                  {prov.type === 'custom_xmltv' && (
                    <button
                      type="button"
                      onClick={() => removeCustomProvider(prov.id)}
                      className="p-1 rounded text-neutral-400 hover:text-rose-600"
                      title="Remove custom source"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>

        {/* Add Custom XMLTV Source */}
        <form
          onSubmit={handleAddCustomProvider}
          className="p-5 bg-neutral-50/80 dark:bg-[#14171A] border-t border-neutral-200 dark:border-[#242930] grid grid-cols-1 sm:grid-cols-12 gap-3 items-end"
        >
          <div className="sm:col-span-3">
            <label className="block text-xs font-medium mb-1">Custom Source Name</label>
            <input
              type="text"
              value={customProviderName}
              onChange={(e) => setCustomProviderName(e.target.value)}
              placeholder="Local Antenna XMLTV"
              className="w-full px-3 py-1.5 text-xs rounded-lg bg-white dark:bg-[#111315] border border-neutral-200 dark:border-[#2A3038]"
            />
          </div>
          <div className="sm:col-span-5">
            <label className="block text-xs font-medium mb-1">XMLTV Endpoint URL (.xml or .xml.gz)</label>
            <input
              type="url"
              value={customProviderUrl}
              onChange={(e) => setCustomProviderUrl(e.target.value)}
              placeholder="http://192.168.1.50:8080/epg/custom.xml"
              className="w-full px-3 py-1.5 text-xs font-mono rounded-lg bg-white dark:bg-[#111315] border border-neutral-200 dark:border-[#2A3038]"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="block text-xs font-medium mb-1">Region Label</label>
            <input
              type="text"
              value={customProviderRegions}
              onChange={(e) => setCustomProviderRegions(e.target.value)}
              className="w-full px-3 py-1.5 text-xs rounded-lg bg-white dark:bg-[#111315] border border-neutral-200 dark:border-[#2A3038]"
            />
          </div>
          <div className="sm:col-span-2">
            <button
              type="submit"
              className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Source</span>
            </button>
          </div>
        </form>
      </section>

      {/* 5. Optional Authentication & Backup / Storage */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Optional Auth */}
        <section className="rounded-xl bg-white dark:bg-[#171A1D] border border-neutral-200 dark:border-[#242930] p-6 space-y-4">
          <div className="flex items-start gap-3">
            <Lock className="w-5 h-5 text-emerald-500 mt-0.5 shrink-0" />
            <div>
              <h2 className="text-base font-display font-semibold text-neutral-900 dark:text-neutral-100">
                Optional Local Authentication
              </h2>
              <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
                Protect the admin UI on shared home networks without external cloud accounts.
              </p>
            </div>
          </div>

          <label className="flex items-center justify-between gap-4 pt-2 cursor-pointer">
            <span className="text-sm font-medium text-neutral-800 dark:text-neutral-200">
              Require local username & password on backend
            </span>
            <input
              type="checkbox"
              checked={settings.authEnabled}
              onChange={(e) => updateSettings({ authEnabled: e.target.checked })}
              className="w-4 h-4 accent-emerald-600"
            />
          </label>

          {settings.authEnabled && (
            <div className="pt-2 space-y-2">
              <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400">
                Admin Username
              </label>
              <input
                type="text"
                value={settings.authUsername}
                onChange={(e) => updateSettings({ authUsername: e.target.value })}
                className="w-full px-3 py-2 text-sm font-mono rounded-lg bg-neutral-50 dark:bg-[#111315] border border-neutral-200 dark:border-[#2A3038]"
              />
              <p className="text-[11px] text-neutral-500">
                Password hashes are configured via Docker environment variable <code className="font-mono">ADMIN_PASSWORD_HASH</code> on the Python server.
              </p>
            </div>
          )}
        </section>

        {/* Backup, Restore & Storage */}
        <section className="rounded-xl bg-white dark:bg-[#171A1D] border border-neutral-200 dark:border-[#242930] p-6 space-y-4">
          <div className="flex items-start gap-3">
            <HardDrive className="w-5 h-5 text-emerald-500 mt-0.5 shrink-0" />
            <div>
              <h2 className="text-base font-display font-semibold text-neutral-900 dark:text-neutral-100">
                Backup, Restore & Storage
              </h2>
              <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
                Export or restore all playlists, deployment configurations, and EPG provider preferences.
              </p>
            </div>
          </div>

          <div className="p-3.5 rounded-lg bg-neutral-50 dark:bg-[#111315] border border-neutral-200 dark:border-[#272C33] space-y-2 text-xs">
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-neutral-600 dark:text-neutral-400">
                <Database className="w-3.5 h-3.5" />
                Local Workspace Storage
              </span>
              <span className="font-mono tabular-nums font-medium text-neutral-900 dark:text-neutral-100">
                {storageInfo.kb} KB / 5,120 KB ({storageInfo.pct}%)
              </span>
            </div>
            <div className="h-1.5 w-full rounded-full bg-neutral-200 dark:bg-[#272C33] overflow-hidden">
              <div
                className="h-full bg-emerald-500"
                style={{ width: `${Math.max(2, storageInfo.pct)}%` }}
              />
            </div>
            <p className="text-[11px] text-neutral-500 tabular-nums">
              {channels.length} catalog channels · {playlists.length} playlists · {deployments.length} deployments
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              onClick={handleExportBackup}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export Config Backup</span>
            </button>

            <label className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-neutral-200 dark:border-[#2D333B] text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-[#232830] cursor-pointer whitespace-nowrap">
              <Upload className="w-3.5 h-3.5" />
              <span>Import Backup</span>
              <input type="file" accept=".json" onChange={handleImportBackup} className="hidden" />
            </label>

            <button
              type="button"
              onClick={() => setResetConfirmOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 whitespace-nowrap"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Reset Demo Data</span>
            </button>
          </div>
        </section>
      </div>

      <ConfirmDialog
        open={resetConfirmOpen}
        title="Reset demonstration workspace?"
        description="This restores the default demonstration channels, playlists, deployments, and preferences. Export a backup first if you want to keep custom playlists."
        confirmLabel="Reset Workspace"
        destructive
        onCancel={() => setResetConfirmOpen(false)}
        onConfirm={() => {
          resetDemoWorkspace();
          setResetConfirmOpen(false);
        }}
      />
    </div>
  );
};
