import type { DockviewApi } from 'dockview-react';
import { host } from './bridge.ts';
import { panelsOf, panelType, workspaceLayout, type PanelParams } from './layout.ts';
import { activated, ANY_WORKSPACE, dockById, opened, selected, SESSIONS_DOCK, sessionsDock, tabsFrom, tabSession, type Dock, type SessionTabs } from './session-tabs.ts';
import { lastSessionKey, useStore } from './store.ts';

/** Where a page's layout is saved, and beside it which session each tab and Sessions list shows and which is current. */
export const layoutKeys = (dockId: string) =>
  dockId === SESSIONS_DOCK
    ? { layout: 'layout.sessions.v1', tabs: 'layout.sessionTabs.v1', lists: 'layout.sessionLists.v1' }
    : { layout: `layout.page.${dockId}.v1`, tabs: `layout.page.${dockId}.tabs.v1`, lists: `layout.page.${dockId}.lists.v1` };

/** True while a page of panels selects a session itself; anything else that selects one wants it opened. */
let inside = false;
export function selectInDock(sessionId: string | null): void {
  inside = true;
  try {
    useStore.getState().selectSession(sessionId);
  } finally {
    inside = false;
  }
}
/** The session something outside the pages opened last, since the last change of page. */
let asked: string | null = null;
/** PL-19: the selection a page of the user's left behind. While it stays, Sessions keeps what it showed before. */
let leftBehind: { id: string | null } | null = null;

/**
 * What a page of the user's showed before something in this same step selected another session. When that step then
 * opens Sessions (a notification, a card on another page), the session was never meant for the page.
 */
let before: { page: string; workspaceId: string | null; id: string | null } | null = null;

type Seen = { page: string | null };
/** Whether the selection is this page's to follow. */
const follows = (dock: Dock, s: Seen) => (s.page ?? SESSIONS_DOCK) === dock.id && !(dock.id === SESSIONS_DOCK && leftBehind);

/** The page follows the selection again. */
function adopt(dock: Dock) {
  const s = useStore.getState();
  for (const store of [dock.tabs, dock.lists]) store.setState((t) => selected(t, s.workspaceId, s.selectedSessionId));
}

/** A page comes to the front: the session its current tab showed is selected again, else the page takes the selection. */
function restore(dock: Dock) {
  const s = useStore.getState();
  const own = [dock.tabs, dock.lists].map((store) => store.getState()).map((t) => (t.current ? tabSession(t, t.current, s.workspaceId) : null)).find((id) => id && s.sessions[id]);
  if (own && own !== s.selectedSessionId) selectInDock(own);
  adopt(dock);
}

/** PL-19: every page of panels keeps its own sessions while another is in front. Runs for as long as the app does. */
useStore.subscribe((now, prev) => {
  const chosen = now.selectedSessionId !== prev.selectedSessionId;
  if (now.workspaceId !== prev.workspaceId) {
    // Another repository selects the session it had last; nobody asked for it, and a page of the user's has its own.
    asked = null;
    before = null;
    if (now.page && now.page === prev.page) return restore(dockById(now.page));
  } else if (chosen && !inside) {
    asked = now.selectedSessionId;
    if (now.page && now.page === prev.page && !before) {
      before = { page: now.page, workspaceId: now.workspaceId, id: prev.selectedSessionId };
      queueMicrotask(() => (before = null));
    }
  }
  if (now.page !== prev.page) {
    const opens = asked !== null && asked === now.selectedSessionId;
    const shown = before;
    asked = null;
    before = null;
    if (opens && !now.page) {
      if (shown && shown.page === prev.page) for (const store of [dockById(shown.page).tabs, dockById(shown.page).lists]) store.setState((t) => selected(t, shown.workspaceId, shown.id));
      // Chosen while the page was in front, so it was not saved as what Sessions opens with.
      if (prev.page && now.workspaceId) void Promise.resolve(host.call('settings.set', { key: lastSessionKey(now.workspaceId), value: now.selectedSessionId })).catch(() => undefined);
    }
    leftBehind = null;
    workspaceLayout.bringToFront(now.page ?? SESSIONS_DOCK);
    if (now.page) restore(dockById(now.page));
    else if (opens) adopt(sessionsDock);
    else if (now.tab === 'sessions') restore(sessionsDock);
    else leftBehind = { id: now.selectedSessionId };
  } else if (leftBehind && (now.selectedSessionId !== leftBehind.id || now.tab === 'sessions')) {
    const same = now.selectedSessionId === leftBehind.id;
    leftBehind = null;
    if (same) restore(sessionsDock);
    else adopt(sessionsDock);
  }
});

type Type = 'session' | 'sessions';
const idsOf = (api: DockviewApi, type: Type) => panelsOf(api, type).map((p) => p.id);
const activeOf = (api: DockviewApi, type: Type) => (api.activePanel && panelType(api.activePanel.id) === type ? api.activePanel.id : null);

/** Takes a change and selects what the tab that is current after it shows. */
function applyTabs(dock: Dock, next: SessionTabs) {
  const before = dock.tabs.getState();
  if (next === before) return;
  // First the tabs, then the selection: the subscription below writes a new selection to the current tab.
  dock.tabs.setState(next);
  if (next.current === before.current || !next.current) return;
  const s = useStore.getState();
  if (!s.workspaceId || !follows(dock, s)) return;
  const own = tabSession(next, next.current, s.workspaceId);
  const id = own && s.sessions[own] ? own : null;
  if (id !== s.selectedSessionId) selectInDock(id);
}

/** A Sessions list that becomes current follows the selection; it never changes it. */
function applyLists(dock: Dock, next: SessionTabs) {
  const s = useStore.getState();
  const before = dock.lists.getState().ids;
  dock.lists.setState(selected(next, s.workspaceId, s.selectedSessionId));
  // A closed list takes its bulk start filter with it.
  const kept = Object.entries(s.bulkFilter).filter(([id]) => next.ids.includes(id) || !before.includes(id));
  if (kept.length !== Object.keys(s.bulkFilter).length) s.set({ bulkFilter: Object.fromEntries(kept) });
}

const wired = new Map<string, (() => void)[]>();

/**
 * PL-14: keeps the session tabs, the Sessions lists, the dock and the selection in step. Call once the saved layout is
 * in place.
 */
export function wireSessionTabs(dock: Dock, api: DockviewApi, savedTabs: unknown, savedLists: unknown): void {
  // The page can be drawn again (after an error): the dock before it is let go, and what the tabs showed is kept.
  unwireSessionTabs(dock.id);
  const keys = layoutKeys(dock.id);
  wired.set(dock.id, [
    wire(dock, api, { type: 'session', store: dock.tabs, key: keys.tabs, saved: savedTabs, apply: (next) => applyTabs(dock, next), onFocus: true }),
    // A list is made current by choosing in it (lib/session-lists.ts), so a click beside a card moves nothing.
    wire(dock, api, { type: 'sessions', store: dock.lists, key: keys.lists, saved: savedLists, apply: (next) => applyLists(dock, next), onFocus: false }),
  ]);
  // A page of the user's comes back with its own sessions; Sessions starts with the one selected last.
  if (dock.id !== SESSIONS_DOCK && follows(dock, useStore.getState())) restore(dock);
}

export function unwireSessionTabs(dockId: string): void {
  for (const off of wired.get(dockId) ?? []) off();
  wired.delete(dockId);
}

interface Wiring {
  type: Type;
  store: Dock['tabs'];
  key: string;
  saved: unknown;
  apply: (next: SessionTabs) => void;
  /** Whether using a panel makes it current. A panel just added is current either way. */
  onFocus: boolean;
}

function wire(dock: Dock, api: DockviewApi, { type, store, key, saved, apply, onFocus }: Wiring): () => void {
  const s = useStore.getState();
  const known = store.getState();
  const start = known.ids.length ? known : tabsFrom(saved);
  const ids = idsOf(api, type);
  // A panel an earlier ADE pinned to a session keeps that session as its own.
  const pinned = panelsOf(api, type).flatMap((p) => {
    const sessionId = (p.params as PanelParams | undefined)?.sessionId;
    return sessionId && !start.own[p.id] ? [[p.id, { [ANY_WORKSPACE]: sessionId }] as const] : [];
  });
  const first = opened({ ids, current: start.current, own: { ...start.own, ...Object.fromEntries(pinned) } }, ids, activeOf(api, type), s.workspaceId, s.selectedSessionId);
  store.setState(dock.id === SESSIONS_DOCK ? selected(first, s.workspaceId, s.selectedSessionId) : first);

  // A dock being taken down removes its panels too; that closes no tab.
  const live = () => workspaceLayout.isLive(api);
  const offStore = useStore.subscribe((now, prev) => {
    if (now.selectedSessionId === prev.selectedSessionId && now.workspaceId === prev.workspaceId) return;
    if (follows(dock, now)) store.setState((t) => selected(t, now.workspaceId, now.selectedSessionId));
  });
  if (onFocus)
    api.onDidActivePanelChange(() => {
      const id = live() ? activeOf(api, type) : null;
      if (id) apply(activated(store.getState(), id));
    });
  // Closing a panel moves the focus and then removes it, and a reset removes and adds several: look once it is done.
  let due = false;
  const look = () => {
    if (due) return;
    due = true;
    queueMicrotask(() => {
      due = false;
      if (!live()) return;
      const now = useStore.getState();
      const before = store.getState();
      const open = idsOf(api, type);
      const active = activeOf(api, type);
      let next = open.join() === before.ids.join() ? before : opened(before, open, active, now.workspaceId, now.selectedSessionId);
      // A panel just added was made active before it was known here.
      if (active && (onFocus || !before.ids.includes(active))) next = activated(next, active);
      if (next !== before) apply(next);
    });
  };
  api.onDidAddPanel(look);
  api.onDidRemovePanel(look);

  let timer: ReturnType<typeof setTimeout> | null = null;
  const save = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    if (dock.removed) return;
    const { current, own } = store.getState();
    void host.call('settings.set', { key, value: { current, own } }).catch(() => undefined);
  };
  const offTabs = store.subscribe(() => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(save, 150);
  });
  // A change made just before quitting is still saved.
  const leaving = () => timer && save();
  window.addEventListener('beforeunload', leaving);
  return () => {
    leaving();
    offStore();
    offTabs();
    window.removeEventListener('beforeunload', leaving);
  };
}
