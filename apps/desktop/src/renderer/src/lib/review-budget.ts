import { useEffect } from 'react';
import { create } from 'zustand';
import type { ReviewBudgetView } from '@ade/contracts';
import { host } from './bridge.ts';
import { READING_REPORT_SECONDS, READING_TICK_SECONDS, readingActive } from './reading-clock.ts';

/**
 * PL-21: each workspace's review budget view, loaded from the host when the meter shows, when the host says the
 * waiting review may have changed, and when the window gains focus. Loads are shared per workspace.
 */
interface BudgetStore {
  views: Record<string, ReviewBudgetView>;
  load(workspaceId: string): Promise<void>;
}

const inFlight = new Map<string, { again: boolean }>();

export const useBudgetStore = create<BudgetStore>((set) => ({
  views: {},
  async load(workspaceId) {
    const running = inFlight.get(workspaceId);
    if (running) {
      running.again = true;
      return;
    }
    const mark = { again: false };
    inFlight.set(workspaceId, mark);
    try {
      do {
        mark.again = false;
        const view = await host.call('reviewBudget.get', { workspaceId }).catch(() => null);
        if (view) set((s) => ({ views: { ...s.views, [workspaceId]: view } }));
      } while (mark.again);
    } finally {
      inFlight.delete(workspaceId);
    }
  },
}));

/** The workspace's review budget, kept fresh while a component that shows it is mounted. */
export function useReviewBudget(workspaceId: string | null): ReviewBudgetView | null {
  const view = useBudgetStore((s) => (workspaceId ? (s.views[workspaceId] ?? null) : null));
  useEffect(() => {
    if (!workspaceId) return;
    const load = () => void useBudgetStore.getState().load(workspaceId);
    load();
    const off = host.on('reviewBudget.changed', (e) => {
      if (e.workspaceId === workspaceId) load();
    });
    window.addEventListener('focus', load);
    return () => {
      off();
      window.removeEventListener('focus', load);
    };
  }, [workspaceId]);
  return view;
}

const INPUTS = ['pointerdown', 'keydown', 'wheel', 'scroll'] as const;

/**
 * PL-21: counts the seconds the user spends on the Review screen of a session (window focused and shown, some
 * input in the last 90 s) and reports them to the host, which learns the reading rate from them and the lines
 * marked reviewed. Nothing leaves the machine.
 */
export function useReadingClock(sessionId: string | null): void {
  useEffect(() => {
    if (!sessionId) return;
    let pending = 0;
    let lastInput = Date.now();
    const onInput = () => {
      lastInput = Date.now();
    };
    const report = (seconds: number, start = false) => void host.call('reviewBudget.reading', { sessionId, seconds, start }).catch(() => undefined);
    for (const e of INPUTS) window.addEventListener(e, onInput, { capture: true, passive: true });
    report(0, true);
    const timer = setInterval(() => {
      if (readingActive({ focused: document.hasFocus(), visible: document.visibilityState === 'visible', lastInput, now: Date.now() })) pending += READING_TICK_SECONDS;
      if (pending >= READING_REPORT_SECONDS) {
        report(pending);
        pending = 0;
      }
    }, READING_TICK_SECONDS * 1000);
    return () => {
      clearInterval(timer);
      for (const e of INPUTS) window.removeEventListener(e, onInput, { capture: true });
      // Always reported on leaving, also with no time counted: marks made here may have changed the waiting review.
      report(pending);
    };
  }, [sessionId]);
}
