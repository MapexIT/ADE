import { randomUUID } from 'node:crypto';
import { redactCommand, redactKnownSecrets, type CommandFound, type CommandOutput, type CommandRecord, type CommandRun, type CommandSearchInput } from '@ade/contracts';
import { clipLine, detectAgentCli, findInOutput, hasWords, searchWords, splitLines } from '@ade/shell-integration';
import type { Database } from './db.ts';

type R = Record<string, string | number | null>;

/** Kept output in total, in characters. The oldest goes first; the commands themselves stay in the history. */
export const OUTPUT_BUDGET = 64_000_000;
/** One list of results holds at most this many commands. */
const LIST_LIMIT = 200;
/** Runs listed for one command. */
const RUN_LIMIT = 50;
const COMMAND_ROWS = 3000;
const OUTPUT_PAGE = 25;
/** Without a word of three letters the index cannot be asked, so only this many of the newest outputs are read. */
const SHORT_ROWS = 300;
/** The host answers other requests too: a search stops here and says there is more. */
const BUDGET_MS = 250;

const text = (v: string | number | null | undefined) => (v === null || v === undefined ? null : String(v));
const number = (v: string | number | null | undefined) => (v === null || v === undefined ? null : Number(v));

/** A LIKE pattern no stricter than the word: SQLite ignores the case of a-z only, so other letters match anything here. */
// eslint-disable-next-line no-control-regex
export const likePattern = (word: string) => `%${word.replace(/[\\%_]/g, (c) => `\\${c}`).replace(/[^\x00-\x7f]/gu, '_')}%`;

/** The FTS5 query for the trigrams of every word that has one. Candidates only: the words are checked on the text. */
export function trigramQuery(words: readonly string[]): string | null {
  const grams = new Set<string>();
  for (const w of words) {
    const letters = [...w];
    for (let i = 0; i + 3 <= letters.length; i++) grams.add(letters.slice(i, i + 3).join(''));
  }
  return grams.size ? [...grams].map((g) => `"${g.replace(/"/g, '""')}"`).join(' AND ') : null;
}

const MAY_HOLD_SECRET = /pass|pwd|secret|key|token|credential|auth|bearer|:\/\/|curl|mysql|mariadb|login/i;

/**
 * Rule 7: output as ADE keeps it: secrets of a known form and values named like one are masked, line by line so the
 * lines keep their numbers, and a progress bar keeps only its last state.
 */
export function outputToKeep(output: string): string {
  return splitLines(redactKnownSecrets(output.trimEnd()))
    .map((l) => (MAY_HOLD_SECRET.test(l) ? redactCommand(l) : l))
    .join('\n');
}

const RUN_COLUMNS = `h.id, h.command, h.cwd, h.session_id, h.terminal_id, h.block_id, h.exit_code, h.duration_ms, h.created_at`;
const runOf = (r: R, hasOutput: boolean): CommandRun => ({
  id: String(r.id),
  at: String(r.created_at),
  exitCode: number(r.exit_code),
  durationMs: number(r.duration_ms),
  cwd: text(r.cwd),
  sessionId: text(r.session_id),
  terminalId: text(r.terminal_id),
  blockId: text(r.block_id),
  hasOutput,
});

/** SM-11: the commands typed in smart terminals and what they printed. */
export class CommandHistoryRepo {
  constructor(
    private readonly db: Database,
    private readonly budget = OUTPUT_BUDGET,
  ) {}

  /** Stores a finished command. `keepOutput` off (Settings) stores the command only, as does an agent's own CLI. */
  record(e: CommandRecord, keepOutput = true): void {
    const id = randomUUID();
    const command = redactCommand(e.command);
    const output = keepOutput && e.output && !detectAgentCli(e.command) ? outputToKeep(e.output) : '';
    this.db.transaction(() => {
      this.db.run(
        'INSERT INTO command_history (id, workspace_id, session_id, command, cwd, exit_code, created_at, terminal_id, block_id, duration_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        id, e.workspaceId, e.sessionId, command, e.cwd, e.exitCode, new Date().toISOString(), e.terminalId ?? null, e.blockId ?? null, e.durationMs ?? null,
      );
      if (!output.trim()) return;
      this.db.run('INSERT INTO command_output (history_id, chars, truncated, command, output) VALUES (?, ?, ?, ?, ?)', id, output.length, e.truncated ? 1 : 0, command, output);
      let over = Number(this.db.get<R>('SELECT SUM(chars) AS n FROM command_output')?.n ?? 0) - this.budget;
      while (over > 0) {
        const oldest = this.db.get<R>('SELECT id, chars FROM command_output ORDER BY id LIMIT 1');
        if (!oldest) break;
        this.db.run('DELETE FROM command_output WHERE id = ?', oldest.id!);
        over -= Number(oldest.chars);
      }
    });
  }

  /** HI-13: forgets commands typed in terminals, with their output: the given ones (by text), or all. Per workspace when given. */
  clear(workspaceId?: string, commands?: string[]): number {
    const ws = workspaceId ? ' AND workspace_id = ?' : '';
    const only = commands ? ` AND command IN (${commands.map(() => '?').join(', ')})` : '';
    return Number(this.db.run(`DELETE FROM command_history WHERE 1 = 1${ws}${only}`, ...(workspaceId ? [workspaceId] : []), ...(commands ?? [])).changes);
  }

  /** Forgets what was printed, in one terminal or everywhere; the commands stay. */
  forgetOutput(terminalId?: string): void {
    if (terminalId) this.db.run('DELETE FROM command_output WHERE history_id IN (SELECT id FROM command_history WHERE terminal_id = ?)', terminalId);
    else this.db.run('DELETE FROM command_output');
  }

  output(id: string): CommandOutput | null {
    const r = this.db.get<R>('SELECT output, truncated FROM command_output WHERE history_id = ?', id);
    return r ? { output: String(r.output), truncated: !!r.truncated } : null;
  }

  /** Commands whose text has every word: typed in terminals, runs, and those agents ran. */
  byCommand(input: CommandSearchInput): { found: CommandFound[]; more: boolean } {
    const words = searchWords(input.query);
    const { where, args } = this.scope(input);
    const like = words.map(() => ` AND h.command LIKE ? ESCAPE '\\'`).join('');
    const rows = this.db.all<R>(
      `SELECT ${RUN_COLUMNS}, o.id AS output_id FROM command_history h LEFT JOIN command_output o ON o.history_id = h.id
       WHERE 1 = 1${where}${like} ORDER BY h.created_at DESC, h.rowid DESC LIMIT ?`,
      ...args, ...words.map(likePattern), COMMAND_ROWS,
    );
    const found = new Map<string, CommandFound>();
    const add = (source: CommandFound['source'], command: string, run: CommandRun) => {
      if (!hasWords(command, words)) return;
      const key = `${source}:${command}`;
      const cur = found.get(key);
      if (!cur) return void found.set(key, { source, command, runs: [run], runCount: 1, lines: [], lineCount: 0 });
      cur.runCount++;
      if (cur.runs.length < RUN_LIMIT) cur.runs.push(run);
    };
    for (const r of rows) add('terminal', String(r.command), runOf(r, r.output_id !== null));
    if (!input.terminalId) for (const e of this.elsewhere(input)) add(e.source, e.command, e.run);
    const list = [...found.values()].sort((a, b) => b.runs[0]!.at.localeCompare(a.runs[0]!.at));
    return { found: list.slice(0, LIST_LIMIT), more: list.length > LIST_LIMIT || rows.length === COMMAND_ROWS };
  }

  /** Commands found by what they printed. */
  byOutput(input: CommandSearchInput, now: () => number = Date.now): { found: CommandFound[]; more: boolean } {
    const words = searchWords(input.query);
    if (!words.length) return { found: [], more: false };
    const match = trigramQuery(words);
    const { where, args } = this.scope(input);
    const started = now();
    const found = new Map<string, CommandFound>();
    let before = Number.MAX_SAFE_INTEGER;
    let read = 0;
    for (;;) {
      const rows = this.db.all<R>(
        `SELECT ${RUN_COLUMNS}, o.id AS output_id, o.output FROM ${match ? 'command_output_fts f CROSS JOIN command_output o ON o.id = f.rowid' : 'command_output o'}
         CROSS JOIN command_history h ON h.id = o.history_id
         WHERE ${match ? 'f.command_output_fts MATCH ? AND f.rowid < ?' : 'o.id < ?'}${where} ORDER BY ${match ? 'f.rowid' : 'o.id'} DESC LIMIT ?`,
        ...(match ? [match] : []), before, ...args, OUTPUT_PAGE,
      );
      for (const r of rows) {
        before = Number(r.output_id);
        const command = String(r.command);
        const hit = findInOutput(String(r.output), command, words, 3);
        if (!hit) continue;
        const cur = found.get(command);
        if (cur) {
          cur.runCount++;
          if (cur.runs.length < RUN_LIMIT) cur.runs.push(runOf(r, true));
        } else if (found.size < LIST_LIMIT) found.set(command, { source: 'terminal', command, runs: [runOf(r, true)], runCount: 1, lines: hit.lines.map((l) => clipLine(l)), lineCount: hit.count });
      }
      read += rows.length;
      if (rows.length < OUTPUT_PAGE) return { found: [...found.values()], more: false };
      if (found.size >= LIST_LIMIT || now() - started > BUDGET_MS || (!match && read >= SHORT_ROWS)) return { found: [...found.values()], more: true };
    }
  }

  private scope(input: CommandSearchInput) {
    const args: string[] = [];
    let where = '';
    if (input.terminalId) {
      where += ' AND h.terminal_id = ?';
      args.push(input.terminalId);
    } else if (input.workspaceId) {
      where += ' AND h.workspace_id = ?';
      args.push(input.workspaceId);
    }
    if (input.failed) where += ' AND h.exit_code IS NOT NULL AND h.exit_code <> 0';
    return { where, args };
  }

  /** Runs store an argument array and tool calls JSON, so those two are filtered after reading the latest rows. */
  private elsewhere({ workspaceId, failed }: CommandSearchInput): { source: 'run' | 'agent'; command: string; run: CommandRun }[] {
    const ws = workspaceId ? [workspaceId] : [];
    const none = { id: null, durationMs: null, terminalId: null, blockId: null, hasOutput: false };
    const runs = this.db.all<R>(`SELECT * FROM runs${workspaceId ? ' WHERE workspace_id = ?' : ''} ORDER BY started_at DESC LIMIT 500`, ...ws).map((r) => ({
      source: 'run' as const,
      command: (JSON.parse(String(r.command_json)) as string[]).join(' '),
      run: { ...none, at: String(r.started_at), exitCode: number(r.exit_code), cwd: text(r.worktree_path), sessionId: text(r.session_id) },
    }));
    // An agent's commands do not say how they ended here.
    if (failed) return runs.filter((r) => r.run.exitCode);
    // Commands agents ran show up as execute tool calls in the session events.
    const agent = this.db
      .all<R>(
        `SELECT e.session_id, e.ts, e.payload_json FROM events e JOIN sessions s ON s.id = e.session_id
         WHERE e.type = 'tool.call' AND e.payload_json LIKE '%"kind":"execute"%'${workspaceId ? ' AND s.workspace_id = ?' : ''}
         ORDER BY e.ts DESC LIMIT 500`,
        ...ws,
      )
      .map((r) => ({
        source: 'agent' as const,
        command: String((JSON.parse(String(r.payload_json)) as { title?: string }).title ?? '').replace(/^Run /, ''),
        run: { ...none, at: String(r.ts), exitCode: null, cwd: null, sessionId: text(r.session_id) },
      }));
    return [...runs, ...agent];
  }
}
