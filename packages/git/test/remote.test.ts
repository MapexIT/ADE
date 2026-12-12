import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { localNodeTransport, registerRemote, RemoteTarget, unregisterRemote } from '@ade/remote';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  applyToCheckout,
  changedFiles,
  checkpointRef,
  commitFiles,
  createWorktree,
  discardWorktree,
  fileAt,
  git,
  gitCommonDir,
  isGitRepo,
  repoRoot,
  restoreSnapshot,
  revParse,
  snapshot,
} from '../src/index.ts';

const ID = { GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 't@example.invalid' };

let root: string;
let repo: string;
let target: RemoteTarget;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ade-git-remote-'));
  repo = join(root, 'repo');
  mkdirSync(repo);
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  await git(['config', 'user.name', 'Test'], { cwd: repo });
  await git(['config', 'user.email', 't@example.invalid'], { cwd: repo });
  await git(['config', 'core.autocrlf', 'false'], { cwd: repo });
  writeFileSync(join(repo, 'a.txt'), 'one\n');
  await git(['add', '-A'], { cwd: repo });
  await git(['commit', '-q', '-m', 'init'], { cwd: repo, env: ID });
  target = new RemoteTarget({ destination: 'devbox', base: join(root, 'userData', 'remote-hosts'), transport: localNodeTransport({ node: process.execPath, home: join(root, 'home') }) });
  registerRemote(target);
});

afterEach(async () => {
  unregisterRemote(target);
  await target.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe('Git on a remote machine (HI-17)', () => {
  it('runs worktree, checkpoint, diff, restore, land and discard through the remote target', async () => {
    const vRepo = target.toHost(repo);
    expect(await isGitRepo(vRepo)).toBe(true);
    // Paths Git prints come back as stand-in paths.
    expect(await repoRoot(vRepo)).toBe(target.toHost(await git(['rev-parse', '--show-toplevel'], { cwd: repo }).then((s) => s.trim())));
    expect(target.owns(await gitCommonDir(vRepo))).toBe(true);

    const base = await revParse(vRepo, 'HEAD');
    const vWt = join(await target.home(), '.ade-remote', 'worktrees', 'demo', 'fix');
    await createWorktree({ repo: vRepo, baseCommit: base, branch: 'agent/fix', path: vWt });
    const localWt = target.toRemote(vWt);
    expect(existsSync(join(localWt, 'a.txt'))).toBe(true);

    writeFileSync(join(localWt, 'a.txt'), 'two\n');
    writeFileSync(join(localWt, 'new.txt'), 'new\n');
    const cp = await snapshot(vWt, checkpointRef('s1', 1));
    expect((await changedFiles(vWt, base, cp)).map((c) => `${c.status} ${c.path}`).sort()).toEqual(['added new.txt', 'modified a.txt']);
    expect((await fileAt(vWt, cp, 'a.txt'))?.toString()).toBe('two\n');
    // The temporary index went to the remote side and was removed there.
    expect(await git(['rev-parse', checkpointRef('s1', 1)], { cwd: repo }).then((s) => s.trim())).toBe(cp);

    writeFileSync(join(localWt, 'a.txt'), 'three\n');
    await restoreSnapshot(vWt, cp);
    expect(readFileSync(join(localWt, 'a.txt'), 'utf8')).toBe('two\n');

    // Land (a): apply to the checkout on the remote machine as uncommitted changes.
    expect(await applyToCheckout(vWt, vRepo, base, cp, ['a.txt'])).toBe('clean');
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('two\n');
    // Land (b): commit on the session branch.
    const commit = await commitFiles(vWt, ['new.txt'], 'Add new');
    expect(await git(['log', '-1', '--format=%s', commit], { cwd: repo }).then((s) => s.trim())).toBe('Add new');

    // Discard keeps the patch on this machine and removes the remote worktree and branch.
    const patchPath = join(root, 'patches', 's1.patch');
    expect(await discardWorktree({ repo: vRepo, worktree: vWt, branch: 'agent/fix', baseCommit: base, sessionId: 's1', patchPath })).toBe(patchPath);
    expect(readFileSync(patchPath, 'utf8')).toContain('new.txt');
    expect(existsSync(localWt)).toBe(false);
    expect(await git(['branch', '--list', 'agent/fix'], { cwd: repo })).toBe('');
  });

  it('reports a failed Git command as a GitError with the remote stderr', async () => {
    await expect(revParse(target.toHost(repo), 'no-such-ref')).rejects.toMatchObject({ name: 'GitError' });
    await expect(git(['status'], { cwd: target.toHost(join(root, 'missing')) })).rejects.toThrow(/Git is not installed on devbox, or the folder is gone/);
  });
});
