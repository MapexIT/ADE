import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  askpassEndpoint,
  cleanPromptText,
  controlOptions,
  controlPath,
  encodeAskpassReply,
  parseAskpassPrompt,
  parseAskpassRequest,
  sshRuntimeDir,
} from '../src/askpass.ts';
import { AskpassServer, type AskpassQuestion } from '../src/askpass-server.ts';

const require = createRequire(import.meta.url);
const client = require('../askpass/ade-askpass.cjs') as {
  parseWindowsCommandLine(line: string): string[];
  isAskpassRun(env: Record<string, string>, argv: string[], execPath: string): boolean;
};

describe('parseAskpassPrompt (HI-17)', () => {
  it.each([
    ["me@devbox's password: ", null, 'password'],
    ['Password: ', null, 'password'],
    ["Enter passphrase for key '/home/me/.ssh/id_ed25519': ", null, 'passphrase'],
    ['Enter passphrase: ', null, 'passphrase'],
    ['(me@devbox) Verification code: ', null, 'code'],
    ['(me@devbox) One-time password (OATH) for `me\': ', null, 'password'],
    ['Enter PIN for ED25519-SK key: ', null, 'code'],
    ['Allow use of key /home/me/.ssh/id_ed25519?\nKey fingerprint SHA256:abc.', 'confirm', 'confirm'],
    ['Confirm user presence for key ED25519-SK SHA256:abc', 'none', 'notice'],
    ['(me@devbox) Response: ', null, 'secret'],
  ] as const)('%j is a %s prompt', (text, hint, kind) => {
    expect(parseAskpassPrompt(text, hint).kind).toBe(kind);
  });

  it('a host key question with its fingerprint, base64 slashes kept', () => {
    const p = parseAskpassPrompt(
      "The authenticity of host 'devbox (10.0.0.5)' can't be established.\nED25519 key fingerprint is SHA256:q1Xb//Zr+t0/ab=.\nThis key is not known by any other names.\nAre you sure you want to continue connecting (yes/no/[fingerprint])? ",
      null,
    );
    expect(p.kind).toBe('host-key');
    expect(p.fingerprint).toBe('SHA256:q1Xb//Zr+t0/ab=');
    expect(p.text.endsWith('(yes/no/[fingerprint])?')).toBe(true);
  });

  it('shows control characters a server could send instead of passing them on, and cuts very long prompts', () => {
    expect(cleanPromptText('a\r\nb\u001b[31mred\u0007\u007f')).toBe('a\nb^[[31mred^G^?');
    expect(cleanPromptText('x'.repeat(10_000)).length).toBe(4000);
    expect(cleanPromptText('Password:   \n')).toBe('Password:');
  });
});

describe('askpass protocol (HI-17)', () => {
  const token = 'a'.repeat(64);
  it('reads a well-formed request and refuses anything else', () => {
    expect(parseAskpassRequest(JSON.stringify({ v: 1, token, id: 'b'.repeat(24), prompt: 'Password: ', hint: null }))).toEqual({ token, id: 'b'.repeat(24), prompt: 'Password: ', hint: null });
    expect(parseAskpassRequest(JSON.stringify({ v: 1, token, id: 'b'.repeat(24), prompt: 'x', hint: 'confirm' }))?.hint).toBe('confirm');
    for (const bad of [
      'not json',
      '[]',
      JSON.stringify({ v: 2, token, id: 'b'.repeat(24), prompt: 'x' }),
      JSON.stringify({ v: 1, token: 'short', id: 'b'.repeat(24), prompt: 'x' }),
      JSON.stringify({ v: 1, token, id: '../x', prompt: 'x' }),
      JSON.stringify({ v: 1, token, id: 'b'.repeat(24), prompt: 5 }),
      JSON.stringify({ v: 1, token, id: 'b'.repeat(24), prompt: 'x', hint: 3 }),
      JSON.stringify({ v: 1, token, id: 'b'.repeat(24), prompt: 'x'.repeat(20_000) }),
    ])
      expect(parseAskpassRequest(bad)).toBeNull();
  });

  it('answers with one line, or with no answer', () => {
    expect(encodeAskpassReply('pw "x"')).toBe('{"v":1,"answer":"pw \\"x\\""}\n');
    expect(encodeAskpassReply(null)).toBe('{"v":1,"cancel":true}\n');
  });

  it('the endpoint is a named pipe on Windows and a socket in the runtime folder elsewhere', () => {
    expect(askpassEndpoint('C:\\x', '0123456789abcdef', 'win32')).toBe('\\\\.\\pipe\\ade-askpass-0123456789abcdef');
    expect(askpassEndpoint('/run/user/1000/ade-1', '0123456789abcdef0123', 'linux')).toBe('/run/user/1000/ade-1/askpass-0123456789abcdef.sock');
    expect(() => askpassEndpoint('/x', '../../etc', 'linux')).toThrow();
  });
});

describe('connection sharing (HI-17)', () => {
  it('the runtime folder is per user and per ADE profile', () => {
    const a = sshRuntimeDir('/home/me/.config/ADE', { XDG_RUNTIME_DIR: '/run/user/1000' }, 'linux');
    const b = sshRuntimeDir('/tmp/ade-e2e', { XDG_RUNTIME_DIR: '/run/user/1000' }, 'linux');
    expect(a).toMatch(/^\/run\/user\/1000\/ade-[0-9a-f]{10}$/);
    expect(a).not.toBe(b);
    expect(sshRuntimeDir('/home/me/.config/ADE', {}, 'linux')).toBe('/home/me/.config/ADE/ssh-runtime');
    expect(sshRuntimeDir('C:\\Users\\me\\AppData\\Roaming\\ADE', { XDG_RUNTIME_DIR: '/x' }, 'win32')).toBe('C:\\Users\\me\\AppData\\Roaming\\ADE\\ssh-runtime');
  });

  it('shares one connection per host on Linux, never on Windows, and not when the socket path would be too long', () => {
    expect(controlPath('/run/user/1000/ade-0123456789', 'linux')).toBe('/run/user/1000/ade-0123456789/cm-%C');
    expect(controlPath('C:\\x', 'win32')).toBeNull();
    expect(controlPath(`/home/${'x'.repeat(60)}/ssh-runtime`, 'linux')).toBeNull();
    expect(controlOptions('/r/cm-%C')).toEqual(['-o', 'ControlMaster=auto', '-o', 'ControlPath=/r/cm-%C', '-o', 'ControlPersist=10m']);
    expect(controlOptions(null)).toEqual([]);
  });
});

describe('the askpass program (HI-17)', () => {
  it('splits a Windows command line as the C runtime does', () => {
    expect(client.parseWindowsCommandLine('"C:\\Program Files\\ADE\\ADE.exe" "me@devbox\'s password: "')).toEqual(['C:\\Program Files\\ADE\\ADE.exe', "me@devbox's password: "]);
    expect(client.parseWindowsCommandLine('C:\\ade.exe plain')).toEqual(['C:\\ade.exe', 'plain']);
    expect(client.parseWindowsCommandLine('x.exe "a \\"quoted\\" word" b')).toEqual(['x.exe', 'a "quoted" word', 'b']);
    expect(client.parseWindowsCommandLine('x.exe "ends with \\\\" c:\\dir\\')).toEqual(['x.exe', 'ends with \\', 'c:\\dir\\']);
    expect(client.parseWindowsCommandLine('x.exe "SHA256:ab//cd+/ef\nnext line"')).toEqual(['x.exe', 'SHA256:ab//cd+/ef\nnext line']);
    expect(client.parseWindowsCommandLine('x.exe "a""b"')).toEqual(['x.exe', 'a"b']);
  });

  it('acts only as the askpass run itself, never inside another Node program under ssh', () => {
    const env = { ADE_ASKPASS_SOCKET: 's', ADE_ASKPASS_TOKEN: 't', ADE_ASKPASS_ID: 'i', ADE_ASKPASS_MODE: 'preload', ADE_ASKPASS_EXEC: 'C:\\ADE\\ADE.exe' };
    expect(client.isAskpassRun(env, ['C:\\ADE\\ADE.exe', 'C:\\cwd\\Password: '], 'C:\\ADE\\ADE.exe')).toBe(true);
    expect(client.isAskpassRun(env, ['C:\\node\\node.exe', 'proxy.js'], 'C:\\node\\node.exe')).toBe(false);
    expect(client.isAskpassRun(env, ['C:\\ADE\\ADE.exe', 'a', 'b'], 'C:\\ADE\\ADE.exe')).toBe(false);
    expect(client.isAskpassRun({ ...env, ADE_ASKPASS_TOKEN: '' }, ['C:\\ADE\\ADE.exe', 'x'], 'C:\\ADE\\ADE.exe')).toBe(false);
  });
});

describe('AskpassServer (HI-17)', () => {
  let dir: string;
  let server: AskpassServer;
  beforeEach(() => {
    // A folder name outside ASCII, like a Windows user name with accents, must work in NODE_OPTIONS too.
    dir = mkdtempSync(join(tmpdir(), 'ade-askpass-Máté-'));
    server = new AskpassServer({ dir: join(dir, 'rt'), execPath: process.execPath });
  });
  afterEach(() => {
    server.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  /** Runs the askpass program the way OpenSSH does: the prompt as the only argument, with the session's variables. */
  const runAskpass = (env: Record<string, string>, prompt: string) =>
    new Promise<{ code: number | null; out: string }>((resolve) => {
      const child = spawn(env.SSH_ASKPASS!, [prompt], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
      let out = '';
      child.stdout.on('data', (d: Buffer) => (out += d.toString('utf8')));
      child.on('close', (code) => resolve({ code, out }));
    });

  it('keeps the program out of the runtime folder when given its own (some systems mount that one noexec)', async () => {
    server = new AskpassServer({ dir: join(dir, 'rt'), programDir: join(dir, 'data', 'ssh-runtime'), execPath: process.execPath });
    await server.ready();
    expect(readdirSync(join(dir, 'rt')).filter((f) => f.startsWith('ade-askpass'))).toEqual([]);
    if (process.platform !== 'win32') expect(statSync(join(dir, 'data', 'ssh-runtime')).mode & 0o777).toBe(0o700);
    const session = server.session(async () => 'from the data folder');
    expect(await runAskpass(session.env, 'Password: ')).toEqual({ code: 0, out: 'from the data folder\n' });
    session.close();
  });

  it('passes the exact prompt to ADE and the answer back to ssh, through the real program', async () => {
    await server.ready();
    if (process.platform !== 'win32') expect(statSync(join(dir, 'rt')).mode & 0o777).toBe(0o700);
    expect(readFileSync(join(dir, 'rt', 'ade-askpass.cjs'), 'utf8')).toContain('parseWindowsCommandLine');
    const asked: AskpassQuestion[] = [];
    const session = server.session(async (q) => {
      asked.push(q);
      return 'sekret "with" quotes';
    });
    const prompt = "The authenticity of host 'devbox (127.0.0.1)' can't be established.\nED25519 key fingerprint is SHA256:q1Xb//Zr+t0/a.\nAre you sure you want to continue connecting (yes/no/[fingerprint])? ";
    const r = await runAskpass(session.env, prompt);
    expect(r).toEqual({ code: 0, out: 'sekret "with" quotes\n' });
    expect(asked.map((q) => q.prompt)).toEqual([prompt]);
    session.close();
  }, 30_000);

  it('no answer (cancel) makes the program exit non-zero with nothing printed', async () => {
    await server.ready();
    const session = server.session(async () => null);
    expect(await runAskpass(session.env, 'Password: ')).toEqual({ code: 1, out: '' });
    session.close();
  }, 30_000);

  it('refuses a wrong token, an unknown or closed session, and an answer ssh could misread', async () => {
    await server.ready();
    const ask = (line: string) =>
      new Promise<string>((resolve) => {
        const s = connect(server.endpoint);
        let got = '';
        s.setEncoding('utf8');
        s.on('connect', () => s.write(`${line}\n`));
        s.on('data', (d: string) => (got += d));
        s.on('close', () => resolve(got));
        s.on('error', () => resolve(got));
      });
    const good = server.session(async () => 'ok');
    const env = good.env;
    const req = (over: Record<string, unknown>) => JSON.stringify({ v: 1, token: env.ADE_ASKPASS_TOKEN, id: env.ADE_ASKPASS_ID, prompt: 'Password: ', hint: null, ...over });
    expect(await ask(req({}))).toBe('{"v":1,"answer":"ok"}\n');
    expect(await ask(req({ token: 'f'.repeat(64) }))).toBe('{"v":1,"cancel":true}\n');
    expect(await ask(req({ id: 'c'.repeat(24) }))).toBe('{"v":1,"cancel":true}\n');
    const twoLines = server.session(async () => 'a\nb');
    expect(await ask(req({ id: twoLines.env.ADE_ASKPASS_ID }))).toBe('{"v":1,"cancel":true}\n');
    good.close();
    expect(await ask(req({}))).toBe('{"v":1,"cancel":true}\n');
  });

  it('closing a session aborts a question still waiting for the user', async () => {
    await server.ready();
    let aborted = false;
    const session = server.session(
      (q) =>
        new Promise((resolve) => {
          q.signal.addEventListener('abort', () => {
            aborted = true;
            resolve(null);
          });
          setTimeout(() => session.close(), 50);
        }),
    );
    expect((await runAskpass(session.env, 'Password: ')).code).toBe(1);
    expect(aborted).toBe(true);
  }, 30_000);
});
