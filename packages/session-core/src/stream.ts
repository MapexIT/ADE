import { STREAM_LIMITS, type PermissionOption, type SessionEvent, type StreamEntry, type StreamKind, type ToolContent, type ToolKind } from '@ade/contracts';
import { loopTitle } from './loops.ts';
import { deciderLabel } from './trace.ts';

/**
 * WA-16 Activity stream: the pure fold from session events to stream lines, the collapse of repeats and the filters
 * (docs/FEATURES.md, WA-16; docs/ARCHITECTURE.md §21). Agent-neutral: everything comes from the ACP-derived events
 * ADE stores, so every agent reads the same.
 *
 * Timeline item keys (`itemKey`) are the keys `applyEvent` in `projection.ts` gives the matching item; the builders
 * below copy its formats, and `stream.test.ts` checks every key exists in `projectSession(events).items`.
 */

// ------------------------------------------------------------------------------------------------------- the fold

interface ToolState {
  title: string;
  kind: ToolKind;
  path: string | null;
  /** The sub-agent's words ("Explore · Map the auth module") once its launch is known. */
  subagent: string | null;
  subagentAnnounced: boolean;
  /** A command (`terminal/create`) this execute call runs; its exit line stands for the call's end. */
  terminalId: string | null;
  /** Created from an update whose call the fold never saw (it came before the stream started). */
  unseen: boolean;
}

interface SessionStream {
  tools: Record<string, ToolState>;
  commands: Record<string, { command: string; toolCallId: string | null }>;
  permissions: Record<string, { title: string; options: PermissionOption[] }>;
  turns: Record<string, number>;
  plan: { done: number; total: number } | null;
  loops: Record<string, string>;
}

/** Per session: open tool titles and kinds, command text by terminal id, last plan counts, turn numbers. */
export interface StreamFold {
  sessions: Record<string, SessionStream>;
}

export const emptyStreamFold = (): StreamFold => ({ sessions: {} });

const emptySession = (): SessionStream => ({ tools: {}, commands: {}, permissions: {}, turns: {}, plan: null, loops: {} });

/** Turns remembered per session (a turn's number is needed only until it ends). */
const MAX_TURNS = 50;

// The timeline keys, as `applyEvent` builds them (projection.ts).
const toolKey = (toolCallId: string) => `tool:${toolCallId}`;
const commandKey = (terminalId: string) => `cmd:${terminalId}`;
const permissionKey = (requestId: string) => `perm:${requestId}`;
const turnKey = (turnId: string) => `turn:${turnId}`;
const userKey = (seq: number) => `user:${seq}`;
const messageKey = (messageId: string) => `agent-message:${messageId}`;
const noticeKey = (seq: number) => `notice:${seq}`;
const loopKey = (seq: number) => `loop:${seq}`;
const staleKey = (turnId: string | null, seq: number) => `stale:${turnId ?? seq}`;
const fenceKey = (turnId: string) => `fence:${turnId}`;
const warnedKey = (seq: number) => `context-warned:${seq}`;
const compactedKey = (seq: number) => `compacted:${seq}`;
const quotaKey = (seq: number) => `quota:${seq}`;

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

/** One line, at most `max` characters, with an ellipsis when cut. */
function excerpt(text: string, max: number): string {
  const one = oneLine(text);
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

/** The first sentence of a reply, at most `max` characters. */
function firstSentence(text: string, max = 140): string {
  const one = oneLine(text);
  const m = /^(.+?[.!?])(?=\s|$)/.exec(one);
  return excerpt(m ? m[1]! : one, max);
}

/** The last part of a path, for either separator. */
const fileName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;

const diffPath = (content: readonly ToolContent[] | null | undefined) => content?.find((c) => c.type === 'diff')?.path ?? null;
const terminalOf = (content: readonly ToolContent[] | null | undefined) => {
  const block = content?.find((c) => c.type === 'terminal');
  return block?.type === 'terminal' ? block.terminalId : null;
};

const ORIGIN_PREFIX: Record<string, string> = {
  composer: 'You',
  interrupt: 'You (interrupt)',
  'review-comment': 'You (review comment)',
  'reject-note': 'You (note with a rejection)',
  'loop-redirect': 'You (loop redirect)',
  'after-undo': 'You',
  fence: 'You (about the fence)',
  'fresh-start': 'Fresh start brief',
  'quota-resume': 'Resume after a usage limit',
  crosstalk: 'You (delivered a note)',
  loop: 'Loop', // PL-22
};

const EDIT_VERB: Partial<Record<ToolKind, string>> = { edit: 'Edited', delete: 'Deleted', move: 'Moved' };

function make(
  e: SessionEvent,
  kind: StreamKind,
  text: string,
  itemKey: string | null,
  extra: { path?: string | null; failed?: boolean; needsYou?: boolean } = {},
): StreamEntry {
  return {
    sessionId: e.sessionId,
    seq: e.seq,
    at: e.ts,
    kind,
    text: excerpt(text, STREAM_LIMITS.text),
    path: extra.path ? extra.path.slice(0, 1000) : null,
    failed: extra.failed ?? false,
    needsYou: extra.needsYou ?? false,
    itemKey,
  };
}

function subagentWords(launch: { agentType: string | null; description: string | null }): string {
  return [launch.agentType, launch.description].filter((x): x is string => !!x && !!x.trim()).map((x) => excerpt(x, 120)).join(' · ');
}

/** The line a finished tool call gives, or none (a command whose exit line already said it). */
function finishTool(s: SessionStream, e: SessionEvent, toolCallId: string, failed: boolean): StreamEntry[] {
  const t = s.tools[toolCallId];
  if (!t) return [];
  delete s.tools[toolCallId];
  const key = toolKey(toolCallId);
  const title = excerpt(t.title, 160);
  if (t.subagent !== null || t.subagentAnnounced) {
    const what = t.subagent || title || 'sub-agent';
    return [make(e, 'subagent', failed ? `Sub-agent failed: ${what}` : `Sub-agent finished: ${what}`, key, { failed })];
  }
  if (t.kind === 'execute') {
    if (t.terminalId) return [];
    if (!title) return [];
    return [make(e, 'command-ended', failed ? `${title} failed` : `${title} finished`, key, { failed })];
  }
  if (failed) return [make(e, 'tool-failed', `Failed: ${title || 'a tool call'}`, key, { failed: true, path: t.path })];
  const verb = EDIT_VERB[t.kind];
  if (verb) return [make(e, 'edit', t.path ? `${verb} ${fileName(t.path)}` : `${verb}: ${title || 'a file'}`, key, { path: t.path })];
  if (t.kind === 'read') return [make(e, 'read', t.path ? `Read ${fileName(t.path)}` : `Read: ${title || 'a file'}`, key, { path: t.path })];
  if (t.kind === 'search') return [make(e, 'search', `Searched: ${title || t.path || 'the code'}`, key, { path: t.path })];
  if (!title || t.unseen) return [];
  return [make(e, 'tool', title, key, { path: t.path })];
}

function announceSubagent(t: ToolState, e: SessionEvent, toolCallId: string): StreamEntry[] {
  if (t.subagentAnnounced || t.subagent === null) return [];
  t.subagentAnnounced = true;
  return [make(e, 'subagent', t.subagent ? `Started a sub-agent: ${t.subagent}` : 'Started a sub-agent', toolKey(toolCallId))];
}

/**
 * Folds one event and returns the lines it produces (zero, one or two). Mutates `fold`. Transient events (chunks,
 * command output) and everything a sub-agent does inside its own run (events with `parentToolCallId`) give no line;
 * a sub-agent's start and end come from its launch call.
 */
export function streamStep(fold: StreamFold, e: SessionEvent): StreamEntry[] {
  if ('parentToolCallId' in e && e.parentToolCallId) return [];
  const s = (fold.sessions[e.sessionId] ??= emptySession());
  switch (e.type) {
    case 'user.message': {
      const text = e.content.map((b) => (b.type === 'text' ? b.text : b.type === 'resource' ? `[${b.name}]` : '[image]')).join(' ');
      return [make(e, 'prompt', `${ORIGIN_PREFIX[e.origin ?? 'composer'] ?? 'You'}: ${excerpt(text, 100)}`, userKey(e.seq))];
    }
    case 'agent.message': {
      if (!e.text.trim()) return [];
      return [make(e, 'message', firstSentence(e.text), messageKey(e.messageId))];
    }
    case 'tool.call': {
      const launch = e.subagent ? subagentWords(e.subagent) : null;
      const t: ToolState = {
        title: e.title,
        kind: e.kind,
        path: e.locations[0] ?? diffPath(e.content),
        subagent: launch,
        subagentAnnounced: false,
        terminalId: terminalOf(e.content),
        unseen: false,
      };
      s.tools[e.toolCallId] = t;
      const out: StreamEntry[] = [];
      if (launch !== null) out.push(...announceSubagent(t, e, e.toolCallId));
      else if (e.kind === 'execute' && e.title.trim()) out.push(make(e, 'command', `Started ${excerpt(e.title, 160)}`, toolKey(e.toolCallId)));
      if (e.status === 'completed' || e.status === 'failed') out.push(...finishTool(s, e, e.toolCallId, e.status === 'failed'));
      return out;
    }
    case 'tool.update': {
      let t = s.tools[e.toolCallId];
      if (!t) {
        if (e.status !== 'completed' && e.status !== 'failed' && !e.subagent) return [];
        const diff = diffPath(e.content);
        t = { title: e.title ?? '', kind: diff ? 'edit' : 'other', path: null, subagent: null, subagentAnnounced: false, terminalId: null, unseen: true };
        s.tools[e.toolCallId] = t;
      }
      if (e.title) t.title = e.title;
      if (e.locations?.length) t.path = e.locations[0]!;
      t.path ??= diffPath(e.content);
      const terminal = terminalOf(e.content);
      if (terminal && !t.terminalId && s.commands[terminal]) {
        t.terminalId = terminal;
        s.commands[terminal].toolCallId = e.toolCallId;
      }
      const out: StreamEntry[] = [];
      if (e.subagent) {
        t.subagent = subagentWords(e.subagent);
        out.push(...announceSubagent(t, e, e.toolCallId));
      }
      if (e.status === 'completed' || e.status === 'failed') out.push(...finishTool(s, e, e.toolCallId, e.status === 'failed'));
      return out;
    }
    case 'command.started': {
      // A command an execute call runs (ACP `terminal/create` inside the call) joins that call: its start was
      // already said, and its exit line stands for the call's end. The newest open execute call without a
      // command is the one, as agents create the terminal while the call is open.
      const joined = Object.entries(s.tools)
        .reverse()
        .find(([, t]) => t.kind === 'execute' && t.subagent === null && (t.terminalId === e.terminalId || t.terminalId === null));
      s.commands[e.terminalId] = { command: e.command, toolCallId: joined ? joined[0] : null };
      if (joined) {
        joined[1].terminalId = e.terminalId;
        return [];
      }
      return [make(e, 'command', `Started ${excerpt(e.command, 160)}`, commandKey(e.terminalId))];
    }
    case 'command.exited': {
      const c = s.commands[e.terminalId];
      delete s.commands[e.terminalId];
      const command = c ? excerpt(c.command, 160) : 'A command';
      const failed = e.killed || (e.exitCode !== null ? e.exitCode !== 0 : e.signal !== null);
      const text = e.killed ? `${command} was stopped` : `${command} exited ${e.exitCode ?? e.signal ?? 'with no code'}`;
      return [make(e, 'command-ended', text, commandKey(e.terminalId), { failed })];
    }
    case 'permission.requested':
      s.permissions[e.requestId] = { title: e.title, options: e.options };
      return [make(e, 'approval-asked', `Asks: ${excerpt(e.title, 160)} · Needs you`, permissionKey(e.requestId), { needsYou: true })];
    case 'permission.decided': {
      const p = s.permissions[e.requestId];
      delete s.permissions[e.requestId];
      const about = p ? `: ${excerpt(p.title, 160)}` : '';
      if (e.decision.outcome === 'cancelled') return [make(e, 'approval-decided', `Closed without an answer${about}`, permissionKey(e.requestId))];
      const optionId = e.decision.optionId;
      const kind = p?.options.find((o) => o.optionId === optionId)?.kind;
      const verb = kind?.startsWith('allow') ? 'Allowed' : kind?.startsWith('reject') ? 'Rejected' : 'Answered';
      return [make(e, 'approval-decided', `${verb} by ${deciderLabel(e.decidedBy)}${about}`, permissionKey(e.requestId))];
    }
    case 'plan.updated': {
      const done = e.entries.filter((p) => p.status === 'completed').length;
      const total = e.entries.length;
      if (s.plan && s.plan.done === done && s.plan.total === total) return [];
      s.plan = { done, total };
      return [make(e, 'plan', total ? `Plan: ${done} of ${total} done` : 'Plan cleared', null)];
    }
    case 'turn.started': {
      s.turns[e.turnId] = e.index;
      const ids = Object.keys(s.turns);
      if (ids.length > MAX_TURNS) delete s.turns[ids[0]!];
      return [make(e, 'turn', `Turn ${e.index + 1} started`, turnKey(e.turnId))];
    }
    case 'turn.ended': {
      const index = s.turns[e.turnId];
      const name = index === undefined ? 'A turn' : `Turn ${index + 1}`;
      // Calls still open when a turn ends will not finish.
      s.tools = {};
      const failed = e.stopReason === 'error' || e.stopReason === 'refusal';
      const text =
        e.stopReason === 'end_turn'
          ? `${name} finished`
          : e.stopReason === 'cancelled'
            ? `${name} cancelled`
            : e.stopReason === 'error'
              ? `${name} stopped with an error`
              : e.stopReason === 'refusal'
                ? `${name} stopped: the agent refused to continue`
                : `${name} ended: ${e.stopReason.replace(/_/g, ' ')}`;
      return [make(e, 'turn', text, turnKey(e.turnId), { failed })];
    }
    case 'loop.detected': {
      // One line per loop (its first finding); later findings of the same loop update the same timeline card.
      const id = `${e.turnId}|${e.pattern}|${e.subject}`;
      if (s.loops[id]) return [];
      s.loops[id] = loopKey(e.seq);
      const ids = Object.keys(s.loops);
      if (ids.length > MAX_TURNS) delete s.loops[ids[0]!];
      return [make(e, 'loop', `May be looping: ${excerpt(loopTitle(e), 200)} · Needs you`, loopKey(e.seq), { needsYou: true })];
    }
    case 'stale.found': {
      const n = e.entries.length;
      return [make(e, 'stale', n === 1 ? '1 file it read has changed elsewhere' : `${n} files it read have changed elsewhere`, staleKey(e.turnId, e.seq), { path: n === 1 ? e.entries[0]!.path : null })];
    }
    // SR-12: an aside is not part of the conversation; the only line it gives is this one, under Messages.
    case 'aside.asked':
      return [make(e, 'message', `Asked aside: ${excerpt(e.question, 100)}`, null)];
    // PL-12: drift found for this session, one line per find, linked to the turn's card.
    case 'drift.found':
      return [make(e, 'drift', `Drift: ${e.summary}`, `drift:${e.turnId ?? e.seq}`)];
    case 'fence.crossed': {
      const n = e.paths.length + e.more;
      return [make(e, 'fence', n === 1 ? 'Changed 1 file outside its fence' : `Changed ${n} files outside its fence`, fenceKey(e.turnId), { path: n === 1 ? (e.paths[0] ?? null) : null })];
    }
    case 'context.warned':
      return [make(e, 'context', `Context nearly full (${Math.round(e.percent)}%)`, warnedKey(e.seq))];
    case 'context.compacted':
      return [make(e, 'context', 'The agent shortened its memory', compactedKey(e.seq))];
    case 'quota.reached':
      return [make(e, 'quota', 'Stopped on a usage limit · Needs you', quotaKey(e.seq), { failed: true, needsYou: true })];
    case 'session.state_changed':
      if (e.to === 'interrupted') return [make(e, 'state', 'Session interrupted', null)];
      if (e.to === 'landed') return [make(e, 'state', 'Landed', null)];
      if (e.to === 'discarded') return [make(e, 'state', 'Discarded', null)];
      return [];
    case 'notice':
      return e.level === 'error' ? [make(e, 'error', excerpt(e.text, 140), noticeKey(e.seq), { failed: true })] : [];
    default:
      return [];
  }
}

/** Folds a session's events, oldest first, from an empty fold; returns every line. */
export function streamFrom(events: readonly SessionEvent[], fold: StreamFold = emptyStreamFold()): StreamEntry[] {
  const out: StreamEntry[] = [];
  for (const e of events) out.push(...streamStep(fold, e));
  return out;
}

/**
 * Order across sessions: by time, then session id, then `seq`. Times are ISO strings written by one host process,
 * so they compare as text. Lines from one event keep the order they were made in (sort is stable).
 */
export function compareEntries(a: StreamEntry, b: StreamEntry): number {
  if (a.at !== b.at) return a.at < b.at ? -1 : 1;
  if (a.sessionId !== b.sessionId) return a.sessionId < b.sessionId ? -1 : 1;
  return a.seq - b.seq;
}

// --------------------------------------------------------------------------------------------------- collapse

/** Kinds whose repeats collapse into one line. */
const COLLAPSIBLE: ReadonlySet<StreamKind> = new Set(['read', 'search', 'edit']);

export const COLLAPSE_WITHIN_MS = 10_000;

/** One row of the list: a line, or repeats of the same kind by the same session collapsed into one. */
export interface StreamRow<T extends StreamEntry = StreamEntry> {
  first: T;
  entries: T[];
  text: string;
  failed: boolean;
  needsYou: boolean;
}

function names(entries: readonly StreamEntry[]): string[] {
  return [...new Set(entries.map((e) => (e.path ? fileName(e.path) : null)).filter((x): x is string => !!x))];
}

function groupText(kind: StreamKind, entries: readonly StreamEntry[]): string {
  const n = entries.length;
  if (kind === 'search') return `Searched ${n} times`;
  const verb = kind === 'read' ? 'Read' : 'Edited';
  const files = names(entries);
  if (files.length === 1) return `${verb} ${files[0]} ${n} times`;
  const count = Math.max(files.length, 1);
  const listed = files.slice(0, 3).join(', ');
  const more = files.length > 3 ? ` and ${files.length - 3} more` : '';
  return files.length ? `${verb} ${count} files: ${listed}${more}` : `${verb} ${n} files`;
}

/**
 * Groups repeats: lines of the same collapsible kind (reads, searches, edits) by the same session, each within
 * `withinMs` of the one before and with no other line of that session between them, become one row at the place of
 * the first. Lines of other sessions in between do not break a group, so busy agents still collapse.
 */
export function collapse<T extends StreamEntry>(entries: readonly T[], withinMs = COLLAPSE_WITHIN_MS): StreamRow<T>[] {
  const rows: StreamRow<T>[] = [];
  const open = new Map<string, { row: StreamRow<T>; lastAt: number }>();
  for (const e of entries) {
    const at = Date.parse(e.at);
    const g = open.get(e.sessionId);
    if (COLLAPSIBLE.has(e.kind) && g && g.row.first.kind === e.kind && at - g.lastAt <= withinMs && at >= g.lastAt) {
      g.row.entries.push(e);
      g.lastAt = at;
      continue;
    }
    const row: StreamRow<T> = { first: e, entries: [e], text: e.text, failed: e.failed, needsYou: e.needsYou };
    rows.push(row);
    if (COLLAPSIBLE.has(e.kind)) open.set(e.sessionId, { row, lastAt: at });
    else open.delete(e.sessionId);
  }
  for (const r of rows) {
    if (r.entries.length < 2) continue;
    r.text = groupText(r.first.kind, r.entries);
    r.failed = r.entries.some((e) => e.failed);
    r.needsYou = r.entries.some((e) => e.needsYou);
  }
  return rows;
}

// ---------------------------------------------------------------------------------------------------- filters

export const STREAM_CHIPS = ['all', 'edits', 'commands', 'failures', 'needs-you', 'messages'] as const;
export type StreamChip = (typeof STREAM_CHIPS)[number];

export interface StreamFilter {
  chip: StreamChip;
  /** Sessions to show; empty for all. */
  sessions: readonly string[];
  /** Matched case-insensitively against the text and the path. */
  text: string;
  /** "Reads and searches": off by default. */
  reads: boolean;
}

export const defaultStreamFilter = (): StreamFilter => ({ chip: 'all', sessions: [], text: '', reads: false });

const CHIP_KINDS: Record<Exclude<StreamChip, 'all' | 'failures'>, ReadonlySet<StreamKind>> = {
  edits: new Set(['edit']),
  commands: new Set(['command', 'command-ended']),
  'needs-you': new Set(['approval-asked', 'approval-decided', 'loop', 'quota']),
  messages: new Set(['prompt', 'message']),
};

/** Whether a line passes the filter. Reads and searches show only with the switch on, whatever the chip. */
export function matches(entry: StreamEntry, filter: StreamFilter): boolean {
  if ((entry.kind === 'read' || entry.kind === 'search') && !filter.reads) return false;
  if (filter.sessions.length && !filter.sessions.includes(entry.sessionId)) return false;
  if (filter.chip === 'failures' && !entry.failed) return false;
  if (filter.chip !== 'all' && filter.chip !== 'failures' && !CHIP_KINDS[filter.chip].has(entry.kind)) return false;
  const needle = filter.text.trim().toLowerCase();
  if (needle && !entry.text.toLowerCase().includes(needle) && !(entry.path?.toLowerCase().includes(needle) ?? false)) return false;
  return true;
}
