import type { Session } from '@ade/contracts';
import type { DockviewPanelApi } from 'dockview-react';
import { createContext, useContext, useEffect } from 'react';
import { panelSession } from './layout.ts';
import { DockContext, SESSIONS_DOCK } from './session-tabs.ts';
import { useStore } from './store.ts';

export { panelSession };

/**
 * PL-14: the session a panel is pinned to, from its Dockview params. Undefined or null: the panel follows the session
 * selected in the Sessions list, as the first panel of each type always does.
 */
export const PanelSessionContext = createContext<string | null | undefined>(undefined);

/** The Dockview panel a body is drawn in, for bodies that size their own group (the terminal strip collapses). */
export const PanelApiContext = createContext<DockviewPanelApi | null>(null);

/** PL-14: the session tab a body is drawn in (lib/session-tabs.ts); null outside one. */
export const SessionTabContext = createContext<{ id: string; current: boolean; sessionId: string | null } | null>(null);

/** PL-19: whether the page this is drawn in is the one in front. Only its panels follow the selection. */
export function useInFront(): boolean {
  const { id } = useContext(DockContext);
  return useStore((s) => (s.page ?? SESSIONS_DOCK) === id);
}

/**
 * Whether this is where one-off requests for a session go (a draft, a jump in the timeline, a key). Two tabs may show
 * the same session; only the current one answers.
 */
export const useIsCurrentTab = (): boolean => useContext(SessionTabContext)?.current ?? true;

/** Ends an element id so that it is the page's only one when two tabs show the same session. */
export const useTabSuffix = (): string => {
  const id = useContext(SessionTabContext)?.id ?? 'session';
  return id === 'session' ? '' : `-${id}`;
};

/** Names the panel a body is drawn in, among every page's panels and session tabs. */
export function usePanelKey(): string {
  const { id } = useContext(DockContext);
  return [id, useContext(PanelApiContext)?.id ?? '', useContext(SessionTabContext)?.id ?? ''].join('/');
}

/** The session this panel shows. A pinned session's timeline is loaded if nothing has loaded it yet. */
export function usePanelSession(): Session | null {
  const pinned = useContext(PanelSessionContext);
  const tab = useContext(SessionTabContext);
  const session = useStore((s) => (tab && !tab.current ? (tab.sessionId ? (s.sessions[tab.sessionId] ?? null) : null) : panelSession(s, pinned)));
  const loaded = useStore((s) => (session ? !!s.views[session.id] : true));
  useEffect(() => {
    if (session && !loaded) void useStore.getState().loadSession(session.id).catch(() => undefined);
  }, [session, loaded]);
  return session;
}

/** Whether this panel shows a pinned session (one that still exists). */
export function usePinnedSessionId(): string | null {
  const pinned = useContext(PanelSessionContext);
  return useStore((s) => (pinned && s.sessions[pinned] ? pinned : null));
}
