import { z } from 'zod';
import { AgentId } from './entities.ts';

/**
 * SR-11 Usage limit: wait or switch. What an agent printed when it stopped on a usage limit, a rate limit, an
 * overloaded service or no credit left, the resume the user armed, and the agent-wide state across sessions. Named
 * `quota` because `limit` is HI-04's session limits. ADE never asks a usage service and never reads credentials:
 * every time here is "according to the agent". Kept in its own file so the IPC list only gains a few lines.
 */

const Id = z.string().min(1).max(200);

export const QUOTA_LIMITS = {
  /** The agent's sentence kept in an event, after secrets and email addresses are masked. */
  quote: 300,
  /** The message an armed resume sends. */
  message: 2_000,
  /** Extra wording patterns in Settings. */
  patterns: 10,
  patternLength: 200,
  /** Tries after the first resume when "If it fails again" is ticked. */
  retries: 3,
  /** A normal turn end is read only when the agent's whole reply is shorter than this. */
  messageChars: 400,
  /** A resume that fires later than this after its time (ADE closed, machine asleep) is not sent. */
  missedAfterMinutes: 60,
  /** The hand-off note `sessions.handOff` accepts. */
  brief: 10_000,
} as const;

/** `usage`: the plan's allowance is used up until a reset; `rate`: too many requests, wait briefly; `busy`: the
 * service is overloaded; `credit`: no credit left, waiting does not help. */
export const QuotaKind = z.enum(['usage', 'rate', 'busy', 'credit']);
export type QuotaKind = z.infer<typeof QuotaKind>;

/** Where a finding came from: the turn's error, the agent's short closing message, or the user's "Mark as usage limit". */
export const QuotaConfidence = z.enum(['error', 'message', 'manual']);
export type QuotaConfidence = z.infer<typeof QuotaConfidence>;

export const QuotaFinding = z.object({
  kind: QuotaKind,
  /** ISO time the agent's text gives for the reset; null when it gives none. */
  resetAt: z.string().nullable(),
  /** The text named no time zone, so its clock time was read in local time. */
  localAssumed: z.boolean(),
  quote: z.string().max(QUOTA_LIMITS.quote),
  confidence: QuotaConfidence,
});
export type QuotaFinding = z.infer<typeof QuotaFinding>;

/** Why an armed resume (or the whole card) went away. */
export const QuotaCancelReason = z.enum([
  'user',
  /** The time passed while ADE was not running, or the machine woke more than an hour late. */
  'missed',
  'handed-off',
  'not-a-limit',
  /** The user sent a message by hand before the time, or a queued message ended without a limit. */
  'continued',
  /** The session was landed or discarded. */
  'ended',
]);
export type QuotaCancelReason = z.infer<typeof QuotaCancelReason>;

export const QuotaReached = z.object({
  /** The `quota.reached` event's sequence number: the card's identity. */
  seq: z.number().int().nonnegative(),
  ts: z.string(),
  turnId: z.string().nullable(),
  agentId: AgentId,
  kind: QuotaKind,
  resetAt: z.string().nullable(),
  localAssumed: z.boolean(),
  quote: z.string(),
  confidence: QuotaConfidence,
});
export type QuotaReached = z.infer<typeof QuotaReached>;

export const QuotaArmed = z.object({
  reachedSeq: z.number().int().nonnegative(),
  at: z.string(),
  message: z.string(),
  retriesLeft: z.number().int().min(0).max(QUOTA_LIMITS.retries),
});
export type QuotaArmed = z.infer<typeof QuotaArmed>;

export const QuotaSessionView = z.object({
  /** The limit the session stopped on, until a later turn ends without one, it is handed off or dismissed. */
  reached: QuotaReached.nullable(),
  armed: QuotaArmed.nullable(),
  /** The armed time passed while ADE was not running; nothing was sent. */
  missed: z.boolean(),
  /** How many resumes were sent for the current limit. */
  attempts: z.number().int().nonnegative(),
});
export type QuotaSessionView = z.infer<typeof QuotaSessionView>;

/** The newest limit an agent reported whose reset lies ahead, and the sessions it stopped. */
export const AgentQuota = z.object({
  agentId: AgentId,
  kind: QuotaKind,
  resetAt: z.string().nullable(),
  reportedAt: z.string(),
  sessions: z.array(z.string()).max(500),
});
export type AgentQuota = z.infer<typeof AgentQuota>;

const validPattern = (p: string) => {
  try {
    new RegExp(p, 'i');
    return true;
  } catch {
    return false;
  }
};

/** Stored under the settings key `quota`; read with `QuotaSettings.parse(value ?? {})`. */
export const QuotaSettings = z.object({
  /** Minutes added to the reset time the agent gave. */
  marginMinutes: z.number().int().min(0).max(30).default(2),
  /** Extra wording that marks a usage limit, as case-insensitive regular expressions. */
  patterns: z
    .array(z.string().trim().min(1).max(QUOTA_LIMITS.patternLength).refine(validPattern, { message: 'This is not a valid regular expression.' }))
    .max(QUOTA_LIMITS.patterns)
    .default([]),
  /** One desktop notification per agent and reset window. */
  notify: z.boolean().default(true),
});
export type QuotaSettings = z.infer<typeof QuotaSettings>;

const At = z.iso.datetime({ offset: true });

export const QuotaInputs = {
  get: z.object({ sessionId: Id }),
  agents: z.object({}),
  armed: z.object({}),
  arm: z.object({
    sessionId: Id,
    at: At,
    message: z.string().trim().min(1).max(QUOTA_LIMITS.message),
    retries: z.number().int().min(0).max(QUOTA_LIMITS.retries),
  }),
  armAll: z.object({ agentId: AgentId, at: At }),
  cancel: z.object({ sessionId: Id }),
  resumeNow: z.object({ sessionId: Id, message: z.string().trim().min(1).max(QUOTA_LIMITS.message) }),
  mark: z.object({ sessionId: Id, kind: QuotaKind, resetAt: At.nullable() }),
  dismiss: z.object({ sessionId: Id }),
  switchPreview: z.object({ sessionId: Id }),
  settingsGet: z.object({}),
  settingsSet: QuotaSettings,
} as const;

export const SwitchAgent = z.object({
  agentId: AgentId,
  /** Installed and signed in, as far as ADE can tell. */
  ready: z.boolean(),
  /** Why it is not ready, in words. */
  reason: z.string().nullable(),
  quota: AgentQuota.nullable(),
});
export type SwitchAgent = z.infer<typeof SwitchAgent>;

export const SwitchPreview = z.object({
  /** The editable brief: WA-13's fresh-start brief with the cut-off section first. */
  text: z.string(),
  /** The files changed in the cut-off turn. */
  cutOffFiles: z.array(z.string()).max(500),
  agents: z.array(SwitchAgent).max(20),
});
export type SwitchPreview = z.infer<typeof SwitchPreview>;

/** A session with a resume armed, for the Sessions list (most sessions have no loaded view). */
export const ArmedResume = z.object({ sessionId: z.string(), at: z.string() });
export type ArmedResume = z.infer<typeof ArmedResume>;

export const QuotaChanged = z.object({ sessionId: z.string() });
