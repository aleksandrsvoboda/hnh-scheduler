import { app, BrowserWindow, Menu, Tray, nativeImage } from 'electron';
import * as path from 'path';
import * as fs from 'fs';
import { SchedulerCore } from './core';
import { CredentialVault } from './services/credential-vault';
import { IPCManager } from './ipc';
import { nurglingDataFolder } from './nurgling-folder';

class HnHSchedulerApp {
  private mainWindow?: BrowserWindow;
  private tray?: Tray;
  private trayUpdateInterval?: NodeJS.Timeout;
  public isQuitting = false;
  private core!: SchedulerCore;
  private ipcManager!: IPCManager;

  async initialize(): Promise<void> {
    try {
      const userData = app.getPath('userData');
      // The updater's folder: the scheduler's config.json (autolauncher/) and the plugin access key.
      // %APPDATA%\Haven and Hearth on Windows, ~/.config/... on Linux, ~/Library/Application Support/... on macOS.
      const appDataDir = path.join(userData, '..', 'Haven and Hearth');
      // Nurgling's own data (scenarios, areas): the same on Windows, ~/.haven on Linux and macOS.
      const nurglingDir = nurglingDataFolder();
      this.core = new SchedulerCore({
        configDir: path.join(appDataDir, 'autolauncher'),
        defaultDataDir: userData,
        hafenDataDir: nurglingDir,
        vault: new CredentialVault(),
        withScreenshots: true,
        version: app.getVersion(),
      });
      await this.core.initialize((configStore) => {
        // "Start on login" is registered with the OS by Electron
        configStore.onAutostartChange = (enabled) => {
          try {
            app.setLoginItemSettings({ openAtLogin: enabled, openAsHidden: enabled });
          } catch (error) {
            console.error('Failed to set login item settings:', error);
          }
        };
        // Sync auto-startup state with OS (in case settings got out of sync)
        configStore.syncAutostartState();
      });

      // Tray menu shows upcoming runs
      for (const ev of ['run:requested', 'run:skipped', 'run:completed', 'run:error']) {
        this.core.scheduler.on(ev, () => this.updateTrayMenuIfEnabled());
      }

      this.ipcManager = new IPCManager(
        this.core,
        nurglingDir,
        appDataDir,
        this.core.configStore.get().dataDir || path.join(appDataDir, 'autolauncher')
      );
    } catch (error) {
      console.error('Failed to initialize application:', error);
      throw error;
    }
  }

  async createMainWindow(): Promise<void> {
    const preloadPath = path.resolve(__dirname, '../preload/bridge.js');
    
    // Check if preload file exists
    try {
      const fs = require('fs');
      if (fs.existsSync(preloadPath)) {
      } else {
        console.error('✗ Preload script does not exist at:', preloadPath);
        // Try alternative path
        const altPath = path.resolve(__dirname, '../../dist/preload/bridge.js');
        if (fs.existsSync(altPath)) {
        }
      }
    } catch (error) {
      console.error('Error checking preload script:', error);
    }

    
    // Resolve icon path for both development and production
    const iconPath = app.isPackaged 
      ? path.join(process.resourcesPath, 'icon.png')
      : path.join(__dirname, '../../icon.png');
    
    const windowConfig: any = {
      width: 1200,
      height: 800,
      icon: iconPath,
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        preload: preloadPath,
      },
      show: false, // Show after ready
    };

    // Platform-specific window styling
    if (process.platform === 'win32') {
      // Windows: Custom frameless window
      windowConfig.frame = false;
    } else if (process.platform === 'darwin') {
      // macOS: Keep native traffic lights, hide title bar
      windowConfig.titleBarStyle = 'hiddenInset';
    } else {
      // Linux: Standard frame
      windowConfig.frame = true;
    }

    this.mainWindow = new BrowserWindow(windowConfig);

    // Update IPC manager with window reference for window controls
    this.ipcManager.setMainWindow(this.mainWindow);

    // Set up IPC event forwarding
    if (this.ipcManager && this.mainWindow.webContents) {
      this.ipcManager.setupEventForwarding(this.mainWindow.webContents);
    }

    // Load the renderer
    if (app.isPackaged) {
      // Production: load from built files inside asar
      
      // For asar-packaged apps, use path relative to asar root
      const rendererPath = path.join(__dirname, '../renderer/index.html');
      
      try {
        await this.mainWindow.loadFile(rendererPath);
      } catch (error) {
        console.error('Failed to load renderer from asar:', error);
        // Fallback: try loading a simple HTML string
        await this.mainWindow.loadURL('data:text/html,<h1>Loading Error</h1><p>Failed to load renderer</p>');
      }
    } else {
      // Development: load from Vite dev server
      await this.mainWindow.loadURL('http://localhost:3000');
      this.mainWindow.webContents.openDevTools();
    }

    // Show window immediately in development for debugging
    if (!app.isPackaged) {
      this.mainWindow.show();
      this.mainWindow.focus();
    }

    this.mainWindow.once('ready-to-show', () => {
      if (app.isPackaged) {
        this.mainWindow?.show();
        this.mainWindow?.focus();
      }
    });

    // Create tray if enabled in config
    await this.setupTray();

    this.mainWindow.on('close', (event) => {
      if (!this.isQuitting && this.shouldMinimizeToTray()) {
        event.preventDefault();
        this.hideWindow();
      }
      // If isQuitting is true or tray not enabled, allow normal close behavior
    });

    this.mainWindow.on('closed', () => {
      this.mainWindow = undefined;
    });

    this.mainWindow.webContents.on('did-fail-load', (event, errorCode, errorDescription, validatedURL) => {
      console.error('Failed to load:', errorCode, errorDescription, validatedURL);
    });

    this.mainWindow.webContents.on('did-finish-load', () => {
    });
  }

  private async setupTray(): Promise<void> {
    const config = this.core.configStore.get();
    if (!config.minimizeToTray) {
      return; // Tray not enabled
    }

    try {
      // Resolve tray icon path with multiple fallback locations for production
      let trayIconPath: string;
      if (app.isPackaged) {
        const possiblePaths = [
          // First try root-level tray icon (most reliable)
          path.join(process.resourcesPath, 'app.asar.unpacked', 'tray.png'),
          path.join(process.resourcesPath, 'tray.png'),
          // Then try build directory in resources
          path.join(process.resourcesPath, 'build', 'tray.png'),
          path.join(process.resourcesPath, 'app.asar.unpacked', 'build', 'tray.png'),
          // Then try relative to current directory
          path.join(__dirname, '../tray.png'),
          path.join(__dirname, '../../tray.png'),
          path.join(__dirname, '../build/tray.png'),
          path.join(__dirname, '../../build/tray.png'),
          // Finally try main icon as tray icon
          path.join(process.resourcesPath, 'icon.png'),
          path.join(__dirname, '../icon.png'),
          path.join(__dirname, '../../icon.png')
        ];

        trayIconPath = possiblePaths.find(p => fs.existsSync(p)) || possiblePaths[0];
      } else {
        trayIconPath = path.join(__dirname, '../../build/tray.png');
      }

      // Create tray icon with fallback handling
      let trayIcon = nativeImage.createFromPath(trayIconPath);

      // If tray icon is empty, try fallback to main icon
      if (trayIcon.isEmpty()) {
        const fallbackIconPath = app.isPackaged
          ? path.join(process.resourcesPath, 'icon.png')
          : path.join(__dirname, '../../icon.png');

        trayIcon = nativeImage.createFromPath(fallbackIconPath);
      }

      // Resize icon if it's too large (tray icons should be small)
      const iconSize = trayIcon.getSize();
      if (iconSize.width > 32 || iconSize.height > 32) {
        trayIcon = trayIcon.resize({ width: 22, height: 22 });
      }

      this.tray = new Tray(trayIcon);

      // Set tray tooltip
      this.tray.setToolTip('HnH Scheduler');

      // Create initial tray context menu
      this.updateTrayMenu();

      // Update tray menu every 30 seconds to keep times current
      this.trayUpdateInterval = setInterval(() => {
        this.updateTrayMenu();
      }, 30000);

      // Handle tray click to show/hide window
      this.tray.on('click', () => {
        if (this.mainWindow?.isVisible()) {
          this.hideWindow();
        } else {
          this.showWindow();
        }
      });

      // Handle double-click to show window (common pattern)
      this.tray.on('double-click', () => {
        this.showWindow();
      });

    } catch (error) {
      console.error('Failed to create tray:', error);
      // Tray creation failed, disable tray functionality
      this.tray = undefined;
    }
  }

  private shouldMinimizeToTray(): boolean {
    return this.tray !== undefined;
  }

  private hideWindow(): void {
    if (this.mainWindow) {
      this.mainWindow.hide();
      // Hide from taskbar when minimized to tray
      if (process.platform !== 'darwin') {
        this.mainWindow.setSkipTaskbar(true);
      }
    }
  }

  private showWindow(): void {
    if (this.mainWindow) {
      this.mainWindow.show();
      this.mainWindow.focus();
      // Show in taskbar when restored
      if (process.platform !== 'darwin') {
        this.mainWindow.setSkipTaskbar(false);
      }
    }
  }

  private quitApp(): void {
    this.isQuitting = true;
    app.quit();
  }

  public isTrayEnabled(): boolean {
    const config = this.core?.configStore?.get();
    return config?.minimizeToTray === true;
  }

  private updateTrayMenuIfEnabled(): void {
    if (this.isTrayEnabled() && this.tray) {
      this.updateTrayMenu();
    }
  }

  private updateTrayMenu(): void {
    if (!this.tray) return;

    try {
      // Get next 3 upcoming runs
      const upcomingRuns = this.core?.scheduler?.getUpcomingRuns(3) || [];

      // Build menu items
      const menuItems: any[] = [
        {
          label: 'Show HnH Scheduler',
          click: () => {
            this.showWindow();
          }
        }
      ];

      // Add upcoming runs section if any exist
      if (upcomingRuns.length > 0) {
        menuItems.push({ type: 'separator' });

        // Add header for upcoming runs
        menuItems.push({
          label: 'Upcoming Runs:',
          enabled: false
        });

        // Add each upcoming run
        upcomingRuns.forEach(run => {
          // Get scenario name
          const scenarios = this.core?.scenarioCatalog?.getScenarios() || [];
          const scenario = scenarios.find(s => s.id === run.scenarioId);
          const scenarioName = scenario?.name || `Scenario ${run.scenarioId}`;

          // Format time (show as HH:MM:SS)
          const runTime = new Date(run.nextRunAt);
          const timeString = runTime.toLocaleTimeString('en-US', {
            hour12: false,
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit'
          });

          menuItems.push({
            label: `${scenarioName} - ${timeString}`,
            enabled: false // Disabled - shows as grayed out, not clickable
          });
        });
      }

      // Add separator and quit option
      menuItems.push(
        { type: 'separator' },
        {
          label: 'Quit',
          click: () => {
            this.quitApp();
          }
        }
      );

      // Build and set the menu
      const contextMenu = Menu.buildFromTemplate(menuItems);
      this.tray.setContextMenu(contextMenu);

    } catch (error) {
      console.error('Failed to update tray menu:', error);

      // Fallback to basic menu
      const basicMenu = Menu.buildFromTemplate([
        {
          label: 'Show HnH Scheduler',
          click: () => {
            this.showWindow();
          }
        },
        { type: 'separator' },
        {
          label: 'Quit',
          click: () => {
            this.quitApp();
          }
        }
      ]);
      this.tray.setContextMenu(basicMenu);
    }
  }

  async cleanup(): Promise<void> {

    try {
      // Stop tray updates
      if (this.trayUpdateInterval) {
        clearInterval(this.trayUpdateInterval);
        this.trayUpdateInterval = undefined;
      }

      // Destroy tray
      if (this.tray) {
        this.tray.destroy();
        this.tray = undefined;
      }
      await this.core?.shutdown();

    } catch (error) {
      console.error('Error during cleanup:', error);
    }
  }
}

// Application lifecycle
const hnhApp = new HnHSchedulerApp();

app.whenReady().then(async () => {
  try {
    await hnhApp.initialize();
    await hnhApp.createMainWindow();

    // Remove default menu on Windows/Linux
    if (process.platform !== 'darwin') {
      Menu.setApplicationMenu(null);
    }
  } catch (error) {
    console.error('Failed to start application:', error);
    app.quit();
  }
});

app.on('window-all-closed', () => {
  // On macOS, keep app running when all windows closed
  if (process.platform === 'darwin') {
    return;
  }

  // On other platforms, only quit if tray is not active
  if (!hnhApp.isTrayEnabled()) {
    app.quit();
  }
  // If tray is active, keep app running
});

app.on('activate', async () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    await hnhApp.createMainWindow();
  }
});

app.on('before-quit', async () => {
  hnhApp.isQuitting = true;
  await hnhApp.cleanup();
});

// When the app is started by another program (the Nurgling updater, say), its stdout and
// stderr are pipes that nobody reads. Once such a pipe fills up or its reader exits, every
// console write fails. Swallow those errors: otherwise the failed write throws, the handler
// below logs it, that log fails too, and the app spins on a full core, running nothing.
for (const stream of [process.stdout, process.stderr]) {
  stream.on('error', () => { /* broken pipe: there is nowhere to report this */ });
}

// Handle uncaught exceptions. Logging here must never throw, or we loop forever.
let loggingFailed = false;
const logSafely = (...args: unknown[]) => {
  if (loggingFailed) {
    return;
  }
  try {
    console.error(...args);
  } catch {
    loggingFailed = true;
  }
};

process.on('uncaughtException', (error) => {
  logSafely('Uncaught exception:', error);
});

process.on('unhandledRejection', (reason, promise) => {
  logSafely('Unhandled rejection at:', promise, 'reason:', reason);
});