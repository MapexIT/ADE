import type { AsideChunk, AsideView, SessionEvent } from '@ade/contracts';
import { asideFold, isAsideEvent } from '@ade/session-core';
import { useEffect, useMemo } from 'react';
import { create } from 'zustand';
import { host } from './bridge.ts';

/**
 * SR-12 Ask aside, renderer side: each session's `aside.*` events (loaded once, then live) and the answer streamed so
 * far for asides still running, plus which session's ask box and pane are open. The cards come from `asideFold`.
 */
interface AsideState {
  events: Record<string, SessionEvent[]>;
  /** Streamed text by aside id, until its `aside.answered` or `aside.failed` arrives. */
  live: Record<string, string>;
  /** The session whose ask box is open under the composer, and the follow-up it asks, if any. */
  box: { sessionId: string; followUpOf: string | null } | null;
  /** The session whose Aside pane is open. */
  pane: string | null;
  load(sessionId: string): Promise<void>;
  onEvent(e: SessionEvent): void;
  onChunk(c: AsideChunk): void;
  openBox(sessionId: string, followUpOf?: string | null): void;
  closeBox(): void;
  togglePane(sessionId: string, open?: boolean): void;
}

const loading = new Set<string>();

export const useAsideStore = create<AsideState>((set, get) => ({
  events: {},
  live: {},
  box: null,
  pane: null,
  async load(sessionId) {
    if (loading.has(sessionId)) return;
    loading.add(sessionId);
    try {
      const list = await host.call('aside.list', { sessionId });
      set((s) => {
        // Live events that arrived during the load are kept (they have a higher seq).
        const last = list.reduce((m, e) => Math.max(m, e.seq), -1);
        const later = (s.events[sessionId] ?? []).filter((e) => e.seq > last);
        return { events: { ...s.events, [sessionId]: [...list, ...later] } };
      });
    } finally {
      loading.delete(sessionId);
    }
  },
  onEvent(e) {
    if (!isAsideEvent(e)) return;
    set((s) => {
      const live = { ...s.live };
      if (e.type === 'aside.answered' || e.type === 'aside.failed' || e.type === 'aside.deleted') delete live[e.asideId];
      return { events: { ...s.events, [e.sessionId]: [...(s.events[e.sessionId] ?? []), e] }, live };
    });
  },
  onChunk(c) {
    set((s) => ({ live: { ...s.live, [c.asideId]: (s.live[c.asideId] ?? '') + c.text } }));
  },
  openBox(sessionId, followUpOf = null) {
    set({ box: { sessionId, followUpOf } });
    // The box mounts on the next frame; focus its question field then.
    requestAnimationFrame(() => document.getElementById(`aside-question-${sessionId}`)?.focus());
  },
  closeBox() {
    set({ box: null });
  },
  togglePane(sessionId, open) {
    const isOpen = get().pane === sessionId;
    set({ pane: (open ?? !isOpen) ? sessionId : null });
  },
}));

/** The session's asides, pinned first then newest first. Loads them the first time. */
export function useAsides(sessionId: string): AsideView[] {
  const events = useAsideStore((s) => s.events[sessionId]);
  const live = useAsideStore((s) => s.live);
  const load = useAsideStore((s) => s.load);
  useEffect(() => {
    if (!events) void load(sessionId);
  }, [events, load, sessionId]);
  return useMemo(() => asideFold(events ?? [], live), [events, live]);
}

/** Feeds the store from the host's topics. Called once by the app's wiring. */
export function wireAsides(): (() => void)[] {
  return [host.on('aside.chunk', (c) => useAsideStore.getState().onChunk(c)), host.on('session.event', (e) => useAsideStore.getState().onEvent(e))];
}
