import React, { useState } from 'react';
import { login } from '../http-api';

/** The server's sign-in page: nothing else is shown, or answered, without the password. */
const Login: React.FC<{ onSignedIn: () => void }> = ({ onSignedIn }) => {
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password) return;
    setBusy(true);
    setError('');
    try {
      await login(password);
      onSignedIn();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login-page">
      <form className="login-card" onSubmit={submit}>
        <h1>HnH Scheduler</h1>
        <p className="text-muted">Server. Sign in with the password the installer printed.</p>
        <input
          className="form-input"
          type="password"
          autoFocus
          autoComplete="current-password"
          placeholder="Password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        {error && <p className="text-error mt-1">{error}</p>}
        <button className="btn btn-primary mt-2" type="submit" disabled={busy || !password} style={{ width: '100%' }}>
          {busy ? 'Signing in...' : 'Sign in'}
        </button>
        <p className="form-help mt-2">
          Lost it? On the server run <code>~/nurgling-server/password.sh</code> for a new one.
        </p>
      </form>
    </div>
  );
};

export default Login;
