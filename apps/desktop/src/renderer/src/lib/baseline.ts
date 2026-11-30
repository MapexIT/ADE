import { useEffect } from 'react';
import { create } from 'zustand';
import type { BaselineView } from '@ade/contracts';
import { host } from './bridge.ts';
import { useStore } from './store.ts';

export { progressLine, reuseLine } from './baseline-words.ts';

/**
 * RV-20: each session's baseline view, loaded from the host and reloaded when a base run moves on. Several
 * components (the Checks section, the land confirmation, every receipt card) read the same view, so loads are
 * shared: one request per session at a time, and a change that arrives during it loads once more afterwards.
 */
interface BaselineStore {
  views: Record<string, BaselineView>;
  load(sessionId: string): Promise<void>;
  put(sessionId: string, view: BaselineView): void;
}

const inFlight = new Map<string, { again: boolean }>();

export const useBaselineStore = create<BaselineStore>((set) => ({
  views: {},
  async load(sessionId) {
    const running = inFlight.get(sessionId);
    if (running) {
      running.again = true;
      return;
    }
    const mark = { again: false };
    inFlight.set(sessionId, mark);
    try {
      do {
        mark.again = false;
        const view = await host.call('baseline.get', { sessionId }).catch(() => null);
        if (view) set((s) => ({ views: { ...s.views, [sessionId]: view } }));
      } while (mark.again);
    } finally {
      inFlight.delete(sessionId);
    }
  },
  put(sessionId, view) {
    set((s) => ({ views: { ...s.views, [sessionId]: view } }));
  },
}));

/**
 * The session's baseline view. Reloads when the session's turns or state change, and when a base run in its
 * workspace moves on (another session's run can be reused here). Safe under StrictMode: the subscription is
 * removed in the effect's clean-up and loads are shared.
 */
export function useBaseline(sessionId: string | null): BaselineView | null {
  const view = useBaselineStore((s) => (sessionId ? (s.views[sessionId] ?? null) : null));
  const workspaceId = useStore((s) => (sessionId ? (s.sessions[sessionId]?.workspaceId ?? null) : null));
  const turns = useStore((s) => (sessionId ? (s.turns[sessionId]?.length ?? 0) : 0));
  const state = useStore((s) => (sessionId ? (s.sessions[sessionId]?.state ?? null) : null));
  const baseCommit = useStore((s) => (sessionId ? (s.sessions[sessionId]?.baseCommit ?? null) : null));
  useEffect(() => {
    if (!sessionId) return;
    void useBaselineStore.getState().load(sessionId);
  }, [sessionId, turns, state, baseCommit]);
  useEffect(() => {
    if (!sessionId) return;
    return host.on('baseline.changed', (e) => {
      if (e.sessionId === sessionId || e.workspaceId === workspaceId) void useBaselineStore.getState().load(sessionId);
    });
  }, [sessionId, workspaceId]);
  return view;
}

export const reloadBaseline = (sessionId: string) => useBaselineStore.getState().load(sessionId);

/** "Send only the new failures": puts the prompt in the session's message box. Nothing is sent from here. */
export function fillComposer(sessionId: string, text: string) {
  const s = useStore.getState();
  if (s.selectedSessionId !== sessionId) s.selectSession(sessionId);
  s.set({ tab: 'sessions', composerDraft: { sessionId, text } });
}
