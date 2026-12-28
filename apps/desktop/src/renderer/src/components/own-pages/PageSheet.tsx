import type { OwnPage } from '@ade/contracts';
import { cx } from '@ade/ui';
import type { DockviewApi } from 'dockview-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useSyncExternalStore, type ReactNode } from 'react';
import { createStore, useStore, type StoreApi } from 'zustand';
import { workspaceLayout } from '../../lib/layout.ts';
import { comfort, needed, revealAt, sheetSize, SMALLEST, type GridNode, type Size } from '../../lib/page-sheet.ts';

export interface SheetPanel {
  id: string;
  title: string;
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface SheetState {
  window: Size;
  sheet: Size;
  x: number;
  y: number;
  panels: readonly SheetPanel[];
  /** A page that fits the window has a panel too small to use well. */
  tight: boolean;
  /** Set while the page is drawn. */
  scrollTo: (x: number, y: number, smooth?: boolean) => void;
}
export type Sheet = StoreApi<SheetState>;

const NONE: Size = { width: 0, height: 0 };
export const createSheet = (): Sheet => createStore<SheetState>(() => ({ window: NONE, sheet: NONE, x: 0, y: 0, panels: [], tight: false, scrollTo: () => undefined }));

/** Whether some of the page is out of sight. */
export const overflows = (s: SheetState) => s.sheet.width > s.window.width || s.sheet.height > s.window.height;
export const showOnSheet = (s: SheetState, p: SheetPanel) => s.scrollTo(revealAt(s.x, s.window.width, p.x, p.width), revealAt(s.y, s.window.height, p.y, p.height), true);

/** A page just loaded makes a panel active too; only what happens later scrolls to it. */
const SETTLE_MS = 500;

/**
 * PL-24: the panels of a page of the user's. Fitting the window they share it, as on Sessions. Scrolling, each keeps a
 * size it can be used at, and the sheet they lie on grows past the window. `children` draws the panels and says, before
 * a saved layout is put back, how large the sheet was, so its proportions come back exactly.
 */
export function PageSheet({ page, sheet, children }: { page: OwnPage; sheet: Sheet; children: (onRestore: (api: DockviewApi, size: Size) => void) => ReactNode }) {
  const outer = useRef<HTMLDivElement>(null);
  const view = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const api = useSyncExternalStore(workspaceLayout.subscribe, () => workspaceLayout.apiOf(page.id));
  const scroll = page.scroll;
  const changing = useRef(0);
  const pointer = useRef(-1e6);

  const fit = useCallback(() => {
    const box = outer.current?.getBoundingClientRect();
    const el = canvas.current;
    // A page behind another has no size; it keeps the one it had.
    if (!box?.width || !box.height || !el || !api) return;
    const room = { width: Math.floor(box.width), height: Math.floor(box.height) };
    const groups = api.groups.filter((g) => g.api.location.type === 'grid');
    const wants = groups.map((g) => comfort(g.panels.map((p) => p.id)));
    let size = room;
    if (scroll && api.panels.length) {
      const grid = api.toJSON().grid;
      size = sheetSize(room, needed(grid.root as unknown as GridNode, String(grid.orientation) === 'HORIZONTAL'), scroll);
    }
    el.style.width = scroll ? `${size.width}px` : '100%';
    el.style.height = scroll ? `${size.height}px` : '100%';
    const least = (i: number) => (scroll ? wants[i]! : SMALLEST);
    const limit = () =>
      groups.forEach((g, i) => {
        const { width, height } = least(i);
        if (g.minimumWidth !== width || g.minimumHeight !== height) g.api.setConstraints({ minimumWidth: width, minimumHeight: height });
      });
    // The room first when it grows, the smaller minimums first when it shrinks, so nothing is pushed about in between.
    if (scroll) {
      if (api.width !== size.width || api.height !== size.height) api.layout(size.width, size.height);
      limit();
    } else {
      limit();
      if (api.width !== size.width || api.height !== size.height) api.layout(size.width, size.height);
    }
    const at = el.getBoundingClientRect();
    const names = new Map<string, number>();
    // Two with the same name are told apart by a number.
    const named = (title: string) => {
      const n = (names.get(title) ?? 0) + 1;
      names.set(title, n);
      return n === 1 ? title : `${title} (${n})`;
    };
    const v = view.current!;
    sheet.setState({
      window: { width: v.clientWidth, height: v.clientHeight },
      sheet: size,
      x: v.scrollLeft,
      y: v.scrollTop,
      tight: !scroll && groups.some((g, i) => g.width < wants[i]!.width || g.height < wants[i]!.height),
      panels: groups.map((g) => {
        const r = g.element.getBoundingClientRect();
        return { id: g.id, title: named(g.activePanel?.title ?? 'Empty'), x: r.left - at.left, y: r.top - at.top, width: r.width, height: r.height };
      }),
    });
  }, [api, scroll, sheet]);

  useLayoutEffect(() => {
    fit();
    const off = workspaceLayout.subscribe(fit);
    const watch = new ResizeObserver(fit);
    if (outer.current) watch.observe(outer.current);
    return () => {
      off();
      watch.disconnect();
    };
  }, [fit]);

  useEffect(() => {
    sheet.setState({
      scrollTo: (left, top, smooth = false) => view.current?.scrollTo({ left, top, behavior: smooth && !matchMedia('(prefers-reduced-motion: reduce)').matches ? 'smooth' : 'auto' }),
    });
  }, [sheet]);

  // The wheel belongs to what is in a panel; over a row of tabs it moves the page, sideways when that is the only way.
  useEffect(() => {
    const v = view.current;
    if (!v || !scroll) return;
    const turn = (e: WheelEvent) => {
      const tabs = (e.target as Element).closest('.dv-tabs-and-actions-container')?.querySelector('.dv-tabs-container');
      if (e.ctrlKey || !tabs || tabs.scrollWidth > tabs.clientWidth + 1) return;
      const sideways = e.shiftKey || v.scrollHeight <= v.clientHeight;
      const by = e.deltaMode === 1 ? 32 : 1;
      e.preventDefault();
      v.scrollBy({ left: (e.deltaX + (sideways ? e.deltaY : 0)) * by, top: sideways ? 0 : e.deltaY * by });
    };
    v.addEventListener('wheel', turn, { passive: false });
    return () => v.removeEventListener('wheel', turn);
  }, [scroll]);

  // A panel that is added, or brought up from the keyboard or a menu, comes into view. One that is clicked stays put.
  useEffect(() => {
    if (!api || !scroll) return;
    changing.current = performance.now();
    const off = api.onDidActivePanelChange(() => {
      const now = performance.now();
      if (now - changing.current < SETTLE_MS || now - pointer.current < SETTLE_MS) return;
      requestAnimationFrame(() => {
        fit();
        const s = sheet.getState();
        const p = s.panels.find((x) => x.id === api.activeGroup?.id);
        if (p) showOnSheet(s, p);
      });
    });
    return () => off.dispose();
  }, [api, scroll, sheet, fit]);

  const restoring = (dock: DockviewApi, size: Size) => {
    changing.current = performance.now();
    if (!scroll || !canvas.current || !size.width || !size.height) return;
    canvas.current.style.width = `${size.width}px`;
    canvas.current.style.height = `${size.height}px`;
    dock.layout(size.width, size.height, true);
  };
  const more = useStore(sheet, overflows);
  return (
    <div ref={outer} className="relative h-full overflow-hidden">
      <div
        ref={view}
        data-testid="page-sheet"
        className={cx('size-full', scroll ? 'overflow-auto' : 'overflow-hidden')}
        onScroll={(e) => {
          // Scrolling inside a panel is its own.
          if (e.target === e.currentTarget) sheet.setState({ x: e.currentTarget.scrollLeft, y: e.currentTarget.scrollTop });
        }}
        onPointerDownCapture={() => (pointer.current = performance.now())}
        {...(more ? { role: 'group', tabIndex: 0, 'aria-label': `Panels of ${page.name}, scrolls` } : {})}
      >
        <div ref={canvas} className="size-full">
          {children(restoring)}
        </div>
      </div>
      <Edges sheet={sheet} />
    </div>
  );
}

const edge = 'pointer-events-none absolute z-20 transition-opacity duration-[var(--motion)] ease-[var(--ease)]';

/** A violet shade on each side where the page goes on. */
function Edges({ sheet }: { sheet: Sheet }) {
  const s = useStore(sheet);
  const right = s.sheet.width - s.window.width - s.x > 2;
  const down = s.sheet.height - s.window.height - s.y > 2;
  const on = (shown: boolean) => (shown ? 'opacity-100' : 'opacity-0');
  const box = { width: s.window.width, height: s.window.height };
  return (
    <div aria-hidden="true" className="pointer-events-none absolute top-0 left-0 overflow-hidden" style={box}>
      <span className={cx(edge, 'inset-x-0 top-0 h-5 bg-linear-to-b from-accent/30 to-transparent', on(s.y > 2))} />
      <span data-testid="page-goes-on" data-on={down} className={cx(edge, 'inset-x-0 bottom-0 h-5 bg-linear-to-t from-accent/30 to-transparent', on(down))} />
      <span className={cx(edge, 'inset-y-0 left-0 w-5 bg-linear-to-r from-accent/30 to-transparent', on(s.x > 2))} />
      <span className={cx(edge, 'inset-y-0 right-0 w-5 bg-linear-to-l from-accent/30 to-transparent', on(right))} />
    </div>
  );
}
