'use strict';
/**
 * HI-17: ADE's askpass program. OpenSSH runs the program named in SSH_ASKPASS with the prompt as its only argument
 * and reads the answer from its first line of output; a non-zero exit means no answer. This one passes the prompt to
 * ADE over a local channel (a named pipe on Windows, an owner-only unix socket elsewhere), proves itself with ADE's
 * per-launch token, and prints what the user typed in ADE's dialog. It never writes the answer anywhere else.
 *
 * It runs with Electron's Node (ELECTRON_RUN_AS_NODE), started one of two ways:
 * - main (Linux): a small sh script runs `<electron> <this file> <prompt>`.
 * - preload (Windows): SSH_ASKPASS is the Electron executable itself, since Windows' OpenSSH needs one program and a
 *   .cmd script would hand a server-chosen prompt to cmd.exe. NODE_OPTIONS loads this file with --require; Node takes
 *   the prompt for a script path, so the main module is pointed back at this file, and the prompt is read from the
 *   process's own command line, because Node has already turned it into a path.
 */
const net = require('node:net');
const path = require('node:path');
const { execFile } = require('node:child_process');

/**
 * Splits a Windows command line as the Microsoft C runtime does (and as libuv and Windows' OpenSSH quote it): the
 * program name ends at the first space, or at the closing quote; then 2n backslashes before a quote are n backslashes
 * and the quote toggles quoting, 2n+1 are n and a literal quote, and `""` inside quotes is a literal quote.
 */
function parseWindowsCommandLine(line) {
  const args = [];
  let i = 0;
  const n = line.length;
  // The program name: no backslash rules.
  let prog = '';
  if (line[0] === '"') {
    const end = line.indexOf('"', 1);
    prog = end < 0 ? line.slice(1) : line.slice(1, end);
    i = end < 0 ? n : end + 1;
  } else {
    while (i < n && line[i] !== ' ' && line[i] !== '\t') prog += line[i++];
  }
  args.push(prog);
  for (;;) {
    while (i < n && (line[i] === ' ' || line[i] === '\t')) i++;
    if (i >= n) break;
    let arg = '';
    let quoted = false;
    while (i < n) {
      const c = line[i];
      if (!quoted && (c === ' ' || c === '\t')) break;
      if (c === '\\') {
        let slashes = 0;
        while (line[i] === '\\') {
          slashes++;
          i++;
        }
        if (line[i] === '"') {
          arg += '\\'.repeat(Math.floor(slashes / 2));
          if (slashes % 2) {
            arg += '"';
            i++;
          }
        } else arg += '\\'.repeat(slashes);
        continue;
      }
      if (c === '"') {
        if (quoted && line[i + 1] === '"') {
          arg += '"';
          i += 2;
          continue;
        }
        quoted = !quoted;
        i++;
        continue;
      }
      arg += c;
      i++;
    }
    args.push(arg);
  }
  return args;
}

/** True when this process is the askpass run itself, not some other Node program under ssh that inherited the variables. */
function isAskpassRun(env, argv, execPath) {
  if (!env.ADE_ASKPASS_SOCKET || !env.ADE_ASKPASS_TOKEN || !env.ADE_ASKPASS_ID) return false;
  if (env.ADE_ASKPASS_MODE === 'main') return argv.length === 3 && path.resolve(argv[1]) === path.resolve(__filename);
  if (env.ADE_ASKPASS_MODE === 'preload') return argv.length === 2 && !!env.ADE_ASKPASS_EXEC && path.resolve(env.ADE_ASKPASS_EXEC).toLowerCase() === path.resolve(execPath).toLowerCase();
  return false;
}

/** Windows: this process's own command line, as Windows keeps it (one short PowerShell query). */
function ownCommandLine(cb) {
  const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = `[Console]::OutputEncoding=[Text.Encoding]::UTF8; (Get-CimInstance Win32_Process -Filter "ProcessId=${Number(process.pid)}").CommandLine`;
  execFile(ps, ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, encoding: 'utf8', timeout: 15000 }, (err, stdout) => cb(err ? null : String(stdout).replace(/\r?\n$/, '')));
}

/** The prompt: argv[2] in main mode; in preload mode from the command line, or else the resolved path minus the folder. */
function readPrompt(env, cb) {
  if (env.ADE_ASKPASS_MODE === 'main') return cb(process.argv[2] || '');
  const resolved = process.argv[1] || '';
  const cwd = process.cwd();
  const fallback = resolved.toLowerCase().startsWith(`${cwd.toLowerCase()}${path.sep}`) ? resolved.slice(cwd.length + 1) : resolved;
  ownCommandLine((line) => {
    const args = line ? parseWindowsCommandLine(line) : [];
    cb(args.length === 2 ? args[1] : fallback);
  });
}

/** Asks ADE; prints the answer and exits 0, or exits 1 with no answer (cancelled, refused or unreachable). */
function ask(env, prompt) {
  const sock = net.connect(env.ADE_ASKPASS_SOCKET);
  let buf = '';
  let done = false;
  const end = (code, answer) => {
    if (done) return;
    done = true;
    sock.destroy();
    if (answer === undefined) process.exit(code);
    else process.stdout.write(`${answer}\n`, () => process.exit(code));
  };
  sock.setEncoding('utf8');
  sock.on('connect', () => {
    const hint = env.SSH_ASKPASS_PROMPT || null;
    sock.write(`${JSON.stringify({ v: 1, token: env.ADE_ASKPASS_TOKEN, id: env.ADE_ASKPASS_ID, prompt, hint })}\n`);
  });
  sock.on('data', (d) => {
    buf += d;
    const nl = buf.indexOf('\n');
    if (nl < 0) return;
    let reply = null;
    try {
      reply = JSON.parse(buf.slice(0, nl));
    } catch {
      reply = null;
    }
    if (reply && typeof reply.answer === 'string') end(0, reply.answer);
    else end(1);
  });
  sock.on('error', () => end(1));
  sock.on('close', () => end(1));
}

function start() {
  const env = process.env;
  if (env.ADE_ASKPASS_MODE === 'preload') {
    // Node takes the prompt for the main script; point it back at this file, already loaded, so nothing else runs.
    const Module = require('node:module');
    const resolve = Module._resolveFilename;
    Module._resolveFilename = function (request, parent, isMain, ...rest) {
      if (isMain) return __filename;
      return resolve.call(this, request, parent, isMain, ...rest);
    };
  }
  readPrompt(env, (prompt) => ask(env, prompt));
}

if (isAskpassRun(process.env, process.argv, process.execPath)) start();

module.exports = { parseWindowsCommandLine, isAskpassRun };
