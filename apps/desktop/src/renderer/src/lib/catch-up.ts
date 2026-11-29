import type { CatchUpItem } from '@ade/contracts';
import { create } from 'zustand';
import { host } from './bridge.ts';
import { useStore } from './store.ts';

/**
 * PL-07 Catch up: the sessions with news since the user last had them on screen, and the reading positions.
 * The list is refetched on the host's `session.event` and `session.changed` topics, at most once every 2 seconds,
 * and right after the renderer's own "seen" calls.
 */

export const REFRESH_MS = 2000;
/** How long a session must be on screen (selected on the Sessions page, window focused) to count as seen. */
export const SEEN_AFTER_MS = 1500;

interface CatchUpState {
  items: CatchUpItem[];
  open: boolean;
  /** The session selected on the Sessions page. It never shows news: the user is looking at it. */
  watching: string | null;
  set(patch: Partial<Pick<CatchUpState, 'open' | 'watching'>>): void;
  refresh(): Promise<void>;
  seen(sessionId: string, seq?: number): Promise<void>;
  seenAll(): Promise<void>;
}

const workspace = () => useStore.getState().workspaceId;

export const useCatchUp = create<CatchUpState>((set, get) => ({
  items: [],
  open: false,
  watching: null,
  set: (patch) => set(patch),
  async refresh() {
    const workspaceId = workspace();
    if (!workspaceId) return set({ items: [] });
    try {
      const items = await host.call('catchUp.list', { workspaceId });
      if (workspace() === workspaceId) set({ items });
    } catch {
      // the host is restarting; the next event refreshes
    }
  },
  async seen(sessionId, seq) {
    set({ items: get().items.filter((i) => i.sessionId !== sessionId) });
    try {
      await host.call('catchUp.seen', seq === undefined ? { sessionId } : { sessionId, seq });
    } catch {
      // kept as news; marked again next time
    }
    await get().refresh();
  },
  async seenAll() {
    const workspaceId = workspace();
    if (!workspaceId) return;
    set({ items: [] });
    try {
      await host.call('catchUp.seenAll', { workspaceId });
    } catch {
      // nothing lost: the sessions stay as news
    }
    await get().refresh();
  },
}));

/** The sessions with news the user can see: every one except the session on screen. */
export const visibleItems = (s: Pick<CatchUpState, 'items' | 'watching'>) => s.items.filter((i) => i.sessionId !== s.watching);

/** Calls `fn` at most once per `ms`, with a trailing call so the last change is never lost. */
export function throttle(fn: () => void, ms: number): { (): void; cancel(): void } {
  let last = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const run = () => {
    timer = null;
    last = Date.now();
    fn();
  };
  const call = () => {
    if (timer) return;
    const wait = last + ms - Date.now();
    if (wait <= 0) run();
    else timer = setTimeout(run, wait);
  };
  call.cancel = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  return call;
}

/**
 * Ctrl+Shift+J opens Catch up. Not Ctrl+Shift+U, which is Unicode entry in GTK text fields under IBus on Linux.
 * Ignored with Alt, and in a terminal (xterm's textarea), where the shell keeps the key.
 */
export function isCatchUpShortcut(e: Pick<KeyboardEvent, 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey' | 'key'>): boolean {
  return (e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'j';
}

export const CATCH_UP_KEYS = 'Ctrl Shift J';
