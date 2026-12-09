import { spawn, ChildProcess, exec } from 'child_process';
import { EventEmitter } from 'events';
import { v4 as uuidv4 } from 'uuid';
import * as os from 'os';
import * as path from 'path';
import { ActiveRun, RunRecord, Scenario, Character } from '../types';
import { SecretVault, CredentialSecret } from './credential-vault';
import { ScreenshotService, ScreenshotResult } from './screenshot-service';

export interface ProcessRun {
  runId: string;
  entryId: string;
  process: ChildProcess;
  startedAt: Date;
  maxDurationMs: number;
  scenario: Scenario;
  character: Character;
  credentials: CredentialSecret | null;
  logBuffer: string[];
  timeout?: NodeJS.Timeout;
  gracefulTimeout?: NodeJS.Timeout;
  configFilePath?: string; // Path to temporary bot config file
  stackTraceFile?: string; // Path to temporary stack trace file
  stackTraceData?: any; // Parsed stack trace data for timeout runs
  screenshotResult?: ScreenshotResult; // Result of timeout screenshot attempt
  isTimeoutTermination?: boolean; // Flag to track timeout-initiated terminations
}

export class ProcessManager extends EventEmitter {
  private activeRuns = new Map<string, ProcessRun>();
  private readonly MAX_LOG_BUFFER_LINES = 1000;
  /** Lines of client output kept in the run history for a run that didn't succeed. */
  static readonly LOG_TAIL_LINES = 50;

  constructor(
    private credentialVault: SecretVault,
    private getConfig: () => any,
    private screenshotService?: ScreenshotService
  ) {
    super();
  }

  async startRun(
    entryId: string,
    scenario: Scenario,
    character: Character,
    maxDurationMs: number,
    entryHeadlessMode?: boolean
  ): Promise<string> {
    const runId = uuidv4();
    
    // Get credentials
    const credentials = await this.credentialVault.getSecret(character.credentialId);
    
    if (!credentials && !this.credentialVault.isFallbackMode()) {
      throw new Error(`No credentials found for character ${character.name}`);
    }

    // Create temporary bot config file (like the old Java app)
    const os = require('os');
    const fs = require('fs');
    const path = require('path');

    const tempDir = os.tmpdir();
    const configFileName = `bot_config-${runId}.json`;
    const configFilePath = path.join(tempDir, configFileName);

    // Create stack trace file path for debugging timeout scenarios
    const stackTraceFileName = `stack_trace-${runId}.json`;
    const stackTraceFilePath = path.join(tempDir, stackTraceFileName);

    // Write bot config file with credentials, scenario info, and stack trace file path
    const botConfig = {
      user: credentials?.username || '',
      password: credentials?.password || '',
      character: character.name,
      scenarioId: scenario.id,
      stackTraceFile: stackTraceFilePath
    };

    // The file holds the account password: only this user may read it (a server's temp folder is shared).
    fs.writeFileSync(configFilePath, JSON.stringify(botConfig, null, 2), { encoding: 'utf8', mode: 0o600 });

    // Use Hafen client command like the old app with configurable paths
    const config = this.getConfig();
    const javaCommand = config.javaPath || 'java';
    const hafenJarPath = config.hafenPath || 'hafen.jar';
    const isJava18 = config.isJava18 || false;
    
    // Headless mode: global setting overrides all, otherwise use entry-specific setting
    const headlessMode = config.forceHeadless || config.headlessMode || entryHeadlessMode || false;

    // heapMb is set on servers, where 4 GB per run would not fit; the desktop keeps its fixed 4 GB.
    const heapArgs: string[] = config.heapMb ? [`-Xmx${config.heapMb}m`] : ['-Xms4g', '-Xmx4g'];

    let javaArgs;
    if (isJava18) {
      javaArgs = [
        '-jar', ...heapArgs,
        '--add-exports', 'java.base/java.lang=ALL-UNNAMED',
        '--add-exports', 'java.desktop/sun.awt=ALL-UNNAMED',
        '--add-exports', 'java.desktop/sun.java2d=ALL-UNNAMED',
        hafenJarPath
      ];
    } else {
      javaArgs = config.heapMb ? [...heapArgs, '-jar', hafenJarPath] : ['-jar', hafenJarPath];
    }

    // Add headless flag if enabled
    if (headlessMode) {
      javaArgs.push('-h');
    }

    // Add bot config file path
    javaArgs.push('-bots', configFilePath);

    // Spawn process with optional minimized launch
    // Use the hafen.jar's directory as the working directory
    // This ensures resources are loaded relative to the jar file
    const hafenDir = path.dirname(path.resolve(hafenJarPath));

    let childProcess: ChildProcess;

    if (config.autoMinimizeWindow) {
      childProcess = this.spawnMinimized(javaCommand, javaArgs, hafenDir);
    } else {
      childProcess = spawn(javaCommand, javaArgs, {
        cwd: hafenDir,
        stdio: ['ignore', 'pipe', 'pipe']
      });
    }

    const run: ProcessRun = {
      runId,
      entryId,
      process: childProcess,
      startedAt: new Date(),
      maxDurationMs,
      scenario,
      character,
      credentials,
      logBuffer: [],
      configFilePath,
      stackTraceFile: stackTraceFilePath
    };

    this.activeRuns.set(runId, run);

    // Set up logging
    this.setupLogging(run);

    // Set up timeout
    this.setupTimeout(run);

    // Handle process exit
    childProcess.on('exit', (code, signal) => {
      this.handleProcessExit(runId, code, signal);
    });

    childProcess.on('error', (error) => {
      this.handleProcessError(runId, error);
    });

    this.emit('run:started', {
      runId,
      entryId,
      pid: childProcess.pid!,
      startedAt: run.startedAt.toISOString(),
      scenario: scenario.name,
      character: character.name
    });


    return runId;
  }

  async stopRun(runId: string): Promise<void> {
    const run = this.activeRuns.get(runId);
    if (!run) {
      throw new Error(`Run ${runId} not found`);
    }

    // Cancel timeouts
    if (run.timeout) {
      clearTimeout(run.timeout);
      run.timeout = undefined;
    }
    if (run.gracefulTimeout) {
      clearTimeout(run.gracefulTimeout);
      run.gracefulTimeout = undefined;
    }

    try {
      if (os.platform() === 'win32') {
        // Windows: taskkill verwenden
        exec(`taskkill /PID ${run.process.pid} /T /F`, (err) => {
          if (err) {
            console.error(`taskkill failed for PID ${run.process.pid}:`, err);
          }
        });
      } else {
        // Linux/macOS: normal mit SIGINT
        run.process.kill('SIGINT');
      }

      // Force kill after 10 seconds if still running
      run.gracefulTimeout = setTimeout(() => {
        if (this.activeRuns.has(runId)) {
          this.forceKillProcess(run);
        }
      }, 10000);
    } catch (error) {
      console.error(`Failed to stop run ${runId}:`, error);
      this.forceKillProcess(run);
    }
  }

  private forceKillProcess(run: ProcessRun): void {
    try {
      if (os.platform() === 'win32') {
        exec(`taskkill /PID ${run.process.pid} /T /F`, (err) => {
          if (err) {
            console.error(`force taskkill failed for PID ${run.process.pid}:`, err);
          }
        });
      } else {
        run.process.kill('SIGKILL');
      }
    } catch (error) {
      console.error(`Failed to force kill process ${run.process.pid}:`, error);
    }
  }

  private setupLogging(run: ProcessRun): void {
    const { process: childProcess, runId } = run;

    // Killing the client with taskkill /T /F breaks these pipes mid-write. Without a
    // listener the stream's 'error' event is thrown as an uncaught exception.
    for (const stream of [childProcess.stdout, childProcess.stderr, childProcess.stdin]) {
      stream?.on('error', (error: NodeJS.ErrnoException) => {
        if (error.code !== 'EPIPE' && error.code !== 'ERR_STREAM_DESTROYED') {
          console.warn(`[ProcessManager] stdio error for run ${runId}:`, error.message);
        }
      });
    }

    if (childProcess.stdout) {
      childProcess.stdout.on('data', (data: Buffer) => {
        const lines = data.toString().split('\n');
        this.addToLogBuffer(run, lines, 'stdout');
        this.emit('run:output', { runId, type: 'stdout', data: data.toString() });
      });
    }

    if (childProcess.stderr) {
      childProcess.stderr.on('data', (data: Buffer) => {
        const lines = data.toString().split('\n');
        this.addToLogBuffer(run, lines, 'stderr');
        this.emit('run:output', { runId, type: 'stderr', data: data.toString() });
      });
    }
  }

  private addToLogBuffer(run: ProcessRun, lines: string[], type: 'stdout' | 'stderr'): void {
    const timestamp = new Date().toISOString();
    
    for (const line of lines) {
      if (line.trim()) {
        run.logBuffer.push(`[${timestamp}] [${type}] ${line}`);
        
        // Keep buffer size manageable
        if (run.logBuffer.length > this.MAX_LOG_BUFFER_LINES) {
          run.logBuffer.shift();
        }
      }
    }
  }

  private setupTimeout(run: ProcessRun): void {
    run.timeout = setTimeout(() => {
      // Mark this run as being terminated due to timeout
      run.isTimeoutTermination = true;

      // Attempt to capture screenshot before killing process (non-blocking)
      this.captureTimeoutScreenshot(run).catch(error => {
        console.error(`[ProcessManager] Screenshot capture failed for run ${run.runId}:`, error);
      });

      // Attempt to read stack trace before killing process (non-blocking)
      this.captureStackTrace(run).catch(error => {
        console.error(`[ProcessManager] Stack trace capture failed for run ${run.runId}:`, error);
      });

      // Proceed with process termination after a brief delay for screenshot and stack trace
      setTimeout(() => {
        try {
          if (os.platform() === 'win32') {
            exec(`taskkill /PID ${run.process.pid} /T /F`, (err) => {
              if (err) {
                console.error(`timeout taskkill failed for PID ${run.process.pid}:`, err);
              }
            });
          } else {
            run.process.kill('SIGINT');
          }

          this.emit('run:timeout', { runId: run.runId, stage: 'graceful' });

          // Force kill after 10 seconds if process doesn't exit
          run.gracefulTimeout = setTimeout(() => {
            if (this.activeRuns.has(run.runId)) {
              this.forceKillProcess(run);
              this.emit('run:timeout', { runId: run.runId, stage: 'force' });
            }
          }, 10000);
        } catch (error) {
          console.error(`Failed to timeout run ${run.runId}:`, error);
          this.forceKillProcess(run);
        }
      }, 100); // Brief delay to allow screenshot capture to start
    }, run.maxDurationMs);
  }

  private async captureTimeoutScreenshot(run: ProcessRun): Promise<void> {
    // Skip if screenshot service is not available
    if (!this.screenshotService) {
      run.screenshotResult = {
        success: false,
        error: 'Screenshot service not available'
      };
      return;
    }

    try {
      const config = this.getConfig();

      // Check if timeout screenshots are enabled
      if (!config.timeoutScreenshots) {
        run.screenshotResult = {
          success: false,
          error: 'Screenshots disabled in configuration'
        };
        return;
      }

      // Capture screenshot with configurable timeout
      const screenshotTimeout = config.screenshotTimeout || 3000;
      const result = await this.screenshotService.captureTimeoutScreenshot({
        runId: run.runId,
        targetWindowTitle: 'Haven and Hearth',
        targetProcessName: 'java',
        timeout: screenshotTimeout
      });

      // Store result in the run object
      run.screenshotResult = result;

    } catch (error) {
      const errorMessage = `Screenshot capture error: ${error instanceof Error ? error.message : String(error)}`;
      console.error(`[ProcessManager] ${errorMessage}`);

      // Store the error result
      run.screenshotResult = {
        success: false,
        error: errorMessage
      };
    }
  }

  private async captureStackTrace(run: ProcessRun): Promise<void> {
    // Skip if stack trace file path is not available
    if (!run.stackTraceFile) {
      return;
    }

    try {
      const fs = require('fs');

      // Check if stack trace file exists
      if (!fs.existsSync(run.stackTraceFile)) {
        return;
      }

      // Read and parse stack trace file
      const content = fs.readFileSync(run.stackTraceFile, 'utf8');
      const stackTraceData = JSON.parse(content);

      // Store stack trace data in the run object for later use in RunRecord
      run.stackTraceData = stackTraceData;

    } catch (error) {
      console.warn(`[ProcessManager] Failed to read stack trace for run ${run.runId}:`, error);
    }
  }

  private readStackTraceNow(run: ProcessRun): void {
    try {
      const fs = require('fs');
      if (run.stackTraceFile && fs.existsSync(run.stackTraceFile)) {
        run.stackTraceData = JSON.parse(fs.readFileSync(run.stackTraceFile, 'utf8'));
      }
    } catch (error) {
      console.warn(`[ProcessManager] Failed to read stack trace for run ${run.runId}:`, error);
    }
  }

  private cleanupTempFiles(run: ProcessRun): void {
    const fs = require('fs');

    // Clean up bot config file
    if (run.configFilePath) {
      try {
        if (fs.existsSync(run.configFilePath)) {
          fs.unlinkSync(run.configFilePath);
        }
      } catch (error) {
        console.error(`Failed to delete config file ${run.configFilePath}:`, error);
      }
    }

    // Clean up stack trace file
    if (run.stackTraceFile) {
      try {
        if (fs.existsSync(run.stackTraceFile)) {
          fs.unlinkSync(run.stackTraceFile);
        }
      } catch (error) {
        console.error(`Failed to delete stack trace file ${run.stackTraceFile}:`, error);
      }
    }

    // Clean up potential .tmp files
    if (run.stackTraceFile) {
      try {
        const tempFile = run.stackTraceFile + '.tmp';
        if (fs.existsSync(tempFile)) {
          fs.unlinkSync(tempFile);
        }
      } catch (error) {
        console.error(`Failed to delete temp stack trace file:`, error);
      }
    }
  }

  private handleProcessExit(runId: string, code: number | null, signal: NodeJS.Signals | null): void {
    const run = this.activeRuns.get(runId);
    if (!run) return;

    // Clean up timeouts
    if (run.timeout) {
      clearTimeout(run.timeout);
    }
    if (run.gracefulTimeout) {
      clearTimeout(run.gracefulTimeout);
    }

    const endTime = new Date();
    const durationMs = endTime.getTime() - run.startedAt.getTime();
    
    let status: RunRecord['status'] = 'success';

    // Check if this was a timeout termination (more reliable than duration check)
    const isTimeoutTermination = run.isTimeoutTermination || false;

    if (isTimeoutTermination) {
      status = 'timeout';
    } else if (signal === 'SIGINT' || signal === 'SIGKILL' || signal === 'SIGTERM') {
      // Fallback to duration check for signal-based terminations
      status = durationMs >= run.maxDurationMs ? 'timeout' : 'killed';
    } else if (code !== 0) {
      status = 'error';
    }

    // A failed run that didn't time out: the client's last stack trace still says where it was.
    if (status !== 'success' && !run.stackTraceData && run.stackTraceFile) {
      this.readStackTraceNow(run);
    }

    const record: RunRecord = {
      ts: endTime.toISOString(),
      runId,
      entryId: run.entryId,
      scheduleId: '', // Will be filled by caller
      scenarioId: run.scenario.id,
      characterId: run.character.id,
      status,
      exitCode: code || undefined,
      signal: signal || undefined,
      durationMs,
      screenshotPath: run.screenshotResult?.success ? run.screenshotResult.filePath : undefined,
      screenshotError: run.screenshotResult && !run.screenshotResult.success ? run.screenshotResult.error : undefined,
      // Stack trace fields for timeout debugging
      lastStackTrace: run.stackTraceData?.currentAction || undefined,
      stackTraceTimestamp: run.stackTraceData?.timestamp || undefined,
      stackTraceBotName: run.stackTraceData?.botName || undefined,
      stackTraceBreadcrumb: run.stackTraceData?.breadcrumb || undefined,
      stackTracePosition: run.stackTraceData?.playerTile || undefined,
      stackTraceHand: run.stackTraceData?.hand || undefined,
      logTail: status !== 'success' ? run.logBuffer.slice(-ProcessManager.LOG_TAIL_LINES) : undefined
    };

    // Clean up temporary files
    this.cleanupTempFiles(run);

    this.activeRuns.delete(runId);

    this.emit('run:exit', {
      runId,
      record,
      logBuffer: run.logBuffer
    });
  }

  private handleProcessError(runId: string, error: Error): void {
    const run = this.activeRuns.get(runId);
    if (!run) return;

    console.error(`Process error for run ${runId}:`, error);
    
    // Clean up timeouts
    if (run.timeout) {
      clearTimeout(run.timeout);
    }
    if (run.gracefulTimeout) {
      clearTimeout(run.gracefulTimeout);
    }

    const endTime = new Date();
    const durationMs = endTime.getTime() - run.startedAt.getTime();

    const record: RunRecord = {
      ts: endTime.toISOString(),
      runId,
      entryId: run.entryId,
      scheduleId: '', // Will be filled by caller
      scenarioId: run.scenario.id,
      characterId: run.character.id,
      status: 'error',
      durationMs,
      error: error.message,
      logTail: run.logBuffer.slice(-ProcessManager.LOG_TAIL_LINES)
    };

    // Clean up temporary config file
    if (run.configFilePath) {
      try {
        const fs = require('fs');
        if (fs.existsSync(run.configFilePath)) {
          fs.unlinkSync(run.configFilePath);
        }
      } catch (error) {
        console.error(`Failed to delete config file ${run.configFilePath}:`, error);
      }
    }

    this.activeRuns.delete(runId);

    this.emit('run:error', {
      runId,
      error: error.message,
      record,
      logBuffer: run.logBuffer
    });
  }

  getActiveRuns(): ActiveRun[] {
    const now = Date.now();
    
    return Array.from(this.activeRuns.values()).map(run => ({
      runId: run.runId,
      entryId: run.entryId,
      pid: run.process.pid!,
      startedAt: run.startedAt.toISOString(),
      elapsedMs: now - run.startedAt.getTime(),
      remainingMs: Math.max(0, run.maxDurationMs - (now - run.startedAt.getTime()))
    }));
  }

  getRunLogs(runId: string, lines?: number): string {
    const run = this.activeRuns.get(runId);
    if (!run) {
      throw new Error(`Run ${runId} not found`);
    }

    const logLines = lines ? run.logBuffer.slice(-lines) : run.logBuffer;
    return logLines.join('\n');
  }

  isRunActive(runId: string): boolean {
    return this.activeRuns.has(runId);
  }

  /**
   * Spawn process with platform-specific minimized launch
   */
  private spawnMinimized(javaCommand: string, javaArgs: string[], cwd: string): ChildProcess {
    const platform = os.platform();
    
    console.log(`[ProcessManager] Launching minimized on platform: ${platform}`);
    
    switch (platform) {
      case 'win32':
        // Windows: Launch normally but with windowsHide, then minimize via PowerShell
        const winProcess = spawn(javaCommand, javaArgs, {
          cwd,
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true
        });
        
        // Use PowerShell to minimize after window appears
        setTimeout(() => {
          if (winProcess.pid) {
            spawn('powershell', ['-WindowStyle', 'Hidden', '-Command', `
              try {
                $process = Get-Process -Id ${winProcess.pid} -ErrorAction Stop;
                if ($process.MainWindowHandle -ne 0) {
                  Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class Win32 { [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow); }';
                  [Win32]::ShowWindow($process.MainWindowHandle, 2);
                }
              } catch { }
            `], { stdio: 'ignore' });
          }
        }, 2000);
        
        return winProcess;
        
      case 'darwin':
        // macOS: Launch with nohup and minimize via AppleScript shortly after
        const macProcess = spawn(javaCommand, javaArgs, {
          cwd,
          stdio: ['ignore', 'pipe', 'pipe'],
          detached: false
        });
        
        // Minimize after a short delay using AppleScript
        setTimeout(() => {
          spawn('osascript', ['-e', `
            tell application "System Events"
              set javaProcesses to every process whose name contains "java"
              repeat with proc in javaProcesses
                try
                  tell proc
                    set windowList to every window
                    repeat with win in windowList
                      set minimized of win to true
                    end repeat
                  end tell
                end try
              end repeat
            end tell
          `], { stdio: 'ignore' });
        }, 2000);
        
        return macProcess;
        
      case 'linux':
        // Linux: Regular spawn, then minimize with xdotool
        const linuxProcess = spawn(javaCommand, javaArgs, {
          cwd,
          stdio: ['ignore', 'pipe', 'pipe'],
          env: { ...process.env, DISPLAY: process.env.DISPLAY || ':0' }
        });
        
        // Use xdotool to minimize after window appears
        setTimeout(() => {
          const minimizeScript = `
            # Wait for window to appear and minimize it
            for i in {1..5}; do
              sleep 1
              if xdotool search --pid ${linuxProcess.pid} --onlyvisible 2>/dev/null | head -1 | xargs -I {} xdotool windowminimize {} 2>/dev/null; then
                echo "Window minimized successfully"
                break
              fi
            done
          `;
          
          spawn('bash', ['-c', minimizeScript], { stdio: 'ignore' });
        }, 1000);
        
        return linuxProcess;
        
      default:
        console.warn(`[ProcessManager] Minimized launch not supported on platform: ${platform}`);
        // Fallback to regular spawn
        return spawn(javaCommand, javaArgs, {
          cwd,
          stdio: ['ignore', 'pipe', 'pipe']
        });
    }
  }
}