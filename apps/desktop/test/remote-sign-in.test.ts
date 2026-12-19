import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RemoteSignInPrompt } from '@ade/contracts';
import { git } from '@ade/git';
import { remoteFor } from '@ade/remote';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import { removeTemp } from './cleanup.ts';

/**
 * HI-17 sign-in at the host: the stand-in ssh (packages/remote/test/fixtures/fake-ssh.cjs) needs a password and asks
 * through ADE's askpass program exactly as OpenSSH does; signed in, it runs ADE's helper on this machine. No network,
 * no sshd, no ~/.ssh.
 */
const FAKE_SSH = fileURLToPath(new URL('../../../packages/remote/test/fixtures/fake-ssh.cjs', import.meta.url));
const PASSWORD = 'S3cret-pw-for-ADE';

let root: string;
let repo: string;
let host: Host;

function makeHost() {
  return createHost({
    userData: join(root, 'userData'),
    node: { command: process.execPath, args: [] },
    nodeEnv: {},
    homeDir: join(root, 'local-home'),
    remoteSsh: { command: process.execPath, prefix: [FAKE_SSH], env: { FAKE_SSH_PASSWORD: PASSWORD, FAKE_SSH_HOME: join(root, 'remote-home') } },
  });
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ade-remote-sign-in-'));
  repo = join(root, 'remote-home', 'repo');
  mkdirSync(repo, { recursive: true });
  mkdirSync(join(root, 'local-home'));
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  writeFileSync(join(repo, 'README.md'), '# Demo\n');
  host = makeHost();
});

afterEach(async () => {
  await host.dispose();
  removeTemp(root);
});

/** Every file under `dir`, for checking that the password was never written anywhere. */
function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? filesUnder(p) : [p];
  });
}

describe('signing in to a remote host in ADE (HI-17)', () => {
  it('Test connection shows ssh’s prompt in ADE; a wrong then the right password connects, and the password is written nowhere', async () => {
    const shown: RemoteSignInPrompt[] = [];
    const closed: string[] = [];
    const answers = ['not it', PASSWORD];
    let listed: RemoteSignInPrompt[] = [];
    host.bus.on('remote.prompt', (p) => {
      shown.push(p);
      void (async () => {
        listed = await host.handlers['remote.prompts']({});
        expect((await host.handlers['remote.answer']({ id: p.id, answer: answers.shift()! })).ok).toBe(true);
      })();
    });
    host.bus.on('remote.promptClosed', ({ id }) => closed.push(id));

    const result = await host.handlers['remote.test']({ host: 'me@devbox', path: repo });
    expect(result.ok).toBe(true);
    expect(result.checks.find((c) => c.id === 'connection')).toMatchObject({ ok: true });
    expect(shown.map((p) => [p.kind, p.text, p.repeat])).toEqual([
      ['password', "me@devbox's password:", false],
      ['password', "me@devbox's password:", true],
    ]);
    expect(listed.map((p) => p.id)).toEqual([shown[1]!.id]);
    expect(closed).toEqual(shown.map((p) => p.id));
    expect(await host.handlers['remote.prompts']({})).toEqual([]);
    // An answer for a prompt that is gone does nothing.
    expect(await host.handlers['remote.answer']({ id: shown[0]!.id, answer: 'late' })).toEqual({ ok: false });

    const ws = await host.handlers['remote.open']({ host: 'me@devbox', path: repo });
    expect(ws.remote?.host).toBe('me@devbox');
    await host.dispose();
    for (const file of filesUnder(join(root, 'userData'))) expect(readFileSync(file).includes(PASSWORD), file).toBe(false);
    host = makeHost();
  }, 120_000);

  it('Cancel says "Sign-in cancelled"; an automatic attempt never asks and says "Needs your password"', async () => {
    const offCancel = host.bus.on('remote.prompt', (p) => void host.handlers['remote.answer']({ id: p.id, answer: null }));
    const cancelled = await host.handlers['remote.test']({ host: 'me@devbox', path: repo });
    expect(cancelled.ok).toBe(false);
    expect(cancelled.action).toBe('sign-in');
    expect(cancelled.checks.find((c) => c.id === 'connection')?.detail).toMatch(/Sign-in cancelled\./);

    // A workspace on that host, opened again after a restart: the first use connects on its own and must not ask.
    offCancel();
    host.bus.on('remote.prompt', (p) => void host.handlers['remote.answer']({ id: p.id, answer: PASSWORD }));
    await host.handlers['remote.open']({ host: 'me@devbox', path: repo });
    await host.dispose();
    host = makeHost();
    const asked: RemoteSignInPrompt[] = [];
    host.bus.on('remote.prompt', (p) => asked.push(p));
    const ws = (await host.handlers['workspace.list']({}))[0]!;
    // What every Git or file call on the workspace does first.
    await expect(remoteFor(ws.rootPath)!.ready()).rejects.toThrow(/Needs your password/);
    const [status] = await host.handlers['remote.status']({});
    expect(status).toMatchObject({ kind: 'failed', action: 'sign-in' });
    expect(status!.words).toMatch(/^Needs your password/);
    expect(asked).toEqual([]);

    // Sign in (the banner's button) asks, and connects.
    host.bus.on('remote.prompt', (p) => void host.handlers['remote.answer']({ id: p.id, answer: PASSWORD }));
    expect((await host.handlers['remote.retry']({ host: 'me@devbox' })).kind).toBe('connected');
    expect(asked).toHaveLength(1);
  }, 120_000);
});
