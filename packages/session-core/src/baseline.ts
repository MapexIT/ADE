import { BASELINE_LIMITS, type BaselineCheck, type BaselineProblem, type BaselineRow, type BaselineStatus, type BaselineVerdict, type Problem, type SessionEvent } from '@ade/contracts';
import { CUT_NOTE, extractProblems, type PathContext } from '@ade/shell-integration/problems';
import { applyEvidence, emptyEvidence } from './receipt.ts';

/**
 * RV-20 Baseline: sorts a failing check's problems into new in this session, failed before the session and fixed
 * by this session, by comparing them with a run of the same check at the session's base commit. Problems are the
 * ones SM-18 recognises, compared by their fingerprints (tool, path and code, never the line), so a problem whose
 * line moved stays the same problem. Also finds an agent's "this failure is pre-existing" sentences. Pure and
 * agent-neutral, with no model call; the copy helpers are shared with the renderer.
 */

// ------------------------------------------------------------------------------------------------ problems

/** A recognised problem as a baseline keeps it. */
export function toBaselineProblem(p: Problem): BaselineProblem {
  return {
    fingerprint: p.fingerprint,
    text: [p.code, p.message].filter(Boolean).join('  ').slice(0, BASELINE_LIMITS.text),
    path: p.path,
    line: p.line,
  };
}

/**
 * The problems in one run's output, at most 200. `ctx.root` is that run's own worktree, so paths (and the root in
 * messages) compare as relative between the session's worktree and the base copy.
 */
export function baselineProblems(output: string, ctx: PathContext): { problems: BaselineProblem[]; cut: boolean } {
  const { problems, cut } = extractProblems(output, ctx);
  const kept = problems.slice(0, BASELINE_LIMITS.problems).map(toBaselineProblem);
  return { problems: kept, cut: cut || problems.length > BASELINE_LIMITS.problems };
}

// ------------------------------------------------------------------------------------------------ comparison

export interface HereSide {
  exitCode: number | null;
  problems: BaselineProblem[];
  cut: boolean;
}

export interface BaseSide {
  status: BaselineStatus;
  exitCode: number | null;
  problems: BaselineProblem[];
  cut: boolean;
}

export interface CompareOptions {
  /** Worktree-relative paths the session changed (added ones included). */
  changedPaths: ReadonlySet<string>;
  /** Worktree-relative paths the session added: they do not exist on the base. */
  addedPaths: ReadonlySet<string>;
  /** A second run of the check here passed. */
  unstable?: boolean;
  /** The two newest base runs disagree on pass or fail. */
  unstableBase?: boolean;
}

export interface Comparison {
  verdict: BaselineVerdict | null;
  fresh: { added: BaselineRow[]; before: BaselineRow[]; fixed: BaselineRow[] };
  cut: boolean;
}

const passed = (code: number | null) => code === 0;

/**
 * The verdict for one check. Null while there is nothing to say: the check passes here (and was not found unstable)
 * or the base has not been checked. A base run that could not start or finish is always `unknown`, never new or
 * before. When either side has no recognised problems, only the exit codes compare (`same-exit`).
 */
export function verdict(here: HereSide, base: BaseSide | null, flags: Pick<CompareOptions, 'unstable' | 'unstableBase'>, lists?: Comparison['fresh']): BaselineVerdict | null {
  if (flags.unstable) return 'unstable';
  if (passed(here.exitCode) || !base) return null;
  if (base.status !== 'ran') return 'unknown';
  if (flags.unstableBase) return 'unstable-base';
  if (passed(base.exitCode)) return 'new';
  if (!here.problems.length || !base.problems.length) return 'same-exit';
  if (!lists) return null;
  return lists.added.length === 0 && lists.fixed.length === 0 ? 'before' : 'mixed';
}

const noteFor = (p: BaselineProblem, opts: CompareOptions): BaselineRow['note'] => {
  if (p.path === null) return null;
  if (opts.addedPaths.has(p.path)) return 'added';
  return opts.changedPaths.has(p.path) ? 'changed' : null;
};

/**
 * Multiset comparison by fingerprint, as SM-18 compares two runs: with `b` base and `h` current occurrences, the
 * first `min(b, h)` current rows failed before and the rest are new; `b - h` base rows were fixed. A problem in a
 * file the session added is always new. With cut output nothing is listed as fixed.
 */
export function compare(here: HereSide, base: BaseSide | null, opts: CompareOptions): Comparison {
  const empty = { added: [], before: [], fixed: [] };
  const cut = here.cut || (base?.status === 'ran' && base.cut);
  const flags = { unstable: opts.unstable ?? false, unstableBase: opts.unstableBase ?? false };
  const early = verdict(here, base, flags);
  if (!base || base.status !== 'ran' || early === 'unstable' || early === 'unstable-base' || passed(here.exitCode)) return { verdict: early, fresh: empty, cut };
  const row = (p: BaselineProblem): BaselineRow => ({ ...p, note: noteFor(p, opts) });
  if (passed(base.exitCode)) return { verdict: 'new', fresh: { added: here.problems.map(row), before: [], fixed: [] }, cut };
  if (early === 'same-exit') return { verdict: early, fresh: empty, cut };

  const counts = new Map<string, number>();
  for (const p of base.problems) counts.set(p.fingerprint, (counts.get(p.fingerprint) ?? 0) + 1);
  const used = new Map<string, number>();
  const added: BaselineRow[] = [];
  const before: BaselineRow[] = [];
  for (const p of here.problems) {
    const r = row(p);
    const k = used.get(p.fingerprint) ?? 0;
    if (r.note !== 'added' && k < (counts.get(p.fingerprint) ?? 0)) {
      used.set(p.fingerprint, k + 1);
      before.push(r);
    } else added.push(r);
  }
  const seen = new Map<string, number>();
  const fixed = cut
    ? []
    : base.problems
        .filter((p) => {
          const k = (seen.get(p.fingerprint) ?? 0) + 1;
          seen.set(p.fingerprint, k);
          return k > (used.get(p.fingerprint) ?? 0);
        })
        .map(row);
  const fresh = { added, before, fixed };
  return { verdict: verdict(here, base, flags, fresh), fresh, cut };
}

// ------------------------------------------------------------------------------------------------ copy

const exitText = (code: number | null) => (code === null ? 'no exit code' : `exit ${code}`);

type LineInput = Pick<BaselineCheck, 'verdict' | 'fresh' | 'cut'> & { base: Pick<NonNullable<BaselineCheck['base']>, 'status' | 'exitCode'> | null };

/** The verdict in words, as the Checks section shows it under a failed check. Empty when there is no verdict. */
export function baselineLine(check: LineInput, baseCommit: string | null): string {
  const short = baseCommit ? ` (${baseCommit.slice(0, 7)})` : '';
  const note = check.cut ? ` ${CUT_NOTE}` : '';
  switch (check.verdict) {
    case null:
      return '';
    case 'new':
      return `New in this session: passes on the base${short}, fails here`;
    case 'before': {
      const n = check.fresh.before.length;
      return `Failed before the session: ${n === 1 ? 'the same problem' : `the same ${n} problems`} on the base${note}`;
    }
    case 'mixed': {
      const parts = [
        check.fresh.added.length ? `${check.fresh.added.length} new in this session` : null,
        check.fresh.before.length ? `${check.fresh.before.length} failed before` : null,
        check.fresh.fixed.length ? `${check.fresh.fixed.length} fixed by this session` : null,
      ].filter(Boolean);
      return `${parts.join(' · ')}${note}`;
    }
    case 'same-exit':
      return 'Fails on the base too. The output has no problems ADE recognises, so they cannot be compared';
    case 'unstable':
      return 'Unstable: passed on a second run here';
    case 'unstable-base':
      return 'Unstable on the base: two runs there disagree';
    case 'unknown':
      return `Could not tell: ${unknownReason(check.base)}`;
  }
}

export function unknownReason(base: Pick<NonNullable<BaselineCheck['base']>, 'status' | 'exitCode'> | null): string {
  switch (base?.status) {
    case 'setup-failed':
      return `setup failed on the base (${exitText(base.exitCode)})`;
    case 'not-found':
      return 'the command or its folder is not on the base';
    case 'timed-out':
      return 'the base run took longer than 15 minutes and was stopped';
    case 'cancelled':
      return 'the base run was cancelled';
    default:
      return 'the base run did not finish';
  }
}

/** The extra words on a problem row. */
export function rowNote(row: Pick<BaselineRow, 'note'>, group: 'added' | 'before' | 'fixed'): string | null {
  if (row.note === 'added') return 'added by this session';
  if (row.note === 'changed' && group === 'before') return 'in a file this session changed';
  return null;
}

/** RV-20 in the land confirmation: checks that fail here and pass on the base. Landing is never blocked. */
export function baselineLandWarning(checks: readonly Pick<BaselineCheck, 'verdict'>[]): string {
  const n = checks.filter((c) => c.verdict === 'new').length;
  if (!n) return '';
  return n === 1 ? '1 check fails here and passes on the base.' : `${n} checks fail here and pass on the base.`;
}

// ------------------------------------------------------------------------------------------------ the prompt

export interface PromptCheck {
  name: string;
  command: string;
  exitCode: number | null;
  verdict: BaselineVerdict | null;
  added: BaselineRow[];
  before: number;
  /** The end of this check's output, used only when it fails with no recognised problems and passes on the base. */
  output: string;
}

const where = (p: Pick<BaselineProblem, 'path' | 'line'>) => `${p.path ?? '(no file)'}${p.line ? `:${p.line}` : ''}`;
const OUTPUT_LINES = 30;
const PROMPT_ROWS = 100;

/**
 * "Send only the new failures": the new problems of every compared check, for the user to edit in the message box.
 * It ends by naming how many problems were already there, so the agent leaves them. Empty when nothing is new.
 */
export function newFailuresPrompt(baseCommit: string, checks: readonly PromptCheck[]): string {
  const relevant = checks.filter((c) => (c.verdict === 'new' || c.verdict === 'mixed') && (c.added.length || c.verdict === 'new'));
  if (!relevant.length) return '';
  const before = checks.reduce((n, c) => n + (c.verdict === 'before' || c.verdict === 'mixed' ? c.before : 0), 0);
  const out = [`These checks fail in your worktree with problems that are not there at the commit you started from (${baseCommit.slice(0, 7)}). Fix the new problems below.`];
  let rows = 0;
  for (const c of relevant) {
    out.push('', `${c.name} (${c.command}), ${exitText(c.exitCode)}:`);
    if (!c.added.length) {
      const tail = c.output.trimEnd().split(/\r?\n/).slice(-OUTPUT_LINES).join('\n');
      out.push('It passes at the base commit. ADE recognises no problems in its output, which ends with:', '```', tail, '```');
      continue;
    }
    for (const p of c.added) {
      if (rows >= PROMPT_ROWS) break;
      rows++;
      out.push(`- ${where(p)}  ${p.text}${p.note === 'added' ? ' (in a file you added)' : ''}`);
    }
  }
  const total = relevant.reduce((n, c) => n + c.added.length, 0);
  if (total > rows) out.push(`and ${total - rows} more`);
  if (before) out.push('', `${before === 1 ? 'This problem was' : `These ${before} problems were`} already there before you started; leave ${before === 1 ? 'it' : 'them'} unless asked.`);
  return out.join('\n');
}

// ------------------------------------------------------------------------------------------------ claims

const PRIOR: RegExp[] = [
  /\bpre-?existing\b/i,
  /\balready (?:failing|failed|fails|broken)\b/i,
  /\b(?:was|were) (?:already )?(?:failing|broken|failed) before\b/i,
  /\b(?:failing|failed|fails|broken) before (?:my|these|this|the|our) (?:changes?|session|work|edits?)\b/i,
  /\bunrelated to (?:my|these|this|the|our) (?:changes?|work|edits?)\b/i,
  /(?:\bnot|n't) (?:been )?caused by (?:my|these|this|the|our) (?:changes?|work|edits?)\b/i,
  /\b(?:fails?|failing|failed|broken) on (?:main|master)\b/i,
];
/** The sentence must be about a failure, not about code ("the pre-existing helper"). */
const FAILURE = /\b(?:fail\w*|errors?|broken|breaks?|warnings?|problems?|issues?)\b/i;
/** Checked after the claim's own words are removed, so "not caused by my change" still counts. */
const HEDGE =
  /\b(?:not|never|no|might|may|maybe|could|should|would|probably|possibly|perhaps|likely|seems?|appears?|unsure|unclear|whether|if|think|believe|suspect|guess|assume)\b|n't\b/i;

function cleanSentence(raw: string): string {
  return raw
    .replace(/[‘’]/g, "'")
    .replace(/^\s*(?:[-+*•]|\d+[.)])\s+/, '')
    .replace(/[*`#>~_]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Sentences in which the agent says a failure was there before the session ("pre-existing", "already failing",
 * "unrelated to my changes", "not caused by my change", "fails on main"). Questions, hedged and negated sentences,
 * and sentences that are not about a failure are skipped. Quotes are at most 240 characters.
 */
export function findPriorFailureClaims(text: string): string[] {
  const body = text.slice(-20_000).replace(/(```|~~~)[\s\S]*?(?:\1|$)/g, '\n');
  const out: string[] = [];
  for (const raw of body.split(/\r?\n|;|(?<=[.!?])\s+/)) {
    const sentence = cleanSentence(raw);
    if (!sentence || sentence.length > 400 || sentence.endsWith('?')) continue;
    if (!PRIOR.some((re) => re.test(sentence)) || !FAILURE.test(sentence)) continue;
    const rest = PRIOR.reduce((s, re) => s.replace(new RegExp(re.source, 'gi'), ' '), sentence);
    if (HEDGE.test(rest)) continue;
    if (!out.includes(sentence)) out.push(sentence.slice(0, BASELINE_LIMITS.quote));
  }
  return out;
}

/** The first prior-failure sentence of each turn's closing statement (what the agent said after its last action). */
export function priorFailureClaims(events: readonly SessionEvent[]): { turnIndex: number; quote: string }[] {
  let ev = emptyEvidence();
  const found = new Map<number, string>();
  for (const e of events) {
    ev = applyEvidence(ev, e);
    if (e.type !== 'turn.ended' || ev.turnId === null) continue;
    const quote = findPriorFailureClaims(ev.closing.map((m) => m.text).join('\n'))[0];
    if (quote) found.set(ev.turnIndex, quote);
    else found.delete(ev.turnIndex);
  }
  return [...found].map(([turnIndex, quote]) => ({ turnIndex, quote })).slice(-BASELINE_LIMITS.claims);
}

type ClaimCheck = Pick<BaselineCheck, 'name' | 'verdict'> & { here: { exitCode: number | null }; base: Pick<NonNullable<BaselineCheck['base']>, 'status' | 'exitCode'> | null };

/**
 * Per failing check with a base run: confirmed when it fails on the base too, not confirmed when it passes there,
 * null when the base could not tell. When the sentence names checks, only those count.
 */
export function claimResults(quote: string, checks: readonly ClaimCheck[]): { name: string; confirmed: boolean | null }[] {
  const failing = checks.filter((c) => !passed(c.here.exitCode) && c.base);
  const lower = quote.toLowerCase();
  const named = failing.filter((c) => new RegExp(`\\b${c.name.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(lower));
  return (named.length ? named : failing).map((c) => ({
    name: c.name,
    confirmed: c.base!.status !== 'ran' || c.verdict === 'unstable-base' ? null : !passed(c.base!.exitCode),
  }));
}

/** One claim result in words, for the receipt line. */
export function claimResultLine(r: { name: string; confirmed: boolean | null }): string {
  if (r.confirmed === true) return `Confirmed for ${r.name}: fails on the base too`;
  if (r.confirmed === false) return `Not confirmed for ${r.name}: passes on the base`;
  return `Could not tell for ${r.name}: the base run did not give an answer`;
}
