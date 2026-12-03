import {
  AGENT_LABELS,
  BENCH_FEW_TASKS,
  BENCH_LIMITS,
  type BenchAttempt,
  type BenchCloseness,
  type BenchConfig,
  type BenchRun,
  type BenchScore,
  type MessageOrigin,
  type PromptBlock,
  type SessionEvent,
} from '@ade/contracts';
import { fencePath, inFence } from './fence.ts';
import { STANDING_NOTES_HEADING } from './lessons.ts';
import { isTestPath } from './receipt.ts';
import { costText, NOT_REPORTED, tokensShort } from './usage.ts';

/**
 * HI-16 Bench. Pure and agent-neutral: reads unified diffs into added lines, measures how close an attempt came to
 * what landed, picks the held-out tests, spots commands that looked at later history, and puts every cell of the
 * matrix into words. Nothing here ranks configurations or names a winner.
 */

// ------------------------------------------------------------------------------------------------ prompts

/** Origins of prompts the user typed (not ones ADE sent for them: fences, loop redirects, fresh starts, resumes). */
const USER_ORIGINS = new Set<MessageOrigin | undefined>([undefined, 'composer', 'interrupt', 'review-comment', 'reject-note', 'after-undo']);

/** A prompt without the ED-05 standing notes ADE appended (the bench decides about lessons itself). */
export function withoutStandingNotes(content: readonly PromptBlock[]): PromptBlock[] {
  return content.filter((b) => !(b.type === 'text' && b.text.trimStart().startsWith(STANDING_NOTES_HEADING)));
}

/** The first prompt and the user's later prompts, in order, from a session's events. */
export function taskPrompts(events: readonly SessionEvent[]): { first: PromptBlock[] | null; followUps: PromptBlock[][] } {
  const messages = events.filter((e): e is Extract<SessionEvent, { type: 'user.message' }> => e.type === 'user.message');
  const first = messages[0] ? withoutStandingNotes(messages[0].content) : null;
  const followUps = messages
    .slice(1)
    .filter((m) => USER_ORIGINS.has(m.origin))
    .map((m) => withoutStandingNotes(m.content))
    .filter((c) => c.length > 0);
  return { first: first && first.length ? first : null, followUps };
}

/** Files a prompt attached (embedded resources). */
export const attachmentCount = (content: readonly PromptBlock[]) => content.filter((b) => b.type === 'resource').length;

// ------------------------------------------------------------------------------------------------ diffs

export interface PatchFile {
  path: string;
  status: 'added' | 'modified' | 'deleted';
  added: number;
  removed: number;
  /** Added lines with all whitespace removed (blank lines left out). */
  lines: string[];
}

const unquote = (p: string) => p.replace(/^"/, '').replace(/"$/, '');

/** The files of a unified diff (`git diff` output) with their added lines. */
export function parseBenchPatch(patch: string): PatchFile[] {
  const out: PatchFile[] = [];
  let cur: PatchFile | null = null;
  let inHunk = false;
  let oldPath: string | null = null;
  for (const line of patch.split(/\r?\n/)) {
    if (line.startsWith('diff --git ')) {
      cur = null;
      inHunk = false;
      oldPath = null;
      const m = /^diff --git "?a\/(.+?)"? "?b\/(.+?)"?$/.exec(line);
      if (m) {
        cur = { path: unquote(m[2]!), status: 'modified', added: 0, removed: 0, lines: [] };
        out.push(cur);
      }
      continue;
    }
    if (!cur) continue;
    if (!inHunk) {
      if (line.startsWith('new file mode')) cur.status = 'added';
      else if (line.startsWith('deleted file mode')) cur.status = 'deleted';
      else if (line.startsWith('--- ')) oldPath = line.slice(4).trim();
      else if (line.startsWith('+++ ')) {
        const target = line.slice(4).trim();
        if (target === '/dev/null') cur.status = 'deleted';
        else cur.path = unquote(target).replace(/^b\//, '');
        if (oldPath === '/dev/null') cur.status = 'added';
      } else if (line.startsWith('@@')) inHunk = true;
      continue;
    }
    if (line.startsWith('@@')) continue;
    if (line.startsWith('+')) {
      cur.added++;
      const t = line.slice(1).replace(/\s+/g, '');
      if (t) cur.lines.push(t);
    } else if (line.startsWith('-')) cur.removed++;
  }
  return out;
}

const keyOf = (path: string, caseInsensitive: boolean) => (caseInsensitive ? fencePath(path).toLowerCase() : fencePath(path));

/**
 * How close the attempt came to what landed: files in both, only in the landed patch, only in the attempt, and how
 * many of the landed added lines (whitespace ignored) the attempt also added in the same file.
 */
export function closeness(landed: readonly PatchFile[], attempt: readonly PatchFile[], caseInsensitive: boolean): BenchCloseness {
  const mine = new Map(attempt.map((f) => [keyOf(f.path, caseInsensitive), f]));
  const theirs = new Set(landed.map((f) => keyOf(f.path, caseInsensitive)));
  const both: string[] = [];
  const onlyLanded: string[] = [];
  let landedAdded = 0;
  let matched = 0;
  for (const f of landed) {
    landedAdded += f.lines.length;
    const other = mine.get(keyOf(f.path, caseInsensitive));
    if (!other) {
      onlyLanded.push(fencePath(f.path));
      continue;
    }
    both.push(fencePath(f.path));
    const pool = new Map<string, number>();
    for (const l of other.lines) pool.set(l, (pool.get(l) ?? 0) + 1);
    for (const l of f.lines) {
      const n = pool.get(l) ?? 0;
      if (n > 0) {
        matched++;
        pool.set(l, n - 1);
      }
    }
  }
  const onlyAttempt = attempt.filter((f) => !theirs.has(keyOf(f.path, caseInsensitive))).map((f) => fencePath(f.path));
  return { both, onlyLanded, onlyAttempt, landedAdded, matched };
}

/** "12 of 20 landed lines (60%)", or a sentence when nothing was added. */
export function closenessText(c: Pick<BenchCloseness, 'landedAdded' | 'matched'>): string {
  if (!c.landedAdded) return 'The landed patch added no lines';
  return `${c.matched} of ${c.landedAdded} landed lines (${Math.round((c.matched / c.landedAdded) * 100)}%)`;
}

/** The test files the landed patch added or changed: the held-out tests. */
export function heldOutFiles(landed: readonly Pick<PatchFile, 'path' | 'status'>[]): string[] {
  return landed.filter((f) => f.status !== 'deleted' && isTestPath(f.path)).map((f) => fencePath(f.path));
}

/** The first held-out file the attempt changed itself, which keeps the held-out tests from being applied. */
export function heldOutClash(heldOut: readonly string[], attemptChanged: readonly string[], caseInsensitive: boolean): string | null {
  const changed = new Set(attemptChanged.map((p) => keyOf(p, caseInsensitive)));
  return heldOut.find((p) => changed.has(keyOf(p, caseInsensitive))) ?? null;
}

/** Changed files outside the landed paths, using the CN-10 fence rules with the landed paths as the fence. */
export function outsideLanded(changed: readonly string[], landedPaths: readonly string[], caseInsensitive: boolean): string[] {
  if (!landedPaths.length) return [];
  // Each landed path is a literal: glob characters in a file name must not widen the fence.
  const literal = landedPaths.map((p) => fencePath(p).replace(/[*?]/g, '?'));
  const out: string[] = [];
  for (const raw of changed) {
    const p = fencePath(raw);
    if (!p || out.includes(p)) continue;
    const exact = landedPaths.some((l) => keyOf(l, caseInsensitive) === keyOf(p, caseInsensitive));
    if (!exact && !inFence(p, literal, caseInsensitive)) out.push(p);
  }
  return out;
}

// ------------------------------------------------------------------------------------------------ later history

export interface LaterHistory {
  /** Commits that are not in the task's base (the repository moved on), full ids. */
  laterShas: readonly string[];
  /** Branches of other sessions (`agent/...`). */
  branches: readonly string[];
  /** The attempt's own branch, which it may name freely. */
  ownBranch?: string | null;
}

const ALL_HISTORY = /\bgit\b[^\n|;&]*\s(?:log|rev-list|shortlog|show-branch|reflog|for-each-ref|branch)\b[^\n|;&]*\s--(?:all|branches|remotes|glob)\b/;
const BRANCH_LIST = /\bgit\b[^\n|;&]*\sbranch\b[^\n|;&]*\s(?:-a|-r|--all|--list)\b/;
const HEX = /\b[0-9a-f]{7,40}\b/gi;

/**
 * What in an attempt's commands and reads named later history: a log over every ref, ADE's own refs, another
 * session's branch, or a commit made after the task's base. Each hit is a short phrase, without repeats.
 */
export function laterHistoryHits(texts: readonly string[], h: LaterHistory): string[] {
  const hits: string[] = [];
  const add = (s: string) => {
    if (!hits.includes(s)) hits.push(s);
  };
  const later = h.laterShas.map((s) => s.toLowerCase());
  const branches = h.branches.filter((b) => b && b !== h.ownBranch);
  for (const raw of texts) {
    const text = raw.slice(0, 20_000);
    const all = ALL_HISTORY.exec(text) ?? BRANCH_LIST.exec(text);
    if (all) add(all[0].trim().replace(/\s+/g, ' ').slice(0, 80));
    if (/refs\/ade\//.test(text)) add('refs/ade/');
    for (const b of branches) if (text.includes(b)) add(b);
    for (const m of text.matchAll(HEX)) {
      const word = m[0].toLowerCase();
      // Hex words that are also plain numbers are too common to mean a commit.
      if (/^\d+$/.test(word)) continue;
      const sha = later.find((s) => s.startsWith(word));
      if (sha) add(`commit ${sha.slice(0, 7)}`);
    }
  }
  return hits.slice(0, 10);
}

/** The texts of an attempt's commands and reads: tool call titles and locations, commands ADE ran, permission requests. */
export function commandTexts(events: readonly SessionEvent[]): string[] {
  const out: string[] = [];
  for (const e of events) {
    if (e.type === 'tool.call') {
      out.push(e.title, ...e.locations);
    } else if (e.type === 'tool.update') {
      if (e.title) out.push(e.title);
      if (e.locations) out.push(...e.locations);
    } else if (e.type === 'command.started') out.push(e.command);
    else if (e.type === 'permission.requested') out.push(e.title, ...(e.detail ? [e.detail] : []));
  }
  return out;
}

export const LATER_HISTORY_EVENTS = ['tool.call', 'tool.update', 'command.started', 'permission.requested'] as const satisfies readonly SessionEvent['type'][];

// ------------------------------------------------------------------------------------------------ plan and totals

/** Sessions a bench starts: tasks × the sum of each configuration's repeats. */
export function plannedAttempts(tasks: number, configs: readonly Pick<BenchConfig, 'repeats'>[]): number {
  return tasks * configs.reduce((n, c) => n + c.repeats, 0);
}

/** A total over values some of which were not reported: "Not reported", "at least $0.40" or "$0.40". */
export function totalFigure(values: readonly (number | null)[], format: (n: number) => string): string {
  const known = values.filter((v): v is number => v !== null);
  if (!values.length || !known.length) return NOT_REPORTED;
  const sum = known.reduce((a, b) => a + b, 0);
  return known.length < values.length ? `at least ${format(sum)}` : format(sum);
}

export const costTotal = (values: readonly (number | null)[]) => totalFigure(values, costText);
export const tokenTotal = (values: readonly (number | null)[]) => totalFigure(values, tokensShort);

/** A duration in words: "45 s", "12 min", "1 h 5 min". */
export function durationText(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}

/** The start confirmation's sentence. */
export function planSentence(n: number, cap: number, originals: { workingMs: number; costUsd: number | null }[]): string {
  const time = durationText(originals.reduce((a, o) => a + o.workingMs, 0));
  const cost = costTotal(originals.map((o) => o.costUsd));
  const costWords = cost === NOT_REPORTED ? 'cost not reported' : `${cost} reported cost`;
  return `Starts ${n} ${n === 1 ? 'session' : 'sessions'}, at most ${cap} at once. The original ${originals.length === 1 ? 'session' : 'sessions'} took ${time} working, ${costWords}.`;
}

export function overLimit(n: number): string | null {
  return n > BENCH_LIMITS.attempts ? `A bench starts at most ${BENCH_LIMITS.attempts} sessions; this would start ${n}. Choose fewer tasks, configurations or repeats.` : null;
}

// ------------------------------------------------------------------------------------------------ cells

export function configLabel(c: Pick<BenchConfig, 'agentId' | 'modelId' | 'modeId' | 'lessons'>): string {
  const parts = [AGENT_LABELS[c.agentId], c.modelId ?? 'default model'];
  if (c.modeId) parts.push(`${c.modeId} mode`);
  parts.push(c.lessons ? 'lessons on' : 'lessons off');
  return parts.join(' · ');
}

const DONE = new Set<BenchAttempt['status']>(['scored', 'stopped', 'failed', 'interrupted', 'cancelled']);
export const attemptDone = (a: Pick<BenchAttempt, 'status'>) => DONE.has(a.status);

/** One attempt's outcome in words: what the checks said, or why there is no score. */
export function attemptOutcome(a: Pick<BenchAttempt, 'status' | 'note' | 'score'>): string {
  if (a.status === 'queued') return 'Waiting for a slot';
  if (a.status === 'running') return 'Running';
  if (a.status === 'scoring') return 'Scoring';
  if (a.status === 'interrupted') return 'Interrupted';
  if (a.status === 'cancelled') return 'Cancelled';
  if (!a.score) return a.note ?? 'Could not run';
  const checks = a.score.checks;
  if (!checks.length) return a.status === 'stopped' ? (a.note ?? 'Stopped') : 'No checks chosen';
  if (checks.some((c) => c.status === 'fails')) return 'Fails checks';
  if (checks.some((c) => c.status === 'could-not-run')) return 'Checks could not run';
  return 'Passes checks';
}

/** The held-out tests in words: "Held-out tests: pass", "fail (3)", "could not apply (the attempt changed x)". */
export function heldOutText(h: BenchScore['heldOut']): string {
  switch (h.status) {
    case 'none':
      return 'No held-out tests (the landed patch changed no test files)';
    case 'pass':
      return 'Held-out tests: pass';
    case 'fail':
      return `Held-out tests: fail (${h.failed})`;
    case 'could-not-apply':
      return `Held-out tests: could not apply (the attempt changed ${h.clash ?? 'a held-out file'})`;
    case 'could-not-run':
      return 'Held-out tests: could not run';
  }
}

/** How often each outcome happened over a cell's attempts, most frequent first: [["Passes checks", 2], ...]. */
export function outcomeCounts(attempts: readonly Pick<BenchAttempt, 'status' | 'note' | 'score'>[]): [string, number][] {
  const counts = new Map<string, number>();
  for (const a of attempts) {
    const o = attemptOutcome(a);
    counts.set(o, (counts.get(o) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1]);
}

/**
 * One cell (a task with one configuration) in words: "Passes checks · held-out 4 of 4 · 2 of 3 runs". The held-out
 * part counts the attempts whose held-out tests passed out of those that had held-out tests.
 */
export function cellSentence(attempts: readonly Pick<BenchAttempt, 'status' | 'note' | 'score' | 'laterHistory'>[]): string {
  if (!attempts.length) return 'Not started';
  const done = attempts.filter(attemptDone);
  if (done.length < attempts.length) {
    const live = attempts.find((a) => !attemptDone(a))!;
    return attempts.length > 1 ? `${attemptOutcome(live)} · ${done.length} of ${attempts.length} runs done` : attemptOutcome(live);
  }
  const counts = outcomeCounts(done);
  const [top, n] = counts[0]!;
  const parts = [top];
  const withHeldOut = done.filter((a) => a.score && a.score.heldOut.status !== 'none');
  if (withHeldOut.length) {
    const passed = withHeldOut.filter((a) => a.score!.heldOut.status === 'pass').length;
    parts.push(`held-out ${passed} of ${withHeldOut.length}`);
  }
  if (attempts.length > 1) parts.push(`${n} of ${attempts.length} runs`);
  if (done.some((a) => a.laterHistory.length)) parts.push('looked at later history');
  return parts.join(' · ');
}

/** The share of held-out passes in a cell, 0 to 1, for the cell's violet bar; null without held-out tests. */
export function heldOutShare(attempts: readonly Pick<BenchAttempt, 'score'>[]): number | null {
  const withHeldOut = attempts.filter((a) => a.score && a.score.heldOut.status !== 'none');
  if (!withHeldOut.length) return null;
  return withHeldOut.filter((a) => a.score!.heldOut.status === 'pass').length / withHeldOut.length;
}

/** The live summary above the matrix. */
export function runSummary(run: Pick<BenchRun, 'tasks' | 'attempts' | 'status' | 'note'>): string {
  const done = run.attempts.filter(attemptDone).length;
  const running = run.attempts.filter((a) => a.status === 'running' || a.status === 'scoring').length;
  const queued = run.attempts.filter((a) => a.status === 'queued').length;
  const head =
    run.status === 'running'
      ? `${done} of ${run.attempts.length} attempts done, ${running} running, ${queued} waiting.`
      : run.status === 'interrupted'
        ? `Interrupted: ${done} of ${run.attempts.length} attempts done. Run again resumes the rest.`
        : `${done} of ${run.attempts.length} attempts done.`;
  const few = run.tasks.length < BENCH_FEW_TASKS ? ' Few tasks: read these as anecdotes.' : '';
  const note = run.note ? ` ${run.note}` : '';
  return `${head}${note}${few}`;
}

/** The matrix as Markdown, for "Copy as Markdown". */
export function benchMarkdown(run: Pick<BenchRun, 'title' | 'tasks' | 'configs' | 'attempts' | 'createdAt'>): string {
  const esc = (s: string) => s.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
  const lines = [`## ${esc(run.title)}`, '', `Started ${run.createdAt.slice(0, 10)}. Configurations are not ranked.`, ''];
  lines.push(`| Task | ${run.configs.map((c) => esc(configLabel(c))).join(' | ')} |`);
  lines.push(`| --- | ${run.configs.map(() => '---').join(' | ')} |`);
  for (const t of run.tasks) {
    const cells = run.configs.map((c) => esc(cellSentence(run.attempts.filter((a) => a.taskId === t.sessionId && a.configKey === c.key))));
    lines.push(`| ${esc(t.title)} | ${cells.join(' | ')} |`);
  }
  if (run.tasks.length < BENCH_FEW_TASKS) lines.push('', 'Few tasks: read these as anecdotes.');
  return lines.join('\n');
}
