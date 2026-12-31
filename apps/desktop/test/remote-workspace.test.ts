import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SessionState } from '@ade/contracts';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import { localNodeTransport, remoteFor } from '@ade/remote';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import { remoteEnv } from '../src/host/remote.ts';
import { removeTemp } from './cleanup.ts';

/**
 * HI-17 end to end at the host: this machine stands in for the remote one. The "ssh" transport is ADE's helper run
 * directly with Node (the same helper, loader and protocol as over ssh), so a fake-agent session goes through the
 * remote target for its worktree, agent process, commands, files, review and landing.
 */
let root: string;
let repo: string;
let remoteHome: string;
let host: Host;

const ID = { GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' };
const text = (t: string) => [{ type: 'text' as const, text: t }];

function makeHost(extra: { remoteUnusedIdleMs?: number } = {}) {
  return createHost({
    ...extra,
    userData: join(root, 'userData'),
    node: { command: process.execPath, args: [] },
    nodeEnv: {},
    fakeAgentEntry: FAKE_AGENT_ENTRY,
    homeDir: join(root, 'local-home'),
    remoteTransport: () => localNodeTransport({ node: process.execPath, home: remoteHome }),
    // No real CLI is started, wherever this machine has one.
    remoteAdapter: () => null,
  });
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ade-remote-ws-'));
  repo = join(root, 'repo');
  remoteHome = join(root, 'remote-home');
  mkdirSync(repo);
  mkdirSync(remoteHome);
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  await git(['config', 'user.name', 'T'], { cwd: repo });
  await git(['config', 'user.email', 't@example.invalid'], { cwd: repo });
  await git(['config', 'core.autocrlf', 'false'], { cwd: repo });
  writeFileSync(join(repo, 'README.md'), '# Demo\n');
  mkdirSync(join(repo, 'src'));
  writeFileSync(join(repo, 'src', 'app.ts'), 'export const x = 1;\n');
  await git(['add', '-A'], { cwd: repo });
  await git(['commit', '-q', '-m', 'init'], { cwd: repo, env: ID });
  mkdirSync(join(root, 'local-home', '.ssh'), { recursive: true });
  writeFileSync(join(root, 'local-home', '.ssh', 'config'), 'Host devbox\n  HostName 10.0.0.5\nHost *.lan\n');
  host = makeHost();
});

afterEach(async () => {
  await host.dispose();
  removeTemp(root);
});

function waitFor<T>(check: () => T | undefined | null | false, timeoutMs = 20_000): Promise<T> {
  const where = new Error().stack?.split("\n")[2];
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      const v = check();
      if (v) return resolve(v);
      if (Date.now() - started > timeoutMs) return reject(new Error(`timed out waiting ${where}`));
      setTimeout(tick, 25);
    };
    tick();
  });
}

describe('remote workspaces (HI-17)', () => {
  it('lists SSH config hosts, tests the connection in words and browses remote folders', async () => {
    expect((await host.handlers['remote.hosts']({})).hosts).toEqual(['devbox']);
    const test = await host.handlers['remote.test']({ host: 'devbox', path: repo });
    expect(test.ok).toBe(true);
    expect(test.checks.map((c) => [c.id, c.ok])).toEqual([
      ['connection', true],
      ['node', true],
      ['git', true],
      ['folder', true],
      ['agents', expect.any(Boolean)],
    ]);
    expect(test.checks.find((c) => c.id === 'connection')?.detail).toMatch(/^Connected to devbox/);
    expect(realpathSync.native(test.resolvedPath!)).toBe(realpathSync.native(repo));
    const notRepo = await host.handlers['remote.test']({ host: 'devbox', path: remoteHome });
    expect(notRepo.ok).toBe(true); // ST-13: ADE asks, then makes it one
    expect(notRepo.checks.find((c) => c.id === 'folder')?.detail).toMatch(/is not a Git repository yet/);
    const forNew = await host.handlers['remote.test']({ host: 'devbox', path: root, forNew: true });
    expect(forNew.checks.find((c) => c.id === 'folder')?.detail).toMatch(/The new folder goes into it/);
    const browse = await host.handlers['remote.browse']({ host: 'devbox', path: root });
    expect(browse.folders.map((f) => f.name)).toContain('repo');
    expect(browse.isRepo).toBe(false);
    const inRepo = await host.handlers['remote.browse']({ host: 'devbox', path: repo });
    expect(inRepo.isRepo).toBe(true);
    expect(inRepo.folders.map((f) => f.name)).toEqual(['src']);
    expect(await host.handlers['remote.status']({})).toEqual([]);
  });

  it('closes the connection of a host only tested, and of a host whose last workspace is removed (hunt 7)', async () => {
    await host.dispose();
    host = makeHost({ remoteUnusedIdleMs: 100 });
    const { cwd } = host.handlers['remote.terminalFolder']({ host: 'devbox' }) as { cwd: string };
    expect((await host.handlers['remote.test']({ host: 'devbox', path: repo })).ok).toBe(true);
    expect(remoteFor(cwd)?.state.kind).toBe('connected');
    await waitFor(() => remoteFor(cwd) === null, 5000);

    const ws = await host.handlers['remote.open']({ host: 'devbox', path: repo });
    const t = remoteFor(cwd)!;
    expect(t.state.kind).toBe('connected');
    await new Promise((r) => setTimeout(r, 300));
    // Used by a workspace: kept.
    expect(remoteFor(cwd)).toBe(t);
    host.handlers['workspace.remove']({ workspaceId: ws.id });
    expect(remoteFor(cwd)).toBeNull();
    await waitFor(() => t.state.kind === 'idle', 5000);
  });

  it('runs a session on the remote machine: worktree, agent, commands, files, review and land', async () => {
    const ws = await host.handlers['remote.open']({ host: 'devbox', path: repo });
    expect(ws.remote?.host).toBe('devbox');
    expect(remoteFor(ws.rootPath)).not.toBeNull();
    expect(ws.name).toBe('repo');
    expect((await host.handlers['workspace.list']({}))[0]?.remote).toEqual(ws.remote);
    expect(await host.handlers['remote.status']({})).toEqual([
      { host: 'devbox', kind: 'connected', words: 'Connected to devbox', action: null, retryAt: null, attempt: null, reason: null, wasConnected: false, latencyMs: expect.any(Number) },
    ]);

    const session = await host.handlers['sessions.create']({
      workspaceId: ws.id,
      agentId: 'fake',
      prompt: text('read README.md\nedit src/app.ts export const x = 2;\nedit notes.md remote notes\nrun node -e console.log(process.platform)\nsay Done on the remote.'),
      permissionProfile: 'auto-edit',
      bringChanges: false,
    });
    // Honest safety: nothing on the remote machine is sandboxed by ADE.
    expect(session.sandboxState).toBe('not-sandboxed');
    expect(session.containment).toBe('none');
    // The worktree is on the "remote" side, under its home folder.
    const remoteWt = remoteFor(session.worktreePath!)!.toRemote(session.worktreePath!);
    expect(remoteWt.replace(/\\/g, '/')).toContain('/.ade-remote/worktrees/');

    await waitFor(() => host.repos.sessions.require(session.id).state === 'ready' && host.repos.sessions.require(session.id));
    expect(realpathSync.native(remoteWt).startsWith(realpathSync.native(remoteHome))).toBe(true);
    const events = host.repos.events.list(session.id);
    expect(events.some((e) => e.type === 'agent.message.chunk' || e.type === 'agent.message')).toBe(true);
    expect(events.some((e) => e.type === 'command.exited' && e.exitCode === 0)).toBe(true);
    expect(readFileSync(join(remoteWt, 'src', 'app.ts'), 'utf8')).toBe('export const x = 2;');

    const changes = await host.handlers['sessions.changes']({ sessionId: session.id, turnIndex: null });
    expect(changes.map((c) => `${c.status} ${c.path}`).sort()).toEqual(['added notes.md', 'modified src/app.ts']);
    const diff = await host.handlers['sessions.diff']({ sessionId: session.id, path: 'src/app.ts', turnIndex: null });
    expect(JSON.stringify(diff)).toContain('export const x = 2;');
    // ADE's own checkpoint refs are in the remote repository.
    expect(await git(['for-each-ref', '--format=%(refname)', `refs/ade/checkpoints/${session.id}/`], { cwd: repo })).not.toBe('');

    // File tree and editor read and write the remote files.
    const tree = await host.handlers['files.list']({ root: session.worktreePath! });
    expect(tree.filter((e) => !e.isDir).map((e) => e.path).sort()).toEqual(['README.md', 'notes.md', 'src/app.ts']);
    const file = await host.handlers['files.read']({ path: join(session.worktreePath!, 'README.md') });
    expect(file.content).toBe('# Demo\n');
    const saved = await host.handlers['files.write']({ path: join(session.worktreePath!, 'README.md'), content: '# Demo, edited\n', expectedMtimeMs: file.mtimeMs, sessionId: session.id });
    expect(saved.ok).toBe(true);
    expect(readFileSync(join(remoteWt, 'README.md'), 'utf8')).toBe('# Demo, edited\n');
    await expect(host.handlers['files.read']({ path: join(root, 'repo', 'README.md') })).rejects.toMatchObject({ code: 'forbidden' });

    // Gated features say so in words.
    expect(() => host.handlers['checks.settings']({ workspaceId: ws.id })).toThrow('Checks: not available for remote workspaces.');

    // Land: commit the chosen files on the session branch, on the remote repository, only on this explicit request.
    await host.handlers['sessions.land']({ sessionId: session.id, mode: 'commit', files: ['src/app.ts'], message: 'Change x on the remote' });
    expect(host.repos.sessions.require(session.id).state).toBe('landed');
    const log = await git(['log', '-1', '--format=%s', session.branch!], { cwd: repo });
    expect(log.trim()).toBe('Change x on the remote');
    // The user's checkout on the remote machine is untouched.
    expect(readFileSync(join(repo, 'src', 'app.ts'), 'utf8')).toBe('export const x = 1;\n');
  });

  it('refuses the host sandbox, an agent not installed there, and discards on the remote machine', async () => {
    const ws = await host.handlers['remote.open']({ host: 'devbox', path: repo });
    await expect(
      host.handlers['sessions.create']({ workspaceId: ws.id, agentId: 'fake', prompt: text('say hi'), permissionProfile: 'ask', bringChanges: false, hostSandbox: true }),
    ).rejects.toThrow(/host sandbox is not available for remote workspaces/);
    await expect(
      host.handlers['sessions.create']({ workspaceId: ws.id, agentId: 'gemini', prompt: text('say hi'), permissionProfile: 'ask', bringChanges: false }),
    ).rejects.toThrow(/Gemini CLI is not installed on devbox: gemini was not found there/);

    const session = await host.handlers['sessions.create']({ workspaceId: ws.id, agentId: 'fake', prompt: text('edit gone.txt bye'), permissionProfile: 'auto-edit', bringChanges: false });
    await waitFor(() => host.repos.sessions.require(session.id).state === 'ready');
    const wt = remoteFor(session.worktreePath!)!.toRemote(session.worktreePath!);
    expect(existsSync(wt)).toBe(true);
    const { patchPath } = await host.handlers['sessions.discard']({ sessionId: session.id });
    expect(patchPath && readFileSync(patchPath, 'utf8')).toContain('gone.txt');
    expect(existsSync(wt)).toBe(false);
  });

  it('a dropped connection ends the agent with words; ADE reconnects and the next prompt starts it again', async () => {
    const ws = await host.handlers['remote.open']({ host: 'devbox', path: repo });
    const session = await host.handlers['sessions.create']({ workspaceId: ws.id, agentId: 'fake', prompt: text('say first'), permissionProfile: 'auto-edit', bringChanges: false });
    await waitFor(() => host.repos.sessions.require(session.id).state === 'ready');
    const target = remoteFor(ws.rootPath)!;
    (target as unknown as { child: { kill(): void } }).child.kill();
    const notice = await waitFor(() => host.repos.events.list(session.id).find((e) => e.type === 'notice' && e.text.includes('The connection to devbox was lost')));
    expect(notice.type === 'notice' && notice.text).toMatch(/The agent stopped unexpectedly: .*The process on devbox was ended with it/s);
    // An idle session stays Ready (as when a local agent exits between turns); its next prompt starts the agent again.
    expect(host.repos.sessions.require(session.id).state satisfies SessionState).toBe('ready');
    await waitFor(() => target.state.kind === 'connected');
    await host.handlers['sessions.prompt']({ sessionId: session.id, content: text('say back again') });
    await waitFor(() => host.repos.turns.list(session.id).length === 2 && host.repos.sessions.require(session.id).state === 'ready');
  });

  it('connection controls: Check connection, Disconnect (no auto reconnect), Connect, Reconnect now and the settings', async () => {
    const ws = await host.handlers['remote.open']({ host: 'devbox', path: repo });
    const statuses: { kind: string }[] = [];
    host.bus.on('remote.status', (s) => statuses.push(s));
    const check = await host.handlers['remote.check']({ host: 'devbox' });
    expect(check).toMatchObject({ host: 'devbox', ok: true, via: 'helper' });
    expect(check.words).toMatch(/^Connected to devbox · \d+ ms round trip/);
    expect((await host.handlers['remote.status']({}))[0]?.latencyMs).toBe(check.latencyMs);

    const session = await host.handlers['sessions.create']({ workspaceId: ws.id, agentId: 'fake', prompt: text('say first'), permissionProfile: 'auto-edit', bringChanges: false });
    await waitFor(() => host.repos.sessions.require(session.id).state === 'ready');
    const off = await host.handlers['remote.disconnect']({ host: 'devbox' });
    expect(off).toMatchObject({ kind: 'disconnected', words: 'Disconnected from devbox by you. ADE does not reconnect until you press Connect.' });
    await waitFor(() => host.repos.events.list(session.id).find((e) => e.type === 'notice' && e.text.includes('You disconnected from devbox.')));
    // A prompt does not reconnect: it is refused in words while disconnected.
    await host.handlers['sessions.prompt']({ sessionId: session.id, content: text('say again') });
    await waitFor(() => host.repos.events.list(session.id).find((e) => JSON.stringify(e).includes('Disconnected from devbox by you')));
    expect(remoteFor(ws.rootPath)!.state.kind).toBe('disconnected');
    // The refused message is not lost: it stays queued and goes first once connected again.
    await waitFor(() => host.repos.queue.list(session.id).length === 1);
    expect(host.repos.queue.list(session.id)[0]?.content).toEqual(text('say again'));
    const probe = await host.handlers['remote.check']({ host: 'devbox' });
    expect(probe).toMatchObject({ ok: true, via: 'ssh' });
    expect(remoteFor(ws.rootPath)!.state.kind).toBe('disconnected');

    expect(await host.handlers['remote.connect']({ host: 'devbox' })).toMatchObject({ kind: 'connecting', attempt: 1 });
    await waitFor(() => remoteFor(ws.rootPath)!.state.kind === 'connected');
    await host.handlers['remote.reconnect']({ host: 'devbox' });
    await waitFor(() => remoteFor(ws.rootPath)!.state.kind === 'connected');
    await host.handlers['sessions.prompt']({ sessionId: session.id, content: text('say after') });
    await waitFor(() => host.repos.turns.list(session.id).length === 3 && host.repos.sessions.require(session.id).state === 'ready' && host.repos.queue.list(session.id).length === 0, 60_000);
    const sent = host.repos.events.list(session.id).flatMap((e) => (e.type === 'user.message' ? [JSON.stringify(e.content)] : []));
    expect(sent.slice(-2)).toEqual([JSON.stringify(text('say again')), JSON.stringify(text('say after'))]);
    expect(statuses.map((s) => s.kind)).toEqual(expect.arrayContaining(['disconnected', 'connecting', 'connected']));

    // The settings are validated per key and read at the next wait.
    await expect(Promise.resolve().then(() => host.handlers['settings.set']({ key: 'remote.maxBackoffSeconds', value: 2 }))).rejects.toThrow(/was not saved/);
    await host.handlers['settings.set']({ key: 'remote.maxBackoffSeconds', value: 5 });
    await host.handlers['settings.set']({ key: 'remote.autoReconnect', value: false });
    (remoteFor(ws.rootPath) as unknown as { child: { kill(): void } }).child.kill();
    await waitFor(() => remoteFor(ws.rootPath)!.state.kind === 'failed');
    expect((await host.handlers['remote.status']({}))[0]).toMatchObject({ kind: 'failed', action: 'retry' });
  });

  it('lists the CLI conversations kept on the remote machine and continues one there (SR-10)', async () => {
    const ws = await host.handlers['remote.open']({ host: 'devbox', path: repo });
    // The fake agent's "CLI history" on the remote side; it names the folder as that machine does.
    const state = join(root, 'userData', 'fake-agent');
    mkdirSync(state, { recursive: true });
    const remoteRoot = remoteFor(ws.rootPath)!.toRemote(ws.rootPath);
    const history = [{ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Answer kept on the remote machine' } }];
    writeFileSync(join(state, 'r-1.json'), JSON.stringify({ cwd: remoteRoot, modeId: 'build', title: 'Remote work', updatedAt: '2026-12-17T10:00:00Z', history }));
    writeFileSync(join(state, 'r-2.json'), JSON.stringify({ cwd: '/srv/other', modeId: 'build', title: 'Elsewhere there', updatedAt: '2026-12-16T10:00:00Z', history }));
    const { sessions: listed } = await host.handlers['sessions.cliList']({ workspaceId: ws.id });
    const fake = listed.filter((s) => s.agentId === 'fake');
    expect(fake.find((s) => s.sessionId === 'r-1')).toMatchObject({ title: 'Remote work' });
    expect(fake.find((s) => s.sessionId === 'r-1')?.outside).toBeUndefined();
    expect(fake.find((s) => s.sessionId === 'r-2')).toMatchObject({ outside: true, where: '/srv/other' });

    const session = await host.handlers['sessions.create']({ workspaceId: ws.id, agentId: 'fake', prompt: [], permissionProfile: 'ask', bringChanges: false, continueFrom: 'r-1', title: 'Remote work' });
    await waitFor(() => host.repos.events.list(session.id).some((e) => e.type === 'agent.message' && e.text === 'Answer kept on the remote machine'));
    expect(remoteFor(host.repos.sessions.require(session.id).worktreePath!)).not.toBeNull();
  });

  it('sends no credential-like variables to the remote machine', () => {
    expect(remoteEnv({ PATH: '/x', HOME: '/h', ANTHROPIC_API_KEY: 'k', OPENAI_API_KEY: 'k', CLAUDE_CODE_OAUTH_TOKEN: 't', CLAUDE_CODE_USE_BEDROCK: '1', ADE_FAKE_STATE_DIR: '/s', INITIAL_AGENT_MODE: 'agent', GITHUB_TOKEN: 'g' })).toEqual({
      CLAUDE_CODE_USE_BEDROCK: '1',
      ADE_FAKE_STATE_DIR: '/s',
      INITIAL_AGENT_MODE: 'agent',
    });
  });
});
