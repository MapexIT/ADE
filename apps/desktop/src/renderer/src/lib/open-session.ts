import { host } from './bridge.ts';
import { attempt, useStore } from './store.ts';

/** Opens a repository when it is not the open one. False when the user stays (Cancel on "unsaved changes"). */
export async function enterWorkspace(id: string | null | undefined): Promise<boolean> {
  const s = useStore.getState();
  if (id && id !== s.workspaceId) await attempt(() => s.selectWorkspace(id));
  return !id || useStore.getState().workspaceId === id;
}

/**
 * Shows a session on the Sessions page (or `tab`), also one of another repository: that repository opens first. False
 * when nothing was opened: the user stayed, or the session is gone.
 */
export async function openSession(sessionId: string, workspaceId?: string | null, tab: 'sessions' | 'review' = 'sessions'): Promise<boolean> {
  if (!useStore.getState().sessions[sessionId]) {
    const home = workspaceId ?? (await attempt(() => host.call('sessions.brief', { sessionId })))?.session.workspaceId;
    if (!home || !(await enterWorkspace(home))) return false;
  }
  useStore.getState().selectSession(sessionId);
  useStore.getState().setTab(tab);
  return true;
}
