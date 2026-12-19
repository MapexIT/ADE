import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HELPER_VERSION } from '../src/helper.ts';
import { localNodeTransport, RemoteTarget, type TransportFactory } from '../src/remote-target.ts';
import { registerRemote, remoteFor, unregisterRemote } from '../src/registry.ts';

let root: string;
let target: RemoteTarget;
let base: string;

const makeTarget = (transport?: TransportFactory) =>
  new RemoteTarget({ destination: 'me@devbox', base, transport: transport ?? localNodeTransport({ node: process.execPath, home: join(root, 'home') }) });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ade-remote-'));
  base = join(root, 'userData', 'remote-hosts');
  target = makeTarget();
});

afterEach(async () => {
  await target.close();
  unregisterRemote(target);
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

/** The stand-in path for a local folder, which the local transport treats as "remote". */
const v = (local: string) => target.toHost(local);

describe('RemoteTarget over the real helper (HI-17)', () => {
  it('uploads the helper once, says hello, and keeps it for the next connection', async () => {
    await target.ready();
    expect(target.state.kind).toBe('connected');
    expect(target.info?.home).toBe(join(root, 'home'));
    expect(target.words).toBe('Connected to me@devbox');
    const helper = join(root, 'home', '.ade-remote', HELPER_VERSION, 'helper.cjs');
    const fs = await import('node:fs');
    expect(fs.existsSync(helper)).toBe(true);
    const before = fs.statSync(helper).mtimeMs;
    await target.close();
    expect(target.state.kind).toBe('idle');
    await target.ready();
    expect(fs.statSync(helper).mtimeMs).toBe(before);
  });

  it('runs programs with stand-in paths mapped, input, exit codes and missing programs', async () => {
    const dir = join(root, 'work');
    await target.fs.mkdir(v(dir), { recursive: true });
    await target.fs.writeFile(v(join(dir, 'a.txt')), 'hello');
    const r = await target.exec(process.execPath, ['-e', 'process.stdin.pipe(process.stdout); console.error(require("fs").readFileSync(process.argv[1], "utf8"))', v(join(dir, 'a.txt'))], {
      cwd: v(dir),
      input: 'from stdin',
    });
    expect(r.code).toBe(0);
    expect(r.stdout.toString()).toBe('from stdin');
    expect(r.stderr.toString().trim()).toBe('hello');
    const fail = await target.exec(process.execPath, ['-e', 'process.exit(3)'], { cwd: v(dir) });
    expect(fail.code).toBe(3);
    const missing = await target.exec('ade-no-such-program', [], { cwd: v(dir) });
    expect(missing.error?.code).toBe('ENOENT');
    const slow = await target.exec(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { cwd: v(dir), timeoutMs: 300 });
    expect(slow.error?.code).toBe('ETIMEDOUT');
  });

  it('loses nothing when the first output arrives together with the answer to the start, as over a network', async () => {
    const real = localNodeTransport({ node: process.execPath, home: join(root, 'home') });
    const batching = makeTarget(() => {
      const spec = real();
      // Holds everything the helper prints for 30 ms and passes it on in one piece.
      const relay = `const {spawn}=require('child_process');const c=spawn(process.argv[1],process.argv.slice(2),{stdio:['pipe','pipe','inherit'],windowsHide:true});process.stdin.pipe(c.stdin);let b=[];c.stdout.on('data',d=>b.push(d));setInterval(()=>{if(b.length){process.stdout.write(Buffer.concat(b));b=[]}},30);c.on('exit',x=>setTimeout(()=>process.exit(x??0),60))`;
      return { ...spec, command: process.execPath, args: ['-e', relay, spec.command, ...spec.args] };
    });
    try {
      const run = (cmd: string, args: string[]) =>
        new Promise<{ out: string; error: string | null }>((done) => {
          const p = batching.spawn(cmd, args, { cwd: batching.toHost(root) });
          let out = '';
          let error: string | null = null;
          p.stdout.on('data', (d: Buffer) => (out += d.toString()));
          p.on('error', (e: Error & { code?: string }) => {
            error = e.code ?? e.message;
            done({ out, error });
          });
          p.on('close', () => done({ out, error }));
        });
      await batching.ready();
      expect((await run('ade-no-such-program', [])).error).toBe('ENOENT');
      const all = await Promise.all(Array.from({ length: 8 }, () => run(process.execPath, ['-e', 'console.log("hi")'])));
      expect(all.map((r) => r.out.trim())).toEqual(Array(8).fill('hi'));
    } finally {
      await batching.close();
    }
  });

  it('does file operations with node:fs semantics, errors included', async () => {
    const dir = v(join(root, 'files'));
    await target.fs.mkdir(join(dir, 'a', 'b'), { recursive: true });
    await target.fs.writeFile(join(dir, 'a', 'b', 'x.bin'), Buffer.from([0, 1, 2, 255]));
    expect([...(await target.fs.readFile(join(dir, 'a', 'b', 'x.bin')))]).toEqual([0, 1, 2, 255]);
    await target.fs.copyFile(join(dir, 'a', 'b', 'x.bin'), join(dir, 'y.bin'));
    await target.fs.rename(join(dir, 'y.bin'), join(dir, 'z.bin'));
    const st = await target.fs.stat(join(dir, 'z.bin'));
    expect(st.isFile()).toBe(true);
    expect(st.size).toBe(4);
    await target.fs.utimes(join(dir, 'z.bin'), new Date(1_600_000_000_000), new Date(1_600_000_000_000));
    expect((await target.fs.stat(join(dir, 'z.bin'))).mtimeMs).toBe(1_600_000_000_000);
    expect((await target.fs.readdir(dir)).sort()).toEqual(['a', 'z.bin']);
    expect((await target.fs.readdirTypes(dir)).find((e) => e.name === 'a')?.isDirectory()).toBe(true);
    await expect(target.fs.readFile(join(dir, 'nope'))).rejects.toMatchObject({ code: 'ENOENT' });
    const tmp = await target.fs.mkdtemp(join(await target.tmpdir(), 'ade-test-'));
    expect(target.owns(tmp)).toBe(true);
    await target.fs.rm(tmp, { recursive: true, force: true });
    await target.fs.rm(join(dir, 'a'), { recursive: true, force: true });
    await target.fs.unlink(join(dir, 'z.bin'));
    expect(await target.fs.readdir(dir)).toEqual([]);
    expect(await target.fs.realpath(dir)).toBe(target.toHost(await import('node:fs').then((f) => f.realpathSync.native(join(root, 'files')))));
  });

  it('streams a long-running process both ways and ends its whole tree on kill', async () => {
    const dir = v(root);
    const proc = target.spawn(process.execPath, ['-e', 'process.stdin.on("data", (d) => process.stdout.write("echo:" + d)); setInterval(() => {}, 1000)'], { cwd: dir });
    let out = '';
    proc.stdout.on('data', (d: Buffer) => (out += d.toString()));
    proc.stdin!.write('ping\n');
    await waitFor(() => out.includes('echo:ping'));
    expect(proc.pid).toBeUndefined();
    expect(proc.remotePid).toBeGreaterThan(0);
    const exited = new Promise<unknown[]>((r) => proc.once('exit', (...a: unknown[]) => r(a)));
    await target.killTree(proc);
    await exited;
    expect(proc.running).toBe(false);
  });

  it('a lost connection ends remote processes with words, then reconnects with backoff', async () => {
    await target.ready();
    const proc = target.spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { cwd: v(root) });
    await new Promise((r) => proc.once('spawn', r));
    let err = '';
    proc.stderr.on('data', (d: Buffer) => (err += d.toString()));
    const states: string[] = [];
    target.on('state', (s: { kind: string }) => states.push(s.kind));
    const exited = new Promise((r) => proc.once('exit', r));
    // Kill the transport (as if the network dropped).
    (target as unknown as { child: { kill(): void } }).child.kill();
    await exited;
    expect(err).toContain('The connection to me@devbox was lost.');
    expect(states[0]).toBe('waiting');
    expect(target.words).toMatch(/^Connection lost — reconnecting in 1 s/);
    await target.ready();
    expect(states).toEqual(['waiting', 'connecting', 'connected']);
  });

  it('Disconnect ends remote processes and stays disconnected; Connect opens it again', async () => {
    await target.ready();
    const proc = target.spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { cwd: v(root) });
    await new Promise((r) => proc.once('spawn', r));
    let err = '';
    proc.stderr.on('data', (d: Buffer) => (err += d.toString()));
    const exited = new Promise((r) => proc.once('exit', r));
    target.disconnect();
    await exited;
    expect(err).toContain('You disconnected from me@devbox.');
    expect(target.state).toEqual({ kind: 'disconnected' });
    expect(target.words).toBe('Disconnected from me@devbox by you. ADE does not reconnect until you press Connect.');
    // Nothing reconnects on its own: requests are refused in words.
    await expect(target.ready()).rejects.toThrow(/Disconnected from me@devbox by you/);
    await expect(target.which(['node'])).rejects.toMatchObject({ code: 'ENOTCONN' });
    expect(target.state.kind).toBe('disconnected');
    target.connect();
    await target.ready();
    expect(target.state.kind).toBe('connected');
  });

  it('Reconnect now drops an open connection and opens it again', async () => {
    await target.ready();
    const states: string[] = [];
    target.on('state', (s: { kind: string }) => states.push(s.kind));
    target.reconnect();
    expect(target.state).toEqual({ kind: 'connecting', attempt: 1 });
    await target.ready();
    expect(states).toEqual(['connecting', 'connected']);
  });

  it('Check connection: a round trip to the helper when connected, a probe when not, never changing the state', async () => {
    const idle = await target.check();
    expect(idle).toMatchObject({ ok: true, via: 'ssh' });
    expect(idle.words).toMatch(/^ssh reached me@devbox in \d+ ms\. Press Connect to open the connection\.$/);
    expect(target.state.kind).toBe('idle');
    await target.ready();
    expect(target.latencyMs).not.toBeNull();
    const live = await target.check();
    expect(live).toMatchObject({ ok: true, via: 'helper' });
    expect(live.words).toMatch(/^Connected to me@devbox · \d+ ms round trip to ADE's helper\.$/);
    expect(target.latencyMs).toBe(live.latencyMs);
    target.disconnect();
    const off = await target.check();
    expect(off.words).toMatch(/ADE stays disconnected until you press Connect\.$/);
    expect(target.state.kind).toBe('disconnected');
  });

  it('Check connection reports a probe that fails, in words', async () => {
    await target.close();
    target = makeTarget(() => ({ command: process.execPath, args: ['-e', '0'], probe: { command: process.execPath, args: ['-e', 'console.error("ssh: connect to host devbox port 22: Connection refused"); process.exit(255)'] } }));
    const r = await target.check();
    expect(r).toMatchObject({ ok: false, via: 'ssh', latencyMs: null });
    expect(r.words).toBe('ssh could not reach me@devbox. ssh: connect to host devbox port 22: Connection refused');
    expect(target.state.kind).toBe('idle');
  });

  it('waits up to the configured maximum and arms the retry with a time for the countdown', async () => {
    await target.close();
    let maxBackoffMs = 60_000;
    target = new RemoteTarget({
      destination: 'me@devbox',
      base,
      transport: () => ({ command: process.execPath, args: ['-e', 'process.exit(1)'] }),
      reconnect: () => ({ maxBackoffMs, autoReconnect: true }),
    });
    const waiting = new Promise<void>((r) => target.on('state', (s: { kind: string }) => s.kind === 'waiting' && r()));
    void target.ready().catch(() => undefined);
    await waiting;
    expect(target.state).toMatchObject({ kind: 'waiting', attempt: 2 });
    const at = target.retryAt!;
    expect(at).toBeGreaterThan(Date.now());
    expect(at - Date.now()).toBeLessThanOrEqual(1100);
    maxBackoffMs = 5_000;
    target.settingsChanged();
    expect(target.state.kind).toBe('waiting');
    target.disconnect();
    expect(target.retryAt).toBeNull();
  });

  it('a first try that does not get through says so at once, while the automatic retries go on', async () => {
    await target.close();
    target = makeTarget(() => ({ command: process.execPath, args: ['-e', 'process.exit(1)'] }));
    await expect(target.retry()).rejects.toThrow();
    expect(target.state.kind).toBe('waiting');
  });

  it('reports a missing Node.js clearly and does not retry', async () => {
    await target.close();
    target = makeTarget(() => ({ command: process.execPath, args: ['-e', 'console.log(JSON.stringify({t:"no-node"}))'] }));
    await expect(target.ready()).rejects.toThrow(/Node\.js was not found on the remote machine\. Install Node\.js 18/);
    expect(target.state).toMatchObject({ kind: 'failed', action: 'install-node' });
  });

  it('reports an old Node.js clearly', async () => {
    await target.close();
    target = makeTarget(() => ({ command: process.execPath, args: ['-e', 'console.log(JSON.stringify({t:"loader",have:false,node:"v16.20.0"})); setInterval(()=>{},1000)'] }));
    await expect(target.ready()).rejects.toThrow(/Node\.js v16\.20\.0; ADE needs 18 or newer/);
    expect(target.state).toMatchObject({ kind: 'failed', action: 'update-node' });
  });

  it('reads ssh failures from stderr: an untrusted host key needs the user', async () => {
    await target.close();
    target = makeTarget(() => ({ command: process.execPath, args: ['-e', 'console.error("Host key verification failed."); process.exit(255)'] }));
    await expect(target.ready()).rejects.toThrow(/does not know this host key/);
    expect(target.state).toMatchObject({ kind: 'failed', action: 'trust-host' });
  });

  it('the registry finds the target for its stand-in paths only', () => {
    registerRemote(target);
    expect(remoteFor(v(join(root, 'x')))).toBe(target);
    expect(remoteFor(join(root, 'x'))).toBeNull();
    expect(remoteFor(null)).toBeNull();
  });
});

function waitFor(check: () => boolean, timeoutMs = 10_000): Promise<void> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      if (check()) return resolve();
      if (Date.now() - started > timeoutMs) return reject(new Error('timed out'));
      setTimeout(tick, 20);
    };
    tick();
  });
}

describe('remote helper heartbeat (hunt 7)', () => {
  const helperPath = fileURLToPath(new URL('../helper/ade-remote-helper.cjs', import.meta.url));
  const startHelper = async () => {
    const { spawn } = await import('node:child_process');
    const child = spawn(process.execPath, ['-e', `require(${JSON.stringify(helperPath)}).start(Buffer.alloc(0))`], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
    const exited = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)));
    return { child, exited };
  };

  it('ends itself after three missed pings, and not while the pings come', async () => {
    const { child, exited } = await startHelper();
    let done = false;
    void exited.then(() => (done = true));
    const ping = () => child.stdin.write('{"t":"ping","every":100}\n');
    ping();
    for (let i = 0; i < 8; i++) {
      await new Promise((r) => setTimeout(r, 100));
      ping();
    }
    expect(done).toBe(false);
    // The pings stop; the stream stays open, as when the network drops.
    const started = Date.now();
    expect(await exited).toBe(0);
    expect(Date.now() - started).toBeGreaterThanOrEqual(250);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it('never ends by itself when ADE does not ping (an older ADE)', async () => {
    const { child, exited } = await startHelper();
    let done = false;
    void exited.then(() => (done = true));
    await new Promise((r) => setTimeout(r, 600));
    expect(done).toBe(false);
    child.stdin.end();
    expect(await exited).toBe(0);
  });

  it('RemoteTarget pings the helper while connected', async () => {
    target = new RemoteTarget({ destination: 'me@devbox', base, transport: localNodeTransport({ node: process.execPath, home: join(root, 'home') }), heartbeatMs: 50 });
    await target.ready();
    await new Promise((r) => setTimeout(r, 400));
    // Still connected after many heartbeat periods: the pings keep the helper going.
    expect(target.state.kind).toBe('connected');
    expect((await target.exec(process.execPath, ['-e', 'process.exit(0)'], { cwd: target.toHost(root) })).code).toBe(0);
  });
});
