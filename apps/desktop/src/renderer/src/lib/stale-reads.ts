import { useEffect } from 'react';
import { create } from 'zustand';
import type { StaleReadsView } from '@ade/contracts';
import { host } from './bridge.ts';
import { useStore } from './store.ts';
import { POLL_MS, throttled } from './stale-words.ts';

export * from './stale-words.ts';

/**
 * PL-10: each session's stale reads, loaded from the host. The host works them out again when a turn ends and when a
 * session of the workspace lands; the renderer asks for a refresh when the session is shown, when the window gains
 * focus (at most once in 10 s per session) and every 60 s while the session works and the window is visible. Loads are
 * shared, so the chip, the card and Review read one view, and StrictMode's double mount costs nothing extra.
 */
interface StaleStore {
  views: Record<string, StaleReadsView>;
  /** The session whose popover should open (from Review's "See stale reads"). */
  openFor: string | null;
  load(sessionId: string, refresh: boolean): Promise<void>;
  put(sessionId: string, view: StaleReadsView): void;
  set(patch: Partial<Pick<StaleStore, 'openFor'>>): void;
}

const inFlight = new Map<string, { again: boolean; refresh: boolean }>();
const lastRefresh = new Map<string, number>();

export const useStaleStore = create<StaleStore>((set) => ({
  views: {},
  openFor: null,
  async load(sessionId, refresh) {
    if (refresh) {
      if (throttled(lastRefresh.get(sessionId), Date.now())) refresh = false;
      else lastRefresh.set(sessionId, Date.now());
    }
    const running = inFlight.get(sessionId);
    if (running) {
      running.again = true;
      running.refresh ||= refresh;
      return;
    }
    const mark = { again: false, refresh };
    inFlight.set(sessionId, mark);
    try {
      do {
        const r = mark.refresh;
        mark.again = false;
        mark.refresh = false;
        const view = await host.call('staleReads.get', { sessionId, refresh: r }).catch(() => null);
        if (view) set((s) => ({ views: { ...s.views, [sessionId]: view } }));
      } while (mark.again);
    } finally {
      inFlight.delete(sessionId);
    }
  },
  put(sessionId, view) {
    set((s) => ({ views: { ...s.views, [sessionId]: view } }));
  },
  set(patch) {
    set(patch);
  },
}));

/** The session's stale reads, kept fresh while a component that shows them is mounted. */
export function useStaleReads(sessionId: string | null): StaleReadsView | null {
  const view = useStaleStore((s) => (sessionId ? (s.views[sessionId] ?? null) : null));
  const state = useStore((s) => (sessionId ? (s.sessions[sessionId]?.state ?? null) : null));
  const baseCommit = useStore((s) => (sessionId ? (s.sessions[sessionId]?.baseCommit ?? null) : null));
  // Shown: ask for a refresh (throttled); a new base (Bring the base in) or state loads again.
  useEffect(() => {
    if (!sessionId) return;
    void useStaleStore.getState().load(sessionId, true);
  }, [sessionId, state, baseCommit]);
  useEffect(() => {
    if (!sessionId) return;
    const offChanged = host.on('staleReads.changed', (e) => {
      if (e.sessionId === sessionId) void useStaleStore.getState().load(sessionId, false);
    });
    const onFocus = () => void useStaleStore.getState().load(sessionId, true);
    window.addEventListener('focus', onFocus);
    return () => {
      offChanged();
      window.removeEventListener('focus', onFocus);
    };
  }, [sessionId]);
  // Every 60 s while the session works and the window is visible; stops when it ends or the window hides.
  const working = state === 'working' || state === 'waiting-on-user';
  useEffect(() => {
    if (!sessionId || !working) return;
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') void useStaleStore.getState().load(sessionId, true);
    }, POLL_MS);
    return () => clearInterval(t);
  }, [sessionId, working]);
  return view;
}

export const putStale = (sessionId: string, view: StaleReadsView) => useStaleStore.getState().put(sessionId, view);
