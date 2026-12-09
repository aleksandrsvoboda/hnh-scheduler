import * as fs from 'fs/promises';
import * as path from 'path';

/**
 * Which of Nurgling's data files travel between a player's PC and their server.
 *
 * - setup: made by the player in the game on the PC (areas, routes, scenarios, bot settings).
 *   "Send to server" overwrites the server's copy.
 * - state: written by bots while they run (navigation graphs, cheese racks, timers). The server keeps
 *   its own once it has one: Send only fills in files the server doesn't have yet.
 *   "Get server's state files" copies them back to the PC.
 * Anything else (the resource cache, logs, backups, test output) never moves.
 *
 * Paths are relative to Nurgling's data folder, with forward slashes.
 */
export type SyncKind = 'setup' | 'state';

const SETUP_ROOT = new Set([
  'scenarios.nurgling.json',
  'nconfig.nurgling.json',
  'craft_presets.nurgling.json',
  'equipment_presets.nurgling.json',
  'kept_items.nurgling.json',
  'custom_icons.nurgling.json',
  'item_icons.nurgling.json',
  'icon_settings.nurgling.dat',
  'level_plans.nurgling.json',
  // Before per-world profiles these lived at the root; older installs still read them there.
  'areas.nurgling.json',
  'routes.nurgling.json',
  'cheese_orders.nurgling.json',
]);
const SETUP_ROOT_DIRS = ['area_presets/', 'forager_paths/'];

const STATE_ROOT = new Set([
  'cheese_conveyor.nurgling.json',
  'cheese_racks.nurgling.json',
  'chunknav.nurgling.json',
  'resource_timers.nurgling.json',
  'localres.nurgling.json',
  'forage_finds.nurgling.json',
  'explored.nurgling.json',
  'fog.nurgling.json',
  'tree_locations.nurgling.json',
  'fish_locations.nurgling.json',
  'labeled_marks.nurgling.json',
  'mine_levels.nurgling.json',
  'river_claims.nurgling.json',
  'river_voids.nurgling.json',
]);

/** profiles/<world>/<file> */
const SETUP_PROFILE = new Set([
  'areas.nurgling.json',
  'routes.nurgling.json',
  'cheese_orders.nurgling.json',
  'planning_layer.nurgling.json',
  'level_plans.nurgling.json',
]);
const STATE_PROFILE = new Set([
  'chunknav_path.json',
  'resource_timers.nurgling.json',
  'explored.nurgling.json',
  'fog.nurgling.json',
  'tree_locations.nurgling.json',
  'fish_locations.nurgling.json',
  'labeled_marks.nurgling.json',
  'forage_finds.nurgling.json',
  'mine_levels.nurgling.json',
  'localres.nurgling.json',
]);
/** Navigation graphs: the classic ChunkNav and the new navigation map. */
const STATE_PROFILE_DIRS = ['chunknav/', 'chunknav3/'];

const NEVER = /(\.bak|\.lock|\.tmp|\.v1|\.bad|index\.tmp)$/i;

export function classify(rel: string): SyncKind | null {
  const p = rel.replace(/\\/g, '/');
  if (!isSafeRelative(p) || NEVER.test(p)) {
    return null;
  }
  const parts = p.split('/');
  if (parts.length === 1) {
    if (SETUP_ROOT.has(p)) return 'setup';
    if (STATE_ROOT.has(p)) return 'state';
    return null;
  }
  if (SETUP_ROOT_DIRS.some(d => p.startsWith(d))) {
    return 'setup';
  }
  if (parts[0] === 'profiles' && parts.length >= 3 && /^[0-9a-f]{1,32}$/i.test(parts[1])) {
    const inner = parts.slice(2).join('/');
    if (parts.length === 3) {
      if (SETUP_PROFILE.has(inner)) return 'setup';
      if (STATE_PROFILE.has(inner)) return 'state';
      // Per-character files: <account>_<character>.dat and discovery ledgers
      if (inner.endsWith('.dat') || inner.endsWith('.discoveries.json')) return 'state';
      return null;
    }
    if (STATE_PROFILE_DIRS.some(d => inner.startsWith(d))) {
      return 'state';
    }
  }
  return null;
}

/** No absolute paths, no "..", nothing hidden: a sent bundle can only name files inside the data folder. */
export function isSafeRelative(p: string): boolean {
  if (!p || p.startsWith('/') || /^[a-zA-Z]:/.test(p) || p.includes('\0')) {
    return false;
  }
  return p.split('/').every(seg => seg !== '' && seg !== '.' && seg !== '..' && !seg.startsWith('.'));
}

export interface SyncFile {
  path: string;      // relative, forward slashes
  kind: SyncKind;
  data: string;      // base64
  mtime: number;
}

function mayHoldSynced(dir: string): boolean {
  const parts = dir.split('/');
  if (SETUP_ROOT_DIRS.some(d => (dir + '/').startsWith(d))) {
    return true;
  }
  if (parts[0] !== 'profiles') {
    return false;
  }
  if (parts.length <= 2) {
    return true;            // profiles/ and profiles/<world>/
  }
  return STATE_PROFILE_DIRS.some(d => (parts.slice(2).join('/') + '/').startsWith(d));
}

/** Collects the files of the given kinds from Nurgling's data folder. */
export async function collect(root: string, kinds: SyncKind[]): Promise<SyncFile[]> {
  const out: SyncFile[] = [];
  const want = new Set(kinds);
  const visit = async (rel: string, depth: number): Promise<void> => {
    let entries: import('fs').Dirent[];
    try {
      entries = await fs.readdir(path.join(root, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        // Only folders that can hold synced files; never the resource cache (data/).
        const wanted = depth < 6 && mayHoldSynced(r);
        if (wanted) {
          await visit(r, depth + 1);
        }
        continue;
      }
      if (!e.isFile()) {
        continue;
      }
      const kind = classify(r);
      if (!kind || !want.has(kind)) {
        continue;
      }
      const full = path.join(root, r);
      const [data, st] = await Promise.all([fs.readFile(full), fs.stat(full)]);
      out.push({ path: r, kind, data: data.toString('base64'), mtime: st.mtimeMs });
    }
  };
  await visit('', 0);
  return out;
}

/**
 * Writes received files into Nurgling's data folder. Setup files always; state files only when
 * `overwriteState` or when there is none yet. Each file is written to a temp name and renamed, and
 * an existing file is kept as <name>.bak first. Returns how many were written and skipped.
 */
export async function apply(root: string, files: SyncFile[], overwriteState: boolean): Promise<{ written: number; kept: number }> {
  let written = 0, kept = 0;
  for (const f of files) {
    const rel = f.path.replace(/\\/g, '/');
    const kind = classify(rel);
    if (!kind) {
      throw new Error(`Not a file that can be synced: ${f.path}`);
    }
    const full = path.join(root, ...rel.split('/'));
    const exists = await fs.stat(full).then(() => true, () => false);
    if (kind === 'state' && exists && !overwriteState) {
      kept++;
      continue;
    }
    await fs.mkdir(path.dirname(full), { recursive: true });
    if (exists && !rel.includes('/chunknav')) {
      await fs.copyFile(full, full + '.bak').catch(() => undefined);
    }
    const tmp = full + '.tmp';
    await fs.writeFile(tmp, Buffer.from(f.data, 'base64'));
    await fs.rename(tmp, full);
    if (f.mtime) {
      const t = new Date(f.mtime);
      await fs.utimes(full, t, t).catch(() => undefined);
    }
    written++;
  }
  return { written, kept };
}

/** What "Send to server" carries. */
export interface SyncBundle {
  version: 1;
  credentials: Array<{ id: string; label: string; username?: string; password?: string }>;
  characters: Array<{ id: string; name: string; credentialId: string; meta?: Record<string, any> }>;
  schedules: any[];
  files: SyncFile[];
  plugins?: { accessKey?: string; ids: string[] };
}
