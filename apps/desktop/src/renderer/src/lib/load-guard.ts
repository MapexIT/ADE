/**
 * Whether a session load that just answered may still be written to the store. The user may have switched repository
 * while it ran, so the session is not in the open workspace, or the session may have been removed meanwhile (it was
 * listed when the load began and is gone now). Either way the answer is dropped, or it would bring the session back
 * into a list it does not belong to. Pure; no store, so tests import it.
 */
export function keepsLoad(
  now: { workspaceId: string | null; sessions: Readonly<Record<string, unknown>> },
  loaded: { id: string; workspaceId: string },
  listedAtStart: boolean,
): boolean {
  if (loaded.workspaceId !== now.workspaceId) return false;
  return !listedAtStart || loaded.id in now.sessions;
}
