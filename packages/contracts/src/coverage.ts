import { z } from 'zod';

/**
 * RV-25 Untested changes: which lines this session added were run by the tests, read from a coverage report the
 * repository's own tooling writes (ADE never guesses coverage flags). An optional second run puts back the base
 * versions of the test files (HI-16's held-out trick) to find lines that only this session's own tests run. Results
 * are `coverage.measured` session events; the view is derived from them on request. Kept in its own file so the
 * event union and the IPC list only gain a few lines.
 */

const Id = z.string().min(1).max(200);

export const COVERAGE_LIMITS = {
  /** Files kept in one result. */
  files: 2000,
  /** Line ranges kept per file and kind. */
  ranges: 2000,
  /** Characters of a reason, a report path or a configuration name. */
  text: 1000,
  /** Paths listed as not in the report, or restored for the old-tests run. */
  paths: 500,
  /** Rows of the split by turn. */
  turns: 500,
} as const;

/** The report formats ADE reads; each has its own parser (a Strategy in `@ade/session-core`). */
export const CoverageFormat = z.enum(['lcov', 'istanbul', 'cobertura', 'go']);
export type CoverageFormat = z.infer<typeof CoverageFormat>;

/** Words for each format, as Review and the docs say them. */
export const COVERAGE_FORMAT_LABEL: Record<CoverageFormat, string> = {
  lcov: 'lcov',
  istanbul: 'Istanbul JSON',
  cobertura: 'Cobertura XML',
  go: 'Go coverprofile',
};

/**
 * Where ADE looks for a report when the run configuration names none, in this order, relative to the
 * configuration's folder. The first is the one the "not found" sentence names.
 */
export const COVERAGE_REPORT_PATHS: readonly { path: string; format: CoverageFormat }[] = [
  { path: 'coverage/lcov.info', format: 'lcov' },
  { path: 'lcov.info', format: 'lcov' },
  { path: 'coverage/coverage-final.json', format: 'istanbul' },
  { path: 'coverage/cobertura-coverage.xml', format: 'cobertura' },
  { path: 'coverage.cobertura.xml', format: 'cobertura' },
  { path: 'coverage.xml', format: 'cobertura' },
  { path: 'coverage.out', format: 'go' },
  { path: 'cover.out', format: 'go' },
];

/**
 * `.ade/workspace.yaml`: `coverage` maps a run configuration's name to where its report is written and in which
 * format. Both are optional: without `report` the usual paths are tried, without `format` it is read from the file.
 */
export const CoverageSetting = z.strictObject({
  report: z
    .string()
    .min(1)
    .max(500)
    .refine((p) => !p.split(/[\\/]/).includes('..'), 'must stay inside the repository')
    .optional(),
  format: CoverageFormat.optional(),
});
export type CoverageSetting = z.infer<typeof CoverageSetting>;

/** What a run did: read a report, found none, could not run (with the reason), or found a report it cannot read. */
export const CoverageStatus = z.enum(['measured', 'not-found', 'could-not-run', 'unreadable']);
export type CoverageStatus = z.infer<typeof CoverageStatus>;

/** `coverage`: the session's own tests; `old-tests`: the same with the base versions of the test files put back. */
export const CoverageMode = z.enum(['coverage', 'old-tests']);
export type CoverageMode = z.infer<typeof CoverageMode>;

/** Inclusive 1-based line range in the file at the measured snapshot. */
export const LineRange = z.tuple([z.number().int().positive(), z.number().int().positive()]);
export type LineRange = z.infer<typeof LineRange>;

/**
 * One changed file in a result: `measured` are its added lines the report counts as code (blank lines, comments and
 * braces a tool does not instrument are left out), `untested` the measured lines no test ran.
 */
export const CoverageFileResult = z.object({
  path: z.string().max(COVERAGE_LIMITS.text),
  measured: z.array(LineRange).max(COVERAGE_LIMITS.ranges),
  untested: z.array(LineRange).max(COVERAGE_LIMITS.ranges),
});
export type CoverageFileResult = z.infer<typeof CoverageFileResult>;

/** Lines that never ran, by the turn whose checkpoint first shows them (RV-17's trace). */
export const CoverageTurnRow = z.object({
  kind: z.enum(['agent', 'user', 'unknown']),
  /** 0-based; null for You and Turn unknown. */
  turnIndex: z.number().int().nonnegative().nullable(),
  untested: z.number().int().nonnegative(),
});
export type CoverageTurnRow = z.infer<typeof CoverageTurnRow>;

export const CoverageMeasuredFields = {
  mode: CoverageMode,
  /** The snapshot the run used and its tree: a newer tree in the worktree makes the result out of date. */
  commit: z.string().min(1).max(100),
  tree: z.string().min(1).max(100),
  configId: z.string().max(200).nullable(),
  name: z.string().max(COVERAGE_LIMITS.text),
  /** The report path relative to the repository, as found or as looked for first. */
  report: z.string().max(COVERAGE_LIMITS.text).nullable(),
  format: CoverageFormat.nullable(),
  status: CoverageStatus,
  reason: z.string().max(COVERAGE_LIMITS.text).nullable(),
  exitCode: z.number().int().nullable(),
  durationMs: z.number().int().nonnegative(),
  files: z.array(CoverageFileResult).max(COVERAGE_LIMITS.files),
  /** Changed source files with added lines that the report does not mention at all (not counted either way). */
  notInReport: z.array(z.string().max(COVERAGE_LIMITS.text)).max(COVERAGE_LIMITS.paths),
  turns: z.array(CoverageTurnRow).max(COVERAGE_LIMITS.turns),
  /** For `old-tests`: test files put back to their base version, and test files the session added (left out). */
  restored: z.array(z.string().max(COVERAGE_LIMITS.text)).max(COVERAGE_LIMITS.paths),
  removed: z.array(z.string().max(COVERAGE_LIMITS.text)).max(COVERAGE_LIMITS.paths),
};

/** A file's lines that only this session's own tests run (covered with them, never run with the base tests). */
export const OnlyNewTestsFile = z.object({ path: z.string(), lines: z.array(LineRange), count: z.number().int().nonnegative() });
export type OnlyNewTestsFile = z.infer<typeof OnlyNewTestsFile>;

const ResultBase = z.object({
  status: CoverageStatus,
  reason: z.string().nullable(),
  name: z.string(),
  report: z.string().nullable(),
  format: CoverageFormat.nullable(),
  measuredAt: z.string(),
  durationMs: z.number().int().nonnegative(),
  /** A newer checkpoint (snapshot tree) exists than the one measured. */
  outOfDate: z.boolean(),
});

export const CoverageFileView = z.object({
  path: z.string(),
  measured: z.number().int().nonnegative(),
  untested: z.array(LineRange),
  untestedCount: z.number().int().nonnegative(),
});
export type CoverageFileView = z.infer<typeof CoverageFileView>;

export const CoverageResult = ResultBase.extend({
  added: z.number().int().nonnegative(),
  tested: z.number().int().nonnegative(),
  files: z.array(CoverageFileView),
  notInReport: z.array(z.string()),
  turns: z.array(CoverageTurnRow),
});
export type CoverageResult = z.infer<typeof CoverageResult>;

export const OldTestsResult = ResultBase.extend({
  restored: z.array(z.string()),
  removed: z.array(z.string()),
  /** Lines covered in the coverage run that no base test runs; empty when the trees differ. */
  onlyNew: z.array(OnlyNewTestsFile),
  total: z.number().int().nonnegative(),
  /** The run measured the same snapshot as the coverage result it is compared with. */
  comparable: z.boolean(),
});
export type OldTestsResult = z.infer<typeof OldTestsResult>;

/** What Run coverage would use: the configuration and the report it reads, from `.ade/workspace.yaml` or guessed. */
export const CoveragePlan = z.object({
  configId: z.string(),
  name: z.string(),
  report: z.string().nullable(),
  format: CoverageFormat.nullable(),
  /** `workspace`: named under `coverage` in `.ade/workspace.yaml`; `guessed`: a check or configuration that runs tests. */
  source: z.enum(['workspace', 'guessed']),
});
export type CoveragePlan = z.infer<typeof CoveragePlan>;

export const CoverageJobState = z.enum(['idle', 'queued', 'setup', 'running']);
export type CoverageJobState = z.infer<typeof CoverageJobState>;

export const CoverageView = z.object({
  plan: CoveragePlan.nullable(),
  /** Why there is no plan, in words. */
  planNote: z.string().nullable(),
  coverage: CoverageResult.nullable(),
  oldTests: OldTestsResult.nullable(),
  /** Test files this session added or changed (what Check against old tests puts back). */
  sessionTests: z.array(z.string()),
  state: CoverageJobState,
  running: CoverageMode.nullable(),
  readOnly: z.boolean(),
});
export type CoverageView = z.infer<typeof CoverageView>;

export const CoverageChanged = z.object({ workspaceId: z.string(), sessionId: z.string() });
export type CoverageChanged = z.infer<typeof CoverageChanged>;

export const CoverageInputs = {
  get: z.object({ sessionId: Id }),
  run: z.object({ sessionId: Id, mode: CoverageMode }),
  cancel: z.object({ sessionId: Id }),
  prompt: z.object({ sessionId: Id }),
};

export const CoveragePrompt = z.object({ text: z.string() });
export type CoveragePrompt = z.infer<typeof CoveragePrompt>;
