// Base types from storage schema
export interface Config {
  schemaVersion: 1;
  globalConcurrencyLimit: number;
  autostartOnLogin: boolean;
  logRetentionDays: number;
  dataDir?: string;
  // Hafen game configuration
  javaPath?: string;
  hafenPath?: string;
  isJava18?: boolean;
  headlessMode?: boolean;               // Run scenarios without game window
  // Window management
  autoMinimizeWindow?: boolean;
  minimizeToTray?: boolean;
  // Screenshot configuration
  timeoutScreenshots?: boolean;         // Enable/disable timeout screenshots
  screenshotRetentionDays?: number;     // Cleanup policy for screenshots
  screenshotTimeout?: number;           // Timeout for screenshot capture (ms)
  // Hidden features
  advancedMode?: boolean;               // Unlocks advanced/hidden features
  // Server mode (set by the Linux server; unset on a desktop)
  forceHeadless?: boolean;              // Every run is headless, whatever the entry says
  heapMb?: number;                      // Java heap per run (-Xmx); unset = the desktop's fixed 4 GB
  // Desktop: the paired server (Settings -> Server)
  remoteServer?: RemoteServerRef;
}

export interface RemoteServerRef {
  url: string;                          // https://host:port
  fingerprint: string;                  // SHA-256 of the server's certificate, AA:BB:...
  certPem: string;                      // the certificate itself, trusted for this server only
  token: string;                        // device session from the server's login
  view: 'local' | 'server';             // which scheduler this window shows
  lastSentAt?: string;
  lastSentSummary?: string;
}

export interface ScenarioStep {
  id: string;
  params: Record<string, any>;
}

export interface Scenario {
  id: number;
  name: string;
  steps: ScenarioStep[];
}

export interface NurglingScenarios {
  scenarios: Scenario[];
}

export interface Area {
  id: number;
  name: string;
}

export interface NurglingAreas {
  areas: Area[];
}

export interface CredentialRef {
  id: string;
  label: string;
}

export interface CredentialsFile {
  schemaVersion: 1;
  credentials: CredentialRef[];
}

export interface Character {
  id: string;
  name: string;
  credentialId: string;
  meta?: Record<string, any>;
}

export interface CharactersFile {
  schemaVersion: 1;
  characters: Character[];
}

// Weekly schedule: maps day index (0=Monday, 6=Sunday) to array of times ("HH:MM")
export interface WeeklySchedule {
  [dayIndex: number]: string[];
}

export type Cadence =
  | { type: "cron"; expression: string; startTimeISO?: string }
  | { type: "every"; unit: "minutes" | "hours"; n: number; startTimeISO?: string }
  | { type: "once"; atISO: string }
  | { type: "weekly"; schedule: WeeklySchedule };

export type OverlapPolicy = "skip" | "queue" | "kill-previous";

export interface ScheduleEntry {
  id: string;
  scenarioId: number;
  characterId: string;
  cadence: Cadence;
  maxDurationMs: number;
  overlapPolicy: OverlapPolicy;
  retries?: { max: number; backoffMs: number };
  enabled: boolean;
  headlessMode?: boolean;           // Override global headless setting for this entry
}

export interface Schedule {
  id: string;
  name: string;
  enabled: boolean;
  concurrencyLimit?: number;
  entries: ScheduleEntry[];
}

export interface SchedulesFile {
  schemaVersion: 1;
  schedules: Schedule[];
}

export interface RunRecord {
  ts: string;
  runId: string;
  entryId: string;
  scheduleId: string;
  scenarioId: number;
  characterId: string;
  status: "success" | "error" | "timeout" | "killed" | "skipped";
  exitCode?: number;
  signal?: string;
  durationMs: number;
  error?: string;
  screenshotPath?: string;      // Relative path to screenshot file
  screenshotError?: string;     // Error message if screenshot failed
  // Stack trace fields for timeout debugging
  lastStackTrace?: string;      // Last known executing action
  stackTraceTimestamp?: string; // When stack trace was captured
  stackTraceBotName?: string;   // Name of the bot that was running
  stackTraceBreadcrumb?: string; // The bot's steps, outermost first ("Forager > PathFinder")
  stackTracePosition?: string;  // Player tile when last written ("x, y")
  stackTraceHand?: string;      // Item in hand, if any
  logTail?: string[];           // Last lines of client output, for runs that didn't succeed
}

export interface ActiveRun {
  runId: string;
  entryId: string;
  pid: number;
  startedAt: string;
  elapsedMs: number;
  remainingMs: number;
}

export interface HistoryFilter {
  fromISO?: string;
  toISO?: string;
  scenarioId?: number;
  characterId?: string;
  status?: "success" | "error" | "timeout" | "killed";
}

export interface UpcomingRun {
  entryId: string;
  scheduleId: string;
  scenarioId: number;
  characterId: string;
  nextRunAt: string;
  cadenceType: string;
}