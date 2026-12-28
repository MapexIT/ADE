import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LINKED_PROMPT_ONLY, LINKED_REFUSED, type LinkedRepo } from '@ade/contracts';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import { removeTemp } from './cleanup.ts';

let root: string;
let app: string;
let api: string;
let host: Host;

async function repo(name: string): Promise<string> {
  const dir = join(root, name);
  mkdirSync(dir);
  await git(['init', '-q', '-b', 'main'], { cwd: dir });
  await git(['config', 'user.name', 'T'], { cwd: dir });
  await git(['config', 'user.email', 't@example.invalid'], { cwd: dir });
  writeFileSync(join(dir, 'README.md'), `# ${name}\n`);
  await git(['add', '-A'], { cwd: dir });
  await git(['commit', '-q', '-m', 'init'], { cwd: dir });
  return dir;
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ade-linked-'));
  app = await repo('app');
  api = await repo('api');
  host = createHost({ userData: join(root, 'userData'), node: { command: process.execPath, args: [] }, nodeEnv: {}, fakeAgentEntry: FAKE_AGENT_ENTRY });
});

afterEach(async () => {
  delete process.env.ADE_FAKE_ADDITIONAL_DIRS;
  await host.dispose();
  removeTemp(root);
});

function waitFor<T>(check: () => T | undefined | null | false, timeoutMs = 30_000): Promise<T> {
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
const events = (id: string) => host.repos.events.list(id);
const ready = (id: string, turns = 1) => host.repos.sessions.require(id).state === 'ready' && host.repos.turns.list(id).filter((t) => t.endedAt).length >= turns;
const linkedOf = (id: string): LinkedRepo[] => events(id).flatMap((e) => (e.type === 'links.set' ? e.repos : []));
const said = (id: string) => events(id).flatMap((e) => (e.type === 'agent.message' ? [e.text] : [])).join('\n');

async function start(prompt: string) {
  const a = await host.handlers['workspace.open']({ path: app });
  const b = await host.handlers['workspace.open']({ path: api });
  const session = await host.handlers['sessions.create']({ workspaceId: a.id, agentId: 'fake', prompt: text(prompt), permissionProfile: 'ask', bringChanges: false, linkedWorkspaceIds: [b.id] });
  await waitFor(() => ready(session.id));
  return { session: host.repos.sessions.require(session.id), a, b };
}

describe('ST-12 linked repositories', () => {
  it('gives each linked repository a worktree on the same branch and passes it as an extra root when advertised', async () => {
    process.env.ADE_FAKE_ADDITIONAL_DIRS = '1';
    const { session } = await start(['dirs', 'edit src/app.ts export const app = 1;', 'linkedit 1 src/api.ts export const api = 1;'].join('\n'));
    const [link] = linkedOf(session.id);
    expect(link).toMatchObject({ position: 1, name: 'api', branch: session.branch });
    expect(existsSync(join(link!.worktreePath, '.git'))).toBe(true);
    expect(await git(['worktree', 'list', '--porcelain'], { cwd: api })).toContain(`branch refs/heads/${session.branch}`);
    // Rule 3: nothing was written into either checkout.
    expect(existsSync(join(app, 'src'))).toBe(false);
    expect(existsSync(join(api, 'src'))).toBe(false);

    expect(said(session.id)).toContain(`Extra roots: ${link!.worktreePath}.`);
    const view = await host.handlers['sessions.links']({ sessionId: session.id });
    expect(view.directories).toBe('agent');
    expect(view.repos.map((r) => [r.position, r.name, r.landed, r.missing])).toEqual([
      [0, 'app', null, false],
      [1, 'api', null, false],
    ]);
    expect((await host.handlers['sessions.changes']({ sessionId: session.id, turnIndex: null })).map((c) => c.path)).toEqual(['src/app.ts']);
    expect((await host.handlers['sessions.changes']({ sessionId: session.id, turnIndex: null, repo: 1 })).map((c) => c.path)).toEqual(['src/api.ts']);
    expect((await host.handlers['sessions.diff']({ sessionId: session.id, path: 'src/api.ts', turnIndex: null, repo: 1 })).newText).toBe('export const api = 1;');
  });

  it('Land all checks every repository first and lands nothing while one fails, then lands both', async () => {
    process.env.ADE_FAKE_ADDITIONAL_DIRS = '1';
    const { session } = await start(['edit README.md # app changed', 'linkedit 1 README.md # api changed'].join('\n'));
    // A dirty checkout in the linked repository blocks the whole landing.
    writeFileSync(join(api, 'README.md'), '# api edited by hand\n');
    const blocked = await host.handlers['sessions.landAllCheck']({ sessionId: session.id, mode: 'apply' });
    expect(blocked.ok).toBe(false);
    expect(blocked.summary).toBe('Nothing lands: api (The checkout has uncommitted changes).');
    await expect(host.handlers['sessions.landAll']({ sessionId: session.id, mode: 'apply' })).rejects.toThrow(/Nothing lands: api/);
    expect(readFileSync(join(app, 'README.md'), 'utf8')).toBe('# app\n');
    expect(host.repos.sessions.require(session.id).state).toBe('ready');

    await git(['checkout', '--', 'README.md'], { cwd: api });
    const check = await host.handlers['sessions.landAllCheck']({ sessionId: session.id, mode: 'apply' });
    expect(check).toMatchObject({ ok: true, summary: 'Every check passed. 2 files in 2 repositories (app and api) will land.' });
    const result = await host.handlers['sessions.landAll']({ sessionId: session.id, mode: 'apply' });
    expect(result).toMatchObject({ summary: 'Landed app and api.', notLanded: [] });
    expect(readFileSync(join(app, 'README.md'), 'utf8')).toBe('# app changed');
    expect(readFileSync(join(api, 'README.md'), 'utf8')).toBe('# api changed');
    expect(host.repos.sessions.require(session.id).state).toBe('landed');
    expect(host.repos.audit.forSession(session.id, 'session.land.all')).toHaveLength(1);
  });

  it('lands one repository at a time and ends the session with the last one', async () => {
    process.env.ADE_FAKE_ADDITIONAL_DIRS = '1';
    const { session } = await start(['edit a.txt app', 'linkedit 1 b.txt api'].join('\n'));
    await host.handlers['sessions.land']({ sessionId: session.id, mode: 'commit', files: ['b.txt'], message: 'api part', repo: 1 });
    expect(host.repos.sessions.require(session.id).state).toBe('ready');
    expect(await git(['log', '-1', '--format=%s', session.branch!], { cwd: api })).toBe('api part\n');
    await expect(host.handlers['sessions.land']({ sessionId: session.id, mode: 'commit', files: ['b.txt'], repo: 1 })).rejects.toThrow(/already landed/);
    expect((await host.handlers['sessions.links']({ sessionId: session.id })).repos[1]!.landed?.mode).toBe('commit');
    await host.handlers['sessions.land']({ sessionId: session.id, mode: 'apply', files: ['a.txt'] });
    expect(host.repos.sessions.require(session.id).state).toBe('landed');
    expect(readFileSync(join(app, 'a.txt'), 'utf8')).toBe('app');
  });

  it('tells an agent without extra roots in the first prompt, and Discard removes every worktree', async () => {
    const { session } = await start('say ok');
    const [link] = linkedOf(session.id);
    const first = events(session.id).find((e) => e.type === 'user.message');
    const firstText = first?.type === 'user.message' ? first.content.map((b) => (b.type === 'text' ? b.text : '')).join('\n') : '';
    expect(firstText).toContain(`- api: ${link!.worktreePath}`);
    expect((await host.handlers['sessions.links']({ sessionId: session.id })).directories).toBe('prompt');
    expect(LINKED_PROMPT_ONLY).toBe('Linked folders passed in the prompt, not enforced by the agent');

    await host.handlers['sessions.discard']({ sessionId: session.id });
    expect(host.repos.sessions.require(session.id).state).toBe('discarded');
    await waitFor(() => !existsSync(link!.worktreePath));
    expect(await git(['branch', '--list', session.branch!], { cwd: api })).toBe('');
    expect(await git(['worktree', 'list', '--porcelain'], { cwd: api })).not.toContain(session.branch!);
    const detail = host.repos.audit.forSession(session.id, 'session.discarded')[0]!.detail;
    expect(detail.linkedPatches).toHaveLength(1);
  });

  it('refuses links where they are not understood, and keeps a plain session unchanged', async () => {
    const a = await host.handlers['workspace.open']({ path: app });
    const b = await host.handlers['workspace.open']({ path: api });
    const base = { workspaceId: a.id, prompt: text('say ok'), permissionProfile: 'ask' as const, bringChanges: false };
    await expect(host.handlers['sessions.compare']({ ...base, agentIds: ['fake', 'codex'], linkedWorkspaceIds: [b.id] })).rejects.toThrow(LINKED_REFUSED);
    await expect(host.handlers['sessions.create']({ ...base, agentId: 'fake', linkedWorkspaceIds: [a.id] })).rejects.toThrow(/own repository/);
    await expect(host.handlers['sessions.create']({ ...base, agentId: 'fake', linkedWorkspaceIds: [b.id], fence: ['src/**'] })).rejects.toThrow(/fence covers one repository/);

    const linked = await host.handlers['sessions.create']({ ...base, agentId: 'fake', linkedWorkspaceIds: [b.id] });
    await waitFor(() => ready(linked.id));
    await expect(host.handlers['fence.set']({ sessionId: linked.id, globs: ['src/**'], tellAgent: false })).rejects.toThrow(LINKED_REFUSED);
    expect((await host.handlers['trial.offer']({ sessionId: linked.id, turnIndex: null })).reason).toBe(LINKED_REFUSED);
    // Stacking: a session on top of a linked session's branch would see one of its repositories only.
    await expect(host.handlers['sessions.create']({ ...base, agentId: 'fake', baseRef: linked.branch! })).rejects.toThrow(LINKED_REFUSED);

    const plain = await host.handlers['sessions.create']({ ...base, agentId: 'fake' });
    await waitFor(() => ready(plain.id));
    expect(linkedOf(plain.id)).toEqual([]);
    expect(events(plain.id).some((e) => e.type === 'links.directories')).toBe(false);
    expect(await host.handlers['sessions.links']({ sessionId: plain.id })).toEqual({ repos: [], directories: null });
  });

  it('does not end over work done in a repository after it landed, and names the files', async () => {
    process.env.ADE_FAKE_ADDITIONAL_DIRS = '1';
    const { session } = await start(['edit a.txt app', 'linkedit 1 b.txt api'].join('\n'));
    await host.handlers['sessions.land']({ sessionId: session.id, mode: 'apply', files: ['a.txt'] });
    await host.sessions.prompt(session.id, text('edit later.txt more'));
    await waitFor(() => ready(session.id, 2));
    await host.handlers['sessions.land']({ sessionId: session.id, mode: 'apply', files: ['b.txt'], repo: 1 });
    expect(host.repos.sessions.require(session.id).state).toBe('ready');
    expect(events(session.id).some((e) => e.type === 'notice' && e.text.includes('app/later.txt'))).toBe(true);
  });
});
