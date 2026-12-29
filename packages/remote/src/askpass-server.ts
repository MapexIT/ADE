// eslint-disable-next-line @typescript-eslint/triple-slash-reference -- the `?raw` import needs this declaration in every program that bundles this file
/// <reference path="./raw.d.ts" />
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import nodePath from 'node:path';
import { fileURLToPath } from 'node:url';
import source from '../askpass/ade-askpass.cjs?raw';
import { askpassEndpoint, encodeAskpassReply, MAX_ANSWER_LENGTH, parseAskpassRequest } from './askpass.ts';
import { shQuote } from './quote.ts';

/** Creates the owner-only runtime folder (see `sshRuntimeDir`); ssh needs it before it can share a connection. */
export function ensureRuntimeDir(dir: string, platform: NodeJS.Platform = process.platform): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (platform !== 'win32') chmodSync(dir, 0o700);
}

/** The askpass program's source (see `HELPER_SOURCE` for why both ways). */
export const ASKPASS_SOURCE: string =
  typeof source === 'string' ? source : readFileSync(fileURLToPath(new URL('../askpass/ade-askpass.cjs', import.meta.url)), 'utf8');

/** One prompt as ssh sent it. `signal` aborts when ssh gives up waiting (it ended, or a notice is over). */
export interface AskpassQuestion {
  prompt: string;
  hint: string | null;
  signal: AbortSignal;
}
/** Answers a question: the text for ssh, or null for no answer. */
export type AskpassHandler = (q: AskpassQuestion) => Promise<string | null>;

/** The variables one ssh run needs to ask through ADE, and the end of that run's channel. */
export interface AskpassSession {
  env: Record<string, string>;
  close(): void;
}

/**
 * HI-17: the ADE end of the askpass channel. One per ADE launch: a random token and a random pipe or socket name,
 * created on first use. Each ssh run gets a session id; a request names its session and carries the token, and
 * anything else is refused without an answer. Answers pass straight from the handler to the socket: nothing here
 * stores, logs or keeps them.
 */
export class AskpassServer {
  private server: Server | null = null;
  private starting: Promise<void> | null = null;
  private readonly token = randomBytes(32).toString('hex');
  private readonly nonce = randomBytes(16).toString('hex');
  private readonly sessions = new Map<string, { handler: AskpassHandler; aborts: Set<AbortController> }>();
  private readonly platform: NodeJS.Platform;
  readonly endpoint: string;
  private readonly opts: { dir: string; programDir?: string; execPath: string; platform?: NodeJS.Platform };

  constructor(
    opts: {
      /** Owner-only folder for the socket (off Windows); see `sshRuntimeDir`. */
      dir: string;
      /** Owner-only folder for the program (default `dir`). Some systems mount `$XDG_RUNTIME_DIR` noexec, and ssh cannot start it there. */
      programDir?: string;
      /** Electron's executable (run as Node), or Node in tests. */
      execPath: string;
      platform?: NodeJS.Platform;
    },
  ) {
    this.opts = opts;
    this.platform = opts.platform ?? process.platform;
    this.endpoint = askpassEndpoint(opts.dir, this.nonce, this.platform);
  }

  private get programDir(): string {
    return this.opts.programDir ?? this.opts.dir;
  }

  private get scriptPath(): string {
    return nodePath.join(this.programDir, 'ade-askpass.cjs');
  }

  private get shellPath(): string {
    return nodePath.join(this.programDir, 'ade-askpass.sh');
  }

  /** Writes the program and starts listening; resolves once ssh can reach it. */
  ready(): Promise<void> {
    this.starting ??= new Promise<void>((resolve, reject) => {
      ensureRuntimeDir(this.opts.dir, this.platform);
      ensureRuntimeDir(this.programDir, this.platform);
      writeFileSync(this.scriptPath, ASKPASS_SOURCE, { mode: 0o600 });
      if (this.platform !== 'win32') {
        writeFileSync(this.shellPath, `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 ADE_ASKPASS_MODE=main exec ${shQuote(this.opts.execPath)} ${shQuote(this.scriptPath)} "$@"\n`, { mode: 0o700 });
        rmSync(this.endpoint, { force: true });
      }
      const server = createServer((socket) => this.serve(socket));
      server.on('error', reject);
      server.listen(this.endpoint, () => {
        if (this.platform !== 'win32') chmodSync(this.endpoint, 0o600);
        server.removeListener('error', reject);
        server.on('error', () => undefined);
        server.unref();
        resolve();
      });
      this.server = server;
    });
    return this.starting;
  }

  /** A channel for one ssh run. The variables go into that run's environment only. */
  session(handler: AskpassHandler): AskpassSession {
    const id = randomBytes(12).toString('hex');
    const entry = { handler, aborts: new Set<AbortController>() };
    this.sessions.set(id, entry);
    const env: Record<string, string> = {
      SSH_ASKPASS_REQUIRE: 'force',
      ADE_ASKPASS_SOCKET: this.endpoint,
      ADE_ASKPASS_TOKEN: this.token,
      ADE_ASKPASS_ID: id,
    };
    if (this.platform === 'win32') {
      // Windows' OpenSSH runs one program: Electron as Node, which loads the askpass file first (see its header).
      Object.assign(env, {
        SSH_ASKPASS: this.opts.execPath,
        ELECTRON_RUN_AS_NODE: '1',
        NODE_OPTIONS: `--require "${this.scriptPath.replace(/\\/g, '/')}"`,
        ADE_ASKPASS_MODE: 'preload',
        ADE_ASKPASS_EXEC: this.opts.execPath,
      });
    } else Object.assign(env, { SSH_ASKPASS: this.shellPath, ADE_ASKPASS_MODE: 'main' });
    return {
      env,
      close: () => {
        this.sessions.delete(id);
        for (const a of entry.aborts) a.abort();
        entry.aborts.clear();
      },
    };
  }

  private serve(socket: Socket) {
    let buf = '';
    let asked = false;
    socket.setEncoding('utf8');
    socket.on('error', () => undefined);
    socket.on('data', (d: string) => {
      if (asked) return;
      buf += d;
      if (buf.length > 64_000) return void socket.destroy();
      const nl = buf.indexOf('\n');
      if (nl < 0) return;
      asked = true;
      const req = parseAskpassRequest(buf.slice(0, nl));
      const entry = req && this.tokenMatches(req.token) ? this.sessions.get(req.id) : undefined;
      if (!req || !entry) return void socket.end(encodeAskpassReply(null));
      const abort = new AbortController();
      entry.aborts.add(abort);
      socket.on('close', () => abort.abort());
      entry
        .handler({ prompt: req.prompt, hint: req.hint, signal: abort.signal })
        .catch(() => null)
        .then((answer) => {
          entry.aborts.delete(abort);
          const ok = typeof answer === 'string' && answer.length <= MAX_ANSWER_LENGTH && !/[\r\n\0]/.test(answer);
          if (!socket.destroyed) socket.end(encodeAskpassReply(ok ? answer : null));
        });
    });
  }

  private tokenMatches(token: string): boolean {
    const a = Buffer.from(token);
    const b = Buffer.from(this.token);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  close(): void {
    for (const s of this.sessions.values()) for (const a of s.aborts) a.abort();
    this.sessions.clear();
    this.server?.close();
    this.server = null;
    this.starting = null;
    if (this.platform !== 'win32') rmSync(this.endpoint, { force: true });
  }
}
