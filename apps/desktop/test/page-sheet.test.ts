import { OWN_PAGES_SETTING, parseSetting } from '@ade/contracts';
import { describe, expect, it } from 'vitest';
import { BAR, COMFORT, comfort, needed, revealAt, sheetSize, SMALLEST, type GridNode } from '../src/renderer/src/lib/page-sheet.ts';

const leaf = (...views: string[]): GridNode => ({ type: 'leaf', data: { views } });
const branch = (...data: GridNode[]): GridNode => ({ type: 'branch', data });
const auto = { height: 1, width: 1 } as const;
const room = { width: 1000, height: 600 };

describe('PL-24: a page of your own that scrolls', () => {
  it('needs what its panels need: widths add up side by side, heights one above the other', () => {
    const { session, terminal, editor } = COMFORT;
    const grid = branch(leaf('p1_session'), branch(leaf('p1_terminal'), leaf('p1_editor-2')));
    expect(needed(grid, true)).toEqual({ width: session.width + editor.width, height: terminal.height + editor.height });
    expect(needed(grid, false)).toEqual({ width: terminal.width + editor.width, height: session.height + editor.height });
    expect(comfort(['p1_terminal', 'p1_session'])).toEqual(session); // Tabs share one place.
    expect(comfort(['p1_unknown'])).toEqual(SMALLEST);
  });

  it('is as large as the window while everything fits, and then grows only the way it must', () => {
    expect(sheetSize(room, { width: 1000, height: 600 }, auto)).toEqual(room);
    expect(sheetSize(room, { width: 900, height: 800 }, auto)).toEqual({ width: 1000 - BAR, height: 800 });
    expect(sheetSize(room, { width: 1300, height: 300 }, auto)).toEqual({ width: 1300, height: 600 - BAR });
    // The bar of one direction can leave too little room in the other.
    expect(sheetSize(room, { width: 995, height: 800 }, auto)).toEqual({ width: 995, height: 800 });
    expect(sheetSize(room, { width: 100, height: 100 }, { height: 2, width: 1 })).toEqual({ width: 1000 - BAR, height: 1200 });
    expect(sheetSize(room, { width: 100, height: 2000 }, { height: 2, width: 1 }).height).toBe(2000);
  });

  it('scrolls to a panel only as far as needed', () => {
    expect(revealAt(100, 500, 200, 300)).toBe(100);
    expect(revealAt(100, 500, 400, 300)).toBe(200);
    expect(revealAt(100, 500, 50, 300)).toBe(50);
    expect(revealAt(100, 500, 300, 900)).toBe(300);
  });

  it('is checked where it is saved, and older pages stay as they were', () => {
    const save = (page: object) => parseSetting(OWN_PAGES_SETTING, [{ id: 'p1', name: 'A', ...page }]);
    expect(save({})).toEqual({ ok: true, value: [{ id: 'p1', name: 'A' }] });
    expect(save({ scroll: { height: 2, width: 1 } })).toMatchObject({ ok: true, value: [{ scroll: { height: 2, width: 1 } }] });
    expect(save({ scroll: { height: 50, width: 1 } }).ok).toBe(false);
  });
});
