import type { DockviewApi } from 'dockview-react';
import { host } from './bridge.ts';
import { panelsOf, panelType, workspaceLayout, type PanelParams } from './layout.ts';
import { activated, ANY_WORKSPACE, opened, selected, tabsFrom, tabSession, useSessionTabs, type SessionTabs } from './session-tabs.ts';
import { useStore } from './store.ts';

/** Saved beside the layout: which session each tab shows, and which tab is current. */
export const SESSION_TABS_KEY = 'layout.sessionTabs.v1';

const idsOf = (api: DockviewApi) => panelsOf(api, 'session').map((p) => p.id);
const activeTab = (api: DockviewApi) => (api.activePanel && panelType(api.activePanel.id) === 'session' ? api.activePanel.id : null);

/** Takes a change and selects what the tab that is current after it shows. */
function apply(next: SessionTabs) {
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

let unwire: () => void = () => undefined;

/** PL-14: keeps the session tabs, the dock and the selection in step. Call once the saved layout is in place. */
export function wireSessionTabs(api: DockviewApi, saved: unknown): void {
  // The page can be drawn again (after an error): the dock before it is let go, and what the tabs showed is kept.
  unwire();
  const s = useStore.getState();
  const known = useSessionTabs.getState();
  const start = known.ids.length ? known : tabsFrom(saved);
  const ids = idsOf(api);
  // A panel an earlier ADE pinned to a session keeps that session as its own.
  const pinned = panelsOf(api, 'session').flatMap((p) => {
    const sessionId = (p.params as PanelParams | undefined)?.sessionId;
    return sessionId && !start.own[p.id] ? [[p.id, { [ANY_WORKSPACE]: sessionId }] as const] : [];
  });
  const first = opened({ ids, current: start.current, own: { ...start.own, ...Object.fromEntries(pinned) } }, ids, activeTab(api), s.workspaceId, s.selectedSessionId);
  useSessionTabs.setState(selected(first, s.workspaceId, s.selectedSessionId));

  // A dock being taken down removes its panels too; that closes no tab.
  const live = () => workspaceLayout.api === api;
  const offStore = useStore.subscribe((now, prev) => {
    if (now.selectedSessionId === prev.selectedSessionId && now.workspaceId === prev.workspaceId) return;
    useSessionTabs.setState((t) => selected(t, now.workspaceId, now.selectedSessionId));
  });
  api.onDidActivePanelChange(() => {
    const id = live() ? activeTab(api) : null;
    if (id) apply(activated(useSessionTabs.getState(), id));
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
      const before = useSessionTabs.getState();
      const open = idsOf(api);
      let next = open.join() === before.ids.join() ? before : opened(before, open, activeTab(api), now.workspaceId, now.selectedSessionId);
      const active = activeTab(api);
      // A panel just added was made active before it was known here.
      if (active) next = activated(next, active);
      apply(next);
    });
  };
  api.onDidAddPanel(look);
  api.onDidRemovePanel(look);

  let timer: ReturnType<typeof setTimeout> | null = null;
  const save = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    const { current, own } = useSessionTabs.getState();
    void host.call('settings.set', { key: SESSION_TABS_KEY, value: { current, own } }).catch(() => undefined);
  };
  const offTabs = useSessionTabs.subscribe(() => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(save, 150);
  });
  // A change made just before quitting is still saved.
  const leaving = () => timer && save();
  window.addEventListener('beforeunload', leaving);
  unwire = () => {
    leaving();
    offStore();
    offTabs();
    window.removeEventListener('beforeunload', leaving);
  };
}
