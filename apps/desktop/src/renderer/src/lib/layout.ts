import type { Session } from '@ade/contracts';
import type { AddPanelOptions, DockviewApi } from 'dockview-react';
import { forgetSessionTabs, SESSIONS_DOCK, sessionsDock, type Dock } from './session-tabs.ts';

/**
 * The panel types of the sessions workspace. Each can be closed and shown again, and added more than once: the first
 * panel of a type has the type as its id (as layouts saved before always had), later ones `<type>-2`, `<type>-3`.
 */
export type PanelId = 'sessions' | 'session' | 'inspector' | 'terminal' | 'editor';

/**
 * PL-14: the panel types an added panel can pin to one session. A session panel is a tab with a session of its own
 * instead (lib/session-tabs.ts); the others are the same wherever they are.
 */
export const PINNABLE: readonly PanelId[] = ['inspector', 'terminal'];

/** PL-14: what each panel carries in Dockview's params. `sessionId` pins it; without it, it follows the selection. */
export interface PanelParams {
  sessionId?: string | null;
}

/** PL-14: the session a panel shows: the pinned one while it exists, else the selected one. Pure. */
export function panelSession(state: { sessions: Record<string, Session>; selectedSessionId: string | null }, pinned: string | null | undefined): Session | null {
  if (pinned && state.sessions[pinned]) return state.sessions[pinned]!;
  return state.selectedSessionId ? (state.sessions[state.selectedSessionId] ?? null) : null;
}

const TYPES: readonly PanelId[] = ['sessions', 'session', 'inspector', 'terminal', 'editor'];

/** The type of a panel id (`session`, `session-2`, or `<page>_session` on a page of the user's), or null for an id that is not one of ADE's panels. Pure. */
export function panelType(id: string): PanelId | null {
  const m = /^(?:[a-z0-9]+_)?([a-z]+)(?:-(\d+))?$/.exec(id);
  const type = m?.[1] as PanelId | undefined;
  if (!type || !TYPES.includes(type)) return null;
  return m![2] === undefined || Number(m![2]) >= 2 ? type : null;
}

/** The id for another panel of `type`: the type itself when free, else the lowest free `<type>-<n>`. Pure. */
export function nextPanelId(type: PanelId, taken: readonly string[], prefix = ''): string {
  const first = `${prefix}${type}`;
  if (!taken.includes(first)) return first;
  let n = 2;
  while (taken.includes(`${first}-${n}`)) n++;
  return `${first}-${n}`;
}

type Direction = 'left' | 'right' | 'above' | 'below' | 'within';

interface PanelSpec {
  id: PanelId;
  title: string;
  /** Where the panel goes, tried in order against the panels that are open. The first that exists wins. */
  places: { ref: PanelId; direction: Direction }[];
  size?: { initialWidth?: number; initialHeight?: number };
}

export const PANELS: readonly PanelSpec[] = [
  {
    id: 'session',
    title: 'Session',
    places: [
      { ref: 'editor', direction: 'within' },
      { ref: 'sessions', direction: 'right' },
      { ref: 'inspector', direction: 'left' },
      { ref: 'terminal', direction: 'above' },
    ],
  },
  {
    id: 'sessions',
    title: 'Sessions',
    places: [
      { ref: 'session', direction: 'left' },
      { ref: 'editor', direction: 'left' },
      { ref: 'inspector', direction: 'left' },
      { ref: 'terminal', direction: 'above' },
    ],
    size: { initialWidth: 300 },
  },
  {
    id: 'inspector',
    title: 'Inspector',
    places: [
      { ref: 'session', direction: 'right' },
      { ref: 'editor', direction: 'right' },
      { ref: 'sessions', direction: 'right' },
      { ref: 'terminal', direction: 'above' },
    ],
    size: { initialWidth: 300 },
  },
  {
    id: 'terminal',
    title: 'Terminal',
    places: [
      { ref: 'session', direction: 'below' },
      { ref: 'editor', direction: 'below' },
      { ref: 'sessions', direction: 'right' },
      { ref: 'inspector', direction: 'left' },
    ],
    size: { initialHeight: 240 },
  },
  {
    id: 'editor',
    title: 'Editor',
    places: [
      { ref: 'session', direction: 'within' },
      { ref: 'sessions', direction: 'right' },
      { ref: 'inspector', direction: 'left' },
      { ref: 'terminal', direction: 'above' },
    ],
  },
];

export const panelSpec = (id: PanelId) => PANELS.find((p) => p.id === id)!;

/**
 * The options that add a panel next to whatever is still open. A layout with none of its reference panels
 * (all closed) gets the panel on its own, filling the dock. Pure, so it is unit tested.
 */
export function placePanel(id: PanelId, open: (id: string) => boolean): AddPanelOptions {
  const spec = panelSpec(id);
  const place = spec.places.find((p) => open(p.ref));
  return {
    id,
    component: id,
    title: spec.title,
    ...(place ? { position: { referencePanel: place.ref, direction: place.direction } } : {}),
    // A size only makes sense for a split, not for a tab in an existing group or a lone panel.
    ...(place && place.direction !== 'within' ? spec.size : {}),
  };
}

/** The open panels of a type, the first one added first. */
export const panelsOf = (api: DockviewApi, type: PanelId) => api.panels.filter((p) => panelType(p.id) === type);

/** Shows a panel type: focuses the first open one (of session tabs and Sessions lists, the current one), otherwise adds it back in a sensible place. */
export function showPanel(api: DockviewApi, id: PanelId) {
  const open = panelsOf(api, id);
  const dock = workspaceLayout.dockOf(api);
  const current = id === 'session' ? dock.tabs.getState().current : id === 'sessions' ? dock.lists.getState().current : null;
  const existing = open.find((p) => p.id === current) ?? open[0];
  if (existing) {
    existing.api.setActive();
    return;
  }
  const opts = placePanel(id, (ref) => panelsOf(api, ref as PanelId).length > 0);
  const ref = opts.position && 'referencePanel' in opts.position ? panelsOf(api, opts.position.referencePanel as PanelId)[0] : undefined;
  api.addPanel({ ...opts, id: nextPanelId(id, api.panels.map((p) => p.id), dock.prefix), ...(ref && opts.position ? { position: { ...opts.position, referencePanel: ref.id } } : {}) } as AddPanelOptions);
}

/**
 * PL-14: adds another panel of a type, to the right of the last one open (or where the first would go). An inspector
 * or terminal panel is pinned to `sessionId` when one is given; its tab names the session.
 */
export function addAnotherPanel(api: DockviewApi, type: PanelId, sessionId: string | null) {
  const last = panelsOf(api, type).at(-1);
  if (!last) {
    showPanel(api, type);
    return;
  }
  const params: PanelParams = PINNABLE.includes(type) && sessionId ? { sessionId } : {};
  api.addPanel({
    id: nextPanelId(type, api.panels.map((p) => p.id), workspaceLayout.dockOf(api).prefix),
    component: type,
    title: panelSpec(type).title,
    params,
    position: { referencePanel: last.id, direction: 'right' },
  } as AddPanelOptions);
}

/** Closes every open panel of a type. */
export function closePanel(api: DockviewApi, id: PanelId) {
  for (const p of panelsOf(api, id)) p.api.close();
}

/** The layout a page starts with: Sessions has its four panels, a page of the user's has none (PL-19). */
export function defaultLayout(api: DockviewApi) {
  const dock = workspaceLayout.dockOf(api);
  forgetSessionTabs(dock);
  api.clear();
  if (dock.id !== SESSIONS_DOCK) return;
  for (const id of ['session', 'sessions', 'inspector', 'terminal'] as const) showPanel(api, id);
}

/** The live pages made of panels, so menus and commands can reach the one in front. */
const live = new Map<string, { dock: Dock; api: DockviewApi }>();
let front = SESSIONS_DOCK;
const listeners = new Set<() => void>();

export const workspaceLayout = {
  attach(dock: Dock, api: DockviewApi | null) {
    if (api) live.set(dock.id, { dock, api });
    else live.delete(dock.id);
    listeners.forEach((l) => l());
  },
  /** Panels are shown, added and removed on this page from now on. */
  bringToFront(id: string) {
    front = id;
    listeners.forEach((l) => l());
  },
  /** The page in front, or null while it is loading. */
  get api() {
    return live.get(front)?.api ?? null;
  },
  /** The panels of one page, in front or not. */
  apiOf: (id: string) => live.get(id)?.api ?? null,
  dockOf: (api: DockviewApi): Dock => [...live.values()].find((l) => l.api === api)?.dock ?? sessionsDock,
  isLive: (api: DockviewApi) => [...live.values()].some((l) => l.api === api),
  /** Called whenever panels open or close, for menus that show which are open. */
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  changed() {
    listeners.forEach((l) => l());
  },
};
