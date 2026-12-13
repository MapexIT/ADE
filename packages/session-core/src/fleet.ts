import type { NeedsYouItem, Session, SessionState } from '@ade/contracts';
import { contextChipText, percentOf, type ContextFold } from './context.ts';
import { loopTitle } from './loops.ts';
import type { Activity, ActivityPhase, PhaseSegment } from './observe.ts';
import type { SessionView } from './projection.ts';
import { quietFor } from './teams.ts';
import { awakeBetween } from './awake.ts'; // PL-16

/**
 * WA-15 Fleet board: one lane per agent session on one shared time axis. Pure and agent-neutral: everything here is
 * read from the session, its activity fold (`observe.ts`), its timeline view and the Needs-you items, all of which
 * come from ACP events ADE already records. Nothing here keeps state between calls; the renderer recomputes a lane on
 * its 1 s tick.
 */

/** Waiting for you; quiet, looping or stopped on a usage limit; working; queued; everything else. */
export type LaneGroup = 'waiting' | 'attention' | 'working' | 'queued' | 'done';
/** Why a lane is in the `attention` group. */
export type LaneAttention = 'quiet' | 'loop' | 'limit';

/** One phase drawn on a lane, clipped to the window. Milliseconds since the epoch. */
export interface LanePart {
  phase: ActivityPhase;
  from: number;
  to: number;
}

export type LaneMarkKind = 'failed' | 'approval' | 'turn-end' | 'loop';

export interface LaneMark {
  at: number;
  kind: LaneMarkKind;
  text: string;
}

export interface Lane {
  sessionId: string;
  title: string;
  agentId: string;
  state: SessionState;
  group: LaneGroup;
  attention: LaneAttention | null;
  /** The status line's first part, with its time ("Running pnpm test · 0:42", "Waiting for you: Run npm test · 3 min"). */
  status: string;
  /** The status line without its time ("Running pnpm test"), for the table's "Doing now". */
  doing: string;
  /** The status line's time ("0:42", "3 min", "2 min ago", "resumes at 15:02"), for the table's "For". */
  when: string | null;
  /** What the status time counts from, or null when the line has no time. */
  since: number | null;
  /** "Turn 2 · Plan 3/5 · Context 41%". */
  meta: string;
  /** "Turn 2" or "No turns yet". */
  turn: string;
  /** "Plan 3/5" or "Plan not reported". */
  plan: string;
  /** "Context 41%" or "Context not reported". */
  context: string;
  /** The current phase, for the orb (waiting while a request is open). */
  phase: ActivityPhase;
  lastHeardAt: number | null;
  quietMs: number | null;
  parts: LanePart[];
  /** The newest `maxMarks` marks in the window, oldest first. */
  marks: LaneMark[];
  /** Marks in the window older than the ones kept ("+3 earlier"). */
  earlierMarks: number;
  /** Times of the tool calls and commands started inside the window, for the summary's count. */
  actionTimes: number[];
  waitingRequestTitle: string | null;
}

/** The longest window the board offers; marks and parts older than this are never drawn. */
export const MAX_LANE_PARTS = 120;
export const MAX_LANE_MARKS = 40;
/** The board's lane cap: the same 24 as the rest of Observe. */
export const MAX_LANES = 24;

/** Phase words; the same as `PHASE_STYLE` labels in the renderer (a test keeps them equal). */
export const PHASE_WORDS: Record<ActivityPhase, string> = {
  starting: 'Starting',
  working: 'Working',
  thinking: 'Thinking',
  writing: 'Writing',
  tool: 'Using a tool',
  command: 'Running a command',
  waiting: 'Waiting for you',
  idle: 'Idle',
  stopped: 'Stopped',
};

const LIVE_STATES: ReadonlySet<SessionState> = new Set(['queued', 'starting', 'working', 'waiting-on-user']);
/** Sessions whose files count for "Touched by more than one agent": the ones that can still touch files. */
const ACTIVE_STATES: ReadonlySet<SessionState> = new Set(['starting', 'working', 'waiting-on-user']);
/** Phases that leave the track empty: nothing was happening. */
const BLANK: ReadonlySet<ActivityPhase> = new Set(['idle', 'stopped']);

export const isLiveState = (state: SessionState) => LIVE_STATES.has(state);

// ------------------------------------------------------------------------------------------------ words

/** A running clock: "0:42", "12:05", "1:02:03". */
export function laneClock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
}

/** A span in words: "12 s", "3 min", "1 h 5 min". Under a second reads "under 1 s". */
export function spanWords(ms: number): string {
  const s = Math.floor(Math.max(0, ms) / 1000);
  if (s < 1) return 'under 1 s';
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
}

/** A span with seconds kept under an hour, for tooltips: "1 min 21 s". */
export function spanExact(ms: number): string {
  const s = Math.floor(Math.max(0, ms) / 1000);
  if (s < 1) return 'under 1 s';
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 ? `${m} min ${s % 60} s` : `${m} min`;
  return spanWords(ms);
}

/** "just now", "12 s ago", "2 min ago", "1 h ago". */
export function agoWords(ms: number): string {
  if (ms < 5000) return 'just now';
  return `${spanWords(ms).replace(/ \d+ min$/, '')} ago`;
}

/** The window in words, after "the last": "5 minutes", "15 minutes", "hour". */
export function windowWords(windowMs: number): string {
  if (windowMs === 3_600_000) return 'hour';
  if (windowMs % 3_600_000 === 0) return `${windowMs / 3_600_000} hours`;
  const m = Math.round(windowMs / 60_000);
  return m === 1 ? 'minute' : `${m} minutes`;
}

const hhmm = (ms: number) => new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

/** WA-15 criterion 10: "just now", "12 s ago", "2 min ago", or "Quiet for 4 min" once WA-09 calls the agent quiet. */
export function lastHeardText(lane: Pick<Lane, 'lastHeardAt' | 'quietMs'>, now: number): string {
  if (lane.quietMs !== null) return `Quiet for ${Math.max(1, Math.floor(lane.quietMs / 60_000))} min`;
  if (lane.lastHeardAt === null) return 'Not reported';
  return agoWords(now - lane.lastHeardAt);
}

// ------------------------------------------------------------------------------------------------ parts

/** Index of the first segment that ends after `from` (segments are in time order). */
function firstInWindow(segments: readonly PhaseSegment[], from: number, to: number): number {
  let lo = 0;
  let hi = segments.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((segments[mid]!.end ?? to) <= from) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** A small binary min-heap on duration, for merging the shortest part first. */
class MinHeap {
  private items: { key: number; id: number; version: number }[] = [];
  push(x: { key: number; id: number; version: number }) {
    const a = this.items;
    a.push(x);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p]!.key <= a[i]!.key) break;
      [a[p], a[i]] = [a[i]!, a[p]!];
      i = p;
    }
  }
  pop() {
    const a = this.items;
    const top = a[0];
    const last = a.pop();
    if (a.length && last) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < a.length && a[l]!.key < a[m]!.key) m = l;
        if (r < a.length && a[r]!.key < a[m]!.key) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i]!, a[m]!];
        i = m;
      }
    }
    return top;
  }
  get size() {
    return this.items.length;
  }
}

/**
 * The parts to draw for `[from, to]`: segments clipped to the window, an open last segment closed at `to`, idle and
 * stopped time left blank, neighbours of the same phase joined. While more than `maxParts` remain, the shortest part
 * is absorbed into its longer touching neighbour (a part with no touching neighbour joins the nearer one), so parts
 * narrower than a pixel never render and a lane never has more than `maxParts` elements.
 */
export function laneParts(segments: readonly PhaseSegment[], from: number, to: number, maxParts = MAX_LANE_PARTS): LanePart[] {
  if (!(to > from)) return [];
  const out: LanePart[] = [];
  for (let i = firstInWindow(segments, from, to); i < segments.length; i++) {
    const s = segments[i]!;
    if (s.start >= to) break;
    if (BLANK.has(s.phase)) continue;
    const pf = Math.max(s.start, from);
    const pt = Math.min(s.end ?? to, to);
    if (pt <= pf) continue;
    const prev = out[out.length - 1];
    if (prev && prev.phase === s.phase && pf <= prev.to) prev.to = Math.max(prev.to, pt);
    else out.push({ phase: s.phase, from: pf, to: pt });
  }
  const max = Math.max(1, maxParts);
  if (out.length <= max) return out;
  const packed = pack(out, (to - from) / max);
  return packed.length <= max ? packed : mergeDown(packed, max);
}

/**
 * A linear first pass for busy lanes: runs of touching parts each shorter than half a slot (`window / maxParts`)
 * are packed into slots, each drawn as the phase that took most of its time. Long parts stay as they are.
 */
function pack(parts: LanePart[], slot: number): LanePart[] {
  const out: LanePart[] = [];
  let run: { from: number; to: number; time: Partial<Record<ActivityPhase, number>> } | null = null;
  const flush = () => {
    if (!run) return;
    let phase: ActivityPhase = 'working';
    let most = -1;
    for (const [p, t] of Object.entries(run.time) as [ActivityPhase, number][]) {
      if (t > most) {
        most = t;
        phase = p;
      }
    }
    push({ phase, from: run.from, to: run.to });
    run = null;
  };
  const push = (p: LanePart) => {
    const prev = out[out.length - 1];
    if (prev && prev.phase === p.phase && p.from <= prev.to) prev.to = Math.max(prev.to, p.to);
    else out.push(p);
  };
  for (const p of parts) {
    const len = p.to - p.from;
    if (len >= slot / 2) {
      flush();
      push({ ...p });
      continue;
    }
    if (run && p.from <= run.to && p.to - run.from <= slot) {
      run.to = Math.max(run.to, p.to);
      run.time[p.phase] = (run.time[p.phase] ?? 0) + len;
    } else {
      flush();
      run = { from: p.from, to: p.to, time: { [p.phase]: len } };
    }
  }
  flush();
  return out;
}

function mergeDown(parts: LanePart[], maxParts: number): LanePart[] {
  const n = parts.length;
  const prev = Array.from({ length: n }, (_, i) => i - 1);
  const next = Array.from({ length: n }, (_, i) => (i + 1 < n ? i + 1 : -1));
  const version = new Array<number>(n).fill(0);
  const alive = new Array<boolean>(n).fill(true);
  const heap = new MinHeap();
  parts.forEach((p, id) => heap.push({ key: p.to - p.from, id, version: 0 }));
  let count = n;
  while (count > maxParts && heap.size) {
    const top = heap.pop()!;
    if (!alive[top.id] || version[top.id] !== top.version) continue;
    const p = parts[top.id]!;
    const l = prev[top.id]!;
    const r = next[top.id]!;
    const touches = (j: number) => j >= 0 && (j === l ? parts[j]!.to >= p.from : parts[j]!.from <= p.to);
    const len = (j: number) => parts[j]!.to - parts[j]!.from;
    let into: number;
    if (touches(l) && touches(r)) into = len(l) >= len(r) ? l : r;
    else if (touches(l)) into = l;
    else if (touches(r)) into = r;
    else if (l >= 0 && r >= 0) into = p.from - parts[l]!.to <= parts[r]!.from - p.to ? l : r;
    else into = l >= 0 ? l : r;
    if (into < 0) break;
    const q = parts[into]!;
    q.from = Math.min(q.from, p.from);
    q.to = Math.max(q.to, p.to);
    alive[top.id] = false;
    if (l >= 0) next[l] = r;
    if (r >= 0) prev[r] = l;
    count--;
    version[into]!++;
    heap.push({ key: q.to - q.from, id: into, version: version[into]! });
  }
  return parts.filter((_, i) => alive[i]);
}

// ------------------------------------------------------------------------------------------------ lanes

export interface LaneInput {
  session: Pick<Session, 'id' | 'title' | 'agentId' | 'state' | 'createdAt' | 'endedAt'>;
  activity: Activity | undefined;
  view: Pick<SessionView, 'pendingPermissions' | 'items' | 'turnCount' | 'context' | 'quota'> | undefined;
  /** Needs-you items; only this session's permission and question items are read. */
  inbox: readonly Pick<NeedsYouItem, 'sessionId' | 'kind' | 'title' | 'createdAt'>[];
  now: number;
  windowMs: number;
  /** GN-03: where the session's reasoning run is ("Call 3 of 9 · Evaluating: Thought 1"), or null. */
  reasoning?: string | null;
  maxParts?: number;
  maxMarks?: number;
  /** Clock time for "resumes at 15:02"; local `HH:MM` by default. */
  timeText?: (ms: number) => string;
}

function pendingTitle(view: LaneInput['view']): string | null {
  if (!view?.pendingPermissions.length) return null;
  const want = new Set(view.pendingPermissions);
  for (let i = view.items.length - 1; i >= 0; i--) {
    const it = view.items[i]!;
    if (it.kind === 'permission' && want.has(it.requestId)) return it.title;
  }
  return null;
}

function contextText(fold: ContextFold | undefined): string {
  if (!fold) return 'Context not reported';
  const percent = fold.used !== null && fold.size !== null ? percentOf(fold.used, fold.size) : null;
  return contextChipText({ reported: fold.reported, percent, nearlyFull: false });
}

const ended = (state: SessionState) => state === 'interrupted' || state === 'landed' || state === 'discarded';

/** WA-15: one lane, with its status line in words (the table in the spec, first matching row wins). */
export function buildLane(input: LaneInput): Lane {
  const { session: s, activity: a, view, now, windowMs } = input;
  const from = now - windowMs;
  const created = Date.parse(s.createdAt) || now;
  const live = LIVE_STATES.has(s.state);
  const asked = input.inbox
    .filter((i) => i.sessionId === s.id && (i.kind === 'permission' || i.kind === 'question'))
    .sort((x, y) => x.createdAt.localeCompare(y.createdAt));
  const requestTitle = live ? (pendingTitle(view) ?? asked[0]?.title ?? null) : null;
  const waiting = live && (s.state === 'waiting-on-user' || !!view?.pendingPermissions.length || asked.length > 0);
  const quietMs = a ? quietFor(s, a, now) : null;
  const lastHeardAt = a?.lastEventAt ?? null;
  const phase: ActivityPhase = waiting ? 'waiting' : (a?.phase ?? (s.state === 'starting' ? 'starting' : 'idle'));

  let group: LaneGroup;
  let attention: LaneAttention | null = null;
  let doing: string;
  let when: string | null = null;
  let since: number | null = null;
  const quota = view?.quota;

  if (waiting) {
    group = 'waiting';
    // The request's own time (the phase began with `permission.requested`); Needs-you items are re-stamped whenever
    // the host rebuilds the list, so their `createdAt` is only a last resort.
    since = (a?.phase === 'waiting' ? a.phaseSince : null) || lastHeardAt || (asked[0] ? Date.parse(asked[0].createdAt) : NaN) || now;
    doing = `Waiting for you${requestTitle ? `: ${requestTitle}` : ''}`;
    when = spanWords(now - since);
  } else if (quota?.reached && !(s.state === 'working' || s.state === 'starting' || s.state === 'queued')) {
    group = 'attention';
    attention = 'limit';
    const at = quota.armed ? Date.parse(quota.armed.at) : NaN;
    doing = 'Stopped on a usage limit';
    when = Number.isFinite(at) ? `resumes at ${(input.timeText ?? hhmm)(at)}` : null;
  } else if (live && a?.loop) {
    group = 'attention';
    attention = 'loop';
    since = a.loop.since;
    doing = `May be looping: ${loopTitle(a.loop)}`;
    when = spanWords(now - since);
  } else if (quietMs !== null) {
    group = 'attention';
    attention = 'quiet';
    since = lastHeardAt;
    doing = `Quiet for ${Math.floor(quietMs / 60_000)} min`;
    when = `was ${PHASE_WORDS[a!.phase]}`;
  } else if (live && input.reasoning) {
    group = 'working';
    doing = `Reasoning: ${input.reasoning}`;
  } else if (s.state === 'starting') {
    group = 'working';
    since = a?.startedAt ?? created;
    doing = 'Starting the agent';
    when = laneClock(awakeBetween(a?.sleeps ?? [], since, now)); // PL-16: slept time is not elapsed time
  } else if (s.state === 'working') {
    group = 'working';
    since = a?.phaseSince ?? a?.startedAt ?? created;
    doing = a?.now ?? 'Working';
    when = laneClock(awakeBetween(a?.sleeps ?? [], since, now));
  } else if (s.state === 'queued') {
    group = 'queued';
    doing = 'Queued: waiting for a free slot';
  } else if (ended(s.state)) {
    group = 'done';
    since = (s.endedAt ? Date.parse(s.endedAt) : NaN) || lastHeardAt || created;
    const word = s.state === 'interrupted' ? 'Interrupted' : s.state === 'landed' ? 'Landed' : 'Discarded';
    doing = word;
    when = agoWords(now - since);
  } else if (a?.outcome) {
    group = 'done';
    since = a.outcome.at;
    const n = Math.max(1, a.turns);
    const r = a.outcome.stopReason;
    const words =
      r === 'end_turn'
        ? `Finished turn ${n}`
        : r === 'cancelled'
          ? `Turn ${n} cancelled`
          : /error|fail/i.test(r)
            ? `Turn ${n} stopped with an error`
            : `Turn ${n} ended: ${r.replace(/_/g, ' ')}`;
    doing = words;
    when = agoWords(now - since);
  } else {
    group = 'done';
    since = lastHeardAt ?? created;
    doing = 'Ready';
    when = agoWords(now - since);
  }

  const turns = Math.max(a?.turns ?? 0, view?.turnCount ?? 0);
  const turn = turns ? `Turn ${turns}` : 'No turns yet';
  const plan = a?.plan.total ? `Plan ${a.plan.done}/${a.plan.total}` : 'Plan not reported';
  const context = contextText(view?.context);

  const maxMarks = input.maxMarks ?? MAX_LANE_MARKS;
  const inWindow: LaneMark[] = [];
  const actionTimes: number[] = [];
  for (const m of a?.marks ?? []) {
    if (m.at < from || m.at > now) continue;
    if (m.kind === 'tool' || m.kind === 'command') actionTimes.push(m.at);
    else inWindow.push({ at: m.at, kind: m.kind, text: m.text });
  }
  const marks = inWindow.slice(-maxMarks);

  return {
    sessionId: s.id,
    title: s.title,
    agentId: s.agentId,
    state: s.state,
    group,
    attention,
    status: when ? `${doing} · ${when}` : doing,
    doing,
    when,
    since,
    meta: `${turn} · ${plan} · ${context}`,
    turn,
    plan,
    context,
    phase,
    lastHeardAt,
    quietMs,
    parts: a ? laneParts(a.segments, from, now, input.maxParts ?? MAX_LANE_PARTS) : [],
    marks,
    earlierMarks: inWindow.length - marks.length,
    actionTimes,
    waitingRequestTitle: requestTitle,
  };
}

const GROUP_ORDER: Record<LaneGroup, number> = { waiting: 0, attention: 1, working: 2, queued: 3, done: 4 };

/**
 * Board order: waiting for you (longest wait first), then quiet, looping or stopped on a limit (longest first), then
 * working (most recent activity first), then queued (as given), then the rest (most recent first). Recency is
 * compared in `recencyMs` steps, and the sort is stable, so when the caller passes the lanes in their current order,
 * agents that are all busy right now keep their places instead of swapping every second.
 */
export function sortLanes<L extends Pick<Lane, 'group' | 'since' | 'lastHeardAt'>>(lanes: readonly L[], recencyMs = 10_000): L[] {
  const oldest = (x: number | null) => x ?? Number.POSITIVE_INFINITY;
  const step = Math.max(1, recencyMs);
  const newest = (x: number | null) => (x === null ? Number.NEGATIVE_INFINITY : Math.floor(x / step));
  return [...lanes].sort((x, y) => {
    const g = GROUP_ORDER[x.group] - GROUP_ORDER[y.group];
    if (g) return g;
    switch (x.group) {
      case 'waiting':
      case 'attention':
        return oldest(x.since) - oldest(y.since);
      case 'working':
      case 'done':
        return newest(y.lastHeardAt) - newest(x.lastHeardAt);
      default:
        return 0;
    }
  });
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * "8 agents: 5 working, 2 waiting for you, 1 quiet · 34 tool calls and commands in the last 5 minutes". Groups with
 * no lanes are left out; the count covers tool calls and commands started in the last `marksWindowMs`.
 */
export function fleetSummary(
  lanes: readonly Pick<Lane, 'group' | 'attention' | 'actionTimes'>[],
  marksWindowMs: number,
  now: number,
): string {
  if (!lanes.length) return 'No agents';
  const count = (f: (l: (typeof lanes)[number]) => boolean) => lanes.filter(f).length;
  const groups: [number, string][] = [
    [count((l) => l.group === 'working'), 'working'],
    [count((l) => l.group === 'waiting'), 'waiting for you'],
    [count((l) => l.attention === 'quiet'), 'quiet'],
    [count((l) => l.attention === 'loop'), 'may be looping'],
    [count((l) => l.attention === 'limit'), 'stopped on a usage limit'],
    [count((l) => l.group === 'queued'), 'queued'],
    [count((l) => l.group === 'done'), 'idle'],
  ];
  const from = now - marksWindowMs;
  const actions = lanes.reduce((n, l) => n + l.actionTimes.filter((t) => t >= from && t <= now).length, 0);
  const counted =
    actions === 0
      ? 'no tool calls or commands'
      : actions === 1
        ? '1 tool call or command'
        : `${actions.toLocaleString('en-GB')} tool calls and commands`;
  const parts = groups.filter(([n]) => n > 0).map(([n, w]) => `${n} ${w}`);
  return `${plural(lanes.length, 'agent', 'agents')}: ${parts.join(', ')} · ${counted} in the last ${windowWords(marksWindowMs)}`;
}

export interface SharedFile {
  /** Relative to each session's worktree, with `/` separators. */
  path: string;
  sessions: { id: string; reads: number; edits: number }[];
}

/** A tool location relative to the session's worktree when it lies inside it, with `/` separators. */
export function worktreeRelative(path: string, root: string | null): string {
  const p = path.replace(/\\/g, '/');
  if (!root) return p.replace(/^\.\//, '');
  const r = root.replace(/\\/g, '/').replace(/\/+$/, '');
  // Case-insensitive, so a Windows drive letter written either way still matches.
  if (p.toLowerCase().startsWith(`${r.toLowerCase()}/`)) return p.slice(r.length + 1);
  return p.replace(/^\.\//, '');
}

/**
 * WA-15 criterion 7: files that two or more active sessions (starting, working or waiting for you) have read or
 * edited since they started, most sessions first, then most touches. Each session works in its own worktree, so
 * paths are compared relative to it.
 */
export function sharedFiles(
  input: readonly { session: Pick<Session, 'id' | 'state' | 'worktreePath'>; activity: Pick<Activity, 'files'> | undefined }[],
): SharedFile[] {
  const byPath = new Map<string, Map<string, { reads: number; edits: number }>>();
  for (const { session, activity } of input) {
    if (!activity || !ACTIVE_STATES.has(session.state)) continue;
    for (const [raw, f] of Object.entries(activity.files)) {
      if (!f.reads && !f.edits) continue;
      const path = worktreeRelative(raw, session.worktreePath);
      const per = byPath.get(path) ?? new Map<string, { reads: number; edits: number }>();
      const cur = per.get(session.id) ?? { reads: 0, edits: 0 };
      per.set(session.id, { reads: cur.reads + f.reads, edits: cur.edits + f.edits });
      byPath.set(path, per);
    }
  }
  const touches = (f: SharedFile) => f.sessions.reduce((n, x) => n + x.reads + x.edits, 0);
  return [...byPath.entries()]
    .filter(([, per]) => per.size >= 2)
    .map(([path, per]) => ({ path, sessions: [...per.entries()].map(([id, f]) => ({ id, ...f })) }))
    .sort((x, y) => y.sessions.length - x.sessions.length || touches(y) - touches(x) || x.path.localeCompare(y.path));
}

/** "edited 3 times and read once", "read twice". */
export function touchWords(f: { reads: number; edits: number }): string {
  const times = (n: number) => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`);
  const parts = [f.edits ? `edited ${times(f.edits)}` : '', f.reads ? `read ${times(f.reads)}` : ''].filter(Boolean);
  return parts.join(' and ') || 'touched';
}

/** WA-15 criterion 1: the sessions that get a lane: live ones, or ones heard from inside the window; at most `max`. */
export function laneSessions<S extends Pick<Session, 'id' | 'state' | 'createdAt'>>(
  sessions: readonly S[],
  lastEventAt: (id: string) => number | null | undefined,
  now: number,
  windowMs: number,
  max = MAX_LANES,
): { shown: S[]; total: number } {
  const from = now - windowMs;
  const eligible = sessions.filter((s) => {
    if (LIVE_STATES.has(s.state)) return true;
    const at = lastEventAt(s.id) ?? Date.parse(s.createdAt);
    return Number.isFinite(at) && at >= from;
  });
  const recent = (s: S) => lastEventAt(s.id) ?? (Date.parse(s.createdAt) || 0);
  const ordered = [...eligible].sort(
    (x, y) => Number(LIVE_STATES.has(y.state)) - Number(LIVE_STATES.has(x.state)) || recent(y) - recent(x),
  );
  return { shown: ordered.slice(0, max), total: eligible.length };
}
