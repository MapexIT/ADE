import { PHASE_WORDS, spanExact, type Lane, type LaneGroup, type LaneMark, type LanePart } from '@ade/session-core';

/**
 * WA-15 Fleet board, renderer side: the time window and the table toggle (kept per workspace in renderer storage,
 * the way `lib/observe-view.ts` keeps the Observe view), the axis labels, the words for a part or a mark, the
 * keyboard stops along a track and the 2 s hold on a lane's group. Pure apart from the storage keys, which are read
 * through `observeStorage`.
 */

export type FleetWindow = '5m' | '15m' | '1h';

export const FLEET_WINDOWS: { value: FleetWindow; label: string; ms: number }[] = [
  { value: '5m', label: 'Last 5 minutes', ms: 5 * 60_000 },
  { value: '15m', label: 'Last 15 minutes', ms: 15 * 60_000 },
  { value: '1h', label: 'Last hour', ms: 60 * 60_000 },
];

export const DEFAULT_FLEET_WINDOW: FleetWindow = '5m';

export const fleetWindowKey = (workspaceId: string) => `ade.observe.window.${workspaceId}`;
export const fleetTableKey = (workspaceId: string) => `ade.observe.table.${workspaceId}`;

/** A stored window, or the default (5 minutes) for anything else. */
export function parseFleetWindow(raw: string | null | undefined): FleetWindow {
  return raw === '5m' || raw === '15m' || raw === '1h' ? raw : DEFAULT_FLEET_WINDOW;
}

export const windowMs = (w: FleetWindow) => FLEET_WINDOWS.find((x) => x.value === w)!.ms;

/** The table is shown only when "table" was stored. */
export const parseFleetTable = (raw: string | null | undefined): boolean => raw === 'table';
export const serialiseFleetTable = (table: boolean): string | null => (table ? 'table' : null);

const two = (n: number) => String(n).padStart(2, '0');

/** Local clock time: "14:02" or, with seconds, "14:02:10". */
export function clockAt(ms: number, seconds = true): string {
  const d = new Date(ms);
  return seconds ? `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}` : `${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** The label step per window: four to six labels, `HH:MM:SS` for the 5-minute window. */
const STEP: Record<number, number> = { [5 * 60_000]: 60_000, [15 * 60_000]: 3 * 60_000, [60 * 60_000]: 10 * 60_000 };

export interface AxisTick {
  at: number;
  /** 0 (left edge, `now - window`) to 1 (now). */
  x: number;
  label: string;
}

/** Time labels for the shared axis, on round minutes, never closer than 6% to "now" (which has its own label). */
export function axisTicks(now: number, windowMs: number): AxisTick[] {
  const step = STEP[windowMs] ?? Math.max(60_000, Math.round(windowMs / 5 / 60_000) * 60_000);
  const from = now - windowMs;
  const offset = new Date(now).getTimezoneOffset() * 60_000;
  const first = Math.ceil((from - offset) / step) * step + offset;
  const out: AxisTick[] = [];
  for (let t = first; t < now; t += step) {
    const x = (t - from) / windowMs;
    if (x > 0.94) break;
    out.push({ at: t, x, label: clockAt(t, windowMs <= 5 * 60_000) });
  }
  return out;
}

/** "Running a command · 14:02:10 to 14:03:31 · 1 min 21 s"; an open part reads "to now". */
export function partText(part: LanePart, now: number): string {
  const open = now - part.to < 1000;
  return `${PHASE_WORDS[part.phase]} · ${clockAt(part.from)} to ${open ? 'now' : clockAt(part.to)} · ${spanExact(part.to - part.from)}`;
}

/** "Command failed: pnpm test exited 1 · 14:03:31". */
export const markText = (mark: LaneMark): string => `${mark.text} · ${clockAt(mark.at)}`;

/** What a mark is, in a word, for the legend. */
export const MARK_WORDS: Record<LaneMark['kind'], string> = {
  failed: 'Failed tool call or command',
  approval: 'Approval asked',
  'turn-end': 'Turn ended',
  loop: 'May be looping',
};

export type TrackStop = { kind: 'part'; index: number; at: number } | { kind: 'mark'; index: number; at: number };

/** The keyboard stops along a track: every part and every mark, in time order (a mark before a part that starts with it). */
export function trackStops(lane: Pick<Lane, 'parts' | 'marks'>): TrackStop[] {
  const stops: TrackStop[] = [
    ...lane.parts.map((p, index) => ({ kind: 'part' as const, index, at: p.from })),
    ...lane.marks.map((m, index) => ({ kind: 'mark' as const, index, at: m.at })),
  ];
  return stops.sort((x, y) => x.at - y.at || (x.kind === y.kind ? x.index - y.index : x.kind === 'mark' ? -1 : 1));
}

/** The words for a stop. */
export function stopText(lane: Pick<Lane, 'parts' | 'marks'>, stop: TrackStop, now: number): string {
  return stop.kind === 'part' ? partText(lane.parts[stop.index]!, now) : markText(lane.marks[stop.index]!);
}

/**
 * The stop under a pointer at `x` (0 to 1 along the track): a mark within `markSlack` of it wins, then the part
 * that contains it; null over blank time.
 */
export function stopAt(lane: Pick<Lane, 'parts' | 'marks'>, x: number, from: number, windowMs: number, markSlack: number): TrackStop | null {
  const t = from + x * windowMs;
  let best: TrackStop | null = null;
  let bestGap = markSlack * windowMs;
  lane.marks.forEach((m, index) => {
    const gap = Math.abs(m.at - t);
    if (gap <= bestGap) {
      best = { kind: 'mark', index, at: m.at };
      bestGap = gap;
    }
  });
  if (best) return best;
  const index = lane.parts.findIndex((p) => p.from <= t && t <= p.to);
  return index >= 0 ? { kind: 'part', index, at: lane.parts[index]!.from } : null;
}

export interface HeldGroup {
  group: LaneGroup;
  at: number;
}

/**
 * WA-15 criterion 5: the group each lane is sorted by. A lane may change group at most once every `holdMs`, so an
 * agent flipping between states does not make lanes jump. A lane seen for the first time takes its group at once.
 * Returns a new map; lanes no longer on the board are dropped.
 */
export function holdGroups(held: Readonly<Record<string, HeldGroup>>, lanes: readonly Pick<Lane, 'sessionId' | 'group'>[], now: number, holdMs = 2000): Record<string, HeldGroup> {
  const next: Record<string, HeldGroup> = {};
  for (const l of lanes) {
    const h = held[l.sessionId];
    if (!h) next[l.sessionId] = { group: l.group, at: now };
    else if (h.group === l.group || now - h.at < holdMs) next[l.sessionId] = h;
    else next[l.sessionId] = { group: l.group, at: now };
  }
  return next;
}

/** The table's State column: the lane's group in words, or the session state for the rest. */
export function stateWords(lane: Pick<Lane, 'group' | 'attention' | 'state'>, stateLabel: (s: Lane['state']) => string): string {
  if (lane.group === 'waiting') return 'Waiting for you';
  if (lane.attention === 'quiet') return 'Quiet';
  if (lane.attention === 'loop') return 'May be looping';
  if (lane.attention === 'limit') return 'Stopped on a usage limit';
  if (lane.group === 'working') return lane.state === 'starting' ? 'Starting' : 'Working';
  if (lane.group === 'queued') return 'Queued';
  return stateLabel(lane.state);
}

/** True when two lanes would draw the same, so a memoised lane can skip a render. */
export function sameLane(a: Lane, b: Lane): boolean {
  if (a === b) return true;
  if (
    a.status !== b.status ||
    a.meta !== b.meta ||
    a.phase !== b.phase ||
    a.group !== b.group ||
    a.title !== b.title ||
    a.waitingRequestTitle !== b.waitingRequestTitle ||
    a.earlierMarks !== b.earlierMarks ||
    a.quietMs !== b.quietMs ||
    a.parts.length !== b.parts.length ||
    a.marks.length !== b.marks.length
  )
    return false;
  for (let i = 0; i < a.parts.length; i++) {
    const p = a.parts[i]!;
    const q = b.parts[i]!;
    if (p.from !== q.from || p.to !== q.to || p.phase !== q.phase) return false;
  }
  for (let i = 0; i < a.marks.length; i++) if (a.marks[i]!.at !== b.marks[i]!.at || a.marks[i]!.text !== b.marks[i]!.text) return false;
  return true;
}
