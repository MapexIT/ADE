import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import { openStore, type DatabaseError } from '../src/host/db.ts';
import { setDatabaseAside } from '../src/main/database-recovery.ts';
import { removeTemp } from './cleanup.ts';

let root: string;
let host: Host;

const makeRepo = async (name: string, content = name) => {
  const repo = join(root, name);
  mkdirSync(repo);
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  await git(['config', 'user.name', 'T'], { cwd: repo });
  await git(['config', 'user.email', 't@example.invalid'], { cwd: repo });
  writeFileSync(join(repo, 'README.md'), `# ${content}\n`);
  await git(['add', '-A'], { cwd: repo });
  await git(['commit', '-q', '-m', content], { cwd: repo });
  return repo;
};
const open = (path: string) => host.handlers['workspace.open']({ path });
const list = () => host.handlers['workspace.list']({});
const settled = async (id: string, turns = 1) => {
  for (let i = 0; i < 1000; i++) {
    if (host.repos.sessions.require(id).state === 'ready' && host.repos.turns.list(id).filter((t) => t.endedAt).length >= turns) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('timed out');
};
const start = async (workspaceId: string, prompt: string) => {
  const s = await host.sessions.create({ workspaceId, agentId: 'fake', prompt: [{ type: 'text', text: prompt }], permissionProfile: 'ask' });
  await settled(s.id);
  return host.repos.sessions.require(s.id);
};

/** Windows refuses to move a folder while a program, such as Git finishing in the background, still runs in it. */
const move = async (from: string, to: string) => {
  for (let i = 0; ; i++) {
    try {
      return renameSync(from, to);
    } catch (err) {
      if (i === 100) throw err;
      await new Promise((r) => setTimeout(r, 50));
    }
  }
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ade-ws-'));
  host = createHost({ userData: join(root, 'userData'), node: { command: process.execPath, args: [] }, nodeEnv: {}, fakeAgentEntry: FAKE_AGENT_ENTRY });
});

afterEach(async () => {
  await host.dispose();
  removeTemp(root);
});

describe('HI-19: a workspace whose folder moved', () => {
  it('is marked as missing, and its sessions carry on from the new place', async () => {
    const ws = await open(await makeRepo('app'));
    const s = await start(ws.id, 'edit a.txt one');
    expect((await list())[0]!.missing).toBeUndefined();
    const moved = join(root, 'elsewhere');
    await move(ws.rootPath, moved);
    expect(await list()).toMatchObject([{ id: ws.id, missing: true }]);

    const found = await host.handlers['workspace.relocate']({ workspaceId: ws.id, path: moved });
    expect(found).toMatchObject({ id: ws.id, name: 'elsewhere' });
    expect((await list())[0]!.missing).toBeUndefined();
    expect(await git(['status', '--porcelain'], { cwd: s.worktreePath! })).toContain('a.txt');
    await host.handlers['sessions.prompt']({ sessionId: s.id, content: [{ type: 'text', text: 'edit b.txt two' }] });
    await settled(s.id, 2);
    expect(host.repos.turns.list(s.id)[1]!.endCheckpoint).toBeTruthy();
  });

  it('refuses another repository, and a folder that another workspace with sessions has', async () => {
    const ws = await open(await makeRepo('app'));
    await start(ws.id, 'say hi');
    const other = await makeRepo('other');
    await expect(host.handlers['workspace.relocate']({ workspaceId: ws.id, path: other })).rejects.toMatchObject({ code: 'not_missing' });
    await move(ws.rootPath, join(root, 'moved'));
    await expect(host.handlers['workspace.relocate']({ workspaceId: ws.id, path: other })).rejects.toMatchObject({ code: 'other_repository' });
    const second = await open(join(root, 'moved'));
    await start(second.id, 'say hi');
    await expect(host.handlers['workspace.relocate']({ workspaceId: ws.id, path: join(root, 'moved') })).rejects.toMatchObject({ code: 'already_open' });
  });

  it('refuses another copy of the same repository, which does not have the sessions\' worktrees', async () => {
    const ws = await open(await makeRepo('app'));
    const s = await start(ws.id, 'edit a.txt one');
    const copy = join(root, 'copy');
    execFileSync('git', ['clone', '-q', ws.rootPath, copy], { windowsHide: true });
    await move(ws.rootPath, join(root, 'moved'));
    await expect(host.handlers['workspace.relocate']({ workspaceId: ws.id, path: copy })).rejects.toThrow('another copy of the repository');
    expect(host.repos.workspaces.get(ws.id)!.rootPath).toBe(ws.rootPath);
    await host.handlers['workspace.relocate']({ workspaceId: ws.id, path: join(root, 'moved') });
    expect(await git(['status', '--porcelain'], { cwd: s.worktreePath! })).toContain('a.txt');
  });

  it('takes the place of an empty workspace that was opened from the new folder first', async () => {
    const ws = await open(await makeRepo('app'));
    await start(ws.id, 'say hi');
    await move(ws.rootPath, join(root, 'moved'));
    await open(join(root, 'moved'));
    await host.handlers['workspace.relocate']({ workspaceId: ws.id, path: join(root, 'moved') });
    expect((await list()).map((w) => w.id)).toEqual([ws.id]);
  });
});

describe('HI-19: removing a workspace from the list', () => {
  it('keeps everything, and brings it back when the folder is opened again', async () => {
    const ws = await open(await makeRepo('app'));
    const s = await start(ws.id, 'edit a.txt one');
    await host.handlers['workspace.remove']({ workspaceId: ws.id });
    expect(await list()).toEqual([]);
    expect(existsSync(s.worktreePath!)).toBe(true);
    expect((await open(ws.rootPath)).id).toBe(ws.id);
    expect((await list()).map((w) => w.id)).toEqual([ws.id]);
    expect(host.repos.sessions.list(ws.id)).toHaveLength(1);
  });

  it('waits until nothing runs there', async () => {
    const ws = await open(await makeRepo('app'));
    const s = await host.sessions.create({ workspaceId: ws.id, agentId: 'fake', prompt: [{ type: 'text', text: 'hang' }], permissionProfile: 'ask' });
    expect(() => host.handlers['workspace.remove']({ workspaceId: ws.id })).toThrow('still running');
    await host.sessions.stopForClose(s.id);
  });

  it('waits until no workflow run is unfinished there and the Sentinel watches nothing from it', async () => {
    const ws = await open(await makeRepo('app'));
    host.repos.workflowRuns.insert({ id: 'run', workspaceId: ws.id, workflowId: 'w', yaml: '', status: 'paused', state: {}, context: {} });
    expect(() => host.handlers['workspace.remove']({ workspaceId: ws.id })).toThrow('A workflow run is not finished');
    host.repos.workflowRuns.save('run', 'cancelled', {}, {});
    host.repos.db.run(
      'INSERT INTO sentinel_watches (id, url, workspace_id, session_id, item_json, state_json, created_at) VALUES (?, ?, ?, NULL, ?, ?, ?)',
      'w1', 'https://github.com/o/r/pull/1', ws.id, '{}', '{}', new Date().toISOString(),
    );
    expect(() => host.handlers['workspace.remove']({ workspaceId: ws.id })).toThrow('Stop watching it in the Sentinel first');
    host.repos.db.run('DELETE FROM sentinel_watches');
    await host.handlers['workspace.remove']({ workspaceId: ws.id });
    expect(host.repos.workspaces.getShown(ws.id)).toBeNull();
    expect(host.repos.workspaces.get(ws.id)).not.toBeNull();
  });
});

describe('PL-05: a damaged database', () => {
  it('is told apart from one that cannot be opened for another reason, and is set aside whole', () => {
    const folder = join(root, 'data');
    mkdirSync(folder);
    writeFileSync(join(folder, 'ade.db'), 'this is not SQLite '.repeat(100));
    const failure = (path: string) => {
      try {
        openStore(path).close();
      } catch (err) {
        return err as DatabaseError;
      }
      return null;
    };
    expect(failure(join(folder, 'ade.db'))).toMatchObject({ damaged: true });
    mkdirSync(join(folder, 'folder.db'));
    expect(failure(join(folder, 'folder.db'))).toMatchObject({ damaged: false });

    writeFileSync(join(folder, 'ade.db-wal'), 'wal'); // SQLite itself cleans up one that does not fit
    const at = new Date('2026-01-02T03:04:05Z');
    expect(setDatabaseAside(folder, at)).toBe('ade-damaged-2026-01-02-03-04-05.db');
    expect(readdirSync(folder).sort()).toEqual(['ade-damaged-2026-01-02-03-04-05.db', 'ade-damaged-2026-01-02-03-04-05.db-wal', 'folder.db']);
    expect(readFileSync(join(folder, 'ade-damaged-2026-01-02-03-04-05.db'), 'utf8')).toContain('this is not SQLite');
    expect(failure(join(folder, 'ade.db'))).toBeNull();
    expect(setDatabaseAside(folder, at)).toBe('ade-damaged-2026-01-02-03-04-05-2.db');
  });

  it('moves nothing when the database itself cannot be moved, so no old -wal is left next to a new database', () => {
    const folder = join(root, 'data');
    mkdirSync(folder);
    writeFileSync(join(folder, 'ade.db-wal'), 'wal');
    writeFileSync(join(folder, 'ade.db-shm'), 'shm');
    expect(() => setDatabaseAside(folder)).toThrow();
    expect(readdirSync(folder).sort()).toEqual(['ade.db-shm', 'ade.db-wal']);
  });
});
