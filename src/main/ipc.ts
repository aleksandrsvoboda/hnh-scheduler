import { ipcMain, shell, dialog, BrowserWindow, WebContents } from 'electron';
import * as os from 'os';
import * as path from 'path';
import { SchedulerCore } from './core';
import { RemoteClient } from './remote/remote-client';
import { sendToServer, getServerState } from './remote/send';
import { RemoteServerRef } from './types';

/** Requests that are about this PC (its window, files and pairing): never sent to the server. */
const LOCAL_ONLY = new Set(['app:getVersion']);

export class IPCManager {
  private webContents?: WebContents;
  private remote?: RemoteClient;
  private remoteConnected = false;

  constructor(
    private core: SchedulerCore,
    private havenDir: string,
    private appDataDir: string,
    private dataDirForOpen: string,
    private mainWindow?: BrowserWindow
  ) {
    const ref = this.core.configStore.get().remoteServer;
    if (ref) {
      this.useRemote(ref);
    }
    this.setupHandlers();
  }

  setMainWindow(mainWindow: BrowserWindow): void {
    this.mainWindow = mainWindow;
  }

  private get showingServer(): boolean {
    return !!this.remote && this.remote.server.view === 'server';
  }

  private useRemote(ref: RemoteServerRef): void {
    this.remote?.stop();
    this.remote = new RemoteClient(ref);
    this.remote.on('event', (channel: string, data: unknown) => {
      if (this.showingServer) this.webContents?.send(channel, data);
    });
    this.remote.on('connection', (up: boolean) => {
      this.remoteConnected = up;
      this.webContents?.send('remote:connection', up);
    });
    if (ref.view === 'server') {
      this.remote.listen();
    }
  }

  private async saveRemote(ref: RemoteServerRef | undefined): Promise<void> {
    await this.core.configStore.update(c => {
      const next = { ...c };
      if (ref) next.remoteServer = ref; else delete next.remoteServer;
      return next;
    });
  }

  private setupHandlers(): void {
    // Everything the scheduler does: here, or on the paired server when the window shows the server.
    for (const [channel, fn] of Object.entries(this.core.handlers())) {
      ipcMain.handle(channel, (_, ...args) => {
        if (this.showingServer && !LOCAL_ONLY.has(channel)) {
          return this.remote!.invoke(channel, args);
        }
        const result = fn(...args);
        // The server's device token stays in this process: settings go to the window without it.
        if (channel.startsWith('settings:')) {
          return Promise.resolve(result).then((c: any) => {
            if (c && typeof c === 'object' && 'remoteServer' in c) {
              const { remoteServer, ...rest } = c;
              return rest;
            }
            return c;
          });
        }
        return result;
      });
    }

    // The server's own requests (Settings while showing the server)
    for (const channel of ['server:info', 'server:setAllowIps', 'server:updateNurgling']) {
      ipcMain.handle(channel, (_, ...args) => {
        if (!this.remote) throw new Error('No server is paired');
        return this.remote.invoke(channel, args);
      });
    }

    // Pairing with a server (always about this PC)
    ipcMain.handle('remote:status', async () => {
      const r = this.remote?.server;
      return r ? {
        paired: true,
        url: r.url,
        fingerprint: r.fingerprint,
        view: r.view,
        connected: this.remoteConnected,
        lastSentAt: r.lastSentAt,
        lastSentSummary: r.lastSentSummary,
      } : { paired: false };
    });

    ipcMain.handle('remote:info', async () => {
      if (!this.remote) throw new Error('No server is paired');
      return this.remote.invoke('server:info', []);
    });

    ipcMain.handle('remote:pair', async (_, code: string) => {
      const ref = await RemoteClient.pair(String(code ?? ''), `HnH Scheduler on ${os.hostname()}`);
      ref.view = 'local';
      await this.saveRemote(ref);
      this.useRemote(ref);
      return { ok: true };
    });

    ipcMain.handle('remote:unpair', async () => {
      if (this.remote) {
        await this.remote.request('POST', '/api/logout', {}).catch(() => undefined);
        this.remote.stop();
        this.remote = undefined;
      }
      await this.saveRemote(undefined);
      this.mainWindow?.reload();
    });

    ipcMain.handle('remote:setView', async (_, view: 'local' | 'server') => {
      if (!this.remote) throw new Error('No server is paired');
      const ref = { ...this.remote.server, view: view === 'server' ? 'server' as const : 'local' as const };
      await this.saveRemote(ref);
      this.useRemote(ref);
      // Every screen reloads from the side it now shows.
      this.mainWindow?.reload();
    });

    ipcMain.handle('remote:send', async (_, turnOffHere: boolean) => {
      if (!this.remote) throw new Error('No server is paired');
      const r = await sendToServer(this.core, this.havenDir, this.appDataDir, this.remote, !!turnOffHere);
      const ref = { ...this.remote.server, lastSentAt: new Date().toISOString(), lastSentSummary: r.summary };
      await this.saveRemote(ref);
      this.useRemote(ref);
      return r;
    });

    ipcMain.handle('remote:getState', async () => {
      if (!this.remote) throw new Error('No server is paired');
      return getServerState(this.remote, this.havenDir);
    });

    ipcMain.handle('remote:openInBrowser', async () => {
      if (!this.remote) throw new Error('No server is paired');
      await shell.openExternal(this.remote.server.url);
    });

    // This PC's window and files
    ipcMain.handle('app:openDataDir', async () => {
      await shell.openPath(this.dataDirForOpen);
    });

    ipcMain.handle('app:browseFile', async (_, options: { title: string; filters: any[] }) => {
      const result = await dialog.showOpenDialog({
        title: options.title,
        filters: options.filters,
        properties: ['openFile']
      });
      if (result.canceled || result.filePaths.length === 0) {
        return null;
      }
      return result.filePaths[0];
    });

    ipcMain.handle('app:minimizeWindow', () => {
      this.mainWindow?.minimize();
    });

    ipcMain.handle('app:toggleMaximizeWindow', () => {
      if (this.mainWindow) {
        if (this.mainWindow.isMaximized()) {
          this.mainWindow.restore();
        } else {
          this.mainWindow.maximize();
        }
      }
    });

    ipcMain.handle('app:closeWindow', () => {
      this.mainWindow?.close();
    });

    ipcMain.handle('scenarios:openInEditor', async () => {
      await shell.openPath(path.join(this.havenDir, 'scenarios.nurgling.json'));
    });

    ipcMain.handle('screenshot:openFolder', async (_, relativePath: string) => {
      if (!relativePath?.trim()) {
        throw new Error('Screenshot path is required');
      }
      if (!this.core.screenshotService) {
        return;
      }
      const fullPath = this.core.screenshotService.getScreenshotPath(relativePath);
      try {
        shell.showItemInFolder(fullPath);
      } catch (error) {
        await shell.openPath(path.dirname(fullPath));
      }
    });
  }

  setupEventForwarding(webContents: WebContents): void {
    this.webContents = webContents;
    this.core.ui.on('event', (channel: string, data: unknown) => {
      if (!this.showingServer) webContents.send(channel, data);
    });
  }
}
