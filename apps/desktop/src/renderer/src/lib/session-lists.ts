import { createContext, useContext } from 'react';
import { useInFront } from './panel-session.ts';
import { selectInDock } from './session-tabs-wire.ts';
import { activated, DockContext, selected, tabSession, useSessionLists, type Dock } from './session-tabs.ts';
import { useStore } from './store.ts';

/** PL-14: the Sessions panel a list is drawn in. */
export const SessionListContext = createContext('sessions');

/**
 * The user chose something in this list: it becomes the current one and, with `sessionId`, the current session tab
 * shows that session. The other lists and tabs keep what they have.
 */
export function chooseIn(dock: Dock, listId: string, sessionId?: string): void {
  const s = useStore.getState();
  const showing = sessionId ?? s.selectedSessionId;
  // Written here as well: choosing the session already selected is no change of the selection.
  dock.lists.setState((t) => (t.ids.includes(listId) ? selected(activated(t, listId), s.workspaceId, showing) : t));
  if (sessionId) selectInDock(sessionId);
}

/** This list: whether it is the current one, the session it marks, and how to choose in it. */
export function useSessionList() {
  const id = useContext(SessionListContext);
  const dock = useContext(DockContext);
  const workspaceId = useStore((s) => s.workspaceId);
  const front = useInFront();
  const current = useSessionLists((t) => t.current === id || !t.ids.includes(id));
  const own = useSessionLists((t) => tabSession(t, id, workspaceId));
  const selection = useStore((s) => s.selectedSessionId);
  return { id, current, marked: current && front ? selection : own, choose: (sessionId: string) => chooseIn(dock, id, sessionId), use: () => chooseIn(dock, id) };
}
