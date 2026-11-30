import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import { CatchUpService } from '../src/host/catch-up.ts';
import { MIGRATIONS, migrate, openDatabase } from '../src/host/db.ts';
import { removeTemp } from './cleanup.ts';

let root: string;
let repo: string;
let host: Host;

const ID = { GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' };

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ade-catch-up-'));
  repo = join(root, 'repo');
  mkdirSync(repo);
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  writeFileSync(join(repo, 'README.md'), '# Demo\n');
  await git(['add', '-A'], { cwd: repo });
  await git(['commit', '-q', '-m', 'init'], { cwd: repo, env: ID });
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
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ended = (id: string, turns: number) => host.repos.turns.list(id).filter((t) => t.endedAt).length >= turns && host.repos.sessions.require(id).state === 'ready';
/** Waits for the turns to end and gives the turn receipt time to arrive. */
const settle = async (id: string, turns = 1) => {
  await waitFor(() => ended(id, turns));
  await pause(400);
};

async function start(prompt: string) {
  const ws = await host.handlers['workspace.open']({ path: repo });
  const s = await host.handlers['sessions.create']({ workspaceId: ws.id, agentId: 'fake', prompt: text(prompt), permissionProfile: 'ask', bringChanges: false });
  return { ws, s };
}
const list = (workspaceId: string) => host.handlers['catchUp.list']({ workspaceId }) as ReturnType<CatchUpService['list']>;

describe('PL-07 catch up in the host', () => {
  it('a new session has news after its first turn; seen clears it and a later turn brings back only the new turn', async () => {
    const { ws, s } = await start('edit notes.txt hello\nsay Done. Nothing else to report.');
    await settle(s.id);
    let items = await list(ws.id);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ sessionId: s.id, seenAt: null, agentSaid: 'Done. Nothing else to report.', rank: 3 });
    expect(items[0]!.lines).toEqual(['Turn 1 finished.', '1 file changed: notes.txt']);

    await host.handlers['catchUp.seen']({ sessionId: s.id });
    expect(await list(ws.id)).toEqual([]);
    const position = host.catchUp.position(s.id)!;
    expect(position.seq).toBe(host.repos.events.lastSeq(s.id));

    await host.handlers['sessions.prompt']({ sessionId: s.id, content: text('say Second turn.') });
    await settle(s.id, 2);
    items = await list(ws.id);
    expect(items[0]!.lines).toEqual(['Turn 2 finished.']);
    expect(items[0]!.seenAt).toBe(position.seenAt);
    expect(items[0]!.fromSeq).toBeGreaterThan(position.seq);
  });

  it('never moves the reading position backwards', async () => {
    const { ws, s } = await start('say hello');
    await settle(s.id);
    const last = host.repos.events.lastSeq(s.id);
    await host.handlers['catchUp.seen']({ sessionId: s.id, seq: last });
    await host.handlers['catchUp.seen']({ sessionId: s.id, seq: 0 });
    expect(host.catchUp.position(s.id)!.seq).toBe(last);
    expect(await list(ws.id)).toEqual([]);
  });

  it('marks every session of the workspace as seen at once', async () => {
    const a = await start('say one');
    const b = await start('say two');
    await settle(a.s.id);
    await settle(b.s.id);
    expect((await list(a.ws.id)).map((i) => i.sessionId).sort()).toEqual([a.s.id, b.s.id].sort());
    await host.handlers['catchUp.seenAll']({ workspaceId: a.ws.id });
    expect(await list(a.ws.id)).toEqual([]);
  });

  it('says how many requests a workspace rule answered for you', async () => {
    const ws = await host.handlers['workspace.open']({ path: repo });
    await host.handlers['rules.save']({ workspaceId: ws.id, rules: [{ id: 'npm', decision: 'allow', kind: 'execute', pattern: 'npm test' }] });
    const s = await host.handlers['sessions.create']({ workspaceId: ws.id, agentId: 'fake', prompt: text('ask npm test\nsay ok'), permissionProfile: 'ask', bringChanges: false });
    await settle(s.id);
    const [item] = await list(ws.id);
    expect(item!.lines).toContain('A workspace rule answered 1 request: npm test (1)');
    expect(item!.rank).toBe(2);
  });

  it('deleting the ended session removes its reading position', async () => {
    const { ws, s } = await start('say bye');
    await settle(s.id);
    await host.handlers['catchUp.seen']({ sessionId: s.id });
    expect(host.catchUp.position(s.id)).not.toBeNull();
    await host.handlers['sessions.discard']({ sessionId: s.id });
    await waitFor(() => host.repos.sessions.require(s.id).state === 'discarded');
    expect(await host.handlers['sessions.deleteEnded']({ workspaceId: ws.id })).toEqual({ deleted: [s.id] });
    expect(host.catchUp.position(s.id)).toBeNull();
    expect(host.repos.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM session_seen')?.n).toBe(0);
  });
});

describe('PL-07 session_seen migration', () => {
  it('starts sessions that exist when the feature arrives as seen', () => {
    const db = openDatabase(':memory:');
    const at = MIGRATIONS.findIndex((m) => m.includes('CREATE TABLE IF NOT EXISTS session_seen'));
    // Later migrations (PL-08's plan links) come after it.
    expect(at).toBe(MIGRATIONS.findIndex((m) => m.includes('CREATE TABLE IF NOT EXISTS plan_links')) - 1);
    // A database from the build before PL-07, with one session and three events.
    db.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
    db.transaction(() => {
      for (let i = 0; i < at; i++) db.exec(MIGRATIONS[i]!);
      for (let v = 1; v <= at; v++) db.run('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)', v, 'then');
    });
    db.run("INSERT INTO workspaces (id, root_path, name, created_at, last_opened_at) VALUES ('w', '/r', 'r', 'x', 'x')");
    db.run(
      `INSERT INTO sessions (id, workspace_id, agent_id, title, state, permission_profile, sandbox_state, created_at)
       VALUES ('old', 'w', 'fake', 'Old', 'ready', 'ask', 'not-sandboxed', 'x')`,
    );
    for (let seq = 0; seq < 3; seq++) {
      db.run("INSERT INTO events (session_id, seq, ts, type, payload_json) VALUES ('old', ?, 'x', 'turn.ended', ?)", seq, JSON.stringify({ type: 'turn.ended', sessionId: 'old', seq, ts: 'x', turnId: 't', stopReason: 'end_turn', usage: null }));
    }
    expect(migrate(db)).toBe(MIGRATIONS.length);
    const service = new CatchUpService(db);
    expect(service.position('old')?.seq).toBe(2);
    expect(service.list('w')).toEqual([]);
    db.close();
  });
});
