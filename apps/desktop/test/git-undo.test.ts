import { GitOp, type GitOp as Op, type Session } from '@ade/contracts';
import { killTree } from '@ade/acp-client';
import { partialPatch } from '@ade/git';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GitOpsService } from '../src/host/git-ops.ts';
import type { Repositories } from '../src/host/repositories.ts';

vi.setConfig({ testTimeout: 120_000 });

/** HI-18: undo must never lose work. Each test is a way it once did, over real repositories in temporary folders. */
let top: string;
let repo: string;
let sessions: Session[];
let service: GitOpsService;

const at = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const sh = (...args: string[]) => at(repo, ...args);
const write = (path: string, text: string, dir = repo) => writeFileSync(join(dir, path), text);
const read = (path: string, dir = repo) => readFileSync(join(dir, path), 'utf8');
const has = (path: string) => existsSync(join(repo, path));
const commit = (path: string, text: string, message: string, dir = repo) => {
  write(path, text, dir);
  at(dir, 'add', '-A');
  at(dir, 'commit', '-q', '-m', message);
  return at(dir, 'rev-parse', 'HEAD');
};
const run = (op: Op, worktree: string | null = null) => service.run('ws', worktree, GitOp.parse(op));
const state = (worktree: string | null = null) => service.state('ws', worktree);
const undo = async (worktree: string | null = null) => service.undo('ws', worktree, (await state(worktree)).undo!.id);
const redo = async () => service.undo('ws', null, (await state()).redo!.id);
const subjects = (rev = 'HEAD') => sh('log', '--format=%s', rev).split('\n');
const hook = (name: string, body: string) => {
  const file = join(repo, '.git', 'hooks', name);
  mkdirSync(join(repo, '.git', 'hooks'), { recursive: true });
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
};
const COMMIT = { kind: 'commit', message: 'mine', amend: false, all: false, signoff: false, allowEmpty: false, noVerify: false } as const;
const MERGE = { kind: 'merge', mode: 'auto', message: null } as const;
/** `main` and `side` both change a.txt. */
const diverge = () => {
  sh('switch', '-q', '-c', 'side');
  commit('a.txt', 'theirs\n', 'theirs');
  sh('switch', '-q', 'main');
  return commit('a.txt', 'ours\n', 'ours');
};

beforeEach(() => {
  top = realpathSync.native(mkdtempSync(join(tmpdir(), 'ade-gitundo-')));
  repo = join(top, 'repo');
  mkdirSync(repo);
  sh('init', '-q', '-b', 'main');
  sh('config', 'user.name', 'Test');
  sh('config', 'user.email', 'test@example.invalid');
  sh('config', 'core.autocrlf', 'false');
  commit('a.txt', 'first\n', 'first');
  sessions = [];
  service = new GitOpsService({
    repos: { workspaces: { get: () => ({ id: 'ws', rootPath: repo }) }, sessions: { list: () => sessions }, audit: { append: () => undefined } } as unknown as Repositories,
    dir: join(top, 'journal'),
    hasActiveTurn: () => false,
    trialReason: () => null,
    kill: killTree,
    changed: () => undefined,
  });
});
afterEach(() => rmSync(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

describe('HI-18 undo leaves ignored files alone', () => {
  it('keeps them when the action changed whether they are ignored', async () => {
    sh('branch', 'old');
    commit('.gitignore', '.env\n', 'ignore');
    write('.env', 'SETTING=1\n');
    await run({ kind: 'switch', branch: 'old' });
    const res = await undo();
    expect(res.message).toContain('.env stayed as it is');
    expect(read('.env')).toBe('SETTING=1\n');
    await run({ kind: 'reset', rev: 'old', mode: 'hard' });
    await undo();
    expect(read('.env')).toBe('SETTING=1\n');
  });

  it('are not overwritten by a pull, an update, a cherry-pick or a stash', async () => {
    const remote = join(top, 'remote.git');
    const other = join(top, 'other');
    sh('init', '-q', '--bare', '-b', 'main', remote);
    sh('remote', 'add', 'origin', remote);
    commit('.gitignore', '.env\n', 'ignore');
    sh('push', '-q', '-u', 'origin', 'main');
    at(top, 'clone', '-q', remote, other);
    for (const [k, v] of [['user.name', 'Other'], ['user.email', 'o@example.invalid']]) at(other, 'config', k!, v!);
    write('.env', 'theirs\n', other);
    at(other, 'add', '-f', '.env');
    at(other, 'commit', '-q', '-m', 'add .env');
    at(other, 'push', '-q');
    write('.env', 'mine\n');
    await expect(run({ kind: 'pull', mode: 'ff-only', autostash: false })).rejects.toThrow(/Git ignores \.env here, but the remote branch has its own version/);
    await expect(run({ kind: 'fast-forward', branch: 'main' })).rejects.toThrow(/Git ignores \.env here, but main on the remote/);
    await expect(run({ kind: 'cherry-pick', hashes: [sh('rev-parse', 'origin/main')], noCommit: false, recordOrigin: false })).rejects.toThrow(/Git ignores \.env here/);
    expect(read('.env')).toBe('mine\n');
    // Without a file of one's own in the way, the same pull goes through.
    rmSync(join(repo, '.env'));
    expect((await run({ kind: 'pull', mode: 'ff-only', autostash: false })).status).toBe('done');
    expect(read('.env')).toBe('theirs\n');
  });

  it('keeps what was written to a file after it was ignored, through undo and redo', async () => {
    write('notes.log', 'v1\n');
    await run({ kind: 'ignore', pattern: 'notes.log', where: 'gitignore' });
    write('notes.log', 'v2\n');
    await undo();
    expect(read('notes.log')).toBe('v2\n');
    expect(has('.gitignore')).toBe(false);
    await redo();
    expect(read('notes.log')).toBe('v2\n');
    expect(read('.gitignore')).toBe('notes.log\n');
  });

  it('refuses an action that would write over one', async () => {
    sh('switch', '-q', '-c', 'old');
    commit('.env', 'theirs\n', 'env');
    sh('switch', '-q', 'main');
    write('.gitignore', '.env\n');
    write('.env', 'mine\n');
    await expect(run({ kind: 'switch', branch: 'old' })).rejects.toThrow(/Git ignores \.env here/);
    await expect(run({ kind: 'restore-file', rev: 'old', path: '.env' })).rejects.toThrow(/Git ignores/);
    expect(read('.env')).toBe('mine\n');
  });

  it('keeps a stash of ignored files that a typed command made', async () => {
    commit('.gitignore', '.env\n', 'ignore');
    write('.env', 'x\n');
    await run({ kind: 'command', line: 'stash push --all' });
    expect((await undo()).message).toContain('still in the list');
    expect((await state()).stashes).toHaveLength(1);
  });
});

describe('HI-18 undo touches only what the action did', () => {
  it('undoes a continued merge and nothing that happened while it was open', async () => {
    const ours = diverge();
    const other = join(top, 'other');
    sh('worktree', 'add', '-q', '-b', 'feature', other);
    expect((await run({ ...MERGE, rev: 'side' })).status).toBe('conflicts');
    const feature = commit('f.txt', 'f\n', 'feature work', other);
    write('f.txt', 'stashed\n', other);
    at(other, 'stash');
    sh('branch', 'idea');
    await run({ kind: 'resolve', paths: ['a.txt'], side: 'theirs' });
    await run({ kind: 'continue' });
    await undo();
    expect(sh('rev-parse', 'HEAD')).toBe(ours);
    expect(sh('rev-parse', 'feature')).toBe(feature);
    expect(sh('stash', 'list')).not.toBe('');
    expect(sh('branch', '--list', 'idea')).not.toBe('');
  });

  it('still undoes a merge whole after another file was discarded while it was open', async () => {
    commit('b.txt', 'b\n', 'b');
    const ours = diverge();
    expect((await run({ ...MERGE, rev: 'side' })).status).toBe('conflicts');
    write('b.txt', 'a slip\n');
    expect((await run({ kind: 'discard', paths: ['b.txt'] } as Op)).status).toBe('done');
    await run({ kind: 'resolve', paths: ['a.txt'], side: 'theirs' });
    await run({ kind: 'continue' });
    await undo();
    expect(sh('rev-parse', 'HEAD')).toBe(ours);
  });

  it('keeps what another worktree committed and stashed during the action', async () => {
    const other = join(top, 'other');
    sh('worktree', 'add', '-q', '-b', 'feature', other);
    hook('pre-commit', `unset GIT_DIR GIT_INDEX_FILE GIT_WORK_TREE\ncd "${other.replace(/\\/g, '/')}" || exit 0\ngit rev-parse --abbrev-ref HEAD | grep -q feature || exit 0\n[ -e done ] && exit 0\necho x > done\ngit stash -u -q\necho y > done\ngit add -A\ngit commit -q --no-verify -m agent`);
    write('a.txt', 'mine\n');
    expect((await run({ ...COMMIT, all: true })).status).toBe('done');
    expect(subjects('feature')[0]).toBe('agent');
    await undo();
    expect(subjects()).toEqual(['first']);
    expect(subjects('feature')[0]).toBe('agent');
    expect(sh('stash', 'list')).not.toBe('');
  });

  it('tells a merge from one begun later in another tool', async () => {
    diverge();
    await run({ ...MERGE, rev: 'side' });
    sh('merge', '--abort');
    commit('b.txt', '1\n', 'later one');
    const later = commit('b.txt', '2\n', 'later two');
    expect(() => sh('merge', 'side')).toThrow();
    await run({ kind: 'resolve', paths: ['a.txt'], side: 'ours' });
    await run({ kind: 'continue' });
    expect(subjects()).toContain('later two');
    expect((await state()).undo).toBeNull();
    expect(sh('rev-parse', 'HEAD^1')).toBe(later);
  });

  it('undoes a merge finished with Commit to before the merge, so doing it again merges', async () => {
    const ours = diverge();
    await run({ ...MERGE, rev: 'side' });
    await run({ kind: 'resolve', paths: ['a.txt'], side: 'theirs' });
    await run({ ...COMMIT, message: 'merged' });
    expect((await state()).undo?.label).toBe('Merge side');
    await undo();
    expect(sh('rev-parse', 'HEAD')).toBe(ours);
    expect(sh('status', '--porcelain')).toBe('');
  });

  it('refuses when something else was staged since, and leaves newer staging alone', async () => {
    write('p.txt', 'p\n');
    write('q.txt', 'q\n');
    await run({ kind: 'stage', paths: ['p.txt'] });
    const first = (await state()).undo!.id;
    await run({ kind: 'stage', paths: ['q.txt'] });
    await expect(service.undo('ws', null, first)).rejects.toThrow(/staged changed since/);
    await run(COMMIT);
    write('a.txt', 'only in the index\n');
    sh('add', 'a.txt');
    write('a.txt', 'first\n');
    await undo();
    expect(sh('show', ':a.txt')).toBe('only in the index');
  });

  it('restores a file that became a folder, and the other way round', async () => {
    commit('x', 'file\n', 'file');
    const files = sh('rev-parse', 'HEAD');
    rmSync(join(repo, 'x'));
    mkdirSync(join(repo, 'x'));
    commit('x/y', 'inside\n', 'folder');
    await run({ kind: 'reset', rev: files, mode: 'hard' });
    expect((await undo()).status).toBe('done');
    expect(read('x/y')).toBe('inside\n');
    expect((await redo()).status).toBe('done');
    expect(read('x')).toBe('file\n');
  });

  it.skipIf(process.platform === 'win32')('keeps the executable bit and symbolic links', async () => {
    write('run.sh', 'echo\n');
    chmodSync(join(repo, 'run.sh'), 0o755);
    symlinkSync('a.txt', join(repo, 'link'));
    await run({ kind: 'discard', paths: ['run.sh', 'link'] });
    await undo();
    sh('add', '-A');
    expect(sh('ls-files', '-s', 'run.sh')).toMatch(/^100755/);
    expect(sh('ls-files', '-s', 'link')).toMatch(/^120000/);
  });
});

describe('HI-18 undo of branches', () => {
  it('undoes renaming the current branch, with what it follows', async () => {
    sh('config', 'branch.main.description', 'kept');
    await run({ kind: 'branch-rename', from: 'main', to: 'trunk' });
    await undo();
    expect(sh('symbolic-ref', 'HEAD')).toBe('refs/heads/main');
    expect(sh('status', '--porcelain')).toBe('');
    expect(sh('config', 'branch.main.description')).toBe('kept');
    await run({ kind: 'branch-create', name: 'n', from: null, checkout: false });
    await run({ kind: 'branch-rename', from: 'n', to: 'n/m' });
    await undo();
    expect(sh('rev-parse', 'n')).toBe(sh('rev-parse', 'main'));
  });

  it('brings a deleted branch back with what it follows', async () => {
    sh('branch', 'topic');
    sh('config', 'branch.topic.remote', '.');
    sh('config', 'branch.topic.merge', 'refs/heads/main');
    await run({ kind: 'branch-delete', branches: ['topic'], force: true });
    await undo();
    expect(sh('rev-parse', '--abbrev-ref', 'topic@{upstream}')).toBe('main');
  });

  it('leaves a branch that another worktree has checked out since', async () => {
    await run({ kind: 'branch-create', name: 'b', from: null, checkout: false });
    sh('worktree', 'add', '-q', join(top, 'on-b'), 'b');
    await expect(undo()).rejects.toThrow(/b is checked out in another worktree/);
    expect(sh('rev-parse', 'b')).toBe(sh('rev-parse', 'main'));
  });

  it('uses the branch when a tag has the same name', async () => {
    sh('tag', 'rel');
    sh('switch', '-q', '-c', 'rel');
    commit('r.txt', 'r\n', 'on rel');
    sh('switch', '-q', 'main');
    const res = await run({ ...MERGE, rev: 'refs/heads/rel' });
    expect(res.message).toBe('Merged rel.');
    expect(subjects()[0]).toBe('on rel');
  });
});

describe('HI-18 nothing is lost', () => {
  it('refuses to rewrite commits when there are newer ones than the list shows', async () => {
    const b = commit('b.txt', 'b\n', 'b');
    const plan = await service.rebasePlan('ws', null, b);
    commit('c.txt', 'c\n', 'newer');
    await expect(run({ kind: 'rebase-plan', head: plan.head, base: plan.base, steps: [{ hash: b, action: 'reword', message: 'B' }] })).rejects.toThrow(/newer commits/);
    expect(subjects()[0]).toBe('newer');
  });

  it('keeps the commits of a worktree without a branch, and will not remove one it cannot copy', async () => {
    const path = join(top, 'loose');
    await run({ kind: 'worktree-add', path, branch: null, newBranch: false, from: null });
    const lone = commit('l.txt', 'l\n', 'lone', path);
    const res = await run({ kind: 'worktree-remove', path, force: false });
    expect(res.message).toContain(`kept up to ${lone.slice(0, 7)}`);
    sh('reflog', 'expire', '--expire=now', '--all');
    sh('gc', '-q', '--prune=now');
    expect(sh('show', `${lone}:l.txt`)).toBe('l');
    const nested = join(top, 'nested');
    await run({ kind: 'worktree-add', path: nested, branch: 'n', newBranch: true, from: null });
    mkdirSync(join(nested, 'inner'));
    at(join(nested, 'inner'), 'init', '-q');
    write('inner/work.txt', 'w\n', nested);
    await expect(run({ kind: 'worktree-remove', path: nested, force: true })).rejects.toThrow(/Git repository of its own/);
    expect(existsSync(join(nested, 'inner', 'work.txt'))).toBe(true);
  });

  it('undoes a discard before the first commit, and works with an empty repository inside', async () => {
    const fresh = join(top, 'fresh');
    mkdirSync(join(fresh, 'inner'), { recursive: true });
    repo = fresh;
    sh('init', '-q', '-b', 'main');
    sh('config', 'core.autocrlf', 'false');
    at(join(fresh, 'inner'), 'init', '-q');
    write('work.txt', 'mine\n');
    expect((await run({ kind: 'discard', paths: ['work.txt'] })).status).toBe('done');
    expect(has('work.txt')).toBe(false);
    await undo();
    expect(read('work.txt')).toBe('mine\n');
  });

  it('offers undo when a hook failed after the switch happened', async () => {
    sh('branch', 'b');
    hook('post-checkout', 'exit 1');
    const res = await run({ kind: 'switch', branch: 'b' });
    expect(res).toMatchObject({ status: 'failed', message: expect.stringContaining('Undo takes that back') });
    await undo();
    expect(sh('symbolic-ref', '--short', 'HEAD')).toBe('main');
  });

  it('stops a hook with its Git, and leaves no lock behind', async () => {
    hook('pre-commit', 'cd / && sleep 20');
    write('a.txt', 'x\n');
    const going = run({ ...COMMIT, all: true });
    await vi.waitFor(() => expect(has('.git/index.lock')).toBe(true), { timeout: 20_000 });
    service.cancel('ws');
    const start = Date.now();
    expect(await going).toMatchObject({ status: 'failed', message: expect.stringContaining('Stopped by you') });
    expect(Date.now() - start).toBeLessThan(15_000);
    expect(has('.git/index.lock')).toBe(false);
    expect((await run({ kind: 'stage', paths: [] })).status).toBe('done');
  });

  it('keeps the password of an address that is saved unchanged', async () => {
    const url = ['https://', 'user:', 'pw', '@example.invalid/x.git'].join('');
    sh('remote', 'add', 'origin', url);
    await run({ kind: 'remote-url', name: 'origin', url: (await state()).remotes[0]!.fetchUrl });
    expect(sh('config', 'remote.origin.url')).toBe(url);
  });

  it('adds to .gitignore without changing what is in it', async () => {
    const old = Buffer.from([0x23, 0xe9, 0x0a, 0x78]); // Latin-1, no newline at the end
    writeFileSync(join(repo, '.gitignore'), old);
    await run({ kind: 'ignore', pattern: 'y', where: 'gitignore' });
    expect(readFileSync(join(repo, '.gitignore'))).toEqual(Buffer.concat([old, Buffer.from('\ny\n')]));
  });
});

describe("HI-18 a session's worktree", () => {
  it('undoes a commit made there, and keeps it on its branch and after its first commit', async () => {
    const path = join(top, 'session');
    sh('worktree', 'add', '-q', '-b', 'ade/login', path);
    const base = sh('rev-parse', 'HEAD');
    sessions = [{ id: 's1', title: 'Login', state: 'ready', branch: 'ade/login', baseCommit: base, worktreePath: path, inPlace: false } as Session];
    await expect(run({ kind: 'undo-commit' }, path)).rejects.toThrow(/where the session "Login" started/);
    await expect(run({ ...COMMIT, amend: true }, path)).rejects.toThrow(/where the session/);
    write('s.txt', 's\n', path);
    await run({ kind: 'stage', paths: [] }, path);
    await run(COMMIT, path);
    expect(at(path, 'rev-parse', 'HEAD~1')).toBe(base);
    await undo(path);
    expect(at(path, 'rev-parse', 'HEAD')).toBe(base);
    expect(at(path, 'status', '--porcelain')).toBe('A  s.txt');
    const res = await run({ kind: 'command', line: 'switch -c elsewhere' }, path);
    expect(res).toMatchObject({ status: 'failed', message: expect.stringContaining('ADE put it back') });
    expect(at(path, 'symbolic-ref', '--short', 'HEAD')).toBe('ade/login');
  });
});

describe('HI-18 single lines at the end of a file without a newline', () => {
  it('never joins two lines, whichever are chosen', () => {
    const files = [
      ['a\nb\nc', 'a\nb\nc\nd'],
      ['a\nb\nc', 'a\nb\nc\nd\n'],
      ['a\nb\nc\n', 'a\nB\nc'],
      ['a', 'b\na'],
      ['a\nb', 'x'],
    ] as const;
    for (const [before, after] of files) {
      write('e.txt', before);
      sh('add', 'e.txt');
      write('e.txt', after);
      const diff = `${sh('diff', '--no-color', '--', 'e.txt')}\n`;
      const changed = diff.split('\n').flatMap((l, i) => (/^[-+](?![-+]{2} )/.test(l) ? [i] : []));
      for (let mask = 1; mask < 2 ** changed.length; mask++) {
        const chosen = new Set(changed.filter((_, n) => mask & (1 << n)));
        for (const reverse of [false, true]) {
          // What the file should be: the side Git matches, with the chosen lines taken over.
          const want = diff.split('\n').slice(diff.split('\n').findIndex((l) => l.startsWith('@@')) + 1).flatMap((l, n) => {
            const i = n + diff.split('\n').findIndex((x) => x.startsWith('@@')) + 1;
            if (!l || l[0] === '\\') return [];
            const on = chosen.has(i);
            const stays = l[0] === ' ' || (l[0] === '-' ? on === reverse : on !== reverse);
            return stays ? [l.slice(1)] : [];
          });
          write('r.txt', reverse ? after : before);
          const patch = partialPatch(diff, chosen, reverse)!.replace(/([ab])\/e\.txt/g, '$1/r.txt').replace(/^index .*\n/m, '');
          execFileSync('git', ['apply', ...(reverse ? ['-R'] : []), '-'], { cwd: repo, windowsHide: true, input: patch });
          const got = has('r.txt') ? read('r.txt').split('\n') : [];
          if (got.at(-1) === '') got.pop();
          expect(got, `${JSON.stringify([before, after])} ${[...chosen].join()} ${reverse}`).toEqual(want);
        }
      }
    }
  });
});

describe('Git actions that did the wrong thing', () => {
  it('makes a branch from another remote branch without following it, so a push cannot reach that one', async () => {
    const remote = join(top, 'remote.git');
    sh('init', '-q', '--bare', remote);
    sh('remote', 'add', 'origin', remote);
    sh('config', 'branch.autoSetupMerge', 'true');
    sh('push', '-q', 'origin', 'main', 'main:same');
    sh('fetch', '-q', 'origin');
    await run({ kind: 'branch-create', name: 'fix', from: 'origin/main', checkout: true });
    expect((await state()).upstream).toBeNull();
    await run({ kind: 'branch-create', name: 'same', from: 'origin/same', checkout: true });
    expect((await state()).upstream).toBe('origin/same');
    await run({ kind: 'worktree-add', path: join(top, 'wt'), branch: 'hot', newBranch: true, from: 'origin/main' });
    expect(sh('for-each-ref', '--format=%(upstream)', 'refs/heads/hot')).toBe('');
  });

  it('skipping a commit of Edit commits leaves the message of the one before it', async () => {
    const base = sh('rev-parse', 'HEAD');
    const one = commit('a.txt', 'one\n', 'one');
    const two = commit('b.txt', 'b\n', 'two');
    const three = commit('a.txt', 'three\n', 'three');
    // Without "one", "three" does not fit.
    const res = await run({ kind: 'rebase-plan', head: three, base, steps: [{ hash: two, action: 'pick', message: null }, { hash: three, action: 'reword', message: 'THREE' }, { hash: one, action: 'drop', message: null }] });
    expect(res.status).toBe('conflicts');
    await run({ kind: 'skip' });
    expect(subjects()).toEqual(['two', 'first']);
  });

  it('refuses a stash whose untracked file is in the way before anything changes', async () => {
    write('a.txt', 'stashed\n');
    write('new.txt', 'stashed\n');
    sh('stash', 'push', '-q', '--include-untracked');
    write('new.txt', 'mine\n');
    const sha = (await state()).stashes[0]!.sha;
    await expect(run({ kind: 'stash-apply', sha, pop: true })).rejects.toThrow(/new\.txt/);
    expect(read('a.txt')).toBe('first\n');
    expect((await state()).stashes).toHaveLength(1);
  });
});
