import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TerritoryView } from '@ade/contracts';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import { contestLabel, contestOf, forecast } from '@ade/session-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import { removeTemp } from './cleanup.ts';

let root: string;
let repo: string;
let host: Host;

const ID = { GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' };

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ade-territory-'));
  repo = join(root, 'repo');
  for (const dir of [['src', 'a'], ['src', 'b'], ['docs']]) mkdirSync(join(repo, ...dir), { recursive: true });
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  await git(['config', 'core.autocrlf', 'false'], { cwd: repo });
  writeFileSync(join(repo, 'README.md'), '# Demo\n');
  writeFileSync(join(repo, 'src', 'a', 'x.ts'), 'export const x = 1;\n');
  writeFileSync(join(repo, 'src', 'a', 'z.ts'), 'export const z = 1;\n');
  writeFileSync(join(repo, 'src', 'b', 'y.ts'), 'export const y = 1;\n');
  writeFileSync(join(repo, 'docs', 'guide.md'), '# Guide\n');
  await git(['add', '-A'], { cwd: repo });
  await git(['commit', '-q', '-m', 'init'], { cwd: repo, env: ID });
  host = createHost({ userData: join(root, 'userData'), node: { command: process.execPath, args: [] }, nodeEnv: {}, fakeAgentEntry: FAKE_AGENT_ENTRY });
  host.territory.settleMs = 0;
});

// Live fake-agent sessions take more than 20 s to end on Windows CI.
afterEach(async () => {
  await host.dispose();
  removeTemp(root);
}, 60_000);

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

async function start(workspaceId: string, prompt: string, fence?: string[]) {
  const s = await host.handlers['sessions.create']({ workspaceId, agentId: 'fake', prompt: text(prompt), permissionProfile: 'ask', bringChanges: false, ...(fence ? { fence } : {}) });
  await waitFor(() => ended(s.id, 1));
  return s;
}

const folder = (v: TerritoryView, path: string) => v.folders.find((f) => f.path === path)!;
const owners = (v: TerritoryView, path: string, kind = 'changed') => folder(v, path).claims.filter((c) => c.kind === kind).map((c) => c.ownerId).sort();
const typeOf = (v: TerritoryView) => (id: string) => v.owners.find((o) => o.id === id)?.type;

describe('PL-15 territory with the fake agent and real Git', () => {
  it('places each session on its own cells, finds contests, fences and the forecast, and follows turns', async () => {
    const ws = await host.handlers['workspace.open']({ path: repo });
    let view = await host.handlers['territory.view']({ workspaceId: ws.id });
    expect(view.liveSessions).toBe(0);
    expect(view.totalFiles).toBe(5);
    expect(view.folders.map((f) => f.path)).toEqual(['', 'docs', 'src', 'src/a', 'src/b']);

    // Criterion 1: two sessions, each mark only in its own cell.
    const one = await start(ws.id, 'edit src/a/x.ts export const x = 2;\nread docs/guide.md');
    const two = await start(ws.id, 'edit src/b/y.ts export const y = 2;\nblindread README.md');
    view = await host.handlers['territory.view']({ workspaceId: ws.id });
    expect(owners(view, 'src/a')).toEqual([one.id]);
    expect(owners(view, 'src/b')).toEqual([two.id]);
    expect(folder(view, 'src/a').claims.find((c) => c.ownerId === one.id)).toMatchObject({ files: 1, added: 1, removed: 1, paths: ['src/a/x.ts'] });
    expect(owners(view, 'docs', 'read')).toEqual([one.id]);
    expect(view.owners.find((o) => o.id === one.id)!.readsReported).toBe(true);
    expect(view.owners.find((o) => o.id === two.id)!.readsReported).toBe(false);
    expect(contestLabel(contestOf(folder(view, 'src/a').claims, typeOf(view)))).toBe('');

    // Criterion 2: a third session in src/a contests it. Criterion 3: a fence on src/b, set at creation.
    await host.handlers['fence.set']({ sessionId: two.id, globs: ['src/b'], tellAgent: false });
    const three = await start(ws.id, 'edit src/a/z.ts export const z = 2;', ['src/a/z.ts']);
    view = await host.handlers['territory.view']({ workspaceId: ws.id });
    expect(owners(view, 'src/a')).toEqual([one.id, three.id].sort());
    expect(contestLabel(contestOf(folder(view, 'src/a').claims, typeOf(view)))).toBe('Contested: 2 sessions');
    expect(owners(view, 'src/b', 'fenced')).toEqual([two.id]);
    expect(contestLabel(contestOf(folder(view, 'src/b').claims, typeOf(view)))).toBe('');
    expect(view.owners.find((o) => o.id === three.id)!.globs).toEqual(['src/a/z.ts']);

    // Criterion 4: the forecast.
    expect(forecast(['src/a/**'], view.owners, view.caseInsensitive).map((h) => h.ownerId).sort()).toEqual([one.id, three.id].sort());
    expect(forecast(['docs/**'], view.owners, view.caseInsensitive)).toEqual([]);

    // Criterion 7: a turn's end announces a change, and the next view has it.
    let changed = 0;
    const off = host.bus.on('territory.changed', (e) => {
      if (e.workspaceId === ws.id) changed++;
    });
    const before = changed;
    await host.handlers['sessions.prompt']({ sessionId: one.id, content: text('edit docs/guide.md # Guide 2') });
    await waitFor(() => ended(one.id, 2));
    await waitFor(() => changed > before);
    off();
    view = await host.handlers['territory.view']({ workspaceId: ws.id });
    expect(owners(view, 'docs')).toEqual([one.id]);
  }, 120_000);

  it('lists plan tasks not yet started as planned ground', async () => {
    const ws = await host.handlers['workspace.open']({ path: repo });
    await host.handlers['plans.save']({
      workspaceId: ws.id,
      path: 'docs.yaml',
      create: true,
      plan: { version: 1, title: 'Docs', goal: 'Write docs', tasks: [{ id: 'T1', title: 'Guide', brief: '', paths: ['docs/**'], after: [], doneWhen: { checks: [], notes: '' } }] },
    });
    const view = await host.handlers['territory.view']({ workspaceId: ws.id });
    const id = 'plan:docs.yaml#T1';
    expect(view.owners.find((o) => o.id === id)).toMatchObject({ type: 'plan-task', title: 'T1 Guide', globs: ['docs/**'], plan: { path: 'docs.yaml', title: 'Docs', taskId: 'T1' } });
    expect(owners(view, 'docs', 'planned')).toEqual([id]);
    expect(forecast(['docs/guide.md'], view.owners, view.caseInsensitive).map((h) => [h.ownerId, h.kinds])).toEqual([[id, ['planned']]]);
  });

  it('shows an empty map for a repository without commits', async () => {
    const empty = join(root, 'empty');
    mkdirSync(empty);
    await git(['init', '-q', '-b', 'main'], { cwd: empty });
    const ws = await host.handlers['workspace.open']({ path: empty });
    const view = await host.handlers['territory.view']({ workspaceId: ws.id });
    expect(view).toMatchObject({ head: null, folders: [], owners: [], totalFiles: 0 });
  });
});
