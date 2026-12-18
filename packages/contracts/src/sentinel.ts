import { z } from 'zod';
import { AgentId } from './entities.ts';

/**
 * CO-17 Sentinel: watched Shortcut stories, GitHub issues, pull requests and project items. ADE looks at each one
 * once a minute and starts a session when something on it needs work.
 */

const Id = z.string().min(1).max(200);

/** Settings key: which CLI handles watched items, what it may do without asking, and whether it may comment. */
export const SENTINEL_SETTING = 'sentinel';
/** Settings key: closing the window only hides it, always (also with no session running). */
export const ALWAYS_ON_SETTING = 'app.alwaysOn';

export const SENTINEL_LIMITS = {
  /** Time between two looks at a watched item. */
  pollMs: 60_000,
  /** Watched items at once. */
  watches: 50,
  /** Days an activity entry is kept. */
  activityDays: 30,
  /** Messages the Sentinel sends by itself to one item's session in an hour; more wait for the user. */
  perHour: 12,
  /** Characters of one comment passed on to the agent. */
  comment: 6000,
  /** Characters of a description passed on. */
  body: 8000,
  /** Changes held back for the user, per item. */
  held: 20,
} as const;

export const SentinelSettings = z.object({
  agentId: AgentId.default('claude-code'),
  permissionProfile: z.enum(['ask', 'auto-edit', 'read-only']).default('auto-edit'),
  /** The agent may answer on the item; ADE posts the comment and signs it. */
  comments: z.boolean().default(true),
});
export type SentinelSettings = z.infer<typeof SentinelSettings>;

export const SentinelSource = z.enum(['github', 'shortcut']);
export type SentinelSource = z.infer<typeof SentinelSource>;

/** `draft` is a GitHub project item without an issue or pull request behind it. */
export const SentinelKind = z.enum(['issue', 'pull', 'draft', 'story']);
export type SentinelKind = z.infer<typeof SentinelKind>;

/** Something that can be watched, as the picker lists it. */
export const SentinelItem = z.object({
  source: SentinelSource,
  kind: SentinelKind,
  /** "owner/repo#12", "sc-123", or a draft's project and title. */
  ref: z.string().min(1).max(300),
  title: z.string().max(1000),
  url: z.string().url().max(2000),
  state: z.string().max(200),
  /** "owner/repo" for issues and pull requests. */
  repo: z.string().max(200).nullable(),
  /** The project item's id on GitHub, when it was picked from a project. */
  projectItemId: z.string().max(200).nullable(),
  /** The project it was picked from. */
  project: z.string().max(300).nullable(),
});
export type SentinelItem = z.infer<typeof SentinelItem>;

/** What can happen on a watched item. `state` is only logged; the others start work. */
export const SentinelChangeType = z.enum(['comment', 'review', 'edited', 'ci-failed', 'conflict', 'state']);
export type SentinelChangeType = z.infer<typeof SentinelChangeType>;

export const SentinelChange = z.object({
  type: SentinelChangeType,
  /** One line, for the list and the activity log. */
  summary: z.string(),
  author: z.string().nullable(),
  /** False when the author has no write access to the repository: the change waits for the user. */
  trusted: z.boolean(),
  /** What the agent is given. */
  detail: z.string(),
  url: z.string().nullable(),
});
export type SentinelChange = z.infer<typeof SentinelChange>;

export const SentinelPull = z.object({
  headRef: z.string(),
  headSha: z.string(),
  baseRef: z.string(),
  /** The head branch lives in another repository; ADE does not push there. */
  fork: z.boolean(),
  /** `unfinished`: a check was cancelled, or waits for someone to let it run. */
  ci: z.enum(['passing', 'failing', 'pending', 'unfinished', 'none']),
  conflict: z.boolean(),
  /** GitHub says the reviews it needs are there. Missing on items read before ADE asked for it. */
  approved: z.boolean().optional(),
});
export type SentinelPull = z.infer<typeof SentinelPull>;

export const SentinelWatch = SentinelItem.extend({
  id: Id,
  workspaceId: Id,
  workspaceName: z.string(),
  /** The session that handles the item; null until something happened. */
  session: z.object({ id: Id, title: z.string(), state: z.string(), live: z.boolean() }).nullable(),
  createdAt: z.string(),
  lastPollAt: z.string().nullable(),
  lastChangeAt: z.string().nullable(),
  /** Why the last look failed, in words. */
  problem: z.string().nullable(),
  pull: SentinelPull.nullable(),
  held: z.array(SentinelChange.pick({ type: true, summary: true, author: true, url: true })),
  /**
   * Stop was pressed and the session is not over yet: nothing new is picked up, and the session ends with its task.
   * `waits` says why it did not: it has work that is nowhere else, or it was interrupted.
   */
  stopping: z.object({ waits: z.enum(['changes', 'interrupted']).nullable() }).nullable(),
});
export type SentinelWatch = z.infer<typeof SentinelWatch>;

export const SentinelView = z.object({
  watches: z.array(SentinelWatch),
  /** Pull requests opened from a Sentinel session: merged on GitHub only, like a watched one. */
  pulls: z.array(z.string()).default([]),
});
export type SentinelView = z.infer<typeof SentinelView>;

export const SentinelRepo = z.object({ name: z.string(), private: z.boolean(), open: z.boolean() });
export type SentinelRepo = z.infer<typeof SentinelRepo>;

export const SentinelProject = z.object({ id: z.string(), title: z.string(), owner: z.string(), url: z.string() });
export type SentinelProject = z.infer<typeof SentinelProject>;

/** The repositories a session for an item could work in. */
export const SentinelHomes = z.object({
  workspaces: z.array(z.object({ id: Id, name: z.string(), matches: z.boolean() })),
});
export type SentinelHomes = z.infer<typeof SentinelHomes>;

/** Which list the picker wants. */
export const SentinelListInput = z.discriminatedUnion('from', [
  z.object({ from: z.literal('repo'), repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/), kind: z.enum(['issue', 'pull']) }),
  z.object({ from: z.literal('project'), projectId: Id }),
  z.object({ from: z.literal('shortcut') }),
]);
export type SentinelListInput = z.infer<typeof SentinelListInput>;

export const SentinelActivityType = z.enum(['watch', 'change', 'held', 'session', 'comment', 'push', 'problem']);
export type SentinelActivityType = z.infer<typeof SentinelActivityType>;

export const SentinelActivity = z.object({
  id: z.number().int(),
  at: z.string(),
  type: SentinelActivityType,
  /** What was done, on whose behalf and with which CLI. */
  message: z.string(),
  ref: z.string(),
  url: z.string().nullable(),
  sessionId: z.string().nullable(),
  user: z.string().nullable(),
  agent: z.string().nullable(),
});
export type SentinelActivity = z.infer<typeof SentinelActivity>;

export const SentinelActivityQuery = z.object({
  types: z.array(SentinelActivityType).max(10).default([]),
  /** Entries older than this id. */
  before: z.number().int().positive().nullable().default(null),
  limit: z.number().int().min(1).max(200).default(100),
});
export type SentinelActivityQuery = z.input<typeof SentinelActivityQuery>;

export const SentinelActivityPage = z.object({ entries: z.array(SentinelActivity), more: z.boolean() });
export type SentinelActivityPage = z.infer<typeof SentinelActivityPage>;
