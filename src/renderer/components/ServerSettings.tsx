import React, { useEffect, useState } from 'react';

interface Info {
  version: string;
  nurglingVersion: string;
  updating: boolean;
  lastUpdateAt: string | null;
  lastUpdateResult: string;
  memoryGb: number;
  cpus: number;
  concurrencyLimit: number;
  heapMb?: number;
  activeRuns: number;
  seats: number;
  privateMode: boolean;
  allowIps: string[];
  yourAddress: string;
  fingerprint: string;
  url: string;
}

/**
 * The server's own settings: who may connect, its password and pairing code, Nurgling updates.
 * Shown in the server's web page, and in the desktop app while it shows the server (without the
 * password parts: those are for the server's own page).
 */
const ServerSettings: React.FC<{ inBrowser: boolean }> = ({ inBrowser }) => {
  const [info, setInfo] = useState<Info | null>(null);
  const [allow, setAllow] = useState('');
  const [msg, setMsg] = useState<{ text: string; kind: '' | 'warn' | 'err' } | null>(null);
  const [busy, setBusy] = useState(false);
  const [pw, setPw] = useState({ current: '', next: '' });
  const [pairing, setPairing] = useState<{ password: string; code: string } | null>(null);

  const load = async () => {
    try {
      const i: Info = await window.api.server.info();
      setInfo(i);
      setAllow(i.allowIps.join('\n'));
    } catch (e) {
      setMsg({ text: e instanceof Error ? e.message : String(e), kind: 'err' });
    }
  };
  useEffect(() => {
    load();
  }, []);

  const run = async (fn: () => Promise<string | void>) => {
    setBusy(true);
    setMsg(null);
    try {
      const text = await fn();
      if (text) setMsg({ text, kind: '' });
      await load();
    } catch (e) {
      setMsg({ text: e instanceof Error ? e.message : String(e), kind: 'err' });
    } finally {
      setBusy(false);
    }
  };

  const saveAllow = () => run(async () => {
    const list = allow.split(/[\s,]+/).map(s => s.trim()).filter(Boolean);
    await window.api.server.setAllowIps(list);
    return list.length ? `Only ${list.join(', ')} (and the server itself) may connect now.` : 'Any address may connect now (the password still applies).';
  });

  const update = () => run(async () => {
    const r = await window.api.server.updateNurgling();
    return `${r.result || 'Checked.'} Nurgling ${r.version}.`;
  });

  const changePassword = () => run(async () => {
    await window.api.server.setPassword(pw.current, pw.next);
    window.location.reload();
  });

  const newCode = async () => {
    if (!window.confirm('Make a new password and pairing code? Everyone signed in now (this page too, and paired PCs) has to sign in or pair again.')) return;
    setBusy(true);
    try {
      setPairing(await window.api.server.newPairingCode());
    } catch (e) {
      setMsg({ text: e instanceof Error ? e.message : String(e), kind: 'err' });
    } finally {
      setBusy(false);
    }
  };

  if (pairing) {
    return (
      <div className="settings-section">
        <h3>New password and pairing code</h3>
        <p>Write them down now: they are shown only once.</p>
        <p><strong>Password:</strong> <code>{pairing.password}</code></p>
        <p><strong>Pairing code</strong> (HnH Scheduler on your PC → Settings → Server):</p>
        <code className="code-box">{pairing.code}</code>
        <button className="btn btn-primary mt-2" onClick={() => window.location.reload()}>I have them: sign in again</button>
      </div>
    );
  }

  return (
    <>
      <div className="settings-section">
        <h3>Server</h3>
        {msg && <div className={`notice ${msg.kind}`}>{msg.text}</div>}
        {info ? (
          <div className="text-small">
            <div className="mb-1"><strong>Address:</strong> {info.url}{info.privateMode ? ' (private mode: only this machine; use an SSH tunnel or Tailscale)' : ''}</div>
            <div className="mb-1"><strong>Machine:</strong> {info.memoryGb} GB memory, {info.cpus} CPUs</div>
            <div className="mb-1"><strong>Now:</strong> {info.activeRuns} runs, {info.seats} games in the browser (limit {info.concurrencyLimit} together)</div>
            <div className="mb-1"><strong>Scheduler:</strong> {info.version}</div>
            <div className="mb-1"><strong>Certificate fingerprint:</strong> <span style={{ wordBreak: 'break-all' }}>{info.fingerprint}</span></div>
          </div>
        ) : (
          <p className="text-muted">Loading...</p>
        )}
      </div>

      <div className="settings-section">
        <h3>Nurgling on the server</h3>
        {info && (
          <p className="text-small">
            Version <strong>{info.nurglingVersion}</strong>.
            {info.lastUpdateAt ? ` Last checked ${new Date(info.lastUpdateAt).toLocaleString()}: ${info.lastUpdateResult}` : ''}
          </p>
        )}
        <p className="form-help">The server checks for a new Nurgling every hour, only while nothing runs, so a run never sees its files change.</p>
        <button className="btn btn-secondary" disabled={busy || info?.updating} onClick={update}>
          {info?.updating ? 'Updating...' : 'Check for an update now'}
        </button>
      </div>

      <div className="settings-section">
        <h3>Who may connect</h3>
        <p className="form-help">
          Everyone needs the password. To also keep out every other address, list yours here (one per line; a range like
          203.0.113.0/24 works). Other addresses then don't even see the sign-in page. Empty = any address.
          {info && <> Your address now: <code>{info.yourAddress}</code>.</>}
        </p>
        <textarea className="form-input" rows={3} value={allow} onChange={(e) => setAllow(e.target.value)} placeholder="Any address" />
        <button className="btn btn-secondary mt-2" disabled={busy} onClick={saveAllow}>Save the list</button>
      </div>

      {inBrowser && (
        <div className="settings-section">
          <h3>Password</h3>
          <p className="form-help">A new password signs everyone out, paired PCs too.</p>
          <div className="form-group">
            <input className="form-input" type="password" autoComplete="current-password" placeholder="Current password"
              value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} />
          </div>
          <div className="form-group">
            <input className="form-input" type="password" autoComplete="new-password" placeholder="New password (10 characters or more)"
              value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} />
          </div>
          <div className="flex gap-2">
            <button className="btn btn-secondary" disabled={busy || !pw.current || pw.next.length < 10} onClick={changePassword}>Change password</button>
            <button className="btn btn-secondary" disabled={busy} onClick={newCode}>New pairing code</button>
          </div>
        </div>
      )}
    </>
  );
};

export default ServerSettings;
