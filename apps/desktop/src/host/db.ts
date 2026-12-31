import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export type SqlValue = string | number | null | bigint | Uint8Array;
export type Row = Record<string, SqlValue>;

/**
 * The small slice of SQLite the host needs. Implemented with Node's built-in `node:sqlite`, which Electron's
 * Node also ships, so the same code runs in tests and in the app without a native rebuild (docs/DECISIONS.md).
 */
export interface Database {
  run(sql: string, ...params: SqlValue[]): { changes: number };
  get<T = Row>(sql: string, ...params: SqlValue[]): T | undefined;
  all<T = Row>(sql: string, ...params: SqlValue[]): T[];
  exec(sql: string): void;
  transaction<T>(fn: () => T): T;
  close(): void;
}

export function openDatabase(path: string): Database {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  try {
    // busy_timeout first, so a database another program holds for a moment is waited for.
    db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  } catch (err) {
    // Not a database, or locked: let go of the file (Windows keeps an open file from being moved or deleted).
    db.close();
    throw err;
  }
  const cache = new Map<string, ReturnType<DatabaseSync['prepare']>>();
  const stmt = (sql: string) => {
    let s = cache.get(sql);
    if (!s) {
      s = db.prepare(sql);
      cache.set(sql, s);
    }
    return s;
  };
  let depth = 0;
  return {
    run: (sql, ...params) => {
      const r = stmt(sql).run(...params);
      return { changes: Number(r.changes) };
    },
    get: <T>(sql: string, ...params: SqlValue[]) => stmt(sql).get(...params) as T | undefined,
    all: <T>(sql: string, ...params: SqlValue[]) => stmt(sql).all(...params) as T[],
    exec: (sql) => db.exec(sql),
    transaction<T>(fn: () => T): T {
      if (depth > 0) return fn();
      // Begun before the depth is counted: a BEGIN that fails (the database is busy or locked) must not leave every
      // later transaction running its writes one by one, outside any transaction.
      db.exec('BEGIN IMMEDIATE');
      depth++;
      try {
        const out = fn();
        db.exec('COMMIT');
        return out;
      } catch (err) {
        // SQLite rolls back by itself after some errors (disk full, I/O, out of memory); a second ROLLBACK would then
        // throw and hide the error that caused it.
        if (db.isTransaction) db.exec('ROLLBACK');
        throw err;
      } finally {
        depth--;
      }
    },
    close: () => db.close(),
  };
}

/** Ordered migrations. Never edit a shipped migration; append a new one. */
export const MIGRATIONS: string[] = [
  `
  CREATE TABLE workspaces (
    id TEXT PRIMARY KEY,
    root_path TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_opened_at TEXT NOT NULL
  );
  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id),
    agent_id TEXT NOT NULL,
    title TEXT NOT NULL,
    state TEXT NOT NULL,
    base_commit TEXT,
    branch TEXT,
    worktree_path TEXT,
    permission_profile TEXT NOT NULL,
    sandbox_state TEXT NOT NULL,
    agent_session_id TEXT,
    work_item_ref TEXT,
    created_at TEXT NOT NULL,
    ended_at TEXT
  );
  CREATE INDEX sessions_workspace ON sessions(workspace_id, created_at);
  CREATE TABLE turns (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES sessions(id),
    "index" INTEGER NOT NULL,
    started_at TEXT NOT NULL,
    ended_at TEXT,
    stop_reason TEXT,
    start_checkpoint TEXT,
    end_checkpoint TEXT,
    UNIQUE(session_id, "index")
  );
  CREATE TABLE events (
    session_id TEXT NOT NULL REFERENCES sessions(id),
    seq INTEGER NOT NULL,
    ts TEXT NOT NULL,
    type TEXT NOT NULL,
    turn_id TEXT,
    payload_json TEXT NOT NULL,
    PRIMARY KEY (session_id, seq)
  );
  CREATE TABLE permission_requests (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES sessions(id),
    turn_id TEXT,
    tool_call_id TEXT NOT NULL,
    title TEXT NOT NULL,
    options_json TEXT NOT NULL,
    decision_json TEXT,
    decided_by TEXT,
    decided_at TEXT,
    created_at TEXT NOT NULL
  );
  CREATE TABLE queued_messages (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES sessions(id),
    position INTEGER NOT NULL,
    content_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE run_configs (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id),
    name TEXT NOT NULL,
    command_json TEXT NOT NULL,
    cwd TEXT NOT NULL,
    source TEXT NOT NULL
  );
  CREATE TABLE runs (
    id TEXT PRIMARY KEY,
    run_config_id TEXT,
    session_id TEXT,
    workspace_id TEXT,
    worktree_path TEXT NOT NULL,
    command_json TEXT NOT NULL,
    started_at TEXT NOT NULL,
    ended_at TEXT,
    exit_code INTEGER,
    output TEXT NOT NULL
  );
  CREATE TABLE audit_log (
    id TEXT PRIMARY KEY,
    ts TEXT NOT NULL,
    workspace_id TEXT,
    session_id TEXT,
    actor TEXT NOT NULL,
    action TEXT NOT NULL,
    detail_json TEXT NOT NULL
  );
  CREATE INDEX audit_workspace ON audit_log(workspace_id, ts);
  CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL
  );
  CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
  CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
  `,
  // M6-T02: workflow runs. The YAML is copied in so a run keeps its graph when the file changes later.
  `
  CREATE TABLE workflow_runs (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    workflow_id TEXT NOT NULL,
    workflow_yaml TEXT NOT NULL,
    status TEXT NOT NULL,
    state_json TEXT NOT NULL,
    context_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX workflow_runs_workspace ON workflow_runs(workspace_id, created_at);
  `,
  // M7-T01: host sandbox (CN-07) and run in place (CN-08).
  `
  ALTER TABLE sessions ADD COLUMN containment TEXT NOT NULL DEFAULT 'none';
  ALTER TABLE sessions ADD COLUMN in_place INTEGER NOT NULL DEFAULT 0;
  `,
  // M7-T02: compare runs (PL-03).
  `
  ALTER TABLE sessions ADD COLUMN compare_group TEXT;
  `,
  // M7-T05: terminal command history (SM-11).
  `
  CREATE TABLE command_history (
    id TEXT PRIMARY KEY,
    workspace_id TEXT,
    session_id TEXT,
    command TEXT NOT NULL,
    cwd TEXT,
    exit_code INTEGER,
    created_at TEXT NOT NULL
  );
  CREATE INDEX command_history_created ON command_history(created_at);
  `,
  // M8-T03: review progress (RV-15). One row per file the user marked as reviewed.
  `
  CREATE TABLE review_marks (
    session_id TEXT NOT NULL REFERENCES sessions(id),
    path TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    marked_at TEXT NOT NULL,
    PRIMARY KEY (session_id, path)
  );
  `,
  // M12-T04: rule advice (AP-09) reads one event type across a workspace's sessions.
  // Migrations 7 and 8 swapped places when SM-18 was rebased onto AP-09; a database from the earlier order
  // already has problem_snapshots at 7, so both are safe to run again (and 9 adds the index it lacks).
  `
  CREATE INDEX IF NOT EXISTS events_type ON events(type, session_id);
  `,
  // M11-T03: problems in a block (SM-18). The newest 3 runs per workspace, scope (session or checkout) and command.
  `
  CREATE TABLE IF NOT EXISTS problem_snapshots (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    session_id TEXT,
    command_key TEXT NOT NULL,
    exit_code INTEGER,
    turn_count INTEGER,
    cut INTEGER NOT NULL DEFAULT 0,
    problems_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS problem_snapshots_key ON problem_snapshots(workspace_id, command_key, created_at);
  `,
  // A database from the earlier order recorded 7 as done without the events_type index; create it if missing.
  `
  CREATE INDEX IF NOT EXISTS events_type ON events(type, session_id);
  `,
  // PL-06: integration trials (ordered trial merges of ready sessions). Steps and check results are JSON.
  `
  CREATE TABLE IF NOT EXISTS integration_trials (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    order_json TEXT NOT NULL,
    head TEXT NOT NULL,
    members_json TEXT NOT NULL,
    steps_json TEXT NOT NULL,
    checks_json TEXT NOT NULL,
    run_checks INTEGER NOT NULL DEFAULT 0,
    sandboxed INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL,
    error TEXT,
    landed_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS integration_trials_workspace ON integration_trials(workspace_id, created_at);
  `,
  // PL-07: the last event of each session the user had on screen. Sessions that exist when the feature arrives
  // start as seen, so the first run shows no backlog. Deleting a session (HI-13) removes its row by the cascade.
  `
  CREATE TABLE IF NOT EXISTS session_seen (
    session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
    seq INTEGER NOT NULL,
    seen_at TEXT NOT NULL
  );
  INSERT OR IGNORE INTO session_seen (session_id, seq, seen_at)
    SELECT session_id, MAX(seq), strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM events GROUP BY session_id;
  `,
  // PL-08: which plan task each session works on. `on_top_of` is the prerequisite's session it started from.
  // Deleting a session (HI-13) removes its link by the cascade.
  `
  CREATE TABLE IF NOT EXISTS plan_links (
    session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
    workspace_id TEXT NOT NULL,
    plan_path TEXT NOT NULL,
    task_id TEXT NOT NULL,
    on_top_of TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS plan_links_plan ON plan_links(workspace_id, plan_path);
  `,
  // RV-19: what ADE knows about each session's pull request: the commit it pushed, the review comments and failed
  // checks already sent to the agent, and the last result from GitHub. Deleting a session removes its row.
  `
  CREATE TABLE IF NOT EXISTS pull_request_tracking (
    session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
    workspace_id TEXT NOT NULL,
    url TEXT NOT NULL,
    pushed_head TEXT,
    sent_comments_json TEXT NOT NULL DEFAULT '[]',
    sent_checks_json TEXT NOT NULL DEFAULT '[]',
    snapshot_json TEXT,
    checked_at TEXT
  );
  CREATE INDEX IF NOT EXISTS pull_request_tracking_workspace ON pull_request_tracking(workspace_id);
  `,
  // HI-16: bench runs. Each attempt is an ordinary session marked with the run it belongs to; the run itself (tasks,
  // configurations, options and every attempt's score) is one JSON row. Deleting a run leaves its sessions to HI-13.
  `
  ALTER TABLE sessions ADD COLUMN bench_run_id TEXT;
  CREATE INDEX IF NOT EXISTS sessions_bench ON sessions(bench_run_id);
  CREATE TABLE IF NOT EXISTS bench_runs (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    status TEXT NOT NULL,
    run_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS bench_runs_workspace ON bench_runs(workspace_id, created_at);
  `,
  // HI-17: a remote workspace's SSH host and remote folder ({ host, path }); null for a folder on this machine. Its
  // root_path is the host's stand-in path, so every table that refers to paths keeps working unchanged.
  `
  ALTER TABLE workspaces ADD COLUMN remote_json TEXT;
  `,
  // CO-17: the Sentinel's watched items (what is known about each is JSON, so a restart misses nothing), the log of what
  // it did (30 days), and the mark on sessions it started.
  `
  ALTER TABLE sessions ADD COLUMN started_by TEXT;
  CREATE TABLE IF NOT EXISTS sentinel_watches (
    id TEXT PRIMARY KEY,
    url TEXT NOT NULL UNIQUE,
    workspace_id TEXT NOT NULL,
    session_id TEXT,
    item_json TEXT NOT NULL,
    state_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sentinel_activity (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL,
    type TEXT NOT NULL,
    entry_json TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS sentinel_activity_type ON sentinel_activity(type, id);
  `,
  // CR-06, CR-11: what a re-run of some tests starts from ({ base, envSetId }); null for a run like any other.
  `
  ALTER TABLE runs ADD COLUMN again_json TEXT;
  `,
  // AP-15: the notifications drawer: every notification, kept 30 days or until deleted.
  `
  CREATE TABLE IF NOT EXISTS notices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    session_id TEXT,
    review_url TEXT,
    seen INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS notices_at ON notices(at);
  `,
  // HI-19: a workspace taken off the list keeps its sessions; opening its folder again brings both back.
  `
  ALTER TABLE workspaces ADD COLUMN removed_at TEXT;
  `,
  // AP-16: the GitHub page a notification is about (a pull request that changed), opened in the browser.
  `
  ALTER TABLE notices ADD COLUMN open_url TEXT;
  `,  // RV-28: what each landing landed, kept in ADE (never in the repository) so blame can name the session behind a line.
  `
  CREATE TABLE IF NOT EXISTS landing_blame (
    landing_id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    session_title TEXT NOT NULL,
    agent_id TEXT NOT NULL,
    mode TEXT NOT NULL,
    commit_sha TEXT,
    commits_json TEXT NOT NULL,
    patch_id TEXT,
    landed_at TEXT NOT NULL,
    hunks_json TEXT NOT NULL,
    origins_json TEXT NOT NULL,
    truncated INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS landing_blame_workspace ON landing_blame(workspace_id);
  `,
  // AP-17: notifications held for the next attention window; delivered (and deleted) at its boundary.
  `
  CREATE TABLE IF NOT EXISTS held_notices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL,
    kind TEXT NOT NULL,
    notice_json TEXT NOT NULL
  );
  `,
  // PL-22: loops. Each agent step works in an ordinary session marked with its run while the run has not ended; the
  // run itself (recipe, rounds, notes) is one JSON row.
  `
  ALTER TABLE sessions ADD COLUMN loop_run_id TEXT;
  CREATE TABLE IF NOT EXISTS loop_runs (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    status TEXT NOT NULL,
    run_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS loop_runs_workspace ON loop_runs(workspace_id, created_at);
  `,
  // SM-11: what commands in smart terminals printed, with an index of every three letters, so any part of a word is
  // found at once. The triggers keep the index, and the output, in step with the history.
  `
  ALTER TABLE command_history ADD COLUMN terminal_id TEXT;
  ALTER TABLE command_history ADD COLUMN block_id TEXT;
  ALTER TABLE command_history ADD COLUMN duration_ms INTEGER;
  CREATE INDEX command_history_terminal ON command_history(terminal_id);
  CREATE TABLE command_output (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    history_id TEXT NOT NULL UNIQUE,
    chars INTEGER NOT NULL,
    truncated INTEGER NOT NULL DEFAULT 0,
    command TEXT NOT NULL,
    output TEXT NOT NULL
  );
  CREATE INDEX command_output_chars ON command_output(chars);
  CREATE VIRTUAL TABLE command_output_fts USING fts5(command, output, content='command_output', content_rowid='id', tokenize='trigram', detail='none');
  CREATE TRIGGER command_output_added AFTER INSERT ON command_output BEGIN
    INSERT INTO command_output_fts(rowid, command, output) VALUES (new.id, new.command, new.output);
  END;
  CREATE TRIGGER command_output_deleted AFTER DELETE ON command_output BEGIN
    INSERT INTO command_output_fts(command_output_fts, rowid, command, output) VALUES ('delete', old.id, old.command, old.output);
  END;
  CREATE TRIGGER command_history_deleted AFTER DELETE ON command_history BEGIN
    DELETE FROM command_output WHERE history_id = old.id;
  END;
  `,
];

export function migrate(db: Database): number {
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
  const current = db.get<{ v: number | null }>('SELECT MAX(version) AS v FROM schema_migrations')?.v ?? 0;
  for (let i = current; i < MIGRATIONS.length; i++) {
    db.transaction(() => {
      db.exec(MIGRATIONS[i]!);
      db.run('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)', i + 1, new Date().toISOString());
    });
  }
  return MIGRATIONS.length;
}

/** SQLite's codes for a file it cannot use as a database: malformed (11) and not a database at all (26). */
const DAMAGED = new Set([11, 26]);

export class DatabaseError extends Error {
  /** The file itself is broken, so waiting does not help; a locked or unreachable file is not damaged. */
  readonly damaged: boolean;
  constructor(path: string, cause: Error) {
    super(`ADE could not open its database ${path}: ${cause.message}`, { cause });
    this.damaged = DAMAGED.has(Number((cause as { errcode?: unknown }).errcode));
  }
}

/**
 * Opens and migrates ADE's database. A file that is not a database, is locked by another program or cannot be read
 * fails with a sentence that names the file, which the host reports instead of restarting without a word.
 */
export function openStore(path: string): Database {
  let db: Database | null = null;
  try {
    db = openDatabase(path);
    migrate(db);
    return db;
  } catch (err) {
    try {
      db?.close();
    } catch {
      // already unusable
    }
    throw new DatabaseError(path, err as Error);
  }
}
