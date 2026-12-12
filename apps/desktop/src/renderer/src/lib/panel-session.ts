import type { Session } from '@ade/contracts';
import type { DockviewPanelApi } from 'dockview-react';
import { createContext, useContext, useEffect } from 'react';
import { panelSession } from './layout.ts';
import { useStore } from './store.ts';

export { panelSession };

/**
 * PL-14: the session a panel is pinned to, from its Dockview params. Undefined or null: the panel follows the session
 * selected in the Sessions list, as the first panel of each type always does.
 */
export const PanelSessionContext = createContext<string | null | undefined>(undefined);

/** The Dockview panel a body is drawn in, for bodies that size their own group (the terminal strip collapses). */
export const PanelApiContext = createContext<DockviewPanelApi | null>(null);

/** The session this panel shows. A pinned session's timeline is loaded if nothing has loaded it yet. */
export function usePanelSession(): Session | null {
  const pinned = useContext(PanelSessionContext);
  const session = useStore((s) => panelSession(s, pinned));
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
