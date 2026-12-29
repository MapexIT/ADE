import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Session } from '@ade/contracts';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import { afterEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import { removeTemp } from './cleanup.ts';

let root: string;
let repo: string;
let host: Host;
let workspaceId: string;
/**
 * Where setup counts its runs. In the repository's `.git`, because on Linux a spare's setup runs in the host sandbox:
 * its /tmp is private, so a file beside the repository would be written there and never seen here.
 */
const runsFile = () => join(repo, '.git', 'ade-test-runs.txt');

/** Setup writes a stamp into `node_modules` (ignored) and counts its runs, so a reused setup can be told apart. */
const SETUP_JS = `
const fs = require('fs');
fs.mkdirSync('node_modules', { recursive: true });
fs.writeFileSync('node_modules/stamp', process.cwd());
const runs = process.env.ADE_TEST_RUNS;
if (runs) fs.appendFileSync(runs, process.cwd() + '\\n');
`;

async function makeRepo() {
  root = mkdtempSync(join(tmpdir(), 'ade-warm-'));
  repo = join(root, 'repo');
  mkdirSync(join(repo, '.ade'), { recursive: true });
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  await git(['config', 'user.name', 'T'], { cwd: repo });
  await git(['config', 'user.email', 't@example.invalid'], { cwd: repo });
  writeFileSync(join(repo, '.gitignore'), 'node_modules/\n.env\n');
  writeFileSync(join(repo, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n');
  writeFileSync(join(repo, 'setup.js'), SETUP_JS);
  writeFileSync(join(repo, '.ade', 'workspace.yaml'), 'setup:\n  - node setup.js\ncopy:\n  - .env\n');
  writeFileSync(join(repo, 'README.md'), '# Demo\n');
  await git(['add', '-A'], { cwd: repo });
  await git(['commit', '-q', '-m', 'init'], { cwd: repo });
  writeFileSync(join(repo, '.env'), 'TOKEN=local\n');
  process.env.ADE_TEST_RUNS = runsFile();
  // The timer never fires in a test; a pass runs on a setting, a session change or `kick()`.
  host = createHost({ userData: join(root, 'userData'), node: { command: process.execPath, args: [] }, nodeEnv: {}, fakeAgentEntry: FAKE_AGENT_ENTRY, warmTickMs: 3_600_000 });
  workspaceId = (await host.handlers['workspace.open']({ path: repo })).id;
}

afterEach(async () => {
  delete process.env.ADE_TEST_RUNS;
  await host.dispose();
  removeTemp(root);
});

function waitFor<T>(check: () => T | undefined | null | false | Promise<T | undefined | null | false>, timeoutMs = 30_000): Promise<T> {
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

const warmView = () => host.warm.view(workspaceId);
const ready = async (n: number) => waitFor(async () => {
  const v = await warmView();
  return v.spares.filter((s) => s.state === 'ready').length === n && !v.spares.some((s) => s.state === 'preparing') && v;
});
const runs = () => (existsSync(runsFile()) ? readFileSync(runsFile(), 'utf8').trim().split('\n').filter(Boolean) : []);
const text = (t: string) => [{ type: 'text' as const, text: t }];
const notices = (id: string) => host.repos.events.listOfTypes(id, ['notice']).map((e) => (e.type === 'notice' ? e.text : ''));

async function session(title: string): Promise<Session & { worktreePath: string }> {
  const s = await host.sessions.create({ workspaceId, agentId: 'fake', prompt: text('say ready'), permissionProfile: 'ask', title });
  await waitFor(() => host.repos.sessions.require(s.id).state === 'ready' && host.repos.turns.list(s.id).length > 0);
  return host.repos.sessions.require(s.id) as Session & { worktreePath: string };
}

describe('CN-14 warm worktrees', () => {
  it('is off by default: no spare is made and a session starts as before', async () => {
    await makeRepo();
    host.warm.kick();
    const v = await warmView();
    expect(v).toMatchObject({ count: 0, available: true, spares: [] });
    const s = await session('Plain');
    expect(notices(s.id).some((n) => n.includes('warm worktree'))).toBe(false);
    expect(runs()).toHaveLength(1);
  });

  it('makes a spare with setup but without the copy list, and a session takes it with setup reused', async () => {
    await makeRepo();
    await host.handlers['worktrees.warm.set']({ workspaceId, count: 1 });
    const v = await ready(1);
    const spare = v.spares[0]!;
    expect(spare).toMatchObject({ stale: false, stateText: 'Setup matches the checkout' });
    expect(spare.bytes).toBeGreaterThan(0);
    expect(existsSync(join(spare.path, 'node_modules', 'stamp'))).toBe(true);
    // `.env` is never kept in a spare.
    expect(existsSync(join(spare.path, '.env'))).toBe(false);
    // The Worktrees page carries it, and it is no session.
    const page = await host.handlers['worktrees.view']({ workspaceId, terminals: [] });
    expect(page.warm?.spares).toHaveLength(1);
    expect(page.rows.some((r) => r.path === spare.path)).toBe(false);
    expect(page.leftovers.some((l) => l.path === spare.path)).toBe(false);
    expect(host.repos.sessions.list(workspaceId)).toHaveLength(0);

    const s = await session('Warm start');
    expect(notices(s.id)).toContain('Started from a warm worktree, setup reused.');
    // The setup ran once, in the spare; its result moved with it.
    expect(runs()).toHaveLength(1);
    expect(readFileSync(join(s.worktreePath, 'node_modules', 'stamp'), 'utf8')).toBe(spare.path);
    expect(readFileSync(join(s.worktreePath, '.env'), 'utf8')).toBe('TOKEN=local\n');
    expect(existsSync(spare.path)).toBe(false);
    expect((await git(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: s.worktreePath })).trim()).toBe(s.branch);
    expect((await git(['rev-parse', 'HEAD'], { cwd: s.worktreePath })).trim()).toBe(s.baseCommit);
    // The used spare is replaced once nothing is starting or working.
    await ready(1);
  });

  it('reruns the setup and says why when the lockfile changed since the spare was made', async () => {
    await makeRepo();
    await host.handlers['worktrees.warm.set']({ workspaceId, count: 1 });
    await ready(1);
    writeFileSync(join(repo, 'pnpm-lock.yaml'), 'lockfileVersion: 9\npackages: {}\n');
    await git(['commit', '-q', '-am', 'lock'], { cwd: repo });
    const v = await warmView();
    expect(v.spares[0]).toMatchObject({ stale: true, stateText: 'Setup out of date: the lockfile changed (pnpm-lock.yaml)' });
    const s = await session('After lock change');
    expect(notices(s.id)).toContain('Started from a warm worktree; setup rerun because the lockfile changed (pnpm-lock.yaml).');
    expect(runs()).toHaveLength(2);
    expect(readFileSync(join(s.worktreePath, 'pnpm-lock.yaml'), 'utf8')).toContain('packages');
  });

  it('rebuilds a spare that no longer matches while ADE is idle', async () => {
    await makeRepo();
    await host.handlers['worktrees.warm.set']({ workspaceId, count: 1 });
    const first = (await ready(1)).spares[0]!;
    writeFileSync(join(repo, '.ade', 'workspace.yaml'), 'setup:\n  - node setup.js\n  - node -e "1"\ncopy:\n  - .env\n');
    host.warm.kick();
    const next = await waitFor(async () => {
      const v = await warmView();
      const s = v.spares.find((x) => x.state === 'ready');
      return s && s.id !== first.id && s;
    });
    expect(next.stale).toBe(false);
    expect(existsSync(first.path)).toBe(false);
  });

  it('waits on battery and says so; makes the spare on mains power', async () => {
    await makeRepo();
    host.warm.setOnBattery(true);
    await host.handlers['worktrees.warm.set']({ workspaceId, count: 2 });
    const v = await warmView();
    expect(v.spares).toHaveLength(0);
    expect(v.note).toMatch(/battery/);
    host.warm.setOnBattery(false);
    await ready(2);
  });

  it('lends a spare to a check as a detached worktree, and Remove and a lower number delete spares', async () => {
    await makeRepo();
    await host.handlers['worktrees.warm.set']({ workspaceId, count: 2 });
    const v = await ready(2);
    const head = (await git(['rev-parse', 'HEAD'], { cwd: repo })).trim();
    const target = join(root, 'check-copy');
    // Stop refilling while the test looks at what is left.
    host.warm.setOnBattery(true);
    const lent = await host.warm.borrow(workspaceId, head, target);
    expect(lent).toEqual({ reused: true, change: null });
    expect(existsSync(join(target, 'node_modules', 'stamp'))).toBe(true);
    expect((await git(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: target })).trim()).toBe('HEAD');
    const left = (await warmView()).spares;
    expect(left).toHaveLength(1);
    await host.handlers['worktrees.warm.remove']({ workspaceId, id: left[0]!.id });
    expect(existsSync(left[0]!.path)).toBe(false);
    expect((await warmView()).spares).toHaveLength(0);
    expect(v.spares.map((s) => s.id)).toContain(left[0]!.id);
    // With none ready, a borrow says so and the caller makes its own worktree.
    expect(await host.warm.borrow(workspaceId, head, join(root, 'other'))).toBeNull();
    host.warm.setOnBattery(false);
    await ready(2);
    await host.handlers['worktrees.warm.set']({ workspaceId, count: 0 });
    expect((await warmView()).spares).toHaveLength(0);
    const audit = host.repos.audit.exportAll(workspaceId).map((a) => a.action);
    expect(audit).toEqual(expect.arrayContaining(['worktrees.warm.set', 'worktrees.warm.remove', 'worktrees.warm.claimed']));
  });

  it('keeps spares across a restart and removes a half-made one', async () => {
    await makeRepo();
    await host.handlers['worktrees.warm.set']({ workspaceId, count: 1 });
    const spare = (await ready(1)).spares[0]!;
    host.warm.setOnBattery(true);
    const half = join(host.warm.folder, 'ws-halfmade');
    mkdirSync(half, { recursive: true });
    await host.dispose();
    host = createHost({ userData: join(root, 'userData'), node: { command: process.execPath, args: [] }, nodeEnv: {}, fakeAgentEntry: FAKE_AGENT_ENTRY, warmTickMs: 3_600_000 });
    host.warm.setOnBattery(true);
    await waitFor(() => !existsSync(half));
    const v = await warmView();
    expect(v.spares.map((s) => s.id)).toEqual([spare.id]);
  });
});
