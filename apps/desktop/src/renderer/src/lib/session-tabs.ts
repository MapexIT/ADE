import { create } from 'zustand';

/**
 * PL-14: several session panels ("tabs") on the Sessions page, each with a session of its own. One is current: the one
 * used last. It shows the selected session, so choosing in the Sessions list changes that tab only, and the list, the
 * Inspector and the Terminal follow it. The others keep their session, per workspace, until they are made current.
 */
export interface SessionTabs {
  /** The open session panels, in the order they were added. */
  ids: readonly string[];
  current: string | null;
  /** Per panel and workspace, the session it shows. The current tab's entry is kept equal to the selection. */
  own: Readonly<Record<string, Readonly<Record<string, string | null>>>>;
}

/** In `own`: a session an earlier ADE pinned the panel to, before its workspace is known. A workspace's own entry wins. */
export const ANY_WORKSPACE = '*';

export const NO_TABS: SessionTabs = { ids: [], current: null, own: {} };

const put = (t: SessionTabs, id: string, workspaceId: string, sessionId: string | null): SessionTabs =>
  t.own[id]?.[workspaceId] === sessionId ? t : { ...t, own: { ...t.own, [id]: { ...t.own[id], [workspaceId]: sessionId } } };

/** The session tab `id` keeps in this workspace; null when it has none. Pure. */
export function tabSession(t: SessionTabs, id: string, workspaceId: string | null): string | null {
  const own = t.own[id];
  if (!own || !workspaceId) return null;
  return (workspaceId in own ? own[workspaceId] : own[ANY_WORKSPACE]) ?? null;
}

/** The sessions the tabs other than the current one show in this workspace. Pure. */
export const otherTabSessions = (t: SessionTabs, workspaceId: string | null): string[] => [
  ...new Set(t.ids.flatMap((id) => (id === t.current ? [] : (tabSession(t, id, workspaceId) ?? [])))),
];

/** A session was selected (in the list, or by anything that opens a session): the current tab shows it. Pure. */
export function selected(t: SessionTabs, workspaceId: string | null, sessionId: string | null): SessionTabs {
  return t.current && workspaceId ? put(t, t.current, workspaceId, sessionId) : t;
}

/** Tab `id` was used: it becomes current. The caller then selects what it shows. Pure. */
export function activated(t: SessionTabs, id: string): SessionTabs {
  return t.current === id || !t.ids.includes(id) ? t : { ...t, current: id };
}

/**
 * The open session panels changed. A new one starts with the selected session. When the current one was closed, `active`
 * (the panel that has the focus now) or else the first one left is current. Pure.
 */
export function opened(t: SessionTabs, ids: readonly string[], active: string | null, workspaceId: string | null, selection: string | null): SessionTabs {
  let next: SessionTabs = { ids, current: t.current, own: Object.fromEntries(Object.entries(t.own).filter(([id]) => ids.includes(id))) };
  for (const id of ids) if (!t.ids.includes(id) && workspaceId && !(workspaceId in (next.own[id] ?? {}))) next = put(next, id, workspaceId, selection);
  if (!next.current || !ids.includes(next.current)) next.current = active && ids.includes(active) ? active : (ids[0] ?? null);
  return next;
}

/** What was saved with the layout; anything else is nothing. Pure. */
export function tabsFrom(value: unknown): Pick<SessionTabs, 'current' | 'own'> {
  const v = (typeof value === 'object' && value !== null ? value : {}) as { current?: unknown; own?: unknown };
  const own: Record<string, Record<string, string | null>> = {};
  for (const [id, map] of Object.entries(typeof v.own === 'object' && v.own !== null ? v.own : {})) {
    if (typeof map !== 'object' || map === null) continue;
    own[id] = Object.fromEntries(Object.entries(map as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === 'string'));
  }
  return { current: typeof v.current === 'string' ? v.current : null, own };
}

export const useSessionTabs = create<SessionTabs>(() => NO_TABS);

/**
 * The same for several Sessions lists: each marks a session of its own. The current one, where the user last chose
 * something, follows the selection. Looking at or scrolling another list does not make it current.
 */
export const useSessionLists = create<SessionTabs>(() => NO_TABS);

/** Before the layout is reset: the tabs and lists are forgotten, and the selected session stays selected. */
export function forgetSessionTabs(): void {
  useSessionTabs.setState(NO_TABS);
  useSessionLists.setState(NO_TABS);
}
