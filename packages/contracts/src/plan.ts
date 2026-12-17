import { z } from 'zod';
import { AgentId, PermissionProfile, SessionState } from './entities.ts';
import { FenceGlobs } from './fence.ts';

/**
 * PL-08 Plan: a goal split into tasks that each become an ordinary session. A plan is a YAML file in
 * `.ade/plans/` of the checkout; everything else (waves, states, evidence, overlaps) is derived and never written to
 * the file. Kept in its own file so the IPC list only gains a few lines.
 */

const Id = z.string().min(1).max(200);

export const PLAN_LIMITS = {
  tasks: 60,
  after: 20,
  checks: 20,
  title: 200,
  brief: 20_000,
  goal: 20_000,
  notes: 2_000,
  /** Room for the longest prompt a valid task builds: brief, goal, notes, 20 paths and 20 checks at their limits. */
  prompt: 60_000,
  /** Files named under "Show files" for one overlap. */
  examples: 20,
  attempts: 50,
  outside: 50,
  receiptItems: 20,
  plans: 200,
  /** Tracked files read for the overlap forecast. */
  files: 100_000,
  /** Characters of an agent's draft reply kept. */
  reply: 200_000,
} as const;

/** A task id: short, so cards and sentences ("Run T3 first") stay readable. */
export const PlanTaskId = z
  .string()
  .trim()
  .regex(/^[A-Za-z][A-Za-z0-9_-]{0,39}$/, 'use a letter, then letters, digits, - or _ (at most 40 characters)');
export type PlanTaskId = z.infer<typeof PlanTaskId>;

/** The file name of a plan inside `.ade/plans/`. */
export const PlanFileName = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}\.ya?ml$/, 'use letters, digits, dots, dashes and underscores, ending in .yaml');
export type PlanFileName = z.infer<typeof PlanFileName>;

export const PlanDoneWhen = z
  .object({
    /** Run configuration names (RV-10 checks); evidence comes from their runs in the task's session. */
    checks: z.array(z.string().trim().min(1).max(200)).max(PLAN_LIMITS.checks).default([]),
    notes: z.string().max(PLAN_LIMITS.notes).optional(),
  })
  .strict();
export type PlanDoneWhen = z.infer<typeof PlanDoneWhen>;

export const PlanTask = z
  .object({
    id: PlanTaskId,
    title: z.string().trim().min(1).max(PLAN_LIMITS.title),
    /** The prompt the task's session starts from. */
    brief: z.string().max(PLAN_LIMITS.brief).default(''),
    /** Fence patterns (CN-10): the paths the task may change. */
    paths: FenceGlobs.default([]),
    /** Tasks that must land before this one starts. */
    after: z.array(PlanTaskId).max(PLAN_LIMITS.after).default([]),
    doneWhen: PlanDoneWhen.default({ checks: [] }),
    agent: AgentId.optional(),
    /** Written by "Mark done in file" for a landed task; the task then reads Landed without a session. */
    done: z.boolean().optional(),
  })
  .strict();
export type PlanTask = z.infer<typeof PlanTask>;

export const PlanFile = z
  .object({
    version: z.literal(1),
    title: z.string().trim().min(1).max(PLAN_LIMITS.title),
    goal: z.string().max(PLAN_LIMITS.goal).default(''),
    tasks: z.array(PlanTask).max(PLAN_LIMITS.tasks),
  })
  .strict();
export type PlanFile = z.infer<typeof PlanFile>;

/** Derived from the task's sessions; never stored in the file. */
export const PlanTaskState = z.enum(['blocked', 'ready', 'queued', 'working', 'needs-you', 'to-review', 'landed']);
export type PlanTaskState = z.infer<typeof PlanTaskState>;

/** A mistake in the plan that blocks Save: a duplicate id, an unknown prerequisite or a cycle. */
export const PlanProblem = z.object({ taskId: z.string().nullable(), message: z.string() });
export type PlanProblem = z.infer<typeof PlanProblem>;

/** "Done when" evidence for one named check, from `run.finished` events of the task's session. */
export const PlanCheckStatus = z.enum(['passes', 'fails', 'out-of-date', 'not-run', 'not-found']);
export type PlanCheckStatus = z.infer<typeof PlanCheckStatus>;

export const PlanCheckEvidence = z.object({
  name: z.string(),
  status: PlanCheckStatus,
  exitCode: z.number().int().nullable(),
  /** When the latest run finished; null when it never ran. */
  at: z.string().nullable(),
});
export type PlanCheckEvidence = z.infer<typeof PlanCheckEvidence>;

export const PlanEvidence = z.object({
  sessionId: z.string(),
  checks: z.array(PlanCheckEvidence).max(PLAN_LIMITS.checks),
  /** Changed files outside the task's paths (open fence crossings). */
  outside: z.array(z.string()).max(PLAN_LIMITS.outside),
  receiptItems: z.array(z.string()).max(PLAN_LIMITS.receiptItems),
  /** Every named check passed after the last change (and at least one is named). */
  complete: z.boolean(),
});
export type PlanEvidence = z.infer<typeof PlanEvidence>;

export const PlanAttempt = z.object({
  sessionId: z.string(),
  agentId: z.string(),
  title: z.string(),
  state: SessionState,
  createdAt: z.string(),
  /** Started on top of another task's unlanded result. */
  onTopOf: z.object({ taskId: z.string(), sessionId: z.string() }).nullable(),
});
export type PlanAttempt = z.infer<typeof PlanAttempt>;

export const PlanOverlap = z.object({
  taskId: z.string(),
  /** Tracked files both tasks' paths match. */
  files: z.number().int().positive(),
  examples: z.array(z.string()).max(PLAN_LIMITS.examples),
});
export type PlanOverlap = z.infer<typeof PlanOverlap>;

/** A blocked task whose one unlanded prerequisite has finished can start on that session's last checkpoint. */
export const PlanOnTop = z.object({ taskId: z.string(), sessionId: z.string(), checkpoint: z.string() });
export type PlanOnTop = z.infer<typeof PlanOnTop>;

export const PlanTaskView = z.object({
  task: PlanTask,
  state: PlanTaskState,
  /** 1 for tasks without prerequisites; 0 when an error (cycle, unknown prerequisite) leaves it without a wave. */
  wave: z.number().int().nonnegative(),
  /** Prerequisites that have not landed. */
  blockedBy: z.array(z.string()).max(PLAN_LIMITS.after),
  attempts: z.array(PlanAttempt).max(PLAN_LIMITS.attempts),
  evidence: PlanEvidence.nullable(),
  overlaps: z.array(PlanOverlap).max(PLAN_LIMITS.tasks),
  onTop: PlanOnTop.nullable(),
  /** The current attempt sits on this task's unlanded result: land that one first. */
  landAfter: z.string().nullable(),
});
export type PlanTaskView = z.infer<typeof PlanTaskView>;

export const PlanCounts = z.object({
  total: z.number().int().nonnegative(),
  landed: z.number().int().nonnegative(),
  working: z.number().int().nonnegative(),
  needsYou: z.number().int().nonnegative(),
  toReview: z.number().int().nonnegative(),
  queued: z.number().int().nonnegative(),
  ready: z.number().int().nonnegative(),
  blocked: z.number().int().nonnegative(),
});
export type PlanCounts = z.infer<typeof PlanCounts>;

/** SHA-256 of a plan file's bytes, in hex: what Save compares to notice that the file changed on disk. */
export const PlanHash = z.string().regex(/^[0-9a-f]{64}$/);

/** The message a refused Save or Mark done carries when the plan file changed on disk (error code `conflict`). */
export const PLAN_CONFLICT_MESSAGE = 'This plan changed on disk since you opened it.';

export const PlanView = z.object({
  /** Null for a draft that has never been saved. */
  path: PlanFileName.nullable(),
  /** The hash of the file this view was read from or written to; null for a draft or a forecast of unsaved edits. */
  hash: PlanHash.nullable(),
  plan: PlanFile,
  problems: z.array(PlanProblem).max(200),
  waves: z.number().int().nonnegative(),
  tasks: z.array(PlanTaskView).max(PLAN_LIMITS.tasks),
  counts: PlanCounts,
  /** The workspace's run configuration names, the checks a task can name. */
  checks: z.array(z.string()).max(500),
  /** The tracked files the overlap forecast read; null when Git could not list them. */
  forecast: z.object({ files: z.number().int().nonnegative(), truncated: z.boolean() }).nullable(),
});
export type PlanView = z.infer<typeof PlanView>;

export const PlanListItem = z.object({
  path: PlanFileName,
  title: z.string(),
  tasks: z.number().int().nonnegative(),
  landed: z.number().int().nonnegative(),
  /** Why the file could not be read, in words. */
  error: z.string().nullable(),
});
export type PlanListItem = z.infer<typeof PlanListItem>;

export const PlanAgentHint = z.object({ agentId: AgentId, text: z.string() });
export type PlanAgentHint = z.infer<typeof PlanAgentHint>;

/** What Start task shows before anything starts. */
export const PlanStartPreview = z.object({
  taskId: z.string(),
  title: z.string(),
  agentId: AgentId.nullable(),
  prompt: z.string(),
  /** Scorecard history per agent with at least five ended sessions in the task's area; never a ranking. */
  hints: z.array(PlanAgentHint).max(10),
  onTop: PlanOnTop.nullable(),
  /** The prompt when started on top of `onTop`. */
  onTopPrompt: z.string().nullable(),
  startable: z.boolean(),
  reason: z.string().nullable(),
});
export type PlanStartPreview = z.infer<typeof PlanStartPreview>;

export const PlanStartTask = z.object({
  taskId: PlanTaskId,
  agentId: AgentId,
  profile: PermissionProfile,
  /** A branch or commit to start from; left out, the checkout's HEAD. Ignored with `onTopOf`. */
  baseRef: z.string().trim().min(1).max(200).optional(),
  /** Start on this session's last checkpoint (a prerequisite's unlanded result). */
  onTopOf: Id.optional(),
  prompt: z.string().trim().min(1).max(PLAN_LIMITS.prompt),
});
export type PlanStartTask = z.infer<typeof PlanStartTask>;

export const PlanStarted = z.object({
  started: z.array(z.object({ taskId: z.string(), sessionId: z.string(), state: SessionState })).max(PLAN_LIMITS.tasks),
  /** Tasks of a wave that did not start, with the reason; the others run. */
  failed: z.array(z.object({ taskId: z.string(), error: z.string() })).max(PLAN_LIMITS.tasks).optional(),
});
export type PlanStarted = z.infer<typeof PlanStarted>;

export const PlanDraft = z.object({
  /** The validated plan, unsaved; null when the reply held no valid plan. */
  plan: PlanFile.nullable(),
  /** Why the reply is not a valid plan, or the plan's own problems. */
  problems: z.array(z.string()).max(200),
  reply: z.string(),
});
export type PlanDraft = z.infer<typeof PlanDraft>;

export const PlanChanged = z.object({ workspaceId: z.string(), path: z.string().nullable() });
export type PlanChanged = z.infer<typeof PlanChanged>;

const Ws = { workspaceId: Id };
export const PlanInputs = {
  list: z.object(Ws),
  get: z.object({ ...Ws, path: PlanFileName }),
  /** Waves, states, problems and the overlap forecast for a plan as edited (saved or not). */
  forecast: z.object({ ...Ws, path: PlanFileName.nullable(), plan: PlanFile }),
  /**
   * `expectedHash`: the `hash` of the file as the page loaded it. When the file on disk no longer matches, Save is
   * refused with the code `conflict`; null or left out (Overwrite) writes without the check.
   */
  save: z.object({ ...Ws, path: PlanFileName, plan: PlanFile, create: z.boolean().default(false), expectedHash: PlanHash.nullable().optional() }),
  delete: z.object({ ...Ws, path: PlanFileName }),
  startPreview: z.object({ ...Ws, path: PlanFileName, taskIds: z.array(PlanTaskId).min(1).max(PLAN_LIMITS.tasks) }),
  start: z.object({ ...Ws, path: PlanFileName, tasks: z.array(PlanStartTask).min(1).max(PLAN_LIMITS.tasks) }),
  link: z.object({ ...Ws, path: PlanFileName, taskId: PlanTaskId, sessionId: Id }),
  unlink: z.object({ sessionId: Id }),
  draft: z.object({ ...Ws, agentId: AgentId, goal: z.string().trim().min(1).max(PLAN_LIMITS.goal) }),
  markDone: z.object({ ...Ws, path: PlanFileName, taskId: PlanTaskId, expectedHash: PlanHash.nullable().optional() }),
};
