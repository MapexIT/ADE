import { z } from 'zod';

/**
 * HI-17: remote workspaces over SSH. The repository, its worktrees, Git, the agents and terminals live on another
 * machine; ADE reaches it with the system `ssh` and the user's own config, keys and agent. ADE never reads a key.
 * When ssh asks for a password, passphrase or code on a connection the user started, ADE shows ssh's prompt in its
 * sign-in dialog and passes the answer to ssh; the answer is kept nowhere.
 */

/** `alias`, `host`, `user@host` or either with `:port` (checked again by `parseDestination` in the host). */
export const RemoteHost = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .regex(/^[^\s-][^\s]*$/, 'a host name or SSH alias, without spaces');
export type RemoteHost = z.infer<typeof RemoteHost>;

/** A POSIX path on the remote machine; `~` and `~/...` mean its home folder. */
export const RemotePath = z.string().trim().min(1).max(4096);

/** Where a remote workspace lives. */
export const RemoteLocation = z.object({ host: RemoteHost, path: z.string() });
export type RemoteLocation = z.infer<typeof RemoteLocation>;

/** `disconnected`: the user pressed Disconnect, and ADE does not reconnect until they press Connect. */
export const RemoteConnectionKind = z.enum(['idle', 'connecting', 'connected', 'waiting', 'failed', 'disconnected']);
export type RemoteConnectionKind = z.infer<typeof RemoteConnectionKind>;
export const RemoteFailureAction = z.enum(['trust-host', 'host-changed', 'sign-in', 'install-node', 'update-node', 'check-host', 'retry']);
export type RemoteFailureAction = z.infer<typeof RemoteFailureAction>;

/** One host's connection, in words (the marker, banners and the dialog read it). */
export const RemoteStatus = z.object({
  host: z.string(),
  kind: RemoteConnectionKind,
  words: z.string(),
  /** What helps when `kind` is `failed`. */
  action: RemoteFailureAction.nullable(),
  /** When `kind` is `waiting`: when the next attempt starts (ms since the epoch), for a live countdown. */
  retryAt: z.number().nullable().default(null),
  /** When `kind` is `connecting` or `waiting`: the attempt in this run of retries (1-based). */
  attempt: z.number().int().positive().nullable().default(null),
  /** When `kind` is `waiting`: why the last attempt failed or the connection was lost. */
  reason: z.string().nullable().default(null),
  /** When `kind` is `waiting`: true when an open connection was lost (not a failed attempt). */
  wasConnected: z.boolean().default(false),
  /** The last round trip to ADE's helper on this connection, in ms (when it opened or at the last check). */
  latencyMs: z.number().nonnegative().nullable().default(null),
});
export type RemoteStatus = z.infer<typeof RemoteStatus>;

/** One line of "Test connection": what was checked, whether it passed (null: not checked) and what was found. */
export const RemoteCheck = z.object({
  id: z.enum(['ssh', 'connection', 'node', 'git', 'folder', 'agents']),
  label: z.string(),
  ok: z.boolean().nullable(),
  detail: z.string(),
});
export type RemoteCheck = z.infer<typeof RemoteCheck>;

export const RemoteTestResult = z.object({
  checks: z.array(RemoteCheck),
  /** The folder as the remote machine resolved it (home expanded, repository root), when it was found. */
  resolvedPath: z.string().nullable(),
  /** True when the workspace can be added. */
  ok: z.boolean(),
  action: RemoteFailureAction.nullable(),
});
export type RemoteTestResult = z.infer<typeof RemoteTestResult>;

export const RemoteFolder = z.object({
  /** Remote path of the folder shown. */
  path: z.string(),
  parent: z.string().nullable(),
  isRepo: z.boolean(),
  folders: z.array(z.object({ name: z.string(), path: z.string() })),
  /** True when the folder has more sub-folders than are listed. */
  truncated: z.boolean(),
});
export type RemoteFolder = z.infer<typeof RemoteFolder>;

/** What ssh asks in ADE's sign-in dialog (see `parseAskpassPrompt` in @ade/remote). */
export const RemotePromptKind = z.enum(['password', 'passphrase', 'code', 'host-key', 'confirm', 'notice', 'secret']);
export type RemotePromptKind = z.infer<typeof RemotePromptKind>;

/** HI-17: a sign-in prompt from ssh, shown in ADE's dialog. Only what was asked: answers never travel this way. */
export const RemoteSignInPrompt = z.object({
  id: z.string(),
  host: z.string(),
  kind: RemotePromptKind,
  /** ssh's prompt, word for word (control characters made visible). */
  text: z.string(),
  /** For a host key question: the fingerprint ssh shows. */
  fingerprint: z.string().nullable(),
  /** The same was asked before in this attempt: the last answer was not accepted. */
  repeat: z.boolean(),
});
export type RemoteSignInPrompt = z.infer<typeof RemoteSignInPrompt>;

export const remoteRequests = {
  hosts: z.object({}),
  /** `forNew`: `path` is where a new folder will be made (ST-13), not the workspace itself. */
  test: z.object({ host: RemoteHost, path: RemotePath.nullable(), forNew: z.boolean().optional() }),
  browse: z.object({ host: RemoteHost, path: RemotePath.nullable() }),
  open: z.object({ host: RemoteHost, path: RemotePath }),
  status: z.object({}),
  retry: z.object({ host: RemoteHost }),
  /** HI-17 connection controls: Connect, Disconnect, Reconnect now and Check connection, for one host. */
  connect: z.object({ host: RemoteHost }),
  disconnect: z.object({ host: RemoteHost }),
  reconnect: z.object({ host: RemoteHost }),
  check: z.object({ host: RemoteHost }),
  /** A folder whose terminal runs `ssh` interactively (no BatchMode), to trust a host key or sign in there. */
  terminalFolder: z.object({ host: RemoteHost }),
  /** The sign-in prompts waiting for an answer. */
  prompts: z.object({}),
  /**
   * The user's answer to a sign-in prompt, passed straight to ssh; null is Cancel. No line breaks (ssh reads one
   * line), at most 4096 characters.
   */
  answer: z.object({
    id: z.string().min(1).max(100),
    answer: z
      .string()
      .max(4096)
      .refine((s) => !/[\r\n\0]/.test(s), 'one line')
      .nullable(),
  }),
};

/**
 * The result of Check connection: a real round trip, to ADE's helper when connected or a short `ssh` probe when
 * not. It never changes the connection state.
 */
export const RemoteCheckResult = z.object({
  host: z.string(),
  ok: z.boolean(),
  /** `helper`: a request to ADE's helper on the open connection. `ssh`: a separate short `ssh` run. */
  via: z.enum(['helper', 'ssh']),
  latencyMs: z.number().nonnegative().nullable(),
  /** The result in words (UK English, one or two sentences). */
  words: z.string(),
  /** When it is done (ms since the epoch). */
  at: z.number(),
});
export type RemoteCheckResult = z.infer<typeof RemoteCheckResult>;

/** HI-17: the longest wait between reconnect attempts, in seconds (Settings, `remote.maxBackoffSeconds`). */
export const REMOTE_MAX_BACKOFF = { min: 5, max: 3600, default: 300 } as const;
export const RemoteMaxBackoffSeconds = z.number().int().min(REMOTE_MAX_BACKOFF.min).max(REMOTE_MAX_BACKOFF.max);
/** HI-17: the reconnect settings, as stored values read them (anything that does not fit falls back to the default). */
export function readRemoteReconnect(maxBackoff: unknown, auto: unknown): { maxBackoffSeconds: number; autoReconnect: boolean } {
  const parsed = RemoteMaxBackoffSeconds.safeParse(maxBackoff);
  return { maxBackoffSeconds: parsed.success ? parsed.data : REMOTE_MAX_BACKOFF.default, autoReconnect: auto !== false };
}

/** A wait in words: `45 s`, `1 min 20 s`, `5 min`, `1 h`. Rounded to whole seconds, at least `1 s` while any is left. Pure. */
export function remoteWaitWords(ms: number): string {
  const total = ms > 0 ? Math.max(1, Math.round(ms / 1000)) : 0;
  if (total < 60) return `${total} s`;
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return [h ? `${h} h` : '', m ? `${m} min` : '', s ? `${s} s` : ''].filter(Boolean).join(' ');
}

/** Shown wherever a feature cannot work on a remote workspace yet (UK English, one sentence). */
export const REMOTE_UNSUPPORTED = 'Not available for remote workspaces';
