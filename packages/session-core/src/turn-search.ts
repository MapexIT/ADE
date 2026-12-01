import { TURN_SEARCH_LIMITS, type BaselineProblem, type TurnPlacement, type TurnPoint, type TurnProbe } from '@ade/contracts';

/**
 * RV-21 Find the turn: where along a session's turn checkpoints each failure of a check began. The points are the
 * base commit, the user's own edits between turns and the turn ends; the search probes the point that best halves
 * the widest open range of the failures still unplaced, so one run serves every failure. Failures are followed by
 * their SM-18 fingerprint (tool, path and code or message, never the line, see `fingerprint` in
 * `@ade/shell-integration/problems`), so a failure whose line moves between turns stays one failure. Pure and
 * agent-neutral, with no model call; the words are shared with the renderer.
 */

// ------------------------------------------------------------------------------------------------ points

export interface TurnRow {
  index: number;
  startCheckpoint: string | null;
  endCheckpoint: string | null;
}

const turnNo = (turnIndex: number) => turnIndex + 1;

export function pointLabel(kind: TurnPoint['kind'], turnIndex: number | null): string {
  if (kind === 'base' || turnIndex === null) return 'Before the session';
  return kind === 'user-edit' ? `Your edit before turn ${turnNo(turnIndex)}` : `After turn ${turnNo(turnIndex)}`;
}

/** The point inside a sentence: "before the session", "after your edit before turn 5", "after turn 6". */
export function pointPhrase(p: Pick<TurnPoint, 'kind' | 'turnIndex'>): string {
  if (p.kind === 'base' || p.turnIndex === null) return 'before the session';
  return p.kind === 'user-edit' ? `after your edit before turn ${turnNo(p.turnIndex)}` : `after turn ${turnNo(p.turnIndex)}`;
}

/**
 * Point 0 is the base commit. Then, per turn with an end checkpoint, in order: "Your edit before turn N" when that
 * turn's start checkpoint has a different tree from the point before it, and "After turn N". A point with the same
 * tree as the one before it is left out (a turn that changed nothing cannot be the culprit). `treeOf` returns null for
 * a commit Git no longer has; such a checkpoint is skipped.
 */
export function turnPoints(turns: readonly TurnRow[], baseCommit: string, treeOf: (commit: string) => string | null): TurnPoint[] {
  const out: TurnPoint[] = [{ index: 0, kind: 'base', turnIndex: null, commit: baseCommit, label: pointLabel('base', null) }];
  let last = treeOf(baseCommit);
  const add = (kind: TurnPoint['kind'], turnIndex: number, commit: string) => {
    const tree = treeOf(commit);
    if (tree === null || tree === last) return;
    last = tree;
    out.push({ index: out.length, kind, turnIndex, commit, label: pointLabel(kind, turnIndex) });
  };
  for (const t of [...turns].sort((a, b) => a.index - b.index)) {
    if (!t.endCheckpoint) continue;
    if (out.length >= TURN_SEARCH_LIMITS.points - 1) break;
    if (t.startCheckpoint) add('user-edit', t.index, t.startCheckpoint);
    add('turn-end', t.index, t.endCheckpoint);
  }
  return out;
}

// ------------------------------------------------------------------------------------------------ targets

/** The key a target is followed by: its fingerprint, or `#exit` for the exit code when nothing is recognised. */
export const targetKey = (t: Pick<BaselineProblem, 'fingerprint'> | null) => (t ? t.fingerprint : '#exit');

/**
 * The failures to follow, from the newest point's run: its problems, one per fingerprint, at most 20; with no
 * recognised problems the one target is the exit code (null). `notFollowed` counts the distinct problems left out.
 */
export function turnTargets(newest: Pick<TurnProbe, 'problems' | 'exitCode'>): { targets: (BaselineProblem | null)[]; notFollowed: number } {
  const seen = new Set<string>();
  const distinct: BaselineProblem[] = [];
  for (const p of newest.problems) {
    if (seen.has(p.fingerprint)) continue;
    seen.add(p.fingerprint);
    distinct.push(p);
  }
  if (!distinct.length) return { targets: [null], notFollowed: 0 };
  return { targets: distinct.slice(0, TURN_SEARCH_LIMITS.targets), notFollowed: Math.max(0, distinct.length - TURN_SEARCH_LIMITS.targets) };
}

/** A probe's problems as stored: the followed failures first, so a cut list never drops one of them. */
export function keptProblems(problems: readonly BaselineProblem[], targets: readonly (BaselineProblem | null)[]): { problems: BaselineProblem[]; cut: boolean } {
  const wanted = new Set(targets.filter((t): t is BaselineProblem => t !== null).map((t) => t.fingerprint));
  const first = problems.filter((p) => wanted.has(p.fingerprint));
  const rest = problems.filter((p) => !wanted.has(p.fingerprint));
  const all = [...first, ...rest];
  return { problems: all.slice(0, TURN_SEARCH_LIMITS.problems), cut: all.length > TURN_SEARCH_LIMITS.problems };
}

export type Presence = 'present' | 'absent' | 'unknown';

/**
 * Whether a target shows at a probe. Null when the point was not run. A point that could not run, or whose two runs
 * disagreed about the target, is unknown. A problem target is present when its fingerprint is in the output; when it
 * is missing from a cut list of a failing run it is unknown, not absent.
 */
export function presence(probe: TurnProbe | undefined, target: BaselineProblem | null): Presence | null {
  if (!probe) return null;
  if (probe.status !== 'ran') return 'unknown';
  if (probe.flaky.includes(targetKey(target))) return 'unknown';
  if (!target) return probe.exitCode === 0 ? 'absent' : 'present';
  if (probe.problems.some((p) => p.fingerprint === target.fingerprint)) return 'present';
  return probe.exitCode !== 0 && probe.cut ? 'unknown' : 'absent';
}

// ------------------------------------------------------------------------------------------------ the search

/** Probes by point index (at most one per point). */
export type ProbeMap = ReadonlyMap<number, TurnProbe>;

interface Range {
  /** The latest point known absent before `hi`, or -1. */
  lo: number;
  /** The first point known present after `lo`. */
  hi: number;
  /** Points between them not run yet. */
  open: number[];
  /** Points between them that could not tell. */
  unknown: number[];
}

/** Null until the newest point is known to show the target. */
function rangeOf(n: number, probes: ProbeMap, target: BaselineProblem | null): Range | null {
  const at = (i: number) => presence(probes.get(i), target);
  if (n < 1 || at(n - 1) !== 'present') return null;
  let lo = -1;
  for (let i = n - 2; i >= 0; i--) {
    if (at(i) === 'absent') {
      lo = i;
      break;
    }
  }
  let hi = n - 1;
  for (let i = lo + 1; i < n; i++) {
    if (at(i) === 'present') {
      hi = i;
      break;
    }
  }
  const open: number[] = [];
  const unknown: number[] = [];
  for (let i = lo + 1; i < hi; i++) {
    const p = at(i);
    if (p === null) open.push(i);
    else if (p === 'unknown') unknown.push(i);
  }
  return { lo, hi, open, unknown };
}

const median = (xs: readonly number[]) => xs[Math.floor((xs.length - 1) / 2)]!;

/**
 * The next point to run: the median of the widest open range among the targets not placed yet (ties go to the
 * earlier point), so every run narrows the most failures it can. Null when nothing is left to run. The newest point
 * comes first when it has not been run.
 */
export function nextTurnProbe(n: number, probes: ProbeMap, targets: readonly (BaselineProblem | null)[]): number | null {
  if (n < 2) return null;
  if (!probes.has(n - 1)) return n - 1;
  let best: number[] | null = null;
  for (const t of targets) {
    if (wobbles(probes, t)) continue;
    const r = rangeOf(n, probes, t);
    if (!r || !r.open.length) continue;
    if (!best || r.open.length > best.length || (r.open.length === best.length && median(r.open) < median(best))) best = r.open;
  }
  return best ? median(best) : null;
}

/** The known points of a target in order, with where it changed. */
function known(probes: ProbeMap, target: BaselineProblem | null): { index: number; present: boolean }[] {
  return [...probes.keys()]
    .sort((a, b) => a - b)
    .map((index) => ({ index, p: presence(probes.get(index), target) }))
    .filter((x): x is { index: number; p: 'present' | 'absent' } => x.p === 'present' || x.p === 'absent')
    .map((x) => ({ index: x.index, present: x.p === 'present' }));
}

/** Present at one point and absent at a later one: the check does not change once along the turns. */
function wobbles(probes: ProbeMap, target: BaselineProblem | null): boolean {
  let seen = false;
  for (const k of known(probes, target)) {
    if (k.present) seen = true;
    else if (seen) return true;
  }
  return false;
}

/** The points where a target changed: the first point it shows (when that is the first known), and every flip. */
export function changePoints(probes: ProbeMap, target: BaselineProblem | null): number[] {
  const list = known(probes, target);
  const out: number[] = [];
  list.forEach((k, i) => {
    if (i === 0 ? k.present : k.present !== list[i - 1]!.present) out.push(k.index);
  });
  return out;
}

/**
 * Where each target stands. Two runs that disagreed make it "not steady"; present then absent along the points makes
 * it "came and went", with every change point and no culprit. Otherwise a target is placed at the first point it
 * shows when the point before it is known not to show it; "failed before the session" when the base shows it;
 * "unplaced" when the points between could not run; "open" while points are left to run.
 */
export function foldTurnSearch(points: readonly TurnPoint[], probes: ProbeMap, targets: readonly (BaselineProblem | null)[]): TurnPlacement[] {
  const n = points.length;
  return targets.map((target): TurnPlacement => {
    const key = targetKey(target);
    const unsteady = [...probes.values()].filter((p) => p.flaky.includes(key)).map((p) => p.pointIndex).sort((a, b) => a - b);
    if (unsteady.length) return { target, kind: 'not-steady', pointIndex: null, turnIndex: null, changes: unsteady };
    if (wobbles(probes, target)) return { target, kind: 'came-and-went', pointIndex: null, turnIndex: null, changes: changePoints(probes, target) };
    const r = rangeOf(n, probes, target);
    if (!r || r.open.length) return { target, kind: 'open', pointIndex: null, turnIndex: null, changes: [] };
    if (r.unknown.length) return { target, kind: 'unplaced', pointIndex: null, turnIndex: null, changes: r.unknown };
    if (r.hi === 0) return { target, kind: 'before-session', pointIndex: 0, turnIndex: null, changes: [0] };
    const point = points[r.hi]!;
    return { target, kind: point.kind === 'user-edit' ? 'user-edit' : 'turn', pointIndex: r.hi, turnIndex: point.turnIndex, changes: [r.hi] };
  });
}

/** Expected runs before starting: halving over the points, plus the newest point unless its result is known. */
export function estimateTurnSearch(points: number, newestKnown: boolean): number {
  if (points < 2) return 0;
  return Math.ceil(Math.log2(points)) + (newestKnown ? 0 : 1);
}

// ------------------------------------------------------------------------------------------------ words

/** "1 min 20 s", "45 s", "2 h 5 min". `rough` rounds to whole minutes from one minute up ("about 5 min"). */
export function durationWords(ms: number, rough = false): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${Math.max(1, s)} s`;
  const totalMin = rough ? Math.round(s / 60) : Math.floor(s / 60);
  const h = Math.floor(totalMin / 60);
  const min = totalMin % 60;
  if (h) return min ? `${h} h ${min} min` : `${h} h`;
  const sec = s % 60;
  return rough || !sec ? `${min} min` : `${min} min ${sec} s`;
}

/** "About 4 runs of pnpm test, about 5 min (the last run took 1 min 20 s). The session is not touched." */
export function estimateLine(v: { expectedRuns: number; expectedMs: number | null; lastMs: number | null; command: string }): string {
  const runs = v.expectedRuns === 1 ? 'About 1 run' : `About ${v.expectedRuns} runs`;
  const time = v.expectedMs !== null && v.lastMs !== null ? `, about ${durationWords(v.expectedMs, true)} (the last run took ${durationWords(v.lastMs)})` : '';
  return `${runs} of ${v.command}${time}. The session is not touched.`;
}

/** The running line: "Finding the turn: run 2 of about 4, after turn 6". */
export function runningLine(v: { runsDone: number; expectedRuns: number; runningPoint: number | null; points: readonly TurnPoint[] }): string {
  const run = v.runsDone + 1;
  const about = Math.max(run, v.expectedRuns);
  const point = v.runningPoint === null ? null : v.points[v.runningPoint];
  return `Finding the turn: run ${run} of about ${about}${point ? `, ${pointPhrase(point)}` : ''}`;
}

/** "Could not run at turn 3: setup failed (exit 1)". */
export function couldNotRunLine(p: Pick<TurnPoint, 'kind' | 'turnIndex'>, reason: string | null): string {
  const where = p.kind === 'base' || p.turnIndex === null ? 'at the base' : p.kind === 'user-edit' ? `at your edit before turn ${turnNo(p.turnIndex)}` : `at turn ${turnNo(p.turnIndex)}`;
  return `Could not run ${where}${reason ? `: ${reason}` : ''}`;
}

export function failureWords(t: BaselineProblem | null): string {
  if (!t) return 'The check fails (exit code; no problems ADE recognises)';
  return `${t.path ?? '(no file)'}${t.line ? `:${t.line}` : ''}  ${t.text}`;
}

export interface ResultLine {
  kind: TurnPlacement['kind'];
  text: string;
  /** Indexes into the placements. */
  placements: number[];
  /** The culprit point for `turn` and `user-edit`. */
  pointIndex: number | null;
}

const failures = (n: number) => (n > 1 ? ` (${n} failures)` : '');

function couldNotRunWords(points: readonly TurnPoint[], indexes: readonly number[]): string {
  const turns = [...new Set(indexes.map((i) => points[i]?.turnIndex).filter((t): t is number => t !== null && t !== undefined))].sort((a, b) => a - b);
  const base = indexes.some((i) => points[i]?.kind === 'base');
  const parts: string[] = [];
  if (base) parts.push('the base');
  if (turns.length === 1) parts.push(`turn ${turnNo(turns[0]!)}`);
  else if (turns.length > 1) parts.push(`turns ${turnNo(turns[0]!)} to ${turnNo(turns[turns.length - 1]!)}`);
  return `${parts.join(' and ')} could not run`;
}

/**
 * One line per group of targets: "Began in turn 7 of 12 (2 failures)", "Began in your edit before turn 5",
 * "Failed before the session", "Came and went: fails after turn 4, passes after turn 6", "Not steady: two runs after
 * turn 6 disagree", "Could not be placed: turns 3 to 4 could not run", "Not placed yet". Placed groups come first,
 * in point order.
 */
export function turnResultLines(points: readonly TurnPoint[], probes: ProbeMap, placements: readonly TurnPlacement[], turnCount: number): ResultLine[] {
  const groups = new Map<string, ResultLine>();
  placements.forEach((p, i) => {
    const key = p.kind === 'came-and-went' || p.kind === 'not-steady' ? `${p.kind}:${i}` : p.kind === 'unplaced' ? `unplaced:${p.changes.join(',')}` : `${p.kind}:${p.pointIndex ?? ''}`;
    const g = groups.get(key);
    if (g) g.placements.push(i);
    else groups.set(key, { kind: p.kind, text: '', placements: [i], pointIndex: p.kind === 'turn' || p.kind === 'user-edit' ? p.pointIndex : null });
  });
  const order: Record<TurnPlacement['kind'], number> = { turn: 0, 'user-edit': 0, 'before-session': 1, 'came-and-went': 2, 'not-steady': 3, unplaced: 4, open: 5 };
  const lines = [...groups.values()].sort((a, b) => order[a.kind] - order[b.kind] || (a.pointIndex ?? 0) - (b.pointIndex ?? 0));
  for (const line of lines) {
    const first = placements[line.placements[0]!]!;
    const count = line.placements.length;
    switch (line.kind) {
      case 'turn':
        line.text = `Began in turn ${turnNo(first.turnIndex ?? 0)} of ${turnCount}${failures(count)}`;
        break;
      case 'user-edit':
        line.text = `Began in your edit before turn ${turnNo(first.turnIndex ?? 0)}${failures(count)}`;
        break;
      case 'before-session':
        line.text = `Failed before the session${failures(count)}`;
        break;
      case 'came-and-went': {
        const steps = first.changes.map((i) => {
          const point = points[i];
          const state = presence(probes.get(i), first.target) === 'present' ? 'fails' : 'passes';
          return point ? `${state} ${pointPhrase(point)}` : state;
        });
        line.text = `Came and went: ${steps.join(', ')}`;
        break;
      }
      case 'not-steady': {
        const where = first.changes.map((i) => points[i]).filter((p): p is TurnPoint => !!p).map(pointPhrase);
        line.text = `Not steady: two runs ${where.join(', ')} disagree`;
        break;
      }
      case 'unplaced':
        line.text = `Could not be placed: ${couldNotRunWords(points, first.changes)}`;
        break;
      case 'open':
        line.text = `Not placed yet${failures(count)}`;
        break;
    }
  }
  return lines;
}

// ------------------------------------------------------------------------------------------------ the prompt

export interface TellAgentInput {
  name: string;
  command: string;
  targets: readonly (BaselineProblem | null)[];
  point: Pick<TurnPoint, 'kind' | 'turnIndex'>;
  previous: Pick<TurnPoint, 'kind' | 'turnIndex'>;
  /** The culprit turn's first prompt; empty for a user edit. */
  prompt: string;
}

/**
 * Tell the agent: a drafted message for the composer, never sent from here. It names the check, the failures with file
 * and line, the last point where it passed and the turn that broke it, and asks for a fix that keeps the later turns.
 */
export function turnTellAgentPrompt(input: TellAgentInput): string {
  const out = [`The check "${input.name}" (${input.command}) fails:`];
  for (const t of input.targets.slice(0, TURN_SEARCH_LIMITS.targets)) out.push(`- ${failureWords(t)}`);
  const passed = pointPhrase(input.previous);
  const fails = pointPhrase(input.point);
  out.push('', `It passed ${passed} and fails ${fails}.`);
  if (input.point.kind === 'user-edit') out.push("The change between those points was the user's own edit, not one of your turns.");
  else if (input.prompt.trim()) out.push(`That turn was asked: "${input.prompt.trim()}"`);
  out.push('', 'Fix this without undoing the later turns.');
  return out.join('\n');
}
