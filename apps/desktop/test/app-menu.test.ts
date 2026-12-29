import type { MenuItemConstructorOptions } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { appMenu } from '../src/main/app-menu.ts';

describe('the hidden menu bar (PL-05)', () => {
  it("has no Reload of Electron's own, which drops unsaved work without asking", () => {
    const reload = vi.fn();
    const all = appMenu(reload).flatMap((m) => [m, ...((m.submenu as MenuItemConstructorOptions[] | undefined) ?? [])]);
    expect(all.some((m) => m.role === 'viewMenu' || m.role === 'reload' || m.role === 'forceReload')).toBe(false);
    for (const m of all.filter((x) => /reload/i.test(x.label ?? ''))) (m.click as () => void)();
    expect(reload.mock.calls).toEqual([[false], [true]]);
    expect(all.map((m) => m.role)).toEqual(expect.arrayContaining(['editMenu', 'zoomIn', 'togglefullscreen']));
  });
});
