import type { BackgroundKind, BackgroundStart, SessionEvent, ToolContent } from '@ade/contracts';

/**
 * WA-12: background tasks, the work an agent starts that keeps running after the tool call that started it returns
 * (a background shell command, a monitor). Derived from session events alone and agent-neutral: it reads only the
 * generic `background` field on tool calls and `background.task` events, which the agent layer fills in. Sub-agents,
 * including background ones, are folded by `subagents.ts`. Pure and incremental, like the timeline projection.
 */

export type BackgroundTaskStatus = 'running' | 'finished' | 'failed' | 'stopped' | 'unknown';

export interface BackgroundTask {
  /** The id of the tool call that started it. */
  id: string;
  /** The agent's own id for it. */
  taskId: string | null;
  kind: BackgroundKind;
  /** The sub-agent that started it; null when the main agent did. */
  parentId: string | null;
  title: string;
  /** How it was started. */
  command: string | null;
  description: string | null;
  /** Where the agent said its output goes. */
  outputPath: string | null;
  /** What the starting call returned (for a shell, usually where the output goes). */
  launchResult: string | null;
  status: BackgroundTaskStatus;
  exitCode: number | null;
  /** The agent's one-line summary of how it ended. */
  summary: string | null;
  /** Who stopped it: the agent, the user, or nobody known. */
  stoppedBy: 'agent' | 'user' | null;
  startedAt: string;
  endedAt: string | null;
}

export interface BackgroundState {
  byId: Record<string, BackgroundTask>;
  /** In the order they started. */
  order: string[];
  /** The agent's task id to the tool call that started it. */
  byTaskId: Record<string, string>;
  /** Command-like tool calls seen so far, so a call that only turns out to run in the background at its result still has its title. */
  calls: Record<string, { title: string; parent: string | null; at: string; outputPath?: string }>;
}

export const emptyBackground = (): BackgroundState => ({ byId: {}, order: [], byTaskId: {}, calls: {} });

const TEXT_MAX = 4000;
const live = (s: BackgroundTaskStatus) => s === 'running';

const contentText = (content: ToolContent[] | null) =>
  (content ?? [])
    .flatMap((c) => (c.type === 'text' ? [c.text] : []))
    .join('\n')
    .replace(/^```[a-z]*\n?|\n?```$/g, '')
    .trim()
    .slice(0, TEXT_MAX) || null;

function put(state: BackgroundState, t: BackgroundTask): BackgroundState {
  const next: BackgroundState = { ...state, byId: { ...state.byId, [t.id]: t } };
  if (!state.byId[t.id]) next.order = [...state.order, t.id];
  if (t.taskId && state.byTaskId[t.taskId] !== t.id) next.byTaskId = { ...state.byTaskId, [t.taskId]: t.id };
  return next;
}

const merge = (t: BackgroundTask, b: BackgroundStart): BackgroundTask => ({
  ...t,
  kind: b.kind,
  taskId: b.taskId ?? t.taskId,
  command: b.command ?? t.command,
  description: b.description ?? t.description,
  outputPath: b.outputPath ?? t.outputPath,
});

function start(state: BackgroundState, toolCallId: string, b: BackgroundStart, title: string | null, parent: string | undefined, ts: string): BackgroundState {
  const existing = state.byId[toolCallId];
  if (existing) return put(state, merge({ ...existing, title: title || existing.title }, b));
  const seen = state.calls[toolCallId];
  // An output path alone (read from a result's text) never makes a task; keep it for when the call's task shows up.
  if (!b.taskId && !b.command && !b.description) {
    return b.outputPath && seen ? { ...state, calls: { ...state.calls, [toolCallId]: { ...seen, outputPath: b.outputPath } } } : state;
  }
  const t: BackgroundTask = merge(
    {
      id: toolCallId,
      taskId: null,
      kind: b.kind,
      parentId: parent ?? seen?.parent ?? null,
      title: title || seen?.title || b.command || b.description || 'Background task',
      command: null,
      description: null,
      outputPath: seen?.outputPath ?? null,
      launchResult: null,
      status: 'running',
      exitCode: null,
      summary: null,
      stoppedBy: null,
      startedAt: seen?.at ?? ts,
      endedAt: null,
    },
    b,
  );
  return put(state, t);
}

const fromReport = (status: 'completed' | 'failed' | 'stopped', exitCode: number | null): BackgroundTaskStatus =>
  status === 'stopped' ? 'stopped' : status === 'failed' || (exitCode !== null && exitCode !== 0) ? 'failed' : 'finished';

function report(state: BackgroundState, e: Extract<SessionEvent, { type: 'background.task' }>): BackgroundState {
  const id = (e.toolCallId && state.byId[e.toolCallId] ? e.toolCallId : null) ?? (e.taskId ? state.byTaskId[e.taskId] : undefined);
  const t = id ? state.byId[id] : undefined;
  if (!t) return state;
  const withPath = { ...t, outputPath: e.outputPath ?? t.outputPath, taskId: t.taskId ?? e.taskId };
  if (e.status === 'running') return put(state, withPath);
  // The first end wins; a later report only fills in what the first one did not say (a stop, then its exit code).
  if (t.status !== 'running' && t.status !== 'unknown') {
    return put(state, {
      ...withPath,
      exitCode: t.exitCode ?? e.exitCode,
      summary: t.summary ?? e.summary,
      stoppedBy: t.stoppedBy ?? e.stoppedBy,
    });
  }
  return put(state, {
    ...withPath,
    status: fromReport(e.status, e.exitCode),
    exitCode: e.exitCode,
    summary: e.summary ?? t.summary,
    stoppedBy: e.status === 'stopped' ? e.stoppedBy : null,
    endedAt: e.ts,
  });
}

/** The agent's process ended (or ADE stopped it) with tasks it never reported the end of. */
function orphan(state: BackgroundState, ts: string): BackgroundState {
  let next = state;
  for (const t of Object.values(state.byId)) if (live(t.status)) next = put(next, { ...t, status: 'unknown', endedAt: ts });
  return next;
}

/** Folds one event into the background state. Events that say nothing about background work return the same object. */
export function applyBackgroundEvent(state: BackgroundState, e: SessionEvent): BackgroundState {
  switch (e.type) {
    case 'tool.call': {
      if (e.background) return start(state, e.toolCallId, e.background, e.title, e.parentToolCallId, e.ts);
      if (e.subagent || (e.kind !== 'execute' && e.kind !== 'other')) return state;
      return { ...state, calls: { ...state.calls, [e.toolCallId]: { title: e.title, parent: e.parentToolCallId ?? null, at: e.ts } } };
    }
    case 'tool.update': {
      let next = state;
      if (e.background) next = start(next, e.toolCallId, e.background, e.title, e.parentToolCallId, e.ts);
      const t = next.byId[e.toolCallId];
      if (!t) return next;
      const text = contentText(e.content);
      // A start that failed never ran in the background.
      if (e.status === 'failed' && live(t.status)) return put(next, { ...t, launchResult: text ?? t.launchResult, status: 'failed', endedAt: e.ts });
      return text && text !== t.launchResult ? put(next, { ...t, launchResult: text }) : next;
    }
    case 'background.task':
      return report(state, e);
    case 'agent.features':
      // A new agent process: what the one before it still ran ended with it.
      return orphan(state, e.ts);
    case 'session.state_changed':
      return e.to === 'interrupted' || e.to === 'landed' || e.to === 'discarded' ? orphan(state, e.ts) : state;
    default:
      return state;
  }
}

export function deriveBackground(events: readonly SessionEvent[]): BackgroundState {
  return events.reduce(applyBackgroundEvent, emptyBackground());
}

export const backgroundList = (state: BackgroundState): BackgroundTask[] => state.order.flatMap((id) => (state.byId[id] ? [state.byId[id]!] : []));

export function backgroundCounts(state: BackgroundState): { total: number; running: number } {
  const all = Object.values(state.byId);
  return { total: all.length, running: all.filter((t) => live(t.status)).length };
}

export const BACKGROUND_STATUS_LABELS: Record<BackgroundTaskStatus, string> = {
  running: 'Running',
  finished: 'Finished',
  failed: 'Failed',
  stopped: 'Stopped',
  unknown: 'Unknown',
};

export const BACKGROUND_KIND_LABELS: Record<BackgroundKind, string> = {
  shell: 'Shell command',
  monitor: 'Monitor',
  other: 'Other',
};

/** Status in words, with the exit code when there is one: "Finished · exit 0". */
export function backgroundStatusText(t: BackgroundTask): string {
  const label = BACKGROUND_STATUS_LABELS[t.status];
  if (t.exitCode !== null && (t.status === 'finished' || t.status === 'failed')) return `${label} · exit ${t.exitCode}`;
  if (t.status === 'stopped' && t.stoppedBy) return `${label} by the ${t.stoppedBy}`;
  return label;
}

/** What ADE could read of a task's output. */
export interface BackgroundOutput {
  /** The whole output's line count. */
  lines: number;
  /** The last lines, oldest first. */
  tail: string[];
}

export interface BackgroundDigest {
  /** Null while it runs, or when its end was not reported. */
  durationMs: number | null;
  exitCode: number | null;
  /** Null when the output could not be read. */
  outputLines: number | null;
  lastLines: string[];
  /** Who stopped it, in words; null when it was not stopped. */
  stoppedBy: string | null;
}

const LAST_LINES = 5;

/** WA-12: a deterministic summary of a background task once it ended. No model call. */
export function backgroundDigest(t: BackgroundTask, output: BackgroundOutput | null): BackgroundDigest {
  const ended = t.endedAt ? Date.parse(t.endedAt) - Date.parse(t.startedAt) : NaN;
  const stoppedBy = t.status === 'stopped' ? (t.stoppedBy === 'agent' ? 'The agent' : t.stoppedBy === 'user' ? 'The user' : 'Not reported') : null;
  return {
    durationMs: Number.isFinite(ended) && t.status !== 'unknown' ? Math.max(0, ended) : null,
    exitCode: t.exitCode,
    outputLines: output ? output.lines : null,
    lastLines: output ? output.tail.filter((l) => l.trim()).slice(-LAST_LINES) : [],
    stoppedBy,
  };
}
