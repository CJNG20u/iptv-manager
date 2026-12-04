import React, { useState } from 'react';
import {
  Activity,
  CalendarRange,
  ChevronLeft,
  ChevronRight,
  Compass,
  LayoutDashboard,
  ListVideo,
  Menu,
  Moon,
  Radio,
  Rocket,
  Settings as SettingsIcon,
  Sun,
  X,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { PageId } from '../types/iptv';

const NAV_ITEMS: Array<{ id: PageId; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'discover', label: 'Discover Channels', icon: Compass },
  { id: 'playlists', label: 'My Playlists', icon: ListVideo },
  { id: 'epg', label: 'EPG Manager', icon: CalendarRange },
  { id: 'deployments', label: 'Deployments', icon: Rocket },
  { id: 'logs', label: 'Activity Logs', icon: Activity },
  { id: 'settings', label: 'Settings', icon: SettingsIcon },
];

const PAGE_TITLES: Record<PageId, string> = {
  dashboard: 'Dashboard',
  discover: 'Discover Channels',
  playlists: 'My Playlists',
  epg: 'EPG Manager',
  deployments: 'Deployments',
  logs: 'Activity Logs',
  settings: 'Settings',
};

export const Layout: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const {
    activePage,
    setActivePage,
    settings,
    updateSettings,
    jobs,
    toasts,
    dismissToast,
    playlists,
    deployments,
  } = useApp();

  const [collapsed, setCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const runningJobs = jobs.filter((j) => j.status === 'running');
  const isDark =
    settings.theme === 'dark' ||
    (settings.theme === 'system' &&
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-color-scheme: dark)').matches);

  const toggleTheme = () => {
    updateSettings({ theme: isDark ? 'light' : 'dark' });
  };

  const handleNavClick = (id: PageId) => {
    setActivePage(id);
    setMobileMenuOpen(false);
  };

  const renderSidebarContent = (isMobile = false) => {
    const isNarrow = !isMobile && collapsed;
    return (
      <div className="flex flex-col h-full bg-white dark:bg-[#14171A] border-r border-neutral-200 dark:border-[#242930]">
        {/* Brand Row */}
        <div className="h-16 flex items-center justify-between px-4 border-b border-neutral-200 dark:border-[#242930] shrink-0">
          <button
            onClick={() => handleNavClick('dashboard')}
            className="flex items-center gap-2.5 text-left min-w-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 rounded-md"
          >
            <div className="w-8 h-8 rounded-lg bg-emerald-600 text-white flex items-center justify-center shrink-0">
              <Radio className="w-4 h-4" />
            </div>
            {!isNarrow && (
              <span className="font-display font-bold text-sm tracking-tight text-neutral-900 dark:text-neutral-100 whitespace-nowrap truncate">
                Free IPTV EPG
              </span>
            )}
          </button>

          {isMobile ? (
            <button
              onClick={() => setMobileMenuOpen(false)}
              className="p-1.5 rounded-lg text-neutral-500 hover:text-neutral-900 dark:hover:text-neutral-100 hover:bg-neutral-100 dark:hover:bg-[#1F242B]"
              aria-label="Close navigation menu"
            >
              <X className="w-5 h-5" />
            </button>
          ) : (
            <button
              onClick={() => setCollapsed((c) => !c)}
              className="p-1.5 rounded-lg text-neutral-500 hover:text-neutral-900 dark:hover:text-neutral-100 hover:bg-neutral-100 dark:hover:bg-[#1F242B] transition-colors shrink-0"
              aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            >
              {collapsed ? <ChevronRight className="w-4 h-4" /> : <ChevronLeft className="w-4 h-4" />}
            </button>
          )}
        </div>

        {/* Navigation Links */}
        <nav className="flex-1 overflow-y-auto px-2.5 py-4 space-y-1" aria-label="Main navigation">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activePage === item.id;
            const countLabel =
              item.id === 'playlists'
                ? String(playlists.length)
                : item.id === 'deployments'
                ? String(deployments.length)
                : item.id === 'logs' && runningJobs.length > 0
                ? `${runningJobs.length} active`
                : null;

            return (
              <button
                key={item.id}
                onClick={() => handleNavClick(item.id)}
                title={isNarrow ? item.label : undefined}
                className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-400'
                    : 'text-neutral-600 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-neutral-100 hover:bg-neutral-100 dark:hover:bg-[#1C2026]'
                } ${isNarrow ? 'justify-center px-2' : ''}`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                {!isNarrow && (
                  <>
                    <span className="flex-1 text-left truncate">{item.label}</span>
                    {countLabel && (
                      <span
                        className={`text-xs font-mono tabular-nums ${
                          item.id === 'logs' && runningJobs.length > 0
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-neutral-400 dark:text-neutral-500'
                        }`}
                      >
                        {countLabel}
                      </span>
                    )}
                  </>
                )}
              </button>
            );
          })}
        </nav>

        {/* Active Background Task Progress Panel (only shown when real tasks are running) */}
        {runningJobs.length > 0 && !isNarrow && (
          <div className="mx-3 mb-3 p-3 rounded-lg bg-neutral-100 dark:bg-[#1B1F24] border border-neutral-200 dark:border-[#2A3038]">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-medium text-neutral-800 dark:text-neutral-200 truncate">
                {runningJobs[0].title}
              </span>
              <span className="font-mono tabular-nums text-emerald-600 dark:text-emerald-400 shrink-0">
                {runningJobs[0].progress}%
              </span>
            </div>
            <div className="mt-2 h-1.5 w-full rounded-full bg-neutral-200 dark:bg-[#2A3038] overflow-hidden">
              <div
                className="h-full bg-emerald-500 transition-all duration-200"
                style={{ width: `${runningJobs[0].progress}%` }}
              />
            </div>
            <button
              onClick={() => handleNavClick('logs')}
              className="mt-2 text-[11px] font-medium text-neutral-600 dark:text-neutral-400 hover:text-emerald-600 dark:hover:text-emerald-400"
            >
              View {runningJobs.length} background task{runningJobs.length > 1 ? 's' : ''} →
            </button>
          </div>
        )}

        {/* Quiet Mode Context Footer */}
        {!isNarrow && (
          <div className="px-4 py-3 border-t border-neutral-200 dark:border-[#242930] text-xs text-neutral-500 dark:text-neutral-400">
            <div className="flex items-center justify-between">
              <span>{settings.apiMode === 'demo' ? 'Demonstration Mode' : 'Backend Connected'}</span>
              <span className="font-mono text-[11px] text-neutral-400 dark:text-neutral-500">
                {settings.apiBasePath}
              </span>
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="min-h-screen flex bg-[#F8F9FA] dark:bg-[#111315] text-neutral-900 dark:text-[#ECEFF2]">
      {/* Desktop Sidebar */}
      <aside
        className={`hidden lg:block shrink-0 sticky top-0 h-screen transition-[width] duration-200 ${
          collapsed ? 'w-[68px]' : 'w-[252px]'
        }`}
      >
        {renderSidebarContent(false)}
      </aside>

      {/* Mobile Drawer Overlay */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-black/60"
            onClick={() => setMobileMenuOpen(false)}
            aria-hidden="true"
          />
          <div className="relative w-64 max-w-[82vw] h-full z-10">
            {renderSidebarContent(true)}
          </div>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Bar (Clean 3-zone SaaS Top Bar Contract) */}
        <header className="h-16 sticky top-0 z-30 flex items-center justify-between gap-4 px-4 sm:px-6 lg:px-8 bg-[#F8F9FA]/95 dark:bg-[#111315]/95 backdrop-blur-sm border-b border-neutral-200 dark:border-[#242930]">
          {/* Left: Mobile Menu + Contextual Breadcrumb */}
          <div className="flex items-center gap-3 min-w-0">
            <button
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 -ml-2 rounded-lg text-neutral-600 dark:text-neutral-300 hover:bg-neutral-200/70 dark:hover:bg-[#1E2228]"
              aria-label="Open navigation menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="hidden sm:inline text-neutral-500 dark:text-neutral-400 whitespace-nowrap">
                Free IPTV EPG Manager
              </span>
              <span className="hidden sm:inline text-neutral-400 dark:text-neutral-600">/</span>
              <span className="font-display font-semibold text-neutral-900 dark:text-neutral-100 truncate">
                {PAGE_TITLES[activePage]}
              </span>
              {settings.apiMode === 'demo' && (
                <>
                  <span className="hidden md:inline text-neutral-300 dark:text-neutral-700">·</span>
                  <span className="hidden md:inline text-xs text-amber-700 dark:text-amber-400 whitespace-nowrap">
                    Demonstration dataset (local storage)
                  </span>
                </>
              )}
            </div>
          </div>

          {/* Right: Theme Switch + Primary Contextual Action */}
          <div className="flex items-center gap-2.5 shrink-0">
            <button
              onClick={toggleTheme}
              className="p-2 rounded-lg text-neutral-600 dark:text-neutral-300 hover:bg-neutral-200/70 dark:hover:bg-[#1E2228] transition-colors"
              aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
              title={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
            >
              {isDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>

            {activePage !== 'discover' ? (
              <button
                onClick={() => setActivePage('discover')}
                className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white transition-colors whitespace-nowrap shrink-0"
              >
                <Compass className="w-4 h-4" />
                <span className="hidden sm:inline">Discover Channels</span>
                <span className="sm:hidden">Discover</span>
              </button>
            ) : (
              <button
                onClick={() => setActivePage('playlists')}
                className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-lg bg-neutral-900 dark:bg-neutral-100 text-white dark:text-neutral-900 hover:opacity-90 transition-opacity whitespace-nowrap shrink-0"
              >
                <ListVideo className="w-4 h-4" />
                <span>My Playlists</span>
              </button>
            )}
          </div>
        </header>

        {/* Page Viewport */}
        <main className="flex-1 w-full max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 py-6">
          {children}
        </main>
      </div>

      {/* Toast Stack */}
      {toasts.length > 0 && (
        <div
          className="fixed bottom-4 right-4 z-50 flex flex-col gap-2 w-full max-w-sm pointer-events-none px-4 sm:px-0"
          aria-live="polite"
        >
          {toasts.map((t) => (
            <div
              key={t.id}
              className="pointer-events-auto flex items-start justify-between gap-3 rounded-xl bg-white dark:bg-[#191D21] border border-neutral-200 dark:border-[#2D333B] p-3.5 shadow-lg"
            >
              <div className="min-w-0">
                <p
                  className={`text-sm font-medium ${
                    t.tone === 'success'
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : t.tone === 'error'
                      ? 'text-rose-700 dark:text-rose-400'
                      : t.tone === 'warning'
                      ? 'text-amber-700 dark:text-amber-400'
                      : 'text-neutral-900 dark:text-neutral-100'
                  }`}
                >
                  {t.title}
                </p>
                {t.description && (
                  <p className="mt-0.5 text-xs text-neutral-600 dark:text-neutral-400">
                    {t.description}
                  </p>
                )}
              </div>
              <button
                onClick={() => dismissToast(t.id)}
                className="p-1 text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200 shrink-0"
                aria-label="Dismiss notification"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
