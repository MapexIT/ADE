import { useOwnPages } from './own-pages.ts';
import type { Session } from '@ade/contracts';
import { resolveIdentities, SEND_GUARD_SETTING, type ResolvedIdentity } from '@ade/session-core';
import { useEffect } from 'react';
import { create } from 'zustand';
import { host } from './bridge.ts';
import { selectedSession, useStore } from './store.ts';

/** PL-11: "Confirm before sending right after switching session" (Settings). On unless switched off. */
export const useSendGuardSetting = create<{ enabled: boolean; loaded: boolean; put(enabled: boolean): void }>((set) => ({
  enabled: true,
  loaded: false,
  put: (enabled) => set({ enabled, loaded: true }),
}));

export function useSendGuardEnabled(): boolean {
  const { enabled, loaded } = useSendGuardSetting();
  useEffect(() => {
    if (loaded) return;
    void host
      .call('settings.get', { key: SEND_GUARD_SETTING })
      .then((v) => useSendGuardSetting.getState().put(v.value !== false))
      .catch(() => undefined);
  }, [loaded]);
  return enabled;
}

/** PL-11: the window title names the session on screen, so the taskbar says which one is in front. */
export function useWindowTitle(): void {
  const session = useStore(selectedSession);
  const tab = useStore((s) => s.tab);
  const open = useStore((s) => s.page);
  const page = useOwnPages((o) => o.pages.find((p) => p.id === open)?.name ?? null);
  const sessions = useStore((s) => s.sessions);
  const name = session ? identitiesOf(sessions).get(session.id)?.name : null;
  useEffect(() => {
    document.title = page ? `${page} · ADE` : name && (tab === 'sessions' || tab === 'review') ? `${name} · ADE` : 'ADE';
  }, [name, tab, page]);
}

/**
 * PL-11: every view reads a session's mark and name from here, so the Sessions list, the header, the composer,
 * approvals, terminals, Peek, Observe and the rest always agree. Resolved once per change of the sessions record.
 */
const cache = new WeakMap<Record<string, Session>, Map<string, ResolvedIdentity>>();

export function identitiesOf(sessions: Record<string, Session>): Map<string, ResolvedIdentity> {
  let hit = cache.get(sessions);
  if (!hit) {
    hit = resolveIdentities(Object.values(sessions));
    cache.set(sessions, hit);
  }
  return hit;
}

export function useSessionIdentities(): Map<string, ResolvedIdentity> {
  return identitiesOf(useStore((s) => s.sessions));
}

export function useSessionIdentity(sessionId: string | null | undefined): ResolvedIdentity | null {
  const sessions = useStore((s) => s.sessions);
  return sessionId ? (identitiesOf(sessions).get(sessionId) ?? null) : null;
}

/** The name outside React (window title, toasts), falling back to the given text for sessions not loaded. */
export function sessionNameNow(sessionId: string | null | undefined, fallback = 'session'): string {
  if (!sessionId) return fallback;
  return identitiesOf(useStore.getState().sessions).get(sessionId)?.name ?? fallback;
}
