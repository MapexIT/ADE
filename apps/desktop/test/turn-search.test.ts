import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Session, TurnSearchView } from '@ade/contracts';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import { afterEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import { removeTemp } from './cleanup.ts';

let root: string;
let repo: string;
let userData: string;
let host: Host;
let workspaceId: string;
let disposed: boolean;

/**
 * Fails with one tsc-style problem when marker.txt says "broken". With ADE_TURN_TEST_SLOW=1 in its environment it first
 * writes `started.txt` in its own folder and waits a minute (for the cancel test). The signal stays inside the folder
 * the check runs in: on Linux the session's sandbox (bubblewrap) gives every run a private /tmp and makes the rest of
 * the file system read-only, so a flag file next to the test's temp folder is neither seen nor writable there.
 */
const CHECK = `const f = require('fs');
if (process.env.ADE_TURN_TEST_SLOW === '1') { f.writeFileSync('started.txt', '1'); setTimeout(() => process.exit(1), 60000); }
else {
  const t = f.existsSync('marker.txt') ? f.readFileSync('marker.txt', 'utf8') : '';
  if (t.includes('broken')) { console.log('src/marker.ts(3,1): error TS9999: the marker is broken'); process.exit(1); }
}
`;

async function makeRepo() {
  root = mkdtempSync(join(tmpdir(), 'ade-turn-'));
  repo = join(root, 'repo');
  userData = join(root, 'userData');
  mkdirSync(repo);
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  await git(['config', 'user.name', 'T'], { cwd: repo });
  await git(['config', 'user.email', 't@example.invalid'], { cwd: repo });
  writeFileSync(join(repo, 'check.js'), CHECK);
  writeFileSync(join(repo, 'marker.txt'), 'ok\n');
  await git(['add', '-A'], { cwd: repo });
  await git(['commit', '-q', '-m', 'init'], { cwd: repo });
  host = createHost({ userData, node: { command: process.execPath, args: [] }, nodeEnv: {}, fakeAgentEntry: FAKE_AGENT_ENTRY });
  disposed = false;
  workspaceId = (await host.handlers['workspace.open']({ path: repo })).id;
  const id = host.repos.runs.saveUser({ workspaceId, name: 'test', command: ['node', 'check.js'], cwd: '.' }).id;
  await host.handlers['checks.saveSettings']({ workspaceId, settings: { configIds: [id], afterTurn: false } });
  return id;
}

afterEach(async () => {
  delete process.env.ADE_TURN_TEST_SLOW;
  if (!disposed) await host.dispose();
  removeTemp(root);
});

function waitFor<T>(check: () => T | undefined | null | false | Promise<T | undefined | null | false>, timeoutMs = 60_000): Promise<T> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = async () => {
      const v = await check();
      if (v) return resolve(v);
      if (Date.now() - started > timeoutMs) return reject(new Error('timed out waiting'));
      setTimeout(() => void tick(), 25);
    };
    void tick();
  });
}

const text = (t: string) => [{ type: 'text' as const, text: t }];

const ended = (sessionId: string, n: number) =>
  waitFor(() => host.repos.sessions.require(sessionId).state === 'ready' && host.repos.turns.list(sessionId).filter((t) => t.endCheckpoint).length >= n);

/** A session whose turn N (1-based) runs `scripts[N - 1]`. */
async function session(scripts: string[], between?: (turn: number, s: Session & { worktreePath: string }) => void): Promise<Session & { worktreePath: string }> {
  const s = await host.sessions.create({ workspaceId, agentId: 'fake', prompt: text(scripts[0]!), permissionProfile: 'ask', title: 'Turns' });
  await ended(s.id, 1);
  const live = host.repos.sessions.require(s.id) as Session & { worktreePath: string };
  for (let i = 1; i < scripts.length; i++) {
    between?.(i + 1, live);
    await host.handlers['sessions.prompt']({ sessionId: s.id, content: text(scripts[i]!) });
    await ended(s.id, i + 1);
  }
  return live;
}

const finished = (sessionId: string, configId: string) =>
  waitFor(async () => {
    const v = await host.handlers['turnSearch.get']({ sessionId, configId });
    return v.state === 'finished' || v.state === 'cancelled' ? v : null;
  }, 120_000);

const probed = (sessionId: string) => host.repos.events.listOfTypes(sessionId, ['turnsearch.probed']).map((e) => (e.type === 'turnsearch.probed' ? e : null)!);
const worktreeState = async (path: string) => ({ status: await git(['status', '--porcelain'], { cwd: path }), head: await git(['rev-parse', 'HEAD'], { cwd: path }) });
const worktrees = async () => (await git(['worktree', 'list', '--porcelain'], { cwd: repo })).match(/^worktree /gm)?.length ?? 0;
const six = (broken: number) => Array.from({ length: 6 }, (_, i) => (i + 1 === broken ? `edit marker.txt ok\\nbroken\nsay Turn ${i + 1} done.` : `edit f${i + 1}.txt turn ${i + 1}\nsay Turn ${i + 1} done.`));

describe('RV-21 find the turn', () => {
  it('names turn 4 of a six-turn session in at most four runs, leaves the session alone and reuses its probes', async () => {
    const configId = await makeRepo();
    const s = await session(six(4));
    expect((await host.handlers['checks.run']({ sessionId: s.id }))[0]!.exitCode).toBe(1);
    const before = await worktreeState(s.worktreePath);

    const idle = await host.handlers['turnSearch.estimate']({ sessionId: s.id, configId });
    expect(idle.state).toBe('idle');
    expect(idle.points.map((p) => p.label)).toEqual(['Before the session', 'After turn 1', 'After turn 2', 'After turn 3', 'After turn 4', 'After turn 5', 'After turn 6']);
    // The last run of the check is newer than the newest checkpoint, so only the halving is counted.
    expect(idle.expectedRuns).toBe(3);

    await host.handlers['turnSearch.start']({ sessionId: s.id, configId });
    const v = await finished(s.id, configId);
    expect(v.state).toBe('finished');
    expect(v.placements).toHaveLength(1);
    expect(v.placements[0]).toMatchObject({ kind: 'turn', turnIndex: 3, pointIndex: 4 });
    expect(v.placements[0]!.target?.path).toBe('src/marker.ts');
    // The newest point came from the session's own run; the rest ran in the temporary worktree.
    const runs = host.repos.runs.history(workspaceId).filter((r) => r.sessionId === null);
    expect(runs.length).toBeLessThanOrEqual(4);
    expect(await worktreeState(s.worktreePath)).toEqual(before);

    const card = await host.handlers['turnSearch.card']({ sessionId: s.id, configId, placement: 0 });
    expect(card).toMatchObject({ turnIndex: 3, kind: 'turn', canUndo: true, namedFiles: [], otherFiles: ['marker.txt'] });
    expect(card.prompt).toContain('edit marker.txt');
    expect(card.closing).toBe('Turn 4 done.');
    const prompt = (await host.handlers['turnSearch.prompt']({ sessionId: s.id, configId, placement: 0 })).text;
    expect(prompt).toContain('src/marker.ts:3  TS9999');
    expect(prompt).toContain('It passed after turn 3 and fails after turn 4.');
    expect(prompt).toContain('Fix this without undoing the later turns.');

    // A second search reuses every probe.
    const count = probed(s.id).length;
    await host.handlers['turnSearch.start']({ sessionId: s.id, configId });
    const again = await finished(s.id, configId);
    expect(again.placements[0]).toMatchObject({ kind: 'turn', turnIndex: 3 });
    expect(probed(s.id)).toHaveLength(count);
    expect(host.repos.runs.history(workspaceId).filter((r) => r.sessionId === null)).toHaveLength(runs.length);

    // A new turn makes the result stale.
    await host.handlers['sessions.prompt']({ sessionId: s.id, content: text('edit f7.txt seven\nsay Turn 7 done.') });
    await ended(s.id, 7);
    expect((await host.handlers['turnSearch.get']({ sessionId: s.id, configId })).state).toBe('stale');

    // The copy stays for reuse until dispose removes it.
    expect(readdirSync(join(userData, 'turn-search-tmp'))).toHaveLength(1);
    expect(await worktrees()).toBe(3);
    await host.dispose();
    disposed = true;
    expect(readdirSync(join(userData, 'turn-search-tmp'))).toEqual([]);
    expect(await worktrees()).toBe(2);
  }, 240_000);

  it('names the user\'s own edit between turns', async () => {
    const configId = await makeRepo();
    const s = await session(['edit a.txt one\nsay One.', 'edit b.txt two\nsay Two.', 'edit c.txt three\nsay Three.'], (turn, live) => {
      if (turn === 3) writeFileSync(join(live.worktreePath, 'marker.txt'), 'broken by hand\n');
    });
    await host.handlers['checks.run']({ sessionId: s.id });
    await host.handlers['turnSearch.start']({ sessionId: s.id, configId });
    const v = await finished(s.id, configId);
    expect(v.points.map((p) => p.label)).toContain('Your edit before turn 3');
    expect(v.placements[0]).toMatchObject({ kind: 'user-edit', turnIndex: 2 });
    const card = await host.handlers['turnSearch.card']({ sessionId: s.id, configId, placement: 0 });
    expect(card).toMatchObject({ kind: 'user-edit', canUndo: false, prompt: '' });
  }, 240_000);

  it('takes the base result from Baseline instead of running the base again', async () => {
    const configId = await makeRepo();
    const s = await session(['edit marker.txt broken\nsay One.', 'edit b.txt two\nsay Two.']);
    await host.handlers['checks.run']({ sessionId: s.id });
    await host.handlers['baseline.run']({ sessionId: s.id, configIds: [], force: false });
    await waitFor(async () => (await host.handlers['baseline.get']({ sessionId: s.id })).checks.every((c) => c.state === 'idle' && c.base));
    await host.handlers['turnSearch.start']({ sessionId: s.id, configId });
    const v: TurnSearchView = await finished(s.id, configId);
    expect(v.placements[0]).toMatchObject({ kind: 'turn', turnIndex: 0 });
    expect(probed(s.id).some((e) => e.commit === s.baseCommit)).toBe(false);
  }, 240_000);

  it('cancel kills the run and removes the copy; continue reuses what was learned and finishes', async () => {
    const configId = await makeRepo();
    const s = await session(six(2));
    await host.handlers['checks.run']({ sessionId: s.id });
    process.env.ADE_TURN_TEST_SLOW = '1';
    const tmp = join(userData, 'turn-search-tmp');
    await host.handlers['turnSearch.start']({ sessionId: s.id, configId });
    await waitFor(() => readdirSync(tmp).some((d) => existsSync(join(tmp, d, 'started.txt'))));
    expect((await host.handlers['turnSearch.get']({ sessionId: s.id, configId })).state).toBe('running');
    await host.handlers['turnSearch.cancel']({ sessionId: s.id, configId });
    const stopped = await host.handlers['turnSearch.get']({ sessionId: s.id, configId });
    expect(stopped.state).toBe('cancelled');
    expect(host.repos.events.listOfTypes(s.id, ['turnsearch.finished'])).toHaveLength(0);
    expect(readdirSync(tmp)).toEqual([]);
    expect(await worktrees()).toBe(2);

    delete process.env.ADE_TURN_TEST_SLOW;
    const before = probed(s.id).length;
    await host.handlers['turnSearch.start']({ sessionId: s.id, configId });
    const v = await finished(s.id, configId);
    expect(v.state).toBe('finished');
    expect(v.placements[0]).toMatchObject({ kind: 'turn', turnIndex: 1 });
    // Nothing probed twice at the same commit.
    const commits = probed(s.id).map((e) => e.commit);
    expect(new Set(commits).size).toBe(commits.length);
    expect(commits.length).toBeGreaterThanOrEqual(before);
  }, 240_000);

  it('says the check passes at the last checkpoint when it does', async () => {
    const configId = await makeRepo();
    const s = await session(['edit a.txt one\nsay One.', 'edit b.txt two\nsay Two.']);
    await host.handlers['checks.run']({ sessionId: s.id });
    await host.handlers['turnSearch.start']({ sessionId: s.id, configId });
    const v = await finished(s.id, configId);
    expect(v.note).toBe('It passes at the last checkpoint. Run the check again.');
    expect(v.placements).toEqual([]);
  }, 240_000);
});
