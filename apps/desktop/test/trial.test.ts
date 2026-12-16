import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TRIAL_STOP_FIRST, type Session } from '@ade/contracts';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import { removeTemp } from './cleanup.ts';

let root: string;
let repo: string;
let userData: string;
let host: Host;
let workspaceId: string;

const newHost = () => createHost({ userData, node: { command: process.execPath, args: [] }, nodeEnv: {}, fakeAgentEntry: FAKE_AGENT_ENTRY });

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ade-trial-host-'));
  repo = join(root, 'repo');
  userData = join(root, 'userData');
  mkdirSync(repo);
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  await git(['config', 'user.name', 'T'], { cwd: repo });
  await git(['config', 'user.email', 't@example.invalid'], { cwd: repo });
  await git(['config', 'core.autocrlf', 'false'], { cwd: repo });
  writeFileSync(join(repo, 'app.txt'), 'app v1\n');
  writeFileSync(join(repo, 'other.txt'), 'other\n');
  await git(['add', '-A'], { cwd: repo });
  await git(['commit', '-q', '-m', 'init'], { cwd: repo });
  host = newHost();
  workspaceId = (await host.handlers['workspace.open']({ path: repo })).id;
});

afterEach(async () => {
  await host.dispose();
  removeTemp(root);
}, 60_000);

function waitFor<T>(check: () => T | undefined | null | false, timeoutMs = 30_000): Promise<T> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      const v = check();
      if (v) return resolve(v);
      if (Date.now() - started > timeoutMs) return reject(new Error('timed out waiting'));
      setTimeout(tick, 25);
    };
    tick();
  });
}

const text = (t: string) => [{ type: 'text' as const, text: t }];
const read = (dir: string, p: string) => (existsSync(join(dir, p)) ? readFileSync(join(dir, p), 'utf8') : null);
const endedTurns = (id: string) => host.repos.turns.list(id).filter((t) => t.endedAt).length;

/** A ready session whose first turn edits app.txt. */
async function session(prompt = 'edit app.txt app v2 from the session'): Promise<Session & { worktreePath: string }> {
  const s = await host.sessions.create({ workspaceId, agentId: 'fake', prompt: text(prompt), permissionProfile: 'ask', title: 'Tryout' });
  await waitFor(() => host.repos.sessions.require(s.id).state === 'ready' && endedTurns(s.id) === 1);
  return host.repos.sessions.require(s.id) as Session & { worktreePath: string };
}

async function invariants() {
  return {
    head: (await git(['rev-parse', 'HEAD'], { cwd: repo })).trim(),
    branch: (await git(['symbolic-ref', 'HEAD'], { cwd: repo })).trim(),
    stage: await git(['ls-files', '--stage'], { cwd: repo }),
    index: createHash('sha256').update(readFileSync(join(repo, '.git', 'index'))).digest('hex'),
    commits: (await git(['rev-list', '--count', '--branches'], { cwd: repo })).trim(),
  };
}

const view = () => host.handlers['trial.get']({ workspaceId });
const events = (id: string) => host.repos.events.list(id).filter((e) => e.type.startsWith('trial.'));

// Many Git snapshots per test: slower than the default 20 s when other suites load the machine.
describe('RV-26 Try in checkout', { timeout: 60_000 }, () => {
  it("keeps the user's ignored files when the tried session stopped ignoring them", async () => {
    writeFileSync(join(repo, '.gitignore'), '.env\n');
    await git(['add', '-A'], { cwd: repo });
    await git(['commit', '-q', '-m', 'ignore'], { cwd: repo });
    writeFileSync(join(repo, '.env'), 'KEY=value\n');
    const s = await session('edit .gitignore nothing');
    await host.handlers['trial.start']({ sessionId: s.id, turnIndex: null });
    expect(read(repo, '.gitignore')).toBe('nothing');
    await host.handlers['trial.stop']({ workspaceId, choice: null });
    expect(read(repo, '.env')).toBe('KEY=value\n');
    expect(read(repo, '.gitignore')).toBe('.env\n');
    expect((await view()).trial).toBeNull();
  });

  it('writes the latest state as working-tree changes only, guards the session, and Stop restores exactly', async () => {
    const s = await session();
    writeFileSync(join(repo, 'scratch.txt'), 'my untracked notes\n');
    const before = await invariants();
    expect(await host.handlers['trial.offer']({ sessionId: s.id, turnIndex: null })).toEqual({ reason: null });
    const pre = await host.handlers['trial.preflight']({ sessionId: s.id, turnIndex: null });
    expect(pre).toMatchObject({ turnNumber: 1, files: [{ path: 'app.txt', change: 'modified' }], conflicts: [], blocked: null });

    const started = await host.handlers['trial.start']({ sessionId: s.id, turnIndex: null });
    expect(started.trial).toMatchObject({ sessionId: s.id, turnNumber: 1, newerTurn: null, leftOver: false });
    expect(read(repo, 'app.txt')).toBe('app v2 from the session');
    expect(await invariants()).toEqual(before);
    expect(events(s.id).map((e) => e.type)).toEqual(['trial.started']);
    expect(host.repos.audit.forSession(s.id, 'trial.started')).toHaveLength(1);

    // Land, Discard and Undo turn wait for Stop; another trial and a session in the checkout are refused.
    await expect(host.handlers['sessions.land']({ sessionId: s.id, mode: 'apply', files: ['app.txt'] })).rejects.toThrow(TRIAL_STOP_FIRST);
    await expect(host.handlers['sessions.discard']({ sessionId: s.id })).rejects.toThrow(TRIAL_STOP_FIRST);
    await expect(host.handlers['sessions.undoTurn']({ sessionId: s.id, turnIndex: 0 })).rejects.toThrow(TRIAL_STOP_FIRST);
    // Close is refused before it touches anything: queued messages and the agent stay.
    host.repos.queue.push(s.id, [{ type: 'text', text: 'queued while trying' }]);
    await expect(host.handlers['sessions.close']({ sessionId: s.id })).rejects.toThrow(TRIAL_STOP_FIRST);
    expect(host.repos.queue.list(s.id)).toHaveLength(1);
    host.repos.queue.remove(s.id, host.repos.queue.list(s.id)[0]!.id);
    expect((await host.handlers['trial.offer']({ sessionId: s.id, turnIndex: 0 })).reason).toMatch(/already shows this session/);
    // A trial is not a landing.
    expect(host.repos.audit.forSession(s.id, 'session.land.apply')).toHaveLength(0);
    expect(host.repos.sessions.require(s.id).state).toBe('ready');

    const stopped = await host.handlers['trial.stop']({ workspaceId, choice: null });
    expect(stopped).toMatchObject({ stopped: true, outcome: 'restored', edited: [] });
    expect(read(repo, 'app.txt')).toBe('app v1\n');
    expect(read(repo, 'scratch.txt')).toBe('my untracked notes\n');
    expect(await invariants()).toEqual(before);
    expect((await view()).trial).toBeNull();
    expect(events(s.id).map((e) => e.type)).toEqual(['trial.started', 'trial.stopped']);
    expect(await git(['for-each-ref', 'refs/ade/trials/'], { cwd: repo })).toBe('');
  });

  it('refuses a trial that conflicts with uncommitted changes and writes nothing', async () => {
    const s = await session();
    writeFileSync(join(repo, 'app.txt'), 'my own work\n');
    const pre = await host.handlers['trial.preflight']({ sessionId: s.id, turnIndex: null });
    expect(pre.conflicts).toEqual([{ path: 'app.txt', reason: 'Your checkout has uncommitted changes in this file.' }]);
    await expect(host.handlers['trial.start']({ sessionId: s.id, turnIndex: null })).rejects.toThrow("1 file conflicts with your checkout's own changes: app.txt. Nothing was written.");
    expect(read(repo, 'app.txt')).toBe('my own work\n');
    expect((await view()).trial).toBeNull();
  });

  it('offers Update to the newer turn, and updates only on the press', async () => {
    const s = await session();
    await host.handlers['trial.start']({ sessionId: s.id, turnIndex: 0 });
    await host.handlers['sessions.prompt']({ sessionId: s.id, content: text('edit app.txt app v3 from turn two') });
    await waitFor(() => endedTurns(s.id) === 2 && host.repos.sessions.require(s.id).state === 'ready');
    expect(read(repo, 'app.txt')).toBe('app v2 from the session'); // no agent event writes to the checkout
    expect((await view()).trial?.newerTurn).toBe(2);
    const updated = await host.handlers['trial.update']({ workspaceId });
    expect(updated.trial).toMatchObject({ turnNumber: 2, newerTurn: null });
    expect(read(repo, 'app.txt')).toBe('app v3 from turn two');
    expect(events(s.id).map((e) => e.type)).toEqual(['trial.started', 'trial.updated']);
    await host.handlers['trial.stop']({ workspaceId, choice: null });
    expect(read(repo, 'app.txt')).toBe('app v1\n');
  });

  it('lists edits made in the checkout on Stop and keeps them in the session', async () => {
    const s = await session();
    await host.handlers['trial.start']({ sessionId: s.id, turnIndex: null });
    writeFileSync(join(repo, 'other.txt'), 'other, edited during the trial\n');
    const asked = await host.handlers['trial.stop']({ workspaceId, choice: null });
    expect(asked).toMatchObject({ stopped: false, outcome: null, edited: [{ path: 'other.txt', change: 'modified' }] });
    expect(read(repo, 'app.txt')).toBe('app v2 from the session'); // nothing changed yet
    const done = await host.handlers['trial.stop']({ workspaceId, choice: 'keep-in-session' });
    expect(done).toMatchObject({ stopped: true, outcome: 'kept-in-session' });
    expect(read(repo, 'other.txt')).toBe('other\n');
    expect(read(repo, 'app.txt')).toBe('app v1\n');
    expect(read(s.worktreePath, 'other.txt')).toBe('other, edited during the trial\n');
    expect(host.repos.audit.forSession(s.id, 'user.edit').map((e) => e.detail.path)).toEqual(['other.txt']);
    const last = events(s.id).at(-1);
    expect(last).toMatchObject({ type: 'trial.stopped', outcome: 'kept-in-session', keptFiles: ['other.txt'] });
  });

  it('keeps edits in the checkout, or throws them away, as chosen', async () => {
    const s = await session();
    await host.handlers['trial.start']({ sessionId: s.id, turnIndex: null });
    writeFileSync(join(repo, 'mine.txt'), 'a new file made during the trial\n');
    await host.handlers['trial.stop']({ workspaceId, choice: 'keep-in-checkout' });
    expect(read(repo, 'mine.txt')).toBe('a new file made during the trial\n');
    expect(read(repo, 'app.txt')).toBe('app v1\n');
    expect(read(s.worktreePath, 'mine.txt')).toBeNull();

    await host.handlers['trial.start']({ sessionId: s.id, turnIndex: null });
    writeFileSync(join(repo, 'app.txt'), 'app v2 from the session\nand my line\n');
    const listed = await host.handlers['trial.stop']({ workspaceId, choice: null });
    const thrown = await host.handlers['trial.stop']({ workspaceId, choice: 'throw-away', seen: listed.seen });
    expect(thrown).toMatchObject({ stopped: true, outcome: 'thrown-away', edited: [{ path: 'app.txt', change: 'modified' }] });
    expect(read(repo, 'app.txt')).toBe('app v1\n');
    expect(read(repo, 'mine.txt')).toBe('a new file made during the trial\n');
  });

  it('throws away only the edits the user saw, and refuses when a file changed after the list was made', async () => {
    const s = await session();
    await host.handlers['trial.start']({ sessionId: s.id, turnIndex: null });
    writeFileSync(join(repo, 'other.txt'), 'other, edited during the trial\n');
    const listed = await host.handlers['trial.stop']({ workspaceId, choice: null });
    expect(listed).toMatchObject({ stopped: false, edited: [{ path: 'other.txt', change: 'modified' }], refused: null });
    expect(listed.seen).toEqual([{ path: 'other.txt', hash: expect.stringMatching(/^100644:[0-9a-f]{40,64}$/) }]);

    // After the list: a new file, and the listed file edited again. Neither was shown, so nothing is thrown away.
    writeFileSync(join(repo, 'late.txt'), 'made after the list\n');
    writeFileSync(join(repo, 'other.txt'), 'other, edited again after the list\n');
    const refused = await host.handlers['trial.stop']({ workspaceId, choice: 'throw-away', seen: listed.seen });
    expect(refused).toMatchObject({ stopped: false, outcome: null, edited: [{ path: 'late.txt', change: 'added' }, { path: 'other.txt', change: 'modified' }] });
    expect(refused.refused).toMatch(/^2 files changed \(late\.txt, other\.txt\) after the list was made, so nothing was thrown away/);
    expect(read(repo, 'late.txt')).toBe('made after the list\n');
    expect(read(repo, 'other.txt')).toBe('other, edited again after the list\n');
    expect(read(repo, 'app.txt')).toBe('app v2 from the session');
    expect((await view()).trial).not.toBeNull();
    expect(events(s.id).map((e) => e.type)).toEqual(['trial.started']);

    // Confirmed again with the fresh list: thrown away.
    const thrown = await host.handlers['trial.stop']({ workspaceId, choice: 'throw-away', seen: refused.seen });
    expect(thrown).toMatchObject({ stopped: true, outcome: 'thrown-away' });
    expect(read(repo, 'late.txt')).toBeNull();
    expect(read(repo, 'other.txt')).toBe('other\n');
    expect(read(repo, 'app.txt')).toBe('app v1\n');
    expect((await view()).trial).toBeNull();
  });

  it('accepts Throw away only with the list that was shown (zod)', async () => {
    const { TrialInputs } = await import('@ade/contracts');
    expect(TrialInputs.stop.safeParse({ workspaceId, choice: 'throw-away' }).success).toBe(false);
    expect(TrialInputs.stop.safeParse({ workspaceId, choice: 'throw-away', seen: [{ path: 'a.txt', hash: '' }] }).success).toBe(false);
    expect(TrialInputs.stop.safeParse({ workspaceId, choice: 'throw-away', seen: [{ path: 'a.txt', hash: '100644:abc' }] }).success).toBe(true);
    expect(TrialInputs.stop.safeParse({ workspaceId, choice: null }).success).toBe(true);
  });

  it('shows a trial left by an earlier run, and Stop puts the checkout back', async () => {
    const s = await session();
    await host.handlers['trial.start']({ sessionId: s.id, turnIndex: null });
    await host.dispose();
    host = newHost();
    const left = (await view()).trial;
    expect(left).toMatchObject({ sessionId: s.id, leftOver: true });
    expect(read(repo, 'app.txt')).toBe('app v2 from the session');
    await host.handlers['trial.stop']({ workspaceId, choice: null });
    expect(read(repo, 'app.txt')).toBe('app v1\n');
    expect((await view()).trial).toBeNull();
  });
});
