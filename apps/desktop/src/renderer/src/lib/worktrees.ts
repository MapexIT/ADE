import type { ProcessReason, SessionState, WorktreeRow, WorktreesLive, WorktreesView } from '@ade/contracts';
import { bytesText, worktreeAgo } from '@ade/session-core';
import { useEffect } from 'react';
import { create } from 'zustand';
import { host } from './bridge.ts';
import { useTerminals } from './terminals.ts';

/**
 * CN-11 Worktrees: the page's view per workspace, the 5 s poll of processes and ports, and the page's wording,
 * filters, sort and selection. The helpers are pure and unit tested.
 */

export type WorktreeFilter = 'all' | 'idle' | 'ended' | 'processes';
export type WorktreeSort = 'size' | 'idle' | 'name';

export const FILTERS: { id: WorktreeFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'idle', label: 'Idle for 7 days' },
  { id: 'ended', label: 'Ended' },
  { id: 'processes', label: 'With processes' },
];
export const SORTS: { id: WorktreeSort; label: string }[] = [
  { id: 'size', label: 'Size' },
  { id: 'idle', label: 'Idle time' },
  { id: 'name', label: 'Name' },
];

const DAY = 86_400_000;
const ENDED: readonly SessionState[] = ['landed', 'discarded'];

/** Terminals the pty process runs for sessions, so their processes count as "Started by ADE". */
export function sessionTerminals(): { sessionId: string; pid: number }[] {
  return Object.values(useTerminals.getState().terminals).flatMap((t) => (t.sessionId && t.pid && !t.exited ? [{ sessionId: t.sessionId, pid: t.pid }] : []));
}

interface WorktreeStore {
  views: Record<string, WorktreesView>;
  /** Why the top bar shows its dot, per workspace. */
  attention: Record<string, string[]>;
  load(workspaceId: string): Promise<void>;
  poll(workspaceId: string): Promise<void>;
  loadAttention(workspaceId: string): Promise<void>;
}

/** Merges the processes and ports of a poll into the last full view. */
export function mergeLive(view: WorktreesView, live: WorktreesLive): WorktreesView {
  const byPath = new Map(live.rows.map((r) => [r.path, r]));
  return {
    ...view,
    ports: live.ports,
    strayPorts: live.strayPorts,
    portsAvailable: live.portsAvailable,
    portsReason: live.portsReason,
    processesAvailable: live.processesAvailable,
    processesReason: live.processesReason,
    attention: live.attention,
    rows: view.rows.map((r) => {
      const l = byPath.get(r.path);
      return l ? { ...r, processes: l.processes, ports: l.ports, canSlim: l.canSlim, slimReason: l.slimReason } : r;
    }),
  };
}

export const useWorktrees = create<WorktreeStore>((set, get) => ({
  views: {},
  attention: {},
  async load(workspaceId) {
    const view = await host.call('worktrees.view', { workspaceId, terminals: sessionTerminals() });
    set((s) => ({ views: { ...s.views, [workspaceId]: view }, attention: { ...s.attention, [workspaceId]: view.attention } }));
  },
  async poll(workspaceId) {
    const live = await host.call('worktrees.live', { workspaceId, terminals: sessionTerminals() });
    const view = get().views[workspaceId];
    set((s) => ({ ...(view ? { views: { ...s.views, [workspaceId]: mergeLive(view, live) } } : {}), attention: { ...s.attention, [workspaceId]: live.attention } }));
  },
  async loadAttention(workspaceId) {
    const { attention } = await host.call('worktrees.attention', { workspaceId });
    set((s) => ({ attention: { ...s.attention, [workspaceId]: attention } }));
  },
}));

/** Reloads a workspace's view whenever the host says it changed (a measurement or an action ended). */
export function followWorktrees(): () => void {
  return host.on('worktrees.changed', ({ workspaceId }) => {
    const s = useWorktrees.getState();
    if (s.views[workspaceId]) void s.load(workspaceId).catch(() => undefined);
    else void s.loadAttention(workspaceId).catch(() => undefined);
  });
}

// ------------------------------------------------------------------ wording

/** When the row last saw activity (its last event), else when it ended. Null for the checkout. */
export const lastActive = (r: WorktreeRow): number | null => {
  const at = r.lastEventAt ?? r.endedAt;
  return at ? Date.parse(at) : null;
};

/** "Idle 3 days", "Idle 4 min", or null while it works. */
export function idleText(r: WorktreeRow, now: number): string | null {
  if (!r.sessionId || (r.state && ['starting', 'working', 'waiting-on-user', 'queued'].includes(r.state))) return null;
  const at = lastActive(r);
  if (at === null) return null;
  const ms = now - at;
  const d = Math.floor(ms / DAY);
  if (d >= 1) return `Idle ${d} ${d === 1 ? 'day' : 'days'}`;
  const h = Math.floor(ms / 3_600_000);
  if (h >= 1) return `Idle ${h} h`;
  return `Idle ${Math.max(0, Math.floor(ms / 60_000))} min`;
}

const STATE_WORDS: Record<SessionState, string> = {
  queued: 'Queued',
  starting: 'Starting',
  working: 'Working',
  'waiting-on-user': 'Waiting on you',
  ready: 'Ready for review',
  interrupted: 'Interrupted',
  landed: 'Landed',
  discarded: 'Ended',
};

/** "Landed 12 days ago", "Ended", "Working", "Your checkout". */
export function stateText(r: WorktreeRow, now: number): string {
  if (!r.sessionId) return 'Your checkout';
  if (r.landedAt) {
    const d = Math.floor((now - Date.parse(r.landedAt)) / DAY);
    return d >= 1 ? `Landed ${d} ${d === 1 ? 'day' : 'days'} ago` : 'Landed today';
  }
  return r.state ? (STATE_WORDS[r.state] ?? r.state) : 'Ended';
}

/** "Not measured", "Measuring", "Measured 4 min ago", "Not available". */
export function sizeState(r: WorktreeRow, measuring: readonly string[], now: number): string {
  if (measuring[0] === r.path) return 'Measuring';
  if (measuring.includes(r.path)) return 'Waiting to be measured';
  if (!r.size) return 'Not measured';
  if (r.size.unavailable) return 'Not available';
  const ago = worktreeAgo(now - Date.parse(r.size.measuredAt));
  return ago === 'just now' ? 'Measured just now' : `Measured ${ago}`;
}

/** The size bar in words: "1.4 GB · 1.2 GB can be rebuilt". */
export function sizeText(r: WorktreeRow): string | null {
  if (!r.size || r.size.unavailable) return null;
  return r.size.rebuildable ? `${bytesText(r.size.total)} · ${bytesText(r.size.rebuildable)} can be rebuilt` : `${bytesText(r.size.total)} · nothing to rebuild`;
}

/** Shares of the size bar (0 to 1) relative to the largest row: your work, then what can be rebuilt. */
export function barShares(r: WorktreeRow, largest: number): { work: number; rebuildable: number } {
  if (!r.size || r.size.unavailable || largest <= 0) return { work: 0, rebuildable: 0 };
  return { work: r.size.work / largest, rebuildable: r.size.rebuildable / largest };
}

export const REASON_TEXT: Record<ProcessReason, string> = {
  'started-by-ade': 'Started by ADE',
  'runs-from-folder': 'Runs from this folder',
  'working-folder': 'Working folder is here',
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "7 worktrees · 14.2 GB, of which 11.8 GB can be rebuilt · 38 GB free on this drive · 9 processes · 3 ports". */
export function totalsLine(view: Pick<WorktreesView, 'rows' | 'freeBytes' | 'processesAvailable' | 'portsAvailable'>): string {
  const rows = view.rows.filter((r) => r.sessionId);
  const parts = [plural(rows.length, 'worktree')];
  const measured = rows.filter((r) => r.size && !r.size.unavailable);
  if (measured.length) {
    const total = measured.reduce((n, r) => n + r.size!.total, 0);
    const rebuild = measured.reduce((n, r) => n + r.size!.rebuildable, 0);
    const of = measured.length < rows.length ? ` (${measured.length} measured)` : '';
    parts.push(`${bytesText(total)}${of}, of which ${bytesText(rebuild)} can be rebuilt`);
  } else if (rows.length) parts.push('not measured');
  if (view.freeBytes !== null) parts.push(`${bytesText(view.freeBytes)} free on this drive`);
  parts.push(view.processesAvailable ? plural(rows.reduce((n, r) => n + r.processes.length, 0), 'process', 'processes') : 'processes not available');
  parts.push(view.portsAvailable ? plural(new Set(rows.flatMap((r) => r.ports)).size, 'port') : 'ports not available');
  return parts.join(' · ');
}

// ------------------------------------------------------------------ filters, sort, selection

export function filterRows(rows: readonly WorktreeRow[], filter: WorktreeFilter, now: number): WorktreeRow[] {
  if (filter === 'all') return [...rows];
  return rows.filter((r) => {
    if (!r.sessionId) return false;
    if (filter === 'ended') return !!r.state && ENDED.includes(r.state);
    if (filter === 'processes') return r.processes.length > 0;
    const at = lastActive(r);
    return at !== null && now - at >= 7 * DAY && idleText(r, now) !== null;
  });
}

/** The checkout stays first; the rest by size (largest, unmeasured last), idle time (longest) or name. */
export function sortRows(rows: readonly WorktreeRow[], sort: WorktreeSort): WorktreeRow[] {
  const checkout = rows.filter((r) => !r.sessionId);
  const rest = rows.filter((r) => r.sessionId);
  const size = (r: WorktreeRow) => (r.size && !r.size.unavailable ? r.size.total : -1);
  const idle = (r: WorktreeRow) => lastActive(r) ?? Number.MAX_SAFE_INTEGER;
  rest.sort((a, b) => {
    if (sort === 'size') return size(b) - size(a) || a.title.localeCompare(b.title);
    if (sort === 'idle') return idle(a) - idle(b) || a.title.localeCompare(b.title);
    return a.title.localeCompare(b.title);
  });
  return [...checkout, ...rest];
}

/** Ticked rows that are still on screen (a removed row drops out of the selection). */
export const tickedRows = (rows: readonly WorktreeRow[], ticked: ReadonlySet<string>) => rows.filter((r) => r.sessionId && ticked.has(r.path));

/** Toggles a row's tick; the checkout cannot be ticked. */
export function toggleTick(ticked: ReadonlySet<string>, row: WorktreeRow): Set<string> {
  const next = new Set(ticked);
  if (!row.sessionId) return next;
  if (next.has(row.path)) next.delete(row.path);
  else next.add(row.path);
  return next;
}

/** "3 processes", "No processes", "Processes not available". */
export function processesText(r: WorktreeRow, available: boolean): string {
  if (!available) return 'Processes not available';
  return r.processes.length ? plural(r.processes.length, 'process', 'processes') : 'No processes';
}

const ATTENTION_MS = 5 * 60_000;

/**
 * The top bar's dot: asked when the workspace changes, when the window gains focus and every 5 minutes while it has
 * focus; a host event refreshes it too. Survives a double mount (each mount cleans up its own timer and listeners).
 */
export function useWorktreeAttention(workspaceId: string | null): string[] {
  const attention = useWorktrees((w) => (workspaceId ? w.attention[workspaceId] : undefined));
  useEffect(() => followWorktrees(), []);
  useEffect(() => {
    if (!workspaceId) return;
    const ask = () => void useWorktrees.getState().loadAttention(workspaceId).catch(() => undefined);
    ask();
    const onFocus = () => ask();
    window.addEventListener('focus', onFocus);
    const timer = setInterval(() => {
      if (document.hasFocus()) ask();
    }, ATTENTION_MS);
    return () => {
      window.removeEventListener('focus', onFocus);
      clearInterval(timer);
    };
  }, [workspaceId]);
  return attention ?? EMPTY;
}
const EMPTY: string[] = [];
