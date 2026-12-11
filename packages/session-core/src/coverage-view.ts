import type { AcceptanceCitation, CoverageResult, CoverageTurnRow, CoverageView, OldTestsResult, SessionEventOf } from '@ade/contracts';
import { fromRanges, onlyNewTests, rangeCount, rangesText } from './coverage.ts';

/**
 * RV-25: the Review view of untested changes, derived from `coverage.measured` events, and every sentence the
 * feature says. Pure; the host and the renderer share it.
 */

export type CoverageEvent = SessionEventOf<'coverage.measured'>;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function base(e: CoverageEvent, currentTree: string | null) {
  return {
    status: e.status,
    reason: e.reason,
    name: e.name,
    report: e.report,
    format: e.format,
    measuredAt: e.ts,
    durationMs: e.durationMs,
    outOfDate: currentTree !== null && currentTree !== e.tree,
  };
}

/** The newest coverage run as Review shows it. */
export function coverageResult(e: CoverageEvent, currentTree: string | null): CoverageResult {
  const files = e.files.map((f) => ({ path: f.path, measured: rangeCount(f.measured), untested: f.untested, untestedCount: rangeCount(f.untested) }));
  const added = files.reduce((n, f) => n + f.measured, 0);
  const untested = files.reduce((n, f) => n + f.untestedCount, 0);
  return { ...base(e, currentTree), added, tested: added - untested, files, notInReport: e.notInReport, turns: e.turns };
}

/** The newest old-tests run, compared with the coverage run of the same snapshot (when there is one). */
export function oldTestsResult(e: CoverageEvent, coverage: CoverageEvent | null, currentTree: string | null): OldTestsResult {
  const comparable = !!coverage && coverage.status === 'measured' && e.status === 'measured' && coverage.tree === e.tree;
  const onlyNew = comparable ? onlyNewTests(coverage.files, e) : [];
  return { ...base(e, currentTree), restored: e.restored, removed: e.removed, onlyNew, total: onlyNew.reduce((n, f) => n + f.count, 0), comparable };
}

/** Folds a session's coverage events: the newest of each mode. */
export function latestCoverage(events: readonly CoverageEvent[], currentTree: string | null): { coverage: CoverageResult | null; oldTests: OldTestsResult | null } {
  let cov: CoverageEvent | null = null;
  let old: CoverageEvent | null = null;
  for (const e of events) {
    if (e.mode === 'coverage') cov = e;
    else old = e;
  }
  // The old-tests run is compared with the coverage run of its own snapshot, or the newest one.
  const pair = old ? ([...events].reverse().find((e) => e.mode === 'coverage' && e.tree === old.tree && e.status === 'measured') ?? cov) : null;
  return { coverage: cov ? coverageResult(cov, currentTree) : null, oldTests: old ? oldTestsResult(old, pair, currentTree) : null };
}

// ------------------------------------------------------------------------------------------------ words

/** The sentence for a missing report: the path it looked at, never a percentage. */
export const notFoundSentence = (report: string | null, guessed: boolean) =>
  `No coverage report found at ${report ?? 'coverage/lcov.info'}${guessed ? ' (or the other usual places)' : ''}`;

/** The headline: "Added lines run by tests: 142 of 180 · 38 never ran in 4 files", or what stopped it. */
export function summarySentence(r: Pick<CoverageResult, 'status' | 'reason' | 'report' | 'added' | 'tested' | 'files'>, guessedReport = false): string {
  if (r.status === 'not-found') return notFoundSentence(r.report, guessedReport);
  if (r.status === 'could-not-run') return `Could not run: ${r.reason ?? 'the reason was not reported'}`;
  if (r.status === 'unreadable') return `Could not read the report at ${r.report ?? 'its path'}: ${r.reason ?? 'unknown format'}`;
  if (!r.added) return 'No added line is code the report counts';
  const untested = r.added - r.tested;
  const head = `Added lines run by tests: ${r.tested} of ${r.added}`;
  if (!untested) return `${head} · every added line ran`;
  const files = r.files.filter((f) => f.untestedCount > 0).length;
  return `${head} · ${untested} never ran in ${plural(files, 'file')}`;
}

/** One row of the split by turn: "Turn 5 added 22 that never ran". */
export function turnSentence(row: CoverageTurnRow): string {
  if (row.kind === 'user') return `You added ${row.untested} that never ran`;
  if (row.kind === 'unknown') return `Turn unknown: ${row.untested} never ran`;
  return `Turn ${row.turnIndex! + 1} added ${row.untested} that never ran`;
}

/** The count beside a file in the list and above its diff: "6 not run by tests". */
export const fileCountLabel = (n: number) => `${n} not run by tests`;

/** The gutter's words for one line. */
export const GUTTER_LABEL = 'Not run by tests';
export const ONLY_NEW_LABEL = 'Run only by tests this session wrote';

/** The old-tests headline. */
export function oldTestsSentence(r: OldTestsResult): string {
  if (r.status === 'not-found') return notFoundSentence(r.report, false);
  if (r.status === 'could-not-run') return `Could not run with the old tests: ${r.reason ?? 'the reason was not reported'}`;
  if (r.status === 'unreadable') return `Could not read the report at ${r.report ?? 'its path'}: ${r.reason ?? 'unknown format'}`;
  if (!r.comparable) return 'Run coverage on the same checkpoint to compare with the old tests';
  if (!r.total) return 'Every added line the tests run is also run by the old tests';
  return `${ONLY_NEW_LABEL}: ${plural(r.total, 'line')} in ${plural(r.onlyNew.length, 'file')}`;
}

/** What the old-tests run put back, in words. */
export function restoredSentence(r: Pick<OldTestsResult, 'restored' | 'removed'>): string {
  const parts: string[] = [];
  if (r.restored.length) parts.push(`put back the base version of ${plural(r.restored.length, 'test file')}`);
  if (r.removed.length) parts.push(`left out ${plural(r.removed.length, 'test file')} this session added`);
  return parts.length ? `The old-tests run ${parts.join(' and ')}.` : 'The session changed no test file.';
}

/**
 * "Ask for tests": the text for the session's message box, listing the files and line ranges. Nothing is sent from
 * here; the user edits and sends it (rule 4).
 */
export function askForTestsText(view: Pick<CoverageView, 'coverage' | 'oldTests'>): string {
  const r = view.coverage;
  const lines: string[] = [];
  const untested = r && r.status === 'measured' ? r.files.filter((f) => f.untestedCount > 0) : [];
  if (untested.length) {
    lines.push(`These lines you added never ran when the tests ran with coverage (${r!.name}${r!.report ? `, ${r!.report}` : ''}). Please add tests that run them:`);
    for (const f of untested) lines.push(`- ${f.path}: ${f.untested.length === 1 && f.untested[0]![0] === f.untested[0]![1] ? 'line' : 'lines'} ${rangesText(f.untested)}`);
  }
  const only = view.oldTests && view.oldTests.status === 'measured' ? view.oldTests.onlyNew : [];
  if (only.length) {
    if (lines.length) lines.push('');
    lines.push('These lines are run only by tests written in this session, not by the tests that were there before. Please check that those tests test behaviour, not just these lines:');
    for (const f of only) lines.push(`- ${f.path}: lines ${rangesText(f.lines)}`);
  }
  return lines.join('\n');
}

/** One sentence for the land confirmation, or null. Landing is never blocked. */
export function coverageLandWarning(view: Pick<CoverageView, 'coverage' | 'oldTests'> | null): string | null {
  const r = view?.coverage;
  if (!r || r.status !== 'measured') return null;
  const untested = r.added - r.tested;
  const only = view?.oldTests?.status === 'measured' && view.oldTests.comparable ? view.oldTests.total : 0;
  if (!untested && !only) return null;
  const verb = only === 1 ? 'is' : 'are';
  const text =
    untested && only
      ? `${plural(untested, 'added line')} never ran in the coverage run, and ${only} ${verb} run only by tests this session wrote`
      : untested
        ? `${plural(untested, 'added line')} never ran in the coverage run`
        : `${plural(only, 'added line')} ${verb} run only by tests this session wrote`;
  return `${text}${r.outOfDate ? ' (measured on an earlier checkpoint)' : ''}.`;
}

/**
 * RV-24: a note when evidence cites code the coverage run never ran ("4 of these lines never ran in the coverage
 * run."), or null.
 */
export function citedCodeNote(citation: AcceptanceCitation | null, coverage: CoverageResult | null): string | null {
  if (!citation || citation.kind !== 'code' || !coverage || coverage.status !== 'measured') return null;
  const file = coverage.files.find((f) => f.path === citation.file.replace(/\\/g, '/').replace(/^\.\//, ''));
  if (!file) return null;
  const from = Math.min(citation.from, citation.to);
  const to = Math.max(citation.from, citation.to);
  const never = fromRanges(file.untested).filter((l) => l >= from && l <= to).length;
  if (!never) return null;
  const all = never === to - from + 1;
  return `${all ? (never === 1 ? 'This line' : `All ${never} of these lines`) : `${never} of these lines`} never ran in the coverage run${coverage.outOfDate ? ' (measured on an earlier checkpoint)' : ''}.`;
}
