import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { git, revParse, runGitOp, samePath } from '../src/index.ts';

let root: string;
let repo: string;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ade-hunt7-'));
  repo = join(root, 'repo');
  mkdirSync(repo);
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  for (const [k, v] of [['user.name', 'Test'], ['user.email', 't@example.invalid'], ['core.autocrlf', 'false']]) await git(['config', k!, v!], { cwd: repo });
  writeFileSync(join(repo, 'a.txt'), 'a\n');
  await git(['add', '-A'], { cwd: repo });
  await git(['commit', '-q', '-m', 'first'], { cwd: repo });
});
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }));

describe('taking back the first commit', () => {
  it('leaves the branch unborn, with the changes staged', async () => {
    await runGitOp({ kind: 'undo-commit' }, { cwd: repo });
    expect(await git(['symbolic-ref', 'HEAD'], { cwd: repo })).toContain('refs/heads/main');
    expect(await git(['rev-parse', '--verify', '--quiet', 'HEAD'], { cwd: repo, okCodes: [1] })).toBe('');
    expect(await git(['diff', '--cached', '--name-only'], { cwd: repo })).toContain('a.txt');
  });

  it('is refused on a detached HEAD, and HEAD stays', async () => {
    const head = await revParse(repo, 'HEAD');
    await git(['switch', '-q', '--detach', head], { cwd: repo });
    await expect(runGitOp({ kind: 'undo-commit' }, { cwd: repo })).rejects.toThrow('HEAD is not on a branch');
    expect(existsSync(join(repo, '.git', 'HEAD'))).toBe(true);
    expect(await revParse(repo, 'HEAD')).toBe(head);
  });
});

describe('the same folder', () => {
  it('is known by its real path, through a link and the name the system has for it', () => {
    const link = join(root, 'link');
    symlinkSync(repo, link, 'junction');
    expect(samePath(link, repo)).toBe(true);
    expect(samePath(join(link, '.'), realpathSync.native(repo))).toBe(true);
    expect(samePath(join(root, 'gone'), join(root, 'gone', '..', 'gone'))).toBe(true);
    expect(samePath(repo, root)).toBe(false);
  });
});
