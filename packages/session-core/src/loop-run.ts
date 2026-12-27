import { redactSecrets, type AgentId, type LoopAgent, type LoopMetric, type LoopNote, type LoopReason, type LoopRecipe, type LoopRound, type LoopRun, type LoopStep, type LoopStepResult } from '@ade/contracts';
import { AGENT_LABELS, LOOP_LIMITS } from '@ade/contracts';

/**
 * PL-22, PL-23: the rules of a loop, pure. What an agent is told, how its answer and a check's output are read, whether
 * a round made progress, when a loop is done, paused or worth a lesson. The host only runs what is decided here.
 */

export type AgentLoopStep = Extract<LoopStep, { kind: 'work' | 'review' }>;
export type CheckLoopStep = Extract<LoopStep, { kind: 'check' }>;
export const isAgentStep = (s: LoopStep): s is AgentLoopStep => s.kind === 'work' || s.kind === 'review';

/** Test files by the usual names; the default protection where a check decides. */
export const TEST_FILES = ['**/*.test.*', '**/*.spec.*', '**/__tests__', '**/test', '**/tests'] as const;

// ------------------------------------------------------------------------------------------------- recipe

/** What is wrong with a recipe, in words for the user; none means it can start. */
export function recipeProblems(r: LoopRecipe): string[] {
  const out: string[] = [];
  const ids = new Set(r.steps.map((s) => s.id));
  if (ids.size !== r.steps.length) out.push('Two steps have the same id.');
  if (!r.steps.some((s) => s.kind === 'work')) out.push('Add an agent that does the work.');
  const first = r.steps.findIndex((s) => s.kind === 'work');
  if (first > 0) out.push(`"${r.steps[0]!.name}" comes before any work. Put a working agent first.`);
  const metrics = r.steps.filter((s) => s.kind === 'check' && s.metric);
  if (metrics.length > 1) out.push('Only one check can measure a number.');
  if (r.keep === 'better' && !metrics.length) out.push('Keeping only better rounds needs a check that measures a number.');
  for (const s of r.steps) {
    if (s.kind === 'check' && s.metric?.pattern) {
      try {
        new RegExp(s.metric.pattern);
      } catch {
        out.push(`The pattern of "${s.name}" is not a valid regular expression.`);
      }
    }
    if (s.kind === 'check' && !s.command[0]?.trim()) out.push(`"${s.name}" has no command.`);
    const shell = s.kind === 'check' ? shellWord(s.command) : null;
    if (shell) out.push(`"${s.name}" has "${shell}", which only a shell understands, and ADE runs commands without one. Add a second check, or put it in a script.`);
    if (s.kind === 'backlog' && (/^([\\/]|[A-Za-z]:)/.test(s.path) || s.path.split(/[\\/]/).includes('..'))) out.push(`The backlog of "${s.name}" must be a file inside the repository.`);
    if (s.kind === 'check' && s.cwd.split(/[\\/]/).includes('..')) out.push(`The folder of "${s.name}" must be inside the repository.`);
  }
  return out;
}

/** A word of a command that would need a shell: `a && b`, `a | b`, `CI=1 a`. */
export function shellWord(command: readonly string[]): string | null {
  if (/^[A-Za-z_]\w*=/.test(command[0] ?? '')) return command[0]!;
  return command.find((w) => /^(?:&&?|\|\|?|;|[012]?>>?|<|2>&1)$/.test(w)) ?? null;
}

/** What is allowed but worth saying before the start. */
export function recipeWarnings(r: LoopRecipe): string[] {
  const out: string[] = [];
  const decides = r.steps.some((s) => s.kind === 'check' && s.metric?.target === null) ? [] : decidingSteps(r);
  const lastWork = r.steps.findLastIndex((s) => s.kind === 'work');
  for (const s of r.steps.slice(0, Math.max(0, lastWork))) if (s.kind === 'review') out.push(`"${s.name}" comes before more work. The next worker gets what it says, but it does not decide whether the loop is done.`);
  if (!decides.length) out.push('Nothing in this loop can say it is done, so it runs until a limit stops it.');
  else if (decides.every((s) => s.kind === 'review')) out.push('Only a reviewer decides when this is done. A reviewer can agree too easily; a check that runs is stronger evidence.');
  else if (decides.every((s) => s.kind === 'backlog')) out.push('The agent ticks the backlog itself. Add a check so a ticked item is also a working one.');
  const workers = new Set(r.steps.flatMap((s) => (s.kind === 'work' ? s.agents.map((a) => `${a.agentId}:${a.modelId}`) : [])));
  if (r.steps.some((s) => s.kind === 'review' && s.agents.every((a) => workers.has(`${a.agentId}:${a.modelId}`)))) out.push('The reviewer is the same CLI and model as the worker, so it may share its blind spots.');
  if (decides.some((s) => s.kind === 'check') && !r.protect.length) out.push('No files are protected: an agent could change a test to make it pass.');
  return out;
}

/** The CLI whose turn it is in a step. */
export function agentFor(step: AgentLoopStep, round: number, handovers: number): LoopAgent {
  const i = step.turns === 'round' ? round - 1 : handovers;
  return step.agents[i % step.agents.length]!;
}

export const conversationKey = (step: AgentLoopStep, a: LoopAgent) => `${step.id}:${a.agentId}:${a.modelId ?? ''}`;

// ------------------------------------------------------------------------------------------------- reading answers

export type Verdict = { pass: boolean; said: boolean };

/**
 * The reviewer's verdict: the last line that is only `VERDICT: PASS` or `VERDICT: FAIL` (Markdown marks around it are
 * fine). No such line is not a pass.
 */
export function readVerdict(text: string): Verdict {
  const lines = text.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = /^[\s>*_#`-]*VERDICT\s*[*_`]*\s*:\s*[*_`]*\s*(PASS|FAIL)[\s*_`.]*$/i.exec(lines[i]!);
    if (m) return { pass: m[1]!.toUpperCase() === 'PASS', said: true };
  }
  return { pass: false, said: false };
}

// eslint-disable-next-line no-control-regex -- terminal colours are what this removes
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
export const plainOutput = (t: string) => t.replace(ANSI, '').replace(/\r\n?/g, '\n');

/** The number a check measured, or null when its output has none. */
export function readMetric(output: string, pattern: string): number | null {
  const text = plainOutput(output);
  const number = (s: string | undefined) => {
    const n = s === undefined ? Number.NaN : Number(s.replace(/[,_\s](?=\d{3}\b)/g, ''));
    return Number.isFinite(n) ? n : null;
  };
  if (pattern) {
    let last: number | null = null;
    for (const m of text.matchAll(new RegExp(pattern, 'gm'))) last = number(m[1] ?? m[0]) ?? last;
    return last;
  }
  return number((text.match(/-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:e[+-]?\d+)?/gi) ?? []).at(-1));
}

export function isBetter(value: number, best: number | null, m: LoopMetric): boolean {
  if (best === null) return true;
  const gain = m.better === 'higher' ? value - best : best - value;
  return gain > 0 && gain >= m.minChange;
}
export const reachesTarget = (value: number, m: LoopMetric) => m.target !== null && (m.better === 'higher' ? value >= m.target : value <= m.target);

/** Ticked and unticked boxes of a Markdown list, outside code fences. */
export function countBacklog(markdown: string): { open: number; done: number } {
  let fence = false;
  let open = 0;
  let done = 0;
  for (const line of markdown.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    if (fence) continue;
    const m = /^\s*(?:[-*+]|\d+[.)])\s+\[([ xX])\]\s/.exec(`${line} `);
    if (m?.[1] === ' ') open++;
    else if (m) done++;
  }
  return { open, done };
}

/** What a failure looks like without what differs on every run (times, addresses, temporary paths). */
export function failureSignature(steps: readonly LoopStepResult[]): string | null {
  const failed = steps.filter((s) => s.status === 'failed' && s.kind !== 'review');
  if (!failed.length) return null;
  return failed
    .map((s) => {
      const lines = plainOutput(s.output)
        .split('\n')
        .map((l) =>
          l
            .replace(/\d{4}-\d\d-\d\d[T ][\d:.]+Z?/g, '')
            .replace(/\b\d+(?:\.\d+)?\s?(?:ms|s|m|min|seconds?)\b/g, '')
            .replace(/0x[0-9a-f]+/gi, '')
            .replace(/(?:[A-Za-z]:)?[\\/][^\s:'"()]*[\\/]/g, '')
            .trim(),
        )
        .filter(Boolean);
      return `${s.stepId}\n${lines.join('\n')}`;
    })
    .join('\n\n');
}

/** Files that decide how checks run. A change there can turn a check into one that always passes. */
const CHECK_FILES = /(^|\/)(package\.json|makefile|justfile|taskfile\.ya?ml|pyproject\.toml|pytest\.ini|tox\.ini|setup\.cfg|cargo\.toml|\.eslintrc[^/]*|eslint\.config\.[^/]+|tsconfig[^/]*\.json|(?:vitest|jest|playwright|karma|vite)\.config\.[^/]+)$/i;
export const checkFilesAmong = (paths: readonly string[]) => paths.filter((p) => CHECK_FILES.test(p));

// ------------------------------------------------------------------------------------------------- notes

const words = (t: string) => new Set(t.toLowerCase().match(/[\p{L}\p{N}_.-]{3,}/gu) ?? []);

/** Two sentences that say the same: most of the shorter one's words are in the other. */
export function sameNote(a: string, b: string): boolean {
  const [x, y] = [words(a), words(b)];
  const small = Math.min(x.size, y.size);
  if (!small) return a.trim().toLowerCase() === b.trim().toLowerCase();
  let shared = 0;
  for (const w of x) if (y.has(w)) shared++;
  return shared / small >= 0.8 && shared / Math.max(x.size, y.size) >= 0.5;
}

/** What an agent said it learned: at most two `LEARNED:` lines of its answer. */
export function readLearned(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^[\s>*_`-]*LEARNED\s*[*_`]*\s*:\s*[*_`]*\s*(.+)$/i.exec(line);
    const said = m ? redactSecrets(m[1]!.replace(/[*_`\s]+$/, '').trim()).slice(0, LOOP_LIMITS.noteText) : '';
    if (said.length >= 10 && !/^<.*>$/.test(said) && !out.some((o) => sameNote(o, said))) out.push(said);
  }
  return out.slice(0, 2);
}

/**
 * Adds what a step learned. The same thing again counts as another round for the note there is, unless later rounds were
 * told that note: then it is an echo of the loop's own words and shows nothing. The oldest agent note goes first.
 */
export function addNotes(notes: readonly LoopNote[], learned: readonly string[], from: { round: number; agentId: AgentId; sessionId: string; id: () => string }): LoopNote[] {
  const next = notes.map((n) => ({ ...n }));
  for (const text of learned) {
    const known = next.find((n) => sameNote(n.text, text));
    if (known) {
      if (!known.carried && !known.rounds.includes(from.round)) known.rounds.push(from.round);
      continue;
    }
    next.push({ id: from.id(), text, by: 'agent', agentId: from.agentId, sessionId: from.sessionId, rounds: [from.round], carried: true, lessonId: null });
  }
  while (next.length > LOOP_LIMITS.notes) {
    const drop = next.findIndex((n) => n.by === 'agent' && !n.lessonId);
    if (drop < 0) break;
    next.splice(drop, 1);
  }
  return next;
}

export interface LessonCandidate {
  note: LoopNote;
  /** Why it is worth a look, in words. */
  evidence: string;
}

/**
 * PL-23: the notes worth offering as lessons, best evidence first, at most three. One needs a reason: it came up again
 * in a round that had not been told it, or the round it is from, or the first one told it, passed after one that had not.
 */
export function lessonCandidates(run: Pick<LoopRun, 'notes' | 'rounds'>, known: readonly string[]): LessonCandidate[] {
  const out: (LessonCandidate & { weight: number })[] = [];
  for (const note of run.notes) {
    if (note.by !== 'agent' || note.lessonId || known.some((k) => sameNote(k, note.text))) continue;
    const first = note.rounds[0] ?? 0;
    const turned = [first, first + 1].find((n) => n > 1 && run.rounds[n - 1]?.outcome === 'passed' && run.rounds[n - 2]?.outcome === 'not-yet');
    const again = note.rounds.length > 1;
    if (!again && turned === undefined) continue;
    const parts = [again ? `Came up in rounds ${note.rounds.join(', ')}` : null, turned !== undefined ? `round ${turned}${turned > first ? ', the first one told this,' : ''} passed after round ${turned - 1} had not` : null].filter(Boolean).join('; ');
    out.push({ note, evidence: `${parts[0]!.toUpperCase()}${parts.slice(1)}.`, weight: note.rounds.length + (turned !== undefined ? 1.5 : 0) });
  }
  return out.sort((a, b) => b.weight - a.weight).slice(0, 3).map(({ note, evidence }) => ({ note, evidence }));
}

// ------------------------------------------------------------------------------------------------- prompts

const agentName = (id: AgentId) => AGENT_LABELS[id] ?? id;
const tailOf = (t: string, n: number) => (t.length > n ? `[earlier output cut]\n${t.slice(-n)}` : t);

const failedWords = (s: LoopStepResult) => (s.kind === 'review' ? `The reviewer "${s.name}" did not pass it:\n${tailOf(s.summary, LOOP_LIMITS.summary)}` : `"${s.name}" did not pass: ${s.summary}${s.output ? `\n${tailOf(s.output, LOOP_LIMITS.output)}` : ''}`);

/** What the checks and reviewers of the last round said, for the next one. */
export function feedback(run: Pick<LoopRun, 'rounds' | 'baseline'>): string {
  const last = concluded(run.rounds).at(-1);
  const steps = last ? last.steps : (run.baseline ?? []);
  const failed = steps.filter((s) => s.status === 'failed');
  const parts: string[] = [];
  if (last?.outcome === 'reverted') parts.push(`Round ${last.n} was taken back: ${last.why} Its changes are not in the files. Try something else.`);
  for (const s of failed) parts.push(failedWords(s));
  if (last?.restored.length) parts.push(`These files are protected. ADE put them back, so do not change them: ${last.restored.join(', ')}. If one is wrong, say so instead.`);
  return parts.join('\n\n');
}

/** What an agent is asked in a round. `again`: its conversation already has the goal. */
export function loopPrompt(run: LoopRun, step: AgentLoopStep, round: number, opts: { again: boolean; steer: string | null; files: readonly string[]; /** What ran before this step in the same round. */ earlier?: readonly LoopStepResult[] }): string {
  const r = run.recipe;
  const notes = run.notes.filter((n) => n.carried);
  const past = concluded(run.rounds);
  const out: string[] = [];
  out.push(`You are "${step.name}" in round ${round} of at most ${r.stop.rounds} of a loop. ${step.kind === 'work' ? 'Move the work one solid step closer to the goal; the rounds repeat until it shows.' : 'Review the work so far. You can read and not write.'}`);
  out.push(`${opts.again ? 'The goal has not changed' : 'Goal'}:\n${r.goal}`);
  if (step.instructions.trim()) out.push(`Your part:\n${step.instructions.trim()}`);
  if (step.kind === 'review') {
    out.push(opts.files.length ? `Changed since the loop began (compare with \`git diff\` and read the files):\n${opts.files.slice(0, 60).map((f) => `- ${f}`).join('\n')}${opts.files.length > 60 ? `\n- and ${opts.files.length - 60} more` : ''}` : 'Nothing has been changed since the loop began.');
  }
  const said = feedback(run);
  if (said && step.kind === 'work') out.push(past.length ? `What the last round ended with:\n${said}` : `The checks before the first round:\n${said}`);
  const earlier = step.kind === 'work' ? (opts.earlier ?? []).filter((s) => s.status === 'failed') : [];
  if (earlier.length) out.push(`Earlier in this round:\n${earlier.map(failedWords).join('\n\n')}`);
  if (!opts.again && past.length) out.push(`Rounds so far:\n${past.slice(-6).map((x) => `- Round ${x.n}: ${x.why}`).join('\n')}`);
  if (notes.length) out.push(`Notes from earlier rounds. They can be wrong; check before you rely on one:\n${notes.map((n) => `- ${n.text}`).join('\n')}`);
  if (opts.steer) out.push(`From the user, for this round:\n${opts.steer}`);
  const protectedFiles = step.kind === 'work' && r.protect.length ? ` Do not change files matching ${r.protect.join(', ')}; ADE puts them back.` : '';
  const checks = r.steps.filter((s) => s.kind === 'check').map((s) => (s.kind === 'check' ? `\`${s.command.join(' ')}\`` : ''));
  if (step.kind === 'work') {
    const backlog = r.steps.find((s) => s.kind === 'backlog');
    if (backlog?.kind === 'backlog') out.push(`The backlog is ${backlog.path}. Take the most important unticked item, finish that one only, and tick it when it works.`);
    out.push(`Rules: solve it properly; do not weaken a check or special-case it to make it pass.${protectedFiles}${checks.length ? ` ADE runs ${checks.join(', ')} after you.` : ''} Do not commit, push or merge; ADE keeps every round.`);
  } else {
    out.push('Report only problems that matter for the goal, each with the file and what is wrong. Do not ask for polish. Then end with one line on its own: VERDICT: PASS when the goal is reached and nothing important is wrong, otherwise VERDICT: FAIL');
  }
  out.push('If you found out something about this repository that a later round must know and cannot see from the files, add a line that starts with LEARNED: and says it in one sentence. At most two, and none if there is nothing.');
  return out.join('\n\n');
}

// ------------------------------------------------------------------------------------------------- judging a round

/**
 * The steps that say whether the goal shows. A number without a target never does, and neither does a review of files
 * that a later step went on to change (checks before later work run again at the end).
 */
export const decidingSteps = (r: LoopRecipe) => r.steps.filter((s, i) => (s.kind === 'review' && i > r.steps.findLastIndex((x) => x.kind === 'work')) || s.kind === 'backlog' || (s.kind === 'check' && (!s.metric || s.metric.target !== null)));

export interface RoundFacts {
  steps: readonly LoopStepResult[];
  files: number;
  tree: string | null;
  restored: readonly string[];
}

export interface RoundJudgement {
  outcome: 'passed' | 'not-yet' | 'reverted';
  why: string;
  progress: boolean;
  best: number | null;
  /** The loop is over or must ask. */
  end: LoopReason | null;
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const nice = (n: number) => String(Math.round(n * 1000) / 1000);

/** The rounds the files are built on or were tried from: not cut off, and not left behind by going back. */
const concluded = (rounds: readonly LoopRound[]) => rounds.filter((x) => x.outcome !== 'running' && x.outcome !== 'interrupted' && !x.dropped);

/**
 * Why a loop should ask before its first round: its checks cannot tell whether the goal is reached, because they pass
 * already, or its number cannot be read.
 */
export function baselineReason(r: LoopRecipe, baseline: readonly LoopStepResult[]): LoopReason | null {
  const metric = r.steps.find((s) => s.kind === 'check' && s.metric);
  const measured = baseline.find((b) => b.stepId === metric?.id);
  if (measured && measured.value === null) return { kind: 'check', text: `"${measured.name}" gave no number before the first round: ${measured.summary} Check its command and pattern, or resume if the number only comes with the work.` };
  if (greenBefore(r, baseline)) return { kind: 'check', text: 'The checks pass already, before any work, so they cannot show when the goal is reached. Add a reviewer or a check that fails now. Or resume: then the first round that changes something and keeps them passing ends the loop.' };
  return null;
}
function greenBefore(r: LoopRecipe, baseline: readonly LoopStepResult[] | null): boolean {
  const need = decidingSteps(r);
  return !!baseline && need.length > 0 && !r.steps.some((s) => s.kind === 'check' && s.metric?.target === null) && need.every((s) => s.kind === 'check' && baseline.some((b) => b.stepId === s.id && b.status === 'passed'));
}

/** What a finished round amounts to. `run` holds the rounds before it. */
export function judgeRound(run: LoopRun, facts: RoundFacts): RoundJudgement {
  const r = run.recipe;
  const past = concluded(run.rounds);
  const before = past.at(-1);
  const need = decidingSteps(r);
  // A review that later work went past is advice, not a failure.
  const failed = facts.steps.filter((s) => s.status === 'failed' && (s.kind !== 'review' || need.some((n) => n.id === s.stepId)));
  const metricStep = r.steps.find((s): s is CheckLoopStep => s.kind === 'check' && !!s.metric);
  const metric = metricStep?.metric ?? null;
  const measured = metricStep ? (facts.steps.find((s) => s.stepId === metricStep.id)?.value ?? null) : null;
  const better = metric && measured !== null && isBetter(measured, run.best, metric);
  // A number without a target can always get better, so such a loop goes on until a limit.
  const untouched = !facts.files && run.headCommit === run.baseCommit && greenBefore(r, run.baseline);
  const passedAll = !untouched && !(metric && metric.target === null) && !failed.length && need.length > 0 && need.every((s) => facts.steps.some((x) => x.stepId === s.id && x.status === 'passed'));

  const say: string[] = [];
  if (metric) say.push(measured === null ? `${metricStep!.name} gave no number.` : `${metricStep!.name}: ${nice(measured)}${run.best !== null ? ` (best so far ${nice(run.best)})` : ''}.`);
  for (const f of failed) if (f.stepId !== metricStep?.id) say.push(f.kind === 'review' ? `${f.name} did not pass it.` : f.kind === 'backlog' ? f.summary : `${f.name} failed.`);
  if (!facts.files) say.push('Nothing was changed.');
  if (facts.restored.length) say.push(`${count(facts.restored.length, 'protected file')} put back.`);

  const best = better ? measured : run.best;
  if (passedAll) return { outcome: 'passed', why: say.length ? say.join(' ') : need.length === 1 ? `${need[0]!.name} passed.` : 'Every check passed.', progress: true, best, end: { kind: 'met', text: 'The goal shows: every step that decides passed.' } };

  // Keep only better rounds: a number that did not improve, or another check that broke, takes the round back. Once
  // the target is reached, a round that holds it and fixes something else is better too.
  const standing = past.filter((x) => x.outcome === 'not-yet').at(-1)?.steps ?? run.baseline ?? [];
  const fixes = metric !== null && measured !== null && reachesTarget(measured, metric) && failed.length < standing.filter((s) => s.status === 'failed').length;
  if (r.keep === 'better' && !fixes) {
    const broken = failed.some((f) => f.stepId !== metricStep?.id && f.kind === 'check');
    if (!better || broken) {
      const why = say.join(' ') || 'It was not better.';
      return { outcome: 'reverted', why, progress: false, best: run.best, end: stuckEnd(run, false) };
    }
  }
  // Progress: with a number, only a better one counts; otherwise something changed and the failure is a different one.
  const signature = failureSignature(facts.steps);
  const sameFailure = signature !== null && signature === failureSignature(before ? before.steps : (run.baseline ?? []));
  const progress = metric ? !!better || fixes : facts.files > 0 && !sameFailure;
  if (!metric && sameFailure && facts.files) say.push('The failure is the same as before.');
  // Back at the files of an earlier round (not the one just before: that is "nothing changed").
  const seen = r.keep === 'always' && facts.files && facts.tree ? past.find((x) => x.tree === facts.tree && x.outcome === 'not-yet') : undefined;
  const end: LoopReason | null = seen ? { kind: 'repeating', text: `The files are back to how they were after round ${seen.n}, so the loop is going in circles.` } : need.length || metric ? stuckEnd(run, progress) : null;
  return { outcome: 'not-yet', why: say.join(' ') || (need.length ? 'Not there yet.' : `Changed ${count(facts.files, 'file')}.`), progress, best, end };
}

function stuckEnd(run: LoopRun, progress: boolean): LoopReason | null {
  const n = run.stuckRounds + 1;
  return !progress && n >= run.recipe.stop.stuck ? { kind: 'stuck', text: `${count(n, 'round')} in a row made no progress.` } : null;
}

/** The limit a loop has reached, if any, asked before every step that spends. */
export const limitReached = (run: LoopRun, nowMs: number, betweenRounds: boolean): LoopReason | null => limitsReached(run, nowMs, betweenRounds)[0] ?? null;

/** Every limit that is used up; each needs more before the loop can go on. */
export function limitsReached(run: LoopRun, nowMs: number, betweenRounds: boolean): LoopReason[] {
  const out: LoopReason[] = [];
  const { stop } = run.recipe;
  const spent = loopSpent(run);
  if (betweenRounds && countedRounds(run) >= stop.rounds) out.push({ kind: 'rounds', text: `The limit of ${count(stop.rounds, 'round')} is reached.` });
  if (activeMs(run, nowMs) >= stop.minutes * 60_000) out.push({ kind: 'minutes', text: `The limit of ${count(stop.minutes, 'minute')} is reached.` });
  if (stop.costUsd !== null && (spent.costUsd ?? 0) >= stop.costUsd) out.push({ kind: 'cost', text: `The cost limit of $${stop.costUsd.toFixed(2)} is reached (reported cost only).` });
  if (stop.tokens !== null && (spent.tokens ?? 0) >= stop.tokens) out.push({ kind: 'tokens', text: `The limit of ${stop.tokens.toLocaleString('en-GB')} tokens is reached (reported tokens only).` });
  return out;
}

/** A round cut off by the user or by ADE closing is done again, so it does not count. */
export const countedRounds = (run: Pick<LoopRun, 'rounds'>) => run.rounds.filter((r) => r.outcome !== 'interrupted' && r.outcome !== 'running').length;
export const activeMs = (run: Pick<LoopRun, 'activeMs' | 'runningSince'>, nowMs: number) => run.activeMs + (run.runningSince ? Math.max(0, nowMs - Date.parse(run.runningSince)) : 0);

/** Reported tokens and cost; null when no agent reported any. `partial`: some step did not report. */
export function loopSpent(run: Pick<LoopRun, 'rounds'>): { tokens: number | null; costUsd: number | null; partial: boolean } {
  const steps = run.rounds.flatMap((r) => r.steps).filter((s) => s.agent && s.status !== 'skipped' && s.status !== 'running');
  const sum = (pick: (s: LoopStepResult) => number | null) => {
    const got = steps.map(pick).filter((v): v is number => v !== null);
    return got.length ? got.reduce((a, b) => a + b, 0) : null;
  };
  return { tokens: sum((s) => s.tokens), costUsd: sum((s) => s.costUsd), partial: steps.some((s) => s.tokens === null) };
}

/** Limits that cannot stop anything because no agent has reported what they count. */
export function blindLimits(run: LoopRun): string[] {
  const spent = loopSpent(run);
  if (!countedRounds(run)) return [];
  return [run.recipe.stop.costUsd !== null && spent.costUsd === null ? 'cost' : null, run.recipe.stop.tokens !== null && spent.tokens === null ? 'tokens' : null].filter((x): x is string => !!x);
}

// ------------------------------------------------------------------------------------------------- words

export const OUTCOME_WORDS: Record<LoopRound['outcome'], string> = { running: 'At work', passed: 'Passed', 'not-yet': 'Not yet', reverted: 'Taken back', interrupted: 'Cut off' };
export const LOOP_STATUS_WORDS: Record<LoopRun['status'], string> = { running: 'Running', paused: 'Paused', done: 'Done', stopped: 'Stopped' };

/** One sentence for where a loop is. */
export function loopSentence(run: LoopRun, nowMs: number): string {
  const n = run.rounds.length;
  if (run.status === 'running') {
    if (run.nextAt) {
      const minutes = Math.max(0, Math.ceil((Date.parse(run.nextAt) - nowMs) / 60_000));
      return `Waiting: round ${n + 1} starts in ${count(minutes, 'minute')}.`;
    }
    const round = run.rounds.at(-1);
    const step = round?.steps.find((s) => s.status === 'running');
    if (!round || round.outcome !== 'running') return n ? 'Getting the next round ready.' : 'Getting the first worktree ready.';
    return step ? `Round ${n} of at most ${run.recipe.stop.rounds}: ${step.name}${step.agent ? ` (${agentName(step.agent.agentId)})` : ''} is at work.` : `Round ${n} of at most ${run.recipe.stop.rounds}.`;
  }
  const after = `after ${count(countedRounds(run), 'round')}`;
  if (run.status === 'paused') return `Paused ${after}. ${run.reason?.text ?? ''}`.trim();
  return `${LOOP_STATUS_WORDS[run.status]} ${after}. ${run.reason?.text ?? ''}`.trim();
}
