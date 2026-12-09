import React, { useEffect, useState } from 'react';
import Dashboard from './components/Dashboard';
import Schedules from './components/Schedules';
import ScenarioLibrary from './components/ScenarioLibrary';
import CharactersCredentials from './components/CharactersCredentials';
import RunHistory from './components/RunHistory';
import Settings from './components/Settings';
import Help from './components/Help';
import WindowControls from './components/WindowControls';
import StatusIndicator from './components/StatusIndicator';
import Play from './components/Play';

type Screen = 'dashboard' | 'schedules' | 'scenarios' | 'characters' | 'history' | 'play' | 'settings' | 'help';

/** 'browser': this page is served by a Linux server; 'desktop': the Electron app. Read at render time:
 *  main.tsx installs the browser api after this module is imported. */
const appMode = (): 'browser' | 'desktop' => (window.api?.mode === 'browser' ? 'browser' : 'desktop');

const App: React.FC = () => {
  const mode = appMode();
  const [currentScreen, setCurrentScreen] = useState<Screen>('dashboard');
  // Desktop: which scheduler this window shows (this PC, or the paired server)
  const [remote, setRemote] = useState<{ paired: boolean; view?: string; url?: string; connected?: boolean } | null>(null);

  useEffect(() => {
    if (mode !== 'desktop' || !window.api.remote) return;
    window.api.remote.status().then(setRemote).catch(() => setRemote(null));
    return window.api.remote.onConnection((up: boolean) => setRemote(r => r ? { ...r, connected: up } : r));
  }, []);
  const showingServer = mode === 'desktop' && remote?.paired && remote.view === 'server';

  const renderScreen = () => {
    switch (currentScreen) {
      case 'dashboard':
        return <Dashboard />;
      case 'schedules':
        return <Schedules />;
      case 'scenarios':
        return <ScenarioLibrary />;
      case 'characters':
        return <CharactersCredentials />;
      case 'history':
        return <RunHistory />;
      case 'play':
        return <Play />;
      case 'settings':
        return <Settings />;
      case 'help':
        return <Help />;
      default:
        return <Dashboard />;
    }
  };

  // The frameless window's own title bar; a browser has its own.
  const isWindows = mode === 'desktop' && navigator.userAgent.indexOf('Windows') !== -1;

  return (
    <div className="app">
      <div className="header-container">
        {isWindows && (
          <div className="title-bar">
            <div className="title-bar-drag-area"></div>
            <WindowControls />
          </div>
        )}
        <div className="nav-container">
          <nav className="nav">
            <div 
              className={`nav-item ${currentScreen === 'dashboard' ? 'active' : ''}`}
              onClick={() => setCurrentScreen('dashboard')}
            >
              Dashboard
            </div>
            <div 
              className={`nav-item ${currentScreen === 'schedules' ? 'active' : ''}`}
              onClick={() => setCurrentScreen('schedules')}
            >
              Schedules
            </div>
            <div 
              className={`nav-item ${currentScreen === 'scenarios' ? 'active' : ''}`}
              onClick={() => setCurrentScreen('scenarios')}
            >
              Scenario Library
            </div>
            <div 
              className={`nav-item ${currentScreen === 'characters' ? 'active' : ''}`}
              onClick={() => setCurrentScreen('characters')}
            >
              Characters & Accounts
            </div>
            <div 
              className={`nav-item ${currentScreen === 'history' ? 'active' : ''}`}
              onClick={() => setCurrentScreen('history')}
            >
              Run History
            </div>
            {mode === 'browser' && (
              <div
                className={`nav-item ${currentScreen === 'play' ? 'active' : ''}`}
                onClick={() => setCurrentScreen('play')}
              >
                Play
              </div>
            )}
            <div 
              className={`nav-item ${currentScreen === 'settings' ? 'active' : ''}`}
              onClick={() => setCurrentScreen('settings')}
            >
              Settings
            </div>
            <div 
              className={`nav-item ${currentScreen === 'help' ? 'active' : ''}`}
              onClick={() => setCurrentScreen('help')}
            >
              Help
            </div>
          </nav>
          
          <StatusIndicator />
          {mode === 'browser' && (
            <div className="nav-item" onClick={() => window.api.server.logout().then(() => window.location.reload())}>
              Sign out
            </div>
          )}
        </div>
        {showingServer && (
          <div className="server-banner">
            Showing the server at {remote?.url}{remote?.connected === false ? ' (not connected; retrying)' : ''}. Switch back under Settings → Server.
          </div>
        )}
      </div>
      
      <main className="main-content">
        <div className="content-area">
          {renderScreen()}
        </div>
      </main>
    </div>
  );
};

export default App;