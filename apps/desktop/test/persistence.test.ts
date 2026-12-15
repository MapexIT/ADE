import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { git } from '@ade/git';
import { describe, expect, it } from 'vitest';
import { migrate, openDatabase, openStore } from '../src/host/db.ts';
import { exportAudit, searchSessions } from '../src/host/history-search.ts';
import { Repositories } from '../src/host/repositories.ts';
import { WorkspaceService, workspaceName } from '../src/host/services.ts';
import { removeTemp } from './cleanup.ts';

/** A database with one workspace and one session, the way the host has it after migrating. */
function fixture() {
  const db = openDatabase(':memory:');
  migrate(db);
  const repos = new Repositories(db);
  const ws = repos.workspaces.upsert('/repo', 'repo');
  db.run(
    `INSERT INTO sessions (id, workspace_id, agent_id, title, state, permission_profile, sandbox_state, created_at)
     VALUES ('s1', ?, 'fake', 'One', 'ready', 'ask', 'none', '2026-01-01T00:00:00.000Z')`,
    ws.id,
  );
  return { db, repos, ws };
}

const message = (repos: Repositories, text: string) => repos.events.append({ sessionId: 's1', type: 'agent.message', messageId: 'm', text } as never);
const toolCall = (repos: Repositories, title: string) =>
  repos.events.append({ sessionId: 's1', type: 'tool.call', toolCallId: 't', title, kind: 'read', status: 'completed', content: [], locations: [] } as never);

describe('database transactions', () => {
  it('a transaction that could not begin leaves the next one atomic', () => {
    const { db } = fixture();
    db.exec('CREATE TABLE t (v INTEGER)');
    // BEGIN IMMEDIATE fails while a transaction is already open (as it does when another writer holds the lock).
    db.exec('BEGIN');
    expect(() => db.transaction(() => db.run('INSERT INTO t VALUES (1)'))).toThrow();
    db.exec('ROLLBACK');
    expect(() =>
      db.transaction(() => {
        db.run('INSERT INTO t VALUES (2)');
        throw new Error('fails half way');
      }),
    ).toThrow('fails half way');
    expect(db.all('SELECT v FROM t')).toEqual([]);
  });

  it('the error that ended a transaction is the one thrown, even when SQLite already rolled it back', () => {
    const { db } = fixture();
    expect(() =>
      db.transaction(() => {
        // Ends the transaction from inside, as SQLite does by itself after some errors (disk full, out of memory).
        db.exec('ROLLBACK');
        throw new Error('the real cause');
      }),
    ).toThrow('the real cause');
    // And the connection is usable afterwards.
    expect(db.transaction(() => 7)).toBe(7);
  });
});

describe('opening the database', () => {
  it('a file that is not a database fails with a sentence naming the file', () => {
    const root = mkdtempSync(join(tmpdir(), 'ade-db-Máté '));
    const file = join(root, 'ade.db');
    try {
      writeFileSync(file, 'this is not SQLite '.repeat(100));
      expect(() => openStore(file)).toThrow(`ADE could not open its database ${file}: file is not a database`);
      // A good file opens and is migrated.
      const db = openStore(join(root, 'fresh.db'));
      expect(db.get<{ v: number }>('SELECT MAX(version) AS v FROM schema_migrations')!.v).toBeGreaterThan(0);
      db.close();
    } finally {
      removeTemp(root);
    }
  });
});

describe('HI-06 history search', () => {
  it('ignores case in letters beyond ASCII', () => {
    const { repos, ws } = fixture();
    message(repos, 'Az ÁRVÍZTŰRŐ tükörfúrógép kész');
    const found = searchSessions(repos, 'árvíztűrő', ws.id);
    expect(found.map((r) => r.sessionId)).toEqual(['s1']);
    expect(found[0]!.matches[0]!.snippet).toContain('ÁRVÍZTŰRŐ');
  });

  it('finds an older match when many newer events only match in their JSON keys or values', () => {
    const { repos, ws } = fixture();
    message(repos, 'I will read the config first');
    // Every tool call's JSON holds "kind":"read", so 600 newer ones match the narrowing but not the text.
    for (let i = 0; i < 600; i++) toolCall(repos, `List folder ${i}`);
    const found = searchSessions(repos, 'read', ws.id);
    expect(found).toHaveLength(1);
    expect(found[0]!.matches.map((m) => m.snippet)).toEqual(['I will read the config first']);
  });
});

describe('HI-07 audit export', () => {
  it('redacts a Windows path written with another letter case', () => {
    const json = exportAudit(
      [{ id: '1', ts: 't', workspaceId: 'w', sessionId: null, actor: 'agent', action: 'permission', detail: { title: 'Edit c:\\users\\máté\\repo\\a.ts', other: 'C:/USERS/MÁTÉ/notes.txt' } }],
      { workspace: 'C:\\Users\\Máté\\repo', userData: 'C:\\Users\\Máté\\AppData\\Roaming\\ADE', worktrees: [], home: 'C:\\Users\\Máté' },
    );
    expect(json).not.toMatch(/máté/i);
    const detail = (JSON.parse(json) as { entries: { detail: Record<string, string> }[] }).entries[0]!.detail;
    expect(detail).toEqual({ title: 'Edit <repository>\\a.ts', other: '<home>/notes.txt' });
  });

  it('keeps the letter case of POSIX paths significant', () => {
    const json = exportAudit([{ id: '1', ts: 't', workspaceId: 'w', sessionId: null, actor: 'user', action: 'x', detail: { a: '/home/me/repo/x', b: '/HOME/ME/repo/x' } }], {
      workspace: '/home/me/repo',
      userData: '/home/me/.config/ADE',
      worktrees: [],
      home: '/home/me',
    });
    const detail = (JSON.parse(json) as { entries: { detail: Record<string, string> }[] }).entries[0]!.detail;
    expect(detail).toEqual({ a: '<repository>/x', b: '/HOME/ME/repo/x' });
  });
});

describe('opening a workspace', () => {
  it('says Git does not trust a repository another user owns, instead of calling it no repository', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ade-ws-Ünï '));
    const repo = join(root, 'repo');
    mkdirSync(join(repo, 'src'), { recursive: true });
    await git(['init', '-q'], { cwd: repo });
    const { repos } = fixture();
    // Git's own switch for "this folder belongs to someone else" (setup.c), so no folder has to change owner.
    process.env.GIT_TEST_ASSUME_DIFFERENT_OWNER = '1';
    // The machine's own Git settings may trust every folder (GitHub's Ubuntu runners do), so they are left out.
    const saved = { GIT_CONFIG_NOSYSTEM: process.env.GIT_CONFIG_NOSYSTEM, GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL };
    writeFileSync(join(root, 'gitconfig'), '');
    process.env.GIT_CONFIG_NOSYSTEM = '1';
    process.env.GIT_CONFIG_GLOBAL = join(root, 'gitconfig');
    try {
      const err = (await new WorkspaceService(repos).open(join(repo, 'src')).catch((e: unknown) => e)) as { code?: string; message?: string };
      expect(err.code).toBe('not_trusted');
      expect(err.message).toContain('safe.directory');
      // Git names the repository's top folder by its long name (tmpdir may be an 8.3 short name on Windows).
      expect(err.message).toContain(`${realpathSync.native(repo).replace(/\\/g, '/')}"`);
    } finally {
      delete process.env.GIT_TEST_ASSUME_DIFFERENT_OWNER;
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      removeTemp(root);
    }
    expect(repos.workspaces.list()).toHaveLength(1);
  });
});

describe('workspace names', () => {
  it('a repository at the top of a drive is named by its path, not an empty name', () => {
    expect(workspaceName(join('repos', 'ade'))).toBe('ade');
    // path.basename of a drive or file system root is empty.
    const top = process.platform === 'win32' ? 'S:\\' : '/';
    expect(workspaceName(top)).toBe(top);
  });
});
