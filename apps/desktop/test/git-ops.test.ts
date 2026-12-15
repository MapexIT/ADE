import { GitName, GitOp, GitRev, type GitOp as Op, type Session } from '@ade/contracts';
import { git } from '@ade/git';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GitOpsService, labelOf, parseBlame } from '../src/host/git-ops.ts';
import type { Repositories } from '../src/host/repositories.ts';

// Each test runs dozens of Git commands, which are slow to start on Windows while the whole suite runs.
vi.setConfig({ testTimeout: 120_000 });

/** HI-18 over real repositories in temporary folders. No network: the "remote" is a bare repository on disk. */
let top: string;
let repo: string;
let sessions: Session[];
let active: Set<string>;
let trial: string | null;
let service: GitOpsService;

const sh = (...args: string[]) => execFileSync('git', args, { cwd: repo, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const write = (path: string, text: string) => writeFileSync(join(repo, path), text);
const read = (path: string) => readFileSync(join(repo, path), 'utf8').replace(/\r\n/g, '\n');
const commit = (path: string, text: string, message: string) => {
  write(path, text);
  sh('add', '-A');
  sh('commit', '-q', '-m', message);
  return sh('rev-parse', 'HEAD');
};
const run = (op: Op, worktree: string | null = null) => service.run('ws', worktree, GitOp.parse(op));
const state = (worktree: string | null = null) => service.state('ws', worktree);
const undoLast = async () => service.undo('ws', null, (await state()).undo!.id);
const subjects = () => sh('log', '--format=%s').split('\n');
const status = () => sh('status', '--porcelain').split('\n').filter(Boolean);
const COMMIT = { kind: 'commit', amend: false, all: false, signoff: false, allowEmpty: false, noVerify: false } as const;

const makeService = () =>
  new GitOpsService({
    repos: {
      workspaces: { get: (id: string) => (id === 'ws' ? { id, rootPath: repo } : undefined) },
      sessions: { list: () => sessions },
      audit: { append: () => undefined },
    } as unknown as Repositories,
    dir: join(top, 'journal'),
    hasActiveTurn: (id) => active.has(id),
    trialReason: () => trial,
    changed: () => undefined,
  });

beforeEach(() => {
  top = realpathSync.native(mkdtempSync(join(tmpdir(), 'ade-gitops-')));
  repo = join(top, 'repo');
  mkdirSync(repo);
  sh('init', '-q', '-b', 'main');
  sh('config', 'user.name', 'Test');
  sh('config', 'user.email', 'test@example.invalid');
  sh('config', 'core.autocrlf', 'false');
  commit('a.txt', 'one\ntwo\nthree\n', 'first');
  sessions = [];
  active = new Set();
  trial = null;
  service = makeService();
});
afterEach(() => rmSync(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

describe('HI-18 names', () => {
  it('refuses names and revisions that Git would read as options or that it does not allow', () => {
    for (const bad of ['-D', '--force', 'a b', 'a..b', 'x.lock', 'a~1', '', '/a', 'a/', 'a\nb', '@{u}']) expect(GitName.safeParse(bad).success, bad).toBe(false);
    for (const good of ['main', 'feature/login', 'origin/main', 'v1.2.3', 'bővítés']) expect(GitName.safeParse(good).success, good).toBe(true);
    for (const bad of ['--output=x', 'a b', '']) expect(GitRev.safeParse(bad).success, bad).toBe(false);
    for (const good of ['HEAD~2', 'stash@{1}', 'origin/main', 'abc1234']) expect(GitRev.safeParse(good).success, good).toBe(true);
    expect(GitOp.safeParse({ kind: 'remote-add', name: 'x', url: 'ext::sh -c touch% x' }).success).toBe(false);
  });
  it('never shows a password typed in an address', () => {
    expect(labelOf({ kind: 'command', line: 'git fetch https://me:secret@example.invalid/x.git' })).toBe('git fetch https://example.invalid/x.git');
  });
});

describe('HI-18 working files', () => {
  it('stages, unstages, commits and takes a commit back, with awkward names', async () => {
    write('a [1].txt', 'x\n');
    write('á b.txt', 'y\n');
    await run({ kind: 'stage', paths: ['a [1].txt', 'á b.txt'] });
    expect((await state()).files.map((f) => [f.path, f.staged, f.unstaged])).toEqual([['a [1].txt', 'A', null], ['á b.txt', 'A', null]]);
    await run({ kind: 'unstage', paths: ['a [1].txt'] });
    expect((await state()).files.find((f) => f.path === 'a [1].txt')?.unstaged).toBe('?');
    const res = await run({ ...COMMIT, message: 'Add one\n\n# not a comment' });
    expect(res).toMatchObject({ status: 'done' });
    expect(sh('log', '-1', '--format=%B')).toBe('Add one\n\n# not a comment');
    await run({ kind: 'undo-commit' });
    expect(subjects()).toEqual(['first']);
    expect((await state()).files.find((f) => f.path === 'á b.txt')?.staged).toBe('A');
  });

  it('discards a change and an untracked file, and undo puts both back', async () => {
    write('a.txt', 'changed\n');
    write('new.txt', 'mine\n');
    await run({ kind: 'discard', paths: ['a.txt', 'new.txt'] });
    expect(status()).toEqual([]);
    expect(existsSync(join(repo, 'new.txt'))).toBe(false);
    await undoLast();
    expect(read('a.txt')).toBe('changed\n');
    expect(read('new.txt')).toBe('mine\n');
  });

  it('undoes staging without touching files edited since', async () => {
    write('a.txt', 'staged\n');
    await run({ kind: 'stage', paths: [] });
    write('a.txt', 'edited after\n');
    await undoLast();
    expect(sh('diff', '--cached')).toBe('');
    expect(read('a.txt')).toBe('edited after\n');
    await service.undo('ws', null, (await state()).redo!.id);
    expect(sh('show', ':a.txt')).toBe('staged');
  });

  it('stages and discards single lines, and refuses when the diff is out of date', async () => {
    write('a.txt', 'one\nTWO\nthree\nfour\n');
    const diff = await service.workingDiff('ws', null, 'a.txt', null, false);
    const index = (line: string) => diff.patch.split('\n').indexOf(line);
    await run({ kind: 'lines', path: 'a.txt', action: 'stage', diffId: diff.id, lines: [index('+four')] });
    expect(sh('show', ':a.txt')).toBe('one\ntwo\nthree\nfour');
    await expect(run({ kind: 'lines', path: 'a.txt', action: 'stage', diffId: diff.id, lines: [1] })).rejects.toThrow(/changed since/);
    const staged = await service.workingDiff('ws', null, 'a.txt', null, true);
    await run({ kind: 'lines', path: 'a.txt', action: 'unstage', diffId: staged.id, lines: [staged.patch.split('\n').indexOf('+four')] });
    expect(sh('diff', '--cached')).toBe('');
    const again = await service.workingDiff('ws', null, 'a.txt', null, false);
    const at = (l: string) => again.patch.split('\n').indexOf(l);
    await run({ kind: 'lines', path: 'a.txt', action: 'discard', diffId: again.id, lines: [at('-two'), at('+TWO')] });
    expect(read('a.txt')).toBe('one\ntwo\nthree\nfour\n');
  });
});

describe('HI-18 branches and undo', () => {
  it('creates, switches, renames and deletes a branch, and undoes each in turn', async () => {
    await run({ kind: 'branch-create', name: 'topic', from: null, checkout: true });
    const tip = commit('b.txt', 'b\n', 'on topic');
    await run({ kind: 'switch', branch: 'main' });
    await run({ kind: 'branch-rename', from: 'topic', to: 'topic-2' });
    const refused = await run({ kind: 'branch-delete', branches: ['topic-2'], force: false });
    expect(refused).toMatchObject({ status: 'failed', message: expect.stringContaining('not fully merged') });
    await run({ kind: 'branch-delete', branches: ['topic-2'], force: true });
    expect(sh('branch', '--list')).toBe('* main');
    await undoLast();
    expect(sh('rev-parse', 'topic-2')).toBe(tip);
    await undoLast();
    expect(sh('rev-parse', 'topic')).toBe(tip);
    await undoLast();
    expect(sh('rev-parse', '--abbrev-ref', 'HEAD')).toBe('topic');
    expect(read('b.txt')).toBe('b\n');
    expect(status()).toEqual([]);
  });

  it('undoes a hard reset with uncommitted work in it, and redo does it again', async () => {
    const first = sh('rev-parse', 'HEAD');
    const second = commit('b.txt', 'b\n', 'second');
    write('a.txt', 'not committed\n');
    write('b.txt', 'staged\n');
    sh('add', 'b.txt');
    await run({ kind: 'reset', rev: first, mode: 'hard' });
    expect(read('a.txt')).toBe('one\ntwo\nthree\n');
    await undoLast();
    expect(sh('rev-parse', 'HEAD')).toBe(second);
    expect(read('a.txt')).toBe('not committed\n');
    expect(sh('show', ':b.txt')).toBe('staged');
    const { redo } = await state();
    await service.undo('ws', null, redo!.id);
    expect(sh('rev-parse', 'HEAD')).toBe(first);
    expect(existsSync(join(repo, 'b.txt'))).toBe(false);
  });

  it('undoes and redoes several actions in a row, past a fetch and a command that only looks', async () => {
    await run({ ...COMMIT, message: 'A', allowEmpty: true });
    await run({ ...COMMIT, message: 'B', allowEmpty: true });
    await run({ kind: 'command', line: 'log -1' });
    await undoLast();
    expect(subjects()).toEqual(['A', 'first']);
    await undoLast();
    expect(subjects()).toEqual(['first']);
    const redo = async () => service.undo('ws', null, (await state()).redo!.id);
    await redo();
    expect(subjects()).toEqual(['A', 'first']);
    await redo();
    expect(subjects()).toEqual(['B', 'A', 'first']);
    expect((await state()).redo).toBeNull();
    await undoLast();
    expect(subjects()).toEqual(['A', 'first']);
  });

  it('refuses to undo over newer work, and still can after a restart', async () => {
    await run({ ...COMMIT, message: 'empty', allowEmpty: true });
    const { undo } = await state();
    service = makeService(); // ADE was closed and opened again
    expect((await state()).undo).toEqual(undo);
    commit('c.txt', 'c\n', 'later');
    await expect(service.undo('ws', null, undo!.id)).rejects.toThrow(/changed since/);
    expect(subjects()).toEqual(['later', 'empty', 'first']);
  });

  it('forecasts a merge without touching a file, then merges with a conflict, resolves it and undoes it all', async () => {
    sh('switch', '-q', '-c', 'topic');
    commit('a.txt', 'one\ntheirs\nthree\n', 'theirs');
    sh('switch', '-q', 'main');
    const mine = commit('a.txt', 'one\nours\nthree\n', 'ours');
    expect(await service.forecast('ws', null, 'merge', 'topic')).toMatchObject({ commits: 1, fastForward: false, conflicts: ['a.txt'] });
    expect(status()).toEqual([]);
    const res = await run({ kind: 'merge', rev: 'topic', mode: 'auto', message: null });
    expect(res).toMatchObject({ status: 'conflicts', conflicts: ['a.txt'] });
    expect(await state()).toMatchObject({ operation: { kind: 'merge' }, files: [{ path: 'a.txt', conflict: 'Changed on both sides' }], undo: null });
    expect((await service.workingDiff('ws', null, 'a.txt', null, false)).patch).toContain('\n@@ -1,3 +1,7 @@\n one\n+<<<<<<< HEAD\n ours\n+=======\n+theirs\n');
    await expect(run({ kind: 'resolve', paths: ['a.txt'], side: 'as-is' })).rejects.toThrow(/conflict markers/);
    await run({ kind: 'resolve', paths: ['a.txt'], side: 'theirs' });
    expect(await run({ kind: 'continue' })).toMatchObject({ status: 'done', message: 'Finished the merge.' });
    expect(read('a.txt')).toBe('one\ntheirs\nthree\n');
    expect((await state()).undo?.label).toBe('Merge topic');
    await undoLast();
    expect(sh('rev-parse', 'HEAD')).toBe(mine);
    expect(read('a.txt')).toBe('one\nours\nthree\n');
    expect(status()).toEqual([]);
  });

  it('aborts a rebase that stopped', async () => {
    sh('switch', '-q', '-c', 'topic');
    const tip = commit('a.txt', 'theirs\n', 'theirs');
    sh('switch', '-q', 'main');
    commit('a.txt', 'ours\n', 'ours');
    sh('switch', '-q', 'topic');
    expect((await run({ kind: 'rebase', onto: 'main', autostash: true })).status).toBe('conflicts');
    expect((await state()).operation).toMatchObject({ kind: 'rebase', step: 1, total: 1 });
    expect((await run({ kind: 'abort' })).status).toBe('done');
    expect(sh('rev-parse', 'HEAD')).toBe(tip);
  });
});

describe('HI-18 commits', () => {
  it('edits history: reorder, reword, squash and drop in one go, keeping uncommitted work', async () => {
    const b = commit('b.txt', 'b\n', 'add b');
    const c = commit('c.txt', 'c\n', 'add c');
    const d = commit('d.txt', 'd\n', 'add d');
    const e = commit('e.txt', 'e\n', 'add e');
    write('a.txt', 'still mine\n');
    const plan = await service.rebasePlan('ws', null, b);
    expect(plan).toMatchObject({ refused: null, commits: [{ hash: b, pushed: false }, { hash: c }, { hash: d }, { hash: e }] });
    const res = await run({
      kind: 'rebase-plan',
      head: plan.head,
      base: plan.base,
      steps: [
        { hash: d, action: 'pick', message: null },
        { hash: b, action: 'reword', message: 'Add "b" & $HOME `x` %PATH%\n\nWith a body.' },
        { hash: c, action: 'squash', message: 'b and c' },
        { hash: e, action: 'drop', message: null },
      ],
    });
    expect(res, res.output).toMatchObject({ status: 'done' });
    expect(subjects()).toEqual(['b and c', 'add d', 'first']);
    expect(existsSync(join(repo, 'c.txt'))).toBe(true);
    expect(existsSync(join(repo, 'e.txt'))).toBe(false);
    expect(read('a.txt')).toBe('still mine\n');
    await undoLast();
    expect(sh('rev-parse', 'HEAD')).toBe(e);
    expect(read('a.txt')).toBe('still mine\n');
    // The new message goes in as it was typed: no shell reads it.
    await run({ kind: 'rebase-plan', head: plan.head, base: plan.base, steps: [b, c, d, e].map((hash) => ({ hash, action: hash === b ? ('reword' as const) : ('pick' as const), message: hash === b ? 'Add "b" & $HOME `x` %PATH%' : null })) });
    expect(subjects().at(-2)).toBe('Add "b" & $HOME `x` %PATH%');
  });

  it('edits the root commit, and refuses a range with a merge or a commit of another branch', async () => {
    const first = sh('rev-parse', 'HEAD');
    const second = commit('b.txt', 'b\n', 'second');
    await run({ kind: 'rebase-plan', head: second, base: null, steps: [{ hash: first, action: 'reword', message: 'the beginning' }, { hash: second, action: 'pick', message: null }] });
    expect(subjects()).toEqual(['second', 'the beginning']);
    sh('switch', '-q', '-c', 'side');
    const side = commit('s.txt', 's\n', 'side');
    sh('switch', '-q', 'main');
    expect((await service.rebasePlan('ws', null, side)).refused).toMatch(/not part of the branch/);
    sh('merge', '-q', '--no-ff', '-m', 'merge', 'side');
    expect((await service.rebasePlan('ws', null, sh('rev-parse', 'HEAD~1'))).refused).toMatch(/merge/);
  });

  it('cherry-picks and reverts, a merge included', async () => {
    sh('switch', '-q', '-c', 'side');
    const side = commit('s.txt', 's\n', 'side');
    sh('switch', '-q', 'main');
    await run({ kind: 'cherry-pick', hashes: [side], recordOrigin: true, noCommit: false });
    expect(sh('log', '-1', '--format=%B')).toContain(`cherry picked from commit ${side}`);
    sh('reset', '-q', '--hard', 'HEAD~1');
    sh('merge', '-q', '--no-ff', '-m', 'merge side', 'side');
    await run({ kind: 'revert', hashes: [sh('rev-parse', 'HEAD')], noCommit: false });
    expect(existsSync(join(repo, 's.txt'))).toBe(false);
    expect(subjects()[0]).toBe('Revert "merge side"');
  });

  it('finds the first bad commit by bisecting', async () => {
    const good = sh('rev-parse', 'HEAD');
    for (let i = 0; i < 4; i++) commit('n.txt', `${i}\n`, `n${i}`);
    const bad = sh('rev-parse', 'HEAD');
    expect((await run({ kind: 'bisect-start', bad, good })).message).toMatch(/say Good or Bad/);
    expect((await state()).operation?.kind).toBe('bisect');
    let last = '';
    for (let i = 0; i < 4 && !last.startsWith('Found'); i++) last = (await run({ kind: 'bisect-mark', as: Number(read('n.txt')) >= 2 ? 'bad' : 'good' })).message;
    expect(last).toContain(sh('rev-parse', '--short=7', 'main~1'));
    await run({ kind: 'bisect-reset' });
    expect(sh('rev-parse', '--abbrev-ref', 'HEAD')).toBe('main');
  });
});

describe('HI-18 stashes, tags, remotes and worktrees', () => {
  it('stashes with untracked files, drops, undoes the drop, and pops', async () => {
    write('a.txt', 'work\n');
    write('new.txt', 'new\n');
    await run({ kind: 'stash-push', message: 'half done', untracked: true, keepIndex: false, paths: [] });
    expect(status()).toEqual([]);
    const [stash] = (await state()).stashes;
    expect(stash?.message).toContain('half done');
    await run({ kind: 'stash-drop', sha: stash!.sha });
    expect((await state()).stashes).toEqual([]);
    await undoLast();
    expect((await state()).stashes).toMatchObject([{ sha: stash!.sha }]);
    await run({ kind: 'stash-apply', sha: stash!.sha, pop: true });
    expect(read('a.txt')).toBe('work\n');
    expect(read('new.txt')).toBe('new\n');
    expect((await state()).stashes).toEqual([]);
  });

  it('adds a remote, pushes, fetches, pulls, and will not force over work it has not seen', async () => {
    const bare = join(top, 'remote.git');
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare], { windowsHide: true });
    await run({ kind: 'remote-add', name: 'origin', url: bare });
    const push = { kind: 'push', remote: 'origin', branch: 'main', remoteBranch: 'main', setUpstream: true, force: false, tags: false } as const;
    expect((await run(push)).status).toBe('done');
    expect(await state()).toMatchObject({ upstream: 'origin/main', ahead: 0, behind: 0 });
    const other = join(top, 'other');
    execFileSync('git', ['clone', '-q', bare, other], { windowsHide: true });
    execFileSync('git', ['-c', 'user.name=O', '-c', 'user.email=o@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'from elsewhere'], { cwd: other, windowsHide: true });
    execFileSync('git', ['push', '-q'], { cwd: other, windowsHide: true });
    await run({ kind: 'commit', message: 'mine', amend: false, all: false, signoff: false, allowEmpty: true, noVerify: false });
    expect((await run(push)).status).toBe('failed');
    expect((await run({ ...push, force: true })).status).toBe('failed');
    expect((await run({ kind: 'pull', mode: 'rebase', autostash: true })).status).toBe('done');
    expect(subjects()).toEqual(['mine', 'from elsewhere', 'first']);
    expect((await run(push)).status).toBe('done');
    await run({ kind: 'tag-create', name: 'v1', rev: 'HEAD', message: 'Version 1' });
    await run({ kind: 'push-tag', remote: 'origin', tag: 'v1' });
    expect(await state()).toMatchObject({ tags: [{ name: 'v1', annotated: true }] });
    await run({ kind: 'remote-tag-delete', remote: 'origin', tag: 'v1' });
    expect(execFileSync('git', ['tag'], { cwd: bare, windowsHide: true, encoding: 'utf8' })).toBe('');
  });

  it('adds, locks, moves and removes worktrees, acts inside one, and keeps files removed by force', async () => {
    const path = join(top, 'wt one');
    await run({ kind: 'worktree-add', path, branch: 'wt', newBranch: true, from: null });
    const wt = (await state()).worktrees[1]!;
    expect(wt).toMatchObject({ branch: 'wt', main: false, locked: null });
    writeFileSync(join(path, 'in-wt.txt'), 'x\n');
    await run({ kind: 'stage', paths: [] }, wt.path);
    expect((await state(wt.path)).files).toMatchObject([{ path: 'in-wt.txt', staged: 'A' }]);
    expect((await state()).files).toEqual([]);
    await run({ kind: 'worktree-lock', path, reason: 'on a USB drive' });
    expect((await state()).worktrees[1]?.locked).toBe('on a USB drive');
    await run({ kind: 'worktree-unlock', path });
    await run({ kind: 'worktree-move', path, to: join(top, 'moved') });
    expect((await run({ kind: 'worktree-remove', path: join(top, 'moved'), force: false })).status).toBe('failed');
    const gone = await run({ kind: 'worktree-remove', path: join(top, 'moved'), force: true });
    const kept = /commit ([0-9a-f]{7})/.exec(gone.message)![1]!;
    expect(sh('show', `${kept}:in-wt.txt`)).toBe('x');
    await expect(state(join(top, 'elsewhere'))).rejects.toThrow(/not a worktree/);
  });
});

describe('HI-18 guards', () => {
  const session = (over: Partial<Session>) => ({ id: 's1', title: 'Login', state: 'ready', branch: null, worktreePath: null, inPlace: false, ...over }) as Session;

  it("protects a session's branch and worktree, and waits while its agent works", async () => {
    const path = join(top, 'session');
    sh('worktree', 'add', '-q', '-b', 'ade/login', path);
    sessions = [session({ branch: 'ade/login', worktreePath: path })];
    await expect(run({ kind: 'branch-delete', branches: ['ade/login'], force: true })).rejects.toThrow(/belongs to the session "Login"/);
    await expect(run({ kind: 'worktree-remove', path, force: true })).rejects.toThrow(/belongs to the session/);
    await expect(run({ kind: 'reset', rev: 'HEAD', mode: 'hard' }, path)).rejects.toThrow(/its review is measured/);
    writeFileSync(join(path, 'x.txt'), 'x\n');
    expect((await run({ kind: 'stage', paths: [] }, path)).status).toBe('done');
    active.add('s1');
    await expect(run({ kind: 'unstage', paths: [] }, path)).rejects.toThrow(/agent is working/);
    expect((await state(path)).blocked).toMatch(/agent is working/);
    expect((await run({ kind: 'branch-create', name: 'free', from: null, checkout: false })).status).toBe('done');
  });

  it("does not take an agent's commits as part of another action", async () => {
    const path = join(top, 'session');
    sh('worktree', 'add', '-q', '-b', 'ade/login', path);
    sessions = [session({ branch: 'ade/login', worktreePath: path })];
    await run({ kind: 'tag-create', name: 'v1', rev: 'HEAD', message: null });
    execFileSync('git', ['commit', '-q', '--allow-empty', '-m', 'agent'], { cwd: path, windowsHide: true });
    write('a.txt', 'edited since\n');
    await undoLast();
    expect(sh('tag')).toBe('');
    expect(sh('log', '-1', '--format=%s', 'ade/login')).toBe('agent');
    expect(read('a.txt')).toBe('edited since\n');
  });

  it('leaves the checkout alone while a trial shows in it', async () => {
    trial = 'Your checkout is showing a trial.';
    write('a.txt', 'x\n');
    await expect(run({ kind: 'discard', paths: ['a.txt'] })).rejects.toThrow(/trial/);
    expect((await run({ kind: 'tag-create', name: 'ok', rev: 'HEAD', message: null })).status).toBe('done');
  });
});

describe('HI-18 looking things up', () => {
  it('runs any other command without a shell, and shows what Git printed', async () => {
    const res = await run({ kind: 'command', line: 'git log --format="%s & $HOME" -1' });
    expect(res).toMatchObject({ status: 'done', output: 'first & $HOME' });
    await run({ kind: 'command', line: "commit --allow-empty -m 'by hand'" });
    expect((await state()).undo?.label).toBe("git commit --allow-empty -m 'by hand'");
    expect((await run({ kind: 'command', line: 'no-such-command' })).status).toBe('failed');
    await expect(run({ kind: 'command', line: 'log "open' })).rejects.toThrow(/quote/);
  });

  it('searches, compares, blames and exports', async () => {
    const second = commit('src.txt', 'needle\n', 'Fix the Parser');
    const find = async (text: string, by: 'message' | 'author' | 'content' | 'file' | 'hash') => (await service.search('ws', null, text, by)).map((x) => x.subject);
    expect(await find('fix the parser', 'message')).toEqual(['Fix the Parser']);
    expect(await find('needle', 'content')).toEqual(['Fix the Parser']);
    expect(await find('SRC', 'file')).toEqual(['Fix the Parser']);
    expect(await find(second.slice(0, 8), 'hash')).toEqual(['Fix the Parser']);
    expect(await find('--all', 'message')).toEqual([]);
    const cmp = await service.compare('ws', null, 'HEAD~1', 'HEAD');
    expect(cmp).toMatchObject({ onlyFrom: [], onlyTo: [{ hash: second }], files: [{ path: 'src.txt', status: 'added' }] });
    expect(await service.rangeDiff('ws', null, cmp.from, cmp.to, 'src.txt', null)).toMatchObject({ oldText: '', newText: 'needle\n' });
    expect(await service.blame('ws', null, null, 'src.txt')).toMatchObject([{ line: 1, hash: second, author: 'Test', summary: 'Fix the Parser', text: 'needle' }]);
    expect((await service.patch('ws', null, second)).patch).toContain('Subject: [PATCH] Fix the Parser');
    expect((await service.reflog('ws', null, 'HEAD'))[0]).toMatchObject({ hash: second, selector: 'HEAD@{0}' });
  });

  it('works in a repository without a commit', async () => {
    const empty = join(top, 'empty');
    mkdirSync(empty);
    await git(['init', '-q', '-b', 'main'], { cwd: empty });
    await git(['config', 'user.name', 'T'], { cwd: empty });
    await git(['config', 'user.email', 't@example.invalid'], { cwd: empty });
    repo = empty;
    write('x.txt', 'x\n');
    expect(await state()).toMatchObject({ head: null, branch: 'main', files: [{ path: 'x.txt' }] });
    await run({ kind: 'stage', paths: [] });
    await run({ kind: 'unstage', paths: [] });
    expect((await state()).files[0]?.unstaged).toBe('?');
    expect((await run({ ...COMMIT, kind: 'commit', message: 'none' })).status).toBe('failed');
    await run({ kind: 'stage', paths: [] });
    expect((await run({ ...COMMIT, message: 'start' })).status).toBe('done');
    await undoLast();
    expect(await state()).toMatchObject({ head: null, files: [{ path: 'x.txt', staged: 'A' }] });
  });

  it('reads blame output with repeated commits', () => {
    const h = 'a'.repeat(40);
    expect(parseBlame(`${h} 1 1 2\nauthor A\nauthor-time 5\nsummary S\nfilename f\n\tone\n${h} 2 2\n\t\ttwo\n`).map((l) => [l.line, l.author, l.text])).toEqual([[1, 'A', 'one'], [2, 'A', '\ttwo']]);
  });
});
