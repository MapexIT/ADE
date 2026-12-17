import { host } from './bridge.ts';
import { attempt, useStore } from './store.ts';

/** Shows a session on the Sessions page, also one of another repository: that repository opens first. */
export async function openSession(sessionId: string, workspaceId?: string): Promise<void> {
  const s = useStore.getState();
  if (!s.sessions[sessionId]) {
    const home = workspaceId ?? (await attempt(() => host.call('sessions.brief', { sessionId })))?.session.workspaceId;
    if (home && home !== s.workspaceId) {
      await s.selectWorkspace(home);
      // Cancel on "unsaved changes" stays in this repository, and so does what is shown.
      if (useStore.getState().workspaceId !== home) return;
    }
  }
  useStore.getState().selectSession(sessionId);
  useStore.getState().setTab('sessions');
}
