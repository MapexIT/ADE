'use strict';
/**
 * HI-17 tests only: a stand-in for the system `ssh`, run with a local Node (no network, no sshd). It reads the same
 * arguments ADE gives OpenSSH and behaves as OpenSSH does where sign-in is concerned:
 *
 * - `-o BatchMode=yes`: never asks; a host that needs a password answers "Permission denied", an unknown host key
 *   "Host key verification failed."
 * - otherwise it asks through `SSH_ASKPASS` exactly as OpenSSH does (the prompt is the program's only argument, the
 *   answer is its first line of output, a non-zero exit is no answer), and only when `SSH_ASKPASS_REQUIRE=force`,
 *   since it has no terminal. A wrong password gets "Permission denied, please try again." and is asked again, three
 *   times in all.
 *
 * Signed in, it runs what ADE asked for on "the remote machine", which is this one: `exit 0`, or ADE's helper (the
 * `node -e <loader> <version>` at the end of the bootstrap line it reads first), with `FAKE_SSH_HOME` as the home
 * folder, as `localNodeTransport` does.
 *
 * Settings, in the environment: FAKE_SSH_PASSWORD (none: no password needed), FAKE_SSH_CODE (a second,
 * keyboard-interactive "Verification code" prompt), FAKE_SSH_HOSTKEY (`known`, `unknown` or `changed`),
 * FAKE_SSH_HOME, FAKE_SSH_LOG (a file that gets one JSON line per run: the arguments and what was asked).
 */
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const FINGERPRINT = 'SHA256:q1Xb//Zr+t0/ADE+test/fingerprint0000000000000';

function parseArgs(argv) {
  const opts = {};
  let i = 0;
  let tty = false;
  for (; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') {
      i++;
      break;
    }
    if (a === '-o') {
      const [k, ...v] = argv[++i].split('=');
      opts[k.toLowerCase()] = v.join('=');
    } else if (a === '-p') i++;
    else if (a === '-tt') tty = true;
  }
  return { opts, tty, destination: argv[i], command: argv[i + 1] };
}

const log = [];
function record(code) {
  if (process.env.FAKE_SSH_LOG) fs.appendFileSync(process.env.FAKE_SSH_LOG, `${JSON.stringify({ args: process.argv.slice(2), asked: log, code })}\n`);
}
function finish(code, stderr) {
  if (stderr) process.stderr.write(stderr);
  record(code);
  process.exit(code);
}

/** Like OpenSSH's `ssh_askpass`: the prompt as the only argument, the first line of output, null for a non-zero exit. */
function ask(prompt) {
  log.push(prompt);
  const r = spawnSync(process.env.SSH_ASKPASS, [prompt], { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true, encoding: 'utf8' });
  if (r.status !== 0 || r.error) return null;
  return String(r.stdout).split(/\r?\n/)[0];
}

/** Reads a shell single-quoted word (`'...'` with `'\''` for a quote) starting at `s[i]`. */
function unquote(s, i) {
  let out = '';
  while (s[i] === "'") {
    const end = s.indexOf("'", i + 1);
    out += s.slice(i + 1, end);
    i = end + 1;
    if (s.startsWith("\\'", i)) {
      out += "'";
      i += 2;
    } else break;
  }
  return { word: out, next: i };
}

function runHelper(home) {
  let buf = Buffer.alloc(0);
  const onData = (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    const nl = buf.indexOf(10);
    if (nl < 0) return;
    process.stdin.removeListener('data', onData);
    process.stdin.pause();
    const line = buf.subarray(0, nl).toString('utf8');
    const rest = buf.subarray(nl + 1);
    const at = line.lastIndexOf('exec node -e ');
    const loader = unquote(line, at + 'exec node -e '.length);
    const tail = line.slice(loader.next + 1);
    const version = tail.startsWith("'") ? unquote(tail, 0).word : tail.trim();
    const cwd = path.join(home, '.ade-remote', version);
    fs.mkdirSync(cwd, { recursive: true });
    const env = { ...process.env, ADE_REMOTE_HOME: home };
    delete env.NODE_OPTIONS;
    const child = spawn(process.execPath, ['-e', loader.word, version], { cwd, env, stdio: ['pipe', 'inherit', 'inherit'], windowsHide: true });
    if (rest.length) child.stdin.write(rest);
    process.stdin.pipe(child.stdin);
    process.stdin.resume();
    child.on('exit', (code) => process.exit(code ?? 1));
  };
  process.stdin.on('data', onData);
}

function main() {
  const { opts, destination, command } = parseArgs(process.argv.slice(2));
  const batch = opts.batchmode === 'yes';
  const hostKey = process.env.FAKE_SSH_HOSTKEY || 'known';
  const password = process.env.FAKE_SSH_PASSWORD || '';
  const code = process.env.FAKE_SSH_CODE || '';
  const host = destination.includes('@') ? destination.split('@')[1] : destination;
  if (hostKey === 'changed')
    return finish(
      255,
      '@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@\n@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @\n@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@\n' +
        `IT IS POSSIBLE THAT SOMEONE IS DOING SOMETHING NASTY!\nHost key for ${host} has changed and you have requested strict checking.\nHost key verification failed.\n`,
    );
  const canAsk = !batch && process.env.SSH_ASKPASS && process.env.SSH_ASKPASS_REQUIRE === 'force';
  if (hostKey === 'unknown') {
    if (!canAsk) return finish(255, 'Host key verification failed.\n');
    const answer = ask(
      `The authenticity of host '${host} (127.0.0.1)' can't be established.\nED25519 key fingerprint is ${FINGERPRINT}.\nThis key is not known by any other names.\nAre you sure you want to continue connecting (yes/no/[fingerprint])? `,
    );
    if (answer !== 'yes' && answer !== FINGERPRINT) return finish(255, 'Host key verification failed.\n');
  }
  if (password) {
    if (!canAsk) return finish(255, `${destination}: Permission denied (publickey,password).\n`);
    let ok = false;
    for (let i = 0; i < 3 && !ok; i++) {
      const answer = ask(`${destination}'s password: `);
      ok = answer === password;
      if (!ok) process.stderr.write('Permission denied, please try again.\n');
    }
    if (!ok) return finish(255, `${destination}: Permission denied (publickey,password).\n`);
  }
  if (code) {
    if (!canAsk) return finish(255, `${destination}: Permission denied (keyboard-interactive).\n`);
    if (ask(`(${destination}) Verification code: `) !== code) return finish(255, `${destination}: Permission denied (keyboard-interactive).\n`);
  }
  if (command === 'exit 0' || command === undefined) return finish(0, '');
  record('signed-in');
  runHelper(process.env.FAKE_SSH_HOME || path.join(require('node:os').tmpdir(), 'fake-ssh-home'));
}

main();
