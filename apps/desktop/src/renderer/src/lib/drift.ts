import { useEffect } from 'react';
import { create } from 'zustand';
import type { DriftFinding, DriftView } from '@ade/contracts';
import { driftInvolves, DRIFT_WORDS } from '@ade/session-core';
import { fillComposer } from './baseline.ts';
import { host } from './bridge.ts';
import { attempt, useStore } from './store.ts';

/**
 * PL-12: each workspace's drift view, loaded from the host. The host works it out when a turn ends (after 5 s of
 * quiet) and at most once in 30 s; the renderer asks for a refresh when Integrate or a session header shows it and
 * when the window gains focus, throttled here to once in 30 s per workspace as well. Loads are shared, so the
 * Integrate section, every session chip and the timeline cards read one view, and StrictMode's double mount costs
 * nothing extra.
 */
const REFRESH_MS = 30_000;

interface DriftStore {
  views: Record<string, DriftView>;
  /** The finding whose Compare dialog is open (from the section, a chip or a timeline card). */
  comparing: string | null;
  load(workspaceId: string, refresh: boolean): Promise<void>;
  put(view: DriftView): void;
  set(patch: Partial<Pick<DriftStore, 'comparing'>>): void;
}

const inFlight = new Map<string, { again: boolean; refresh: boolean }>();
const lastRefresh = new Map<string, number>();

export const useDriftStore = create<DriftStore>((set) => ({
  views: {},
  comparing: null,
  async load(workspaceId, refresh) {
    if (refresh) {
      const last = lastRefresh.get(workspaceId);
      if (last !== undefined && Date.now() - last < REFRESH_MS) refresh = false;
      else lastRefresh.set(workspaceId, Date.now());
    }
    const running = inFlight.get(workspaceId);
    if (running) {
      running.again = true;
      running.refresh ||= refresh;
      return;
    }
    const mark = { again: false, refresh };
    inFlight.set(workspaceId, mark);
    try {
      do {
        const r = mark.refresh;
        mark.again = false;
        mark.refresh = false;
        const view = await host.call('drift.get', { workspaceId, refresh: r }).catch(() => null);
        if (view) set((s) => ({ views: { ...s.views, [workspaceId]: view } }));
      } while (mark.again);
    } finally {
      inFlight.delete(workspaceId);
    }
  },
  put(view) {
    set((s) => ({ views: { ...s.views, [view.workspaceId]: view } }));
  },
  set(patch) {
    set(patch);
  },
}));

/** The workspace's drift view, kept fresh while a component that shows it is mounted. */
export function useDrift(workspaceId: string | null): DriftView | null {
  const view = useDriftStore((s) => (workspaceId ? (s.views[workspaceId] ?? null) : null));
  useEffect(() => {
    if (!workspaceId) return;
    void useDriftStore.getState().load(workspaceId, true);
    const off = host.on('drift.changed', (e) => {
      if (e.workspaceId === workspaceId) void useDriftStore.getState().load(workspaceId, false);
    });
    const onFocus = () => void useDriftStore.getState().load(workspaceId, true);
    window.addEventListener('focus', onFocus);
    return () => {
      off();
      window.removeEventListener('focus', onFocus);
    };
  }, [workspaceId]);
  return view;
}

/** The findings that name one session (for its chip and timeline cards). */
export function useSessionDrift(sessionId: string): { view: DriftView | null; findings: DriftFinding[] } {
  const workspaceId = useStore((s) => s.sessions[sessionId]?.workspaceId ?? null);
  const view = useDrift(workspaceId);
  return { view, findings: view ? view.findings.filter((f) => driftInvolves(f, sessionId)) : [] };
}

/** Open findings first (most lines first, as the host orders them), then the ones marked Intended. */
export function groupDrift(findings: readonly DriftFinding[]): { open: DriftFinding[]; intended: DriftFinding[] } {
  return { open: findings.filter((f) => f.state !== 'intended'), intended: findings.filter((f) => f.state === 'intended') };
}

/** PL12-T06: the land confirmation's line for open drift findings; empty when there are none. Landing is never blocked. */
export const driftLandWarning = (n: number) => (!n ? '' : n === 1 ? '1 drift finding with another session is not marked Intended.' : `${n} drift findings with other sessions are not marked Intended.`);

export const driftChipText = (n: number) => `${DRIFT_WORDS.section}: ${n}`;
export const driftChipLabel = (n: number) => (n === 1 ? 'Drift: 1 finding with another session. Show it' : `Drift: ${n} findings with other sessions. Show them`);

/** "No drift found between 5 sessions." */
export const noDriftText = (n: number) => `No drift found between ${n} sessions.`;

// ------------------------------------------------------------------------------------------- actions

/** Tell the agent: drafts the message in that session's message box and opens it. Nothing is sent. */
export async function tellAgent(findingId: string, sessionId: string): Promise<void> {
  const draft = await attempt(() => host.call('drift.prompt', { findingId, sessionId }));
  if (!draft) return;
  fillComposer(sessionId, draft.text);
  useStore.getState().toast('Drafted in the message box. Nothing is sent until you press Send.');
}

export async function markIntended(findingId: string, sessionId: string): Promise<void> {
  const view = await attempt(() => host.call('drift.intended', { findingId, sessionId }));
  if (view) useDriftStore.getState().put(view);
}

export function openIntegrate(): void {
  useStore.getState().set({ tab: 'integrate' });
}
