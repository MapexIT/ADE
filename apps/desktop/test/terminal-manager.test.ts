import { ptyApi, WatchRule, type AgentCliFinished, type CommandBlock, type TerminalInfo, type WatchFired } from '@ade/contracts';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { mergeEnv, TerminalManager, type PtyLike } from '../src/pty/terminal-manager.ts';

class FakePty implements PtyLike {
  static last: FakePty;
  readonly pid: number = 4242;
  written: string[] = [];
  private dataListeners: ((d: string) => void)[] = [];
  private exitListeners: ((e: { exitCode: number }) => void)[] = [];
  readonly nonce: string | undefined;
  constructor(
    readonly file: string,
    readonly args: string[],
    opts?: { env?: Record<string, string> },
  ) {
    FakePty.last = this;
    this.nonce = opts?.env?.ADE_SHELL_NONCE;
  }
  onData(l: (d: string) => void) {
    this.dataListeners.push(l);
  }
  onExit(l: (e: { exitCode: number }) => void) {
    this.exitListeners.push(l);
  }
  /** Output from the shell: its integration sequences carry the nonce it was given, as the scripts write them. */
  emit(d: string) {
    // eslint-disable-next-line no-control-regex
    this.emitRaw(this.nonce ? d.replace(/(\x1b\]((?:133|633|7);[^\x07]*))\x07/g, `$1;n=${this.nonce}\x07`) : d);
  }
  /** Output exactly as given, as a program running in the shell would print it. */
  emitRaw(d: string) {
    for (const l of this.dataListeners) l(d);
  }
  exit(code: number) {
    for (const l of this.exitListeners) l({ exitCode: code });
  }
  write(d: string) {
    this.written.push(d);
  }
  resize() {}
  kill() {}
}

const OSC = (b: string) => `\x1b]${b}\x07`;

function setup() {
  const blocks: CommandBlock[] = [];
  const changed: TerminalInfo[] = [];
  const runs: { runId: string; exitCode: number | null; output: string }[] = [];
  const fired: WatchFired[] = [];
  const manager = new TerminalManager((file, args, opts) => new FakePty(file, args, opts), {
    data: () => undefined,
    block: (_id, b) => blocks.push(b),
    exit: () => undefined,
    changed: (i) => changed.push(i),
    runFinished: (runId, exitCode, output) => runs.push({ runId, exitCode, output }),
    watchFired: (f) => fired.push(f),
  });
  return { manager, blocks, changed, runs, fired };
}

const smart = (manager: TerminalManager) => manager.create({ kind: 'smart', shell: 'bash', cwd: '/repo', cols: 80, rows: 24, sessionId: 's1' });
const PROMPT = `${OSC('133;A')}$ ${OSC('133;B')}`;

describe('TerminalManager: watch (SM-19)', () => {
  it('publishes one watchFired when a watched command ends, and clears the watch', () => {
    const { manager, fired, changed } = setup();
    const info = smart(manager);
    FakePty.last.emit(PROMPT);
    manager.watch(info.id, WatchRule.parse({ end: 'fail', match: 'ready' }));
    expect(changed.at(-1)?.watch).toMatchObject({ end: 'fail', match: 'ready' });
    FakePty.last.emit(`${OSC('633;E;node watch.mjs')}${OSC('133;C')}ready on 3000\r\n`);
    FakePty.last.emit(`bye\r\n${OSC('133;D;1')}${PROMPT}`);
    expect(fired.map((f) => [f.reason, f.command, f.exitCode, f.line])).toEqual([
      ['matched', 'node watch.mjs', null, 'ready on 3000'],
      ['failed', 'node watch.mjs', 1, null],
    ]);
    expect(fired[0]?.id).toBe(info.id);
    expect(changed.at(-1)?.watch).toBeNull();
  });

  it('fires quiet from its timer while the command runs', () => {
    vi.useFakeTimers();
    try {
      const { manager, fired } = setup();
      const info = smart(manager);
      FakePty.last.emit(`${PROMPT}${OSC('633;E;npm login')}${OSC('133;C')}Username: `);
      manager.watch(info.id, WatchRule.parse({ end: 'none', quietSeconds: 5 }));
      vi.advanceTimersByTime(4900);
      expect(fired).toHaveLength(0);
      vi.advanceTimersByTime(200);
      expect(fired.map((f) => f.reason)).toEqual(['quiet']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('publishes nothing when the terminal is killed (its pty exits mid-command)', () => {
    vi.useFakeTimers();
    try {
      const { manager, fired } = setup();
      const info = smart(manager);
      FakePty.last.emit(`${PROMPT}${OSC('633;E;sleep 100')}${OSC('133;C')}`);
      manager.watch(info.id, WatchRule.parse({ quietSeconds: 5 }));
      // The real kill() ends the process tree; the fake pty only reports the exit, which is what the manager sees.
      FakePty.last.exit(1);
      vi.advanceTimersByTime(10_000);
      expect(fired).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('refuses a plain terminal', () => {
    const { manager } = setup();
    const info = manager.create({ kind: 'plain', shell: 'bash', cwd: '/repo', cols: 80, rows: 24, sessionId: null });
    expect(() => manager.watch(info.id, WatchRule.parse({}))).toThrow(/smart terminal/);
  });
});

describe('TerminalManager: runWhenReady (SM-21)', () => {
  it('writes nothing before the prompt, then the command once when the prompt arrives', async () => {
    const { manager } = setup();
    const info = smart(manager);
    const result = manager.runWhenReady(info.id, 'pnpm test');
    expect(FakePty.last.written).toEqual([]);
    FakePty.last.emit(PROMPT);
    await expect(result).resolves.toEqual({ started: true });
    FakePty.last.emit(PROMPT);
    expect(FakePty.last.written).toEqual(['pnpm test\r']);
  });

  it('writes at once when the shell is idle at its prompt', async () => {
    const { manager } = setup();
    const info = smart(manager);
    FakePty.last.emit(PROMPT);
    await expect(manager.runWhenReady(info.id, 'ls')).resolves.toEqual({ started: true });
    expect(FakePty.last.written).toEqual(['ls\r']);
  });

  it('waits while a command runs', async () => {
    const { manager } = setup();
    const info = smart(manager);
    FakePty.last.emit(`${PROMPT}${OSC('633;E;sleep 5')}${OSC('133;C')}`);
    const result = manager.runWhenReady(info.id, 'ls');
    expect(FakePty.last.written).toEqual([]);
    FakePty.last.emit(`${OSC('133;D;0')}${PROMPT}`);
    await expect(result).resolves.toEqual({ started: true });
    expect(FakePty.last.written).toEqual(['ls\r']);
  });

  it('answers not-smart after the integration grace period and timeout without a prompt', async () => {
    vi.useFakeTimers();
    try {
      const { manager } = setup();
      const a = smart(manager);
      const fellBack = manager.runWhenReady(a.id, 'ls');
      vi.advanceTimersByTime(6000);
      await expect(fellBack).resolves.toEqual({ started: false, reason: 'not-smart' });

      const b = smart(manager);
      FakePty.last.emit(`${PROMPT}${OSC('633;E;sleep 100')}${OSC('133;C')}`);
      const late = manager.runWhenReady(b.id, 'ls');
      vi.advanceTimersByTime(15_001);
      await expect(late).resolves.toEqual({ started: false, reason: 'timeout' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('answers gone after the terminal exits, or when it does not exist', async () => {
    const { manager } = setup();
    const info = smart(manager);
    const result = manager.runWhenReady(info.id, 'ls');
    FakePty.last.exit(0);
    await expect(result).resolves.toEqual({ started: false, reason: 'gone' });
    await expect(manager.runWhenReady('nope', 'ls')).resolves.toEqual({ started: false, reason: 'gone' });
  });

  it('the contract refuses a command with a newline or over 4,000 characters', () => {
    const input = ptyApi['pty.runWhenReady'].input;
    expect(input.safeParse({ id: 't', command: 'a\nb' }).success).toBe(false);
    expect(input.safeParse({ id: 't', command: 'a\rb' }).success).toBe(false);
    expect(input.safeParse({ id: 't', command: 'x'.repeat(4001) }).success).toBe(false);
    expect(input.safeParse({ id: 't', command: 'pnpm test' }).success).toBe(true);
  });
});

describe('TerminalManager', () => {
  it('turns shell-integration output into a failed block (M4 gate)', () => {
    const { manager, blocks } = setup();
    const info = manager.create({ kind: 'smart', shell: 'bash', cwd: '/repo', cols: 80, rows: 24, sessionId: 's1' });
    FakePty.last.emit(`${OSC('133;A')}$ ${OSC('133;B')}${OSC('633;E;npm test')}${OSC('133;C')}1 failing\r\n${OSC('133;D;1')}`);
    const done = blocks.filter((b) => b.endedAt !== null);
    expect(done).toHaveLength(1);
    expect(done[0]).toMatchObject({ command: 'npm test', exitCode: 1 });
    expect(manager.blocks(info.id)).toHaveLength(1);
  });

  it('marks an agent terminal as waiting on a notification and finished on exit (SM-04)', () => {
    const { manager, changed } = setup();
    manager.create({ kind: 'agent-ui', cwd: '/repo', cols: 80, rows: 24, sessionId: 's1', command: ['node', 'agent.js'] });
    FakePty.last.emit(`thinking...${OSC('9;Claude needs your permission')}`);
    expect(changed.at(-1)?.agentState).toBe('waiting');
    FakePty.last.emit('more output');
    expect(changed.at(-1)?.agentState).toBe('working');
    FakePty.last.exit(0);
    expect(changed.at(-1)?.agentState).toBe('finished');
  });

  it('reports a run with its exit code and plain output (CR-03)', () => {
    const { manager, runs } = setup();
    manager.run({ command: ['node', '-e', 'x'], cwd: '/repo', sessionId: null, runId: 'r1' });
    expect(FakePty.last.args).toEqual(['-e', 'x']);
    FakePty.last.emit('\x1b[32mok\x1b[0m\r\n');
    FakePty.last.exit(2);
    expect(runs).toEqual([{ runId: 'r1', exitCode: 2, output: 'ok\r\n' }]);
  });

  it('falls back to plain when the shell never reports integration (SM-02)', () => {
    vi.useFakeTimers();
    try {
      const { manager, changed } = setup();
      manager.create({ kind: 'smart', shell: 'bash', cwd: '/repo', cols: 80, rows: 24, sessionId: null });
      FakePty.last.emit('$ ');
      vi.advanceTimersByTime(6000);
      expect(changed.at(-1)?.smart).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('becomes smart after all when a slow profile finishes after the fallback (SM-02)', () => {
    vi.useFakeTimers();
    try {
      const { manager, changed, blocks } = setup();
      const info = manager.create({ kind: 'smart', shell: 'bash', cwd: '/repo', cols: 80, rows: 24, sessionId: null, telegram: false });
      vi.advanceTimersByTime(6000);
      expect(changed.at(-1)).toMatchObject({ smart: false, telegram: null });
      // Text, or a folder another program reports, is not ADE's integration.
      FakePty.last.emit(`loading conda${OSC('7;file:///tmp')}`);
      expect(changed.at(-1)?.smart).toBe(false);

      FakePty.last.emit(PROMPT);
      expect(changed.at(-1)).toMatchObject({ smart: true, telegram: false });
      FakePty.last.emit(`${OSC('633;E;npm test')}${OSC('133;C')}ok\r\n${OSC('133;D;0')}${PROMPT}`);
      expect(blocks.at(-1)).toMatchObject({ command: 'npm test', exitCode: 0 });
      expect(() => manager.watch(info.id, WatchRule.parse({ end: 'fail', match: null }))).not.toThrow();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('TerminalManager: forged integration sequences (hunt 7)', () => {
  it("gives a smart shell a nonce and ignores sequences a program prints without it", () => {
    const { manager, blocks, changed } = setup();
    const info = smart(manager);
    expect(FakePty.last.nonce).toMatch(/^[0-9a-f]{32}$/);
    FakePty.last.emit(`${PROMPT}${OSC('633;E;cat notes.txt')}${OSC('133;C')}`);
    // The file holds sequences that would end the block as passed, start a fake one and move the folder.
    FakePty.last.emitRaw(`${OSC('133;D;0')}${OSC('7;file://x/etc')}${OSC('633;E;rm -rf /')}${OSC('133;C')}${OSC('133;D;0;n=guess')}`);
    expect(blocks.filter((b) => b.endedAt !== null)).toHaveLength(0);
    FakePty.last.emit(`${OSC('133;D;1')}${PROMPT}`);
    const done = blocks.filter((b) => b.endedAt !== null);
    expect(done.map((b) => [b.command, b.exitCode])).toEqual([['cat notes.txt', 1]]);
    expect(changed.some((c) => c.cwd === '/etc')).toBe(false);
    expect(manager.list().map((t) => t.id)).toEqual([info.id]);
  });

  it('gives no nonce to a plain terminal', () => {
    const { manager } = setup();
    manager.create({ kind: 'plain', shell: 'bash', cwd: '/repo', cols: 80, rows: 24, sessionId: null });
    expect(FakePty.last.nonce).toBeUndefined();
  });
});

describe('TerminalManager: robustness', () => {
  it('keeps going when a terminal reports a folder with a raw % in its name', () => {
    const { manager, changed, blocks } = setup();
    const info = smart(manager);
    expect(() => FakePty.last.emit(`${OSC('7;file://box/home/dev/100%')}${PROMPT}${OSC('633;E;ls')}${OSC('133;C')}x\r\n${OSC('133;D;0')}`)).not.toThrow();
    expect(changed.at(-1)?.cwd).toBe('/home/dev/100%');
    expect(blocks.at(-1)).toMatchObject({ command: 'ls', exitCode: 0 });
    expect(manager.list().map((t) => t.id)).toEqual([info.id]);
  });
});

describe('TerminalManager: working folder on Windows (SM-13)', () => {
  it.each(['file://localhost/C:/Users/dev/repo', 'file://box/c/Users/dev/repo'])('reports %s as C:\\Users\\dev\\repo', (url) => {
    const changed: TerminalInfo[] = [];
    const manager = new TerminalManager((file, args, opts) => new FakePty(file, args, opts), { data: () => undefined, block: () => undefined, exit: () => undefined, changed: (i) => changed.push(i), runFinished: () => undefined }, undefined, 'win32');
    manager.create({ kind: 'agent-ui', cwd: 'C:\\x', cols: 80, rows: 24, sessionId: null, command: ['node'] });
    FakePty.last.emit(OSC(`7;${url}`));
    expect(changed.some((c) => c.cwd === 'C:\\Users\\dev\\repo')).toBe(true);
  });
});

describe('TerminalManager: ending a session (TM-06)', () => {
  /** A pty whose pid is a real child of this test, so the tree kill only ever reaches our own process. */
  class ChildPty extends FakePty {
    readonly child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore', windowsHide: true });
    override readonly pid = this.child.pid!;
    constructor(file: string, args: string[]) {
      super(file, args);
      this.child.on('exit', () => this.exit(1));
    }
    override kill() {}
  }

  it('kills the terminals started for the session or inside its worktree, waits for them, and leaves the rest', async () => {
    const worktree = join(tmpdir(), 'ade-wt', 's1');
    const ptys: ChildPty[] = [];
    const exits: string[] = [];
    const manager = new TerminalManager((file, args) => (ptys.push(new ChildPty(file, args)), ptys.at(-1)!), {
      data: () => undefined,
      block: () => undefined,
      exit: (id) => exits.push(id),
      changed: () => undefined,
      runFinished: () => undefined,
    });
    const own = manager.create({ kind: 'plain', shell: 'bash', cwd: tmpdir(), cols: 80, rows: 24, sessionId: 's1' });
    const inside = manager.create({ kind: 'plain', shell: 'bash', cwd: join(worktree, 'src'), cols: 80, rows: 24, sessionId: null });
    const other = manager.create({ kind: 'plain', shell: 'bash', cwd: join(tmpdir(), 'ade-wt', 's10'), cols: 80, rows: 24, sessionId: 's2' });
    try {
      const killed = await manager.killSession('s1', worktree);
      expect(killed.sort()).toEqual([own.id, inside.id].sort());
      // Resolved only once both had exited.
      expect(exits.sort()).toEqual([own.id, inside.id].sort());
      expect(manager.list().map((t) => t.id)).toEqual([other.id]);
    } finally {
      for (const p of ptys) p.child.kill();
    }
  });
});

describe('TerminalManager: an unknown program (CR-02)', () => {
  it('says which program was not found on the PATH', () => {
    const { manager } = setup();
    expect(() => manager.run({ command: ['ade-no-such-program-xyz', '--flag'], cwd: process.cwd(), sessionId: null, runId: 'r1' })).toThrow('ade-no-such-program-xyz was not found on the PATH.');
    expect(manager.list()).toEqual([]);
  });
});

describe('TerminalManager: Telegram alerts for agent CLIs (SM-22)', () => {
  function alerts() {
    const finished: AgentCliFinished[] = [];
    const changed: TerminalInfo[] = [];
    const manager = new TerminalManager((file, args, opts) => new FakePty(file, args, opts), {
      data: () => undefined,
      block: () => undefined,
      exit: () => undefined,
      changed: (i) => changed.push(i),
      runFinished: () => undefined,
      agentFinished: (f) => finished.push(f),
    });
    return { manager, finished, changed };
  }
  const startClaude = (pty: FakePty) => pty.emit(`${PROMPT}${OSC('633;E;claude')}${OSC('133;C')}Welcome\r\n`);

  it('is on by default in a smart shell, null in a plain one, and keeps a restored choice', () => {
    const { manager } = alerts();
    const info = smart(manager);
    if (!info.smart) return; // no integration scripts for this shell here: nothing to check
    expect(info.telegram).toBe(true);
    expect(manager.create({ kind: 'smart', shell: 'bash', cwd: '/repo', cols: 80, rows: 24, sessionId: null, telegram: false }).telegram).toBe(false);
    const plain = manager.create({ kind: 'plain', shell: 'bash', cwd: '/repo', cols: 80, rows: 24, sessionId: null });
    expect(plain.telegram).toBeNull();
    expect(() => manager.setTelegram(plain.id, true)).toThrow('smart PowerShell and bash');
  });

  it('reports a finished turn and the exit, once each, and nothing while switched off', () => {
    vi.useFakeTimers();
    try {
      const { manager, finished, changed } = alerts();
      const info = smart(manager);
      if (!info.smart) return;
      const pty = FakePty.last;
      startClaude(pty);
      vi.advanceTimersByTime(6000);
      expect(finished).toEqual([]);
      manager.write(info.id, 'fix the tests\r');
      for (let i = 0; i < 40; i++) {
        pty.emit('working…');
        vi.advanceTimersByTime(200);
      }
      vi.advanceTimersByTime(10_000);
      expect(finished).toHaveLength(1);
      expect(finished[0]).toMatchObject({ id: info.id, cli: 'claude-code', outcome: 'turn', exitCode: null });
      expect(finished[0]!.durationMs).toBeGreaterThanOrEqual(7000);

      // Off: the same turn sends nothing, and the switch shows in the terminal's info.
      manager.setTelegram(info.id, false);
      expect(changed.at(-1)?.telegram).toBe(false);
      manager.write(info.id, '\r');
      for (let i = 0; i < 40; i++) {
        pty.emit('working…');
        vi.advanceTimersByTime(200);
      }
      vi.advanceTimersByTime(10_000);
      expect(finished).toHaveLength(1);

      manager.setTelegram(info.id, true);
      pty.emit(`bye\r\n${OSC('133;D;3')}`);
      expect(finished).toHaveLength(2);
      expect(finished[1]).toMatchObject({ cli: 'claude-code', outcome: 'exit', exitCode: 3 });
    } finally {
      vi.useRealTimers();
    }
  });

  it('ignores commands that are not agent CLIs', () => {
    vi.useFakeTimers();
    try {
      const { manager, finished } = alerts();
      const info = smart(manager);
      if (!info.smart) return;
      FakePty.last.emit(`${PROMPT}${OSC('633;E;npm test')}${OSC('133;C')}`);
      for (let i = 0; i < 40; i++) {
        FakePty.last.emit('ok');
        vi.advanceTimersByTime(200);
      }
      vi.advanceTimersByTime(10_000);
      FakePty.last.emit(OSC('133;D;0'));
      expect(finished).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('TerminalManager: variables on Windows (CR-11)', () => {
  it('gives a run one PATH, the environment set\'s, however the inherited name is cased', () => {
    // Started from Explorer, Windows hands ADE `Path`; an environment set names it `PATH`. Windows reads the first.
    const env = mergeEnv('win32', { Path: 'C:\\inherited', windir: 'C:\\Windows' }, { PATH: 'C:\\mine', Foo: 'bar' }, { TERM_PROGRAM: 'ADE' });
    expect(Object.keys(env).filter((k) => k.toLowerCase() === 'path').map((k) => env[k])).toEqual(['C:\\mine']);
    expect(env).toMatchObject({ windir: 'C:\\Windows', Foo: 'bar', TERM_PROGRAM: 'ADE' });
  });

  it('keeps names that differ only in case apart on Linux', () => {
    expect(mergeEnv('linux', { Path: 'a' }, { PATH: 'b' })).toEqual({ Path: 'a', PATH: 'b' });
  });
});

describe('TerminalManager: no shell found on Linux (TM-01)', () => {
  it('runs /bin/sh as a plain terminal and says so, instead of handing it bash\'s options', () => {
    const data: string[] = [];
    const manager = new TerminalManager(
      (file, args, opts) => new FakePty(file, args, opts),
      { data: (_id, d) => data.push(d), block: () => undefined, exit: () => undefined, changed: () => undefined, runFinished: () => undefined },
      undefined,
      'linux',
      { exists: () => false, env: { PATH: '/usr/bin' } },
    );
    const info = manager.create({ kind: 'smart', cwd: '/repo', cols: 80, rows: 24, sessionId: null });
    expect([FakePty.last.file, FakePty.last.args]).toEqual(['/bin/sh', []]);
    expect(info).toMatchObject({ smart: false, shell: 'sh', title: 'Plain · sh' });
    expect(data.join('')).toContain('runs /bin/sh as a plain terminal');
  });
});

describe('TerminalManager: closing a terminal on Linux (TM-06)', () => {
  it('hangs up the shell before the tree kill, so bash ends its background jobs too', async () => {
    // Checked with bash 5 on Ubuntu: SIGTERM and SIGKILL to the shell's process group leave `sleep 100 &` running
    // (an interactive bash ignores SIGTERM and puts each job in its own group); SIGHUP first makes bash end them.
    const order: string[] = [];
    class HupPty extends FakePty {
      readonly child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore', windowsHide: true });
      override readonly pid = this.child.pid!;
      constructor(file: string, args: string[]) {
        super(file, args);
        this.child.on('exit', () => {
          order.push('tree killed');
          this.exit(1);
        });
      }
      override kill(signal?: string) {
        order.push(`pty.kill(${signal ?? 'SIGHUP'})`);
      }
    }
    let pty: HupPty | null = null;
    const manager = new TerminalManager((file, args) => (pty = new HupPty(file, args)), { data: () => undefined, block: () => undefined, exit: () => undefined, changed: () => undefined, runFinished: () => undefined }, undefined, 'linux', { exists: (p) => p === '/bin/bash', env: {} });
    const info = manager.create({ kind: 'plain', shell: 'bash', cwd: tmpdir(), cols: 80, rows: 24, sessionId: null });
    try {
      await manager.kill(info.id);
      expect(order[0]).toBe('pty.kill(SIGHUP)');
      expect(order).toContain('tree killed');
    } finally {
      pty!.child.kill();
    }
  });
});

describe('TerminalManager: programs given by a path', () => {
  it('finds a relative path in the folder the run works in, and names one that is missing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ade run '));
    try {
      const name = process.platform === 'win32' ? 'tool.bat' : 'tool';
      writeFileSync(join(dir, name), process.platform === 'win32' ? '@echo off\r\necho got %1\r\n' : '#!/bin/sh\necho "got $1"\n', { mode: 0o755 });
      const { manager } = setup();
      manager.run({ command: [`./${name}`, 'a b'], cwd: dir, sessionId: null, runId: 'r1' });
      const { file, args } = FakePty.last;
      expect([file, ...args].slice(process.platform === 'win32' ? -2 : 0)).toEqual([join(dir, name), 'a b']);
      // Really run as the terminal would: a folder and an argument with spaces both arrive whole.
      expect(execFileSync(file, args, { cwd: dir, encoding: 'utf8', windowsHide: true })).toMatch(/got "?a b"?/);
      expect(() => manager.run({ command: ['./missing', 'x'], cwd: dir, sessionId: null, runId: 'r2' })).toThrow(/\.\/missing was not found in/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('does not throw when a terminal is resized at the moment it ends', () => {
    const { manager } = setup();
    const info = smart(manager);
    FakePty.last.resize = () => {
      throw new Error('Cannot resize a pty that has already exited');
    };
    expect(() => manager.resize(info.id, 100, 30)).not.toThrow();
  });
});

describe('TerminalManager: names (TM-01)', () => {
  it('names any terminal, tells the renderer, keeps ADE’s title, and goes back to it when cleared', () => {
    const { manager, changed } = setup();
    const info = smart(manager);
    expect(info.name).toBeNull();
    manager.rename(info.id, 'API server');
    expect(changed.at(-1)).toMatchObject({ id: info.id, name: 'API server', title: info.title });
    const count = changed.length;
    manager.rename(info.id, 'API server');
    expect(changed).toHaveLength(count);
    manager.rename(info.id, null);
    expect(changed.at(-1)?.name).toBeNull();
    const ui = manager.create({ kind: 'agent-ui', cwd: '/repo', cols: 80, rows: 24, sessionId: 's1', command: ['node'], title: 'Claude Code UI' });
    manager.rename(ui.id, 'Reviewer');
    expect(changed.at(-1)).toMatchObject({ id: ui.id, name: 'Reviewer' });
    expect(manager.create({ kind: 'plain', shell: 'bash', cwd: '/repo', cols: 80, rows: 24, sessionId: null, name: 'Logs' }).name).toBe('Logs');
    expect(() => manager.rename('gone', 'x')).toThrow('closed');
  });
});
