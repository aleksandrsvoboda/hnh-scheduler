import * as fs from 'fs/promises';
import * as path from 'path';
import { SchedulerCore } from '../core';
import { SyncBundle, collect, apply, readDbSettings, readDatabase, writeDatabase, isLocalHost } from '../sync-rules';
import { RemoteClient } from './remote-client';

/**
 * Everything "Send to server" carries, read from this PC.
 * @param havenDir Nurgling's data folder (the files to send)
 * @param appDataDir the updater's folder, where the plugin access key is
 */
export async function buildBundle(core: SchedulerCore, havenDir: string, appDataDir: string): Promise<{ bundle: SyncBundle; warnings: string[] }> {
  const credentials: SyncBundle['credentials'] = [];
  for (const c of core.credentialsStore.list()) {
    const secret = await core.vault.getSecret(c.id);
    credentials.push({ id: c.id, label: c.label, username: secret?.username, password: secret?.password });
  }
  const files = await collect(havenDir, ['setup', 'state']);

  // Private plugins: the player's access key and the plugins they chose in the updater.
  let plugins: SyncBundle['plugins'];
  const accessKey = await fs.readFile(path.join(appDataDir, 'nurgling-access.key'), 'utf-8').then(s => s.trim(), () => undefined);
  const hafen = core.configStore.get().hafenPath;
  let ids: string[] = [];
  if (hafen && path.isAbsolute(hafen)) {
    try {
      const st = JSON.parse(await fs.readFile(path.join(path.dirname(hafen), 'updater', 'plugins.json'), 'utf-8'));
      ids = Array.isArray(st.wanted) ? st.wanted.filter((x: unknown) => typeof x === 'string') : [];
    } catch {
      ids = [];
    }
  }
  if (accessKey || ids.length > 0) {
    plugins = { accessKey, ids };
  }

  // Nurgling's database: with SQLite it is a file here, and areas live only there.
  const warnings: string[] = [];
  let database: SyncBundle['database'];
  const db = await readDbSettings(havenDir);
  if (db?.enabled && db.sqlite) {
    if (!db.dbFilePath) {
      warnings.push('Nurgling uses SQLite but has no database file set; no areas were sent.');
    } else {
      database = await readDatabase(db.dbFilePath);
      if (!database) {
        warnings.push(`Nurgling's database file was not found (${db.dbFilePath}); no areas were sent.`);
      }
    }
  } else if (db?.enabled && db.postgres && isLocalHost(db.serverNode)) {
    warnings.push(`Nurgling's Postgres server is "${db.serverNode}", this PC itself: the server can't reach it there, so it won't see your areas. Use an address the server can reach.`);
  }

  return {
    bundle: {
      version: 1,
      credentials,
      characters: core.charactersStore.list(),
      schedules: core.schedulesStore.list(),
      files,
      plugins,
      database,
    },
    warnings,
  };
}

export interface SendResult {
  summary: string;
  plugins: string[];
}

export async function sendToServer(core: SchedulerCore, havenDir: string, appDataDir: string, client: RemoteClient, turnOffHere: boolean): Promise<SendResult> {
  const { bundle, warnings } = await buildBundle(core, havenDir, appDataDir);
  const missing = bundle.credentials.filter(c => !c.password).map(c => c.label);
  const r = await client.request('POST', '/api/sync/push', bundle, 10 * 60 * 1000);
  if (turnOffHere) {
    // The same account must not run here and there: two logins kick each other off.
    for (const s of core.schedulesStore.list()) {
      if (s.enabled) {
        await core.schedulesStore.toggleSchedule(s.id, false);
      }
    }
    core.scheduler.registerSchedules(core.schedulesStore.list());
  }
  const parts = [
    `${r.characters} characters`,
    `${r.credentials} accounts`,
    `${r.schedules} schedules`,
    `${r.filesWritten} Nurgling files`,
  ];
  if (r.stateKept) parts.push(`${r.stateKept} of the server's own state files kept`);
  if (bundle.database) parts.push(r.database ?? 'the database');
  let summary = `Sent ${parts.join(', ')}.`;
  if (missing.length) summary += ` No password stored here for: ${missing.join(', ')}; set it on the server.`;
  if (turnOffHere) summary += ' Schedules on this PC are now off.';
  if (bundle.database) summary += ' (Close Nurgling on this PC before sending, for a clean copy of its database.)';
  for (const w of [...warnings, ...(r.warnings ?? [])]) summary += ' ' + w;
  return { summary, plugins: r.plugins ?? [] };
}

/** Copies the server's state files (navigation, cheese racks, timers...) into this PC's Nurgling folder. */
export async function getServerState(client: RemoteClient, havenDir: string): Promise<string> {
  const r = await client.request('GET', '/api/sync/state', undefined, 10 * 60 * 1000);
  const res = await apply(havenDir, r.files ?? [], true);
  let text = `Copied ${res.written} state files from the server. The old ones were kept as .bak.`;
  // The server's database (what its bots recorded) into this PC's database file
  const db = await readDbSettings(havenDir);
  if (r.database && db?.enabled && db.sqlite && db.dbFilePath) {
    await writeDatabase(db.dbFilePath, r.database);
    text += ` Nurgling's database was replaced by the server's (the old one is ${db.dbFilePath}.bak).`;
  }
  return text;
}
