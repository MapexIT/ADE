import { z } from 'zod';

/**
 * RV-24 Acceptance evidence: a session's acceptance criteria, the agent's `ade-evidence` block that cites a test or
 * code for each one, and what ADE found when it checked each citation against the newest checkpoint and the stored
 * events. No model call; the same for every agent. Kept in its own file so the IPC list only gains a few lines.
 */

const Id = z.string().min(1).max(200);

export const ACCEPTANCE_LIMITS = {
  /** Criteria per session. */
  criteria: 30,
  /** Characters per criterion. */
  text: 500,
  /** Characters of a test name, a reason, a note or an unreadable line. */
  words: 500,
  /** Characters of a cited path. */
  path: 1000,
  /** Entries kept from one evidence block. */
  entries: 60,
  /** Highest criterion number an entry may carry. */
  number: 999,
} as const;

/** Where the criteria came from: the work item's description, the first prompt (or a Plan task brief), or typed. */
export const AcceptanceSource = z.enum(['work-item', 'prompt', 'typed']);
export type AcceptanceSource = z.infer<typeof AcceptanceSource>;

const Path = z.string().min(1).max(ACCEPTANCE_LIMITS.path);
const Words = z.string().max(ACCEPTANCE_LIMITS.words);

/** One entry of an `ade-evidence` block, as ADE read it. `unreadable` keeps the line as the agent wrote it. */
export const AcceptanceCitation = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('test'), file: Path, name: Words.min(1) }),
  z.object({ kind: z.literal('code'), file: Path, from: z.number().int().positive(), to: z.number().int().positive() }),
  z.object({ kind: z.literal('not-done'), reason: Words }),
  z.object({ kind: z.literal('unreadable'), line: Words }),
]);
export type AcceptanceCitation = z.infer<typeof AcceptanceCitation>;

export const EvidenceEntry = z.object({ number: z.number().int().min(1).max(ACCEPTANCE_LIMITS.number), citation: AcceptanceCitation });
export type EvidenceEntry = z.infer<typeof EvidenceEntry>;

/**
 * What one criterion reads. `checked` is the user's own tick and wins over the rest; the view still says what ADE
 * found underneath it.
 */
export const AcceptanceStatus = z.enum(['shown', 'stale', 'failed', 'not-run', 'code-only', 'broken', 'not-done', 'no-answer', 'unreadable', 'checked']);
export type AcceptanceStatus = z.infer<typeof AcceptanceStatus>;

export const AcceptanceCriterion = z.object({
  /** 1-based, as the request numbers them. */
  number: z.number().int().positive(),
  text: z.string().max(ACCEPTANCE_LIMITS.text),
  status: AcceptanceStatus,
  /** What ADE found, in words ("Shown: node --test a.test.mjs passed after the last change."). */
  detail: z.string().max(2000),
  citation: AcceptanceCitation.nullable(),
  /** Where Open the test / Open the code jumps: a repository path and a 1-based line. */
  target: z.object({ path: Path, line: z.number().int().positive(), changed: z.boolean() }).nullable(),
  /** For `checked`: what ADE found underneath the tick, and the user's note. */
  underlying: AcceptanceStatus.nullable(),
  note: Words.nullable(),
});
export type AcceptanceCriterion = z.infer<typeof AcceptanceCriterion>;

/** `none`: no reply was read yet; `found`: the latest reply had a block; `missing`: the latest asked reply had none. */
export const AcceptanceEvidenceState = z.enum(['none', 'found', 'missing']);
export type AcceptanceEvidenceState = z.infer<typeof AcceptanceEvidenceState>;

export const AcceptanceView = z.object({
  criteria: z.array(AcceptanceCriterion).max(ACCEPTANCE_LIMITS.criteria),
  source: AcceptanceSource.nullable(),
  /** Criteria that read Shown or Checked by you. */
  shown: z.number().int().nonnegative(),
  evidence: AcceptanceEvidenceState,
  /** The turn (0-based) whose closing message the evidence came from. */
  evidenceTurn: z.number().int().nonnegative().nullable(),
  /** At least one criterion cites a test. */
  citedTests: z.number().int().nonnegative(),
});
export type AcceptanceView = z.infer<typeof AcceptanceView>;

export const AcceptanceRunResult = z.object({
  view: AcceptanceView,
  /** One line per run configuration used, e.g. "Tests: ran 1 cited test with a name filter." */
  notes: z.array(z.string().max(1000)).max(40),
});
export type AcceptanceRunResult = z.infer<typeof AcceptanceRunResult>;

export const AcceptanceInputs = {
  get: z.object({ sessionId: Id }),
  set: z.object({ sessionId: Id, criteria: z.array(z.string().trim().min(1).max(ACCEPTANCE_LIMITS.text)).max(ACCEPTANCE_LIMITS.criteria) }),
  check: z.object({ sessionId: Id, number: z.number().int().min(1).max(ACCEPTANCE_LIMITS.criteria), on: z.boolean(), note: z.string().trim().max(ACCEPTANCE_LIMITS.words).nullable() }),
  run: z.object({ sessionId: Id }),
};
