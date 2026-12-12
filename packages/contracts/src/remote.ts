import { z } from 'zod';

/**
 * HI-17: remote workspaces over SSH. The repository, its worktrees, Git, the agents and terminals live on another
 * machine; ADE reaches it with the system `ssh` and the user's own config, keys and agent. ADE never sees a key or
 * a password.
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

export const RemoteConnectionKind = z.enum(['idle', 'connecting', 'connected', 'waiting', 'failed']);
export const RemoteFailureAction = z.enum(['trust-host', 'sign-in', 'install-node', 'update-node', 'check-host', 'retry']);
export type RemoteFailureAction = z.infer<typeof RemoteFailureAction>;

/** One host's connection, in words (the marker, banners and the dialog read it). */
export const RemoteStatus = z.object({
  host: z.string(),
  kind: RemoteConnectionKind,
  words: z.string(),
  /** What helps when `kind` is `failed`. */
  action: RemoteFailureAction.nullable(),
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

export const remoteRequests = {
  hosts: z.object({}),
  test: z.object({ host: RemoteHost, path: RemotePath.nullable() }),
  browse: z.object({ host: RemoteHost, path: RemotePath.nullable() }),
  open: z.object({ host: RemoteHost, path: RemotePath }),
  status: z.object({}),
  retry: z.object({ host: RemoteHost }),
  /** A folder whose terminal runs `ssh` interactively (no BatchMode), to trust a host key or sign in there. */
  terminalFolder: z.object({ host: RemoteHost }),
};

/** Shown wherever a feature cannot work on a remote workspace yet (UK English, one sentence). */
export const REMOTE_UNSUPPORTED = 'Not available for remote workspaces';
