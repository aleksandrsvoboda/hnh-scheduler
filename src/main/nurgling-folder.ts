import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/**
 * Nurgling's own data folder (scenarios, areas, routes, the resource cache), found the way the
 * client finds it (haven.Config.findlocaldir): %APPDATA%\\Haven and Hearth when APPDATA is set and
 * usable, which is Windows; otherwise <user home>/.haven, on Linux and macOS alike.
 *
 * Not Electron's app-data folder: on Linux and macOS that is ~/.config or ~/Library/Application
 * Support, where the client never looks. (The scheduler's own config.json and the updater's access
 * key do live there; see app.ts.)
 */
export function nurglingDataFolder(): string {
  const appdata = process.env.APPDATA;
  if (appdata) {
    try {
      fs.accessSync(appdata, fs.constants.R_OK | fs.constants.W_OK);
      if (fs.statSync(appdata).isDirectory()) {
        return path.join(appdata, 'Haven and Hearth');
      }
    } catch {
      // not usable: fall through, as the client does
    }
  }
  // Java's user.home comes from the user database, not $HOME
  return path.join(os.userInfo().homedir, '.haven');
}
