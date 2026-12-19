import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import { cutPatch } from '../src/host/digest.ts';
import { removeTemp } from './cleanup.ts';

let root: string;
let repo: string;
let host: Host;

const ID = { GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' };

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ade-digest-'));
  repo = join(root, 'repo');
  mkdirSync(repo);
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  writeFileSync(join(repo, 'README.md'), '# Demo\n');
  await git(['add', '-A'], { cwd: repo });
  await git(['commit', '-q', '-m', 'init'], { cwd: repo, env: ID });
  host = createHost({ userData: join(root, 'userData'), node: { command: process.execPath, args: [] }, nodeEnv: {}, fakeAgentEntry: FAKE_AGENT_ENTRY });
});

afterEach(async () => {
  await host.dispose();
  removeTemp(root);
});

function waitFor<T>(check: () => T | undefined | null | false, timeoutMs = 20_000): Promise<T> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      const v = check();
      if (v) return resolve(v);
      if (Date.now() - started > timeoutMs) return reject(new Error('timed out waiting'));
      setTimeout(tick, 20);
    };
    tick();
  });
}

const text = (t: string) => [{ type: 'text' as const, text: t }];
const state = (id: string) => host.repos.sessions.require(id).state;

describe('HI-21 session digest', () => {
  it('builds a redacted digest of a session with its prompt, answer, plan, approval and diff', async () => {
    const ws = await host.handlers['workspace.open']({ path: repo });
    const token = `ghp_${'b'.repeat(36)}`;
    const s = await host.handlers['sessions.create']({
      workspaceId: ws.id,
      agentId: 'fake',
      prompt: text(`plan Look;Change\nedit notes.txt key ${token} in ${repo}\nask npm test\nsay Changed notes.txt in ${repo}.`),
      permissionProfile: 'ask',
      bringChanges: false,
    });
    await waitFor(() => state(s.id) === 'waiting-on-user');
    const req = host.repos.events.list(s.id).find((e) => e.type === 'permission.requested');
    if (req?.type !== 'permission.requested') throw new Error('no request');
    await host.handlers['sessions.answerPermission']({ sessionId: s.id, requestId: req.requestId, optionId: req.options.find((o) => o.kind === 'allow_once')!.optionId });
    await waitFor(() => state(s.id) === 'ready');

    const d = await host.handlers['sessions.digest']({ sessionId: s.id });
    expect(d.htmlName).toMatch(/-digest-\d{4}-\d{2}-\d{2}\.html$/);
    expect(d.markdownName).toMatch(/\.md$/);
    for (const out of [d.html, d.markdown]) {
      expect(out).toContain('Fake agent');
      expect(out).toContain('notes.txt');
      expect(out).toContain('Look');
      expect(out).toContain('Allow once');
      expect(out).toContain('Changed notes.txt in');
      expect(out).not.toContain(token);
      expect(out).not.toContain(repo);
      expect(out).not.toContain(repo.replace(/\\/g, '/'));
      expect(out).not.toContain(host.repos.sessions.require(s.id).worktreePath!);
    }
    expect(d.html).toContain('<span class="add">+key [redacted] in');
    expect(d.html).toContain('By prompt');
    expect(d.redacted.secrets).toBeGreaterThanOrEqual(2);
    expect(d.redacted.paths).toBeGreaterThanOrEqual(2);
  }, 60_000);

  it('says the changes are gone once a discarded session has no worktree', async () => {
    const ws = await host.handlers['workspace.open']({ path: repo });
    const s = await host.handlers['sessions.create']({ workspaceId: ws.id, agentId: 'fake', prompt: text('edit notes.txt hi\nsay Done.'), permissionProfile: 'ask', bringChanges: false });
    await waitFor(() => state(s.id) === 'ready');
    await host.handlers['sessions.discard']({ sessionId: s.id });
    const d = await host.handlers['sessions.digest']({ sessionId: s.id });
    expect(d.html).toContain('Done.');
    expect(d.html).toMatch(/From the session&#39;s last checkpoint|no longer kept/);
  }, 60_000);

  it('rejects an unknown session', async () => {
    await expect(host.handlers['sessions.digest']({ sessionId: 'nope' })).rejects.toBeTruthy();
  });
});

describe('HI-21 cutting a long patch', () => {
  it('keeps whole files and says it cut', () => {
    const patch = 'diff --git a/a b/a\n+1\ndiff --git a/b b/b\n+2\n';
    expect(cutPatch(patch, 1000)).toEqual({ patch, truncated: false });
    expect(cutPatch(patch, 25)).toEqual({ patch: 'diff --git a/a b/a\n+1\n', truncated: true });
    expect(cutPatch(patch, 5)).toEqual({ patch: '', truncated: true });
  });
});
