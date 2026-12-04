import React from 'react';
import { ChannelDetailsModal } from './components/ChannelDetailsModal';
import { Layout } from './components/Layout';
import { SmartEpgMatcherModal } from './components/SmartEpgMatcherModal';
import { AppProvider, useApp } from './context/AppContext';
import { ActivityLogs } from './pages/ActivityLogs';
import { Dashboard } from './pages/Dashboard';
import { Deployments } from './pages/Deployments';
import { DiscoverChannels } from './pages/DiscoverChannels';
import { EpgManager } from './pages/EpgManager';
import { Playlists } from './pages/Playlists';
import { Settings } from './pages/Settings';

const ActivePageRouter: React.FC = () => {
  const { activePage } = useApp();

  return (
    <Layout>
      {activePage === 'dashboard' && <Dashboard />}
      {activePage === 'discover' && <DiscoverChannels />}
      {activePage === 'playlists' && <Playlists />}
      {activePage === 'epg' && <EpgManager />}
      {activePage === 'deployments' && <Deployments />}
      {activePage === 'logs' && <ActivityLogs />}
      {activePage === 'settings' && <Settings />}
      <ChannelDetailsModal />
      <SmartEpgMatcherModal />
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
