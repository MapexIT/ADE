import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Who ADE is to Windows (PL-05). The taskbar and notifications take an app's icon and name from its user model ID: from
 * the Start menu shortcut that carries the ID. The installer makes that shortcut for an installed ADE. In development
 * the program is Electron's own, so without an ID and a shortcut of its own ADE shows up as "Electron", with its icon.
 */
export const APP_ID = 'dev.mapexit.ade';
export const DEV_APP_ID = `${APP_ID}.dev`;

export const userModelId = (packaged: boolean) => (packaged ? APP_ID : DEV_APP_ID);

/** What `shell` from Electron gives us; a seam for the test. */
export interface ShortcutWriter {
  writeShortcutLink(path: string, operation: 'create' | 'update' | 'replace', options: { target: string; args?: string; description?: string; icon?: string; iconIndex?: number; appUserModelId?: string }): boolean;
}

/**
 * Development on Windows: writes "ADE (development)" to the Start menu, with ADE's icon and the development ID. Starting
 * it opens the last build. Written again on every start, so it follows the checkout it was last started from. Returns
 * false when Windows refuses; ADE then only keeps Electron's icon.
 */
export function writeDevShortcut(shell: ShortcutWriter, opts: { appData: string; exe: string; appPath: string; icon: string }): boolean {
  const folder = join(opts.appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs');
  try {
    mkdirSync(folder, { recursive: true });
    return shell.writeShortcutLink(join(folder, 'ADE (development).lnk'), 'create', {
      target: opts.exe,
      args: `"${opts.appPath}"`,
      description: 'ADE, started from its source',
      icon: opts.icon,
      iconIndex: 0,
      appUserModelId: DEV_APP_ID,
    });
  } catch {
    return false;
  }
}
