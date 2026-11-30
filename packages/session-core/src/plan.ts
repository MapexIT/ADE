import {
  PLAN_LIMITS,
  SCORE_FEW,
  SCORE_OTHER_AREA,
  type AgentId,
  type PlanAttempt,
  type PlanCheckEvidence,
  type PlanCounts,
  type PlanFile,
  type PlanOnTop,
  type PlanOverlap,
  type PlanProblem,
  type PlanTask,
  type PlanTaskState,
  type PlanTaskView,
  type ScoreCell,
  type SessionState,
} from '@ade/contracts';
import { fenceMessage, fencePath, inFence } from './fence.ts';
import { areaOf } from './scorecard.ts';

/**
 * PL-08 Plan: pure rules for a plan of tasks. Validation, waves, the state of each task from its sessions, the
 * overlap forecast, the prompt a task starts with and its "done when" evidence. No I/O: the host reads the file,
 * Git and the event store and passes plain values in, so every rule is unit tested on both case rules.
 */

// ------------------------------------------------------------------------------------------- validation and waves

/**
 * The mistakes that block Save, each naming its task: a duplicate id, a prerequisite that is not in the plan, a task
 * that comes after itself, and cycles ("T1 → T2 → T1").
 */
export function validatePlan(plan: Pick<PlanFile, 'tasks'>): PlanProblem[] {
  const problems: PlanProblem[] = [];
  const seen = new Set<string>();
  for (const t of plan.tasks) {
    if (seen.has(t.id)) problems.push({ taskId: t.id, message: `Two tasks are called ${t.id}. Give each task its own id.` });
    seen.add(t.id);
  }
  for (const t of plan.tasks) {
    for (const p of t.after) {
      if (p === t.id) problems.push({ taskId: t.id, message: `${t.id} comes after itself. Remove ${t.id} from its own "After".` });
      else if (!seen.has(p)) problems.push({ taskId: t.id, message: `${t.id} comes after ${p}, which is not in this plan.` });
    }
  }
  for (const cycle of findCycles(plan.tasks)) {
    problems.push({ taskId: cycle[0]!, message: `These tasks wait for each other, so none can start: ${[...cycle, cycle[0]].join(' → ')}.` });
  }
  return problems;
}

/** Every cycle of prerequisites once, each starting at its first task in file order. Self-references are left out. */
export function findCycles(tasks: readonly Pick<PlanTask, 'id' | 'after'>[]): string[][] {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const order = new Map(tasks.map((t, i) => [t.id, i]));
  const colour = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];
  const cycles: string[][] = [];
  const keys = new Set<string>();
  const visit = (id: string) => {
    colour.set(id, 1);
    stack.push(id);
    for (const next of byId.get(id)?.after ?? []) {
      if (next === id || !byId.has(next)) continue;
      const c = colour.get(next) ?? 0;
      if (c === 0) visit(next);
      else if (c === 1) {
        // The prerequisite chain runs backwards (a task waits for the ones in `after`); show it in waiting order.
        const loop = stack.slice(stack.indexOf(next)).reverse();
        const start = loop.reduce((best, x, i) => ((order.get(x) ?? 0) < (order.get(loop[best]!) ?? 0) ? i : best), 0);
        const rotated = [...loop.slice(start), ...loop.slice(0, start)];
        const key = [...rotated].sort().join('\u0000');
        if (!keys.has(key)) {
          keys.add(key);
          cycles.push(rotated);
        }
      }
    }
    stack.pop();
    colour.set(id, 2);
  };
  for (const t of tasks) if ((colour.get(t.id) ?? 0) === 0) visit(t.id);
  return cycles;
}

/**
 * Wave 1 holds tasks with no prerequisites; a task sits one wave after its latest prerequisite. Tasks in a cycle,
 * after an unknown task, or after one of those get 0 (no wave). Duplicate ids keep the first task's wave.
 */
export function planWaves(tasks: readonly Pick<PlanTask, 'id' | 'after'>[]): Map<string, number> {
  const byId = new Map<string, Pick<PlanTask, 'id' | 'after'>>();
  for (const t of tasks) if (!byId.has(t.id)) byId.set(t.id, t);
  const waves = new Map<string, number>();
  const visiting = new Set<string>();
  const wave = (id: string): number => {
    const known = waves.get(id);
    if (known !== undefined) return known;
    const t = byId.get(id);
    if (!t || visiting.has(id)) return 0;
    visiting.add(id);
    let w = 1;
    for (const p of t.after) {
      const pw = p === id ? 0 : wave(p);
      if (pw === 0) {
        w = 0;
        break;
      }
      w = Math.max(w, pw + 1);
    }
    visiting.delete(id);
    waves.set(id, w);
    return w;
  };
  for (const id of byId.keys()) wave(id);
  // A task met again while its cycle was still open may have been given a wave from the half-finished walk.
  for (const cycle of findCycles([...byId.values()])) for (const id of cycle) waves.set(id, 0);
  let changed = true;
  while (changed) {
    changed = false;
    for (const t of byId.values()) {
      if (waves.get(t.id) !== 0 && t.after.some((p) => (waves.get(p) ?? 0) === 0)) {
        waves.set(t.id, 0);
        changed = true;
      }
    }
  }
  return waves;
}

// ------------------------------------------------------------------------------------------- task state

/** What one session says about its task; a discarded session says nothing (the task is free again). */
export function attemptState(state: SessionState): PlanTaskState | null {
  switch (state) {
    case 'queued':
      return 'queued';
    case 'starting':
    case 'working':
      return 'working';
    case 'waiting-on-user':
    case 'interrupted':
      return 'needs-you';
    case 'ready':
      return 'to-review';
    case 'landed':
      return 'landed';
    case 'discarded':
      return null;
  }
}

export interface AttemptInput extends PlanAttempt {
  /** The session's last end-of-turn checkpoint, for "Start on top of". */
  checkpoint: string | null;
}

/** The attempt that speaks for the task: a landed one, else the newest one not discarded. */
export function currentAttempt<T extends Pick<PlanAttempt, 'state' | 'createdAt'>>(attempts: readonly T[]): T | null {
  const landed = attempts.find((a) => a.state === 'landed');
  if (landed) return landed;
  const live = attempts.filter((a) => a.state !== 'discarded');
  return live.reduce<T | null>((best, a) => (!best || a.createdAt >= best.createdAt ? a : best), null);
}

/** A task's state from its own attempts and whether every prerequisite has landed. */
export function taskState(task: Pick<PlanTask, 'done'>, attempts: readonly Pick<PlanAttempt, 'state' | 'createdAt'>[], prerequisitesLanded: boolean): PlanTaskState {
  if (task.done || attempts.some((a) => a.state === 'landed')) return 'landed';
  const current = currentAttempt(attempts);
  const state = current ? attemptState(current.state) : null;
  if (state) return state;
  return prerequisitesLanded ? 'ready' : 'blocked';
}

export interface PlanStateRow {
  task: PlanTask;
  wave: number;
  state: PlanTaskState;
  blockedBy: string[];
  attempts: AttemptInput[];
  onTop: PlanOnTop | null;
  landAfter: string | null;
}

/**
 * States for every task, in wave order so prerequisites are decided first. `attempts` maps a task id to its
 * sessions. A task without a wave (an error) is Blocked until its attempts say otherwise.
 */
export function planStates(plan: Pick<PlanFile, 'tasks'>, attempts: ReadonlyMap<string, readonly AttemptInput[]>): PlanStateRow[] {
  const waves = planWaves(plan.tasks);
  const rows = new Map<string, PlanStateRow>();
  const ordered = plan.tasks
    .map((task, index) => ({ task, index, wave: waves.get(task.id) ?? 0 }))
    .sort((a, b) => (a.wave || Infinity) - (b.wave || Infinity) || a.index - b.index);
  for (const { task, wave } of ordered) {
    if (rows.has(task.id)) continue;
    const mine = [...(attempts.get(task.id) ?? [])].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const blockedBy = task.after.filter((p) => rows.get(p)?.state !== 'landed');
    const state = taskState(task, mine, wave > 0 && blockedBy.length === 0);
    rows.set(task.id, { task, wave, state, blockedBy, attempts: mine, onTop: null, landAfter: null });
  }
  for (const row of rows.values()) {
    // "Start on top of T1's result": blocked by exactly one prerequisite that has finished but not landed.
    if (row.state === 'blocked' && row.wave > 0 && row.blockedBy.length === 1) {
      const pre = rows.get(row.blockedBy[0]!);
      const result = pre?.state === 'to-review' ? currentAttempt(pre.attempts) : null;
      if (pre && result?.checkpoint) row.onTop = { taskId: pre.task.id, sessionId: result.sessionId, checkpoint: result.checkpoint };
    }
    const current = currentAttempt(row.attempts);
    if (current?.onTopOf && row.state !== 'landed' && rows.get(current.onTopOf.taskId)?.state !== 'landed') row.landAfter = current.onTopOf.taskId;
  }
  return plan.tasks.flatMap((t) => (rows.get(t.id)?.task === t ? [rows.get(t.id)!] : []));
}

export function planCounts(states: readonly PlanTaskState[]): PlanCounts {
  const n = (s: PlanTaskState) => states.filter((x) => x === s).length;
  return {
    total: states.length,
    landed: n('landed'),
    working: n('working'),
    needsYou: n('needs-you'),
    toReview: n('to-review'),
    queued: n('queued'),
    ready: n('ready'),
    blocked: n('blocked'),
  };
}

/**
 * The wave that a finished wave opens: the first wave with a task not landed, when it is not wave 1 and one of its
 * tasks is Ready. Null otherwise. The host notifies once per plan and wave.
 */
export function openedWave(rows: readonly Pick<PlanTaskView, 'wave' | 'state'>[]): number | null {
  const pending = rows.filter((r) => r.wave > 0 && r.state !== 'landed');
  if (!pending.length) return null;
  const next = Math.min(...pending.map((r) => r.wave));
  if (next < 2) return null;
  return pending.some((r) => r.wave === next && r.state === 'ready') ? next : null;
}

// ------------------------------------------------------------------------------------------- overlap forecast

/** The literal folder (or file) before a pattern's first wildcard; '' when it starts with one. */
export function patternPrefix(glob: string): string {
  const g = fencePath(glob.trim());
  const at = g.search(/[*?]/);
  if (at === -1) return g;
  const head = g.slice(0, at);
  return head.includes('/') ? head.slice(0, head.lastIndexOf('/')) : '';
}

/** The tracked files a task's patterns match. Only files under a pattern's literal prefix are tested. */
export function matchedFiles(globs: readonly string[], files: readonly string[], caseInsensitive: boolean): string[] {
  if (!globs.length) return [];
  const prefixes = globs.map((g) => {
    const p = patternPrefix(g);
    return caseInsensitive ? p.toLowerCase() : p;
  });
  const out: string[] = [];
  for (const file of files) {
    const f = caseInsensitive ? file.toLowerCase() : file;
    if (!prefixes.some((p) => p === '' || f === p || f.startsWith(`${p}/`))) continue;
    if (inFence(file, globs, caseInsensitive)) out.push(file);
  }
  return out;
}

/**
 * The collision forecast: for each pair of tasks in the same wave, neither landed, the tracked files both tasks'
 * paths match. A task without paths has no forecast. Returned per task, most shared files first.
 */
export function forecastOverlaps(
  rows: readonly Pick<PlanStateRow, 'task' | 'wave' | 'state'>[],
  files: readonly string[],
  caseInsensitive: boolean,
): Map<string, PlanOverlap[]> {
  const byWave = new Map<number, Pick<PlanStateRow, 'task' | 'wave' | 'state'>[]>();
  for (const r of rows) {
    if (r.wave === 0 || r.state === 'landed' || !r.task.paths.length) continue;
    byWave.set(r.wave, [...(byWave.get(r.wave) ?? []), r]);
  }
  const out = new Map<string, PlanOverlap[]>();
  for (const group of byWave.values()) {
    if (group.length < 2) continue;
    const matched = new Map(group.map((r) => [r.task.id, new Set(matchedFiles(r.task.paths, files, caseInsensitive))]));
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) {
        const a = group[i]!.task.id;
        const b = group[j]!.task.id;
        const mine = matched.get(a)!;
        const shared = [...matched.get(b)!].filter((f) => mine.has(f));
        if (!shared.length) continue;
        const examples = shared.slice(0, PLAN_LIMITS.examples);
        out.set(a, [...(out.get(a) ?? []), { taskId: b, files: shared.length, examples }]);
        out.set(b, [...(out.get(b) ?? []), { taskId: a, files: shared.length, examples }]);
      }
    }
  }
  for (const [id, list] of out) out.set(id, list.sort((x, y) => y.files - x.files || x.taskId.localeCompare(y.taskId)));
  return out;
}

// ------------------------------------------------------------------------------------------- prompt

/** One line of free text: line breaks become spaces, so no line of it is read as an instruction of its own. */
const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

/**
 * The prompt Start task offers (editable before sending): the brief in the user's own words first, then which task
 * of which plan this is, the paths it may change, and the checks that show it is done. Every line ADE adds starts
 * with a capital letter and says what it is.
 */
export function buildTaskPrompt(plan: Pick<PlanFile, 'title' | 'goal'>, task: PlanTask, opts: { onTopOf?: string | null } = {}): string {
  const lines: string[] = [];
  const brief = task.brief.trim();
  if (brief) lines.push(brief, '');
  lines.push(`This is task ${task.id} of the plan "${oneLine(plan.title)}": ${oneLine(task.title)}.`);
  const goal = oneLine(plan.goal);
  if (goal) lines.push(`Plan goal: ${goal}`);
  if (task.paths.length) lines.push(fenceMessage(task.paths));
  if (task.doneWhen.checks.length) lines.push(`It is done when these checks pass: ${task.doneWhen.checks.join(', ')}.`);
  const notes = oneLine(task.doneWhen.notes ?? '');
  if (notes) lines.push(`Also done when: ${notes}`);
  if (opts.onTopOf) lines.push(`This work starts from the result of task ${opts.onTopOf}, which has not landed yet.`);
  return lines.join('\n');
}

// ------------------------------------------------------------------------------------------- evidence

export interface CheckRun {
  /** The `run.finished` event's sequence number. */
  seq: number;
  exitCode: number | null;
  at: string | null;
  /** The run configuration name the run belongs to, when known. */
  name: string | null;
}

/**
 * Each named check from the session's runs: Not run, Fails (latest run failed), Out of date (the latest run is older
 * than the last change) or Passes. A name that is not a run configuration of the workspace is "not found" and never
 * counts as passed. Names compare without case.
 */
export function checkEvidence(names: readonly string[], available: readonly string[], runs: readonly CheckRun[], lastChangeSeq: number | null): PlanCheckEvidence[] {
  const known = new Set(available.map((n) => n.toLowerCase()));
  return names.map((name) => {
    if (!known.has(name.toLowerCase())) return { name, status: 'not-found', exitCode: null, at: null };
    const latest = runs.filter((r) => r.name?.toLowerCase() === name.toLowerCase()).reduce<CheckRun | null>((a, r) => (!a || r.seq > a.seq ? r : a), null);
    if (!latest) return { name, status: 'not-run', exitCode: null, at: null };
    if (latest.exitCode !== 0) return { name, status: 'fails', exitCode: latest.exitCode, at: latest.at };
    if (lastChangeSeq !== null && latest.seq < lastChangeSeq) return { name, status: 'out-of-date', exitCode: 0, at: latest.at };
    return { name, status: 'passes', exitCode: 0, at: latest.at };
  });
}

/** "Evidence complete": at least one check is named and every one passed after the last change. */
export const evidenceComplete = (checks: readonly Pick<PlanCheckEvidence, 'status'>[]) => checks.length > 0 && checks.every((c) => c.status === 'passes');

// ------------------------------------------------------------------------------------------- agent hint

/** The Scorecard area a task works in, from its first pattern; null without paths. */
export function taskArea(paths: readonly string[]): string | null {
  const first = paths[0];
  if (!first) return null;
  const prefix = patternPrefix(first);
  if (!prefix) return null;
  const isFile = !/[*?]/.test(first) && /\.[A-Za-z]\w*$/.test(prefix.split('/').at(-1) ?? '');
  return areaOf(isFile ? prefix : `${prefix}/x`);
}

/**
 * "Codex: 7 of 8 landed in packages/git", for each agent with at least five ended sessions in the area. Facts, never
 * a ranking: the order is the order of `agents`.
 */
export function agentHints(area: string | null, cells: readonly ScoreCell[], agents: readonly AgentId[], label: (id: AgentId) => string): { agentId: AgentId; text: string }[] {
  if (!area || area === SCORE_OTHER_AREA) return [];
  return agents.flatMap((agentId) => {
    const cell = cells.find((c) => c.agentId === agentId && c.area === area);
    if (!cell || cell.landed.of < SCORE_FEW) return [];
    return [{ agentId, text: `${label(agentId)}: ${cell.landed.n} of ${cell.landed.of} landed in ${area}` }];
  });
}

// ------------------------------------------------------------------------------------------- drafts

/** The YAML of an agent's reply: its first ```yaml (or ```yml, or plain ```) block, else the whole reply. */
export function fencedYaml(reply: string): string {
  const tagged = /```[ \t]*ya?ml[^\n]*\n([\s\S]*?)```/i.exec(reply);
  if (tagged) return tagged[1]!;
  const plain = /```[ \t]*\n([\s\S]*?)```/.exec(reply);
  return plain ? plain[1]! : reply;
}
