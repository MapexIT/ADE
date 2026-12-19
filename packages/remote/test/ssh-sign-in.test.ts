import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AskpassServer } from '../src/askpass-server.ts';
import { RemoteTarget, sshTransport, type SignInPrompt } from '../src/remote-target.ts';
import { unregisterRemote } from '../src/registry.ts';
import { parseDestination } from '../src/ssh.ts';

const FAKE_SSH = fileURLToPath(new URL('./fixtures/fake-ssh.cjs', import.meta.url));

let root: string;
let askpass: AskpassServer;
let target: RemoteTarget | null = null;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ade-ssh-sign-in-'));
  askpass = new AskpassServer({ dir: join(root, 'runtime'), execPath: process.execPath });
});
afterEach(async () => {
  if (target) {
    await target.close();
    unregisterRemote(target);
  }
  target = null;
  askpass.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

/** A target reached through the stand-in ssh, which asks through `SSH_ASKPASS` like OpenSSH. */
function makeTarget(fake: Record<string, string>) {
  const log = join(root, 'ssh.log');
  const t = new RemoteTarget({
    destination: 'me@devbox',
    base: join(root, 'userData', 'remote-hosts'),
    transport: sshTransport({ command: process.execPath, prefix: [FAKE_SSH], env: { FAKE_SSH_HOME: join(root, 'home'), FAKE_SSH_LOG: log, ...fake } }, parseDestination('me@devbox')!),
    askpass,
  });
  target = t;
  const prompts: SignInPrompt[] = [];
  const closed: string[] = [];
  t.on('prompt', (p: SignInPrompt) => prompts.push(p));
  t.on('prompt-closed', (id: string) => closed.push(id));
  const runs = () =>
    readFileSync(log, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as { args: string[]; asked: string[]; code: number });
  return { t, prompts, closed, runs };
}

/** Answers each prompt as it comes, in order. */
function answerWith(t: RemoteTarget, answers: (string | null)[]) {
  t.on('prompt', (p: SignInPrompt) => setTimeout(() => t.answer(p.id, answers.shift() ?? null), 10));
}

describe('signing in to a host that needs a password (HI-17)', () => {
  it('an automatic attempt never asks: it stops with "Needs your password" and Sign in', async () => {
    const { t, prompts, runs } = makeTarget({ FAKE_SSH_PASSWORD: 'right' });
    await expect(t.ready()).rejects.toThrow(/Needs your password/);
    expect(t.state).toMatchObject({ kind: 'failed', action: 'sign-in', reason: 'ssh could not sign in without asking you.' });
    expect(t.words).toMatch(/^Needs your password: me@devbox asks you to sign in\..*Press Sign in/);
    expect(prompts).toEqual([]);
    expect(runs()[0]!.args).toContain('BatchMode=yes');
  });

  it('Sign in shows ssh’s own prompt; a wrong password asks again, the right one connects', async () => {
    const { t, prompts, closed, runs } = makeTarget({ FAKE_SSH_PASSWORD: 'right' });
    answerWith(t, ['wrong', 'right']);
    await t.retry();
    expect(t.state.kind).toBe('connected');
    expect(prompts.map((p) => [p.kind, p.text, p.repeat, p.host])).toEqual([
      ['password', "me@devbox's password:", false, 'me@devbox'],
      ['password', "me@devbox's password:", true, 'me@devbox'],
    ]);
    expect(closed).toEqual(prompts.map((p) => p.id));
    expect(t.prompts).toEqual([]);
    const run = runs().at(-1)!;
    expect(run.args).not.toContain('BatchMode=yes');
    expect(run.asked).toEqual(["me@devbox's password: ", "me@devbox's password: "]);
    // The helper works over the signed-in connection.
    expect((await t.exec(process.execPath, ['-e', 'process.stdout.write("hi")'], { cwd: t.toHost(join(root, 'home')) })).stdout.toString()).toBe('hi');
  }, 60_000);

  it('Cancel ends the attempt cleanly with "Sign-in cancelled", and ssh is not left running', async () => {
    const { t, prompts } = makeTarget({ FAKE_SSH_PASSWORD: 'right' });
    answerWith(t, [null]);
    await expect(t.retry()).rejects.toThrow(/Sign-in cancelled\./);
    expect(t.state).toMatchObject({ kind: 'failed', action: 'sign-in', reason: 'Sign-in cancelled.' });
    expect(prompts).toHaveLength(1);
    expect(t.prompts).toEqual([]);
  }, 60_000);

  it('three wrong answers: the server’s refusal, said in words', async () => {
    const { t, prompts } = makeTarget({ FAKE_SSH_PASSWORD: 'right' });
    answerWith(t, ['a', 'b', 'c']);
    await expect(t.retry()).rejects.toThrow();
    expect(t.state).toMatchObject({ kind: 'failed', action: 'sign-in', reason: 'The server did not accept the sign-in.' });
    expect(prompts.map((p) => p.repeat)).toEqual([false, true, true]);
  }, 60_000);

  it('Disconnect while ssh asks closes the prompt with the attempt', async () => {
    const { t, prompts, closed } = makeTarget({ FAKE_SSH_PASSWORD: 'right' });
    const attempt = t.retry().catch((err: Error) => err);
    await vi.waitFor(() => expect(prompts).toHaveLength(1), { timeout: 30_000, interval: 50 });
    t.disconnect();
    expect(closed).toEqual([prompts[0]!.id]);
    expect(t.prompts).toEqual([]);
    expect(t.answer(prompts[0]!.id, 'right')).toBe(false);
    expect(await attempt).toBeInstanceOf(Error);
    expect(t.state.kind).toBe('disconnected');
  }, 60_000);

  it('a one-time code after the password (keyboard-interactive)', async () => {
    const { t, prompts } = makeTarget({ FAKE_SSH_PASSWORD: 'right', FAKE_SSH_CODE: '123456' });
    answerWith(t, ['right', '123456']);
    await t.retry();
    expect(prompts.map((p) => [p.kind, p.text])).toEqual([
      ['password', "me@devbox's password:"],
      ['code', '(me@devbox) Verification code:'],
    ]);
  }, 60_000);
});

describe('host keys in the sign-in dialog (HI-17)', () => {
  it('an unknown host key is asked with its fingerprint; trusting it connects', async () => {
    const { t, prompts } = makeTarget({ FAKE_SSH_HOSTKEY: 'unknown' });
    answerWith(t, ['yes']);
    await t.retry();
    expect(t.state.kind).toBe('connected');
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toMatchObject({ kind: 'host-key', fingerprint: 'SHA256:q1Xb//Zr+t0/ADE+test/fingerprint0000000000000' });
    expect(prompts[0]!.text).toContain("The authenticity of host 'devbox (127.0.0.1)' can't be established.\nED25519 key fingerprint is SHA256:q1Xb//Zr+t0/ADE+test/fingerprint0000000000000.");
  }, 60_000);

  it('not trusting it stops, in words; automatic attempts say the key is not known yet', async () => {
    const { t } = makeTarget({ FAKE_SSH_HOSTKEY: 'unknown' });
    answerWith(t, ['no']);
    await expect(t.retry()).rejects.toThrow();
    expect(t.state).toMatchObject({ kind: 'failed', action: 'trust-host', reason: 'You did not trust the host key of me@devbox, so ADE did not connect.' });
    const { t: t2, prompts } = makeTarget({ FAKE_SSH_HOSTKEY: 'unknown' });
    await expect(t2.ready()).rejects.toThrow();
    expect(t2.state).toMatchObject({ kind: 'failed', action: 'trust-host', reason: 'ssh does not know this host key yet.' });
    expect(prompts).toEqual([]);
    await t.close();
  }, 60_000);

  it('a changed host key is refused with an explanation and never asked', async () => {
    const { t, prompts } = makeTarget({ FAKE_SSH_HOSTKEY: 'changed', FAKE_SSH_PASSWORD: 'right' });
    await expect(t.retry()).rejects.toThrow(/ADE never accepts a changed host key/);
    expect(t.state).toMatchObject({ kind: 'failed', action: 'host-changed' });
    expect(prompts).toEqual([]);
  }, 60_000);
});
