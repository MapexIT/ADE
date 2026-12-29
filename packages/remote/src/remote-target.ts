import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync } from 'node:fs';
import nodePath from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { parseAskpassPrompt, type AskpassKind, type AskpassPrompt } from './askpass.ts';
import type { AskpassServer, AskpassSession } from './askpass-server.ts';
import { HELPER_LOADER, HELPER_SOURCE, HELPER_VERSION, MIN_NODE_MAJOR, nodeMajor } from './helper.ts';
import { fromVirtual, hostRoot, toVirtual } from './paths.ts';
import {
  ACTION_WORDS,
  classifySshFailure,
  connectionStep,
  connectionWords,
  DEFAULT_RECONNECT,
  type ConnectionEvent,
  type ConnectionState,
  type FailureAction,
  type ReconnectOptions,
  type StopWhy,
} from './reconnect.ts';
import { encodeMessage, LineDecoder } from './rpc.ts';
import { bootstrapLine, HELPER_REMOTE_COMMAND, sshArgs, type SshDestination } from './ssh.ts';

/** What the helper says about the remote machine when the connection opens. */
export interface RemoteInfo {
  platform: string;
  arch: string;
  node: string;
  /** Remote paths (POSIX). */
  home: string;
  tmp: string;
  hostname: string;
  shell: string | null;
}

/** How a connection is started: the local program and arguments, and an optional first line to send. */
export interface TransportSpec {
  command: string;
  args: string[];
  cwd?: string;
  env?: Record<string, string>;
  /** Sent before anything else (the `sh` bootstrap for `ssh`). */
  firstLine?: string;
  /** Check connection when not connected: a short run that only proves the machine answers (exit code 0). */
  probe?: { command: string; args: string[]; cwd?: string; env?: Record<string, string> };
  /** Run when ADE closes the connection for good (Linux: ends the shared ssh connection, `ssh -O exit`). */
  release?: { command: string; args: string[]; env?: Record<string, string> };
}

/**
 * How one attempt connects. `interactive`: the user started it (Connect, Sign in, Test connection), so ssh may ask
 * through ADE's sign-in dialog; `env` holds the askpass variables for that. Automatic attempts never ask.
 */
export interface ConnectContext {
  interactive: boolean;
  env: Record<string, string> | null;
}
export type TransportFactory = (ctx?: ConnectContext) => TransportSpec;

/** The ssh program: the system OpenSSH client, or (tests) a stand-in run by a local Node. */
export interface SshProgram {
  command: string;
  /** Arguments before ssh's own (the stand-in's script). */
  prefix?: string[];
  /** Variables the program needs (tests). */
  env?: Record<string, string>;
}

/**
 * HI-17: the real transport: the system `ssh` running the bootstrap. Automatic attempts never prompt (BatchMode);
 * ones the user started may ask through ADE's dialog (askpass). `control` (Linux) shares one signed-in connection
 * between the helper, terminals and Check connection.
 */
export function sshTransport(ssh: string | SshProgram, destination: SshDestination, opts: { control?: string | null } = {}): TransportFactory {
  const program: SshProgram = typeof ssh === 'string' ? { command: ssh } : ssh;
  const control = opts.control ?? null;
  const run = (args: string[], extra: Record<string, string> | null) => ({
    command: program.command,
    args: [...(program.prefix ?? []), ...args],
    ...(program.env || extra ? { env: { ...(process.env as Record<string, string>), ...program.env, ...extra } } : {}),
  });
  return (ctx) => ({
    ...run(sshArgs({ destination, batch: !ctx?.interactive, tty: false, command: HELPER_REMOTE_COMMAND, control }), ctx?.interactive ? ctx.env : null),
    firstLine: bootstrapLine(HELPER_VERSION, HELPER_LOADER),
    // `exit 0` reads the same in every login shell (sh, bash, zsh, fish, csh). Check connection never asks.
    probe: run(sshArgs({ destination, batch: true, tty: false, command: 'exit 0', control }), null),
    ...(control ? { release: run(['-o', `ControlPath=${control}`, '-O', 'exit', '--', destination.target], null) } : {}),
  });
}

/** HI-17: ssh asks the user something, through ADE's sign-in dialog. */
export interface SignInPrompt extends AskpassPrompt {
  id: string;
  host: string;
  /** The same kind was asked before in this attempt: the last answer was not accepted. */
  repeat: boolean;
}

/** The environment without the PATH folders that hold a coding CLI: a test never finds, or runs, the developer's
 * own. The CLIs a test wants there go in `<home>/bin`. */
function withoutClis(env: Record<string, string>, home: string): Record<string, string> {
  const holds = (dir: string) => ['claude', 'claude-agent-acp', 'codex', 'codex-acp', 'opencode', 'gemini'].some((cli) => ['', '.exe', '.cmd'].some((ext) => existsSync(nodePath.join(dir, cli + ext))));
  return Object.fromEntries(Object.entries(env).map(([k, v]) => [k, k.toUpperCase() === 'PATH' ? [nodePath.join(home, 'bin'), ...v.split(nodePath.delimiter).filter((d) => d && !holds(d))].join(nodePath.delimiter) : v]));
}

/**
 * HI-17 tests only: runs the helper's loader directly with a local `node`, as if `ssh` had started it on the remote
 * machine. `home` stands in for the remote home folder (worktrees and the helper go under it).
 */
export function localNodeTransport(opts: { node: string; nodeEnv?: Record<string, string>; home: string }): TransportFactory {
  return () => {
    const cwd = nodePath.join(opts.home, '.ade-remote', HELPER_VERSION);
    mkdirSync(cwd, { recursive: true });
    const env = { ...withoutClis(process.env as Record<string, string>, opts.home), ...opts.nodeEnv, ADE_REMOTE_HOME: opts.home };
    return { command: opts.node, args: ['-e', HELPER_LOADER, HELPER_VERSION], cwd, env, probe: { command: opts.node, args: ['-e', '0'], cwd, env } };
  };
}

export interface ExecOptions {
  cwd: string;
  env?: Record<string, string>;
  input?: string | Buffer;
  timeoutMs?: number;
  maxBuffer?: number;
}
export interface ExecResult {
  code: number | null;
  signal: string | null;
  stdout: Buffer;
  stderr: Buffer;
  /** Why the program could not run or was stopped (`ENOENT`, `ETIMEDOUT`), or null. */
  error: { message: string; code?: string } | null;
}

export class RemoteError extends Error {
  readonly code: string | undefined;
  constructor(message: string, code?: string) {
    super(message);
    this.name = 'RemoteError';
    this.code = code;
  }
}

/** A process on the remote machine, shaped like a `ChildProcess` for what ADE uses (streams and exit events). */
export class RemoteProcess extends EventEmitter {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly stdin: Writable | null;
  /** Always undefined: a remote pid must never reach local process tools. See `remotePid`. */
  readonly pid: number | undefined = undefined;
  remotePid: number | null = null;
  exitCode: number | null = null;
  signalCode: string | null = null;
  handle: string | null = null;
  private queued: { op: 'write' | 'end'; data?: Buffer; done: (err?: Error | null) => void }[] = [];
  private ended = false;
  private readonly target: RemoteTarget;

  constructor(target: RemoteTarget, withStdin: boolean) {
    super();
    this.target = target;
    this.stdin = withStdin
      ? new Writable({
          write: (chunk: Buffer, _enc, done) => this.send('write', chunk, done),
          final: (done) => this.send('end', undefined, done),
        })
      : null;
    this.stdin?.on('error', () => undefined);
  }

  private send(op: 'write' | 'end', data: Buffer | undefined, done: (err?: Error | null) => void) {
    if (this.ended) return done();
    if (!this.handle) {
      this.queued.push({ op, ...(data ? { data } : {}), done });
      return;
    }
    const h = this.handle;
    this.target.call(op, op === 'write' ? { h, d: data!.toString('base64') } : { h }).then(
      () => done(),
      () => done(),
    );
  }

  /** @internal */
  started(handle: string, pid: number | null) {
    this.handle = handle;
    this.remotePid = pid;
    const queued = this.queued;
    this.queued = [];
    for (const q of queued) this.send(q.op, q.data, q.done);
    this.emit('spawn');
  }

  /** @internal */
  finish(code: number | null, signal: string | null, error: Error | null) {
    if (this.ended) return;
    this.ended = true;
    for (const q of this.queued) q.done();
    this.queued = [];
    this.exitCode = code;
    this.signalCode = signal;
    if (error) this.emit('error', error);
    this.emit('exit', code, signal);
    this.stdout.end();
    this.stderr.end();
    // 'close' after the streams are drained, like a ChildProcess.
    setImmediate(() => this.emit('close', code, signal));
  }

  get running(): boolean {
    return !this.ended;
  }
}

export interface RemoteStat {
  size: number;
  mtimeMs: number;
  atimeMs: number;
  mtime: Date;
  atime: Date;
  isFile(): boolean;
  isDirectory(): boolean;
  isSymbolicLink(): boolean;
}
export interface RemoteDirent {
  name: string;
  isFile(): boolean;
  isDirectory(): boolean;
  isSymbolicLink(): boolean;
}

/**
 * The file operations ADE's Git helpers and file services need, with `node:fs/promises` signatures for those uses.
 * Paths are host (stand-in) paths.
 */
export interface RemoteFs {
  readFile(path: string): Promise<Buffer>;
  readFile(path: string, encoding: 'utf8'): Promise<string>;
  writeFile(path: string, data: string | Uint8Array): Promise<void>;
  stat(path: string): Promise<RemoteStat>;
  lstat(path: string): Promise<RemoteStat>;
  readdir(path: string): Promise<string[]>;
  readdirTypes(path: string): Promise<RemoteDirent[]>;
  mkdir(path: string, opts?: { recursive?: boolean }): Promise<void>;
  rm(path: string, opts?: { recursive?: boolean; force?: boolean }): Promise<void>;
  rmdir(path: string): Promise<void>;
  unlink(path: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  copyFile(from: string, to: string): Promise<void>;
  utimes(path: string, atime: Date | number, mtime: Date | number): Promise<void>;
  realpath(path: string): Promise<string>;
  mkdtemp(prefix: string): Promise<string>;
}

const CONNECT_TIMEOUT_MS = 45_000;
/** Check connection gives up after this long. */
const CHECK_TIMEOUT_MS = 20_000;

/** The result of Check connection; the connection state is never changed by it. */
export interface CheckResult {
  ok: boolean;
  via: 'helper' | 'ssh';
  latencyMs: number | null;
  words: string;
}

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void };

/**
 * HI-17: one remote machine, reached over ONE `ssh` connection that runs the helper (Windows' OpenSSH has no
 * connection sharing, so ADE multiplexes itself). Git, processes and file operations for paths under this host's
 * stand-in folder go here. The connection follows `connectionStep`; it opens on first use and reconnects with backoff.
 */
/** How often ADE pings a remote helper on its stream; the helper ends itself after three missed pings (hunt 7). */
export const HEARTBEAT_MS = 15_000;

/** What a refused sign-in attempt says, by what happened in ADE's dialog. */
export const SIGN_IN_CANCELLED = 'Sign-in cancelled.';

export class RemoteTarget extends EventEmitter {
  readonly destination: string;
  readonly root: string;
  private readonly transport: TransportFactory;
  private connState: ConnectionState = { kind: 'idle' };
  private child: ChildProcess | null = null;
  private timer: NodeJS.Timeout | null = null;
  private connectTimer: NodeJS.Timeout | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly procs = new Map<string, RemoteProcess>();
  private waiters: { resolve: () => void; reject: (e: Error) => void; /** Wants the answer of this attempt, not of a later one. */ once?: boolean }[] = [];
  private stderrTail = '';
  private remoteInfo: RemoteInfo | null = null;
  /** Bumped per connection, so events from an old one are ignored. */
  private generation = 0;
  private readonly reconnectOptions: () => ReconnectOptions;
  /** When the armed retry fires (ms since the epoch), or null. */
  private retryAtMs: number | null = null;
  /** The last round trip to the helper, in ms (when the connection opened, or the last check). */
  private latency: number | null = null;

  /** How often ADE pings the helper; the helper ends itself after three missed pings (hunt 7). */
  private readonly heartbeatMs: number;
  /** ADE's sign-in channel; null: every attempt runs without asking (tests with the local transport). */
  private readonly askpass: AskpassServer | null;
  /** The next attempt was started by the user, so ssh may ask through ADE's dialog. */
  private wantInteractive = false;
  /** Prompts shown in ADE's dialog and not answered yet. */
  private readonly openPrompts = new Map<string, (answer: string | null) => void>();
  /** Ends the current attempt's sign-in channel and closes its prompts. */
  private endSignIn: (() => void) | null = null;

  constructor(opts: { destination: string; base: string; transport: TransportFactory; reconnect?: () => ReconnectOptions; heartbeatMs?: number; askpass?: AskpassServer | null }) {
    super();
    this.heartbeatMs = opts.heartbeatMs ?? HEARTBEAT_MS;
    this.askpass = opts.askpass ?? null;
    this.destination = opts.destination;
    this.root = hostRoot(opts.base, opts.destination);
    this.transport = opts.transport;
    this.reconnectOptions = opts.reconnect ?? (() => DEFAULT_RECONNECT);
  }

  get state(): ConnectionState {
    return this.connState;
  }

  get words(): string {
    return connectionWords(this.connState, this.destination);
  }

  get info(): RemoteInfo | null {
    return this.remoteInfo;
  }

  /** When the next automatic attempt starts (ms since the epoch), while waiting. */
  get retryAt(): number | null {
    return this.connState.kind === 'waiting' ? this.retryAtMs : null;
  }

  /** The last measured round trip to the helper on the open connection, in ms. */
  get latencyMs(): number | null {
    return this.connState.kind === 'connected' ? this.latency : null;
  }

  /** True when `path` is one of this host's stand-in paths. */
  owns(path: string): boolean {
    return fromVirtual(this.root, path) !== null;
  }

  toRemote(path: string): string {
    const remote = fromVirtual(this.root, path);
    if (remote === null) throw new RemoteError(`${path} is not on ${this.destination}.`);
    return remote;
  }

  toHost(remotePath: string): string {
    return toVirtual(nodePath.dirname(this.root), this.destination, remotePath);
  }

  /** An absolute path a remote program printed, or one relative to `cwd`, as a host path. */
  hostPath(cwd: string, printed: string): string {
    const p = printed.trim();
    if (p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p)) return this.toHost(p);
    return nodePath.resolve(cwd, p);
  }

  // ------------------------------------------------------------------------------------------- connection

  private dispatch(event: ConnectionEvent) {
    const { state, effects } = connectionStep(this.connState, event, { ...this.reconnectOptions(), random: Math.random });
    const changed = state !== this.connState;
    this.connState = state;
    for (const effect of effects) {
      if (effect.type === 'start') this.startConnection();
      else if (effect.type === 'schedule') {
        if (this.timer) clearTimeout(this.timer);
        this.retryAtMs = Date.now() + effect.delayMs;
        this.timer = setTimeout(() => {
          this.timer = null;
          this.retryAtMs = null;
          this.dispatch({ type: 'timer' });
        }, effect.delayMs);
        this.timer.unref?.();
      } else if (effect.type === 'cancel-timer') {
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
        this.retryAtMs = null;
      } else if (effect.type === 'stop') this.stopConnection(this.stopReason(effect.why));
    }
    if (state.kind === 'connected') this.settleWaiters(null);
    else if (state.kind === 'failed' || state.kind === 'idle' || state.kind === 'disconnected') this.settleWaiters(new RemoteError(connectionWords(state, this.destination), 'ENOTCONN'));
    else if (state.kind === 'waiting') this.settleWaiters(new RemoteError(connectionWords(state, this.destination), 'ENOTCONN'), true);
    if (changed) this.emit('state', state);
  }

  private stopReason(why: StopWhy): string {
    if (why === 'disconnect') return `You disconnected from ${this.destination}.`;
    if (why === 'reconnect') return `ADE reconnected to ${this.destination} as you asked.`;
    return 'ADE closed the connection.';
  }

  private settleWaiters(err: Error | null, onlyOnce = false) {
    const waiters = this.waiters.filter((w) => !onlyOnce || w.once);
    this.waiters = onlyOnce ? this.waiters.filter((w) => !w.once) : [];
    for (const w of waiters) {
      if (err) w.reject(err);
      else w.resolve();
    }
  }

  /** Resolves once connected. Starts the connection when nobody has yet; waits through reconnects. */
  ready(): Promise<void> {
    if (this.connState.kind === 'connected') return Promise.resolve();
    if (this.connState.kind === 'failed' || this.connState.kind === 'disconnected') return Promise.reject(new RemoteError(this.words, 'ENOTCONN'));
    const p = new Promise<void>((resolve, reject) => this.waiters.push({ resolve, reject }));
    if (this.connState.kind === 'idle') this.dispatch({ type: 'want' });
    return p;
  }

  /** An event the user caused: an attempt it starts may ask through ADE's sign-in dialog. */
  private byUser(event: ConnectionEvent) {
    this.wantInteractive = true;
    try {
      this.dispatch(event);
    } finally {
      this.wantInteractive = false;
    }
  }

  /**
   * Try again now, or Sign in (Test connection, Browse and Add use it too). Rejects when this attempt fails;
   * automatic retries go on. The attempt may ask in ADE's sign-in dialog.
   */
  retry(): Promise<void> {
    const p = new Promise<void>((resolve, reject) => this.waiters.push({ resolve, reject, once: true }));
    if (this.connState.kind === 'connected') this.settleWaiters(null);
    else this.byUser({ type: 'connect' });
    return p;
  }

  /** Connect (the user's button): connects now unless already connected; also ends "disconnected by you". */
  connect(): void {
    this.byUser({ type: 'connect' });
  }

  /** Reconnect now: skips the wait, or drops an open connection and opens it again. */
  reconnect(): void {
    this.byUser({ type: 'reconnect' });
  }

  /** The sign-in prompts shown and not answered yet. */
  get prompts(): string[] {
    return [...this.openPrompts.keys()];
  }

  /** The user answered a sign-in prompt (null: Cancel). False when it is no longer open. */
  answer(id: string, answer: string | null): boolean {
    const respond = this.openPrompts.get(id);
    if (!respond) return false;
    respond(answer);
    return true;
  }

  /**
   * Disconnect (the user's button): ends the connection and every remote process ADE started through it, and stays
   * disconnected (no automatic reconnect, requests refused in words) until Connect or Reconnect now.
   */
  disconnect(): void {
    this.dispatch({ type: 'disconnect' });
  }

  /** The reconnect settings changed: a wait longer than the new maximum is shortened, or stopped when retrying is off. */
  settingsChanged(): void {
    this.dispatch(this.retryAtMs === null ? { type: 'settings' } : { type: 'settings', remainingMs: this.retryAtMs - Date.now() });
  }

  /**
   * Check connection: a real round trip without changing the state. Connected: a request to the helper on the open
   * connection. Otherwise: a short separate `ssh` run (`exit 0`), so the user learns whether the machine answers.
   */
  async check(): Promise<CheckResult> {
    if (this.connState.kind === 'connected' && this.child) {
      const started = performance.now();
      try {
        await withTimeout(this.call('hello', {}, true), CHECK_TIMEOUT_MS, `${this.destination} did not answer in ${CHECK_TIMEOUT_MS / 1000} s.`);
        const ms = Math.round(performance.now() - started);
        this.latency = ms;
        this.emit('state', this.connState);
        return { ok: true, via: 'helper', latencyMs: ms, words: `Connected to ${this.destination} · ${ms} ms round trip to ADE's helper.` };
      } catch (err) {
        return { ok: false, via: 'helper', latencyMs: null, words: `${this.destination} did not answer ADE's helper: ${(err as Error).message} ADE reconnects if ssh reports the connection lost.` };
      }
    }
    const after =
      this.connState.kind === 'disconnected'
        ? 'ADE stays disconnected until you press Connect.'
        : this.connState.kind === 'waiting'
          ? 'The next attempt starts as planned; Reconnect now starts it at once.'
          : this.connState.kind === 'connecting'
            ? 'ADE is connecting.'
            : 'Press Connect to open the connection.';
    let probe: TransportSpec['probe'];
    try {
      probe = this.transport().probe;
    } catch (err) {
      return { ok: false, via: 'ssh', latencyMs: null, words: (err as Error).message };
    }
    if (!probe) return { ok: false, via: 'ssh', latencyMs: null, words: `Check connection cannot reach ${this.destination} while ADE is not connected.` };
    const r = await runProbe(probe, CHECK_TIMEOUT_MS);
    if (r.ok) return { ok: true, via: 'ssh', latencyMs: r.ms, words: `ssh reached ${this.destination} in ${r.ms} ms. ${after}` };
    const why = r.timedOut ? { reason: `The machine did not answer in ${CHECK_TIMEOUT_MS / 1000} s.`, fatal: null } : classifySshFailure(r.stderr);
    return { ok: false, via: 'ssh', latencyMs: null, words: `ssh could not reach ${this.destination}. ${why.reason}${why.fatal ? ` ${ACTION_WORDS[why.fatal]}` : ''}` };
  }

  /** Ends the connection; every remote process ADE started through it ends with it. */
  async close(): Promise<void> {
    const child = this.child;
    this.dispatch({ type: 'close' });
    let release: TransportSpec['release'];
    try {
      release = this.transport().release;
    } catch {
      release = undefined;
    }
    if (release) void runProbe(release, 5000).catch(() => undefined);
    if (child && child.exitCode === null) {
      await new Promise<void>((done) => {
        const t = setTimeout(() => {
          killLocal(child);
          done();
        }, 3000);
        child.once('exit', () => {
          clearTimeout(t);
          done();
        });
      });
    }
  }

  private startConnection() {
    const gen = ++this.generation;
    this.stderrTail = '';
    const askpass = this.wantInteractive ? this.askpass : null;
    if (!askpass) return this.launch(gen, null);
    // The channel listens before ssh starts, so the first prompt always finds it.
    askpass.ready().then(
      () => {
        if (gen === this.generation) this.launch(gen, askpass);
      },
      (err: Error) => {
        if (gen !== this.generation) return;
        this.generation++;
        this.dispatch({ type: 'failed', reason: `ADE could not prepare its sign-in dialog: ${err.message}`, fatal: 'sign-in' });
      },
    );
  }

  /** One attempt. With `askpass`, ssh may ask the user through ADE's sign-in dialog. */
  private launch(gen: number, askpass: AskpassServer | null) {
    let fail: (reason: string, fatal: FailureAction | null) => void = () => undefined;
    let armTimer = () => undefined as void;
    const signIn = { cancelled: false, declined: false };
    const prompts = new Set<string>();
    const seen = new Set<AskpassKind>();
    let session: AskpassSession | null = null;
    const endSignIn = () => {
      session?.close();
      session = null;
      for (const id of [...prompts]) this.openPrompts.get(id)?.(null);
      if (this.endSignIn === endSignIn) this.endSignIn = null;
    };
    this.endSignIn?.();
    this.endSignIn = endSignIn;
    if (askpass) {
      session = askpass.session(async (q) => {
        if (gen !== this.generation) return null;
        const parsed = parseAskpassPrompt(q.prompt, q.hint);
        const repeat = seen.has(parsed.kind);
        seen.add(parsed.kind);
        const id = randomUUID();
        // The user may take their time: the attempt's own time limit waits for them.
        this.clearConnectTimer();
        const answer = await new Promise<string | null>((resolve) => {
          const done = (a: string | null) => {
            if (!this.openPrompts.delete(id)) return;
            prompts.delete(id);
            q.signal.removeEventListener('abort', onAbort);
            this.emit('prompt-closed', id);
            resolve(a);
          };
          const onAbort = () => done(null);
          q.signal.addEventListener('abort', onAbort);
          this.openPrompts.set(id, done);
          prompts.add(id);
          const prompt: SignInPrompt = { ...parsed, id, host: this.destination, repeat };
          this.emit('prompt', prompt);
          if (this.listenerCount('prompt') === 0) done(null);
        });
        if (gen !== this.generation || parsed.kind === 'notice') return null;
        if (answer === null) {
          signIn.cancelled = true;
          // ssh gets no answer first, then the attempt ends: it would only ask again.
          setImmediate(() => fail(SIGN_IN_CANCELLED, 'sign-in'));
          return null;
        }
        if (parsed.kind === 'host-key' && answer !== 'yes') signIn.declined = true;
        armTimer();
        return answer;
      });
    }
    let spec: TransportSpec;
    try {
      spec = this.transport({ interactive: !!session, env: session ? (session as AskpassSession).env : null });
    } catch (err) {
      endSignIn();
      queueMicrotask(() => this.dispatch({ type: 'failed', reason: (err as Error).message, fatal: 'check-host' }));
      return;
    }
    let child: ChildProcess;
    try {
      child = spawn(spec.command, spec.args, {
        ...(spec.cwd ? { cwd: spec.cwd } : {}),
        env: spec.env ?? (process.env as Record<string, string>),
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        shell: false,
      });
    } catch (err) {
      endSignIn();
      queueMicrotask(() => this.dispatch({ type: 'failed', reason: (err as Error).message, fatal: 'check-host' }));
      return;
    }
    this.child = child;
    let phase: 'loader' | 'helper' | 'open' = 'loader';
    fail = (reason: string, fatal: FailureAction | null) => {
      if (gen !== this.generation) return;
      this.generation++;
      this.clearConnectTimer();
      endSignIn();
      killLocal(child);
      this.child = null;
      this.dropAll(reason);
      this.dispatch({ type: 'failed', reason, fatal });
    };
    armTimer = () => {
      this.clearConnectTimer();
      this.connectTimer = setTimeout(() => fail(`The machine did not answer in ${CONNECT_TIMEOUT_MS / 1000} s.`, null), CONNECT_TIMEOUT_MS);
    };
    armTimer();
    const decoder = new LineDecoder(
      (msg) => {
        if (gen !== this.generation) return;
        if (phase === 'loader') {
          if (msg.t === 'no-node') return fail('Node.js was not found on the remote machine.', 'install-node');
          if (msg.t !== 'loader') return;
          const major = nodeMajor(String(msg.node ?? ''));
          if (major === null || major < MIN_NODE_MAJOR)
            return fail(`The remote machine has Node.js ${String(msg.node ?? 'of an unknown version')}; ADE needs ${MIN_NODE_MAJOR} or newer.`, 'update-node');
          phase = 'helper';
          if (!msg.have) child.stdin?.write(encodeMessage({ t: 'upload', source: HELPER_SOURCE }));
          return;
        }
        if (phase === 'helper') {
          if (msg.ev !== 'ready') return;
          phase = 'open';
          // Hunt 7: a ping on the stream keeps the helper alive; when ADE stops (or the network drops), it ends itself
          // and its processes after three missed pings instead of running on unattended.
          const beat = () => {
            if (gen !== this.generation || !child.stdin?.writable) {
              clearInterval(heartbeat);
              return;
            }
            child.stdin.write(encodeMessage({ t: 'ping', every: this.heartbeatMs }));
          };
          const heartbeat = setInterval(beat, this.heartbeatMs);
          heartbeat.unref();
          child.once('exit', () => clearInterval(heartbeat));
          beat();
          const helloStarted = performance.now();
          this.call<RemoteInfo>('hello', {}, true).then(
            (info) => {
              if (gen !== this.generation) return;
              this.clearConnectTimer();
              // Signed in: nothing more is asked on this connection.
              endSignIn();
              this.remoteInfo = info;
              this.latency = Math.round(performance.now() - helloStarted);
              this.dispatch({ type: 'opened' });
            },
            (err: Error) => fail(err.message, null),
          );
          return;
        }
        this.onMessage(msg);
      },
      () => undefined,
    );
    child.stdout!.on('data', (d: Buffer) => decoder.push(d));
    child.stderr!.on('data', (d: Buffer) => {
      this.stderrTail = (this.stderrTail + d.toString('utf8')).slice(-4000);
    });
    child.stdin!.on('error', () => undefined);
    child.on('error', (err) => fail(`Could not start ssh: ${err.message}`, 'check-host'));
    child.on('exit', () => {
      if (gen !== this.generation) return;
      if (phase !== 'open' || this.connState.kind !== 'connected') {
        if (signIn.cancelled) return fail(SIGN_IN_CANCELLED, 'sign-in');
        if (signIn.declined) return fail(`You did not trust the host key of ${this.destination}, so ADE did not connect.`, 'trust-host');
        const why = classifySshFailure(this.stderrTail, !!askpass);
        return fail(why.reason, why.fatal);
      }
      this.generation++;
      this.child = null;
      const reason = classifySshFailure(this.stderrTail).reason;
      this.dropAll(`The connection to ${this.destination} was lost.`);
      this.dispatch({ type: 'dropped', reason });
    });
    if (spec.firstLine) child.stdin!.write(`${spec.firstLine}\n`);
  }

  private clearConnectTimer() {
    if (this.connectTimer) clearTimeout(this.connectTimer);
    this.connectTimer = null;
  }

  private stopConnection(reason: string) {
    this.generation++;
    this.clearConnectTimer();
    // Disconnect, Reconnect now or close while ssh asks: the dialog closes with the attempt.
    this.endSignIn?.();
    const child = this.child;
    this.child = null;
    this.dropAll(reason);
    // Closing stdin lets the helper end its processes before it exits; ssh is stopped if it lingers.
    if (child) {
      child.stdin?.end();
      setTimeout(() => {
        if (child.exitCode === null) killLocal(child);
      }, 2500).unref();
    }
  }

  /** Every request fails and every remote process ends: the connection they ran on is gone. */
  private dropAll(reason: string) {
    for (const [, p] of this.pending) p.reject(new RemoteError(reason, 'ECONNRESET'));
    this.pending.clear();
    for (const [, proc] of this.procs) {
      proc.stderr.write(`\n${reason} The process on ${this.destination} was ended with it.\n`);
      proc.finish(null, 'SIGHUP', null);
    }
    this.procs.clear();
  }

  private onMessage(msg: Record<string, unknown>) {
    if (typeof msg.id === 'number') {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      const e = msg.e as { message: string; code?: string } | undefined;
      if (e) p.reject(new RemoteError(e.message, e.code));
      else p.resolve(msg.r);
      return;
    }
    const h = typeof msg.h === 'string' ? msg.h : null;
    const proc = h ? this.procs.get(h) : undefined;
    if (!proc) {
      // Over a network the first output, or even the exit, arrives together with the answer that names the process.
      if (h && this.spawning) this.early.set(h, [...(this.early.get(h) ?? []), msg]);
      return;
    }
    if (msg.ev === 'out') (msg.s === 2 ? proc.stderr : proc.stdout).write(Buffer.from(String(msg.d ?? ''), 'base64'));
    else if (msg.ev === 'exit') {
      this.procs.delete(h!);
      const e = msg.error as { message: string; code?: string } | null;
      proc.finish(typeof msg.code === 'number' ? msg.code : null, typeof msg.signal === 'string' ? msg.signal : null, e ? new RemoteError(e.message, e.code) : null);
    }
  }

  /** One request to the helper. `raw` skips waiting for the connection (used while it opens). */
  call<T = unknown>(method: string, params: unknown, raw = false): Promise<T> {
    const go = () =>
      new Promise<T>((resolve, reject) => {
        const child = this.child;
        if (!child?.stdin || child.stdin.destroyed) return reject(new RemoteError(`Not connected to ${this.destination}.`, 'ENOTCONN'));
        const id = this.nextId++;
        this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
        child.stdin.write(encodeMessage({ id, m: method, p: params }));
      });
    return raw ? go() : this.ready().then(go);
  }

  // ------------------------------------------------------------------------------------------- processes

  /** Starts not answered yet, and what came for processes nobody knows yet, by handle. */
  private spawning = 0;
  private readonly early = new Map<string, Record<string, unknown>[]>();

  private mapArg = (a: string): string => (a.length > 1 && this.owns(a) ? this.toRemote(a) : a);

  private mapEnv(env: Record<string, string> | undefined): Record<string, string> | undefined {
    if (!env) return undefined;
    return Object.fromEntries(Object.entries(env).map(([k, v]) => [k, this.mapArg(v)]));
  }

  /** Runs a program to completion on the remote machine. Host paths in `cwd`, arguments and env values are mapped. */
  async exec(command: string, args: string[], opts: ExecOptions): Promise<ExecResult> {
    const r = await this.call<{ code: number | null; signal: string | null; stdout: string; stderr: string; error: { message: string; code?: string } | null }>('exec', {
      cmd: command,
      args: args.map(this.mapArg),
      cwd: this.toRemote(opts.cwd),
      env: this.mapEnv(opts.env),
      ...(opts.input !== undefined ? { input: Buffer.from(opts.input).toString('base64') } : {}),
      ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}),
      ...(opts.maxBuffer ? { maxBuffer: opts.maxBuffer } : {}),
    });
    return { code: r.code, signal: r.signal, stdout: Buffer.from(r.stdout, 'base64'), stderr: Buffer.from(r.stderr, 'base64'), error: r.error };
  }

  /** Starts a long-running program (an agent, a command it asked for). Output streams back as it comes. */
  spawn(command: string, args: string[], opts: { cwd: string; env?: Record<string, string>; stdin?: boolean }): RemoteProcess {
    const proc = new RemoteProcess(this, opts.stdin !== false);
    let params: Record<string, unknown>;
    try {
      params = { cmd: command, args: args.map(this.mapArg), cwd: this.toRemote(opts.cwd), env: this.mapEnv(opts.env), stdin: opts.stdin !== false };
    } catch (err) {
      setImmediate(() => proc.finish(null, null, err as Error));
      return proc;
    }
    this.spawning++;
    this.call<{ h: string; pid: number | null }>('spawn', params).finally(() => {
      // After the handlers below have taken what is theirs.
      setImmediate(() => {
        if (!--this.spawning) this.early.clear();
      });
    }).then(
      ({ h, pid }) => {
        if (!proc.running) {
          void this.call('kill', { h }).catch(() => undefined);
          return;
        }
        this.procs.set(h, proc);
        proc.started(h, pid);
        const early = this.early.get(h) ?? [];
        this.early.delete(h);
        for (const msg of early) this.onMessage(msg);
      },
      (err: Error) => proc.finish(null, null, err),
    );
    return proc;
  }

  /** Ends a remote process and everything it started (its process group). */
  async killTree(proc: RemoteProcess): Promise<void> {
    if (!proc.running) return;
    if (!proc.handle) {
      proc.finish(null, 'SIGTERM', null);
      return;
    }
    const exited = new Promise<void>((done) => proc.once('exit', () => done()));
    await this.call('kill', { h: proc.handle }).catch(() => undefined);
    await Promise.race([exited, new Promise((r) => setTimeout(r, 3000))]);
  }

  /**
   * Which of `names` are installed on the remote machine, and where: on the PATH of the user's own login shell, then in
   * the folders CLIs are usually installed in. `refresh` asks the shell again (something was installed meanwhile).
   */
  which(names: string[], refresh = false): Promise<Record<string, string | null>> {
    return this.call('which', { names, refresh });
  }

  /** The remote temporary folder, as a host path. */
  async tmpdir(): Promise<string> {
    await this.ready();
    return this.toHost(this.remoteInfo!.tmp);
  }

  /** The remote home folder, as a host path. */
  async home(): Promise<string> {
    await this.ready();
    return this.toHost(this.remoteInfo!.home);
  }

  // ------------------------------------------------------------------------------------------- files

  readonly fs: RemoteFs = this.makeFs();

  private makeFs(): RemoteFs {
    const p = (path: string) => this.toRemote(path);
    const toStat = (s: { size: number; mtimeMs: number; atimeMs: number; file: boolean; dir: boolean; link: boolean }): RemoteStat => ({
      size: s.size,
      mtimeMs: s.mtimeMs,
      atimeMs: s.atimeMs,
      mtime: new Date(s.mtimeMs),
      atime: new Date(s.atimeMs),
      isFile: () => s.file,
      isDirectory: () => s.dir,
      isSymbolicLink: () => s.link,
    });
    const ms = (t: Date | number) => (t instanceof Date ? t.getTime() : t * 1000);
    const read = async (path: string) => Buffer.from(await this.call<string>('fs.readFile', { path: p(path) }), 'base64');
    function readFile(path: string): Promise<Buffer>;
    function readFile(path: string, encoding: 'utf8'): Promise<string>;
    function readFile(path: string, encoding?: 'utf8'): Promise<Buffer | string> {
      return read(path).then((data) => (encoding ? data.toString('utf8') : data));
    }
    return {
      readFile,
      writeFile: async (path, data) => void (await this.call('fs.writeFile', { path: p(path), d: Buffer.from(data).toString('base64') })),
      stat: async (path) => toStat(await this.call('fs.stat', { path: p(path) })),
      lstat: async (path) => toStat(await this.call('fs.stat', { path: p(path), lstat: true })),
      readdir: async (path) => (await this.call<{ name: string }[]>('fs.readdir', { path: p(path) })).map((e) => e.name),
      readdirTypes: async (path) =>
        (await this.call<{ name: string; dir: boolean; file: boolean; link: boolean }[]>('fs.readdir', { path: p(path) })).map((e) => ({
          name: e.name,
          isDirectory: () => e.dir,
          isFile: () => e.file,
          isSymbolicLink: () => e.link,
        })),
      mkdir: async (path, opts) => void (await this.call('fs.mkdir', { path: p(path), recursive: !!opts?.recursive })),
      rm: async (path, opts) => void (await this.call('fs.rm', { path: p(path), recursive: !!opts?.recursive, force: !!opts?.force })),
      rmdir: async (path) => void (await this.call('fs.rmdir', { path: p(path) })),
      unlink: async (path) => void (await this.call('fs.unlink', { path: p(path) })),
      rename: async (from, to) => void (await this.call('fs.rename', { from: p(from), to: p(to) })),
      copyFile: async (from, to) => void (await this.call('fs.copyFile', { from: p(from), to: p(to) })),
      utimes: async (path, atime, mtime) => void (await this.call('fs.utimes', { path: p(path), atimeMs: ms(atime), mtimeMs: ms(mtime) })),
      realpath: async (path) => this.toHost(await this.call<string>('fs.realpath', { path: p(path) })),
      /** Like `fs.mkdtemp`: `prefix` is a host path (a folder and the start of the new folder's name). */
      mkdtemp: async (prefix) => this.toHost(await this.call<string>('fs.mkdtemp', { prefix: p(prefix) })),
    };
  }
}

function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  let t: NodeJS.Timeout | undefined;
  return Promise.race([p, new Promise<never>((_, reject) => (t = setTimeout(() => reject(new RemoteError(message, 'ETIMEDOUT')), ms)))]).finally(() => clearTimeout(t));
}

/** Runs Check connection's probe (argument array, no shell, no window) and times it. */
function runProbe(probe: NonNullable<TransportSpec['probe']>, timeoutMs: number): Promise<{ ok: boolean; ms: number; stderr: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    const started = performance.now();
    let stderr = '';
    let timedOut = false;
    let child: ChildProcess;
    try {
      child = spawn(probe.command, probe.args, {
        ...(probe.cwd ? { cwd: probe.cwd } : {}),
        env: probe.env ?? (process.env as Record<string, string>),
        stdio: ['ignore', 'ignore', 'pipe'],
        windowsHide: true,
        shell: false,
      });
    } catch (err) {
      resolve({ ok: false, ms: 0, stderr: `Could not start ssh: ${(err as Error).message}`, timedOut: false });
      return;
    }
    const t = setTimeout(() => {
      timedOut = true;
      killLocal(child);
    }, timeoutMs);
    child.stderr!.on('data', (d: Buffer) => {
      stderr = (stderr + d.toString('utf8')).slice(-4000);
    });
    child.on('error', (err) => {
      clearTimeout(t);
      resolve({ ok: false, ms: 0, stderr: `Could not start ssh: ${err.message}`, timedOut: false });
    });
    child.on('close', (code) => {
      clearTimeout(t);
      resolve({ ok: code === 0 && !timedOut, ms: Math.round(performance.now() - started), stderr, timedOut });
    });
  });
}

/** Stops a local transport process and its children. */
function killLocal(child: ChildProcess) {
  if (child.exitCode !== null || !child.pid) return;
  if (process.platform === 'win32') execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => undefined);
  else child.kill('SIGTERM');
}
