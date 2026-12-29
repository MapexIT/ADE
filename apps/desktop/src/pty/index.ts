/** Pty utility process entry: node-pty instances, shell-integration parsing, runs. */
import type { MessagePortMain } from 'electron';
import { existsSync } from 'node:fs';
import { spawn } from 'node-pty';
import { createPublisher, emitterPort, isDevicePath, ptyApi, ptyTopics, RpcError, serveApi, type Handlers, type PtyApi } from '@ade/contracts';
import { extendPath, UserPath } from '@ade/acp-client';
import { TerminalManager } from './terminal-manager.ts';
import { delimiter, join } from 'node:path';
import { DEFAULT_SCRIPTS_DIR } from '@ade/shell-integration'; // SM-23
import { openInbox } from './inbox.ts'; // SM-23
import { controlPath, findSsh, REMOTE_HOSTS_FOLDER, sshRuntimeDir } from '@ade/remote';
import { ErrorRelay, isUnexpected, toErrorReport } from '@ade/contracts'; // HI-20
import { guardProcess } from '../main/process-guard.ts'; // HI-20

const parent = process.parentPort;

// HI-20: an error nothing caught must not end the process: every open terminal would go with it.
let started = false;
const errors = new ErrorRelay((report) => parent.postMessage({ type: 'app-error', report }));
guardProcess({ source: 'terminals', report: (r) => errors.push(r), starting: () => void (started || setTimeout(() => process.exit(1), 100)) });

type Publish = ReturnType<typeof createPublisher<typeof ptyTopics>>;
const publishers = new Set<Publish>();
const broadcast: Publish = (topic, payload) => {
  for (const p of publishers) {
    try {
      p(topic, payload);
    } catch (err) {
      errors.push(toErrorReport(err, { source: 'terminals', where: `Sending ${topic} to the window` }));
    }
  }
};

// ST-01: a CLI the host finds is found here too (Continue in terminal, run configurations).
if (process.env.ADE_ENABLE_FAKE_AGENT !== '1') void new UserPath().ready();

const manager = new TerminalManager(
  (file, args, opts) => {
    // Hunt 7: a device path is refused before any file system call. A UNC folder is allowed: a workspace can be on a
    // network share, and this process does not know the workspaces (the host's file service checks paths against them).
    if (opts.cwd && isDevicePath(opts.cwd, process.platform)) throw new RpcError('forbidden', `${opts.cwd} is a device path; terminals open in folders only.`);
    // A deleted worktree (a landed or discarded session) otherwise fails with Windows' bare "error code: 267".
    if (opts.cwd && !existsSync(opts.cwd)) throw new RpcError('not_found', `The folder ${opts.cwd} no longer exists. Open the terminal in the repository instead.`);
    return spawn(file, args, { ...opts, useConpty: true });
  },
  {
    data: (id, data) => broadcast('pty.data', { id, data }),
    block: (id, block) => broadcast('pty.block', { id, block }),
    exit: (id, exitCode) => broadcast('pty.exit', { id, exitCode }),
    changed: (info) => broadcast('pty.changed', info),
    runFinished: (runId, exitCode, output) => broadcast('pty.runFinished', { runId, exitCode, output }),
    watchFired: (fired) => broadcast('pty.watchFired', fired),
    agentFinished: (finished) => broadcast('pty.agentFinished', finished),
  },
  process.env.ADE_SHELL_SCRIPTS || undefined,
);

// SM-23: `ade continue`, from a shell or from inside an agent's CLI.
const inbox = openInbox((id, request) => {
  if (request === 'continue' && manager.list().some((t) => t.id === id)) broadcast('pty.continueHere', { id });
});
manager.handover = { bin: join(process.env.ADE_SHELL_SCRIPTS || DEFAULT_SCRIPTS_DIR, 'bin'), inbox: inbox.dir };

// HI-17: terminals in a remote workspace run `ssh` (the stand-in paths live under ADE's data folder). End-to-end tests
// set ADE_REMOTE_TEST_HOME, so this machine stands in for the remote one and the shell runs here. On Linux a terminal
// shares the host's signed-in ssh connection (the same socket as ADE's helper), so it does not ask again.
if (process.env.ADE_USER_DATA) {
  const runtime = sshRuntimeDir(process.env.ADE_USER_DATA);
  manager.remote = { base: join(process.env.ADE_USER_DATA, REMOTE_HOSTS_FOLDER), ssh: () => findSsh(), local: !!process.env.ADE_REMOTE_TEST_HOME, runtimeDir: runtime, control: controlPath(runtime) };
}

const handlers: Handlers<PtyApi> = {
  'pty.shells': () => manager.shells(),
  'pty.create': (o) => manager.create(o),
  'pty.write': ({ id, data }) => {
    manager.write(id, data);
    return { ok: true };
  },
  'pty.resize': ({ id, cols, rows }) => {
    manager.resize(id, cols, rows);
    return { ok: true };
  },
  'pty.kill': async ({ id }) => {
    await manager.kill(id);
    return { ok: true };
  },
  'pty.killSession': async ({ sessionId, path }) => {
    await manager.killSession(sessionId, path ?? null);
    return { ok: true };
  },
  'pty.list': () => manager.list(),
  'pty.blocks': ({ id }) => manager.blocks(id),
  'pty.clearBlocks': ({ id }) => {
    manager.clearBlocks(id);
    return { ok: true };
  },
  'pty.run': (o) => manager.run(o),
  'pty.watch': ({ id, rule }) => {
    manager.watch(id, rule);
    return { ok: true };
  },
  'pty.endCli': async ({ id }) => ({ ended: await manager.endCli(id) }),
  'pty.setTelegram': ({ id, on }) => {
    manager.setTelegram(id, on);
    return { ok: true };
  },
  'pty.rename': ({ id, name }) => {
    manager.rename(id, name);
    return { ok: true };
  },
  'pty.runWhenReady': ({ id, command }) => manager.runWhenReady(id, command),
};

parent.on('message', (event: { data: unknown; ports: MessagePortMain[] }) => {
  const msg = event.data as { type?: string } | null;
  if (msg?.type === 'renderer-port' && event.ports[0]) {
    const raw = event.ports[0];
    const port = emitterPort(raw);
    const stop = serveApi(ptyApi, handlers, port, (err, method) => {
      if (isUnexpected(err)) errors.push(toErrorReport(err, { source: 'terminals', where: `Answering ${method}`, quiet: true }));
    });
    const publish = createPublisher(ptyTopics, port);
    publishers.add(publish);
    raw.on('close', () => {
      stop();
      publishers.delete(publish);
    });
  } else if (msg?.type === 'smoke') {
    // M5-T07: the native terminal module loads and a real shell starts and prints something.
    void smokeShell().then((check) => parent.postMessage({ type: 'smoke-result', checks: [check] }));
  } else if (msg?.type === 'user-path') {
    // ST-01: Check again found folders that were not there when this process started.
    const path = (msg as { path?: unknown }).path;
    if (typeof path === 'string') process.env.PATH = extendPath(process.env.PATH ?? '', path.split(delimiter));
  } else if (msg?.type === 'kill-terminals') {
    // TM-06: the host ends a session's terminals (relayed by main) before its worktree is removed, and waits for this.
    const m = msg as { id?: number; sessionId?: string; path?: string | null };
    const done = (killed: string[]) => parent.postMessage({ type: 'kill-terminals-done', id: m.id, killed });
    if (typeof m.id !== 'number' || typeof m.sessionId !== 'string') return;
    void manager.killSession(m.sessionId, typeof m.path === 'string' ? m.path : null).then(done, () => done([]));
  } else if (msg?.type === 'shutdown') {
    void manager.dispose().finally(() => {
      inbox.stop();
      process.exit(0);
    });
  }
});

async function smokeShell(): Promise<{ name: string; ok: boolean; detail: string }> {
  try {
    const shells = await handlers['pty.shells']({});
    const shell = shells[0];
    if (!shell) return { name: 'terminal', ok: false, detail: 'No shell was found.' };
    const marker = 'ade-smoke-ok';
    const output = await new Promise<string>((resolve) => {
      const proc = spawn(shell.path, [], { cols: 80, rows: 24, cwd: process.cwd(), env: process.env as Record<string, string> });
      let seen = '';
      const finish = () => {
        clearTimeout(timer);
        try {
          proc.kill();
        } catch {
          // already gone
        }
        resolve(seen);
      };
      const timer = setTimeout(finish, 15_000);
      proc.onData((d) => {
        seen += d;
        if (seen.includes(marker)) finish();
      });
      proc.write(`echo ${marker}\r`);
    });
    const ok = output.includes('ade-smoke-ok');
    return { name: 'terminal', ok, detail: ok ? `${shell.label} started through node-pty and echoed.` : `${shell.label} printed: ${output.slice(-300)}` };
  } catch (err) {
    return { name: 'terminal', ok: false, detail: (err as Error).message };
  }
}

started = true;
parent.postMessage({ type: 'ready', pid: process.pid });
// HI-20: end-to-end runs check that an error nothing caught does not end this process (fake agent only).
if (process.env.ADE_ENABLE_FAKE_AGENT === '1' && process.env.ADE_TEST_THROW?.includes('terminals')) setTimeout(() => void Promise.reject(new Error('Test error in the terminals')), 500);
