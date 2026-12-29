import type { MenuItemConstructorOptions } from 'electron';

/**
 * PL-05: Electron's own menu, except for Reload: it drops what the window has not saved without a question, so it does
 * nothing while there is any. Its keys work although the menu bar is hidden.
 */
export function appMenu(reload: (ignoringCache: boolean) => void): MenuItemConstructorOptions[] {
  return [
    { role: 'fileMenu' },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { label: 'Reload', accelerator: 'CmdOrCtrl+R', click: () => reload(false) },
        { label: 'Force reload', accelerator: 'Shift+CmdOrCtrl+R', click: () => reload(true) },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    { role: 'windowMenu' },
  ];
}
