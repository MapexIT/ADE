import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import { withRenameSources } from '../src/host/review-service.ts';
import { removeTemp } from './cleanup.ts';

let root: string;
let repo: string;
let host: Host;

const BODY = 'line one\nline two\nline three\nline four\nline five\n';

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ade-land-'));
  repo = join(root, 'repo');
  mkdirSync(repo);
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  await git(['config', 'user.name', 'T'], { cwd: repo });
  await git(['config', 'user.email', 't@example.invalid'], { cwd: repo });
  await git(['config', 'core.autocrlf', 'false'], { cwd: repo });
  writeFileSync(join(repo, 'README.md'), '# Demo\n');
  writeFileSync(join(repo, 'old.txt'), BODY);
  await git(['add', '-A'], { cwd: repo });
  await git(['commit', '-q', '-m', 'init'], { cwd: repo });
  host = createHost({ userData: join(root, 'userData'), node: { command: process.execPath, args: [] }, nodeEnv: {}, fakeAgentEntry: FAKE_AGENT_ENTRY });
  host.repos.settings.set('sandbox.byDefault', false);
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

/** A session that has finished its turn, in its own worktree or (inPlace) in the checkout. */
async function readySession(inPlace = false) {
  if (inPlace) host.repos.settings.set('sessions.runInPlace', true);
  const ws = await host.handlers['workspace.open']({ path: repo });
  const session = await host.sessions.create({ workspaceId: ws.id, agentId: 'fake', prompt: text('say done'), permissionProfile: 'ask', bringChanges: false, ...(inPlace ? { inPlace } : {}) });
  await waitFor(() => host.repos.sessions.require(session.id).state === 'ready');
  return session as typeof session & { worktreePath: string };
}

describe('withRenameSources', () => {
  it('adds the old path of a selected rename only', () => {
    const change = (path: string, oldPath: string | null) => ({ path, oldPath, status: 'renamed' as const, additions: 0, deletions: 0, editedByUser: false });
    expect(withRenameSources(['b.txt', 'c.txt'], [change('b.txt', 'a.txt'), change('d.txt', 'x.txt'), change('c.txt', null)])).toEqual(['b.txt', 'c.txt', 'a.txt']);
  });
});

describe('RV-07: a renamed file lands without leaving the old file behind', () => {
  it('apply to checkout', async () => {
    const s = await readySession();
    renameSync(join(s.worktreePath, 'old.txt'), join(s.worktreePath, 'new.txt'));
    const changes = await host.handlers['sessions.changes']({ sessionId: s.id, turnIndex: null });
    expect(changes).toMatchObject([{ path: 'new.txt', oldPath: 'old.txt' }]);
    await host.review.land(s.id, 'apply', ['new.txt']);
    expect(readFileSync(join(repo, 'new.txt'), 'utf8')).toBe(BODY);
    expect(existsSync(join(repo, 'old.txt'))).toBe(false);
  }, 40_000);

  it('commit to branch', async () => {
    const s = await readySession();
    renameSync(join(s.worktreePath, 'old.txt'), join(s.worktreePath, 'new.txt'));
    await host.review.land(s.id, 'commit', ['new.txt'], 'Rename');
    const tree = (await git(['ls-tree', '-r', '--name-only', s.branch!], { cwd: repo })).split('\n').filter(Boolean);
    expect(tree).toContain('new.txt');
    expect(tree).not.toContain('old.txt');
  }, 40_000);

  it('keep in place', async () => {
    const s = await readySession(true);
    renameSync(join(repo, 'old.txt'), join(repo, 'new.txt'));
    await host.review.land(s.id, 'apply', ['new.txt']);
    expect(readFileSync(join(repo, 'new.txt'), 'utf8')).toBe(BODY);
    expect(existsSync(join(repo, 'old.txt'))).toBe(false);
  }, 40_000);
});

describe('RV-07: a file name with glob characters lands alone', () => {
  const add = (dir: string) => {
    writeFileSync(join(dir, 'a.txt'), 'a\n');
    writeFileSync(join(dir, '[ab].txt'), 'glob\n');
  };

  it('apply to checkout', async () => {
    const s = await readySession();
    add(s.worktreePath);
    await host.review.land(s.id, 'apply', ['[ab].txt']);
    expect(readFileSync(join(repo, '[ab].txt'), 'utf8')).toBe('glob\n');
    expect(existsSync(join(repo, 'a.txt'))).toBe(false);
  }, 40_000);

  it('commit to branch', async () => {
    const s = await readySession();
    add(s.worktreePath);
    await host.review.land(s.id, 'commit', ['[ab].txt'], 'Odd name');
    const tree = (await git(['ls-tree', '-r', '--name-only', s.branch!], { cwd: repo })).split('\n');
    expect(tree).toContain('[ab].txt');
    expect(tree).not.toContain('a.txt');
  }, 40_000);

  it('keep in place', async () => {
    const s = await readySession(true);
    add(repo);
    await host.review.land(s.id, 'apply', ['[ab].txt']);
    expect(existsSync(join(repo, '[ab].txt'))).toBe(true);
    expect(existsSync(join(repo, 'a.txt'))).toBe(false);
  }, 40_000);
});

describe('RV-07: a land that would conflict is refused', () => {
  it('names the file, leaves the checkout alone and records nothing', async () => {
    const s = await readySession();
    writeFileSync(join(s.worktreePath, 'old.txt'), 'the agent rewrote this\n');
    writeFileSync(join(repo, 'old.txt'), 'you rewrote this\n');
    await git(['commit', '-q', '-am', 'mine'], { cwd: repo });
    const index = readFileSync(join(repo, '.git', 'index'));
    await expect(host.review.land(s.id, 'apply', ['old.txt'])).rejects.toThrow('Your checkout changed this file too: old.txt. Nothing was applied.');
    expect(readFileSync(join(repo, 'old.txt'), 'utf8')).toBe('you rewrote this\n');
    expect(readFileSync(join(repo, '.git', 'index')).equals(index)).toBe(true);
    expect(host.repos.sessions.require(s.id).state).toBe('ready');
    expect(host.repos.audit.forSession(s.id, 'session.land.apply')).toEqual([]);
  }, 40_000);

  it('takes no message and no second landing while it lands (RV-07)', async () => {
    const s = await readySession();
    writeFileSync(join(s.worktreePath, 'one.txt'), '1\n');
    const first = host.review.land(s.id, 'apply', ['one.txt']);
    await expect(host.review.land(s.id, 'apply', ['one.txt'])).rejects.toThrow(/landing already/);
    await expect(host.sessions.prompt(s.id, text('hang'))).rejects.toThrow(/is landing/);
    await first;
    expect(host.repos.sessions.require(s.id).state).toBe('landed');
    expect(host.repos.events.list(s.id).filter((e) => e.type === 'session.landed')).toHaveLength(1);
  }, 40_000);
});
