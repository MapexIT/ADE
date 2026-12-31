import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { folderNameProblem, freeFolderName } from '@ade/contracts';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git, looksPrivate, sortNewFiles } from '@ade/git';
import { localNodeTransport } from '@ade/remote';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import { removeTemp } from './cleanup.ts';

describe('ST-13: names', () => {
  it('refuses names a computer cannot have, in words', () => {
    for (const bad of ['', '  ', '.', '..', '.git', 'a/b', 'a\\b', '../x', 'a:b', 'what?', 'con', 'NUL.txt', 'com1', 'end.', '-rf', '~x', 'a\nb', 'x'.repeat(101), 'é'.repeat(100) + '漢'.repeat(60)]) expect(folderNameProblem(bad), JSON.stringify(bad)).toBeTruthy();
    for (const good of ['app', 'My project', '.config', 'été', 'console', 'v1.2', ' trimmed ']) expect(folderNameProblem(good), good).toBeNull();
  });

  it('offers the first free name, whatever the case', () => {
    expect(freeFolderName('app', ['other'])).toBe('app');
    expect(freeFolderName('app', ['App', 'APP-2'])).toBe('app-3');
    expect(freeFolderName('x'.repeat(100), ['x'.repeat(100)])).toBe(`${'x'.repeat(98)}-2`);
  });

  it('leaves private files and inner repositories out', () => {
    expect(['.env', 'a/.env.local', 'k/server.pem', 'id_ed25519', '.netrc'].filter((f) => !looksPrivate(f))).toEqual([]);
    expect(['.env.example', 'keyboard.ts', 'environment.ts', 'id_rsa.pub'].filter(looksPrivate)).toEqual([]);
    expect(sortNewFiles('a.txt\0.env\0inner/\0')).toEqual({ files: ['a.txt'], privateFiles: ['.env'], repositories: ['inner/'] });
  });
});

describe.each([['this computer', null], ['a remote computer', 'devbox']] as const)('ST-13: folders on %s', (_where, at) => {
  let root: string;
  let work: string;
  let home: string;
  let host: Host;

  beforeEach(() => {
    root = realpathSync.native(mkdtempSync(join(tmpdir(), 'ade-folders-')));
    work = join(root, 'work');
    home = join(root, 'home');
    mkdirSync(work);
    mkdirSync(home);
    writeFileSync(join(root, 'gitconfig'), '[user]\n\tname = T\n\temail = t@example.invalid\n');
    vi.stubEnv('GIT_CONFIG_GLOBAL', join(root, 'gitconfig'));
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
    host = createHost({
      userData: join(root, 'userData'),
      node: { command: process.execPath, args: [] },
      nodeEnv: {},
      fakeAgentEntry: FAKE_AGENT_ENTRY,
      homeDir: home,
      remoteTransport: () => localNodeTransport({ node: process.execPath, home }),
      remoteAdapter: () => null,
    });
  });
  afterEach(async () => {
    await host.dispose();
    vi.unstubAllEnvs();
    removeTemp(root);
  });

  const call = {
    look: (path: string) => host.handlers['folder.look']({ host: at, path }),
    check: (name: string, parent = work) => host.handlers['folder.check']({ host: at, parent, name }),
    create: (name: string, parent = work) => host.handlers['folder.create']({ host: at, parent, name }),
    make: (path: string, commitFiles: boolean) => host.handlers['folder.makeRepository']({ host: at, path, commitFiles }),
  };
  const files = async (cwd: string) => (await git(['ls-tree', '-r', '--name-only', 'HEAD'], { cwd })).split('\n').filter(Boolean);
  const start = (workspaceId: string) => host.handlers['sessions.create']({ workspaceId, agentId: 'fake', prompt: [{ type: 'text', text: 'hi' }], permissionProfile: 'ask' } as never);

  it('makes a new folder a session can start in', async () => {
    const check = await call.check(' my app ');
    expect(check.problem).toBeNull();
    expect(realpathSync.native(work)).toBe(work);
    const ws = await call.create(' my app ');
    expect(ws.name).toBe('my app');
    expect(ws.remote?.host ?? null).toBe(at);
    expect(readdirSync(join(work, 'my app'))).toEqual(['.git']);
    expect((await git(['branch', '--show-current'], { cwd: join(work, 'my app') })).trim()).toBe('main');
    expect((await start(ws.id)).workspaceId).toBe(ws.id);
    expect((await host.handlers['workspace.list']({})).map((w) => w.name)).toEqual(['my app']);
  }, 30_000);

  it('never takes the place of a folder or file, and offers a free name', async () => {
    mkdirSync(join(work, 'app'));
    mkdirSync(join(work, 'app-2'));
    writeFileSync(join(work, 'app', 'keep.txt'), 'mine');
    writeFileSync(join(work, 'notes'), 'file');
    expect(await call.check('app')).toMatchObject({ problem: expect.stringContaining('already a folder called "app"'), suggestion: 'app-3' });
    expect((await call.check('notes')).problem).toContain('already a file');
    await expect(call.create('app')).rejects.toMatchObject({ code: 'name_taken' });
    expect(readdirSync(join(work, 'app'))).toEqual(['keep.txt']);
    expect((await call.check('x', join(work, 'gone'))).problem).toContain('does not exist');
    expect((await call.check('../x')).problem).toContain('without /');
  });

  it('lets one of two at the same moment win', async () => {
    const done = await Promise.allSettled([call.create('race'), call.create('race')]);
    expect(done.map((d) => d.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect((await call.look(join(work, 'race'))).state).toBe('repo');
  });

  it('does not put a new folder where an earlier workspace has its sessions', async () => {
    const ws = await call.create('old');
    await start(ws.id);
    await vi.waitFor(async () => expect((await host.handlers['sessions.list']({ workspaceId: ws.id })).every((s) => !['starting', 'running'].includes(s.state))).toBe(true), 20_000);
    rmSync(join(work, 'old'), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    expect(await call.check('old')).toMatchObject({ problem: expect.stringContaining('earlier workspace'), suggestion: 'old-2' });
    await expect(call.create('old')).rejects.toMatchObject({ code: 'name_taken' });
    expect(existsSync(join(work, 'old'))).toBe(false);
  }, 40_000);

  it('leaves nothing behind when Git does not know the user', async () => {
    writeFileSync(join(root, 'gitconfig'), '[user]\n\tuseConfigOnly = true\n');
    await expect(call.create('app')).rejects.toMatchObject({ code: 'no_identity' });
    expect(existsSync(join(work, 'app'))).toBe(false);
    writeFileSync(join(work, 'mine.txt'), 'x');
    await expect(call.make(work, true)).rejects.toMatchObject({ code: 'no_identity' });
    expect(readdirSync(work)).toEqual(['mine.txt']);
  });

  it('looks at a plain folder without changing it, then commits what the user chose', async () => {
    writeFileSync(join(work, '.gitignore'), 'out/\n');
    writeFileSync(join(work, 'a b.txt'), 'a\r\nb\n');
    writeFileSync(join(work, '.env'), 'TOKEN=x');
    mkdirSync(join(work, 'out'));
    writeFileSync(join(work, 'out', 'big.bin'), 'x');
    mkdirSync(join(work, 'inner'));
    await git(['init', '-q'], { cwd: join(work, 'inner') });
    const before = readdirSync(work);
    expect(await call.look(work)).toMatchObject({ state: 'plain', name: 'work', files: 2, privateFiles: ['.env'], privateCount: 1, repositories: 1 });
    expect(readdirSync(work)).toEqual(before);
    await call.make(work, true);
    expect(await files(work)).toEqual(['.gitignore', 'a b.txt']);
    expect(readFileSync(join(work, 'a b.txt'), 'utf8')).toBe('a\r\nb\n');
    expect(await call.look(work)).toMatchObject({ state: 'repo', repository: null });
  });

  it('can start with an empty commit, and keeps what is staged in a repository without commits', async () => {
    writeFileSync(join(work, 'staged.txt'), 's');
    writeFileSync(join(work, 'new.txt'), 'n');
    await git(['init', '-q'], { cwd: work });
    await git(['add', 'staged.txt'], { cwd: work });
    expect(await call.look(work)).toMatchObject({ state: 'no-commits', files: 2 });
    await call.make(work, false);
    expect(await files(work)).toEqual([]);
    expect((await git(['status', '--porcelain'], { cwd: work })).trim().split('\n')).toEqual(['A  staged.txt', '?? new.txt']);
  });

  it('says when the folder is inside a repository, and makes a new one of its own there', async () => {
    const outer = await call.create('outer');
    mkdirSync(join(work, 'outer', 'sub'));
    const look = await call.look(join(work, 'outer', 'sub'));
    expect(look.state).toBe('repo');
    expect(realpathSync.native(look.repository!)).toBe(join(work, 'outer'));
    expect((await call.check('inner', join(work, 'outer'))).notes[0]).toContain('inside the repository');
    const inner = await call.create('inner', join(work, 'outer'));
    expect(inner.id).not.toBe(outer.id);
    expect(inner.name).toBe('inner');
  });

  it('refuses the home folder, a broken .git and a bare repository', async () => {
    await expect(call.look('~')).rejects.toMatchObject({ code: 'too_wide' });
    mkdirSync(join(work, 'broken', '.git'), { recursive: true });
    await expect(call.look(join(work, 'broken'))).rejects.toMatchObject({ code: 'broken_repo' });
    await git(['init', '-q', '--bare', join(work, 'bare')], { cwd: work });
    await expect(call.look(join(work, 'bare'))).rejects.toMatchObject({ code: 'not_a_repo' });
    await expect(call.look(join(work, 'nowhere'))).rejects.toMatchObject({ code: 'not_found' });
  });
});
