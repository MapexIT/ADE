'use strict';
/**
 * ADE remote helper (HI-17). ADE uploads this file over its one `ssh` connection to `~/.ade-remote/<version>/` on the
 * remote machine and runs it with the remote `node` (18 or newer). It has no dependencies.
 *
 * It speaks newline-delimited JSON on stdin and stdout (packages/remote/src/rpc.ts): requests `{ id, m, p }`, replies
 * `{ id, r }` or `{ id, e }`, and events `{ ev, ... }` for process output and exits. Bytes travel as base64.
 *
 * Processes are started with argument arrays, never through a shell. On POSIX each one leads its own process group,
 * so `kill` ends everything it started. When the connection ends (stdin closes) every process is ended too.
 */
const cp = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const fsp = fs.promises;
const WIN = process.platform === 'win32';

/** npm-global programs (agent adapters) sit next to `node`; a non-interactive shell's PATH often lacks them. */
function withNodeDir(env) {
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  const dir = path.dirname(process.execPath);
  const current = env[key] || '';
  if (!current.split(path.delimiter).includes(dir)) env[key] = current ? `${dir}${path.delimiter}${current}` : dir;
  return env;
}

function envFor(extra) {
  return withNodeDir(Object.assign({}, process.env, extra || {}));
}

function killTree(pid) {
  return new Promise((done) => {
    if (!pid) return done();
    if (WIN) {
      cp.execFile('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true }, () => done());
      return;
    }
    const signal = (sig) => {
      try {
        process.kill(-pid, sig);
        return true;
      } catch {
        try {
          process.kill(pid, sig);
          return true;
        } catch {
          return false;
        }
      }
    };
    if (!signal('SIGTERM')) return done();
    const started = Date.now();
    const tick = () => {
      if (!signal(0)) return done();
      if (Date.now() - started >= 1500) {
        signal('SIGKILL');
        return done();
      }
      setTimeout(tick, 25);
    };
    setTimeout(tick, 25);
  });
}

function which(name, env) {
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  const dirs = (env[key] || '').split(path.delimiter).filter(Boolean);
  const exts = WIN ? ['.exe', '.cmd', '.bat', ''] : [''];
  for (const ext of exts) {
    for (const dir of dirs) {
      const candidate = path.join(dir, name + ext);
      try {
        const info = fs.statSync(candidate);
        if (!info.isFile()) continue;
        if (!WIN) fs.accessSync(candidate, fs.constants.X_OK);
        return candidate;
      } catch {
        // not here
      }
    }
  }
  return null;
}

function errorOf(err) {
  return { message: (err && err.message) || String(err), code: (err && err.code) || undefined };
}

function start(leftover) {
  const procs = new Map();
  let nextHandle = 1;
  let closing = false;

  const send = (msg) => {
    // Once closing (stdin closed, or the machine is shutting down and sent a signal), the processes end because the
    // connection does. Reporting them as ordinary exits would hide that from ADE, which says it when the stream ends.
    if (closing) return;
    try {
      process.stdout.write(`${JSON.stringify(msg)}\n`);
    } catch {
      shutdown();
    }
  };

  const statOf = (s) => ({
    size: s.size,
    mtimeMs: s.mtimeMs,
    atimeMs: s.atimeMs,
    file: s.isFile(),
    dir: s.isDirectory(),
    link: s.isSymbolicLink(),
  });

  const methods = {
    hello() {
      return {
        platform: process.platform,
        arch: process.arch,
        node: process.version,
        home: process.env.ADE_REMOTE_HOME || os.homedir(),
        tmp: os.tmpdir(),
        hostname: os.hostname(),
        shell: process.env.SHELL || null,
        pid: process.pid,
      };
    },
    which(p) {
      const env = envFor({});
      const out = {};
      for (const name of p.names || []) out[name] = which(String(name), env);
      return out;
    },
    exec(p) {
      return new Promise((resolve) => {
        const max = p.maxBuffer || 512 * 1024 * 1024;
        let child;
        try {
          child = cp.spawn(p.cmd, p.args || [], {
            cwd: p.cwd,
            env: envFor(p.env),
            stdio: ['pipe', 'pipe', 'pipe'],
            detached: !WIN,
            windowsHide: true,
          });
        } catch (err) {
          resolve({ code: null, signal: null, stdout: '', stderr: '', error: errorOf(err) });
          return;
        }
        const out = [];
        const errs = [];
        let outBytes = 0;
        let errBytes = 0;
        let timedOut = false;
        let overflow = false;
        let settled = false;
        let timer = null;
        const finish = (res) => {
          if (settled) return;
          settled = true;
          if (timer) clearTimeout(timer);
          procs.delete(handle);
          resolve(res);
        };
        const handle = `x${nextHandle++}`;
        procs.set(handle, child);
        child.stdout.on('data', (d) => {
          outBytes += d.length;
          if (outBytes > max) {
            overflow = true;
            void killTree(child.pid);
          } else out.push(d);
        });
        child.stderr.on('data', (d) => {
          errBytes += d.length;
          if (errBytes <= 4 * 1024 * 1024) errs.push(d);
        });
        child.on('error', (err) => finish({ code: null, signal: null, stdout: '', stderr: Buffer.concat(errs).toString('base64'), error: errorOf(err) }));
        child.on('close', (code, signal) =>
          finish({
            code,
            signal,
            stdout: Buffer.concat(out).toString('base64'),
            stderr: Buffer.concat(errs).toString('base64'),
            error: timedOut ? { message: 'Timed out', code: 'ETIMEDOUT' } : overflow ? { message: 'Output too large', code: 'ENOBUFS' } : null,
          }),
        );
        if (p.timeoutMs) {
          timer = setTimeout(() => {
            timedOut = true;
            void killTree(child.pid);
          }, p.timeoutMs);
        }
        child.stdin.on('error', () => undefined);
        if (p.input !== undefined && p.input !== null) child.stdin.end(Buffer.from(p.input, 'base64'));
        else child.stdin.end();
      });
    },
    spawn(p) {
      const h = `p${nextHandle++}`;
      const child = cp.spawn(p.cmd, p.args || [], {
        cwd: p.cwd,
        env: envFor(p.env),
        stdio: [p.stdin === false ? 'ignore' : 'pipe', 'pipe', 'pipe'],
        detached: !WIN,
        windowsHide: true,
      });
      procs.set(h, child);
      child.stdout.on('data', (d) => send({ ev: 'out', h, s: 1, d: d.toString('base64') }));
      child.stderr.on('data', (d) => send({ ev: 'out', h, s: 2, d: d.toString('base64') }));
      if (child.stdin) child.stdin.on('error', () => undefined);
      let ended = false;
      child.on('error', (err) => {
        if (ended) return;
        ended = true;
        procs.delete(h);
        send({ ev: 'exit', h, code: null, signal: null, error: errorOf(err) });
      });
      child.on('close', (code, signal) => {
        if (ended) return;
        ended = true;
        procs.delete(h);
        send({ ev: 'exit', h, code, signal, error: null });
      });
      return { h, pid: child.pid || null };
    },
    write(p) {
      const child = procs.get(p.h);
      if (child && child.stdin && !child.stdin.destroyed) child.stdin.write(Buffer.from(p.d, 'base64'));
      return true;
    },
    end(p) {
      const child = procs.get(p.h);
      if (child && child.stdin) child.stdin.end();
      return true;
    },
    async kill(p) {
      const child = procs.get(p.h);
      if (child) await killTree(child.pid);
      return true;
    },
    async 'fs.readFile'(p) {
      return (await fsp.readFile(p.path)).toString('base64');
    },
    async 'fs.writeFile'(p) {
      await fsp.writeFile(p.path, Buffer.from(p.d, 'base64'));
      return true;
    },
    async 'fs.stat'(p) {
      return statOf(await (p.lstat ? fsp.lstat(p.path) : fsp.stat(p.path)));
    },
    async 'fs.readdir'(p) {
      const entries = await fsp.readdir(p.path, { withFileTypes: true });
      return entries.map((e) => ({ name: e.name, dir: e.isDirectory(), file: e.isFile(), link: e.isSymbolicLink() }));
    },
    async 'fs.mkdir'(p) {
      await fsp.mkdir(p.path, { recursive: !!p.recursive });
      return true;
    },
    async 'fs.rm'(p) {
      await fsp.rm(p.path, { recursive: !!p.recursive, force: !!p.force, maxRetries: 3 });
      return true;
    },
    async 'fs.rmdir'(p) {
      await fsp.rmdir(p.path);
      return true;
    },
    async 'fs.unlink'(p) {
      await fsp.unlink(p.path);
      return true;
    },
    async 'fs.rename'(p) {
      await fsp.rename(p.from, p.to);
      return true;
    },
    async 'fs.copyFile'(p) {
      await fsp.copyFile(p.from, p.to);
      return true;
    },
    async 'fs.utimes'(p) {
      await fsp.utimes(p.path, p.atimeMs / 1000, p.mtimeMs / 1000);
      return true;
    },
    async 'fs.realpath'(p) {
      return fsp.realpath(p.path);
    },
    async 'fs.mkdtemp'(p) {
      return fsp.mkdtemp(p.prefix);
    },
  };

  // ADE pings on the stream every `every` ms ({"t":"ping","every":N}). A connection that went silent (the network
  // dropped and sshd here never noticed) ends after three missed pings, and the processes it started end with it.
  let lastInput = Date.now();
  let watchdog = null;
  const heartbeat = (every) => {
    if (watchdog || !(every >= 20 && every <= 600000)) return;
    watchdog = setInterval(() => {
      if (Date.now() - lastInput > 3 * every) shutdown();
    }, Math.min(every, 5000));
    if (watchdog.unref) watchdog.unref();
  };

  const onLine = (line) => {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (msg && msg.t === 'ping') return heartbeat(Number(msg.every));
    if (!msg || typeof msg.id !== 'number') return;
    const fn = methods[msg.m];
    if (!fn) {
      send({ id: msg.id, e: { message: `Unknown method ${msg.m}` } });
      return;
    }
    Promise.resolve()
      .then(() => fn(msg.p || {}))
      .then(
        (r) => send({ id: msg.id, r: r === undefined ? null : r }),
        (err) => send({ id: msg.id, e: errorOf(err) }),
      );
  };

  let pending = Buffer.alloc(0);
  const feed = (chunk) => {
    lastInput = Date.now();
    pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
    let nl = pending.indexOf(10);
    while (nl !== -1) {
      const line = pending.subarray(0, nl).toString('utf8');
      pending = pending.subarray(nl + 1);
      if (line.trim()) onLine(line);
      nl = pending.indexOf(10);
    }
  };

  function shutdown() {
    if (closing) return;
    closing = true;
    const all = [...procs.values()].map((c) => killTree(c.pid));
    Promise.all(all).then(
      () => process.exit(0),
      () => process.exit(0),
    );
    setTimeout(() => process.exit(0), 3000).unref();
  }

  process.stdin.on('data', feed);
  // The loader paused stdin while it handed over; a paused stream does not flow again by itself.
  process.stdin.resume();
  process.stdin.on('end', shutdown);
  process.stdin.on('error', shutdown);
  process.stdout.on('error', shutdown);
  process.on('SIGHUP', shutdown);
  process.on('SIGTERM', shutdown);
  if (leftover && leftover.length) feed(leftover);
  send({ ev: 'ready' });
}

module.exports = { start };
