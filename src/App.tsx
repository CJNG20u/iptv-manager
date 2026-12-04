import React, { Suspense } from 'react';
import { Layout } from './components/Layout';
import { AppProvider, useApp } from './context/AppContext';

// Each page is loaded on demand so the first workspace view does not download
// every editor, deployment and EPG screen. This keeps the initial bundle small
// on mobile and slow LAN clients.
const Dashboard = React.lazy(() => import('./pages/Dashboard').then(module => ({ default: module.Dashboard })));
const DiscoverChannels = React.lazy(() => import('./pages/DiscoverChannels').then(module => ({ default: module.DiscoverChannels })));
const Playlists = React.lazy(() => import('./pages/Playlists').then(module => ({ default: module.Playlists })));
const EpgManager = React.lazy(() => import('./pages/EpgManager').then(module => ({ default: module.EpgManager })));
const Deployments = React.lazy(() => import('./pages/Deployments').then(module => ({ default: module.Deployments })));
const ActivityLogs = React.lazy(() => import('./pages/ActivityLogs').then(module => ({ default: module.ActivityLogs })));
const Settings = React.lazy(() => import('./pages/Settings').then(module => ({ default: module.Settings })));
const ChannelDetailsModal = React.lazy(() => import('./components/ChannelDetailsModal')
  .then(module => ({ default: module.ChannelDetailsModal })));
const SmartEpgMatcherModal = React.lazy(() => import('./components/SmartEpgMatcherModal')
  .then(module => ({ default: module.SmartEpgMatcherModal })));

const PAGES = {
  dashboard: Dashboard,
  discover: DiscoverChannels,
  playlists: Playlists,
  epg: EpgManager,
  deployments: Deployments,
  logs: ActivityLogs,
  settings: Settings,
} as const;

const PageFallback: React.FC = () => (
  <div className="flex min-h-[40vh] items-center justify-center text-sm text-slate-500" role="status" aria-live="polite">
    Loading workspace…
  </div>
);

const ActivePageRouter: React.FC = () => {
  const { activePage, detailChannelId, smartMatchTarget } = useApp();
  const Page = PAGES[activePage] ?? Dashboard;

  return (
    <Layout>
      <Suspense fallback={<PageFallback />}>
        <Page />
      </Suspense>
      <Suspense fallback={null}>
        {detailChannelId && <ChannelDetailsModal />}
        {smartMatchTarget && <SmartEpgMatcherModal />}
      </Suspense>
    </Layout>
  );
};

export default function App() {
  return (
    <AppProvider>
      <ActivePageRouter />
    </AppProvider>
  );
}
