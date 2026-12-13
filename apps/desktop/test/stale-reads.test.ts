import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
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
  root = mkdtempSync(join(tmpdir(), 'ade-stale-'));
  repo = join(root, 'repo');
  mkdirSync(repo);
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  await git(['config', 'user.name', 'T'], { cwd: repo });
  await git(['config', 'user.email', 't@example.invalid'], { cwd: repo });
  await git(['config', 'core.autocrlf', 'false'], { cwd: repo });
  for (const f of ['a.ts', 'b.ts', 'c.ts', 'd.ts']) writeFileSync(join(repo, f), `export const ${f[0]} = 1;\nexport const keep = true;\n`);
  mkdirSync(join(repo, 'src'));
  writeFileSync(join(repo, 'src', 'e.ts'), 'export const e = 1;\n');
  await git(['add', '-A'], { cwd: repo });
  await git(['commit', '-q', '-m', 'init'], { cwd: repo, env: ID });
  host = createHost({
    userData: join(root, 'userData'),
    node: { command: process.execPath, args: [] },
    nodeEnv: {},
    fakeAgentEntry: FAKE_AGENT_ENTRY,
  });
  host.staleReads.refreshMs = 0;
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
const found = (id: string) => host.repos.events.list(id).filter((e): e is SessionEventOf<'stale.found'> => e.type === 'stale.found');

async function start(prompt: string) {
  const ws = await host.handlers['workspace.open']({ path: repo });
  const s = await host.handlers['sessions.create']({ workspaceId: ws.id, agentId: 'fake', prompt: text(prompt), permissionProfile: 'ask', bringChanges: false });
  await waitFor(() => ended(s.id, 1));
  await host.staleReads.idle(s.id);
  return s;
}

async function commit(files: Record<string, string>) {
  for (const [f, body] of Object.entries(files)) writeFileSync(join(repo, f), body);
  await git(['add', '-A'], { cwd: repo });
  await git(['commit', '-q', '-m', 'upstream'], { cwd: repo, env: ID });
}

describe('PL-10 stale reads with the fake agent and real Git', () => {
  it('lists a read file changed in the checkout once, leaves own changes to Rebase, and clears after a rebase', async () => {
    const a = await start('read a.ts\nread d.ts:3\nedit b.ts export const b = 2;\nread b.ts\nreadlate src/e.ts');
    let view = await host.handlers['staleReads.get']({ sessionId: a.id, refresh: true });
    expect(view).toMatchObject({ applies: true, supported: true, entries: [], bothChanged: 0 });
    expect(view.readCount).toBe(4);

    // a.ts changes for real, b.ts too (the session changed it itself), d.ts only in whitespace.
    await commit({ 'a.ts': 'export const a = 2;\nexport const keep = true;\nexport const more = 3;\n', 'b.ts': 'export const b = 3;\n', 'd.ts': 'export   const d = 1;\nexport const keep = true;\n' });
    view = await host.handlers['staleReads.get']({ sessionId: a.id, refresh: true });
    expect(view.entries).toMatchObject([{ path: 'a.ts', source: 'checkout', committed: true, readTurn: 0, readCount: 1, added: 2, removed: 1, seen: false, otherSessionId: null }]);
    expect(view.bothChanged).toBe(1);
    expect(found(a.id)).toHaveLength(1);
    expect(found(a.id)[0]).toMatchObject({ turnId: host.repos.turns.list(a.id)[0]!.id, entries: [{ path: 'a.ts', source: 'checkout' }] });

    // Working it out again records nothing new.
    await host.handlers['staleReads.get']({ sessionId: a.id, refresh: true });
    await host.staleReads.idle(a.id);
    expect(found(a.id)).toHaveLength(1);

    const diff = await host.handlers['staleReads.diff']({ sessionId: a.id, path: 'a.ts' });
    expect(diff).toMatchObject({ binary: false, oldText: 'export const a = 1;\nexport const keep = true;\n' });
    expect(diff.newText).toContain('export const more = 3;');
    await expect(host.handlers['staleReads.diff']({ sessionId: a.id, path: 'c.ts' })).rejects.toMatchObject({ code: 'not_found' });

    const prompt = await host.handlers['staleReads.prompt']({ sessionId: a.id });
    expect(prompt.files).toBe(1);
    expect(prompt.text).toContain('- a.ts (read in turn 1): Changed in your checkout');
    expect(prompt.text).toContain('+export const more = 3;');
    // Drafting sends nothing.
    expect(host.repos.events.list(a.id).filter((e) => e.type === 'user.message')).toHaveLength(1);

    view = await host.handlers['staleReads.seen']({ sessionId: a.id, paths: ['a.ts'] });
    expect(view.entries).toMatchObject([{ path: 'a.ts', seen: true }]);
    expect(host.repos.events.list(a.id).filter((e) => e.type === 'stale.seen')).toHaveLength(1);

    // A newer version of the file counts again.
    await commit({ 'a.ts': 'export const a = 4;\n' });
    view = await host.handlers['staleReads.get']({ sessionId: a.id, refresh: true });
    expect(view.entries).toMatchObject([{ path: 'a.ts', seen: false }]);
    expect(found(a.id)).toHaveLength(2);

    await host.handlers['sessions.rebase']({ sessionId: a.id, askAgent: false });
    view = await host.handlers['staleReads.get']({ sessionId: a.id, refresh: true });
    expect(view.entries).toEqual([]);
  }, 60_000);

  it('names a landed session and a live one, and writes open stale reads to the land audit entry', async () => {
    const a = await start('read a.ts\nread c.ts\nedit notes.md A');
    const b = await start('edit a.ts export const a = 5;');
    const c = await start('edit c.ts export const c = 7;');
    await host.handlers['sessions.land']({ sessionId: b.id, mode: 'apply', files: ['a.ts'] });
    // A landing in the workspace recomputes the other sessions by itself.
    await waitFor(() => found(a.id).length > 0);
    await host.staleReads.idle(a.id);
    const view = await host.handlers['staleReads.get']({ sessionId: a.id, refresh: false });
    expect(view.entries.map((e) => [e.path, e.source, e.otherSessionId, e.committed])).toEqual([
      ['a.ts', 'landed', b.id, false],
      ['c.ts', 'live', c.id, true],
    ]);
    expect(view.entries[0]!.otherTitle).toBe(host.repos.sessions.require(b.id).title);

    await host.handlers['sessions.land']({ sessionId: a.id, mode: 'apply', files: ['notes.md'] });
    const entry = host.repos.audit.forSession(a.id, 'session.land.apply')[0]!;
    expect(entry.detail.staleReads).toEqual([`a.ts: Landed from another session (${view.entries[0]!.otherTitle})`, `c.ts: Being changed by a live session (${view.entries[1]!.otherTitle})`]);
    // Ended sessions show nothing.
    expect(await host.handlers['staleReads.get']({ sessionId: a.id, refresh: true })).toMatchObject({ applies: false, entries: [] });
  }, 60_000);

  it('drafts the upstream change of a file named like a pattern, not of the files the pattern matches', async () => {
    await commit({ '[ab].ts': 'export const ab = 1;\n' });
    const s = await start('read [ab].ts');
    await commit({ '[ab].ts': 'export const ab = 2;\n', 'a.ts': 'export const a = 99;\n' });
    const view = await host.handlers['staleReads.get']({ sessionId: s.id, refresh: true });
    expect(view.entries.map((e) => e.path)).toEqual(['[ab].ts']);
    const prompt = await host.handlers['staleReads.prompt']({ sessionId: s.id });
    expect(prompt.text).toContain('+export const ab = 2;');
    expect(prompt.text).not.toContain('a = 99');
  }, 30_000);

  it('says reads are not reported when the agent sends no read location', async () => {
    const s = await start('blindread a.ts\nsay done');
    expect(await host.handlers['staleReads.get']({ sessionId: s.id, refresh: true })).toMatchObject({ applies: true, supported: false, readCount: 0 });
  }, 30_000);
});
