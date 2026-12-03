import { z } from 'zod';
import { SandboxState } from './entities.ts';

/**
 * SR-12 Ask aside: a side question to a session's own agent that never reaches the running conversation. The
 * answer comes from a second, read-only run of the same agent in a temporary detached worktree of the session's
 * files as they are now, with every permission request refused. Asides are stored as `aside.*` session events and
 * are left out of the timeline, steps, receipts, loops, lessons and Catch up (docs/ARCHITECTURE.md §25).
 */

const Id = z.string().min(1).max(200);

export const ASIDE_LIMITS = {
  /** Asides running at once for one session... */
  perSession: 2,
  /** ...and across ADE. They take no concurrency slot (PL-02). */
  total: 4,
  /** The brief ADE builds, in UTF-8 bytes. */
  briefBytes: 24 * 1024,
  /** Steps listed in words in the brief. */
  steps: 30,
  /** The question, in characters. */
  question: 4000,
  /** The stored answer, in characters (a longer one is cut and says so). */
  answer: 100_000,
  /** One aside gives up after this long. */
  timeoutMs: 10 * 60_000,
} as const;

/** Whose context the aside had: the agent's own conversation (`session/fork`) or a brief ADE built from events. */
export const AsideMode = z.enum(['fork', 'brief']);
export type AsideMode = z.infer<typeof AsideMode>;

/** Where the session stood when the aside was asked: the turn (1-based) and step within it, when known. */
export const AsideAsOf = z.object({
  turn: z.number().int().positive().nullable(),
  step: z.number().int().nonnegative().nullable(),
});
export type AsideAsOf = z.infer<typeof AsideAsOf>;

export const AsideStatus = z.enum(['running', 'answered', 'failed', 'cancelled']);
export type AsideStatus = z.infer<typeof AsideStatus>;

/** Why an aside failed, for the words on its card. */
export const AsideFailure = z.enum(['cancelled', 'not-installed', 'sign-in', 'timeout', 'closed', 'error']);
export type AsideFailure = z.infer<typeof AsideFailure>;

/** One aside as the pane shows it, folded from its events (`asideFold` in session-core). */
export const AsideView = z.object({
  id: z.string(),
  sessionId: z.string(),
  question: z.string(),
  /** The earlier aside this one follows up, when it is a follow-up. */
  followUpOf: z.string().nullable(),
  mode: AsideMode,
  /** What was sent besides the question: the brief, or null when the agent's conversation was the context. */
  context: z.string().nullable(),
  contextBytes: z.number().int().nonnegative(),
  asOf: AsideAsOf,
  askedAt: z.string(),
  sandbox: SandboxState,
  status: AsideStatus,
  /** The answer so far (live while running, from `aside.answered` once stored). */
  answer: z.string(),
  failure: AsideFailure.nullable(),
  reason: z.string().nullable(),
  durationMs: z.number().nonnegative().nullable(),
  /** Input plus output tokens, or null when the agent reported none. */
  tokens: z.number().nonnegative().nullable(),
  costUsd: z.number().nonnegative().nullable(),
  /** Permission requests the aside's agent made, every one refused. */
  refused: z.number().int().nonnegative(),
  pinned: z.boolean(),
});
export type AsideView = z.infer<typeof AsideView>;

/** A piece of a running aside's answer, streamed live and never stored (the whole answer is, at the end). */
export const AsideChunk = z.object({ sessionId: z.string(), asideId: z.string(), text: z.string() });
export type AsideChunk = z.infer<typeof AsideChunk>;

export const AsideAsked = z.object({ asideId: z.string() });
export type AsideAsked = z.infer<typeof AsideAsked>;

export const AsideInputs = {
  /** `followUpOf` makes it another single aside that includes the earlier question and answer. */
  ask: z.object({ sessionId: Id, question: z.string().trim().min(1).max(ASIDE_LIMITS.question), followUpOf: Id.nullable().default(null) }),
  /** The session's aside events, oldest first, for the pane to fold. */
  list: z.object({ sessionId: Id }),
  cancel: z.object({ sessionId: Id, asideId: Id }),
  remove: z.object({ sessionId: Id, asideId: Id }),
  pin: z.object({ sessionId: Id, asideId: Id, on: z.boolean() }),
};
