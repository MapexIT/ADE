import { TRANSIENT_EVENTS } from '@ade/contracts';
import { sleptText } from './awake.ts'; // PL-16
import type {
  AgentOption,
  AgentQuestion,
  QuestionAnswers,
  AvailableCommand,
  LoopLevel,
  LoopPattern,
  NoteFrom,
  NoteOutcome,
  PermissionDecision,
  PermissionOption,
  PlanEntry,
  PromptBlock,
  QuotaConfidence,
  QuotaKind,
  QuotaSessionView,
  ReasoningMethod,
  SessionEvent,
  SessionMode,
  StaleSource,
  ToolContent,
  ToolKind,
  ToolStatus,
  Usage,
} from '@ade/contracts';
import { checkedTarget, receiptFromEvent, type ReceiptState } from './receipt.ts';
import { applySubagentEvent, emptySubagents, type SubagentState } from './subagents.ts';
import { applyBackgroundEvent, emptyBackground, type BackgroundState } from './background.ts';
import { applyContextEvent, emptyContextFold, nearlyFullText, percentOf, type ContextFold } from './context.ts';
import { applyQuotaEvent, emptyQuota } from './quota.ts';
import { applyPlanReviewEvent, emptyPlanReviews, type PlanReviewFold } from './plan-review.ts'; // AP-13
import { cutShort } from './stop-reasons.ts';

export type TimelineItem =
  /**
   * CO-16: `noteFrom` is set on a note another session's agent left, which the user delivered. SR-10, SM-23: `replayed`
   * on a message from a conversation the agent replayed (Continue from a CLI, back from a terminal); it is outside any
   * of ADE's turns, so it starts an exchange of its own.
   */
  | { kind: 'user'; key: string; content: PromptBlock[]; noteFrom?: NoteFrom; replayed?: true }
  /** CO-16: this session's agent staked a claim on paths (a claim, not a lock). */
  | { kind: 'crosstalk-claim'; key: string; paths: string[]; reason: string }
  /** CO-16: this session's agent left a note for a peer; `outcome` is null while it waits for the user. */
  | { kind: 'crosstalk-note'; key: string; noteId: string; toSessionId: string; toName: string; text: string; outcome: NoteOutcome | null; deliveredText: string | null; edited: boolean }
  | { kind: 'agent-message'; key: string; messageId: string; text: string; streaming: boolean }
  /** WA-01: `elided` while its text is left out of an older item (opened.ts); the timeline fetches it when near. */
  | { kind: 'agent-thought'; key: string; messageId: string; text: string; streaming: boolean; elided?: true }
  | {
      kind: 'tool-call';
      key: string;
      toolCallId: string;
      title: string;
      toolKind: ToolKind;
      status: ToolStatus;
      content: ToolContent[];
      locations: string[];
      elided?: true;
    }
  | {
      kind: 'permission';
      key: string;
      requestId: string;
      title: string;
      detail: string | null;
      toolKind: ToolKind | null;
      options: PermissionOption[];
      decision: PermissionDecision | null;
      decidedBy: string | null;
      note: string | null;
    }
  /** AP-10: the agent's questions, and how they were answered once they were. */
  | {
      kind: 'question';
      key: string;
      requestId: string;
      message: string;
      questions: AgentQuestion[];
      outcome: 'answered' | 'skipped' | 'cancelled' | null;
      answers: QuestionAnswers;
      answeredBy: string | null;
    }
  | { kind: 'turn'; key: string; turnId: string; index: number; stopReason: string | null }
  | { kind: 'notice'; key: string; level: 'info' | 'warning' | 'error'; text: string }
  | { kind: 'screenshot'; key: string; url: string; file: string }
  /** GN-01: a reasoning run before a turn, with its graph of steps. */
  | {
      kind: 'reasoning';
      key: string;
      runId: string;
      method: ReasoningMethod;
      plannedCalls: number;
      steps: ReasoningStepView[];
      outcome: 'sent' | 'cancelled' | 'failed' | null;
      approach: string | null;
      calls: number;
    }
  /** WA-10: a loop warning. Later findings for the same turn, pattern and subject update it in place. */
  | {
      kind: 'loop';
      key: string;
      turnId: string;
      pattern: LoopPattern;
      subject: string;
      count: number;
      level: LoopLevel;
      detail: string | null;
      state: 'active' | 'dismissed' | 'ended';
    }
  /** RV-16: a turn receipt, placed at the end of its turn even when the next turn has started. */
  | ({ kind: 'receipt'; key: string } & ReceiptState)
  /** CN-10: files a turn changed outside the session's fence, from both detectors, and those put back. */
  | {
      kind: 'fence';
      key: string;
      turnId: string;
      turnIndex: number;
      paths: { path: string; source: 'reported' | 'git' }[];
      more: number;
      restored: string[];
    }
  /** WA-13: the agent shortened its memory; `seq` is the `context.compacted` event's. */
  | { kind: 'context-compacted'; key: string; seq: number; turnId: string | null; before: number; after: number; size: number; dismissed: boolean }
  /** WA-13: a fresh start's divider, with the fill before it and the first fill after it once reported. */
  | { kind: 'fresh-start'; key: string; before: number | null; after: number | null }
  /**
   * SR-11: a turn ended on a usage limit (or the user marked it so). It takes the place of the turn's error notice,
   * whose text it keeps in `errorText`; "Not a limit" turns it back into that notice. `seq` is the event's.
   */
  | {
      kind: 'quota';
      key: string;
      seq: number;
      turnId: string | null;
      agentId: string;
      quotaKind: QuotaKind;
      resetAt: string | null;
      localAssumed: boolean;
      quote: string;
      confidence: QuotaConfidence;
      errorText: string | null;
      outcome: 'open' | 'not-a-limit' | 'handed-off';
    }
  /** PL-10: files the agent read changed elsewhere; one card per turn, later finds in the turn join it. */
  | { kind: 'stale'; key: string; turnId: string | null; entries: StaleCardEntry[] }
  /** PL-12: drift with another session or the repository was found; one card per turn, later finds join it. */
  | { kind: 'drift'; key: string; turnId: string | null; findingIds: string[]; summary: string }
  /** TM-04: a command the agent runs through ADE; `output` grows live until it exits. */
  | {
      kind: 'command';
      key: string;
      terminalId: string;
      command: string;
      cwd: string;
      output: string;
      truncated: boolean;
      running: boolean;
      exitCode: number | null;
      signal: string | null;
      killed: boolean;
      elided?: true;
    };

/** PL-10: one file on a stale-reads card; `seen` once the user marked this version as seen. */
export interface StaleCardEntry {
  path: string;
  source: StaleSource;
  upstreamBlob: string | null;
  otherSessionId: string | null;
  seen: boolean;
}

export interface ReasoningStepView {
  stepId: string;
  phase: string;
  label: string;
  parents: string[];
  status: 'running' | 'done' | 'failed';
  score: number | null;
  detail: string | null;
  /** When the step started and ended (ms since the epoch, from the events' timestamps); null when not reported. */
  startedAt: number | null;
  endedAt: number | null;
}

/** Live output kept per command in the view; the stored tail replaces it when the command exits. */
export const COMMAND_OUTPUT_LIMIT = 200_000;

export interface SessionView {
  items: TimelineItem[];
  plan: PlanEntry[];
  commands: AvailableCommand[];
  /** ST-11: the next prompts the agent suggests, until a prompt or new work spends them. */
  promptSuggestions: string[];
  /** AP-10: request ids of questions still waiting for an answer. */
  pendingQuestions: string[];
  /** AP-11: Auto Answers is on for this session. */
  autoAnswers: boolean;
  modeId: string | null;
  modes: SessionMode[];
  /** WA-19: the settings the agent offers for this session, with their current values. */
  options: AgentOption[];
  /** WA-19: the agent takes pictures in a prompt; null until it said. */
  images: boolean | null;
  turnCount: number;
  activeTurnId: string | null;
  pendingPermissions: string[];
  usage: Usage | null;
  /** GN-01: the reasoning run in progress, if any. */
  reasoningRunId: string | null;
  /** WA-12: the sub-agents the agent started. */
  subagents: SubagentState;
  /** WA-12: background tasks (shell commands, monitors) the agent started. */
  background: BackgroundState;
  /** WA-13: how full the agent's context is, its turn-end fills and compactions. */
  context: ContextFold;
  /** SR-11: the usage limit the session stopped on and the resume armed for it. */
  quota: QuotaSessionView;
  /** AP-13: every plan the agent proposed for review, as versions. */
  planReviews: PlanReviewFold;
  lastSeq: number;
  /** RV-24: the seq of the last event that can change acceptance evidence (criteria, evidence, ticks, turn ends, runs, landing). */
  acceptanceSeq: number;
}

export const emptyView = (): SessionView => ({
  items: [],
  plan: [],
  commands: [],
  promptSuggestions: [],
  pendingQuestions: [],
  autoAnswers: false,
  modeId: null,
  modes: [],
  options: [],
  images: null,
  turnCount: 0,
  activeTurnId: null,
  pendingPermissions: [],
  usage: null,
  reasoningRunId: null,
  subagents: emptySubagents(),
  background: emptyBackground(),
  context: emptyContextFold(),
  quota: emptyQuota(),
  planReviews: emptyPlanReviews(),
  lastSeq: -1,
  acceptanceSeq: -1,
});

/**
 * The timeline item keys other folds point at (WA-14 steps, `timelineFocus`). Shared so a step's `itemKey` can never
 * drift from the item `applyEvent` makes.
 */
export const textItemKey = (kind: 'agent-message' | 'agent-thought', messageId: string) => `${kind}:${messageId}`;
export const toolItemKey = (toolCallId: string) => `tool:${toolCallId}`;
export const commandItemKey = (terminalId: string) => `cmd:${terminalId}`;
export const permissionItemKey = (requestId: string) => `perm:${requestId}`;
export const turnItemKey = (turnId: string) => `turn:${turnId}`;

function replaceWhere(items: TimelineItem[], pred: (i: TimelineItem) => boolean, map: (i: TimelineItem) => TimelineItem) {
  // Search from the end: updates almost always target recent items.
  for (let i = items.length - 1; i >= 0; i--) {
    if (pred(items[i]!)) {
      const copy = items.slice();
      copy[i] = map(items[i]!);
      return copy;
    }
  }
  return null;
}

/** The item without its `elided` mark once an event brought the whole of what was left out. */
function whole<T extends object>(item: T, complete: boolean): T {
  if (!complete || !('elided' in item)) return item;
  const { elided: _, ...rest } = item as T & { elided?: true };
  return rest as T;
}

function upsertText(
  items: TimelineItem[],
  kind: 'agent-message' | 'agent-thought',
  messageId: string,
  text: string,
  mode: 'append' | 'final',
  offset?: number,
): TimelineItem[] {
  // WA-01: a chunk that says where it starts adds only what the item does not hold yet (a session opened mid-stream
  // got the text so far, and a chunk sent before that may still arrive).
  if (mode === 'append' && offset !== undefined) {
    const held = items.findLast((i) => i.kind === kind && i.messageId === messageId) as { text: string } | undefined;
    const have = held?.text.length ?? 0;
    if (offset < have) {
      if (offset + text.length <= have) return items;
      text = text.slice(have - offset);
    }
  }
  const last = items[items.length - 1];
  if (last && last.kind === kind && last.messageId === messageId) {
    const copy = items.slice();
    copy[copy.length - 1] = whole({ ...last, text: mode === 'append' ? last.text + text : text, streaming: mode === 'append' }, mode === 'final');
    return copy;
  }
  const updated = replaceWhere(
    items,
    (i) => i.kind === kind && i.messageId === messageId,
    (i) => whole({ ...(i as Extract<TimelineItem, { kind: typeof kind }>), text: mode === 'append' ? (i as { text: string }).text + text : text, streaming: mode === 'append' }, mode === 'final'),
  );
  if (updated) return updated;
  return [...items, { kind, key: textItemKey(kind, messageId), messageId, text, streaming: mode === 'append' }];
}

/**
 * RV-16: where a receipt goes: at the end of its turn, which is before the next turn's separator, or before the
 * next turn's prompt (recorded just before its separator). Appended when its turn is the last one or unknown.
 */
function receiptPosition(items: TimelineItem[], turnId: string): number {
  const at = items.findIndex((i) => i.kind === 'turn' && i.turnId === turnId);
  if (at === -1) return items.length;
  const next = items.findIndex((i, n) => n > at && i.kind === 'turn');
  if (next === -1) return items.length;
  return next - 1 > at && items[next - 1]!.kind === 'user' ? next - 1 : next;
}

/**
 * Reducer from session events to the view the UI renders. Pure and incremental: the UI calls it for every
 * live event, and on start-up folds the stored events through it to rebuild the timeline (WA-01).
 */
export function applyEvent(view: SessionView, event: SessionEvent): SessionView {
  const next = applyCore(view, event);
  if (next === view) return view;
  // WA-12: sub-agents fold alongside the timeline, from the same events.
  const subagents = applySubagentEvent(view.subagents, event);
  const background = applyBackgroundEvent(view.background, event);
  const context = applyContextEvent(view.context, event);
  const quota = applyQuotaEvent(view.quota, event);
  const planReviews = applyPlanReviewEvent(view.planReviews, event);
  if (subagents === next.subagents && background === next.background && context === next.context && quota === next.quota && planReviews === next.planReviews) return next;
  return { ...next, subagents, background, context, quota, planReviews };
}

function applyCore(view: SessionView, event: SessionEvent): SessionView {
  const transient = TRANSIENT_EVENTS.has(event.type);
  if (!transient && event.seq <= view.lastSeq) return view; // already applied
  const v: SessionView = { ...view, lastSeq: transient ? view.lastSeq : event.seq };
  switch (event.type) {
    case 'user.message':
      v.items = [
        ...v.items,
        { kind: 'user', key: `user:${event.seq}`, content: event.content, ...(event.noteFrom ? { noteFrom: event.noteFrom } : {}), ...(event.origin === 'cli' ? { replayed: true as const } : {}) },
      ];
      // ST-11: a prompt spends the agent's suggestion, and so does new work (ACP withdraws them when work starts).
      v.promptSuggestions = [];
      return v;
    case 'turn.started':
      v.promptSuggestions = [];
      v.turnCount = Math.max(v.turnCount, event.index + 1);
      v.activeTurnId = event.turnId;
      v.items = [...v.items, { kind: 'turn', key: turnItemKey(event.turnId), turnId: event.turnId, index: event.index, stopReason: null }];
      return v;
    case 'turn.ended': {
      v.activeTurnId = null;
      v.acceptanceSeq = event.seq;
      if (event.usage) v.usage = event.usage;
      const updated = replaceWhere(
        v.items,
        (i) => i.kind === 'turn' && i.turnId === event.turnId,
        (i) => ({ ...(i as Extract<TimelineItem, { kind: 'turn' }>), stopReason: event.stopReason }),
      );
      // A turn cut short (cancelled, its agent crashed, ADE closed) leaves the turn's unfinished tool calls failed: they
      // never complete. After a normal end a call may go on (a sub-agent or a background task), so it is left alone.
      const items = updated ?? v.items;
      const from = cutShort(event.stopReason) ? items.findIndex((i) => i.kind === 'turn' && i.turnId === event.turnId) : -1;
      v.items = items.map((i, n) =>
        (i.kind === 'agent-message' || i.kind === 'agent-thought') && i.streaming
          ? { ...i, streaming: false }
          : i.kind === 'loop' && i.turnId === event.turnId && i.state === 'active'
            ? { ...i, state: 'ended' }
            : from >= 0 && n > from && i.kind === 'tool-call' && (i.status === 'pending' || i.status === 'in_progress')
              ? { ...i, status: 'failed' }
              : i,
      );
      return v;
    }
    // WA-12: a sub-agent's words show in its own view, not as the main agent's.
    case 'agent.message.chunk':
      if (event.parentToolCallId) return v;
      v.items = upsertText(v.items, 'agent-message', event.messageId, event.text, 'append', event.offset);
      return v;
    case 'agent.thought.chunk':
      if (event.parentToolCallId) return v;
      v.items = upsertText(v.items, 'agent-thought', event.messageId, event.text, 'append', event.offset);
      return v;
    case 'agent.message':
      if (event.parentToolCallId) return v;
      v.items = upsertText(v.items, 'agent-message', event.messageId, event.text, 'final');
      return v;
    case 'agent.thought':
      if (event.parentToolCallId) return v;
      v.items = upsertText(v.items, 'agent-thought', event.messageId, event.text, 'final');
      return v;
    case 'tool.call': {
      const item: TimelineItem = {
        kind: 'tool-call',
        key: toolItemKey(event.toolCallId),
        toolCallId: event.toolCallId,
        title: event.title,
        toolKind: event.kind,
        status: event.status,
        content: event.content,
        locations: event.locations,
      };
      const updated = replaceWhere(v.items, (i) => i.kind === 'tool-call' && i.toolCallId === event.toolCallId, () => item);
      v.items = updated ?? [...v.items, item];
      return v;
    }
    case 'tool.update': {
      const updated = replaceWhere(
        v.items,
        (i) => i.kind === 'tool-call' && i.toolCallId === event.toolCallId,
        (i) => {
          const t = i as Extract<TimelineItem, { kind: 'tool-call' }>;
          return whole(
            {
              ...t,
              title: event.title ?? t.title,
              status: event.status ?? t.status,
              content: event.content ?? t.content,
              locations: event.locations ?? t.locations,
            },
            !!event.content,
          );
        },
      );
      if (updated) v.items = updated;
      return v;
    }
    case 'plan.updated':
      v.plan = event.entries;
      return v;
    case 'command.started': {
      const item: TimelineItem = {
        kind: 'command',
        key: commandItemKey(event.terminalId),
        terminalId: event.terminalId,
        command: event.command,
        cwd: event.cwd,
        output: '',
        truncated: false,
        running: true,
        exitCode: null,
        signal: null,
        killed: false,
      };
      v.items = replaceWhere(v.items, (i) => i.kind === 'command' && i.terminalId === event.terminalId, () => item) ?? [...v.items, item];
      return v;
    }
    case 'command.output': {
      const updated = replaceWhere(
        v.items,
        (i) => i.kind === 'command' && i.terminalId === event.terminalId,
        (i) => {
          const c = i as Extract<TimelineItem, { kind: 'command' }>;
          if (!c.running) return c;
          const output = c.output + event.chunk;
          const over = output.length > COMMAND_OUTPUT_LIMIT;
          return { ...c, output: over ? output.slice(output.length - COMMAND_OUTPUT_LIMIT) : output, truncated: c.truncated || over };
        },
      );
      if (updated) v.items = updated;
      return v;
    }
    case 'command.exited': {
      const updated = replaceWhere(
        v.items,
        (i) => i.kind === 'command' && i.terminalId === event.terminalId,
        (i) => whole({
          ...(i as Extract<TimelineItem, { kind: 'command' }>),
          output: event.output,
          truncated: event.truncated,
          running: false,
          exitCode: event.exitCode,
          signal: event.signal,
          killed: event.killed,
        }, true),
      );
      if (updated) v.items = updated;
      return v;
    }
    case 'permission.requested':
      v.pendingPermissions = [...v.pendingPermissions, event.requestId];
      v.items = [
        ...v.items,
        {
          kind: 'permission',
          key: permissionItemKey(event.requestId),
          requestId: event.requestId,
          title: event.title,
          detail: event.detail,
          toolKind: event.kind,
          options: event.options,
          decision: null,
          decidedBy: null,
          note: null,
        },
      ];
      return v;
    case 'permission.decided': {
      v.pendingPermissions = v.pendingPermissions.filter((id) => id !== event.requestId);
      const updated = replaceWhere(
        v.items,
        (i) => i.kind === 'permission' && i.requestId === event.requestId,
        (i) => ({ ...(i as Extract<TimelineItem, { kind: 'permission' }>), decision: event.decision, decidedBy: event.decidedBy, note: event.note }),
      );
      if (updated) v.items = updated;
      return v;
    }
    case 'commands.available':
      v.commands = event.commands;
      return v;
    case 'question.asked':
      v.pendingQuestions = [...v.pendingQuestions, event.requestId];
      v.items = [
        ...v.items,
        { kind: 'question', key: `question:${event.requestId}`, requestId: event.requestId, message: event.message, questions: event.questions, outcome: null, answers: {}, answeredBy: null },
      ];
      return v;
    case 'question.answered': {
      v.pendingQuestions = v.pendingQuestions.filter((id) => id !== event.requestId);
      const updated = replaceWhere(
        v.items,
        (i) => i.kind === 'question' && i.requestId === event.requestId,
        (i) => ({ ...(i as Extract<TimelineItem, { kind: 'question' }>), outcome: event.outcome, answers: event.answers, answeredBy: event.answeredBy }),
      );
      if (updated) v.items = updated;
      return v;
    }
    case 'auto_answers.changed':
      v.autoAnswers = event.enabled;
      return v;
    case 'prompt.suggestions':
      v.promptSuggestions = event.suggestions;
      return v;
    case 'mode.changed':
      v.modeId = event.modeId;
      if (event.available) v.modes = event.available;
      return v;
    case 'agent.features':
      if (event.images !== undefined) v.images = event.images;
      // Another agent, or the same one afresh: it says itself what it offers, and until then nothing is offered.
      if (event.conversation === 'new') {
        v.modeId = null;
        v.modes = [];
        v.options = [];
      }
      return v;
    case 'options.changed':
      v.options = event.options;
      return v;
    case 'notice':
      v.items = [...v.items, { kind: 'notice', key: `notice:${event.seq}`, level: event.level, text: event.text }];
      return v;
    // PL-16: a plain line where the computer slept, so a long gap is not read as a silent agent.
    case 'system.suspended':
      return v;
    case 'system.resumed':
      v.items = [...v.items, { kind: 'notice', key: `slept:${event.seq}`, level: 'info', text: sleptText(event.sleptMs) }];
      return v;
    case 'preview.screenshot':
      v.items = [...v.items, { kind: 'screenshot', key: `shot:${event.seq}`, url: event.url, file: event.file }];
      return v;
    case 'reasoning.started':
      v.reasoningRunId = event.runId;
      v.items = [
        ...v.items,
        { kind: 'reasoning', key: `reasoning:${event.runId}`, runId: event.runId, method: event.method, plannedCalls: event.plannedCalls, steps: [], outcome: null, approach: null, calls: 0 },
      ];
      return v;
    case 'reasoning.step': {
      const { stepId, phase, label, parents, status, score, detail } = event;
      const at_ = Date.parse(event.ts);
      const ts = Number.isFinite(at_) ? at_ : null;
      v.items =
        replaceWhere(
          v.items,
          (i) => i.kind === 'reasoning' && i.runId === event.runId,
          (i) => {
            const r = i as Extract<TimelineItem, { kind: 'reasoning' }>;
            const at = r.steps.findIndex((x) => x.stepId === stepId);
            // Timing comes from the events themselves: a step starts with its first report and ends with a done or failed one.
            const startedAt = at === -1 ? ts : (r.steps[at]!.startedAt ?? ts);
            const step: ReasoningStepView = { stepId, phase, label, parents, status, score, detail, startedAt, endedAt: status === 'running' ? null : ts };
            const steps = at === -1 ? [...r.steps, step] : r.steps.map((x, n) => (n === at ? step : x));
            return { ...r, steps, calls: steps.filter((x) => x.phase !== 'select' && x.phase !== 'resample').length };
          },
        ) ?? v.items;
      return v;
    }
    case 'reasoning.finished':
      if (v.reasoningRunId === event.runId) v.reasoningRunId = null;
      v.items =
        replaceWhere(
          v.items,
          (i) => i.kind === 'reasoning' && i.runId === event.runId,
          (i) => ({ ...(i as Extract<TimelineItem, { kind: 'reasoning' }>), outcome: event.outcome, approach: event.approach, calls: event.calls }),
        ) ?? v.items;
      return v;
    case 'loop.detected': {
      const updated = replaceWhere(
        v.items,
        (i) => i.kind === 'loop' && i.turnId === event.turnId && i.pattern === event.pattern && i.subject === event.subject,
        (i) => ({ ...(i as Extract<TimelineItem, { kind: 'loop' }>), count: event.count, level: event.level, detail: event.detail }),
      );
      v.items = updated ?? [
        ...v.items,
        {
          kind: 'loop',
          key: `loop:${event.seq}`,
          turnId: event.turnId,
          pattern: event.pattern,
          subject: event.subject,
          count: event.count,
          level: event.level,
          detail: event.detail,
          state: 'active',
        },
      ];
      return v;
    }
    case 'loop.dismissed':
      v.items = v.items.map((i) =>
        i.kind === 'loop' && i.turnId === event.turnId && i.state === 'active' ? { ...i, state: 'dismissed' } : i,
      );
      return v;
    case 'receipt.issued': {
      const item: TimelineItem = { kind: 'receipt', key: `receipt:${event.turnId}`, ...receiptFromEvent(event) };
      const items = v.items.filter((i) => !(i.kind === 'receipt' && i.turnId === event.turnId));
      v.items = [...items];
      v.items.splice(receiptPosition(items, event.turnId), 0, item);
      return v;
    }
    case 'receipt.checked': {
      const target = checkedTarget(
        v.items.filter((i): i is Extract<TimelineItem, { kind: 'receipt' }> => i.kind === 'receipt'),
        event.turnIndex,
      );
      if (target) v.items = v.items.map((i) => (i === target ? { ...target, checks: event.checks } : i));
      return v;
    }
    case 'receipt.acknowledged':
      v.items = v.items.map((i) => (i.kind === 'receipt' && i.turnId === event.turnId ? { ...i, acknowledged: true } : i));
      return v;
    case 'fence.crossed': {
      const fresh = (have: { path: string }[]) => event.paths.filter((p) => !have.some((h) => h.path === p)).map((path) => ({ path, source: event.source }));
      const existing = v.items.some((i) => i.kind === 'fence' && i.turnId === event.turnId);
      v.items = existing
        ? replaceWhere(
            v.items,
            (i) => i.kind === 'fence' && i.turnId === event.turnId,
            (i) => {
              const f = i as Extract<TimelineItem, { kind: 'fence' }>;
              return { ...f, paths: [...f.paths, ...fresh(f.paths)], more: f.more + event.more };
            },
          ) ?? v.items
        : [...v.items, { kind: 'fence', key: `fence:${event.turnId}`, turnId: event.turnId, turnIndex: event.turnIndex, paths: fresh([]), more: event.more, restored: [] }];
      return v;
    }
    case 'fence.restored':
      v.items = v.items.map((i) => (i.kind === 'fence' && i.turnId === event.turnId ? { ...i, restored: [...i.restored, ...event.paths.filter((p) => !i.restored.includes(p))] } : i));
      return v;
    case 'context.compacted':
      v.items = [...v.items, { kind: 'context-compacted', key: `compacted:${event.seq}`, seq: event.seq, turnId: event.turnId, before: event.before, after: event.after, size: event.size, dismissed: false }];
      return v;
    case 'context.compaction_dismissed':
      v.items = v.items.map((i) => (i.kind === 'context-compacted' && i.seq === event.compactedSeq ? { ...i, dismissed: true } : i));
      return v;
    case 'context.warned':
      v.items = [...v.items, { kind: 'notice', key: `context-warned:${event.seq}`, level: 'warning', text: nearlyFullText(event.percent) }];
      return v;
    case 'context.fresh_start':
      v.items = [
        ...v.items,
        { kind: 'fresh-start', key: `fresh:${event.seq}`, before: event.usedBefore !== null && event.sizeBefore ? percentOf(event.usedBefore, event.sizeBefore) : null, after: null },
      ];
      return v;
    case 'context.measured': {
      // The first fill after a fresh start completes its divider.
      const at = v.items.findLastIndex((i) => i.kind === 'fresh-start');
      const divider = v.items[at];
      if (divider?.kind === 'fresh-start' && divider.after === null) {
        v.items = v.items.slice();
        v.items[at] = { ...divider, after: percentOf(event.used, event.size) };
      }
      return v;
    }
    case 'quota.reached': {
      // The card replaces the turn's error notice: the last one after the turn's separator.
      const turnAt = event.turnId ? v.items.findIndex((i) => i.kind === 'turn' && i.turnId === event.turnId) : -1;
      let noticeAt = -1;
      if (event.confidence === 'error' && turnAt !== -1) {
        for (let n = v.items.length - 1; n > turnAt; n--) {
          const i = v.items[n]!;
          if (i.kind === 'turn') break;
          if (i.kind === 'notice' && i.level === 'error') {
            noticeAt = n;
            break;
          }
        }
      }
      const notice = noticeAt === -1 ? null : (v.items[noticeAt] as Extract<TimelineItem, { kind: 'notice' }>);
      const items = noticeAt === -1 ? v.items.slice() : v.items.filter((_, n) => n !== noticeAt);
      items.push({
        kind: 'quota',
        key: `quota:${event.seq}`,
        seq: event.seq,
        turnId: event.turnId,
        agentId: event.agentId,
        quotaKind: event.kind,
        resetAt: event.resetAt,
        localAssumed: event.localAssumed,
        quote: event.quote,
        confidence: event.confidence,
        errorText: notice?.text ?? null,
        outcome: 'open',
      });
      v.items = items;
      return v;
    }
    case 'quota.resume_cancelled':
      if (event.reason === 'not-a-limit' || event.reason === 'handed-off') {
        const outcome = event.reason;
        v.items = v.items.map((i) => (i.kind === 'quota' && i.seq === event.reachedSeq ? { ...i, outcome } : i));
      }
      return v;
    case 'stale.found': {
      const fresh = (have: StaleCardEntry[]) =>
        event.entries
          .filter((f) => !have.some((h) => h.path === f.path && h.upstreamBlob === f.upstreamBlob))
          .map((f) => ({ path: f.path, source: f.source, upstreamBlob: f.upstreamBlob, otherSessionId: f.otherSessionId, seen: false }));
      const existing = event.turnId !== null && v.items.some((i) => i.kind === 'stale' && i.turnId === event.turnId);
      v.items = existing
        ? (replaceWhere(
            v.items,
            (i) => i.kind === 'stale' && i.turnId === event.turnId,
            (i) => {
              const c = i as Extract<TimelineItem, { kind: 'stale' }>;
              return { ...c, entries: [...c.entries, ...fresh(c.entries)] };
            },
          ) ?? v.items)
        : [...v.items, { kind: 'stale', key: `stale:${event.turnId ?? event.seq}`, turnId: event.turnId, entries: fresh([]) }];
      return v;
    }
    case 'stale.seen': {
      const seen = new Set(event.entries.map((e) => `${e.path}|${e.upstreamBlob ?? ''}`));
      const marks = (c: Extract<TimelineItem, { kind: 'stale' }>) => c.entries.some((e) => !e.seen && seen.has(`${e.path}|${e.upstreamBlob ?? ''}`));
      v.items = v.items.map((i) =>
        i.kind === 'stale' && marks(i) ? { ...i, entries: i.entries.map((e) => (seen.has(`${e.path}|${e.upstreamBlob ?? ''}`) ? { ...e, seen: true } : e)) } : i,
      );
      return v;
    }
    // ST-12: the linked repositories and each one that landed show as notices; how the agent was told shows in the header.
    case 'links.set':
      v.items = [...v.items, { kind: 'notice', key: `links:${event.seq}`, level: 'info', text: `Linked repositories: ${event.repos.map((r) => r.name).join(', ')}. Each works in its own worktree on ${event.repos[0]!.branch}.` }];
      return v;
    case 'link.landed':
      v.items = [...v.items, { kind: 'notice', key: `link-landed:${event.seq}`, level: 'info', text: `${event.name}: ${event.mode === 'apply' ? `applied ${event.files.length} file(s) to the checkout` : `committed ${event.files.length} file(s) on the session branch`}.` }];
      return v;
    case 'quota.resume_armed':
    case 'quota.resumed':
    case 'usage.window':
    case 'fence.set':
    case 'sensitive.seen':
    case 'baseline.checked':
    case 'turnsearch.probed':
    case 'turnsearch.finished':
    case 'links.directories':
    case 'setup.started': // CN-11: the setup's commands, a rerun and failures show as notices of their own.
    case 'setup.finished':
    case 'background.task':
    case 'checkpoint.created':
    case 'session.state_changed':
    case 'session.discarded':
    case 'session.identity':
    case 'repeats.reviewed': // RV-23
    case 'tour.reviewed': // RV-27
      return v;
    // PL-12: the first find of each finding joins the turn's card; Intended changes nothing in the timeline.
    case 'drift.found': {
      const turnId = event.turnId;
      const card = turnId !== null ? v.items.find((i) => i.kind === 'drift' && i.turnId === turnId) : undefined;
      v.items = card
        ? v.items.map((i) => (i === card && i.kind === 'drift' ? { ...i, findingIds: [...i.findingIds, ...event.findingIds.filter((id) => !i.findingIds.includes(id))] } : i))
        : [...v.items, { kind: 'drift', key: `drift:${turnId ?? event.seq}`, turnId, findingIds: [...event.findingIds], summary: event.summary }];
      return v;
    }
    case 'drift.seen':
    case 'coverage.measured': // RV-25: Review reloads on `coverage.changed`
      return v;
    // RV-24: nothing in the timeline; Review and the header chip reload when `acceptanceSeq` moves.
    case 'session.landed':
    case 'run.finished':
    case 'acceptance.set':
    case 'acceptance.evidence':
    case 'acceptance.checked':
      v.acceptanceSeq = event.seq;
      return v;
    // SR-12: asides are never part of the conversation; the Aside pane folds them (`asideFold` in aside.ts).
    case 'aside.asked':
    case 'aside.answered':
    case 'aside.failed':
    case 'aside.deleted':
    case 'aside.pinned':
      return v;
    // CO-16
    case 'crosstalk.claim':
      v.items = [...v.items, { kind: 'crosstalk-claim', key: `claim:${event.seq}`, paths: [...event.paths], reason: event.reason }];
      return v;
    case 'crosstalk.note':
      v.items = [
        ...v.items,
        { kind: 'crosstalk-note', key: `note:${event.noteId}`, noteId: event.noteId, toSessionId: event.toSessionId, toName: event.toName, text: event.text, outcome: null, deliveredText: null, edited: false },
      ];
      return v;
    case 'crosstalk.note_resolved':
      v.items = v.items.map((i) => (i.kind === 'crosstalk-note' && i.noteId === event.noteId ? { ...i, outcome: event.outcome, deliveredText: event.text, edited: event.edited } : i));
      return v;
    // AP-13: folded into `planReviews` by `applyEvent`; the permission item stays the timeline entry.
    case 'plan_review.commented':
      return v;
    // RV-26: a trial in the user's checkout, as a line in the timeline (it is not a landing).
    case 'trial.started':
    case 'trial.updated':
    case 'trial.stopped':
      v.items = [...v.items, { kind: 'notice', key: `trial:${event.seq}`, level: 'info', text: trialNotice(event) }];
      return v;
  }
}

/** RV-26: the timeline line of a trial event. Pure. */
export function trialNotice(event: Extract<SessionEvent, { type: 'trial.started' | 'trial.updated' | 'trial.stopped' }>): string {
  const at = (n: number | null) => (n === null ? 'its latest state' : `turn ${n}`);
  if (event.type === 'trial.started') return `Tried in your checkout at ${at(event.turnNumber)} (${event.files.length === 1 ? '1 file' : `${event.files.length} files`}). Nothing was committed.`;
  if (event.type === 'trial.updated') return `Your checkout now shows ${at(event.turnNumber)}.`;
  const kept = event.keptFiles.length === 1 ? '1 file' : `${event.keptFiles.length} files`;
  switch (event.outcome) {
    case 'restored':
      return 'Stopped trying. Your checkout is back as it was.';
    case 'kept-in-session':
      return `Stopped trying. Your edits to ${kept} were kept in the session; your checkout is back as it was.`;
    case 'kept-in-checkout':
      return `Stopped trying. Your edits to ${kept} stayed in your checkout; the rest is back as it was.`;
    case 'thrown-away':
      return 'Stopped trying. Your edits made during the trial were thrown away; your checkout is back as it was.';
  }
}

export const projectSession = (events: readonly SessionEvent[]): SessionView => events.reduce(applyEvent, emptyView());
