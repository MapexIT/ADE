import { closeSync, existsSync, openSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { NewSessionEvent, SessionEvent } from '@ade/contracts';
import { applyBackgroundEvent, applySubagentEvent, deriveBackground, deriveSubagents, type BackgroundState, type Subagent, type SubagentState } from '@ade/session-core';
import type { EventBus } from './bus.ts';
import type { Repositories } from './repositories.ts';
import { claudeConfigDir, findProjectFolder } from './claude-transcript.ts';
import { notificationTexts, taskNotifications } from './claude-background.ts';

/**
 * WA-12: the end of background work in an ACP session. `claude-agent-acp` 0.109 does not send it to a client like
 * ADE (only to JetBrains AIR, as `async_task_*` updates), but Claude Code writes a task notification to its own
 * transcript, `<config>/projects/<worktree folder>/<session id>.jsonl`, where the session id is the ACP session id
 * (`v1/acp-agent.js` passes it to Claude Code as `options.sessionId`). While a session has background work that has
 * not ended, this reads the new lines of that file every few seconds and records each matching end as a
 * `background.task` event. Work left open by an agent process that is gone is settled with `settle`. Only that one file is read, only for sessions with open work, and never anything else.
 */

type Rec = { [key: string]: unknown };
interface Watched {
  background: BackgroundState;
  subagents: SubagentState;
  /** How far the transcript was read, and the file it was. */
  file: string | null;
  offset: number;
  /** Ends already recorded, so a notification read twice is recorded once. */
  done: Set<string>;
}

const POLL_MS = 3000;
const READ_MAX = 8 * 1024 * 1024;

const openAgent = (a: Subagent) => a.status === 'background' || a.status === 'running';

export class BackgroundWatcher {
  private readonly watched = new Map<string, Watched>();
  private readonly timer: ReturnType<typeof setInterval>;
  private readonly off: () => void;

  constructor(
    private readonly repos: Repositories,
    bus: EventBus,
    private readonly record: (sessionId: string, event: Omit<Extract<NewSessionEvent, { type: 'background.task' }>, 'sessionId'>) => void,
    private readonly configDir: () => string = () => claudeConfigDir(),
    pollMs = POLL_MS,
  ) {
    this.off = bus.on('session.event', (e) => this.onEvent(e));
    this.timer = setInterval(() => this.poll(), pollMs);
    this.timer.unref?.();
  }

  private onEvent(e: SessionEvent) {
    const w = this.watched.get(e.sessionId);
    if (w) {
      w.background = applyBackgroundEvent(w.background, e);
      w.subagents = applySubagentEvent(w.subagents, e);
      return;
    }
    const starts = (e.type === 'tool.call' || e.type === 'tool.update') && (e.background || e.subagent?.background);
    // The first background start of a session: fold its history once, then keep up event by event.
    if (starts) this.watch(e.sessionId);
  }

  private watch(sessionId: string): Watched {
    const events = this.repos.events.list(sessionId);
    const w: Watched = { background: deriveBackground(events), subagents: deriveSubagents(events), file: null, offset: 0, done: new Set() };
    this.watched.set(sessionId, w);
    return w;
  }

  /** The agent process of a session ended in this run: whatever it still ran is watched already, so nothing is folded for it. */
  agentGone(sessionId: string): void {
    if (this.watched.has(sessionId)) this.settle(sessionId);
  }

  /**
   * The session's agent process is gone (ADE was closed, it was stopped, it crashed), so nothing it started still runs.
   * What its transcript says about how that work ended is recorded first; the rest is recorded as stopped. Returns
   * whether anything was recorded.
   */
  settle(sessionId: string): boolean {
    const w = this.watched.get(sessionId) ?? this.watch(sessionId);
    const left = () => this.open(w) || Object.values(w.subagents.byId).some(openAgent);
    if (!left()) return false;
    try {
      // In parts of READ_MAX, to the end of the file.
      for (let before = -1; w.offset !== before && left(); ) {
        before = w.offset;
        this.pollOne(sessionId, w);
      }
    } catch (err) {
      console.error('[host] background watch failed', err);
    }
    const stopped = (toolCallId: string, taskId: string | null) =>
      this.record(sessionId, { type: 'background.task', toolCallId, taskId, status: 'stopped', exitCode: null, summary: 'The agent ended before this reported its end.', stoppedBy: null, outputPath: null });
    for (const t of Object.values(w.background.byId)) if (t.status === 'running') stopped(t.id, t.taskId);
    for (const a of Object.values(w.subagents.byId)) if (openAgent(a)) stopped(a.id, null);
    return true;
  }

  /** Whether anything in the session still runs without a reported end. */
  private open(w: Watched) {
    return Object.values(w.background.byId).some((t) => t.status === 'running') || Object.values(w.subagents.byId).some((a) => a.background && openAgent(a));
  }

  /** Reads what the session's Claude Code transcript added since the last poll. Exposed for tests. */
  poll() {
    for (const [sessionId, w] of this.watched) {
      if (!this.open(w)) continue;
      try {
        this.pollOne(sessionId, w);
      } catch (err) {
        console.error('[host] background watch failed', err);
      }
    }
  }

  private pollOne(sessionId: string, w: Watched) {
    const session = this.repos.sessions.get(sessionId);
    if (!session?.worktreePath || !session.agentSessionId) return;
    const folder = findProjectFolder(this.configDir(), session.worktreePath);
    if (!folder) return;
    const file = join(folder, `${session.agentSessionId}.jsonl`);
    if (!existsSync(file)) return;
    if (w.file !== file) {
      w.file = file;
      w.offset = 0;
    }
    const size = statSync(file).size;
    if (size < w.offset) w.offset = 0;
    if (size === w.offset) return;
    const length = Math.min(size - w.offset, READ_MAX);
    const buf = Buffer.allocUnsafe(length);
    const fd = openSync(file, 'r');
    let n = 0;
    try {
      n = readSync(fd, buf, 0, length, w.offset);
    } finally {
      closeSync(fd);
    }
    const text = buf.subarray(0, n).toString('utf8');
    // Only whole lines: a line being written now is read again next time.
    const end = text.lastIndexOf('\n');
    if (end < 0) return;
    w.offset += Buffer.byteLength(text.slice(0, end + 1), 'utf8');
    for (const line of text.slice(0, end).split('\n')) {
      if (!line.includes('task-notification')) continue;
      let r: Rec;
      try {
        r = JSON.parse(line) as Rec;
      } catch {
        continue;
      }
      for (const t of notificationTexts(r)) for (const n of taskNotifications(t)) this.match(sessionId, w, n);
    }
  }

  private match(sessionId: string, w: Watched, n: ReturnType<typeof taskNotifications>[number]) {
    const key = `${n.taskId}:${n.status}`;
    if (w.done.has(key)) return;
    const byCall = n.toolUseId ? (w.background.byId[n.toolUseId] ?? null) : null;
    const task = byCall ?? (w.background.byTaskId[n.taskId] ? w.background.byId[w.background.byTaskId[n.taskId]!] : null);
    const agent = n.toolUseId ? w.subagents.byId[n.toolUseId] : undefined;
    const openTask = task && task.status === 'running';
    if (!openTask && !(agent && openAgent(agent))) return;
    w.done.add(key);
    this.record(sessionId, {
      type: 'background.task',
      toolCallId: openTask ? task.id : agent!.id,
      taskId: n.taskId,
      status: n.status,
      exitCode: n.exitCode,
      summary: n.summary,
      stoppedBy: null,
      outputPath: n.outputFile,
    });
  }

  dispose() {
    clearInterval(this.timer);
    this.off();
    this.watched.clear();
  }
}
