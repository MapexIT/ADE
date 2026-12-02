import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LandingsView, Session, TryRun } from '@ade/contracts';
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

/** Fails with one tsc-style problem per file (a.txt, b.txt, c.txt) that contains BAD. */
const CHECK = `const f = require('fs');
let bad = 0;
['a.txt', 'b.txt', 'c.txt'].forEach((name, i) => {
  if (f.existsSync(name) && f.readFileSync(name, 'utf8').includes('BAD')) { bad++; console.log('src/' + name + '.ts(1,1): error TS900' + i + ': BAD in ' + name); }
});
process.exit(bad ? 1 : 0);
`;

/** b.txt has six lines, so a change to the first and one to the last merge without a conflict. */
const B = 'b\n2\n3\n4\n5\n6\n';

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ade-land-'));
  repo = join(root, 'repo');
  userData = join(root, 'userData');
  mkdirSync(repo);
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  await git(['config', 'user.name', 'T'], { cwd: repo });
  await git(['config', 'user.email', 't@example.invalid'], { cwd: repo });
  writeFileSync(join(repo, 'check.js'), CHECK);
  writeFileSync(join(repo, 'a.txt'), 'a\n');
  writeFileSync(join(repo, 'b.txt'), B);
  writeFileSync(join(repo, 'c.txt'), 'c\n');
  await git(['add', '-A'], { cwd: repo });
  await git(['commit', '-q', '-m', 'init'], { cwd: repo });
  host = createHost({ userData, node: { command: process.execPath, args: [] }, nodeEnv: {}, fakeAgentEntry: FAKE_AGENT_ENTRY });
  workspaceId = (await host.handlers['workspace.open']({ path: repo })).id;
});

afterEach(async () => {
  await host.dispose();
  removeTemp(root);
}, 60_000);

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

/** A ready session whose worktree gets `files`, landed into the checkout with Apply. */
async function landed(title: string, files: Record<string, string>): Promise<Session & { worktreePath: string }> {
  const s = await host.sessions.create({ workspaceId, agentId: 'fake', prompt: text('say ready'), permissionProfile: 'ask', title });
  await waitFor(() => host.repos.sessions.require(s.id).state === 'ready' && host.repos.turns.list(s.id).some((t) => t.endedAt));
  const live = host.repos.sessions.require(s.id) as Session & { worktreePath: string };
  for (const [path, content] of Object.entries(files)) writeFileSync(join(live.worktreePath, path), content);
  const res = await host.handlers['sessions.land']({ sessionId: s.id, mode: 'apply', files: Object.keys(files) });
  expect(res.how).toBe('clean');
  return live;
}

const view = () => host.handlers['landings.view']({ workspaceId });
const byTitle = (v: LandingsView, title: string) => v.landings.find((l) => l.title === title)!;
const cached = async () => git(['diff', '--cached', '--name-only'], { cwd: repo });
const read = (p: string) => readFileSync(join(repo, p), 'utf8').replace(/\r\n/g, '\n');
const finished = (): Promise<TryRun> => waitFor(async () => {
  const run = (await view()).run;
  return run && run.status !== 'running' ? run : null;
}, 60_000);

async function useCheck() {
  const id = host.repos.runs.saveUser({ workspaceId, name: 'typecheck', command: ['node', 'check.js'], cwd: '.' }).id;
  await host.handlers['checks.saveSettings']({ workspaceId, settings: { configIds: [id], afterTurn: false } });
  return id;
}

describe('RV-22 Landings', () => {
  it('follows two landings through changed since, committed, take back and land again, staging nothing', async () => {
    const k = await landed('Kestrel', { 'a.txt': 'a from Kestrel\n' });
    await landed('Heron', { 'b.txt': B.replace('b\n', 'b from Heron\n'), 'new.txt': 'new\n' });
    let v = await view();
    expect(v.branch).toBe('main');
    expect(v.landings.map((l) => l.title)).toEqual(['Heron', 'Kestrel']);
    expect(byTitle(v, 'Kestrel')).toMatchObject({ kind: 'apply', state: 'in-checkout', sentence: 'In your checkout, not committed', canTakeBack: true, canLandAgain: false, how: 'clean', checkoutBranch: 'main', sessionExists: true });
    expect(byTitle(v, 'Kestrel').files).toEqual([expect.objectContaining({ path: 'a.txt', state: 'as-landed', added: 1, removed: 1 })]);
    // A file of no session is attributed as such.
    writeFileSync(join(repo, 'mine.txt'), 'mine\n');
    v = await view();
    expect(v.summary).toEqual({ changed: 4, asLanded: 3, changedSince: 0, fromNoSession: 1 });

    // Editing a landed file: Changed since. Committing another: Committed with the commit.
    writeFileSync(join(repo, 'b.txt'), B.replace('b\n', 'b from Heron\n').replace('6\n', '6 and me\n'));
    await git(['add', 'new.txt'], { cwd: repo });
    await git(['commit', '-q', '-m', 'Add new'], { cwd: repo });
    v = await view();
    const heron = byTitle(v, 'Heron');
    expect(heron.files.find((f) => f.path === 'b.txt')!.state).toBe('changed-since');
    const committed = heron.files.find((f) => f.path === 'new.txt')!;
    expect(committed.state).toBe('committed');
    expect(committed.commit).toBe((await git(['rev-parse', 'HEAD'], { cwd: repo })).trim());
    expect(heron.sentence).toBe('Changed since it landed (1 of 2 files)');
    expect(v.summary).toMatchObject({ asLanded: 1, changedSince: 1, fromNoSession: 1 });

    // Take back Kestrel: the before-blob comes back, Heron's files and the user's file stay, nothing is staged.
    const preview = await host.handlers['landings.takeBackPreview']({ workspaceId, landingId: byTitle(v, 'Kestrel').id, direction: 'back' });
    expect(preview).toMatchObject({ blocked: null, files: [{ path: 'a.txt', verdict: 'clean', committed: null }] });
    const res = await host.handlers['landings.takeBack']({ workspaceId, landingId: byTitle(v, 'Kestrel').id, paths: ['a.txt'] });
    expect(res.files).toEqual([{ path: 'a.txt', how: 'clean', message: null }]);
    expect(read('a.txt')).toBe('a\n');
    expect(read('b.txt')).toBe(B.replace('b\n', 'b from Heron\n').replace('6\n', '6 and me\n'));
    expect(read('mine.txt')).toBe('mine\n');
    expect(await cached()).toBe('');
    expect(await git(['for-each-ref', '--format=%(refname)', `refs/ade/landings/${byTitle(v, 'Kestrel').id}/`], { cwd: repo })).toContain('before-take-back');
    v = await view();
    expect(byTitle(v, 'Kestrel')).toMatchObject({ state: 'taken-back', sentence: 'Taken back', canTakeBack: false, canLandAgain: true });

    // Take back a file that changed since, ticked: merged without staging, the user's line stays.
    const hRes = await host.handlers['landings.takeBack']({ workspaceId, landingId: heron.id, paths: ['b.txt'] });
    expect(hRes.files).toEqual([{ path: 'b.txt', how: 'three-way', message: null }]);
    expect(read('b.txt')).toBe(B.replace('6\n', '6 and me\n'));
    expect(await cached()).toBe('');

    // Land again works after the session's worktree is gone.
    await git(['worktree', 'remove', '--force', k.worktreePath], { cwd: repo });
    const again = await host.handlers['landings.takeBackPreview']({ workspaceId, landingId: byTitle(v, 'Kestrel').id, direction: 'again' });
    expect(again.files[0]!.verdict).toBe('clean');
    await host.handlers['landings.landAgain']({ workspaceId, landingId: byTitle(v, 'Kestrel').id, paths: ['a.txt'] });
    expect(read('a.txt')).toBe('a from Kestrel\n');
    v = await view();
    expect(byTitle(v, 'Kestrel').state).toBe('in-checkout');
    const audit = host.repos.audit.byActionPrefix(workspaceId, ['landing.'], 50).map((e) => e.action);
    expect(audit).toEqual(expect.arrayContaining(['landing.taken-back', 'landing.landed-again', 'landing.committed']));
    const patch = await host.handlers['landings.patch']({ workspaceId, landingId: byTitle(v, 'Kestrel').id, path: 'a.txt' });
    expect(patch.patch).toContain('+a from Kestrel');
    expect(patch.diff).toMatchObject({ oldText: 'a\n', newText: 'a from Kestrel\n', binary: false });
    expect(await cached()).toBe('');
  }, 90_000);

  it('lists landings from before the feature read-only and refuses to take them back', async () => {
    host.repos.audit.append({ workspaceId, sessionId: null, actor: 'user', action: 'session.land.apply', detail: { files: ['a.txt'], how: 'clean', agent: 'fake' } });
    const v = await view();
    expect(v.landings[0]).toMatchObject({ kind: 'legacy', canTakeBack: false, patchKept: false, readOnlyReason: 'Landed before Landings existed; cannot be taken back.' });
    await expect(host.handlers['landings.takeBackPreview']({ workspaceId, landingId: v.landings[0]!.id, direction: 'back' })).rejects.toThrow(/before Landings existed/);
  }, 30_000);

  it('finds the landing that broke a check, tries one without, and removes the temporary worktree every time', async () => {
    const configId = await useCheck();
    await landed('Kestrel', { 'a.txt': 'a fine\n' });
    await landed('Heron', { 'b.txt': B.replace('b\n', 'b BAD\n') });
    await landed('Wren', { 'c.txt': 'c fine\n' });
    const tmp = join(userData, 'landings-tmp');
    const before = await git(['status', '--porcelain'], { cwd: repo });

    let run = await host.handlers['landings.findCulprit']({ workspaceId, configIds: [configId] });
    expect(run.kind).toBe('culprit');
    run = await finished();
    expect(run.status).toBe('done');
    expect(run.with[0]!.side.exitCode).toBe(1);
    const v = await view();
    const verdictOf = (title: string) => run.outcomes.find((o) => o.landingIds[0] === byTitle(v, title).id)!.verdict;
    expect(verdictOf('Heron')).toBe('Passes without it');
    expect(verdictOf('Kestrel')).toBe('Fails without it too');
    expect(verdictOf('Wren')).toBe('Fails without it too');
    expect(run.verdict).toMatch(/^Heron's landing explains it/);
    expect(readdirSync(tmp)).toEqual([]);
    // The checkout and its index are exactly as they were.
    expect(await git(['status', '--porcelain'], { cwd: repo })).toBe(before);

    // Try without Heron alone: the failure is gone without it.
    await host.handlers['landings.tryWithout']({ workspaceId, landingIds: [byTitle(v, 'Heron').id], configIds: [configId] });
    run = await finished();
    expect(run.outcomes[0]!.checks[0]!.verdict).toBe('typecheck fails because of this landing');
    expect(run.outcomes[0]!.checks[0]!.rows).toEqual([expect.objectContaining({ verdict: 'gone' })]);
    expect(readdirSync(tmp)).toEqual([]);

    // A failing setup still removes the worktree; so does a cancel.
    mkdirSync(join(repo, '.ade'));
    writeFileSync(join(repo, '.ade', 'workspace.yaml'), 'setup:\n  - ["node", "-e", "process.exit(3)"]\n');
    await host.handlers['landings.tryWithout']({ workspaceId, landingIds: [byTitle(v, 'Wren').id], configIds: [configId] });
    run = await finished();
    expect(run.status).toBe('failed');
    expect(run.error).toMatch(/Setup command failed/);
    expect(readdirSync(tmp)).toEqual([]);
    writeFileSync(join(repo, '.ade', 'workspace.yaml'), 'setup:\n  - ["node", "-e", "setTimeout(() => {}, 60000)"]\n');
    await host.handlers['landings.tryWithout']({ workspaceId, landingIds: [byTitle(v, 'Wren').id], configIds: [configId] });
    await waitFor(() => readdirSync(tmp).length > 0);
    await host.handlers['landings.cancel']({ workspaceId });
    expect((await view()).run!.status).toBe('cancelled');
    expect(readdirSync(tmp)).toEqual([]);
    expect(existsSync(join(repo, 'b.txt'))).toBe(true);
    expect(await git(['worktree', 'list', '--porcelain'], { cwd: repo })).not.toContain('landings-tmp');
  }, 120_000);
});
