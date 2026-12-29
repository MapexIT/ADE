import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Session } from '@ade/contracts';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import type { ProbePort, ProbeProcess } from '@ade/session-core';
import { afterEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import type { SystemProbe } from '../src/host/system-probe.ts';
import { measureFolder } from '../src/host/worktrees.ts';
import { removeTemp } from './cleanup.ts';

let root: string;
let repo: string;
let userData: string;
let host: Host;
let workspaceId: string;
let disposed: boolean;

/** The fake system: tests set what it lists. */
const system: { processes: ProbeProcess[]; ports: ProbePort[] } = { processes: [], ports: [] };
const probe: SystemProbe = {
  processes: async () => ({ ok: true, items: system.processes, ms: 1 }),
  listeningPorts: async () => ({ ok: true, items: system.ports, ms: 1 }),
};

async function makeRepo(files: Record<string, string> = {}) {
  root = mkdtempSync(join(tmpdir(), 'ade-wt-'));
  repo = join(root, 'repo');
  userData = join(root, 'userData');
  mkdirSync(repo);
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  await git(['config', 'user.name', 'T'], { cwd: repo });
  await git(['config', 'user.email', 't@example.invalid'], { cwd: repo });
  writeFileSync(join(repo, '.gitignore'), 'node_modules/\ndist/\n.env\n');
  writeFileSync(join(repo, 'README.md'), '# Demo\n');
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(repo, path, '..'), { recursive: true });
    writeFileSync(join(repo, path), content);
  }
  await git(['add', '-A'], { cwd: repo });
  await git(['commit', '-q', '-m', 'init'], { cwd: repo });
  system.processes = [];
  system.ports = [];
  host = createHost({ userData, node: { command: process.execPath, args: [] }, nodeEnv: {}, fakeAgentEntry: FAKE_AGENT_ENTRY, systemProbe: probe });
  disposed = false;
  workspaceId = (await host.handlers['workspace.open']({ path: repo })).id;
}

afterEach(async () => {
  if (!disposed) await host.dispose();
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

const text = (t: string) => [{ type: 'text' as const, text: t }];
const idle = (id: string) => () => host.repos.sessions.require(id).state === 'ready' && host.repos.turns.list(id).every((t) => t.endedAt) && host.repos.turns.list(id).length > 0;

async function session(title: string, prompt = 'say ready'): Promise<Session & { worktreePath: string }> {
  const s = await host.sessions.create({ workspaceId, agentId: 'fake', prompt: text(prompt), permissionProfile: 'ask', title });
  await waitFor(idle(s.id));
  return host.repos.sessions.require(s.id) as Session & { worktreePath: string };
}

const view = () => host.handlers['worktrees.view']({ workspaceId, terminals: [] });

function fill(dir: string, files: number, bytes: number) {
  mkdirSync(dir, { recursive: true });
  for (let i = 0; i < files; i++) writeFileSync(join(dir, `f${i}.bin`), Buffer.alloc(bytes, 1));
}

describe('worktrees: measure and view', () => {
  it('measures a worktree with hard links counted once and ignored folders as rebuildable', async () => {
    await makeRepo();
    const s = await session('Measure me');
    fill(join(s.worktreePath, 'node_modules', 'pkg'), 4, 1000);
    writeFileSync(join(s.worktreePath, 'work.txt'), Buffer.alloc(500, 2));
    linkSync(join(s.worktreePath, 'work.txt'), join(s.worktreePath, 'work-link.txt'));
    writeFileSync(join(s.worktreePath, '.env'), 'SECRET=1');

    const size = await measureFolder(s.worktreePath, ['node_modules/', '.env']);
    expect(size.rebuildable).toBe(4000);
    expect(size.folders).toEqual([{ path: 'node_modules', bytes: 4000 }]);
    // README + .gitignore + work.txt once + .env: the loose ignored file is work, not rebuildable.
    const bytes = (p: string) => statSync(join(s.worktreePath, p)).size;
    expect(size.work).toBe(bytes('README.md') + bytes('.gitignore') + 500 + bytes('.env'));

    await host.handlers['worktrees.measure']({ workspaceId, paths: [s.worktreePath] });
    const row = await waitFor(async () => (await view()).rows.find((r) => r.sessionId === s.id && r.size));
    expect(row.size).toMatchObject({ rebuildable: 4000, unavailable: false });
    expect(row.size!.folders[0]).toEqual({ path: 'node_modules', bytes: 4000 });
  });

  it('lists the checkout first, then sessions, with the verdict in words', async () => {
    await makeRepo();
    const clean = await session('Clean');
    const dirty = await session('Dirty', 'edit feature.txt hello');
    const v = await view();
    expect(v.rows[0]).toMatchObject({ sessionId: null, title: 'Your checkout', canSlim: false });
    expect(v.rows.find((r) => r.sessionId === clean.id)!.verdict.kind).toBe('nothing');
    const d = v.rows.find((r) => r.sessionId === dirty.id)!;
    expect(d.verdict).toMatchObject({ kind: 'only-here', untracked: 1, files: ['feature.txt'] });
    expect(v.freeBytes).toBeGreaterThan(0);
    expect(v.processesAvailable).toBe(true);
  });

  it('attributes processes, shows their ports and the port that answers from another worktree', async () => {
    await makeRepo();
    const a = await session('Fix login');
    const b = await session('Add export', 'cmd curl http://localhost:3000/health\ncmd curl http://127.0.0.1:3000');
    const started = Date.now() - 60 * 60_000;
    system.processes = [
      { pid: 4242, parentPid: 1, name: 'node', exe: null, commandLine: `node ${join(a.worktreePath, 'node_modules', 'vite', 'bin', 'vite.js')} --token=ghp_abcdefghijklmnopqrstuvwxyz0123456789`, cwd: null, memoryBytes: 1024, startedAt: started },
    ];
    system.ports = [{ port: 3000, pid: 4242, address: '127.0.0.1:3000' }];
    const v = await view();
    const rowA = v.rows.find((r) => r.sessionId === a.id)!;
    expect(rowA.processes).toHaveLength(1);
    expect(rowA.processes[0]).toMatchObject({ pid: 4242, reason: 'runs-from-folder', isAgent: false });
    expect(rowA.processes[0]!.commandLine).not.toContain('ghp_');
    expect(rowA.ports).toEqual([3000]);
    expect(rowA.canSlim).toBe(false);
    expect(v.ports[0]).toMatchObject({ port: 3000, ownerTitle: 'Fix login', calledBy: [{ sessionId: b.id, title: 'Add export', count: 2 }] });
    expect(v.attention.join(' ')).toContain('Port 3000 answers from another worktree');

    // A process outside the worktrees that a session called is listed on its own.
    system.processes = [{ pid: 77, parentPid: 1, name: 'python', exe: null, commandLine: 'python -m http.server 3000', cwd: null, memoryBytes: null, startedAt: started }];
    system.ports = [{ port: 3000, pid: 77, address: '0.0.0.0:3000' }];
    const v2 = await view();
    expect(v2.ports).toEqual([]);
    expect(v2.strayPorts[0]).toMatchObject({ port: 3000, ownerTitle: null, calledBy: [{ title: 'Add export', count: 2 }] });
  });
});

describe('worktrees: actions', () => {
  it('slims only the previewed folders, keeps loose ignored files, and refuses a folder no longer ignored', async () => {
    await makeRepo();
    const s = await session('Slim me');
    fill(join(s.worktreePath, 'node_modules', 'a'), 3, 600 * 1024);
    fill(join(s.worktreePath, 'dist'), 2, 600 * 1024);
    writeFileSync(join(s.worktreePath, '.env'), 'KEEP=1');
    const [preview] = await host.handlers['worktrees.slimPreview']({ workspaceId, sessionIds: [s.id], terminals: [] });
    expect(preview!.folders.map((f) => f.path)).toEqual(['node_modules', 'dist']);

    // dist stops being ignored before the press: it is kept.
    writeFileSync(join(s.worktreePath, '.gitignore'), 'node_modules/\n.env\n');
    const res = await host.handlers['worktrees.slim']({ workspaceId, terminals: [], items: [{ sessionId: s.id, folders: ['node_modules', 'dist'] }] });
    expect(res.refused).toEqual(['Slim me: dist is no longer an ignored folder, so it was kept.']);
    expect(res.freedBytes).toBe(3 * 600 * 1024);
    expect(existsSync(join(s.worktreePath, 'node_modules'))).toBe(false);
    expect(existsSync(join(s.worktreePath, 'dist'))).toBe(true);
    expect(readFileSync(join(s.worktreePath, '.env'), 'utf8')).toBe('KEEP=1');
    expect(readFileSync(join(s.worktreePath, 'README.md'), 'utf8')).toMatch(/^# Demo\r?\n$/);
    expect(host.repos.audit.forSession(s.id, 'worktree.slim')).toHaveLength(1);
    expect(host.repos.events.listOfTypes(s.id, ['notice']).some((e) => e.type === 'notice' && e.text.startsWith('You slimmed this worktree: 1.8 MB freed.'))).toBe(true);
    expect((await view()).rows.find((r) => r.sessionId === s.id)!.needsSetup).toBe(true);
  });

  it('runs the workspace setup before the next prompt of a slimmed session, without overwriting copied files', async () => {
    await makeRepo({
      '.ade/workspace.yaml': `setup:\n  - ["${process.execPath.replace(/\\/g, '/')}", "-e", "require('fs').appendFileSync('setup-ran.txt','x')"]\ncopy:\n  - local.txt\n`,
    });
    writeFileSync(join(repo, 'local.txt'), 'from checkout');
    const s = await session('Setup again');
    expect(readFileSync(join(s.worktreePath, 'setup-ran.txt'), 'utf8')).toBe('x');
    writeFileSync(join(s.worktreePath, 'local.txt'), 'edited in worktree');
    fill(join(s.worktreePath, 'node_modules'), 2, 600 * 1024);
    await host.handlers['worktrees.slimPreview']({ workspaceId, sessionIds: [s.id], terminals: [] });
    await host.handlers['worktrees.slim']({ workspaceId, terminals: [], items: [{ sessionId: s.id, folders: ['node_modules'] }] });

    await host.handlers['sessions.prompt']({ sessionId: s.id, content: text('say again'), origin: 'composer' });
    await waitFor(() => host.repos.turns.list(s.id).length === 2 && idle(s.id)());
    expect(readFileSync(join(s.worktreePath, 'setup-ran.txt'), 'utf8')).toBe('xx');
    expect(readFileSync(join(s.worktreePath, 'local.txt'), 'utf8')).toBe('edited in worktree');
    expect(host.worktrees.needsSetup(s.id)).toBe(false);
    // Setup ran before the turn started.
    const events = host.repos.events.list(s.id);
    const setupAt = events.findIndex((e) => e.type === 'notice' && e.text.startsWith('Setup: '));
    const lastSetup = events.map((e, i) => (e.type === 'notice' && e.text.startsWith('Setup: ') ? i : -1)).filter((i) => i >= 0).at(-1)!;
    const secondTurn = events.findIndex((e) => e.type === 'turn.started' && e.index === 1);
    expect(setupAt).toBeGreaterThanOrEqual(0);
    expect(lastSetup).toBeLessThan(secondTurn);
  });

  it('removes a landed session’s worktree and keeps its history', async () => {
    await makeRepo();
    const s = await session('Landed', 'edit feature.txt hello');
    await host.handlers['sessions.land']({ sessionId: s.id, mode: 'apply', files: ['feature.txt'] });
    const before = host.repos.events.list(s.id).length;
    const row = (await view()).rows.find((r) => r.sessionId === s.id)!;
    expect(row.landedAt).not.toBeNull();
    expect(row.verdict.kind).toBe('nothing');
    await host.handlers['worktrees.remove']({ workspaceId, sessionId: s.id, terminals: [] });
    expect(existsSync(s.worktreePath)).toBe(false);
    expect(host.repos.events.list(s.id).length).toBe(before + 1);
    expect(host.repos.sessions.get(s.id)?.state).toBe('landed');
    expect(host.repos.audit.forSession(s.id, 'worktree.remove')).toHaveLength(1);
    expect((await view()).rows.some((r) => r.sessionId === s.id)).toBe(false);
  });

  it('keeps the branch of a session landed as a commit when its worktree is removed', async () => {
    await makeRepo();
    const s = await session('Committed', 'edit feature.txt hello');
    await host.handlers['sessions.land']({ sessionId: s.id, mode: 'commit', files: ['feature.txt'], message: 'Add feature' });
    const branch = host.repos.sessions.require(s.id).branch!;
    const tip = (await git(['rev-parse', `refs/heads/${branch}`], { cwd: repo })).trim();
    const row = (await view()).rows.find((r) => r.sessionId === s.id)!;
    expect(row.verdict).toMatchObject({ kind: 'elsewhere', where: `on branch ${branch}` });
    await host.handlers['worktrees.remove']({ workspaceId, sessionId: s.id, terminals: [] });
    expect(existsSync(s.worktreePath)).toBe(false);
    expect((await git(['rev-parse', `refs/heads/${branch}`], { cwd: repo })).trim()).toBe(tip);
  });

  it('deletes the empty branch of a landed session with its worktree', async () => {
    await makeRepo();
    const s = await session('Applied', 'edit feature.txt hello');
    await host.handlers['sessions.land']({ sessionId: s.id, mode: 'apply', files: ['feature.txt'] });
    const branch = host.repos.sessions.require(s.id).branch!;
    await host.handlers['worktrees.remove']({ workspaceId, sessionId: s.id, terminals: [] });
    expect(await git(['branch', '--list', branch], { cwd: repo })).toBe('');
  });

  it('refuses to stop a pid whose start time differs, and never stops the agent', async () => {
    await makeRepo();
    const s = await session('Stop');
    const killed: number[] = [];
    (host.worktrees as unknown as { deps: { kill: (pid: number) => Promise<void> } }).deps.kill = async (pid) => void killed.push(pid);
    system.processes = [{ pid: 5151, parentPid: 1, name: 'node', exe: join(s.worktreePath, 'tool.exe'), commandLine: null, cwd: null, memoryBytes: null, startedAt: 1000 }];
    const wrong = await host.handlers['worktrees.stopProcess']({ workspaceId, path: s.worktreePath, processes: [{ pid: 5151, startedAt: 999 }], terminals: [] });
    expect(wrong.stopped).toEqual([]);
    expect(wrong.refused[0]).toContain('its number now belongs to another process');
    const right = await host.handlers['worktrees.stopProcess']({ workspaceId, path: s.worktreePath, processes: [{ pid: 5151, startedAt: 1000 }], terminals: [] });
    expect(right.stopped).toEqual([5151]);
    expect(killed).toEqual([5151]);
    expect(host.repos.audit.forSession(s.id, 'process.stop')).toHaveLength(1);

    const agent = host.sessions.agentPids(s.id).agent;
    expect(agent).not.toBeNull();
    system.processes = [{ pid: agent!, parentPid: process.pid, name: 'node', exe: null, commandLine: 'fake agent', cwd: null, memoryBytes: null, startedAt: 2000 }];
    const v = await view();
    expect(v.rows.find((r) => r.sessionId === s.id)!.processes[0]).toMatchObject({ pid: agent, isAgent: true, reason: 'started-by-ade' });
    // The idle agent does not stop a slim.
    expect(v.rows.find((r) => r.sessionId === s.id)!.canSlim).toBe(true);
    const res = await host.handlers['worktrees.stopProcess']({ workspaceId, path: s.worktreePath, processes: [{ pid: agent!, startedAt: 2000 }], terminals: [] });
    expect(res.refused[0]).toContain('end the session instead');
  });

  it('finds what was left behind and prunes stale Git records', async () => {
    await makeRepo();
    const s = await session('Owner');
    const wsFolder = join(s.worktreePath, '..');
    fill(join(wsFolder, 'orphan'), 1, 10);
    // A Git worktree whose folder was deleted by hand.
    const gone = join(root, 'gone-worktree');
    await git(['worktree', 'add', '-q', '--detach', gone], { cwd: repo });
    rmSync(gone, { recursive: true, force: true });
    // A temporary worktree from Baseline that has not been used for an hour.
    const tmp = join(userData, 'baseline-tmp', 'abcd1234');
    fill(tmp, 1, 10);
    const old = new Date(Date.now() - 60 * 60_000);
    utimesSync(join(tmp, 'f0.bin'), old, old);
    utimesSync(tmp, old, old);

    const left = (await view()).leftovers;
    expect(left.find((l) => l.kind === 'folder-without-session')?.path).toBe(join(wsFolder, 'orphan'));
    expect(left.some((l) => l.kind === 'prunable-record')).toBe(true);
    expect(left.find((l) => l.kind === 'temporary')).toMatchObject({ path: tmp, inUse: false, label: 'Baseline' });
    expect(left.some((l) => l.path === s.worktreePath)).toBe(false);

    expect((await host.handlers['worktrees.prune']({ workspaceId })).pruned).toBe(1);
    await host.handlers['worktrees.removeLeftover']({ workspaceId, path: join(wsFolder, 'orphan') });
    expect(existsSync(join(wsFolder, 'orphan'))).toBe(false);
    await host.handlers['worktrees.removeLeftover']({ workspaceId, path: tmp });
    expect(existsSync(tmp)).toBe(false);
    expect((await view()).leftovers).toEqual([]);
  });

  it("lists Claude Code's worktrees in the repository and the folder above, and removes one only when nothing is uncommitted", async () => {
    await makeRepo();
    // Claude Code started in the folder the repository is in, and in the repository itself.
    // The long, real paths: Windows temp folders may come as short (8.3) names.
    const above = join(realpathSync.native(root), '.claude', 'worktrees', 'agent-1');
    const inside = join(realpathSync.native(repo), '.claude', 'worktrees', 'agent-2');
    await git(['worktree', 'add', '-q', '-b', 'claude/one', above], { cwd: repo });
    await git(['worktree', 'add', '-q', '-b', 'claude/two', inside], { cwd: repo });
    writeFileSync(join(inside, 'draft.txt'), 'work in progress\n');

    const left = (await view()).leftovers.filter((l) => l.kind === 'agent-worktree');
    expect(left).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: above, label: 'In the folder above', changes: 0, inUse: false }),
        expect.objectContaining({ path: inside, label: 'In the repository', changes: 1 }),
      ]),
    );
    // Work that exists only there is never deleted from ADE.
    await expect(host.handlers['worktrees.removeLeftover']({ workspaceId, path: inside })).rejects.toMatchObject({ code: 'busy' });
    expect(existsSync(join(inside, 'draft.txt'))).toBe(true);
    // A clean one goes through Git; its branch stays.
    await host.handlers['worktrees.removeLeftover']({ workspaceId, path: above });
    expect(existsSync(above)).toBe(false);
    expect(await git(['branch', '--list', 'claude/one'], { cwd: repo })).toContain('claude/one');
    expect(await git(['worktree', 'list'], { cwd: repo })).not.toContain('agent-1');
  });

  it("keeps an agent worktree's commits that are on no branch, and leaves a locked one and a folder that is none", async () => {
    await makeRepo();
    const dir = join(realpathSync.native(repo), '.claude', 'worktrees');
    writeFileSync(join(repo, '.git', 'info', 'exclude'), '.claude\n');
    const remove = (name: string) => host.handlers['worktrees.removeLeftover']({ workspaceId, path: join(dir, name) });
    for (const name of ['loose', 'locked']) await git(['worktree', 'add', '-q', '--detach', join(dir, name)], { cwd: repo });
    writeFileSync(join(dir, 'loose', 'work.txt'), 'only here\n');
    await git(['add', '-A'], { cwd: join(dir, 'loose') });
    await git(['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', 'commit', '-q', '-m', 'work'], { cwd: join(dir, 'loose') });
    const head = (await git(['rev-parse', 'HEAD'], { cwd: join(dir, 'loose') })).trim();
    await git(['worktree', 'lock', '--reason', 'in use', join(dir, 'locked')], { cwd: repo });
    mkdirSync(join(dir, 'plain'));
    writeFileSync(join(dir, 'plain', 'notes.txt'), 'mine\n');

    await remove('loose');
    expect(existsSync(join(dir, 'loose'))).toBe(false);
    expect(await git(['for-each-ref', '--format=%(objectname)', 'refs/ade/removed-worktrees'], { cwd: repo })).toContain(head);
    await expect(remove('locked')).rejects.toThrow(/locked \(in use\)/);
    await expect(remove('plain')).rejects.toThrow(/does not know that folder as a worktree/);
    expect(existsSync(join(dir, 'plain', 'notes.txt'))).toBe(true);
    expect(existsSync(join(dir, 'locked'))).toBe(true);
    await git(['worktree', 'unlock', join(dir, 'locked')], { cwd: repo });
  });
});
