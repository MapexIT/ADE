import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SessionEventOf } from '@ade/contracts';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import { removeTemp } from './cleanup.ts';

let root: string;
let repo: string;
let host: Host;

const ID = { GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' };

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ade-fence-'));
  repo = join(root, 'repo');
  mkdirSync(repo);
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  await git(['config', 'user.name', 'T'], { cwd: repo });
  await git(['config', 'user.email', 't@example.invalid'], { cwd: repo });
  writeFileSync(join(repo, 'README.md'), '# Demo\n');
  await git(['add', '-A'], { cwd: repo });
  await git(['commit', '-q', '-m', 'init'], { cwd: repo, env: ID });
  host = createHost({
    userData: join(root, 'userData'),
    node: { command: process.execPath, args: [] },
    nodeEnv: {},
    fakeAgentEntry: FAKE_AGENT_ENTRY,
  });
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
const ended = (id: string, turns: number) => host.repos.turns.list(id).filter((t) => t.endedAt).length >= turns && host.repos.sessions.require(id).state === 'ready';
const crossings = (id: string) => host.repos.events.list(id).filter((e): e is SessionEventOf<'fence.crossed'> => e.type === 'fence.crossed');

async function start(prompt: string) {
  const ws = await host.handlers['workspace.open']({ path: repo });
  const s = await host.handlers['sessions.create']({ workspaceId: ws.id, agentId: 'fake', prompt: text(prompt), permissionProfile: 'ask', bringChanges: false });
  await waitFor(() => ended(s.id, 1));
  return s;
}

async function turn(id: string, script: string, turns: number) {
  await host.handlers['sessions.prompt']({ sessionId: id, content: text(script) });
  await waitFor(() => ended(id, turns));
  await host.fences.idle(id);
}

describe('CN-10 fence with the fake agent and real Git', () => {
  it('reports a reported edit live and a command-written file from Git, then puts both back', async () => {
    const notes: { title: string }[] = [];
    host.bus.on('notify', (n) => notes.push(n));
    const s = await start('edit a/one.txt x');
    await expect(host.handlers['fence.set']({ sessionId: s.id, globs: ['a/**'], tellAgent: false })).resolves.toMatchObject({ globs: ['a/**'], outside: [] });
    await waitFor(() => host.repos.events.list(s.id).some((e) => e.type === 'fence.set'));

    await turn(s.id, 'edit a/one.txt y\nedit b/two.txt y\ntouch c/three.txt z', 2);
    const turn2 = host.repos.turns.list(s.id)[1]!;
    expect(crossings(s.id).map(({ turnId, turnIndex, source, paths, more }) => ({ turnId, turnIndex, source, paths, more }))).toEqual([
      { turnId: turn2.id, turnIndex: 1, source: 'reported', paths: ['b/two.txt'], more: 0 },
      { turnId: turn2.id, turnIndex: 1, source: 'git', paths: ['c/three.txt'], more: 0 },
    ]);
    // The reported crossing was recorded while the turn ran, before it ended.
    const events = host.repos.events.list(s.id);
    const reportedAt = events.findIndex((e) => e.type === 'fence.crossed' && e.source === 'reported');
    const endedAt = events.findIndex((e) => e.type === 'turn.ended' && e.turnId === turn2.id);
    expect(reportedAt).toBeLessThan(endedAt);
    expect(notes.filter((n) => n.title.includes('outside its fence'))).toHaveLength(1);
    expect(host.repos.audit.forSession(s.id, 'fence.crossed')).toHaveLength(2);

    const view = await host.handlers['fence.get']({ sessionId: s.id });
    expect(view.changed).toBe(3);
    expect(view.outside.map((o) => [o.path, o.source, o.turnIndex])).toEqual([
      ['b/two.txt', 'reported', 1],
      ['c/three.txt', 'git', 1],
    ]);

    const after = await host.handlers['fence.restore']({ sessionId: s.id, turnId: turn2.id, paths: ['b/two.txt', 'c/three.txt'] });
    expect(after.outside).toEqual([]);
    const wt = host.repos.sessions.require(s.id).worktreePath!;
    expect(existsSync(join(wt, 'b', 'two.txt'))).toBe(false);
    expect(existsSync(join(wt, 'c', 'three.txt'))).toBe(false);
    expect(readFileSync(join(wt, 'a', 'one.txt'), 'utf8')).toBe('y');
    // The user's checkout is never touched.
    expect(existsSync(join(repo, 'a'))).toBe(false);
    expect(host.repos.events.list(s.id).filter((e) => e.type === 'fence.restored')).toMatchObject([{ turnId: turn2.id, paths: ['b/two.txt', 'c/three.txt'] }]);
    expect(host.repos.audit.forSession(s.id, 'fence.restored')).toHaveLength(1);
    // A path that did not cross in that turn is refused.
    await expect(host.handlers['fence.restore']({ sessionId: s.id, turnId: turn2.id, paths: ['a/one.txt'] })).rejects.toMatchObject({ code: 'invalid' });
  }, 40_000);

  it('puts a file back as it is on the base the session moved onto, not on the old one (RV-11)', async () => {
    const commit = async (content: string) => {
      writeFileSync(join(repo, 'lib.txt'), content);
      await git(['add', '-A'], { cwd: repo });
      await git(['commit', '-q', '-m', 'lib'], { cwd: repo, env: ID });
    };
    const lines = (first: string, last: string) => [first, 'two', 'three', 'four', 'five', 'six', 'seven', last, ''].join('\n');
    await commit(lines('one', 'eight'));
    const s = await start('say hi');
    await host.handlers['fence.set']({ sessionId: s.id, globs: ['a/**'], tellAgent: false });
    await turn(s.id, 'edit lib.txt agent', 2);
    const second = host.repos.turns.list(s.id)[1]!;
    const wt = host.repos.sessions.require(s.id).worktreePath!;
    // The agent changed the first line; somebody else lands another last line, and the session moves onto it.
    writeFileSync(join(wt, 'lib.txt'), lines('agent', 'eight'));
    await commit(lines('one', 'theirs'));
    await host.handlers['sessions.rebase']({ sessionId: s.id, askAgent: false });
    expect(readFileSync(join(wt, 'lib.txt'), 'utf8').replace(/\r/g, '')).toBe(lines('agent', 'theirs'));
    await host.handlers['fence.restore']({ sessionId: s.id, turnId: second.id, paths: ['lib.txt'] });
    expect(readFileSync(join(wt, 'lib.txt'), 'utf8').replace(/\r/g, '')).toBe(lines('one', 'theirs'));
  }, 40_000);

  it('widening clears the outside list, and tell the agent sends the fence', async () => {
    const s = await start('edit a/one.txt x\nedit b/two.txt y');
    let view = await host.handlers['fence.set']({ sessionId: s.id, globs: ['a/**'], tellAgent: false });
    // Files changed before the fence existed show as outside at once, without a crossing.
    expect(view.outside).toEqual([{ path: 'b/two.txt', turnId: null, turnIndex: null, source: 'git' }]);
    expect((await host.handlers['fence.get']({ sessionId: s.id, draft: ['a/**', 'b'] })).outside).toEqual([]);
    view = await host.handlers['fence.set']({ sessionId: s.id, globs: ['a/**', 'b/two.txt'], tellAgent: true });
    expect(view.outside).toEqual([]);
    await waitFor(() => ended(s.id, 2));
    const sent = host.repos.events.list(s.id).filter((e): e is SessionEventOf<'user.message'> => e.type === 'user.message').at(-1)!;
    expect(sent.origin).toBe('fence');
    expect(sent.content).toEqual(text('Change only files matching: a/**, b/two.txt. Ask before changing anything else.'));
    expect((await host.handlers['fence.suggest']({ sessionId: s.id })).globs).toEqual(['a/**', 'b/**']);
  }, 40_000);

  it('refuses to put back while the turn runs', async () => {
    const s = await start('say hi');
    await host.handlers['fence.set']({ sessionId: s.id, globs: ['a/**'], tellAgent: false });
    await host.handlers['sessions.prompt']({ sessionId: s.id, content: text('edit b/two.txt y\nhang') });
    await waitFor(() => crossings(s.id).length > 0);
    const turnId = crossings(s.id)[0]!.turnId;
    await expect(host.handlers['fence.restore']({ sessionId: s.id, turnId, paths: ['b/two.txt'] })).rejects.toMatchObject({ code: 'busy' });
    await host.handlers['sessions.cancel']({ sessionId: s.id });
  }, 40_000);

  it('refuses to put back in a session that works in the checkout', async () => {
    host.repos.settings.set('sessions.runInPlace', true);
    const ws = await host.handlers['workspace.open']({ path: repo });
    const s = await host.sessions.create({ workspaceId: ws.id, agentId: 'fake', prompt: text('say hi'), permissionProfile: 'ask', inPlace: true });
    await waitFor(() => ended(s.id, 1));
    await host.handlers['fence.set']({ sessionId: s.id, globs: ['a/**'], tellAgent: false });
    await turn(s.id, 'edit b/two.txt y', 2);
    const turnId = crossings(s.id)[0]!.turnId;
    await expect(host.handlers['fence.restore']({ sessionId: s.id, turnId, paths: ['b/two.txt'] })).rejects.toMatchObject({ code: 'in_place' });
    expect(readFileSync(join(repo, 'b', 'two.txt'), 'utf8')).toBe('y');
  }, 40_000);

  it('shows where a fence meets another live session', async () => {
    const a = await start('say a');
    const b = await start('say b');
    await host.handlers['fence.set']({ sessionId: b.id, globs: ['packages/**'], tellAgent: false });
    const view = await host.handlers['fence.get']({ sessionId: a.id, draft: ['packages/git/**'] });
    expect(view.overlaps).toEqual([{ sessionId: b.id, title: b.title, with: ['packages/**'] }]);
  }, 40_000);
});
