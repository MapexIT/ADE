import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import { removeTemp } from './cleanup.ts';

let root: string;
let repo: string;
let host: Host;

const call = (name: string) => `const user = getUser(id);`.replace('getUser', name);
const base: Record<string, string> = {
  'src/api.ts': 'export function getUser(id: string) {\n  return db.find(id);\n}\n',
  'src/a.ts': `import { getUser } from './api';\n\nexport const a = (id: string) => {\n  ${call('getUser')}\n  return user;\n};\n`,
  'src/b.ts': `export const b = (id: string) => {\n  ${call('getUser')}\n  return user.name;\n};\n`,
  'src/c.ts': `// getUser is the old name\nexport const c = (id: string) => {\n  ${call('getUser')}\n  return 1;\n};\n\nexport const limit = 10;\n`,
  'src/d.ts': `export const d = (id: string) => {\n  ${call('getUser')}\n  return 2;\n};\n`,
  'src/odd.ts': `export const odd = (id: string) => {\n  const user = getUser(id, { timeout: 5 });\n  return user;\n};\n`,
  'src/missed.ts': `export const missed = (id: string) => getUser(id);\n`,
};
/** The session's version: a rename everywhere but missed.ts, odd.ts also renames an option, c.ts also changes a limit. */
const renamed: Record<string, string> = {
  'src/api.ts': base['src/api.ts']!.replace('getUser', 'fetchUser'),
  'src/a.ts': `import { fetchUser } from './api';\n\nexport const a = (id: string) => {\n  ${call('fetchUser')}\n  return user;\n};\n`,
  'src/b.ts': base['src/b.ts']!.replace('getUser', 'fetchUser'),
  'src/c.ts': base['src/c.ts']!.replace('getUser(id)', 'fetchUser(id)').replace('limit = 10', 'limit = 20'),
  'src/d.ts': base['src/d.ts']!.replace('getUser', 'fetchUser'),
  'src/odd.ts': base['src/odd.ts']!.replace('getUser(id, { timeout: 5 })', 'fetchUser(id, { timeoutMs: 5 })'),
};
const esc = (s: string) => s.replace(/\n/g, '\\n');
const prompt = (files: Record<string, string>) =>
  Object.entries(files)
    .map(([p, c]) => `edit ${p} ${esc(c)}`)
    .join('\n');

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ade-rv23-'));
  repo = join(root, 'repo');
  mkdirSync(join(repo, 'src'), { recursive: true });
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  await git(['config', 'user.name', 'T'], { cwd: repo });
  await git(['config', 'user.email', 't@example.invalid'], { cwd: repo });
  await git(['config', 'core.autocrlf', 'false'], { cwd: repo });
  for (const [p, c] of Object.entries(base)) writeFileSync(join(repo, p), c);
  writeFileSync(join(repo, 'big.txt'), Array.from({ length: 10_000 }, (_, i) => `line ${i}`).join('\n') + '\n');
  await git(['add', '-A'], { cwd: repo });
  await git(['commit', '-q', '-m', 'init'], { cwd: repo });
  host = createHost({ userData: join(root, 'userData'), node: { command: process.execPath, args: [] }, nodeEnv: {}, fakeAgentEntry: FAKE_AGENT_ENTRY });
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
const ready = (id: string, turns = 1) =>
  waitFor(() => host.repos.sessions.require(id).state === 'ready' && host.repos.turns.list(id).filter((t) => t.endedAt).length >= turns);
const start = async (p: string) => {
  const ws = await host.handlers['workspace.open']({ path: repo });
  const session = await host.sessions.create({ workspaceId: ws.id, agentId: 'fake', prompt: text(p), permissionProfile: 'ask' });
  await ready(session.id);
  return session;
};
const states = async (id: string) => Object.fromEntries((await host.handlers['sessions.reviewProgress']({ sessionId: id })).files.map((f) => [f.path, f.state]));

describe('RV-23 repeated changes (host)', () => {
  it('groups a rename, lists the odd one and what was left behind, and feeds review progress', async () => {
    const { id } = await start(prompt(renamed));
    const view = await host.handlers['repeats.get']({ sessionId: id });
    const rename = view.groups.find((g) => g.kind === 'replacement' && g.replacements[0]?.from === 'getUser')!;
    expect(rename).toMatchObject({ replacements: [{ from: 'getUser', to: 'fetchUser' }], state: 'not-reviewed', canLookBehind: true });
    // api, b, c, d and the call in a; a's import is one more place of the same edit.
    expect(rename.places.map((p) => `${p.path}:${p.newLine}`).sort()).toEqual(['src/a.ts:1', 'src/a.ts:4', 'src/api.ts:1', 'src/b.ts:2', 'src/c.ts:3', 'src/d.ts:2']);
    expect(rename.odd.map((o) => [o.path, o.extra])).toEqual([['src/odd.ts', 'also changes `timeout` to `timeoutMs`']]);
    // c.ts also changes its limit, so marking the group finishes api, a, b and d only.
    expect(rename.finishes).toBe(4);
    expect(view.rest.find((r) => r.path === 'src/c.ts')).toEqual({ path: 'src/c.ts', lines: [7] });
    expect(view.rest.find((r) => r.path === 'src/b.ts')).toEqual({ path: 'src/b.ts', lines: [] });
    expect(view).toMatchObject({ coveredLines: 12, skipped: { hunks: 0, files: 0 } });
    expect(view.changedLines).toBe(16);

    const behind = await host.handlers['repeats.leftBehind']({ sessionId: id, groupId: rename.id });
    expect(behind.name).toBe('getUser');
    expect(behind.places.map((p) => [p.path, p.line, p.inChangedFile]).sort()).toEqual([
      ['src/c.ts', 1, true],
      ['src/missed.ts', 1, false],
    ]);
    expect(behind.cut).toBe(false);

    // d.ts was already reviewed by hand: the group does not claim it, and Unmark leaves it.
    const progress = await host.handlers['sessions.reviewProgress']({ sessionId: id });
    const d = progress.files.find((f) => f.path === 'src/d.ts')!;
    await host.handlers['sessions.markReviewed']({ sessionId: id, files: [{ path: d.path, fingerprint: d.fingerprint }] });

    const marked = await host.handlers['repeats.mark']({ sessionId: id, groupId: rename.id, placeIds: rename.places.map((p) => p.id), on: true });
    expect(marked.groups.find((g) => g.id === rename.id)).toMatchObject({ state: 'reviewed', finishes: 0 });
    expect(await states(id)).toEqual({
      'src/a.ts': 'reviewed',
      'src/api.ts': 'reviewed',
      'src/b.ts': 'reviewed',
      'src/c.ts': 'unreviewed',
      'src/d.ts': 'reviewed',
      'src/odd.ts': 'unreviewed',
    });
    const ev = host.repos.events.listOfTypes(id, ['repeats.reviewed']);
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ groupId: rename.id, on: true });
    expect((ev[0] as { filesMarked: string[] }).filesMarked.sort()).toEqual(['src/a.ts', 'src/api.ts', 'src/b.ts']);

    const unmarked = await host.handlers['repeats.mark']({ sessionId: id, groupId: rename.id, placeIds: rename.places.map((p) => p.id), on: false });
    expect(unmarked.groups.find((g) => g.id === rename.id)!.state).toBe('not-reviewed');
    expect(await states(id)).toMatchObject({ 'src/a.ts': 'unreviewed', 'src/api.ts': 'unreviewed', 'src/b.ts': 'unreviewed', 'src/d.ts': 'reviewed' });
  }, 60_000);

  it('makes an edited place unreviewed again, with RV-15 showing the file as changed since review', async () => {
    const { id } = await start(prompt(renamed));
    const view = await host.handlers['repeats.get']({ sessionId: id });
    const rename = view.groups.find((g) => g.kind === 'replacement')!;
    await host.handlers['repeats.mark']({ sessionId: id, groupId: rename.id, placeIds: rename.places.map((p) => p.id), on: true });
    await host.sessions.prompt(id, text(prompt({ 'src/b.ts': base['src/b.ts']!.replace('getUser(id)', 'fetchUser(id, true)') })));
    await ready(id, 2);
    const after = await host.handlers['repeats.get']({ sessionId: id });
    const g = after.groups.find((x) => x.id === rename.id)!;
    expect(g).toMatchObject({ state: 'changed-since', changed: 1 });
    expect(g.places.map((p) => p.path)).not.toContain('src/b.ts');
    expect((await states(id))['src/b.ts']).toBe('changed');
    // Marking again settles it.
    const again = await host.handlers['repeats.mark']({ sessionId: id, groupId: g.id, placeIds: g.places.map((p) => p.id), on: true });
    expect(again.groups.find((x) => x.id === g.id)).toMatchObject({ state: 'reviewed', changed: 0 });
    // The same view twice comes from the cache (same base and tree).
    expect((await host.handlers['repeats.get']({ sessionId: id })).tree).toBe(after.tree);
    await expect(host.handlers['repeats.leftBehind']({ sessionId: id, groupId: 'nope' })).rejects.toMatchObject({ code: 'not_found' });
    await expect(host.handlers['repeats.mark']({ sessionId: id, groupId: 'nope', placeIds: [], on: true })).rejects.toMatchObject({ code: 'not_found' });
  }, 60_000);

  it('says what it left out beyond 4 000 changes', async () => {
    const session = await start('say nothing to change');
    // Every other line of a 10 000-line file changes: 5 000 hunks, written straight into the worktree.
    const wt = host.repos.sessions.require(session.id).worktreePath!;
    writeFileSync(join(wt, 'big.txt'), Array.from({ length: 10_000 }, (_, i) => (i % 2 ? `line ${i}` : `row ${i}`)).join('\n') + '\n');
    const view = await host.handlers['repeats.get']({ sessionId: session.id });
    expect(view.skipped).toEqual({ hunks: 1_000, files: 0 });
    expect(view.groups.map((g) => [g.kind, g.places.length])).toEqual([['replacement', 4_000]]);
    // big.txt has changes that were not looked at, so the group never finishes it.
    expect(view.groups[0]!.finishes).toBe(0);
  }, 60_000);
});
