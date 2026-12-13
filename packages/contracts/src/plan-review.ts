import { z } from 'zod';

/**
 * AP-13 Plan review: when an agent asks to leave plan mode (an ACP permission request on a `switch_mode` tool call
 * that carries the plan as text), ADE shows the plan as a document the user can comment on. Comments go back through
 * the reject-with-a-note path (AP-03) as one note; approving is an ordinary `permission.decided`. Kept in its own file
 * so the event union and the IPC list only gain a few lines.
 */

export const PLAN_REVIEW_LIMITS = {
  /** Characters of a plan ADE keeps; a longer plan is cut (and the card says so). */
  plan: 200_000,
  /** Comments sent at once. */
  comments: 50,
  /** Characters of a quote, and of a comment. */
  quote: 4000,
  text: 4000,
} as const;

/**
 * One comment on a plan. `quote` is the selected text and `start`/`end` its character offsets in that version of the
 * plan. A comment on the plan as a whole has an empty quote and `start === end`; so has a comment whose quoted text is
 * no longer in the version it was carried to.
 */
export const PlanComment = z
  .object({
    quote: z.string().max(PLAN_REVIEW_LIMITS.quote),
    start: z.number().int().nonnegative(),
    end: z.number().int().nonnegative(),
    text: z.string().trim().min(1).max(PLAN_REVIEW_LIMITS.text),
  })
  .refine((c) => c.end >= c.start, { message: 'A comment ends after it starts.' });
export type PlanComment = z.infer<typeof PlanComment>;

/** `plan_review.commented`: the comments the user sent on one version, recorded just before the request is declined. */
export const PlanReviewCommentedFields = {
  requestId: z.string().min(1).max(200),
  version: z.number().int().min(1),
  comments: z.array(PlanComment).min(1).max(PLAN_REVIEW_LIMITS.comments),
};

/** `sessions.sendPlanComments`: decline the plan with the agent's reject option and one note listing the comments. */
export const SendPlanComments = z.object({
  sessionId: z.string().min(1).max(200),
  requestId: z.string().min(1).max(200),
  comments: z.array(PlanComment).min(1).max(PLAN_REVIEW_LIMITS.comments),
});
export type SendPlanComments = z.infer<typeof SendPlanComments>;

/** Said when the agent offers no option that declines the plan. */
export const NO_PLAN_COMMENTS = 'This agent cannot take plan comments';
