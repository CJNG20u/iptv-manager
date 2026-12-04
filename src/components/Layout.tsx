import React, { useState } from 'react';
import {
  Activity,
  CalendarRange,
  ChevronLeft,
  ChevronRight,
  Compass,
  Download,
  LayoutDashboard,
  ListVideo,
  Menu,
  Palette,
  Radio,
  Rocket,
  Settings as SettingsIcon,
  WifiOff,
  X,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { PAGE_NAVIGATION, PAGE_TITLES } from '../services/navigation';
import { usePwa } from '../services/pwa';
import { THEMES, nextTheme } from '../services/theme';
import { PageId } from '../types/iptv';

const NAV_ICONS: Record<PageId, React.ComponentType<{ className?: string }>> = {
  dashboard: LayoutDashboard,
  discover: Compass,
  playlists: ListVideo,
  epg: CalendarRange,
  deployments: Rocket,
  logs: Activity,
  settings: SettingsIcon,
};

const NAV_ITEMS = PAGE_NAVIGATION.map(item => ({ ...item, icon: NAV_ICONS[item.id] }));

export const Layout: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const {
    activePage,
    setActivePage,
    theme,
    setTheme,
    settings,
    jobs,
    toasts,
    dismissToast,
    playlists,
    deployments,
    pushToast,
  } = useApp();
  const { updateReady, applyUpdate, installAvailable, promptInstall, offline } = usePwa();

  const [collapsed, setCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const runningJobs = jobs.filter((job) => job.status === 'running');
  const themeDefinition = THEMES.find(candidate => candidate.id === theme) ?? THEMES[0];

  const handleNavClick = (id: PageId) => {
    setActivePage(id);
    setMobileMenuOpen(false);
  };

  const handleInstall = async () => {
    if (await promptInstall()) {
      pushToast('IPTV Manager installed', 'success', 'Launch it from your home screen or app launcher.');
    }
  };

  const renderSidebarContent = (isMobile = false) => {
    const isNarrow = !isMobile && collapsed;
    return (
      <div className="flex h-full flex-col border-r border-[var(--border)] bg-[var(--sidebar)]">
        <div className="flex h-[72px] shrink-0 items-center justify-between border-b border-[var(--border)] px-3.5">
          <button
            onClick={() => handleNavClick('dashboard')}
            className="flex min-w-0 items-center gap-2.5 rounded-xl text-left"
            aria-label="Open dashboard"
          >
            <div className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[image:var(--gradient-brand)] text-white shadow-[0_12px_28px_-14px_color-mix(in_srgb,var(--primary)_80%,transparent)]">
              <Radio className="h-[18px] w-[18px]" />
              <span className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full border-2 border-[var(--sidebar)] bg-[var(--success)]" />
            </div>
            {!isNarrow && (
              <span className="min-w-0">
                <span className="block truncate font-display text-[15px] font-bold tracking-tight text-[var(--text)]">
                  IPTV Manager
                </span>
                <span className="block text-[9px] font-semibold uppercase tracking-[0.18em] text-[var(--muted)]">
                  EPG Control Center
                </span>
              </span>
            )}
          </button>

          {isMobile ? (
            <button
              onClick={() => setMobileMenuOpen(false)}
              className="btn-ghost p-1.5"
              aria-label="Close navigation menu"
            >
              <X className="h-5 w-5" />
            </button>
          ) : (
            <button
              onClick={() => setCollapsed((value) => !value)}
              className="btn-ghost p-1.5"
              aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            >
              {collapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronLeft className="h-4 w-4" />}
            </button>
          )}
        </div>

        <nav className={`flex-1 space-y-1 overflow-y-auto py-4 ${isNarrow ? 'px-2' : 'px-3'}`} aria-label="Main navigation">
          {!isNarrow && (
            <p className="mb-2 px-3 text-[10px] font-semibold uppercase tracking-[0.16em] text-[var(--muted)]">
              Workspace
            </p>
          )}
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activePage === item.id;
            const count =
              item.id === 'playlists' ? playlists.length
                : item.id === 'deployments' ? deployments.length
                  : item.id === 'logs' && runningJobs.length > 0 ? runningJobs.length
                    : null;

            return (
              <button
                key={item.id}
                onClick={() => handleNavClick(item.id)}
                title={isNarrow ? item.label : undefined}
                aria-current={active ? 'page' : undefined}
                className={`sidebar-nav-item ${active ? 'sidebar-nav-item-active' : ''} ${isNarrow ? 'justify-center px-2' : ''}`}
              >
                <Icon className={`sidebar-nav-icon h-[17px] w-[17px] shrink-0 ${active ? 'text-[var(--accent)]' : ''}`} />
                {!isNarrow && (
                  <>
                    <span className="flex-1 truncate text-left">{item.label}</span>
                    {count !== null && (
                      <span className={`min-w-5 rounded-full px-1.5 py-0.5 text-center font-mono text-[10px] ${
                        item.id === 'logs' && runningJobs.length > 0
                          ? 'bg-[var(--primary-soft)] text-[var(--primary)]'
                          : 'bg-[var(--surface-muted)] text-[var(--muted)]'
                      }`}>
                        {count}
                      </span>
                    )}
                  </>
                )}
              </button>
            );
          })}
        </nav>

        {runningJobs.length > 0 && !isNarrow && (
          <div className="mx-3 mb-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="truncate text-[11px] font-semibold text-[var(--text-secondary)]">
                {runningJobs[0].title}
              </span>
              <span className="shrink-0 font-mono text-[10px] text-[var(--primary)]">
                {runningJobs[0].progress}%
              </span>
            </div>
            <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-[var(--surface-muted)]">
              <div
                className="h-full rounded-full bg-[image:var(--gradient-primary)] transition-all duration-300"
                style={{ width: `${runningJobs[0].progress}%` }}
              />
            </div>
            <button
              onClick={() => handleNavClick('logs')}
              className="mt-2 text-[10px] font-semibold text-[var(--muted)] transition-colors hover:text-[var(--primary)]"
            >
              {runningJobs.length} active task{runningJobs.length === 1 ? '' : 's'} →
            </button>
          </div>
        )}

        {!isNarrow && (
          <div className="border-t border-[var(--border)] px-4 py-3">
            <div className="flex items-center justify-between gap-2 text-[10px]">
              <span className="flex items-center gap-1.5 text-[var(--muted)]">
                <span className="h-1.5 w-1.5 rounded-full bg-[var(--success)] shadow-[0_0_8px_var(--success)]" />
                Manager API
              </span>
              <span className="truncate font-mono text-[10px] text-[var(--muted)]">{settings.apiBasePath}</span>
            </div>
            <div className="mt-1.5 flex items-center gap-1.5 text-[10px] text-[var(--muted)]">
              <span className="font-mono">{runningJobs.length ? `${runningJobs.length} running` : 'Idle'}</span>
              <span className="text-[var(--border-strong)]">·</span>
              <span>{playlists.length} playlists</span>
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="premium-shell flex min-h-screen">
      <aside
        className={`sticky top-0 hidden h-screen shrink-0 transition-[width] duration-200 lg:block ${
          collapsed ? 'w-[72px]' : 'w-[258px]'
        }`}
      >
        {renderSidebarContent(false)}
      </aside>

      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-black/65 backdrop-blur-sm"
            onClick={() => setMobileMenuOpen(false)}
            aria-hidden="true"
          />
          <div className="premium-enter relative z-10 h-full w-[280px] max-w-[86vw] rounded-r-2xl shadow-2xl">
            {renderSidebarContent(true)}
          </div>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="glass-panel sticky top-0 z-30 flex h-[72px] items-center justify-between gap-4 border-x-0 border-t-0 px-4 sm:px-6 lg:px-8">
          <div className="flex min-w-0 items-center gap-3">
            <button
              onClick={() => setMobileMenuOpen(true)}
              className="btn-ghost -ml-1 p-2 lg:hidden"
              aria-label="Open navigation menu"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="flex min-w-0 items-center gap-2 text-sm">
              <span className="hidden whitespace-nowrap text-[var(--muted)] sm:inline">IPTV Manager</span>
              <span className="hidden text-[var(--border-strong)] sm:inline">/</span>
              <span className="truncate font-display font-semibold text-[var(--text)]">{PAGE_TITLES[activePage]}</span>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {offline && (
              <span className="hidden items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[10px] font-semibold text-[var(--warning)] sm:inline-flex" role="status">
                <WifiOff className="h-3.5 w-3.5" /> Offline
              </span>
            )}
            {installAvailable && (
              <button onClick={handleInstall} className="btn-secondary px-2.5 py-2" aria-label="Install IPTV Manager app">
                <Download className="h-4 w-4 text-[var(--secondary)]" />
                <span className="hidden text-[11px] md:inline">Install app</span>
              </button>
            )}
            <button
              onClick={() => setTheme(nextTheme(theme))}
              className="btn-secondary px-2.5 py-2"
              aria-label={`Current theme: ${themeDefinition.label}. Switch theme.`}
              title={`Theme: ${themeDefinition.label} — click to switch`}
            >
              <Palette className="h-4 w-4 text-[var(--accent)]" />
              <span className="hidden text-[11px] md:inline">{themeDefinition.label}</span>
            </button>

            {activePage !== 'discover' ? (
              <button onClick={() => setActivePage('discover')} className="btn-primary">
                <Compass className="h-4 w-4" />
                <span className="hidden sm:inline">Discover Channels</span>
                <span className="sm:hidden">Discover</span>
              </button>
            ) : (
              <button onClick={() => setActivePage('playlists')} className="btn-secondary">
                <ListVideo className="h-4 w-4" />
                <span className="hidden sm:inline">My Playlists</span>
              </button>
            )}
          </div>
        </header>

        <main className="safe-page-bottom mx-auto w-full max-w-[1500px] flex-1 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
          {children}
        </main>
      </div>

      {updateReady && (
        <div className="premium-enter fixed bottom-[max(1rem,env(safe-area-inset-bottom))] left-4 z-50 w-[min(92vw,26rem)] sm:left-6" role="status" aria-live="polite">
          <div className="premium-dialog flex items-start justify-between gap-3 p-4">
            <div>
              <p className="text-sm font-semibold text-[var(--text)]">Update available</p>
              <p className="mt-0.5 text-xs text-[var(--muted)]">A new IPTV Manager version is ready. Reload to apply it safely.</p>
            </div>
            <button onClick={() => void applyUpdate()} className="btn-primary shrink-0 px-3 py-1.5 text-[11px]">Reload</button>
          </div>
        </div>
      )}

      {toasts.length > 0 && (
        <div className="pointer-events-none fixed bottom-4 right-4 z-50 flex w-full max-w-sm flex-col gap-2 px-4 sm:px-0" aria-live="polite">
          {toasts.map((toast) => (
            <div key={toast.id} className="premium-enter glass-panel pointer-events-auto flex items-start justify-between gap-3 rounded-xl border border-[var(--border-strong)] p-3.5 shadow-[var(--shadow-popover)]">
              <div className="min-w-0">
                <p className={`text-sm font-semibold ${
                  toast.tone === 'success' ? 'text-[var(--success)]'
                    : toast.tone === 'error' ? 'text-[var(--danger)]'
                      : toast.tone === 'warning' ? 'text-[var(--warning)]'
                        : 'text-[var(--text)]'
                }`}>
                  {toast.title}
                </p>
                {toast.description && <p className="mt-0.5 text-xs text-[var(--muted)]">{toast.description}</p>}
              </div>
              <button onClick={() => dismissToast(toast.id)} className="btn-ghost shrink-0 p-1" aria-label="Dismiss notification">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
