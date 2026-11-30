import { z } from 'zod';
import { FenceGlob } from './fence.ts';

/**
 * RV-18 Sensitive changes: the parts of a session's diff that deserve a second look, found from Git and stored events
 * with no model call. Kept in its own file so the IPC list only gains a few lines. Secret values are never part of
 * any shape here: a secret finding carries a masked form only.
 */

const Id = z.string().min(1).max(200);

export const SENSITIVE_LIMITS = {
  /** Findings listed per session. */
  findings: 500,
  /** "Expected" path patterns per workspace. */
  expected: 20,
  /** Ids per `sensitive.seen` event. */
  seenIds: 100,
  /** Base manifests read to say whether a dependency is already used. */
  manifests: 200,
  /** Files over this many bytes are flagged and never read. */
  bigFile: 1_048_576,
  /** New web addresses looked up in the base, per session. */
  hosts: 30,
  /** Changed files analysed. */
  files: 2_000,
} as const;

export const SensitiveCategory = z.enum(['dependencies', 'secrets', 'automation', 'agent-config', 'guards', 'files', 'web']);
export type SensitiveCategory = z.infer<typeof SensitiveCategory>;

/** Two weights, always shown in words: "Look closely" and "Worth a look". */
export const SensitiveWeight = z.enum(['close', 'look']);
export type SensitiveWeight = z.infer<typeof SensitiveWeight>;

/**
 * How the change came about. `approved`: the user allowed the command or edit; `rule` and `profile`: a workspace
 * rule or the permission profile answered it; `user`: the user edited the file in ADE; `none`: nothing was asked
 * (with `command` when a command was seen that was never put to the user).
 */
export const SensitiveRoute = z.object({
  kind: z.enum(['approved', 'rule', 'profile', 'user', 'none']),
  command: z.string().max(300).optional(),
  turnIndex: z.number().int().nonnegative().optional(),
});
export type SensitiveRoute = z.infer<typeof SensitiveRoute>;

export const SensitiveSeen = z.enum(['no', 'yes', 'changed']);
export type SensitiveSeen = z.infer<typeof SensitiveSeen>;

export const SensitiveFinding = z.object({
  /**
   * `<slot>.<content>`: two short hashes. The slot (category, kind, path and subject, such as the package name) stays
   * the same while the finding's lines change; the content part (its normalised text) changes with them. "Changed
   * since seen" is a seen id with the same slot and other content.
   */
  id: z.string().min(1).max(80),
  category: SensitiveCategory,
  /** The detector's own name for what it found, for example `dependency-added` or `install-script`. */
  kind: z.string().max(60),
  weight: SensitiveWeight,
  path: z.string().max(4096),
  /** Line on the new side of the diff; null when the finding is about the whole file or a removed line. */
  line: z.number().int().positive().nullable(),
  /** One sentence, for example "Adds dependency left-pad 1.3.0, new to this repository". */
  title: z.string().max(400),
  /** Why it matters or the evidence, in one or two sentences; masked for secrets. */
  detail: z.string().max(600).nullable(),
  /** The turn that introduced it (RV-17 trace); null when ADE cannot tell. */
  turnIndex: z.number().int().nonnegative().nullable(),
  /** The first of the user's prompts that named it. */
  mention: z.object({ turnIndex: z.number().int().nonnegative() }).nullable(),
  route: SensitiveRoute,
  seen: SensitiveSeen,
  /** On a path the workspace marked as expected: listed, never counted. */
  expected: z.boolean(),
  /** npm package name for "Look up in the registry"; null when no look-up applies. */
  lookup: z.string().max(214).nullable(),
});
export type SensitiveFinding = z.infer<typeof SensitiveFinding>;

export const SensitiveView = z.object({
  findings: z.array(SensitiveFinding).max(SENSITIVE_LIMITS.findings),
  /** Findings that count: not seen as they are now and not on an expected path. */
  counted: z.number().int().nonnegative(),
  /** The worktree snapshot the findings were computed from. */
  snapshot: z.string(),
  /** Honest limits of this run, for example that Git does not track executable bits here. */
  notes: z.array(z.string().max(300)).max(10),
});
export type SensitiveView = z.infer<typeof SensitiveView>;

export const SensitiveSettings = z.object({
  /** Categories switched off for this workspace. */
  off: z.array(SensitiveCategory).max(7).default([]),
  /** Paths where such changes are expected: listed but never counted. */
  expected: z.array(FenceGlob).max(SENSITIVE_LIMITS.expected).default([]),
  /** "Look up in the registry": the one action of this feature that reaches the network. Off by default. */
  registryLookup: z.boolean().default(false),
});
export type SensitiveSettings = z.infer<typeof SensitiveSettings>;

export const SensitiveLookupPreview = z.object({
  /** The exact argument array that will run. */
  command: z.array(z.string()).max(10),
  enabled: z.boolean(),
});
export type SensitiveLookupPreview = z.infer<typeof SensitiveLookupPreview>;

export const SensitiveLookupResult = z.object({
  command: z.array(z.string()).max(10),
  /** First-published date as the registry reports it, or null when it did not say. */
  created: z.string().max(100).nullable(),
  versions: z.number().int().nonnegative().nullable(),
  /** Why the look-up did not give an answer, in words. */
  error: z.string().max(400).nullable(),
});
export type SensitiveLookupResult = z.infer<typeof SensitiveLookupResult>;

/** npm's package name rule, so a name can never become an option or a path. */
export const NpmPackageName = z
  .string()
  .min(1)
  .max(214)
  .regex(/^(?:@[a-z0-9~][a-z0-9._~-]*\/)?[a-z0-9~][a-z0-9._~-]*$/, 'not an npm package name');

export const SensitiveInputs = {
  list: z.object({ sessionId: Id }),
  seen: z.object({ sessionId: Id, ids: z.array(z.string().min(1).max(80)).min(1).max(SENSITIVE_LIMITS.seenIds) }),
  settingsGet: z.object({ workspaceId: Id }),
  settingsSet: z.object({ workspaceId: Id, settings: SensitiveSettings }),
  lookupPreview: z.object({ sessionId: Id, name: NpmPackageName }),
  lookup: z.object({ sessionId: Id, name: NpmPackageName }),
};
