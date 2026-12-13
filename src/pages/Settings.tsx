import { BulkEpgSettings } from '../components/BulkEpgSettings';
import React, { useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  Database,
  Download,
  HardDrive,
  Lock,
  Plus,
  RotateCcw,
  Save,
  Server,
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
} from '../types/iptv';
import { THEMES } from '../services/theme';

export const Settings: React.FC = () => {
  const {
    settings,
    updateSettings,
    theme,
    setTheme,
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
        <div className="mb-2 inline-flex items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1 text-[10px] font-semibold uppercase tracking-[0.16em] text-[var(--muted)]">
          <span className="h-1.5 w-1.5 rounded-full bg-[var(--primary)]" /> Workspace configuration
        </div>
        <h1 className="font-display text-2xl font-bold tracking-tight text-[var(--text)] sm:text-3xl">
          Settings
        </h1>
        <p className="mt-1.5 text-sm text-[var(--muted)]">
          Configure appearance, self-hosted server endpoints, validation limits, EPG provider fallback order, and backups.
        </p>
      </div>

      {/* 1. Appearance & Defaults */}
      <section className="premium-card space-y-6 p-6">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="font-display text-base font-semibold text-[var(--text)]">
              Appearance & Regional Defaults
            </h2>
            <p className="mt-0.5 text-xs text-[var(--muted)]">
              Choose a complete interface theme and set default discovery preferences. Selection is saved in this browser.
            </p>
          </div>
          <span className="badge-soft hidden sm:inline-flex">{THEMES.find((option) => option.id === theme)?.label ?? 'Midnight Purple'}</span>
        </div>

        <div>
          <label className="mb-2 block text-xs font-semibold text-[var(--text-secondary)]">
            Interface Theme
          </label>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4" role="radiogroup" aria-label="Interface theme">
            {THEMES.map((option) => {
              const active = theme === option.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  aria-pressed={active}
                  onClick={() => setTheme(option.id)}
                  className="theme-preview p-3 text-left"
                >
                  <span
                    className="mb-3 flex h-20 overflow-hidden rounded-lg border border-[var(--border)]"
                    style={{ background: option.preview.background }}
                    aria-hidden="true"
                  >
                    <span className="m-2 flex w-1/3 flex-col justify-between rounded-md p-2" style={{ background: option.preview.surface }}>
                      <span className="h-1.5 w-6 rounded-full" style={{ background: option.preview.primary }} />
                      <span className="space-y-1">
                        <span className="block h-1 w-full rounded-full opacity-30" style={{ background: option.preview.text }} />
                        <span className="block h-1 w-2/3 rounded-full opacity-20" style={{ background: option.preview.text }} />
                      </span>
                    </span>
                    <span className="m-2 ml-0 flex flex-1 flex-col justify-between rounded-md p-2" style={{ background: option.preview.surface }}>
                      <span className="flex items-center gap-1">
                        <span className="h-3 w-3 rounded-full" style={{ background: option.preview.primary }} />
                        <span className="h-1 w-8 rounded-full opacity-45" style={{ background: option.preview.text }} />
                      </span>
                      <span className="flex items-end gap-1">
                        <span className="h-4 flex-1 rounded-t-sm" style={{ background: option.preview.primary, opacity: 0.7 }} />
                        <span className="h-6 flex-1 rounded-t-sm" style={{ background: option.preview.secondary, opacity: 0.7 }} />
                        <span className="h-3 flex-1 rounded-t-sm" style={{ background: option.preview.primary, opacity: 0.45 }} />
                      </span>
                    </span>
                  </span>
                  <span className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[var(--text)]">{option.label}</span>
                    {active && <Check className="h-3.5 w-3.5 text-[var(--primary)]" />}
                  </span>
                  <span className="mt-1 block text-[11px] leading-4 text-[var(--muted)]">{option.description}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-5 border-t border-[var(--border)] pt-5 md:grid-cols-2">
          <div>
            <label className="mb-2 block text-xs font-semibold text-[var(--text-secondary)]">
              Default Country
            </label>
            <select
              value={settings.defaultCountryCode}
              onChange={(event) => updateSettings({ defaultCountryCode: event.target.value })}
              className="input-premium"
            >
              <option value="ALL">All Countries (Global)</option>
              {COUNTRIES.map((country) => (
                <option key={country.code} value={country.code}>
                  {country.flag} {country.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-2 block text-xs font-semibold text-[var(--text-secondary)]">
              Default Language
            </label>
            <select
              value={settings.defaultLanguage}
              onChange={(event) => updateSettings({ defaultLanguage: event.target.value })}
              className="input-premium"
            >
              {['All', 'English', 'Spanish', 'German', 'French', 'Italian', 'Portuguese', 'Japanese', 'Korean', 'Dutch', 'Swedish', 'Hindi'].map(
                (language) => (
                  <option key={language} value={language}>{language}</option>
                ),
              )}
            </select>
          </div>
        </div>
      </section>

      {/* 2. Server, Proxy & Docker Backend Connection */}
      <form
        onSubmit={handleSaveNetwork}
        className="premium-card space-y-5 p-6"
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
      <section className="premium-card space-y-5 p-6">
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

          <div>
            <label className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1.5">
              Verified Recheck (hours)
            </label>
            <input
              type="number"
              min={1}
              max={168}
              value={settings.streamRevalidateWorkingHours}
              onChange={(e) => {
                const value = Number(e.target.value);
                if (Number.isFinite(value) && value >= 1 && value <= 168) updateSettings({ streamRevalidateWorkingHours: value });
              }}
              className="w-full px-3 py-2 text-sm rounded-lg bg-neutral-50 dark:bg-[#111315] border border-neutral-200 dark:border-[#2A3038]"
            />
            <p className="mt-1 text-[11px] text-neutral-500 dark:text-neutral-400">
              Working streams are rechecked every 24 hours by default.
            </p>
          </div>

          <div>
            <label className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1.5">
              Unstable Recheck (hours)
            </label>
            <input
              type="number"
              min={1}
              max={24}
              value={settings.streamRevalidateUnstableHours}
              onChange={(e) => {
                const value = Number(e.target.value);
                if (Number.isFinite(value) && value >= 1 && value <= 24) updateSettings({ streamRevalidateUnstableHours: value });
              }}
              className="w-full px-3 py-2 text-sm rounded-lg bg-neutral-50 dark:bg-[#111315] border border-neutral-200 dark:border-[#2A3038]"
            />
            <p className="mt-1 text-[11px] text-neutral-500 dark:text-neutral-400">
              Streams with prior failures or low reliability are rechecked more often.
            </p>
          </div>

          <div>
            <label className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1.5">
              Failed Backoff Base (minutes)
            </label>
            <input
              type="number"
              min={15}
              max={240}
              value={settings.streamFailedBackoffMinutes}
              onChange={(e) => {
                const value = Number(e.target.value);
                if (Number.isFinite(value) && value >= 15 && value <= 240) updateSettings({ streamFailedBackoffMinutes: value });
              }}
              className="w-full px-3 py-2 text-sm rounded-lg bg-neutral-50 dark:bg-[#111315] border border-neutral-200 dark:border-[#2A3038]"
            />
            <p className="mt-1 text-[11px] text-neutral-500 dark:text-neutral-400">
              Failed streams retry with exponential backoff up to {settings.streamFailedBackoffMaxHours}h.
            </p>
          </div>

          <div>
            <label className="flex items-start gap-2 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={settings.epgAuditEnabled === true}
                onChange={(e) => updateSettings({ epgAuditEnabled: e.target.checked })}
                className="mt-0.5 w-4 h-4 rounded accent-emerald-600"
              />
              <span>
                <span className="block text-xs font-medium text-neutral-700 dark:text-neutral-300">
                  Scheduled EPG accuracy audit
                </span>
                <span className="mt-0.5 block text-[11px] text-neutral-500 dark:text-neutral-400">
                  Audit cached mapping evidence periodically. Audit-only; never changes mappings.
                </span>
              </span>
            </label>
          </div>

          <div>
            <label className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1.5">
              EPG Audit Interval (hours)
            </label>
            <input
              type="number"
              min={1}
              max={168}
              value={settings.epgAuditIntervalHours ?? 24}
              onChange={(e) => {
                const value = Number(e.target.value);
                if (Number.isFinite(value) && value >= 1 && value <= 168) updateSettings({ epgAuditIntervalHours: value });
              }}
              className="w-full px-3 py-2 text-sm rounded-lg bg-neutral-50 dark:bg-[#111315] border border-neutral-200 dark:border-[#2A3038]"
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

      <section className="premium-card space-y-3 p-6">
        <h2 className="text-base font-display font-semibold">EPG Providers</h2>
        <p className="text-xs text-neutral-500">Use Smart EPG Matching on a playlist item to review exact feed candidates, add an XMLTV source and set provider fallback order.</p>
        <button type="button" onClick={refreshCatalog}
          className="px-3 py-2 text-xs font-medium rounded-lg border border-neutral-200 dark:border-[#2D333B]">Refresh IPTV-org Catalog</button>
      </section>
      <BulkEpgSettings />
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="premium-card space-y-3 p-6">
          <h2 className="text-base font-display font-semibold">Administrator Authentication</h2>
          <p className="text-xs text-neutral-500">
            {settings.authEnabled ? `Enabled for ${settings.authUsername}` : 'Disabled'}
          </p>
          <p className="text-xs text-neutral-500">Set ADMIN_PASSWORD in the Compose environment to require administrator credentials.</p>
        </section>
        <section className="premium-card space-y-3 p-6">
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
