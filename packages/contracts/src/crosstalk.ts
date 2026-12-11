import { z } from 'zod';
import { MarkFill, MarkShape } from './session-identity.ts';

/**
 * CO-16 Crosstalk: workspace awareness for agents, with a human in the loop. ADE serves its own MCP server
 * (`ade-crosstalk`, loopback HTTP, one bearer token per session) so an agent can see its peers' metadata, stake a
 * soft claim on paths and leave a note for a peer. A note never reaches another agent unless the user delivers it.
 * Kept in its own file so the IPC list and the event union only gain a few lines.
 */

const Id = z.string().min(1).max(200);

export const CROSSTALK_LIMITS = {
  /** Paths in one claim, and the characters of each. */
  claimPaths: 20,
  path: 400,
  /** Characters of a claim's reason. */
  reason: 300,
  /** Characters of a note (after redaction). */
  note: 4000,
  /** Peers listed by `list_peers`. */
  peers: 20,
  /** Changed files listed per peer; the rest are counted. */
  files: 100,
  /** Claims listed per peer (the newest). */
  claims: 10,
  /** Characters of the plan entry in progress. */
  planEntry: 200,
  /** Landings and checkout commits listed by `landed_since_my_base`. */
  landed: 30,
  /** Characters of the `to` of a note. */
  to: 200,
} as const;

/** The MCP server's name, as agents and the MCP dialog see it. */
export const CROSSTALK_SERVER = 'ade-crosstalk';
/** The setting that switches it on, per workspace: `crosstalk.forAgents.<workspaceId>`. Off by default. */
export const CROSSTALK_SETTING = 'crosstalk.forAgents';
/** Said wherever a claim is shown. */
export const CLAIM_NOTE = 'A claim, not a lock.';

const ClaimPath = z.string().trim().min(1).max(CROSSTALK_LIMITS.path);

/** The tools' inputs, as the MCP server registers them (raw shapes, so the SDK builds the JSON schema). */
export const CrosstalkToolInputs = {
  whoChanges: { path: ClaimPath.describe('A path relative to the repository, for example src/auth/login.ts') },
  claim: {
    paths: z.array(ClaimPath).min(1).max(CROSSTALK_LIMITS.claimPaths).describe('Paths or patterns (*, **) relative to the repository'),
    reason: z.string().trim().min(1).max(CROSSTALK_LIMITS.reason).describe('Why, in one line'),
  },
  leaveNote: {
    to: z.string().trim().min(1).max(CROSSTALK_LIMITS.to).describe('The peer: its name or session id from list_peers'),
    text: z.string().trim().min(1).max(CROSSTALK_LIMITS.note).describe('The note. The user reads it first and decides whether to deliver it.'),
  },
} as const;

export const CrosstalkFile = z.object({ path: z.string(), added: z.number().int().nonnegative(), removed: z.number().int().nonnegative() });
export type CrosstalkFile = z.infer<typeof CrosstalkFile>;

export const CrosstalkClaim = z.object({ paths: z.array(z.string()), reason: z.string(), at: z.string() });
export type CrosstalkClaim = z.infer<typeof CrosstalkClaim>;

/** One peer as `list_peers` returns it: metadata only, never prompts, messages or diff content. */
export const CrosstalkPeer = z.object({
  sessionId: Id,
  name: z.string(),
  mark: z.object({ shape: MarkShape, fill: MarkFill }),
  agent: z.string(),
  state: z.string(),
  fence: z.array(z.string()),
  planEntry: z.string().nullable(),
  files: z.array(CrosstalkFile),
  moreFiles: z.number().int().nonnegative(),
  claims: z.array(CrosstalkClaim),
});
export type CrosstalkPeer = z.infer<typeof CrosstalkPeer>;

/** What became of a note: the user delivered it (perhaps edited) or dropped it. */
export const NoteOutcome = z.enum(['delivered', 'dropped']);
export type NoteOutcome = z.infer<typeof NoteOutcome>;

/** The fields of the crosstalk session events (spread into `SessionEvent` in events.ts). */
export const CrosstalkEventFields = {
  /** An agent staked a soft claim on paths. Peers see it in `list_peers`. Recorded in the claimant's session. */
  claim: { paths: z.array(ClaimPath).min(1).max(CROSSTALK_LIMITS.claimPaths), reason: z.string().max(CROSSTALK_LIMITS.reason) },
  /** An agent left a note for a peer; it waits in Needs you. Recorded in the sender's session; `text` is redacted. */
  note: { noteId: Id, toSessionId: Id, toName: z.string().max(200), text: z.string().max(CROSSTALK_LIMITS.note) },
  /** The user delivered or dropped a note. Recorded in the sender's session; `text` is what was delivered. */
  noteResolved: { noteId: Id, outcome: NoteOutcome, text: z.string().max(CROSSTALK_LIMITS.note).nullable(), edited: z.boolean() },
} as const;

/** The sender of a delivered note, kept on the target's `user.message`. */
export const NoteFrom = z.object({ sessionId: Id, name: z.string().max(200) });
export type NoteFrom = z.infer<typeof NoteFrom>;

/** A note waiting in Needs you, with what Deliver, Edit and Drop need. */
export const PendingNote = z.object({
  noteId: Id,
  fromSessionId: Id,
  fromName: z.string(),
  toSessionId: Id,
  toName: z.string(),
  text: z.string(),
});
export type PendingNote = z.infer<typeof PendingNote>;

export const CrosstalkInputs = {
  deliver: z.object({ noteId: Id, text: z.string().trim().min(1).max(CROSSTALK_LIMITS.note).optional() }),
  drop: z.object({ noteId: Id }),
} as const;
export const CrosstalkDelivered = z.object({ ok: z.literal(true), queued: z.boolean() });
