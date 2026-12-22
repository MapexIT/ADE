import { closeSync, openSync, readSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, relative, resolve } from 'node:path';
import { redactSecrets, type BackgroundTaskReportStatus } from '@ade/contracts';

/**
 * WA-12: how Claude Code itself reports the end of background work, shared by the CLI transcript reader and the
 * watcher for ACP sessions. Verified on Claude Code 2.1 (Windows) by reading the structure, never the content, of
 * real transcripts, and against `claude-agent-acp` 0.109 (`dist/task-notifications.js`, `async-tasks.js`):
 *
 * When a background task stops, Claude Code writes a "user" record whose `origin.kind` is "task-notification" and
 * whose text holds
 *
 *   <task-notification><task-id>…</task-id><tool-use-id>…</tool-use-id><output-file>…</output-file>
 *   <status>completed|failed|killed</status><summary>…</summary>[<result>…</result>]</task-notification>
 *
 * `tool-use-id` is the tool call that started it (a Bash, Monitor, or Agent call). The summary is one line such as
 * `Background command "<description>" completed (exit code 0)`, `… failed with exit code 1`,
 * `Monitor "<description>" ended without producing output (exit 0)` or `Agent "<description>" finished`. A
 * notification without a status comes while the task still runs (a check-in) and is skipped. Output goes to
 * `<OS temp>/claude/<project>/<session>/tasks/<task id>.output`, a path the start's result names.
 */

export interface TaskNotification {
  taskId: string;
  toolUseId: string | null;
  status: BackgroundTaskReportStatus;
  exitCode: number | null;
  summary: string | null;
  outputFile: string | null;
}

const tag = (body: string, name: string): string | null => {
  const open = `<${name}>`;
  const start = body.indexOf(open);
  if (start < 0) return null;
  const end = body.indexOf(`</${name}>`, start + open.length);
  const value = end < 0 ? '' : body.slice(start + open.length, end).trim();
  return value || null;
};

const STATUS: Record<string, BackgroundTaskReportStatus> = { completed: 'completed', failed: 'failed', killed: 'stopped', stopped: 'stopped', cancelled: 'stopped' };

/** The exit code a summary names: the last "exit code N" or "exit N" in it (the description comes first). */
export function exitCodeOf(summary: string | null): number | null {
  if (!summary) return null;
  const all = [...summary.matchAll(/\bexit(?: code)? (-?\d{1,5})\b/g)];
  const last = all.at(-1);
  return last ? Number(last[1]) : null;
}

/** Every finished-task notification in a text. The `<result>` body is the agent's to read and is never scanned. */
export function taskNotifications(text: string): TaskNotification[] {
  const out: TaskNotification[] = [];
  const open = '<task-notification>';
  const close = '</task-notification>';
  let start = text.indexOf(open);
  while (start >= 0) {
    const end = text.indexOf(close, start + open.length);
    if (end < 0) break;
    const body = text.slice(start + open.length, end).split('<result>', 1)[0]!;
    const taskId = tag(body, 'task-id');
    const status = STATUS[tag(body, 'status') ?? ''];
    if (taskId && status) {
      const summary = tag(body, 'summary');
      out.push({
        taskId: taskId.slice(0, 200),
        toolUseId: tag(body, 'tool-use-id')?.slice(0, 200) ?? null,
        status,
        exitCode: exitCodeOf(summary),
        summary: summary ? redactSecrets(summary).slice(0, 2000) : null,
        outputFile: tag(body, 'output-file')?.slice(0, 1000) ?? null,
      });
    }
    start = text.indexOf(open, end + close.length);
  }
  return out;
}

/** The texts of a transcript record's message (a string, or its text blocks). */
export function recordTexts(r: Record<string, unknown>): string[] {
  const message = r.message as { content?: unknown } | undefined;
  const content = message?.content;
  if (typeof content === 'string') return [content];
  if (!Array.isArray(content)) return [];
  return content.flatMap((b) => (b && typeof b === 'object' && (b as { type?: unknown }).type === 'text' && typeof (b as { text?: unknown }).text === 'string' ? [(b as { text: string }).text] : []));
}

/**
 * The texts of a record that can carry task notifications. Claude Code writes one three ways, checked by structure on
 * real transcripts: a `queue-operation` record as soon as the task ends (`operation: "enqueue"`, the text in `content`),
 * then, when the agent gets it, either a `user` record (between turns) or, in the middle of a turn, an `attachment`
 * record (`attachment.type: "queued_command"`, the text in `prompt`). Reading only `user` records missed every task
 * that ended while the agent worked. The same end read twice is recorded once by the callers.
 */
export function notificationTexts(r: Record<string, unknown>): string[] {
  if (r.type === 'user') return recordTexts(r);
  if (r.type === 'queue-operation') return r.operation === 'enqueue' && typeof r.content === 'string' ? [r.content] : [];
  if (r.type !== 'attachment') return [];
  const a = r.attachment as { type?: unknown; commandMode?: unknown; prompt?: unknown } | undefined;
  return a?.type === 'queued_command' && a.commandMode === 'task-notification' && typeof a.prompt === 'string' ? [a.prompt] : [];
}

const inside = (root: string, p: string) => {
  const rel = relative(resolve(root), resolve(p));
  return rel === '' || (!!rel && !rel.startsWith('..') && !isAbsolute(rel));
};

/**
 * WA-12: whether ADE may read a task's output file: an absolute path ending in `.output`, under the OS temp folder or
 * the session's worktree. The caller makes sure the agent itself named the path.
 */
export function outputReadable(path: string, worktree: string | null, temp = tmpdir()): boolean {
  if (!isAbsolute(path) || !/\.output$/i.test(path)) return false;
  return inside(temp, path) || (!!worktree && inside(worktree, path));
}

export type TaskOutputResult =
  | { status: 'found'; lines: number; tail: string[]; size: number; updatedAt: number; truncated: boolean }
  | { status: 'none'; reason: string };

const TAIL_BYTES = 64 * 1024;
const COUNT_MAX = 16 * 1024 * 1024;
const TAIL_LINES = 200;

/** The end of an output file, redacted, and its line count (counted only up to 16 MB). */
export function readTaskOutput(path: string): TaskOutputResult {
  let fd: number | null = null;
  try {
    const st = statSync(path);
    if (!st.isFile()) return { status: 'none', reason: 'The output file is not a file.' };
    fd = openSync(path, 'r');
    let lines = 0;
    const counted = Math.min(st.size, COUNT_MAX);
    const buf = Buffer.allocUnsafe(1024 * 1024);
    for (let pos = 0; pos < counted; ) {
      const n = readSync(fd, buf, 0, Math.min(buf.length, counted - pos), pos);
      if (n <= 0) break;
      for (let i = 0; i < n; i++) if (buf[i] === 10) lines++;
      pos += n;
    }
    const from = Math.max(0, st.size - TAIL_BYTES);
    const tailBuf = Buffer.allocUnsafe(st.size - from);
    const n = st.size > from ? readSync(fd, tailBuf, 0, tailBuf.length, from) : 0;
    let text = tailBuf.subarray(0, n).toString('utf8');
    // A cut first line is not shown, and a last line without a newline still counts.
    if (from > 0) text = text.slice(text.indexOf('\n') + 1);
    if (st.size > 0 && tailBuf[n - 1] !== 10) lines++;
    // Terminal colour codes and carriage-return progress bars are noise in a summary.
    // eslint-disable-next-line no-control-regex
    const clean = redactSecrets(text.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')).split('\n').map((l) => l.split('\r').filter(Boolean).at(-1) ?? '');
    if (clean.at(-1) === '') clean.pop();
    return { status: 'found', lines, tail: clean.slice(-TAIL_LINES), size: st.size, updatedAt: st.mtimeMs, truncated: st.size > COUNT_MAX };
  } catch {
    return { status: 'none', reason: 'The output file is not there (yet, or any more).' };
  } finally {
    if (fd !== null) closeSync(fd);
  }
}
