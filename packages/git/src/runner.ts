import { execFile, spawn } from 'node:child_process';
import { remoteFor, type RemoteTarget } from '@ade/remote';
import { assertGitTrusted, gitRan, runsHooks, safeArgs } from './guard.ts';

export class GitError extends Error {
  readonly args: string[];
  readonly stderr: string;
  readonly exitCode: number | null;
  constructor(args: string[], stderr: string, exitCode: number | null) {
    super(`git ${args[0] ?? ''} failed: ${stderr.trim() || `exit ${exitCode}`}`);
    this.name = 'GitError';
    this.args = args;
    this.stderr = stderr;
    this.exitCode = exitCode;
  }
}

export interface RunOptions {
  cwd: string;
  env?: Record<string, string>;
  input?: string | Buffer;
  /** Return stdout as a Buffer (for binary content). */
  binary?: boolean;
  /** Exit codes that are not errors (for example 1 for `git diff --exit-code`). */
  okCodes?: number[];
  /** Kill Git after this many milliseconds; the call then fails (RV-23 Left behind). */
  timeoutMs?: number;
}

/**
 * Runs Git with an argument array, never a shell string (rule 10). Prompts are disabled so a missing
 * credential never hangs the host. CN-13: the guard is asked first, and no watcher and, unless the command is meant to
 * run them, no hook runs.
 */
export function git(args: string[], opts: RunOptions & { binary: true }): Promise<Buffer>;
export function git(args: string[], opts: RunOptions): Promise<string>;
export async function git(args: string[], opts: RunOptions): Promise<string | Buffer> {
  // HI-17: a folder on a remote machine runs Git there, over that machine's connection.
  const remote = remoteFor(opts.cwd);
  if (remote) return remoteGit(remote, args, opts);
  await assertGitTrusted(opts.cwd, runsHooks(args));
  return new Promise<string | Buffer>((resolve, reject) => {
    const child = execFile(
      'git',
      [...safeArgs(args), ...args],
      {
        cwd: opts.cwd,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', ...opts.env },
        encoding: 'buffer',
        maxBuffer: 512 * 1024 * 1024,
        windowsHide: true,
        ...(opts.timeoutMs ? { timeout: opts.timeoutMs } : {}),
      },
      (err, stdout, stderr) => {
        const code = err && typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code) : err ? null : 0;
        if (err && !(code !== null && opts.okCodes?.includes(code))) {
          reject(new GitError(args, stderr.toString(), code));
          return;
        }
        resolve(opts.binary ? stdout : stdout.toString('utf8'));
      },
    );
    if (opts.input !== undefined) child.stdin?.end(opts.input);
  });
}

const MAX_OUTPUT = 64 * 1024 * 1024;

/**
 * HI-18: runs Git and returns everything it printed, whatever its exit code. Used by the Git page's actions, which show
 * Git's own words. `signal` stops a local run, with `kill` the hooks and helpers Git started too (rule 10); a run on a
 * remote machine ends at its time limit.
 */
export async function gitOutput(args: string[], opts: RunOptions & { signal?: AbortSignal; kill?: (pid: number) => Promise<void> }): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const full = [...safeArgs(args), ...args];
  const remote = remoteFor(opts.cwd);
  if (remote) {
    const r = await remote.exec('git', full, {
      cwd: opts.cwd,
      env: { GIT_TERMINAL_PROMPT: '0', ...opts.env },
      ...(opts.input !== undefined ? { input: opts.input } : {}),
      ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}),
    });
    return { code: r.error ? null : r.code, stdout: r.stdout.toString('utf8'), stderr: r.stderr.toString('utf8') || r.error?.message || '' };
  }
  if (opts.signal?.aborted) return { code: null, stdout: '', stderr: 'Stopped by you.' };
  const refused = await assertGitTrusted(opts.cwd, runsHooks(args)).then(() => null, (err: Error) => err.message);
  if (refused) return { code: null, stdout: '', stderr: refused };
  const result = await localOutput(full, opts);
  if (result.code === 0) await gitRan(opts.cwd, args);
  return result;
}

function localOutput(full: string[], opts: RunOptions & { signal?: AbortSignal; kill?: (pid: number) => Promise<void> }): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn('git', full, {
      cwd: opts.cwd,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...opts.env },
      windowsHide: true,
      // Its own process group, so that `kill` can end all of it.
      detached: !!opts.kill && process.platform !== 'win32',
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let size = 0;
    const take = (to: Buffer[]) => (b: Buffer) => {
      if ((size += b.length) <= MAX_OUTPUT) to.push(b);
    };
    child.stdout.on('data', take(out));
    child.stderr.on('data', take(err));
    let why = '';
    let killed: Promise<void> | undefined;
    const stop = (reason: string) => {
      if (why) return;
      why = reason;
      if (opts.kill && child.pid) killed = opts.kill(child.pid);
      else child.kill();
    };
    const aborted = () => stop('Stopped by you.');
    opts.signal?.addEventListener('abort', aborted, { once: true });
    const timer = opts.timeoutMs ? setTimeout(() => stop('Git took too long and was stopped.'), opts.timeoutMs) : undefined;
    const end = async (code: number | null) => {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', aborted);
      await killed;
      resolve({ code: why ? null : code, stdout: Buffer.concat(out).toString('utf8'), stderr: [Buffer.concat(err).toString('utf8').trimEnd(), why].filter(Boolean).join('\n') });
    };
    child.on('error', (e) => {
      why ||= e.message;
      if (!child.pid) void end(null);
    });
    child.on('close', (code) => void end(code));
    // Once stopped, a program a hook left behind must not keep the page waiting for its output.
    child.on('exit', (code) => {
      if (why) void end(code);
    });
    child.stdin.on('error', () => undefined); // Git may exit before it has read everything
    child.stdin.end(opts.input ?? '');
  });
}

/** Same contract as the local run: argument array, no prompts, the same errors. Host paths are mapped by the target. */
async function remoteGit(remote: RemoteTarget, args: string[], opts: RunOptions): Promise<string | Buffer> {
  const r = await remote.exec('git', [...safeArgs(args), ...args], {
    cwd: opts.cwd,
    env: { GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', ...opts.env },
    ...(opts.input !== undefined ? { input: opts.input } : {}),
    ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}),
  });
  if (r.error?.code === 'ENOENT') throw new GitError(args, `Git is not installed on ${remote.destination}, or the folder is gone.`, null);
  const code = r.error ? null : r.code;
  if (code !== 0 && !(code !== null && opts.okCodes?.includes(code))) throw new GitError(args, r.stderr.toString('utf8') || r.error?.message || '', code);
  return opts.binary ? r.stdout : r.stdout.toString('utf8');
}

/** Identity for ADE's own snapshot commits so checkpoints never depend on the user's Git config. */
export const CHECKPOINT_IDENTITY = {
  GIT_AUTHOR_NAME: 'ADE checkpoint',
  GIT_AUTHOR_EMAIL: 'checkpoint@ade.invalid',
  GIT_COMMITTER_NAME: 'ADE checkpoint',
  GIT_COMMITTER_EMAIL: 'checkpoint@ade.invalid',
};
