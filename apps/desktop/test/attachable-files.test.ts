import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { attachableFiles } from '../src/host/attachable-files.ts';
import { FileService } from '../src/host/services.ts';
import { removeTemp } from './cleanup.ts';

let root: string;
let repo: string;
let tree: string;
const put = (base: string, path: string, data: string | Buffer = 'x\n') => {
  mkdirSync(dirname(join(base, path)), { recursive: true });
  writeFileSync(join(base, path), data);
};

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'ade-attach-'));
  repo = join(root, 'repo');
  tree = join(repo, 'trees', 'one');
  mkdirSync(repo);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, windowsHide: true });
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'T');
  git('config', 'user.email', 't@example.invalid');
  put(repo, '.gitignore', '.env\nnode_modules\nlogs/\ntrees/\nlinked\n');
  put(repo, 'src/a.ts');
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
  git('worktree', 'add', '-q', '-b', 'one', tree);
  put(repo, '.env', 'KEY=checkout\n');
  put(repo, 'notes/new.md');
  put(tree, 'fresh.txt');
  put(tree, 'logs/deep/run.log');
  put(tree, 'node_modules/pkg/index.js');
  put(tree, 'data.bin', Buffer.from([1, 0, 255]));
  put(tree, 'pic.png', Buffer.from([137, 80, 78, 71, 0]));
  symlinkSync(join(repo, 'src'), join(tree, 'linked'), 'junction');
});
afterAll(() => removeTemp(root));

describe('ST-03 the files a message can attach', () => {
  it('lists every file: tracked, new, ignored, and those only in the checkout', async () => {
    const all = await attachableFiles(tree, repo, 'all');
    // Dependency folders last; a linked folder is not a file; the worktree inside the checkout is not the checkout's.
    expect(all).toEqual({
      files: ['.gitignore', 'data.bin', 'fresh.txt', 'pic.png', 'src/a.ts', 'logs/deep/run.log', 'node_modules/pkg/index.js'],
      checkout: ['.env', 'notes/new.md'],
      truncated: false,
    });
    expect((await attachableFiles(repo, repo, 'all')).checkout).toEqual([]);
    expect((await attachableFiles(tree, join(root, 'gone'), 'all')).checkout).toEqual([]);
  });

  it('lists only what Git tracks when asked, and says when there is more', async () => {
    expect(await attachableFiles(tree, repo, 'git')).toEqual({ files: ['.gitignore', 'src/a.ts'], checkout: [], truncated: false });
    const cut = await attachableFiles(tree, repo, 'all', 6);
    expect(cut.truncated).toBe(true);
    expect(cut.files).not.toContain('node_modules/pkg/index.js');
  });

  it('sends text and pictures as they are, and anything else as the place it is at', async () => {
    const session = { id: 's', workspaceId: 'w', worktreePath: tree };
    const workspace = { id: 'w', rootPath: repo };
    const files = new FileService({ workspaces: { list: () => [workspace], get: () => workspace }, sessions: { list: () => [session], get: (id: string) => (id === 's' ? session : null) } } as never, {} as never);
    expect((await files.attachable('s', 'all')).checkout).toContain('.env');
    expect((await files.attachable('none', 'all')).files).toEqual([]);
    expect(await files.attachment(join(repo, '.env'), true)).toEqual({ type: 'text', text: 'KEY=checkout\n' });
    expect(await files.attachment(join(tree, 'pic.png'), true)).toEqual({ type: 'image', data: 'iVBORwA=', mimeType: 'image/png' });
    expect(await files.attachment(join(tree, 'pic.png'), false)).toMatchObject({ type: 'text', text: expect.stringContaining('not text') });
    expect(await files.attachment(join(tree, 'data.bin'), true)).toMatchObject({ type: 'text', text: expect.stringContaining(join(tree, 'data.bin')) });
    await expect(files.attachment(join(root, 'outside.txt'), true)).rejects.toThrow(/outside every workspace/);
  });
});
