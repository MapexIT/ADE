import type { DockviewApi } from 'dockview-react';
import { host } from './bridge.ts';
import { panelsOf, panelType, workspaceLayout, type PanelParams } from './layout.ts';
import { activated, ANY_WORKSPACE, opened, selected, tabsFrom, tabSession, useSessionLists, useSessionTabs, type SessionTabs } from './session-tabs.ts';
import { useStore } from './store.ts';

/** Saved beside the layout: which session each tab shows, and which tab is current. */
export const SESSION_TABS_KEY = 'layout.sessionTabs.v1';
/** The same for the Sessions lists. */
export const SESSION_LISTS_KEY = 'layout.sessionLists.v1';

type Type = 'session' | 'sessions';
const idsOf = (api: DockviewApi, type: Type) => panelsOf(api, type).map((p) => p.id);
const activeOf = (api: DockviewApi, type: Type) => (api.activePanel && panelType(api.activePanel.id) === type ? api.activePanel.id : null);

/** Takes a change and selects what the tab that is current after it shows. */
function applyTabs(next: SessionTabs) {
  const before = useSessionTabs.getState();
  if (next === before) return;
  // First the tabs, then the selection: the subscription below writes a new selection to the current tab.
  useSessionTabs.setState(next);
  if (next.current === before.current || !next.current) return;
  const s = useStore.getState();
  if (!s.workspaceId) return;
  const own = tabSession(next, next.current, s.workspaceId);
  const id = own && s.sessions[own] ? own : null;
  if (id !== s.selectedSessionId) s.selectSession(id);
}

/** A Sessions list that becomes current follows the selection; it never changes it. */
function applyLists(next: SessionTabs) {
  const s = useStore.getState();
  useSessionLists.setState(selected(next, s.workspaceId, s.selectedSessionId));
  // A closed list takes its bulk start filter with it.
  const kept = Object.entries(s.bulkFilter).filter(([id]) => next.ids.includes(id));
  if (kept.length !== Object.keys(s.bulkFilter).length) s.set({ bulkFilter: Object.fromEntries(kept) });
}

let unwire: (() => void)[] = [];

/**
 * PL-14: keeps the session tabs, the Sessions lists, the dock and the selection in step. Call once the saved layout is
 * in place.
 */
export function wireSessionTabs(api: DockviewApi, savedTabs: unknown, savedLists: unknown): void {
  // The page can be drawn again (after an error): the dock before it is let go, and what the tabs showed is kept.
  for (const off of unwire) off();
  unwire = [
    wire(api, { type: 'session', store: useSessionTabs, key: SESSION_TABS_KEY, saved: savedTabs, apply: applyTabs, onFocus: true }),
    // A list is made current by choosing in it (lib/session-lists.ts), so a click beside a card moves nothing.
    wire(api, { type: 'sessions', store: useSessionLists, key: SESSION_LISTS_KEY, saved: savedLists, apply: applyLists, onFocus: false }),
  ];
}

interface Wiring {
  type: Type;
  store: typeof useSessionTabs;
  key: string;
  saved: unknown;
  apply: (next: SessionTabs) => void;
  /** Whether using a panel makes it current. A panel just added is current either way. */
  onFocus: boolean;
}

function wire(api: DockviewApi, { type, store, key, saved, apply, onFocus }: Wiring): () => void {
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
  store.setState(selected(first, s.workspaceId, s.selectedSessionId));

  // A dock being taken down removes its panels too; that closes no tab.
  const live = () => workspaceLayout.api === api;
  const offStore = useStore.subscribe((now, prev) => {
    if (now.selectedSessionId === prev.selectedSessionId && now.workspaceId === prev.workspaceId) return;
    store.setState((t) => selected(t, now.workspaceId, now.selectedSessionId));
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
