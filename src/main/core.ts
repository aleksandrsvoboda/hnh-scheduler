import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { ConfigStore } from './stores/config-store';
import { CredentialsStore } from './stores/credentials-store';
import { CharactersStore } from './stores/characters-store';
import { SchedulesStore } from './stores/schedules-store';
import { ScenarioCatalog } from './services/scenario-catalog';
import { SecretVault } from './services/credential-vault';
import { ProcessManager } from './services/process-manager';
import { RunHistory } from './services/run-history';
import { ScreenshotService } from './services/screenshot-service';
import { Scheduler } from './services/scheduler';
import { Config, Schedule, Character, HistoryFilter, RunRecord } from './types';

export type Handler = (...args: any[]) => any;

export interface CoreOptions {
  /** Where config.json lives (desktop: Haven and Hearth/autolauncher). */
  configDir: string;
  /** Config defaults for a fresh config.json. */
  configDefaults?: Partial<Config>;
  /** Fallback data folder for credentials/characters/schedules/history when config.dataDir is unset. */
  defaultDataDir: string;
  /** Nurgling's own data folder, where scenarios.nurgling.json is. */
  hafenDataDir: string;
  vault: SecretVault;
  /** Screenshots of the game window on timeout; none on a server. */
  withScreenshots: boolean;
  version: string;
  /** Server: how many runs may start now. Desktop: undefined keeps the old fixed limit of 3. */
  concurrencyLimit?: (config: Config) => number;
  isCharacterBlocked?: (characterId: string) => boolean;
}

/**
 * Everything the scheduler is, without a window: stores, services, the wiring between them, and the
 * table of request handlers. The Electron app serves the handlers over IPC, the Linux server over HTTP.
 * UI events go out through `ui` as ('event', channel, data).
 */
export class SchedulerCore {
  readonly ui = new EventEmitter();
  configStore!: ConfigStore;
  credentialsStore!: CredentialsStore;
  charactersStore!: CharactersStore;
  schedulesStore!: SchedulesStore;
  scenarioCatalog!: ScenarioCatalog;
  processManager!: ProcessManager;
  runHistory!: RunHistory;
  screenshotService?: ScreenshotService;
  scheduler!: Scheduler;
  dataDir!: string;
  private pruneInterval?: NodeJS.Timeout;

  constructor(readonly options: CoreOptions) {}

  get vault(): SecretVault {
    return this.options.vault;
  }

  async initialize(onConfigLoaded?: (store: ConfigStore) => void): Promise<void> {
    const o = this.options;
    // 1. Load config and resolve data paths
    this.configStore = new ConfigStore(o.configDir, o.configDefaults);
    await this.configStore.load();
    onConfigLoaded?.(this.configStore);
    this.dataDir = this.configStore.get().dataDir || o.defaultDataDir;

    // 2. Load credentials, characters, and schedules
    this.credentialsStore = new CredentialsStore(this.dataDir);
    await this.credentialsStore.load();
    this.charactersStore = new CharactersStore(this.dataDir);
    await this.charactersStore.load();
    this.schedulesStore = new SchedulesStore(this.dataDir);
    await this.schedulesStore.load();

    // 3. Load scenarios (watch for changes)
    this.scenarioCatalog = new ScenarioCatalog(o.hafenDataDir);
    await this.scenarioCatalog.initialize();

    // 4. Services
    if (o.withScreenshots) {
      this.screenshotService = new ScreenshotService(this.dataDir);
      await this.screenshotService.initialize();
    }
    this.processManager = new ProcessManager(o.vault, () => this.configStore.get(), this.screenshotService);
    this.runHistory = new RunHistory(this.dataDir);
    await this.runHistory.initialize();
    this.scheduler = new Scheduler({
      concurrencyLimit: o.concurrencyLimit ? () => o.concurrencyLimit!(this.configStore.get()) : undefined,
      isCharacterBlocked: o.isCharacterBlocked,
    });

    this.wire();

    // 5. Register schedules
    this.scheduler.registerSchedules(this.schedulesStore.getEnabledSchedules());
    this.schedulePeriodicTasks();
  }

  private emitUi(channel: string, data?: unknown): void {
    this.ui.emit('event', channel, data);
  }

  /** Run lifecycle: the scheduler asks, the process manager runs, history records. */
  private wire(): void {
    const finished = async (data: { runId: string; record: RunRecord }) => {
      try {
        await this.runHistory.appendRecord(data.record);
      } catch (error) {
        console.error(`Failed to record run ${data.runId}:`, error);
      }
      this.scheduler.onRunCompleted(data.runId, data.record.entryId);
    };
    this.processManager.on('run:exit', finished);
    // A run whose process could not even start (Java missing, say) is a failed run too, and must
    // free its character, or that character never runs again until a restart.
    this.processManager.on('run:error', (data) => {
      finished(data);
      this.emitUi('run:exit', data);
    });

    this.vault.on('fallback-mode', (enabled) => {
      if (enabled) {
        console.warn('Credential vault is in fallback mode - secrets will not be stored');
      }
    });

    this.scenarioCatalog.on('catalog:updated', (scenarios) => this.emitUi('scenarios:updated', scenarios));
    this.scenarioCatalog.on('catalog:error', (error) => {
      console.error('Scenario catalog error:', error);
      this.emitUi('scenarios:error', error);
    });

    this.processManager.on('run:started', (data) => this.emitUi('run:started', data));
    this.processManager.on('run:exit', (data) => this.emitUi('run:exit', data));
    this.processManager.on('run:output', (data) => this.emitUi('run:output', data));

    this.scheduler.on('run:requested', async (data) => {
      try {
        const scenario = this.scenarioCatalog.findById(data.scenarioId);
        const character = this.charactersStore.findById(data.characterId);
        if (scenario && character) {
          await this.processManager.startRun(data.entryId, scenario, character, data.maxDurationMs, data.headlessMode);
        } else {
          // Nothing will ever finish this run: free the character again.
          this.scheduler.onRunCompleted('', data.entryId);
        }
      } catch (error) {
        console.error('Failed to start scheduled run:', error);
        this.scheduler.onRunCompleted('', data.entryId);
      }
    });

    this.scheduler.on('run:kill-requested', async (data) => {
      try {
        await this.processManager.stopRun(data.runId);
      } catch (error) {
        console.error('Failed to kill run:', error);
      }
    });

    this.scheduler.on('run:skipped', async (data) => {
      this.emitUi('run:skipped', data);
      if (data.reason !== 'manual-skip') {
        return;
      }
      try {
        const scenario = this.scenarioCatalog.findById(data.scenarioId);
        const character = this.charactersStore.findById(data.characterId);
        if (scenario && character) {
          const skipRecord: RunRecord = {
            runId: `skip-${data.scheduleId}-${data.entryId}-${Date.now()}`,
            scheduleId: data.scheduleId,
            entryId: data.entryId,
            scenarioId: scenario.id,
            characterId: character.id,
            ts: new Date().toISOString(),
            status: 'skipped',
            durationMs: 0
          };
          await this.runHistory.appendRecord(skipRecord);
        }
      } catch (error) {
        console.error('Failed to record manual skip:', error);
      }
    });
  }

  private schedulePeriodicTasks(): void {
    // Prune old logs and screenshots daily
    this.pruneInterval = setInterval(async () => {
      try {
        const config = this.configStore.get();
        await this.runHistory.pruneOldLogs(config.logRetentionDays);
        if (this.screenshotService) {
          const screenshotRetentionDays = config.screenshotRetentionDays ?? config.logRetentionDays;
          await this.screenshotService.pruneOldScreenshots(screenshotRetentionDays);
        }
        this.cleanupOrphanedTempFiles();
      } catch (error) {
        console.error('Failed to prune old files:', error);
      }
    }, 24 * 60 * 60 * 1000);
  }

  private cleanupOrphanedTempFiles(): void {
    try {
      const tmpDir = os.tmpdir();
      const dayMs = 24 * 60 * 60 * 1000;
      for (const file of fs.readdirSync(tmpDir)) {
        const isOurs = (file.startsWith('stack_trace-') || file.startsWith('bot_config-')) &&
          (file.endsWith('.json') || file.endsWith('.json.tmp'));
        if (!isOurs) {
          continue;
        }
        const full = path.join(tmpDir, file);
        try {
          if (Date.now() - fs.statSync(full).mtime.getTime() > dayMs) {
            fs.unlinkSync(full);
          }
        } catch (error) {
          console.error(`Failed to cleanup orphaned file ${file}:`, error);
        }
      }
    } catch (error) {
      console.warn('Failed to cleanup orphaned temp files:', error);
    }
  }

  /** Re-reads characters, credentials and schedules from disk and registers the schedules again. */
  async reloadStores(): Promise<void> {
    await this.credentialsStore.load();
    await this.charactersStore.load();
    await this.schedulesStore.load();
    await this.scenarioCatalog.reload();
    this.scheduler.registerSchedules(this.schedulesStore.list());
  }

  async shutdown(): Promise<void> {
    if (this.pruneInterval) {
      clearInterval(this.pruneInterval);
    }
    this.scheduler?.clearAllJobs();
    await this.scenarioCatalog?.destroy();
    for (const run of this.processManager?.getActiveRuns() ?? []) {
      try {
        await this.processManager.stopRun(run.runId);
      } catch (error) {
        console.error(`Failed to stop run ${run.runId}:`, error);
      }
    }
  }

  /** The request handlers both front ends serve. Channel names are the IPC channel names. */
  handlers(): Record<string, Handler> {
    return {
      // Settings
      'settings:get': () => this.configStore.get(),
      'settings:set': async (patch: Partial<Config>) => {
        const updated = { ...this.configStore.get(), ...patch };
        await this.configStore.set(updated);
        return updated;
      },
      'settings:updateJavaPath': async (javaPath: string) => {
        await this.configStore.updateJavaPath(javaPath);
        return this.configStore.get();
      },
      'settings:updateHafenPath': async (hafenPath: string) => {
        await this.configStore.updateHafenPath(hafenPath);
        return this.configStore.get();
      },
      'settings:updateJavaVersion': async (isJava18: boolean) => {
        await this.configStore.updateJavaVersion(isJava18);
        return this.configStore.get();
      },
      'settings:updateMinimizeToTray': async (enabled: boolean) => {
        await this.configStore.updateMinimizeToTray(enabled);
        return this.configStore.get();
      },
      'settings:updateAutostartOnLogin': async (enabled: boolean) => {
        await this.configStore.updateAutostartOnLogin(enabled);
        return this.configStore.get();
      },
      'app:getVersion': () => this.options.version,

      // Scenarios
      'scenarios:get': () => this.scenarioCatalog.getScenarios(),
      'scenarios:getAreaName': (areaId: number) => this.scenarioCatalog.getAreaName(areaId),

      // Credentials
      'credentials:list': () => this.credentialsStore.list(),
      'credentials:create': async (label: string) => {
        if (!label?.trim()) {
          throw new Error('Label is required');
        }
        return await this.credentialsStore.create(label);
      },
      'credentials:updateLabel': async (id: string, label: string) => {
        if (!id?.trim()) {
          throw new Error('ID is required');
        }
        if (!label?.trim()) {
          throw new Error('Label is required');
        }
        await this.credentialsStore.updateLabel(id, label);
      },
      'credentials:delete': async (id: string) => {
        if (!id?.trim()) {
          throw new Error('ID is required');
        }
        const characters = this.charactersStore.findByCredentialId(id);
        if (characters.length > 0) {
          throw new Error(`Cannot delete credential: ${characters.length} character(s) still use it`);
        }
        await this.credentialsStore.delete(id);
        await this.vault.deleteSecret(id);
      },
      'credentials:setSecret': async (id: string, secret: { username: string; password: string }) => {
        if (!id?.trim()) {
          throw new Error('ID is required');
        }
        if (!secret?.username?.trim() || !secret?.password?.trim()) {
          throw new Error('Username and password are required');
        }
        if (!this.credentialsStore.findById(id)) {
          throw new Error('Credential not found');
        }
        await this.vault.setSecret(id, secret);
      },

      // Characters
      'characters:list': () => this.charactersStore.list(),
      'characters:create': async (character: Omit<Character, 'id'>) => {
        if (!this.credentialsStore.findById(character.credentialId)) {
          throw new Error('Credential not found');
        }
        return await this.charactersStore.create(character);
      },
      'characters:update': async (character: Character) => {
        if (!this.credentialsStore.findById(character.credentialId)) {
          throw new Error('Credential not found');
        }
        await this.charactersStore.updateCharacter(character);
      },
      'characters:delete': async (id: string) => {
        if (!id?.trim()) {
          throw new Error('ID is required');
        }
        const usingCharacter = this.schedulesStore.getAllEntries().filter(entry => entry.characterId === id);
        if (usingCharacter.length > 0) {
          throw new Error(`Cannot delete character: ${usingCharacter.length} schedule entry(ies) still use it`);
        }
        await this.charactersStore.delete(id);
      },

      // Schedules
      'schedules:list': () => this.schedulesStore.list(),
      'schedules:save': async (schedules: Schedule[]) => {
        for (const schedule of schedules) {
          for (const entry of schedule.entries) {
            if (!this.scenarioCatalog.findById(entry.scenarioId)) {
              throw new Error(`Scenario not found: ${entry.scenarioId}`);
            }
            if (!this.charactersStore.findById(entry.characterId)) {
              throw new Error(`Character not found: ${entry.characterId}`);
            }
          }
        }
        await this.schedulesStore.saveAll(schedules);
        this.scheduler.registerSchedules(schedules);
      },
      'schedules:toggle': async (id: string, enabled: boolean) => {
        await this.schedulesStore.toggleSchedule(id, enabled);
        this.scheduler.registerSchedules(this.schedulesStore.list());
      },

      // Runs
      'runs:test': async (entryId: string) => {
        if (!entryId?.trim()) {
          throw new Error('Entry ID is required');
        }
        const entry = this.schedulesStore.getAllEntries().find(e => e.id === entryId);
        if (!entry) {
          throw new Error('Schedule entry not found. Save the schedules (💾 Save All), then test.');
        }
        const scenario = this.scenarioCatalog.findById(entry.scenarioId);
        const character = this.charactersStore.findById(entry.characterId);
        if (!scenario) {
          throw new Error('Scenario not found');
        }
        if (!character) {
          throw new Error('Character not found');
        }
        if (this.options.isCharacterBlocked?.(character.id)) {
          throw new Error(`${character.name}'s account is being played in the browser. Close that game first.`);
        }
        const runId = await this.processManager.startRun(entryId, scenario, character, entry.maxDurationMs, entry.headlessMode);
        return { runId };
      },
      'runs:active': () => this.processManager.getActiveRuns(),
      'runs:upcoming': (limit: number = 10) => this.scheduler.getUpcomingRuns(limit),
      'runs:stop': async (runId: string) => {
        if (!runId?.trim()) {
          throw new Error('Run ID is required');
        }
        await this.processManager.stopRun(runId);
      },
      'runs:tail': (runId: string, lines: number = 100) => {
        if (!runId?.trim()) {
          throw new Error('Run ID is required');
        }
        return this.processManager.getRunLogs(runId, lines);
      },

      // History
      'history:query': (filter: HistoryFilter) => this.runHistory.query(filter || {}),

      // Screenshots
      'screenshot:getFile': async (relativePath: string) => {
        if (!relativePath?.trim()) {
          throw new Error('Screenshot path is required');
        }
        if (!this.screenshotService) {
          throw new Error('Screenshots are off here');
        }
        const fullPath = this.screenshotService.getScreenshotPath(relativePath);
        try {
          const data = await fsp.readFile(fullPath);
          return { data: data.toString('base64'), path: relativePath };
        } catch (error) {
          throw new Error(`Failed to read screenshot: ${error instanceof Error ? error.message : 'Unknown error'}`);
        }
      },
      'screenshot:getStats': async (days: number = 7) => {
        if (!this.screenshotService) {
          return { totalScreenshots: 0, totalSizeMB: 0, oldestDate: null, newestDate: null };
        }
        return await this.screenshotService.getScreenshotStats(days);
      },

      // Skip functionality
      'skip:set': (scheduleId: string, entryId: string) => this.scheduler.setRunSkipped(scheduleId, entryId),
      'skip:clear': (scheduleId: string, entryId: string) => this.scheduler.clearRunSkipped(scheduleId, entryId),
      'skip:list': () => this.scheduler.getSkippedRuns(),
    };
  }
}
