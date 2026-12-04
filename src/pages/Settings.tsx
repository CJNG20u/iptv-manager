import { BulkEpgSettings } from '../components/BulkEpgSettings';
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
    refreshCatalog,
    countries: COUNTRIES,
    pushToast,
  } = useApp();

  const [serverBaseUrl, setServerBaseUrl] = useState(settings.serverBaseUrl);
  const handleSaveNetwork = (event: React.FormEvent) => {
    event.preventDefault();
    const value = serverBaseUrl.trim().replace(/\/+$/, '') || window.location.origin;
    try {
      const url = new URL(value);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
          url.pathname !== '/' || url.search || url.hash) throw new Error();
      updateSettings({ serverBaseUrl: url.origin });
    } catch {
      pushToast('Enter an HTTP or HTTPS server origin without a path', 'error');
    }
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
                Configure your LAN/reverse-proxy host URL for permanent M3U & XMLTV links. The API uses the same origin.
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
              value="/api/v1"
              readOnly
              placeholder="/api/v1"
              className="w-full px-3 py-2 text-sm font-mono rounded-lg bg-neutral-50 dark:bg-[#111315] border border-neutral-200 dark:border-[#2A3038]"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-4 pt-3 border-t border-neutral-200 dark:border-[#242930]">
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
              max={4}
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
          <label className="flex items-start gap-3 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={settings.includeInternationalFeeds}
              onChange={(e) => updateSettings({ includeInternationalFeeds: e.target.checked })}
              className="mt-0.5 w-4 h-4 rounded accent-emerald-600"
            />
            <span>
              <span className="block text-sm font-display font-semibold text-neutral-900 dark:text-neutral-100">
                Include international feeds by default
              </span>
              <span className="block text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
                Disabled by default. Discovery always filters by the feed's actual IPTV-org broadcast country.
                Enable this to deliberately widen results beyond the selected countries and include
                region-only international feeds.
              </span>
            </span>
          </label>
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

      <section className="rounded-xl bg-white dark:bg-[#171A1D] border border-neutral-200 dark:border-[#242930] p-6 space-y-3">
        <h2 className="text-base font-display font-semibold">EPG Providers</h2>
        <p className="text-xs text-neutral-500">Use Smart EPG Matching on a playlist item to review exact feed candidates, add an XMLTV source and set provider fallback order.</p>
        <button type="button" onClick={refreshCatalog}
          className="px-3 py-2 text-xs font-medium rounded-lg border border-neutral-200 dark:border-[#2D333B]">Refresh IPTV-org Catalog</button>
      </section>
      <BulkEpgSettings />
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="rounded-xl bg-white dark:bg-[#171A1D] border border-neutral-200 dark:border-[#242930] p-6 space-y-3">
          <h2 className="text-base font-display font-semibold">Administrator Authentication</h2>
          <p className="text-xs text-neutral-500">
            {settings.authEnabled ? `Enabled for ${settings.authUsername}` : 'Disabled'}
          </p>
          <p className="text-xs text-neutral-500">Set ADMIN_PASSWORD in the Compose environment to require administrator credentials.</p>
        </section>
        <section className="rounded-xl bg-white dark:bg-[#171A1D] border border-neutral-200 dark:border-[#242930] p-6 space-y-3">
          <h2 className="text-base font-display font-semibold">Workspace Backup</h2>
          <p className="text-xs text-neutral-500">{playlists.length} playlists · {deployments.length} deployments</p>
          <p className="text-xs text-neutral-500">Download a SQLite snapshot. See the README for the offline restore procedure.</p>
          <a href="/api/v1/backup" download className="inline-flex items-center gap-2 px-3 py-2 rounded-lg bg-emerald-600 text-white text-xs font-semibold">
            <Download className="w-4 h-4" /> Download Database Backup
          </a>
        </section>
      </div>
    </div>
  );
};
