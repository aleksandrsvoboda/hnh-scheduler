import React, { useEffect, useState } from 'react';

interface Row {
  characterId: string;
  name: string;
  credential: string;
  account: string;
  hasPassword: boolean;
  inPlay: boolean;
  url: string | null;
  runActive: boolean;
}

/**
 * Server only: play a character in the browser (Nurgling Web), behind the same sign-in. A game open on
 * an account holds that account: scheduled runs for it wait or skip (by their overlap policy) until the
 * game is closed, or until nobody has watched it for 30 minutes.
 */
const Play: React.FC = () => {
  const [rows, setRows] = useState<Row[]>([]);
  const [limit, setLimit] = useState(1);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');

  const load = async () => {
    try {
      const r = await window.api.play.list();
      setRows(r.rows);
      setLimit(r.limit);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  useEffect(() => {
    load();
    const offPlay = window.api.play.onChanged(() => load());
    const offStart = window.api.runs.onStarted(() => load());
    const offExit = window.api.runs.onExit(() => load());
    return () => {
      offPlay();
      offStart();
      offExit();
    };
  }, []);

  const play = async (row: Row) => {
    setError('');
    if (row.inPlay && row.url) {
      window.open(row.url, '_blank', 'noopener');
      return;
    }
    // Open the tab now, while the click still counts, or the browser blocks it as a popup.
    const tab = window.open('about:blank', '_blank');
    setBusy(row.characterId);
    try {
      let r = await window.api.play.start(row.characterId, false);
      if (r.needsStop) {
        if (!window.confirm(r.message)) {
          tab?.close();
          return;
        }
        r = await window.api.play.start(row.characterId, true);
      }
      if (tab) tab.location.href = r.url; else window.location.href = r.url;
    } catch (e) {
      tab?.close();
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
      load();
    }
  };

  const close = async (row: Row) => {
    setBusy(row.characterId);
    try {
      await window.api.play.stop(row.account);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
      load();
    }
  };

  // One game per account: list each account once, with its characters.
  const accounts = new Map<string, Row[]>();
  for (const r of rows) {
    const key = r.account ? r.account.toLowerCase() : `?${r.characterId}`;
    if (!accounts.has(key)) accounts.set(key, []);
    accounts.get(key)!.push(r);
  }

  return (
    <div>
      <h1>Play</h1>
      <p className="text-muted mb-4">
        Play on this server in your browser, on a PC or a phone. You pick the character after the game starts.
        Areas you make here are the ones the scheduled bots use.
      </p>
      <div className="notice">
        A game holds its account: scheduled runs for that account wait (overlap policy "Queue") or are skipped
        until you close the game. A game nobody watches closes by itself after 30 minutes.
        Runs and games share the server's limit of <b>{limit}</b> at a time.
      </div>
      {error && <div className="notice err">{error}</div>}
      {rows.length === 0 ? (
        <p className="text-muted">No characters yet. Add them under Characters &amp; Accounts, or send them from HnH Scheduler on your PC.</p>
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th>Account</th>
              <th>Characters</th>
              <th>Now</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {Array.from(accounts.values()).map(group => {
              const first = group[0];
              const inPlay = group.some(r => r.inPlay);
              const running = group.some(r => r.runActive);
              return (
                <tr key={first.characterId}>
                  <td>{first.account || <span className="text-muted">(no password stored)</span>}<div className="text-muted text-small">{first.credential}</div></td>
                  <td>{group.map(r => r.name).join(', ')}</td>
                  <td>{inPlay ? 'Open in a browser' : running ? 'A scheduled run is using it' : 'Free'}</td>
                  <td>
                    <div className="play-row-actions">
                      <button
                        className="btn btn-primary btn-small"
                        disabled={!first.hasPassword || busy === first.characterId}
                        onClick={() => play(first)}
                      >
                        {busy === first.characterId ? 'Starting...' : inPlay ? 'Open' : 'Play'}
                      </button>
                      {inPlay && (
                        <button className="btn btn-secondary btn-small" disabled={busy === first.characterId} onClick={() => close(first)}>
                          Close game
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
};

export default Play;
