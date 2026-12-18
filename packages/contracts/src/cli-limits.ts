import { z } from 'zod';
import { AgentId } from './entities.ts';

/**
 * ST-09 CLIs page: the plan limits each coding CLI itself reports when asked, the same numbers as Codex's `/status`
 * and Claude Code's `/usage`. ADE asks the CLI (its own process, signed in through its own flow) and shows the answer;
 * it never reads credentials or the CLIs' files and never calls a usage service itself (docs/DECISIONS.md, "CLI
 * limits (ST-09)").
 */

export const CliLimitWindow = z.object({
  /** The CLI's own name for the window, in words ("5h limit", "Weekly limit", "Weekly (Opus)"). */
  label: z.string().min(1).max(80),
  /** How much of the window is used, 0 to 100, according to the CLI; null when it did not say. */
  usedPercent: z.number().min(0).max(100).nullable(),
  /** ISO time the window resets, according to the CLI. */
  resetsAt: z.string().max(40).nullable(),
});
export type CliLimitWindow = z.infer<typeof CliLimitWindow>;

/**
 * - `ok`: the CLI answered with its limits.
 * - `no-plan`: the CLI answered, but plan limits do not apply (an API key, Bedrock, Vertex, ...).
 * - `signed-out`: the CLI says nobody is signed in.
 * - `not-supported`: this CLI has no command ADE can ask for its limits.
 * - `failed`: asking failed or took too long; `reason` says why.
 */
export const CliLimitsState = z.enum(['ok', 'no-plan', 'signed-out', 'not-supported', 'failed']);
export type CliLimitsState = z.infer<typeof CliLimitsState>;

export const CliLimits = z.object({
  agent: AgentId,
  state: CliLimitsState,
  reason: z.string().max(500).nullable(),
  /** The plan the CLI named ("pro", "max", "plus"), when it did. */
  plan: z.string().max(60).nullable(),
  windows: z.array(CliLimitWindow).max(20),
  /** Credits or extra usage in words ("Credits: 120", "Extra usage: 12 of 50 used"), when the CLI reported them. */
  extra: z.string().max(200).nullable(),
  /** When the CLI answered (or failed). */
  at: z.string(),
});
export type CliLimits = z.infer<typeof CliLimits>;

export const CliLimitsInputs = {
  /** `maxAgeSeconds`: an answer younger than this is returned as it is, without asking the CLI again. */
  get: z.object({ maxAgeSeconds: z.number().int().min(0).max(3600).default(30) }),
};

/** The agents whose CLI ADE can ask for its plan limits. */
export const CLI_LIMITS_ASKABLE: readonly AgentId[] = ['claude-code', 'codex'];
