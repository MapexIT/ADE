import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { toVirtual, wrapForLoginShell } from '@ade/remote';
import { describe, expect, it } from 'vitest';
import { TerminalManager, type PtyLike } from '../src/pty/terminal-manager.ts';

/** HI-17 / SM-16: terminals and runs in a remote workspace run the system ssh with a forced tty. */
class FakePty implements PtyLike {
  readonly pid = 7;
  constructor(
    readonly file: string,
    readonly args: string[],
    readonly cwd: string,
  ) {}
  onData() {}
  onExit() {}
  write() {}
  resize() {}
  kill() {}
}

function setup(local = false) {
  const spawned: FakePty[] = [];
  const data: string[] = [];
  const manager = new TerminalManager(
    (file, args, opts) => {
      const p = new FakePty(file, args, opts.cwd);
      spawned.push(p);
      return p;
    },
    { data: (_id, d) => data.push(d), block: () => undefined, exit: () => undefined, changed: () => undefined, runFinished: () => undefined, watchFired: () => undefined },
  );
  const base = join(process.platform === 'win32' ? 'C:\\ade' : '/ade', 'remote-hosts');
  manager.remote = { base, ssh: () => '/usr/bin/ssh', local };
  return { manager, spawned, data, base };
}

describe('remote terminals (HI-17)', () => {
  it('a shell runs ssh -tt into the folder with the login shell, and says blocks are not available', () => {
    const { manager, spawned, data, base } = setup();
    const cwd = toVirtual(base, 'me@devbox:2222', "/home/me/it's here");
    const info = manager.create({ kind: 'smart', cwd, cols: 80, rows: 24, sessionId: null });
    const p = spawned[0]!;
    expect(p.file).toBe('/usr/bin/ssh');
    expect(p.args).toEqual([
      '-o', 'ConnectTimeout=15', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3', '-p', '2222', '-tt', '--', 'me@devbox',
      wrapForLoginShell(`exec /bin/sh -c 'cd "$1" && exec "\${SHELL:-/bin/sh}" -l' sh '/home/me/it'\\''s here'`),
    ]);
    expect(info.smart).toBe(false);
    expect(info.cwd).toBe(cwd);
    expect(info.title).toBe('Remote · me@devbox:2222');
    expect(data.join('')).toContain('Remote terminal on me@devbox:2222. Command blocks: not available for remote workspaces yet.');
  });

  it('on Linux a terminal shares the host’s signed-in connection, so it does not ask again', () => {
    const { manager, spawned, base } = setup();
    const runtimeDir = mkdtempSync(join(tmpdir(), 'ade-rt-'));
    manager.remote = { ...manager.remote!, runtimeDir, control: `${runtimeDir}/cm-%C` };
    manager.create({ kind: 'plain', cwd: toVirtual(base, 'devbox', '/srv/app'), cols: 80, rows: 24, sessionId: null });
    const args = spawned[0]!.args;
    expect(args.slice(0, 12)).toEqual(['-o', 'ConnectTimeout=15', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3', '-o', 'ControlMaster=auto', '-o', `ControlPath=${runtimeDir}/cm-%C`, '-o', 'ControlPersist=10m']);
    expect(existsSync(runtimeDir)).toBe(true);
    rmSync(runtimeDir, { recursive: true, force: true });
  });

  it('a run (and an agent terminal) runs its program on the remote machine', () => {
    const { manager, spawned, base } = setup();
    const cwd = toVirtual(base, 'devbox', '/srv/app');
    manager.run({ command: ['npm', 'test', '--', '--grep', 'a b'], cwd, sessionId: null, runId: 'r1' });
    expect(spawned[0]!.args.slice(-1)[0]).toBe(wrapForLoginShell(`exec /bin/sh -c 'cd "$1" && shift && exec "$@"' sh /srv/app npm test -- --grep 'a b'`));
    expect(spawned[0]!.args).not.toContain('BatchMode=yes');
  });

  it('a folder on this machine is untouched by the remote setup', () => {
    const { manager, spawned } = setup();
    manager.create({ kind: 'plain', cwd: process.cwd(), cols: 80, rows: 24, sessionId: null, command: ['node', '--version'] });
    expect(spawned[0]!.file).not.toBe('/usr/bin/ssh');
    expect(spawned[0]!.cwd).toBe(process.cwd());
  });

  it('in tests the stand-in machine runs the program here, in the remote path', () => {
    const { manager, spawned, base } = setup(true);
    manager.create({ kind: 'plain', cwd: toVirtual(base, 'devbox', process.cwd()), cols: 80, rows: 24, sessionId: null, command: ['node', '--version'] });
    expect(spawned[0]!.file).not.toBe('/usr/bin/ssh');
    expect(spawned[0]!.cwd.replace(/\\/g, '/')).toBe(process.cwd().replace(/\\/g, '/'));
  });
});
