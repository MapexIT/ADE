import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { DEV_APP_ID, userModelId, writeDevShortcut } from '../src/main/windows-identity.ts';
import { removeTemp } from './cleanup.ts';

describe('who ADE is to Windows (PL-05)', () => {
  it('is never Electron: the installed app and the development one each have their own ID', () => {
    expect(userModelId(true)).toBe('dev.mapexit.ade');
    expect(userModelId(false)).toBe(DEV_APP_ID);
    // The installer's shortcut uses the same ID.
    expect(readFileSync(new URL('../electron-builder.yml', import.meta.url), 'utf8')).toMatch(/^appId: dev\.mapexit\.ade\r?$/m);
  });

  it('writes the development shortcut with the icon and the ID, and survives a refusal', () => {
    const appData = mkdtempSync(join(tmpdir(), 'ade-identity-'));
    try {
      const writeShortcutLink = vi.fn(() => true);
      const opts = { appData, exe: 'electron.exe', appPath: 'C:\\my repo\\desktop', icon: 'icon.ico' };
      expect(writeDevShortcut({ writeShortcutLink }, opts)).toBe(true);
      expect(writeShortcutLink).toHaveBeenCalledWith(expect.stringMatching(/Programs.ADE \(development\)\.lnk$/), 'create', expect.objectContaining({ target: 'electron.exe', args: '"C:\\my repo\\desktop"', icon: 'icon.ico', appUserModelId: DEV_APP_ID }));
      expect(
        writeDevShortcut({ writeShortcutLink: () => { throw new Error('no'); } }, opts),
      ).toBe(false);
    } finally {
      removeTemp(appData);
    }
  });

  it('has an icon file with every size Windows asks for', () => {
    const ico = readFileSync(new URL('../resources/icon.ico', import.meta.url));
    const sizes = Array.from({ length: ico.readUInt16LE(4) }, (_, i) => ico[6 + i * 16] || 256);
    expect(sizes).toEqual(expect.arrayContaining([16, 20, 24, 32, 48, 256]));
  });
});
