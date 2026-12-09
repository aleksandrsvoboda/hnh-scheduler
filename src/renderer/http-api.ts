/**
 * window.api for the browser: the same calls the Electron preload offers, sent to the server this page
 * came from. The session is an HttpOnly cookie; every request that changes something carries X-HnH,
 * which the server requires (a page on another site can't add it).
 */
export class SignedOutError extends Error {}

async function call(pathname: string, body?: unknown): Promise<any> {
  const res = await fetch(pathname, {
    method: body === undefined ? 'GET' : 'POST',
    credentials: 'same-origin',
    headers: body === undefined ? {} : { 'Content-Type': 'application/json', 'X-HnH': '1' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && pathname !== '/api/login') {
    window.dispatchEvent(new Event('hnh:signed-out'));
    throw new SignedOutError('Signed out');
  }
  if (!res.ok) {
    throw new Error(data?.error || `Server answered ${res.status}`);
  }
  return data;
}

export async function sessionState(): Promise<boolean> {
  const r = await call('/api/session');
  return !!r.signedIn;
}

export async function login(password: string): Promise<void> {
  await call('/api/login', { password });
}

export async function logout(): Promise<void> {
  await call('/api/logout', {}).catch(() => undefined);
}

type Listener = (data: any) => void;
const listeners = new Map<string, Set<Listener>>();
let source: EventSource | null = null;

function ensureEvents(): void {
  if (source) return;
  source = new EventSource('/api/events');
  source.onmessage = (e) => {
    try {
      const m = JSON.parse(e.data);
      listeners.get(m.channel)?.forEach(l => l(m.data));
    } catch {
      // ignore a malformed event
    }
  };
}

function on(channel: string) {
  return (callback: Listener) => {
    ensureEvents();
    if (!listeners.has(channel)) listeners.set(channel, new Set());
    listeners.get(channel)!.add(callback);
    return () => listeners.get(channel)?.delete(callback);
  };
}

function inv(channel: string) {
  return async (...args: unknown[]) => (await call('/api/invoke', { channel, args })).result;
}

const unavailable = async () => {
  throw new Error('Not available in the browser');
};

export function createHttpApi() {
  return {
    mode: 'browser' as const,
    settings: {
      get: inv('settings:get'),
      set: inv('settings:set'),
      updateJavaPath: inv('settings:updateJavaPath'),
      updateHafenPath: inv('settings:updateHafenPath'),
      updateJavaVersion: inv('settings:updateJavaVersion'),
      updateMinimizeToTray: inv('settings:updateMinimizeToTray'),
      updateAutostartOnLogin: inv('settings:updateAutostartOnLogin'),
    },
    app: {
      openDataDir: unavailable,
      browseFile: async () => null,
      minimizeWindow: async () => undefined,
      toggleMaximizeWindow: async () => undefined,
      closeWindow: async () => undefined,
      getVersion: inv('app:getVersion'),
    },
    scenarios: {
      get: inv('scenarios:get'),
      getAreaName: inv('scenarios:getAreaName'),
      openInEditor: unavailable,
      onUpdated: on('scenarios:updated'),
      onError: on('scenarios:error'),
    },
    credentials: {
      list: inv('credentials:list'),
      create: inv('credentials:create'),
      updateLabel: inv('credentials:updateLabel'),
      delete: inv('credentials:delete'),
      setSecret: inv('credentials:setSecret'),
    },
    characters: {
      list: inv('characters:list'),
      create: inv('characters:create'),
      update: inv('characters:update'),
      delete: inv('characters:delete'),
    },
    schedules: {
      list: inv('schedules:list'),
      save: inv('schedules:save'),
      toggle: inv('schedules:toggle'),
    },
    runs: {
      test: inv('runs:test'),
      active: inv('runs:active'),
      upcoming: inv('runs:upcoming'),
      stop: inv('runs:stop'),
      tail: inv('runs:tail'),
      onStarted: on('run:started'),
      onExit: on('run:exit'),
      onOutput: on('run:output'),
      onSkipped: on('run:skipped'),
    },
    history: {
      query: (filter?: unknown) => inv('history:query')(filter || {}),
    },
    screenshots: {
      getFile: inv('screenshot:getFile'),
      getStats: inv('screenshot:getStats'),
      openFolder: unavailable,
    },
    skip: {
      set: inv('skip:set'),
      clear: inv('skip:clear'),
      list: inv('skip:list'),
    },
    server: {
      info: inv('server:info'),
      setPassword: inv('server:setPassword'),
      newPairingCode: inv('server:newPairingCode'),
      setAllowIps: inv('server:setAllowIps'),
      updateNurgling: inv('server:updateNurgling'),
      logout,
    },
    play: {
      list: inv('play:list'),
      start: inv('play:start'),
      stop: inv('play:stop'),
      onChanged: on('play:changed'),
    },
  };
}
