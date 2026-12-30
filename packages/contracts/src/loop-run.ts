import { z } from 'zod';
import { AgentId, PermissionProfile } from './entities.ts';
import { LessonRoute, LessonScope } from './lessons.ts';

/**
 * PL-22 Loops: rounds of agents and checks that repeat until the goal shows. A recipe says what one round does (steps
 * in order, each with its own CLI, or several CLIs taking turns), what counts as done and when to stop. ADE runs the
 * checks itself; an agent's word that it is finished never ends a loop that has one. Every agent step is an ordinary
 * session marked with `Session.loopRunId`; nothing lands from a loop.
 */

const Id = z.string().min(1).max(200);

export const LOOP_LIMITS = {
  steps: 8,
  /** CLIs that take turns in one step. */
  agents: 6,
  rounds: 100,
  /** 24 hours. */
  minutes: 1440,
  /** Runs kept on the page; older ended ones stay in the database until deleted. */
  runs: 50,
  notes: 12,
  noteText: 300,
  protect: 40,
  /** The end of a check's output that is kept with its round. */
  output: 3000,
  summary: 1500,
} as const;

/** One CLI with a model it offers; null is the agent's own default. */
export const LoopAgent = z.object({ agentId: AgentId, modelId: z.string().max(200).nullable() });
export type LoopAgent = z.infer<typeof LoopAgent>;

const stepBase = { id: z.string().regex(/^[a-z0-9-]{1,40}$/), name: z.string().trim().min(1, 'Every step needs a name.').max(60) };
const agentStep = {
  ...stepBase,
  /** Several take turns: every round, or only when the loop is stuck (`turns`). */
  agents: z.array(LoopAgent).min(1).max(LOOP_LIMITS.agents),
  turns: z.enum(['round', 'stuck']),
  /** `fresh`: a new conversation every round. `continue`: each CLI goes on with its own conversation. */
  memory: z.enum(['fresh', 'continue']),
  instructions: z.string().max(4000),
};

export const LoopMetric = z.object({
  /** A regular expression whose first group is the number; empty takes the last number of the output. */
  pattern: z.string().max(200),
  better: z.enum(['higher', 'lower']),
  /** The loop is done once the number reaches it; null goes on until a limit. */
  target: z.number().nullable(),
  /** A smaller change does not count as better. */
  minChange: z.number().nonnegative(),
});
export type LoopMetric = z.infer<typeof LoopMetric>;

export const LoopStep = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('work'), ...agentStep }),
  /** Reads only, and ends with a verdict. */
  z.object({ kind: z.literal('review'), ...agentStep }),
  z.object({ kind: z.literal('check'), ...stepBase, command: z.array(z.string().max(1000)).min(1, 'Every check needs a command.').max(40), cwd: z.string().max(400), minutes: z.number().int().min(1).max(120), metric: LoopMetric.nullable() }),
  /** Done when a Markdown list in the worktree has no unticked box left. */
  z.object({ kind: z.literal('backlog'), ...stepBase, path: z.string().trim().min(1, 'Name the backlog file.').max(400) }),
]);
export type LoopStep = z.infer<typeof LoopStep>;

export const LoopStop = z.object({
  rounds: z.number().int().min(1).max(LOOP_LIMITS.rounds),
  minutes: z.number().int().min(1).max(LOOP_LIMITS.minutes),
  /** Counts only what the agents report. */
  costUsd: z.number().positive().max(10_000).nullable(),
  tokens: z.number().int().positive().max(1_000_000_000).nullable(),
  /** Rounds in a row without progress before the loop pauses and asks. */
  stuck: z.number().int().min(1).max(20),
});
export type LoopStop = z.infer<typeof LoopStop>;

export const LoopRecipe = z.object({
  name: z.string().trim().min(1, 'Give the loop a name.').max(100),
  goal: z.string().trim().min(1, 'Say what the loop should reach.').max(8000),
  steps: z.array(LoopStep).min(1).max(LOOP_LIMITS.steps),
  /** `better`: a round that does not improve the number is taken back. */
  keep: z.enum(['always', 'better']),
  /** Files agents may not change: ADE puts them back before the checks run. New files are allowed. */
  protect: z.array(z.string().trim().min(1).max(300)).max(LOOP_LIMITS.protect),
  /** Minutes between rounds; 0 starts the next at once. */
  everyMinutes: z.number().int().min(0).max(1440),
  stop: LoopStop,
  permissionProfile: PermissionProfile.exclude(['read-only']),
  /** CN-12: Autonomous without a sandbox, confirmed by the user for this loop. */
  fullAccess: z.boolean(),
  /** ED-05: whether agents get the workspace's lessons. */
  lessons: z.boolean(),
});
export type LoopRecipe = z.infer<typeof LoopRecipe>;

export const LoopStepResult = z.object({
  stepId: z.string(),
  name: z.string(),
  kind: z.enum(['work', 'review', 'check', 'backlog']),
  agent: LoopAgent.nullable(),
  sessionId: z.string().nullable(),
  /** `done`: a work step, which passes nothing by itself. */
  status: z.enum(['running', 'done', 'passed', 'failed', 'skipped', 'stopped']),
  /** What the agent said, or the check in one line. */
  summary: z.string(),
  output: z.string(),
  value: z.number().nullable(),
  startedAt: z.string(),
  endedAt: z.string().nullable(),
  tokens: z.number().nullable(),
  costUsd: z.number().nullable(),
});
export type LoopStepResult = z.infer<typeof LoopStepResult>;

export const LoopRound = z.object({
  n: z.number().int().positive(),
  startedAt: z.string(),
  endedAt: z.string().nullable(),
  outcome: z.enum(['running', 'passed', 'not-yet', 'reverted', 'interrupted']),
  /** One sentence for the round, in words. */
  why: z.string(),
  steps: z.array(LoopStepResult),
  /** What this round changed. */
  files: z.number().int().nonnegative(),
  added: z.number().int().nonnegative(),
  removed: z.number().int().nonnegative(),
  /** Snapshot after the round's work, kept under `refs/ade/loops/<run>/`. */
  commit: z.string().nullable(),
  tree: z.string().nullable(),
  /** Protected files an agent changed and ADE put back. */
  restored: z.array(z.string()),
  /** Files that decide how checks run (package.json, a test config) and were changed; nothing was put back. */
  checkFiles: z.array(z.string()),
  progress: z.boolean(),
  /** What the user added for this round. */
  steer: z.string().nullable(),
  /** The user went back to before this round, so nothing builds on it. */
  dropped: z.boolean().optional(),
});
export type LoopRound = z.infer<typeof LoopRound>;

/** PL-23: something an agent said it learned. It stays with the loop unless the user makes it a lesson. */
export const LoopNote = z.object({
  id: z.string(),
  text: z.string().max(LOOP_LIMITS.noteText),
  by: z.enum(['agent', 'user']),
  agentId: AgentId.nullable(),
  sessionId: z.string().nullable(),
  /** The rounds it came up in. */
  rounds: z.array(z.number().int()),
  /** Told to the next rounds. */
  carried: z.boolean(),
  lessonId: z.string().nullable(),
});
export type LoopNote = z.infer<typeof LoopNote>;

export const LoopReason = z.object({
  kind: z.enum(['met', 'rounds', 'minutes', 'cost', 'tokens', 'stuck', 'repeating', 'quota', 'check', 'user', 'closed', 'error']),
  text: z.string(),
});
export type LoopReason = z.infer<typeof LoopReason>;

export const LoopRun = z.object({
  id: z.string(),
  workspaceId: z.string(),
  recipe: LoopRecipe,
  /** `done` was reached or accepted by the user, `stopped` was given up. */
  status: z.enum(['running', 'paused', 'done', 'stopped']),
  reason: LoopReason.nullable(),
  createdAt: z.string(),
  endedAt: z.string().nullable(),
  baseCommit: z.string(),
  /** The work so far: the snapshot of the last kept round. */
  headCommit: z.string(),
  /** Protected files are put back to this commit: the start, or what the user themselves changed since. */
  protectCommit: z.string(),
  /** The session whose worktree holds the kept work; after the end it is the one to review and land. */
  keptSessionId: z.string().nullable(),
  /** The checks before round 1; null when there are none or they have not run yet. */
  baseline: z.array(LoopStepResult).nullable(),
  /** The best number so far (the baseline's at first). */
  best: z.number().nullable(),
  rounds: z.array(LoopRound),
  /** Rounds in a row without progress. */
  stuckRounds: z.number().int().nonnegative(),
  /** How often a round without progress handed a step to the next CLI. */
  handovers: z.number().int().nonnegative(),
  notes: z.array(LoopNote),
  /** What the user wants the next round to know, once. */
  steer: z.string().nullable(),
  /** Pause when the round at work is over. */
  pauseAfter: z.boolean(),
  /** Time spent running before `runningSince`. */
  activeMs: z.number().nonnegative(),
  runningSince: z.string().nullable(),
  /** When the next round of an interval loop starts. */
  nextAt: z.string().nullable(),
  /** Conversations that go on: `<step>:<agent>:<model>` to session. */
  conversations: z.record(z.string(), z.string()),
});
export type LoopRun = z.infer<typeof LoopRun>;

export const LoopAgentChoice = z.object({
  agentId: AgentId,
  label: z.string(),
  /** Why it cannot be chosen now, in words. */
  reason: z.string().nullable(),
  version: z.string().nullable(),
  models: z.array(z.object({ id: z.string(), name: z.string() })),
  fullAccess: z.boolean(),
});
export type LoopAgentChoice = z.infer<typeof LoopAgentChoice>;
export const LoopChoices = z.object({
  agents: z.array(LoopAgentChoice),
  checks: z.array(z.object({ id: z.string(), name: z.string(), command: z.array(z.string()), cwd: z.string(), chosen: z.boolean() })),
  concurrencyCap: z.number().int(),
  sandboxAvailable: z.boolean(),
});
export type LoopChoices = z.infer<typeof LoopChoices>;

export const LoopInputs = {
  workspace: z.object({ workspaceId: Id }),
  run: z.object({ runId: Id }),
  start: z.object({ workspaceId: Id, recipe: LoopRecipe }),
  /** `now` stops the step at work, and its round is not kept; otherwise the round finishes first. */
  pause: z.object({ runId: Id, now: z.boolean() }),
  /** The numbers add to the limits; `fresh` starts new conversations. */
  resume: z.object({ runId: Id, rounds: z.number().int().min(0).max(LOOP_LIMITS.rounds), minutes: z.number().int().min(0).max(LOOP_LIMITS.minutes), costUsd: z.number().min(0).max(10_000), tokens: z.number().int().min(0).max(1_000_000_000), fresh: z.boolean(), steer: z.string().max(2000).nullable() }),
  /** Other steps, CLIs or checks for the rounds to come. Only while paused. */
  change: z.object({ runId: Id, steps: z.array(LoopStep).min(1).max(LOOP_LIMITS.steps) }),
  steer: z.object({ runId: Id, text: z.string().max(2000).nullable() }),
  /** `keepRound` goes back to the end of a round (0: before the first). Only while paused. */
  goBack: z.object({ runId: Id, round: z.number().int().min(0) }),
  notes: z.object({ runId: Id, notes: z.array(z.object({ id: z.string().max(100).nullable(), text: z.string().trim().max(LOOP_LIMITS.noteText), carried: z.boolean() })).max(LOOP_LIMITS.notes * 2) }),
  lesson: z.object({ runId: Id, noteId: Id, text: z.string().trim().min(1).max(500), route: LessonRoute, scope: LessonScope.optional() }),
};

export const LoopChanged = z.object({ workspaceId: z.string(), runId: z.string(), run: LoopRun.nullable() });
export type LoopChanged = z.infer<typeof LoopChanged>;

export const LOOP_NO_LAND = 'This session belongs to a loop that has not ended. Finish the loop first, then land its result.';
