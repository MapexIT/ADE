import { z } from 'zod';
import { AgentId, SessionState } from './entities.ts';
import { QuotaKind } from './quota.ts';

/**
 * ST-08 Usage per CLI: what each coding CLI used today, in its current limit window and over the last 7 days, as the
 * agents report it over ACP and nothing else. ADE never asks a usage service, never reads credentials and never reads
 * the CLIs' own files for this; every number is "according to the agent", and a number the agent does not report is
 * null ("Not reported"), never 0. Facts per CLI are in docs/DECISIONS.md ("Usage per CLI (ST-08)").
 */

/**
 * The token counts of one turn, from ACP's (unstable) `PromptResponse.usage`, exactly as the agent sent them. Each
 * agent reports them per prompt; Gemini CLI counts cached tokens inside `input`, the others do not (see
 * `USAGE_REPORTING`). Null when the agent sent no counts.
 */
export const TurnTokens = z.object({
  input: z.number().nonnegative().nullable(),
  output: z.number().nonnegative().nullable(),
  cachedRead: z.number().nonnegative().nullable(),
  cachedWrite: z.number().nonnegative().nullable(),
  thought: z.number().nonnegative().nullable(),
  total: z.number().nonnegative().nullable(),
});
export type TurnTokens = z.infer<typeof TurnTokens>;

/** What an agent said about one of its plan's limit windows (Claude Code's `_claude/rateLimit` meta). */
export const LimitWindowStatus = z.enum(['allowed', 'warning', 'rejected']);
export type LimitWindowStatus = z.infer<typeof LimitWindowStatus>;

export const LimitWindow = z.object({
  /** The agent's own id for the window (`five_hour`, `seven_day`, ...). */
  window: z.string().min(1).max(60),
  /** The window's length when ADE knows it for that id; null otherwise. */
  minutes: z.number().int().positive().nullable(),
  status: LimitWindowStatus,
  /** How much of the window is used, 0 to 1, when the agent says. */
  utilization: z.number().min(0).max(1).nullable(),
  /** ISO time the window resets, according to the agent. */
  resetsAt: z.string().nullable(),
});
export type LimitWindow = z.infer<typeof LimitWindow>;

/** What each CLI reports about its usage, verified per installed version (docs/DECISIONS.md). */
export interface UsageReporting {
  /** Token counts per turn (ACP `PromptResponse.usage`). */
  tokens: boolean;
  /** `input` already includes the cached tokens (Gemini CLI), so ADE subtracts them to show uncached input. */
  cachedInInput: boolean;
  /** Cost in US dollars on `usage_update` (cumulative per agent conversation). */
  cost: boolean;
  /**
   * The cost is counted over the stored conversation (OpenCode sums its messages), so it goes on after the agent starts
   * again, and a fork begins with the cost of what it copied. Otherwise each start counts from 0.
   */
  costOfConversation: boolean;
  /** Plan limit windows (status, how much is used, reset) while it works. */
  limitWindows: boolean;
}

export const USAGE_REPORTING: Record<AgentId, UsageReporting> = {
  'claude-code': { tokens: true, cachedInInput: false, cost: true, costOfConversation: false, limitWindows: true },
  codex: { tokens: true, cachedInInput: false, cost: false, costOfConversation: false, limitWindows: false },
  opencode: { tokens: true, cachedInInput: false, cost: true, costOfConversation: true, limitWindows: false },
  gemini: { tokens: true, cachedInInput: true, cost: false, costOfConversation: false, limitWindows: false },
  fake: { tokens: true, cachedInInput: false, cost: true, costOfConversation: false, limitWindows: true },
};

/** Totals over a period. A token or cost field is null when turns ran but none reported it. */
export const UsageTotals = z.object({
  turns: z.number().int().nonnegative(),
  /** SR-12: asides asked (separate read-only runs of the agent); their tokens and cost are in the totals too. */
  asides: z.number().int().nonnegative(),
  sessions: z.number().int().nonnegative(),
  input: z.number().nonnegative().nullable(),
  output: z.number().nonnegative().nullable(),
  cached: z.number().nonnegative().nullable(),
  cost: z.number().nonnegative().nullable(),
  /** Some turns reported tokens and some did not: the token numbers are "at least". */
  partialTokens: z.boolean(),
  partialCost: z.boolean(),
});
export type UsageTotals = z.infer<typeof UsageTotals>;

export const UsageDay = z.object({
  /** Local date, `YYYY-MM-DD`. */
  day: z.string(),
  turns: z.number().int().nonnegative(),
  /** Input, output and cached tokens together; null when turns ran but none reported tokens. */
  tokens: z.number().nonnegative().nullable(),
  cost: z.number().nonnegative().nullable(),
});
export type UsageDay = z.infer<typeof UsageDay>;

export const UsageLiveSession = z.object({
  sessionId: z.string(),
  workspaceId: z.string(),
  title: z.string(),
  state: SessionState,
  contextUsed: z.number().nonnegative().nullable(),
  contextSize: z.number().positive().nullable(),
});
export type UsageLiveSession = z.infer<typeof UsageLiveSession>;

/** A limit the agent reported on a turn (SR-11) whose reset lies ahead. */
export const UsageLimitHit = z.object({ kind: QuotaKind, resetAt: z.string().nullable(), reportedAt: z.string() });
export type UsageLimitHit = z.infer<typeof UsageLimitHit>;

export const CliUsage = z.object({
  agentId: AgentId,
  today: UsageTotals,
  /** The current limit window the agent reported, and the totals since it started (when its length is known). */
  window: LimitWindow.extend({ reportedAt: z.string(), totals: UsageTotals.nullable() }).nullable(),
  /** The limit an agent stopped on (SR-11) that still holds. */
  limit: UsageLimitHit.nullable(),
  /** The last limit reported today, also when it has passed. */
  lastLimitToday: UsageLimitHit.nullable(),
  live: z.array(UsageLiveSession).max(200),
  /** Oldest first, 7 days ending today. */
  history: z.array(UsageDay).length(7),
});
export type CliUsage = z.infer<typeof CliUsage>;

export const UsageView = z.object({
  /** When it was computed (ISO). */
  at: z.string(),
  agents: z.array(CliUsage).max(10),
});
export type UsageView = z.infer<typeof UsageView>;

export const UsageInputs = { get: z.object({}) } as const;
