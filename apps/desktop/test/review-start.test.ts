import { mkdirSync, mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import type { Runner } from '../src/host/connectors.ts';
import { fromRestPull, githubRepoOf } from '../src/host/review-start.ts';
import { rewritten, startingChoice } from '../src/renderer/src/lib/review-pull.ts';
import { removeTemp } from './cleanup.ts';

const PULL = 'https://github.com/acme/demo/pull/7';

describe('AP-14: a remote’s repository on GitHub', () => {
  it.each([
    ['https://github.com/acme/web.git', 'acme/web'],
    ['https://github.com/acme/web', 'acme/web'],
    ['https://me@github.com/acme/web.js.git', 'acme/web.js'],
    ['git@github.com:acme/web.git', 'acme/web'],
    ['git@github-work:acme/web.git', 'acme/web'],
    ['ssh://git@ssh.github.com:443/acme/web.git', 'acme/web'],
    ['https://gitlab.com/acme/web.git', null],
    ['https://github.example.com/acme/web.git', null],
    ['https://example.com/github.com/acme/web', null],
    ['C:/repos/github/acme/web', null],
    ['/repos/acme/web.git', null],
  ])('%s', (address, repo) => {
    expect(githubRepoOf(address)).toBe(repo);
  });
});

it('AP-14: reads GitHub’s answer, and refuses one without commits', () => {
  const sha = (c: string) => c.repeat(40);
  const body = { title: 'T', body: 'a\r\nb', user: { login: 'alice' }, base: { ref: 'main', sha: sha('b') }, head: { ref: 'x', sha: sha('a') }, changed_files: 2 };
  expect(fromRestPull(PULL, body, [{ filename: 'a.ts' }, null])).toMatchObject({ repo: 'acme/demo', number: 7, body: 'a\nb', files: ['a.ts'], changedFiles: 2, draft: false });
  expect(fromRestPull(PULL, { ...body, head: { ref: 'x', sha: '--upload-pack=x' } }, [])).toBeNull();
  expect(fromRestPull(PULL, null, [])).toBeNull();
});

it('AP-14: starts on the pick, then last time’s choice, then the best review skill, and on nothing without one', () => {
  const c = (name: string, review: boolean) => ({ key: `skill:${name}`, name, description: '', source: '', how: 'load' as const, review });
  const all = [c('pr-review', true), c('docs', false)];
  expect(startingChoice(all, null, null)).toBe('skill:pr-review');
  expect(startingChoice(all, null, 'skill:docs')).toBe('skill:docs');
  expect(startingChoice(all, 'none', 'skill:docs')).toBe('none');
  expect(startingChoice(all, 'skill:gone', null)).toBe('skill:pr-review');
  expect(startingChoice([c('docs', false)], null, 'skill:gone')).toBeNull();
});

it('AP-14: keeps what the user wrote when another skill is chosen', () => {
  const from = 'Use the "a" skill.\n\nAt commit 1.\n\nData.';
  const to = 'Use the "$&" skill.\n\nAt commit 2.\n\nData.';
  expect(rewritten({ from, text: from }, from)).toBe(from);
  expect(rewritten({ from, text: `${from}\n\nLook at retries.` }, to)).toBe(`${to}\n\nLook at retries.`);
  // A first paragraph the user rewrote stays theirs.
  expect(rewritten({ from, text: 'My way.\n\nAt commit 1.' }, to)).toBe('My way.\n\nAt commit 2.');
});

describe('AP-14: a review session', () => {
  let root: string;
  let repo: string;
  let home: string;
  let host: Host;
  let head: string;
  let base: string;
  const gh = { pull: {} as Record<string, unknown>, requested: true };
  const run: Runner = async (_file, args) => {
    const ok = (v: unknown) => ({ code: 0, stdout: JSON.stringify(v), stderr: '' });
    if (args[0] === 'auth') return ok('');
    if (args[1] === 'graphql') return ok({ data: { viewer: { login: 'me', pullRequests: { nodes: [] } }, search: { nodes: gh.requested ? [{ number: 7, title: 'Add it', url: PULL, author: { login: 'alice' } }] : [] } } });
    if (args[1] === 'repos/acme/demo/pulls/7') return ok(gh.pull);
    if (args[1]?.startsWith('repos/acme/demo/pulls/7/files')) return ok([{ filename: 'feature.txt' }]);
    return { code: 1, stdout: '', stderr: 'unexpected call' };
  };

  const ID = { GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const at = (cwd: string) => async (...args: string[]) => (await git(args, { cwd, env: ID })).trim();

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'ade-review-start-'));
    repo = join(root, 'repo');
    home = join(root, 'home');
    const bare = join(root, 'remote.git');
    const author = join(root, 'author');
    for (const d of [repo, home, author]) mkdirSync(d);
    await at(root)('init', '-q', '--bare', '-b', 'main', bare);
    const r = at(repo);
    await r('init', '-q', '-b', 'main');
    await r('config', 'user.name', 'T');
    await r('config', 'user.email', 't@example.invalid');
    writeFileSync(join(repo, 'README.md'), '# Demo\n');
    await r('add', '-A');
    await r('commit', '-q', '-m', 'init');
    await r('remote', 'add', 'upstream', 'https://github.com/Acme/demo.git');
    await r('config', `url.${bare.replaceAll('\\', '/')}.insteadOf`, 'https://github.com/Acme/demo.git');
    await r('push', '-q', 'upstream', 'main');
    base = await r('rev-parse', 'HEAD');
    // Someone else's change: only its refs/pull/7/head is on the remote, as GitHub keeps it for a fork.
    const a = at(author);
    await a('clone', '-q', bare, '.');
    writeFileSync(join(author, 'feature.txt'), 'hello\n');
    await a('add', '-A');
    await a('commit', '-q', '-m', 'feature');
    await a('push', '-q', 'origin', 'HEAD:refs/pull/7/head');
    head = await a('rev-parse', 'HEAD');
    gh.requested = true;
    gh.pull = { title: 'Add it', body: 'Why.', user: { login: 'alice' }, base: { ref: 'main', sha: base }, head: { ref: 'feature', sha: head }, additions: 1, deletions: 0, changed_files: 1 };
    host = createHost({ userData: join(root, 'userData'), node: { command: process.execPath, args: [] }, nodeEnv: {}, fakeAgentEntry: FAKE_AGENT_ENTRY, homeDir: home, github: { gh: 'gh', run } });
  });

  afterEach(async () => {
    await host.dispose();
    removeTemp(root);
  });

  const until = async (check: () => boolean) => {
    const started = Date.now();
    while (!check()) {
      if (Date.now() - started > 20_000) throw new Error('timed out waiting');
      await new Promise((r) => setTimeout(r, 20));
    }
  };

  it('finds the repository, starts on the pull request’s commit with the skill, and offers that session next time', async () => {
    const before = await host.handlers['workspace.open']({ path: repo });
    await host.handlers['github.watchStatus']({ recheck: true });
    const pull = await host.handlers['github.reviewPull']({ url: PULL });
    expect(pull).toMatchObject({ number: 7, author: 'alice', headSha: head, files: ['feature.txt'], workspaces: [{ id: before.id }], session: null });

    // A skill in the repository's own agent folder, not committed, so the pull request's commit does not have it.
    const dir = join(repo, '.claude', 'skills', 'pr-review');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'SKILL.md'), '---\nname: pr-review\ndescription: Review a pull request.\n---\n\nLook closely.\n');

    const { baseRef } = await host.handlers['github.prepareReview']({ url: PULL, workspaceId: before.id, headSha: head, base: 'main' });
    expect(baseRef).toBe(head);
    const session = await host.handlers['sessions.create']({ workspaceId: before.id, agentId: 'fake', prompt: [{ type: 'text', text: 'say ok' }], permissionProfile: 'ask', bringChanges: false, baseRef, skills: ['pr-review'], reviewOf: PULL });
    await until(() => host.repos.sessions.require(session.id).state === 'ready');
    const s = host.repos.sessions.require(session.id);
    expect(s.baseCommit).toBe(head);
    expect(existsSync(join(s.worktreePath!, 'feature.txt'))).toBe(true);
    expect(existsSync(join(s.worktreePath!, '.agents', 'skills', 'pr-review', 'SKILL.md'))).toBe(true);
    // What the agent is told to run shows exactly the pull request's change, and the user's checkout did not move.
    expect(await at(s.worktreePath!)('diff', '--name-only', `${base}...HEAD`)).toBe('feature.txt');
    expect(await at(repo)('rev-parse', 'HEAD')).toBe(base);
    expect(existsSync(join(repo, 'feature.txt'))).toBe(false);

    expect((await host.handlers['github.reviewPull']({ url: PULL })).session).toMatchObject({ id: session.id });
    await host.handlers['sessions.discard']({ sessionId: session.id });
    expect((await host.handlers['github.reviewPull']({ url: PULL })).session).toBeNull();
  }, 60_000);

  it('refuses a pull request nobody asked about, a repository without it, and commits GitHub no longer has', async () => {
    const ws = await host.handlers['workspace.open']({ path: repo });
    // Before the first check ADE does not know, so it does not refuse; once a check says nobody asks, it does.
    expect((await host.handlers['github.reviewPull']({ url: PULL })).number).toBe(7);
    gh.requested = false;
    await host.handlers['github.watchStatus']({ recheck: true });
    await expect(host.handlers['github.reviewPull']({ url: PULL })).rejects.toThrow('no longer waiting');
    gh.requested = true;
    await host.handlers['github.watchStatus']({ recheck: true });
    // Dismissed from Needs you, it still asks for the user's review, so a review session can still start.
    await host.handlers['github.dismissReview']({ url: PULL });
    expect((await host.handlers['github.reviewPull']({ url: PULL })).number).toBe(7);
    await expect(host.handlers['github.prepareReview']({ url: PULL, workspaceId: ws.id, headSha: 'c'.repeat(40), base: 'main' })).rejects.toThrow('has changed on GitHub');
    await expect(host.handlers['github.prepareReview']({ url: PULL, workspaceId: ws.id, headSha: head, base: 'gone' })).rejects.toThrow('could not fetch');
    await at(repo)('remote', 'remove', 'upstream');
    expect((await host.handlers['github.reviewPull']({ url: PULL })).workspaces).toEqual([]);
    await expect(host.handlers['github.prepareReview']({ url: PULL, workspaceId: ws.id, headSha: head, base: 'main' })).rejects.toThrow('no remote for acme/demo');
  }, 60_000);
});
