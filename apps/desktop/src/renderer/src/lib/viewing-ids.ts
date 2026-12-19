/** One shown session view: which session it shows and whether any of it is on screen. */
export interface ViewEntry {
  sessionId: string;
  onScreen: boolean;
}

/**
 * The sessions the user is looking at: shown in a view that is on screen, in a window that is visible and focused.
 * Sorted and without repeats, so the same set always gives the same list.
 */
export function viewingIds(views: Iterable<ViewEntry>, windowSeen: boolean): string[] {
  if (!windowSeen) return [];
  const ids = new Set<string>();
  for (const v of views) if (v.onScreen && v.sessionId) ids.add(v.sessionId);
  return [...ids].sort();
}
