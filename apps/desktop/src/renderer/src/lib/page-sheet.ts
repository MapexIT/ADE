import type { OwnPageScroll } from '@ade/contracts';
import { panelType, type PanelId } from './layout.ts';

/** PL-24: the sheet the panels of a page of the user's lie on. It can be larger than the window, and then it scrolls. Pure. */
export interface Size {
  width: number;
  height: number;
}

/** The smallest size at which each kind of panel is still comfortable to use. */
export const COMFORT: Readonly<Record<PanelId, Size>> = {
  sessions: { width: 260, height: 220 },
  session: { width: 420, height: 340 },
  inspector: { width: 260, height: 260 },
  terminal: { width: 340, height: 200 },
  editor: { width: 380, height: 280 },
};
/** Dockview's own minimum, for a page that fits the window. */
export const SMALLEST: Size = { width: 100, height: 100 };
/** The width of ADE's scrollbars (`styles.css`). */
export const BAR = 10;

/** What a group of tabs needs: as much as its largest panel. */
export function comfort(panelIds: readonly string[]): Size {
  const all = panelIds.flatMap((id) => {
    const type = panelType(id);
    return type ? [COMFORT[type]] : [];
  });
  return { width: Math.max(SMALLEST.width, ...all.map((s) => s.width)), height: Math.max(SMALLEST.height, ...all.map((s) => s.height)) };
}

/** Dockview's saved grid: branches split one way and the other in turn. */
export type GridNode = { type: 'leaf'; data: { views: string[] } } | { type: 'branch'; data: GridNode[] };

/** What the whole arrangement needs: side by side the widths add up, one above the other the heights. */
export function needed(node: GridNode, across: boolean): Size {
  if (node.type === 'leaf') return comfort(node.data.views);
  const parts = node.data.map((n) => needed(n, !across));
  const sum = (k: keyof Size) => parts.reduce((n, p) => n + p[k], 0);
  const most = (k: keyof Size) => Math.max(0, ...parts.map((p) => p[k]));
  return across ? { width: sum('width'), height: most('height') } : { width: most('width'), height: sum('height') };
}

/** How large the sheet is in a window of this size. A scrollbar takes its room from the other direction. */
export function sheetSize(window: Size, need: Size, scroll: OwnPageScroll): Size {
  const want = { width: Math.max(need.width, scroll.width > 1 ? window.width * scroll.width : 0), height: Math.max(need.height, scroll.height > 1 ? window.height * scroll.height : 0) };
  let down = want.height > window.height;
  const sideways = want.width > window.width - (down ? BAR : 0);
  down = want.height > window.height - (sideways ? BAR : 0);
  return { width: Math.floor(Math.max(want.width, window.width - (down ? BAR : 0))), height: Math.floor(Math.max(want.height, window.height - (sideways ? BAR : 0))) };
}

/** Where to scroll so that a panel is in view, moving as little as possible; one larger than the window shows its start. */
export function revealAt(scroll: number, window: number, from: number, size: number): number {
  if (from < scroll || size > window) return from;
  return from + size > scroll + window ? from + size - window : scroll;
}
