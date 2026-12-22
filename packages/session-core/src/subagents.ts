import { cutShort } from './stop-reasons.ts';
import type { SessionEvent, SubagentLaunch, ToolContent, ToolKind, ToolStatus } from '@ade/contracts';

/**
 * WA-12: the sub-agents a session's agent started, derived from session events alone. Agent-neutral: it reads only
 * the generic `subagent` and `parentToolCallId` fields the agent layer fills in, so any agent that reports them
 * shows here. Pure and incremental, like the timeline projection.
 */

export type SubagentStatus = 'running' | 'finished' | 'failed' | 'cancelled' | 'background';

export type SubagentStep =
  /** `text` is what was stored; `live` is text streamed since. The two together are what the user sees. */
  | { kind: 'message' | 'thought'; key: string; messageId: string; text: string; live: string; at: string }
  | {
      kind: 'tool';
      key: string;
      toolCallId: string;
      title: string;
      toolKind: ToolKind;
      status: ToolStatus;
      content: ToolContent[];
      locations: string[];
      startedAt: string;
      endedAt: string | null;
    }
  /** A sub-agent this one started. */
  | { kind: 'subagent'; key: string; id: string; at: string };

export interface Subagent {
  /** The id of the tool call that started it. */
  id: string;
  /** The sub-agent that started it; null when the main agent did. */
  parentId: string | null;
  depth: number;
  title: string;
  description: string | null;
  prompt: string | null;
  agentType: string | null;
  background: boolean;
  status: SubagentStatus;
  startedAt: string;
  endedAt: string | null;
  /** When it last did anything. */
  lastAt: string;
  steps: SubagentStep[];
  children: string[];
  /** Its final report: the text of its launch call's result. */
  result: string | null;
}

export interface SubagentState {
  byId: Record<string, Subagent>;
  /** Sub-agents the main agent started, in order. */
  roots: string[];
  /** Which sub-agent made each tool call, so an update without a parent still finds its owner. */
  owner: Record<string, string>;
  /** From `agent.features`: true when the agent reports sub-agents, false when it does not, null when unknown. */
  reported: boolean | null;
}

export const emptySubagents = (): SubagentState => ({ byId: {}, roots: [], owner: {}, reported: null });

const FINAL: ReadonlySet<ToolStatus> = new Set(['completed', 'failed']);
const RESULT_MAX = 20_000;

const contentText = (content: ToolContent[] | null) =>
  (content ?? [])
    .flatMap((c) => (c.type === 'text' ? [c.text] : []))
    .join('\n')
    .trim()
    .slice(0, RESULT_MAX) || null;

const mergeLaunch = (a: Subagent, launch: SubagentLaunch | undefined): Subagent =>
  launch
    ? {
        ...a,
        description: launch.description ?? a.description,
        prompt: launch.prompt ?? a.prompt,
        agentType: launch.agentType ?? a.agentType,
        background: launch.background || a.background,
      }
    : a;

function put(state: SubagentState, a: Subagent): SubagentState {
  return { ...state, byId: { ...state.byId, [a.id]: a } };
}

/** The sub-agent an event belongs to, if any. */
function ownerOf(state: SubagentState, parentToolCallId: string | undefined, toolCallId?: string): Subagent | null {
  if (parentToolCallId && state.byId[parentToolCallId]) return state.byId[parentToolCallId]!;
  const owner = toolCallId ? state.owner[toolCallId] : undefined;
  return owner ? (state.byId[owner] ?? null) : null;
}

function touch(a: Subagent, ts: string, steps: SubagentStep[]): Subagent {
  return { ...a, steps, lastAt: ts };
}

function upsertText(state: SubagentState, a: Subagent, kind: 'message' | 'thought', messageId: string, text: string, mode: 'chunk' | 'final', ts: string): SubagentState {
  const steps = a.steps.slice();
  for (let i = steps.length - 1; i >= 0; i--) {
    const s = steps[i]!;
    if (s.kind === kind && s.messageId === messageId) {
      steps[i] = mode === 'chunk' ? { ...s, live: s.live + text } : { ...s, text: s.text + text, live: '' };
      return put(state, touch(a, ts, steps));
    }
  }
  steps.push({ kind, key: `${kind}:${messageId}`, messageId, text: mode === 'final' ? text : '', live: mode === 'chunk' ? text : '', at: ts });
  return put(state, touch(a, ts, steps));
}

function launch(state: SubagentState, e: Extract<SessionEvent, { type: 'tool.call' }>): SubagentState {
  const existing = state.byId[e.toolCallId];
  if (existing) return put(state, mergeLaunch({ ...existing, title: e.title || existing.title }, e.subagent));
  const parent = ownerOf(state, e.parentToolCallId);
  const status: SubagentStatus = e.status === 'failed' ? 'failed' : e.status === 'completed' ? (e.subagent?.background ? 'background' : 'finished') : 'running';
  const a = mergeLaunch(
    {
      id: e.toolCallId,
      parentId: parent?.id ?? null,
      depth: parent ? parent.depth + 1 : 0,
      title: e.title,
      description: null,
      prompt: null,
      agentType: null,
      background: false,
      status,
      startedAt: e.ts,
      endedAt: status === 'running' ? null : e.ts,
      lastAt: e.ts,
      steps: [],
      children: [],
      result: null,
    },
    e.subagent,
  );
  let next = put(state, a);
  if (parent) {
    const p = next.byId[parent.id]!;
    next = put(next, touch({ ...p, children: [...p.children, a.id] }, e.ts, [...p.steps, { kind: 'subagent', key: `sub:${a.id}`, id: a.id, at: e.ts }]));
    next = { ...next, owner: { ...next.owner, [a.id]: parent.id } };
  } else next = { ...next, roots: [...next.roots, a.id] };
  return next;
}

function finishLaunch(state: SubagentState, e: Extract<SessionEvent, { type: 'tool.update' }>): SubagentState {
  const a0 = state.byId[e.toolCallId];
  if (!a0) return state;
  let a = mergeLaunch({ ...a0, title: e.title ?? a0.title, lastAt: e.ts }, e.subagent);
  if (e.status && FINAL.has(e.status) && (a.status === 'running' || a.status === 'background')) {
    const failed = e.status === 'failed';
    const background = !failed && a.background && a.status === 'running';
    a = {
      ...a,
      status: failed ? 'failed' : background ? 'background' : 'finished',
      endedAt: background ? null : e.ts,
      result: contentText(e.content) ?? a.result,
    };
  }
  return settleChildren(put(state, a), a.id, e.ts);
}

/**
 * What a sub-agent started and waited for cannot outlive it: when it ended, those still said to run ended with it (their
 * own end was never reported). Work it left in the background goes on until its own end is reported.
 */
function settleChildren(state: SubagentState, id: string, ts: string): SubagentState {
  const a = state.byId[id];
  if (!a || a.status === 'running' || a.status === 'background') return state;
  let next = state;
  for (const childId of a.children) {
    const child = next.byId[childId];
    if (!child || child.status !== 'running' || child.background) continue;
    next = settleChildren(put(next, { ...child, status: a.status === 'finished' ? 'finished' : 'cancelled', endedAt: ts }), childId, ts);
  }
  return next;
}

/**
 * A turn that ended normally waited for every sub-agent it started in the foreground. One still said to run finished
 * without its last update; one in the background goes on, and so does what it started.
 */
function settleTurn(state: SubagentState, ts: string): SubagentState {
  let next = state;
  for (const id of state.roots) {
    const a = next.byId[id];
    if (a?.status === 'running' && !a.background) next = settleChildren(put(next, { ...a, status: 'finished', endedAt: ts }), id, ts);
  }
  return next;
}

/** WA-12: the end of a background sub-agent, which only some sources report (Claude Code's transcript does). */
function endBackground(state: SubagentState, e: Extract<SessionEvent, { type: 'background.task' }>): SubagentState {
  const a = e.toolCallId ? state.byId[e.toolCallId] : undefined;
  if (!a || e.status === 'running' || (a.status !== 'background' && a.status !== 'running')) return state;
  let lastWords: string | null = null;
  for (let i = a.steps.length - 1; i >= 0 && !lastWords; i--) {
    const s = a.steps[i]!;
    if (s.kind === 'message') lastWords = stepText(s).trim() || null;
  }
  const status: SubagentStatus = e.status === 'failed' ? 'failed' : e.status === 'stopped' ? 'cancelled' : 'finished';
  return settleChildren(put(state, { ...a, status, endedAt: e.ts, lastAt: e.ts, result: a.result ?? lastWords ?? e.summary }), a.id, e.ts);
}

function stopRunning(state: SubagentState, ts: string): SubagentState {
  let next = state;
  for (const a of Object.values(state.byId)) {
    if (a.status === 'running' || a.status === 'background') next = put(next, { ...a, status: 'cancelled', endedAt: ts });
  }
  return next;
}

/** Folds one event into the sub-agent state. Events that say nothing about sub-agents return the same object. */
export function applySubagentEvent(state: SubagentState, e: SessionEvent): SubagentState {
  switch (e.type) {
    case 'agent.features':
      // Every agent start says this once, so whatever the process before it still ran ended with that process.
      return { ...stopRunning(state, e.ts), reported: e.subagents };
    case 'agent.message.chunk':
    case 'agent.thought.chunk':
    case 'agent.message':
    case 'agent.thought': {
      const a = ownerOf(state, e.parentToolCallId);
      if (!a || !e.text) return state;
      const kind = e.type.startsWith('agent.message') ? 'message' : 'thought';
      return upsertText(state, a, kind, e.messageId, e.text, e.type.endsWith('.chunk') ? 'chunk' : 'final', e.ts);
    }
    case 'tool.call': {
      if (e.subagent) return launch(state, e);
      const a = ownerOf(state, e.parentToolCallId, e.toolCallId);
      if (!a) return state;
      const step: SubagentStep = {
        kind: 'tool',
        key: `tool:${e.toolCallId}`,
        toolCallId: e.toolCallId,
        title: e.title,
        toolKind: e.kind,
        status: e.status,
        content: e.content,
        locations: e.locations,
        startedAt: e.ts,
        endedAt: FINAL.has(e.status) ? e.ts : null,
      };
      const at = a.steps.findIndex((s) => s.kind === 'tool' && s.toolCallId === e.toolCallId);
      const steps = a.steps.slice();
      if (at >= 0) steps[at] = { ...step, startedAt: (steps[at] as { startedAt: string }).startedAt };
      else steps.push(step);
      const next = put(state, touch(a, e.ts, steps));
      return { ...next, owner: { ...next.owner, [e.toolCallId]: a.id } };
    }
    case 'tool.update': {
      if (state.byId[e.toolCallId]) return finishLaunch(state, e);
      const a = ownerOf(state, e.parentToolCallId, e.toolCallId);
      if (!a) return state;
      const at = a.steps.findIndex((s) => s.kind === 'tool' && s.toolCallId === e.toolCallId);
      if (at < 0) return state;
      const s = a.steps[at] as Extract<SubagentStep, { kind: 'tool' }>;
      const status = e.status ?? s.status;
      const steps = a.steps.slice();
      steps[at] = { ...s, title: e.title ?? s.title, status, content: e.content ?? s.content, endedAt: s.endedAt ?? (FINAL.has(status) ? e.ts : null) };
      return put(state, touch(a, e.ts, steps));
    }
    case 'background.task':
      return endBackground(state, e);
    case 'turn.ended':
      return cutShort(e.stopReason) ? stopRunning(state, e.ts) : settleTurn(state, e.ts);
    case 'session.state_changed':
      return e.to === 'interrupted' || e.to === 'landed' || e.to === 'discarded' ? stopRunning(state, e.ts) : state;
    default:
      return state;
  }
}

export function deriveSubagents(events: readonly SessionEvent[]): SubagentState {
  return events.reduce(applySubagentEvent, emptySubagents());
}

/** Depth-first order, the way the tree shows them. */
export function subagentOrder(state: SubagentState): Subagent[] {
  const out: Subagent[] = [];
  const walk = (id: string) => {
    const a = state.byId[id];
    if (!a) return;
    out.push(a);
    for (const c of a.children) walk(c);
  };
  for (const id of state.roots) walk(id);
  return out;
}

export const stepText = (s: Extract<SubagentStep, { kind: 'message' | 'thought' }>) => s.text + s.live;

/** What it is doing right now, in words; null when it is not running. */
export function currentActivity(state: SubagentState, a: Subagent): string | null {
  if (a.status !== 'running' && a.status !== 'background') return null;
  for (let i = a.steps.length - 1; i >= 0; i--) {
    const s = a.steps[i]!;
    if (s.kind === 'tool') return s.status === 'pending' || s.status === 'in_progress' ? s.title : `Done: ${s.title}`;
    if (s.kind === 'subagent') {
      const child = state.byId[s.id];
      return child && (child.status === 'running' || child.status === 'background') ? `Waiting for sub-agent: ${child.description ?? child.title}` : 'Working';
    }
    if (stepText(s).trim()) return s.kind === 'message' ? 'Writing a message' : 'Thinking';
  }
  return 'Starting';
}

export interface SubagentDigest {
  /** Null while it runs, or when its end was not reported. */
  durationMs: number | null;
  toolCalls: number;
  byKind: { kind: ToolKind; count: number }[];
  filesChanged: string[];
  filesRead: string[];
  commands: string[];
  errors: string[];
  messages: number;
  subagents: number;
}

const pathOf = (location: string) => location.replace(/:\d+$/, '');
const CHANGES: ReadonlySet<ToolKind> = new Set(['edit', 'delete', 'move']);

/** WA-12: a deterministic summary of what a sub-agent did. No model call: counts and lists from its steps. */
export function subagentDigest(a: Subagent): SubagentDigest {
  const kinds = new Map<ToolKind, number>();
  const changed = new Set<string>();
  const read = new Set<string>();
  const commands: string[] = [];
  const errors: string[] = [];
  let toolCalls = 0;
  let messages = 0;
  for (const s of a.steps) {
    if (s.kind === 'message') messages++;
    if (s.kind !== 'tool') continue;
    toolCalls++;
    kinds.set(s.toolKind, (kinds.get(s.toolKind) ?? 0) + 1);
    const paths = [...s.locations.map(pathOf), ...s.content.flatMap((c) => (c.type === 'diff' ? [c.path] : []))];
    if (CHANGES.has(s.toolKind) || s.content.some((c) => c.type === 'diff')) for (const p of paths) changed.add(p);
    else if (s.toolKind === 'read' || s.toolKind === 'search') for (const p of paths) read.add(p);
    if (s.toolKind === 'execute') commands.push(s.title);
    if (s.status === 'failed') errors.push(s.title);
  }
  if (a.status === 'failed') errors.push(a.result ? `Sub-agent failed: ${a.result.split('\n')[0]!.slice(0, 200)}` : 'Sub-agent failed');
  for (const p of changed) read.delete(p);
  const ended = a.endedAt ? Date.parse(a.endedAt) - Date.parse(a.startedAt) : NaN;
  return {
    durationMs: Number.isFinite(ended) ? Math.max(0, ended) : null,
    toolCalls,
    byKind: [...kinds.entries()].map(([kind, count]) => ({ kind, count })).sort((x, y) => y.count - x.count || x.kind.localeCompare(y.kind)),
    filesChanged: [...changed].sort(),
    filesRead: [...read].sort(),
    commands,
    errors,
    messages,
    subagents: a.children.length,
  };
}

export const SUBAGENT_STATUS_LABELS: Record<SubagentStatus, string> = {
  running: 'Running',
  finished: 'Finished',
  failed: 'Failed',
  cancelled: 'Cancelled',
  background: 'In the background',
};

/** Counts for a header: how many there are and how many still run. */
export function subagentCounts(state: SubagentState): { total: number; running: number } {
  const all = Object.values(state.byId);
  return { total: all.length, running: all.filter((a) => a.status === 'running' || a.status === 'background').length };
}
