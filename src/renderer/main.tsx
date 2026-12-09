import React, { useEffect, useState } from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import Login from './components/Login';
import { createHttpApi, sessionState } from './http-api';
import './index.css';

/** In the desktop app the preload gives window.api; in a browser the page talks to the server it came from. */
const inBrowser = !(window as any).api;
if (inBrowser) {
  (window as any).api = createHttpApi();
}

const Root: React.FC = () => {
  const [state, setState] = useState<'checking' | 'in' | 'out'>(inBrowser ? 'checking' : 'in');

  useEffect(() => {
    if (!inBrowser) return;
    sessionState().then(ok => setState(ok ? 'in' : 'out'), () => setState('out'));
    const out = () => setState('out');
    window.addEventListener('hnh:signed-out', out);
    return () => window.removeEventListener('hnh:signed-out', out);
  }, []);

  if (state === 'checking') return null;
  if (state === 'out') return <Login onSignedIn={() => window.location.reload()} />;
  return <App />;
};

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <Root />
  </React.StrictMode>
);
