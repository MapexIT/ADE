import { z } from 'zod';
import { AgentId, PermissionProfile } from './entities.ts';
import { SessionIdentity } from './session-identity.ts';

/**
 * HI-16 Bench: replays your own landed sessions on other agents, models and modes so they can be compared on the same
 * tasks. A task is a landed session (its base commit, its first prompt and what landed); a configuration is an agent
 * with a model and a mode it advertised; each attempt is an ordinary session marked with `Session.benchRunId`, scored
 * by ADE without any model call when it ends. Nothing lands from an attempt.
 */

const Id = z.string().min(1).max(200);

export const BENCH_LIMITS = {
  /** Tasks per bench. */
  tasks: 12,
  /** Configurations per bench. */
  configs: 6,
  /** Runs of one task with one configuration. */
  repeats: 3,
  /** Sessions one bench may start (tasks × configurations × repeats). */
  attempts: 36,
  /** Runs kept on the page. */
  runs: 30,
  /** Landed sessions listed as tasks. */
  listed: 100,
  /** Checks chosen per bench. */
  checks: 12,
  /** Time limit per attempt, in minutes. */
  minMinutes: 1,
  maxMinutes: 240,
} as const;

/** The default time limit per attempt, in minutes. */
export const BENCH_DEFAULT_MINUTES = 20;
/** Fewer tasks than this reads "Few tasks". */
export const BENCH_FEW_TASKS = 3;

/** A landed session as the New bench dialog lists it. */
export const BenchTask = z.object({
  /** The landed session's id; the task's id. */
  sessionId: z.string(),
  landingId: z.string().nullable(),
  title: z.string(),
  agentId: AgentId,
  identity: SessionIdentity.nullable(),
  landedAt: z.string(),
  baseCommit: z.string().nullable(),
  /** Paths that landed. */
  paths: z.array(z.string()),
  added: z.number().int().nonnegative(),
  removed: z.number().int().nonnegative(),
  /** The landed patch is still kept under `refs/ade/landings/<id>/` (or the landing commit exists). */
  patchKept: z.boolean(),
  /** Whether it can be chosen; when not, `reason` says why in words. */
  choosable: z.boolean(),
  reason: z.string().nullable(),
  /** Files the first prompt attached. */
  attachments: z.number().int().nonnegative(),
  /** Prompts after the first one (for "Replay my follow-ups too"). */
  followUps: z.number().int().nonnegative(),
  /** What the original took: time working, and reported cost (null when not reported). */
  workingMs: z.number().nonnegative(),
  costUsd: z.number().nullable(),
});
export type BenchTask = z.infer<typeof BenchTask>;

/** What an installed agent advertised the last time ADE started it (models and modes); empty lists when never seen. */
export const BenchAgentChoice = z.object({
  agentId: AgentId,
  label: z.string(),
  installed: z.boolean(),
  /** Why the agent cannot be chosen, in words; null when it can. */
  reason: z.string().nullable(),
  version: z.string().nullable(),
  models: z.array(z.object({ id: z.string(), name: z.string() })),
  modes: z.array(z.object({ id: z.string(), name: z.string() })),
});
export type BenchAgentChoice = z.infer<typeof BenchAgentChoice>;

export const BenchChoices = z.object({
  tasks: z.array(BenchTask).max(BENCH_LIMITS.listed),
  agents: z.array(BenchAgentChoice),
  checks: z.array(z.object({ id: z.string(), name: z.string(), chosen: z.boolean() })),
  /** The PL-02 concurrency cap. */
  concurrencyCap: z.number().int().positive(),
  /** Whether sessions here can be sandboxed (Autonomous needs it). */
  sandboxAvailable: z.boolean(),
  sandboxReason: z.string().nullable(),
});
export type BenchChoices = z.infer<typeof BenchChoices>;

export const BenchConfig = z.object({
  /** Stable within the run, e.g. `c1`. */
  key: z.string().min(1).max(40),
  agentId: AgentId,
  /** Null: the agent's own default. */
  modelId: z.string().max(200).nullable(),
  modeId: z.string().max(200).nullable(),
  /** ED-05 lessons sent with the first prompt. */
  lessons: z.boolean(),
  repeats: z.number().int().min(1).max(BENCH_LIMITS.repeats),
});
export type BenchConfig = z.infer<typeof BenchConfig>;

export const BenchWhere = z.enum(['worktree', 'isolated']);
export type BenchWhere = z.infer<typeof BenchWhere>;

export const BenchOptions = z.object({
  where: BenchWhere,
  permissionProfile: PermissionProfile,
  /** Requests no workspace rule (or profile) answers are refused instead of going to Needs you. */
  refuseUnanswered: z.boolean(),
  /** Also send the original session's later prompts, each after the previous turn ends. */
  followUps: z.boolean(),
  minutes: z.number().int().min(BENCH_LIMITS.minMinutes).max(BENCH_LIMITS.maxMinutes),
  /** Total reported cost limit in US dollars; null for none. Counts reported cost only. */
  costLimitUsd: z.number().positive().max(10_000).nullable(),
  keepWorktrees: z.boolean(),
  /** RV-10 checks run on each attempt's final checkpoint. */
  checkIds: z.array(Id).max(BENCH_LIMITS.checks),
});
export type BenchOptions = z.infer<typeof BenchOptions>;

export const BenchCheckStatus = z.enum(['passes', 'fails', 'could-not-run']);
export type BenchCheckStatus = z.infer<typeof BenchCheckStatus>;

export const BenchCheck = z.object({
  configId: z.string(),
  name: z.string(),
  status: BenchCheckStatus,
  problems: z.number().int().nonnegative(),
  /** Why it could not run, in words. */
  reason: z.string().nullable(),
});
export type BenchCheck = z.infer<typeof BenchCheck>;

export const BenchHeldOut = z.object({
  status: z.enum(['none', 'pass', 'fail', 'could-not-apply', 'could-not-run']),
  /** The test files the landed patch added or changed. */
  files: z.array(z.string()),
  /** Failures the test check reported with the held-out tests. */
  failed: z.number().int().nonnegative(),
  /** The file the attempt changed itself, for "could not apply". */
  clash: z.string().nullable(),
});
export type BenchHeldOut = z.infer<typeof BenchHeldOut>;

export const BenchCloseness = z.object({
  both: z.array(z.string()),
  onlyLanded: z.array(z.string()),
  onlyAttempt: z.array(z.string()),
  /** Landed added lines (whitespace ignored) also added by the attempt. */
  landedAdded: z.number().int().nonnegative(),
  matched: z.number().int().nonnegative(),
});
export type BenchCloseness = z.infer<typeof BenchCloseness>;

export const BenchScore = z.object({
  checks: z.array(BenchCheck),
  heldOut: BenchHeldOut,
  closeness: BenchCloseness,
  size: z.object({ files: z.number().int().nonnegative(), added: z.number().int().nonnegative(), removed: z.number().int().nonnegative() }),
  steering: z.object({
    turns: z.number().int().nonnegative(),
    asked: z.number().int().nonnegative(),
    refused: z.number().int().nonnegative(),
    loops: z.number().int().nonnegative(),
  }),
  receiptOpen: z.number().int().nonnegative(),
  sensitive: z.number().int().nonnegative(),
  /** Changed files outside the landed paths (a virtual CN-10 fence). */
  outsideFence: z.array(z.string()),
  durationMs: z.number().nonnegative(),
  tokens: z.number().nullable(),
  costUsd: z.number().nullable(),
  /** Some turns did not report tokens or cost, so the figure is a lower bound. */
  tokensPartial: z.boolean(),
  costPartial: z.boolean(),
});
export type BenchScore = z.infer<typeof BenchScore>;

export const BenchAttemptStatus = z.enum(['queued', 'running', 'scoring', 'scored', 'stopped', 'failed', 'interrupted', 'cancelled']);
export type BenchAttemptStatus = z.infer<typeof BenchAttemptStatus>;

export const BenchAttempt = z.object({
  id: z.string(),
  taskId: z.string(),
  configKey: z.string(),
  repeat: z.number().int().min(1).max(BENCH_LIMITS.repeats),
  sessionId: z.string().nullable(),
  status: BenchAttemptStatus,
  /** "Stopped: time limit", "Could not run: setup failed", ... in words. */
  note: z.string().nullable(),
  /** What named later history (Worktree only), e.g. "git log --all". Empty when nothing did. */
  laterHistory: z.array(z.string()),
  /** Follow-ups sent so far. */
  followUpsSent: z.number().int().nonnegative(),
  score: BenchScore.nullable(),
  startedAt: z.string().nullable(),
  endedAt: z.string().nullable(),
  /** The attempt's worktree (or isolated copy) was removed when the run ended. */
  removed: z.boolean(),
});
export type BenchAttempt = z.infer<typeof BenchAttempt>;

export const BenchRunStatus = z.enum(['running', 'done', 'stopped', 'interrupted']);
export type BenchRunStatus = z.infer<typeof BenchRunStatus>;

export const BenchRun = z.object({
  id: z.string(),
  workspaceId: z.string(),
  title: z.string(),
  createdAt: z.string(),
  status: BenchRunStatus,
  /** Why the run stopped, in words ("Stopped: the cost limit was reached"). */
  note: z.string().nullable(),
  tasks: z.array(BenchTask),
  configs: z.array(BenchConfig),
  options: BenchOptions,
  attempts: z.array(BenchAttempt).max(BENCH_LIMITS.attempts),
  /** Agent versions when the run started, by agent id. */
  agentVersions: z.record(z.string(), z.string().nullable()),
});
export type BenchRun = z.infer<typeof BenchRun>;

export const BenchStartInput = z.object({
  workspaceId: Id,
  taskIds: z.array(Id).min(1).max(BENCH_LIMITS.tasks),
  configs: z.array(BenchConfig).min(1).max(BENCH_LIMITS.configs),
  options: BenchOptions,
});
export type BenchStartInput = z.infer<typeof BenchStartInput>;

export const BenchCompare = z.object({
  /** The attempt's patch against the task's base. */
  attempt: z.string(),
  /** The landed patch. */
  landed: z.string(),
  truncated: z.boolean(),
});
export type BenchCompare = z.infer<typeof BenchCompare>;

export const BenchChanged = z.object({ workspaceId: z.string(), runId: z.string(), run: BenchRun.nullable() });
export type BenchChanged = z.infer<typeof BenchChanged>;

export const BenchInputs = {
  choices: z.object({ workspaceId: Id }),
  list: z.object({ workspaceId: Id }),
  start: BenchStartInput,
  runAgain: z.object({ runId: Id }),
  stop: z.object({ runId: Id }),
  remove: z.object({ runId: Id }),
  compare: z.object({ runId: Id, attemptId: Id }),
  fork: z.object({ runId: Id, attemptId: Id, prompt: z.string().trim().min(1).max(20_000) }),
};

/** The sentence every refused landing action of a bench attempt says. */
export const BENCH_NO_LAND = 'This session is a bench attempt. Nothing lands from a bench; fork it as a session to keep the work.';
