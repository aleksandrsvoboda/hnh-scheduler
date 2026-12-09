import React, { useEffect, useState } from 'react';

interface Status {
  paired: boolean;
  url?: string;
  fingerprint?: string;
  view?: 'local' | 'server';
  connected?: boolean;
  lastSentAt?: string;
  lastSentSummary?: string;
}

/**
 * Desktop: pair with a Linux server, send it this PC's setup, and choose which scheduler this window shows.
 */
const ServerPanel: React.FC = () => {
  const [status, setStatus] = useState<Status>({ paired: false });
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState<{ text: string; kind: '' | 'warn' | 'err' } | null>(null);
  const [turnOffHere, setTurnOffHere] = useState(true);
  const [serverInfo, setServerInfo] = useState<any>(null);

  const load = async () => {
    const s: Status = await window.api.remote.status();
    setStatus(s);
    if (s.paired) {
      window.api.remote.info().then(setServerInfo).catch(() => setServerInfo(null));
    }
  };
  useEffect(() => {
    load();
  }, []);

  const act = async (label: string, fn: () => Promise<string | void>) => {
    setBusy(label);
    setMsg(null);
    try {
      const text = await fn();
      if (text) setMsg({ text, kind: '' });
      await load();
    } catch (e) {
      setMsg({ text: e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e), kind: 'err' });
    } finally {
      setBusy('');
    }
  };

  if (!status.paired) {
    return (
      <div className="settings-section">
        <h3>Server</h3>
        <p className="form-help">
          Run your schedules on a Linux server that's always on. On the server run the one-line installer
          (see Help), then paste the pairing code it printed here.
        </p>
        {msg && <div className={`notice ${msg.kind}`}>{msg.text}</div>}
        <input className="form-input" placeholder="Pairing code (NS1....)" value={code} onChange={(e) => setCode(e.target.value)} />
        <button className="btn btn-primary mt-2" disabled={!!busy || !code.trim()}
          onClick={() => act('pair', async () => {
            await window.api.remote.pair(code);
            setCode('');
            return 'Connected. Next: Send to server, then switch this window to the server.';
          })}>
          {busy === 'pair' ? 'Connecting...' : 'Connect'}
        </button>
      </div>
    );
  }

  return (
    <div className="settings-section">
      <h3>Server</h3>
      {msg && <div className={`notice ${msg.kind}`}>{msg.text}</div>}
      <p className="text-small">
        <span style={{ color: status.connected === false ? 'var(--err)' : 'var(--ok)' }}>●</span>{' '}
        {status.url}
        {serverInfo && <> · Nurgling {serverInfo.nurglingVersion} · {serverInfo.memoryGb} GB · up to {serverInfo.concurrencyLimit} at a time</>}
      </p>

      <div className="form-group">
        <label className="form-label">This window shows</label>
        <div className="view-switch">
          <button className={status.view !== 'server' ? 'active' : ''} disabled={!!busy}
            onClick={() => status.view === 'server' && window.api.remote.setView('local')}>This PC</button>
          <button className={status.view === 'server' ? 'active' : ''} disabled={!!busy}
            onClick={() => status.view !== 'server' && window.api.remote.setView('server')}>Server</button>
        </div>
        <p className="form-help">Schedules on this PC keep running whichever one the window shows.</p>
      </div>

      <div className="form-group">
        <label className="form-label">Send to server</label>
        <p className="form-help">
          Sends characters, account passwords, schedules and scenarios, plus Nurgling's setup files (areas, routes,
          bot settings, presets) and your plugins. Changed areas in the game? Send again. The server keeps its own
          navigation and bot state files. If Nurgling keeps its data in an SQLite database, the database goes too
          and replaces the server's (close Nurgling here first for a clean copy).
        </p>
        <div className="form-checkbox-group">
          <input type="checkbox" id="turnOffHere" checked={turnOffHere} onChange={(e) => setTurnOffHere(e.target.checked)} />
          <div>
            <label className="form-checkbox-label" htmlFor="turnOffHere">Turn off the schedules on this PC</label>
            <p className="form-help">One account can't be logged in twice: runs here and on the server would throw each other out.</p>
          </div>
        </div>
        <div className="flex gap-2">
          <button className="btn btn-primary" disabled={!!busy} onClick={() => act('send', async () => {
            const r = await window.api.remote.send(turnOffHere);
            return [r.summary, ...(r.plugins ?? [])].join(' ');
          })}>{busy === 'send' ? 'Sending...' : 'Send to server'}</button>
          <button className="btn btn-secondary" disabled={!!busy} onClick={() => {
            if (window.confirm("Copy the server's state files (navigation, cheese racks, timers) to this PC? With an SQLite database, the server's database replaces this PC's too. Close Nurgling on this PC first. Your current files are kept as .bak.")) {
              act('get', () => window.api.remote.getState());
            }
          }}>{busy === 'get' ? 'Copying...' : "Get server's state files"}</button>
        </div>
        {status.lastSentAt && (
          <p className="form-help">Last sent {new Date(status.lastSentAt).toLocaleString()}: {status.lastSentSummary}</p>
        )}
      </div>

      <div className="flex gap-2">
        <button className="btn btn-secondary" onClick={() => window.api.remote.openInBrowser()}>Open the server's page</button>
        <button className="btn btn-secondary" disabled={!!busy} onClick={() => {
          if (window.confirm('Forget this server? The server keeps running; you can pair again with a new code.')) {
            act('unpair', () => window.api.remote.unpair());
          }
        }}>Forget this server</button>
      </div>
    </div>
  );
};

export default ServerPanel;
