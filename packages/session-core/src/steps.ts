/**
 * WA-14 Live steps: the pure step fold (docs/FEATURES.md, WA-14; docs/ARCHITECTURE.md §19).
 *
 * A step is one thing the agent did: a thought, a reply, a tool call (by kind), a command, a sub-agent, or a wait
 * for an approval that belongs to no tool call. Steps are numbered within their turn from 1; steps a sub-agent took
 * are not numbered (`n` is 0) and are counted on the step that launched it. The fold reads only generic session
 * events, so it is the same for every agent (rule 6), and it gives the same steps live and from stored events.
 */
import type { SessionEvent, ToolContent, ToolKind } from '@ade/contracts';
import { commandItemKey, permissionItemKey, textItemKey, toolItemKey } from './projection.ts';

export type StepKind = 'thinking' | 'writing' | 'read' | 'edit' | 'delete' | 'move' | 'search' | 'fetch' | 'tool' | 'command' | 'subagent' | 'approval';
export type StepState = 'running' | 'done' | 'failed' | 'waiting' | 'cut-off';

export interface Step {
  /** `${turnIndex}:${n}` for a main-agent step; `${turnIndex}:s:${key}` for a step inside a sub-agent. */
  id: string;
  turnIndex: number;
  /** 1-based within the turn; 0 for sub-agent steps. */
  n: number;
  kind: StepKind;
  /** The agent's title (a command step: "Running {command}"). `stepLine` turns it into words. */
  title: string;
  /** The first location or diff path, when reported. */
  target: string | null;
  /** When it started and ended, in ms since the epoch. */
  startedAt: number;
  endedAt: number | null;
  /** False for a stored message or thought recorded before `startedAt` existed: its duration is not known. */
  startKnown: boolean;
  /** Time spent waiting for the user, closed waits only. */
  waitedMs: number;
  waitingSince: number | null;
  state: StepState;
  /** `exit 1 · 42 lines` for a command; the first line of a failed tool's text. */
  result: string | null;
  /** The timeline item to scroll to (`TimelineItem.key`); null for a sub-agent's words, which have none. */
  itemKey: string | null;
  toolCallId: string | null;
  terminalId: string | null;
  parentToolCallId: string | null;
  /** A sub-agent launch: the kind of sub-agent ("Explore"), when reported. */
  agentType: string | null;
  /** A sub-agent launch: how many steps the sub-agent took. */
  childSteps: number;
}

export interface StepTurn {
  index: number;
  turnId: string;
  startedAt: number;
  endedAt: number | null;
  /** The agent's stop reason (`end_turn`, `cancelled`, ...), `interrupted` when the session stopped under it. */
  stopReason: string | null;
  /** Main-agent steps in the turn (also those dropped by the cap). */
  steps: number;
  /** Some of its steps were dropped by the cap ("Earlier steps are in the timeline"). */
  cut: boolean;
}

export interface StepFold {
  steps: Step[];
  turns: StepTurn[];
  /** How many steps were dropped from the front by the cap; a step's position is `byId[id] - base`. */
  base: number;
  byId: Record<string, number>;
  /** Open bookkeeping. */
  toolStep: Record<string, string>;
  terminalStep: Record<string, string>;
  requestStep: Record<string, string>;
  /** The open thinking or writing step per stream ('' for the main agent, else the sub-agent's launch call). */
  textStep: Record<string, { messageId: string; kind: 'thinking' | 'writing'; stepId: string }>;
  /** Open main-agent steps, oldest first. */
  openMain: string[];
  /** Every open step (main and sub-agent), for closing at a turn end. */
  open: string[];
  /** The newest main-agent step. */
  lastMain: string | null;
  /** The open turn's position in `turns`, or -1. */
  turnAt: number;
}

/** The newest steps kept per session; older turns keep their line. */
export const MAX_STEPS = 3000;

export const emptySteps = (): StepFold => ({
  steps: [],
  turns: [],
  base: 0,
  byId: {},
  toolStep: {},
  terminalStep: {},
  requestStep: {},
  textStep: {},
  openMain: [],
  open: [],
  lastMain: null,
  turnAt: -1,
});

const TOOL_KIND: Record<ToolKind, StepKind> = {
  read: 'read',
  edit: 'edit',
  delete: 'delete',
  move: 'move',
  search: 'search',
  fetch: 'fetch',
  execute: 'command',
  think: 'thinking',
  switch_mode: 'tool',
  other: 'tool',
};

const at = (ts: string) => Date.parse(ts) || 0;

function targetOf(locations: readonly string[] | undefined | null, content: readonly ToolContent[] | null | undefined): string | null {
  const loc = locations?.[0];
  if (loc) return loc;
  const diff = content?.find((c) => c.type === 'diff');
  return diff?.type === 'diff' ? diff.path : null;
}

const terminalsOf = (content: readonly ToolContent[] | null | undefined) =>
  (content ?? []).flatMap((c) => (c.type === 'terminal' ? [c.terminalId] : []));

function failureText(content: readonly ToolContent[] | null | undefined): string | null {
  const text = content?.find((c) => c.type === 'text');
  if (text?.type !== 'text') return null;
  const line = text.text.split(/\r?\n/).find((l) => l.trim()) ?? '';
  const one = line.trim();
  return one ? (one.length > 120 ? `${one.slice(0, 119)}…` : one) : null;
}

/**
 * A copy-on-write working copy of a fold: the arrays and maps are copied the first time a batch changes them, and a
 * step or turn object is copied the first time the batch changes it, so unchanged steps keep their identity and a
 * batch of chunks that only extends an open step costs nothing.
 */
class Draft {
  f: StepFold;
  private copied = new Set<string>();
  private touched = new Set<string>();
  private turnsTouched = new Set<number>();
  changed = false;

  constructor(prev: StepFold) {
    this.f = prev;
  }

  private own<K extends keyof StepFold>(key: K): StepFold[K] {
    if (!this.changed) {
      this.f = { ...this.f };
      this.changed = true;
    }
    if (!this.copied.has(key)) {
      this.copied.add(key);
      const v = this.f[key];
      (this.f as unknown as Record<string, unknown>)[key] = Array.isArray(v) ? v.slice() : typeof v === 'object' && v !== null ? { ...v } : v;
    }
    return this.f[key];
  }

  set<K extends 'base' | 'lastMain' | 'turnAt'>(key: K, value: StepFold[K]) {
    if (this.f[key] === value) return;
    if (!this.changed) {
      this.f = { ...this.f };
      this.changed = true;
    }
    this.f[key] = value;
  }

  map<K extends 'byId' | 'toolStep' | 'terminalStep' | 'requestStep' | 'textStep'>(key: K): StepFold[K] {
    return this.own(key);
  }

  /** Empties a map (a turn ended). */
  clear(key: 'toolStep' | 'terminalStep' | 'requestStep' | 'textStep') {
    if (!Object.keys(this.f[key]).length) return;
    this.own(key);
    (this.f as unknown as Record<string, unknown>)[key] = {};
  }

  list<K extends 'openMain' | 'open'>(key: K): string[] {
    return this.own(key);
  }

  get(id: string | undefined | null): Step | null {
    if (!id) return null;
    const i = this.f.byId[id];
    return i === undefined ? null : (this.f.steps[i - this.f.base] ?? null);
  }

  /** A step to change in place (copied once per batch). */
  edit(id: string): Step | null {
    const i = this.f.byId[id];
    if (i === undefined) return null;
    const steps = this.own('steps');
    const pos = i - this.f.base;
    if (!steps[pos]) return null;
    if (!this.touched.has(id)) {
      this.touched.add(id);
      steps[pos] = { ...steps[pos] };
    }
    return steps[pos];
  }

  add(step: Step) {
    const steps = this.own('steps');
    this.map('byId')[step.id] = this.f.base + steps.length;
    steps.push(step);
    this.touched.add(step.id);
    this.list('open').push(step.id);
    if (step.n > 0) {
      this.list('openMain').push(step.id);
      this.set('lastMain', step.id);
    }
  }

  turn(): StepTurn | null {
    if (this.f.turnAt < 0) return null;
    const turns = this.own('turns');
    if (!this.turnsTouched.has(this.f.turnAt)) {
      this.turnsTouched.add(this.f.turnAt);
      turns[this.f.turnAt] = { ...turns[this.f.turnAt]! };
    }
    return turns[this.f.turnAt]!;
  }

  editTurnAt(pos: number): StepTurn {
    const turns = this.own('turns');
    if (!this.turnsTouched.has(pos)) {
      this.turnsTouched.add(pos);
      turns[pos] = { ...turns[pos]! };
    }
    return turns[pos]!;
  }

  pushTurn(t: StepTurn) {
    const turns = this.own('turns');
    turns.push(t);
    this.turnsTouched.add(turns.length - 1);
    this.set('turnAt', turns.length - 1);
  }
}

/** Closes a step: ends an open wait, drops it from the open lists and its stream's text slot. */
function close(d: Draft, id: string, state: StepState, ts: number) {
  const s = d.edit(id);
  if (!s || s.endedAt !== null) return;
  if (s.waitingSince !== null) {
    s.waitedMs += Math.max(0, ts - s.waitingSince);
    s.waitingSince = null;
  }
  s.endedAt = Math.max(ts, s.startedAt);
  s.state = state;
  if (d.f.open.includes(id)) {
    const open = d.list('open');
    open.splice(open.indexOf(id), 1);
  }
  if (s.n > 0 && d.f.openMain.includes(id)) {
    const main = d.list('openMain');
    main.splice(main.indexOf(id), 1);
  }
  const stream = s.parentToolCallId ?? '';
  if (d.f.textStep[stream]?.stepId === id) delete d.map('textStep')[stream];
}

/** Closes the open thinking or writing step of a stream (another step of the same stream started). */
function closeText(d: Draft, stream: string, ts: number) {
  const open = d.f.textStep[stream];
  if (open) close(d, open.stepId, 'done', ts);
}

interface NewStep {
  kind: StepKind;
  title: string;
  target?: string | null;
  startedAt: number;
  startKnown?: boolean;
  itemKey: string | null;
  toolCallId?: string | null;
  terminalId?: string | null;
  parentToolCallId?: string | null;
  agentType?: string | null;
}

/** Opens a step in the open turn; null when no turn is open (events outside a turn are not steps). */
function open(d: Draft, n: NewStep, key: string): Step | null {
  const turn = d.turn();
  if (!turn) return null;
  const parent = n.parentToolCallId ?? null;
  const stream = parent ?? '';
  closeText(d, stream, n.startedAt);
  let num = 0;
  let id: string;
  if (parent) {
    id = `${turn.index}:s:${key}`;
    const launch = d.f.toolStep[parent];
    const l = launch ? d.edit(launch) : null;
    if (l) l.childSteps++;
  } else {
    num = ++turn.steps;
    id = `${turn.index}:${num}`;
  }
  if (d.f.byId[id] !== undefined) return d.edit(id);
  const step: Step = {
    id,
    turnIndex: turn.index,
    n: num,
    kind: n.kind,
    title: n.title,
    target: n.target ?? null,
    startedAt: n.startedAt,
    endedAt: null,
    startKnown: n.startKnown ?? true,
    waitedMs: 0,
    waitingSince: null,
    state: 'running',
    result: null,
    itemKey: n.itemKey,
    toolCallId: n.toolCallId ?? null,
    terminalId: n.terminalId ?? null,
    parentToolCallId: parent,
    agentType: n.agentType ?? null,
    childSteps: 0,
  };
  d.add(step);
  return step;
}

/** Closes every open step of the turn and the turn itself. */
function endTurn(d: Draft, stopReason: string, ts: number, state: StepState) {
  for (const id of d.f.open.slice()) close(d, id, state, ts);
  const turn = d.turn();
  if (turn && turn.endedAt === null) {
    turn.endedAt = Math.max(ts, turn.startedAt);
    turn.stopReason = stopReason;
  }
  d.set('turnAt', -1);
  for (const key of ['toolStep', 'terminalStep', 'requestStep', 'textStep'] as const) d.clear(key);
}

function foldInto(d: Draft, e: SessionEvent): void {
  const ts = at(e.ts);
  switch (e.type) {
    case 'turn.started': {
      if (d.f.turnAt >= 0) endTurn(d, 'interrupted', ts, 'cut-off');
      d.pushTurn({ index: e.index, turnId: e.turnId, startedAt: ts, endedAt: null, stopReason: null, steps: 0, cut: false });
      return;
    }
    case 'turn.ended': {
      if (d.f.turnAt < 0 || d.f.turns[d.f.turnAt]!.turnId !== e.turnId) {
        // A turn already closed (the session was interrupted under it) keeps its first ending.
        return;
      }
      endTurn(d, e.stopReason, ts, e.stopReason === 'end_turn' ? 'done' : 'cut-off');
      return;
    }
    case 'session.state_changed': {
      if (e.to === 'interrupted' && d.f.turnAt >= 0) endTurn(d, 'interrupted', ts, 'cut-off');
      return;
    }
    case 'agent.thought.chunk':
    case 'agent.message.chunk': {
      const kind = e.type === 'agent.thought.chunk' ? 'thinking' : 'writing';
      const stream = e.parentToolCallId ?? '';
      const cur = d.f.textStep[stream];
      if (cur && cur.messageId === e.messageId && cur.kind === kind) return;
      const s = open(
        d,
        {
          kind,
          title: kind === 'thinking' ? 'Thinking' : 'Writing a reply',
          startedAt: ts,
          itemKey: e.parentToolCallId ? null : textItemKey(kind === 'thinking' ? 'agent-thought' : 'agent-message', e.messageId),
          parentToolCallId: e.parentToolCallId ?? null,
        },
        `${kind}:${e.messageId}`,
      );
      if (s) d.map('textStep')[stream] = { messageId: e.messageId, kind, stepId: s.id };
      return;
    }
    case 'agent.thought':
    case 'agent.message': {
      const kind = e.type === 'agent.thought' ? 'thinking' : 'writing';
      const stream = e.parentToolCallId ?? '';
      const cur = d.f.textStep[stream];
      if (cur && cur.messageId === e.messageId && cur.kind === kind) {
        close(d, cur.stepId, 'done', ts);
        return;
      }
      // Stored without its chunks (a reopened session): one closed step from when it started, if that was recorded.
      const started = e.startedAt ? at(e.startedAt) : 0;
      const s = open(
        d,
        {
          kind,
          title: kind === 'thinking' ? 'Thinking' : 'Writing a reply',
          startedAt: started && started <= ts ? started : ts,
          startKnown: !!started,
          itemKey: e.parentToolCallId ? null : textItemKey(kind === 'thinking' ? 'agent-thought' : 'agent-message', e.messageId),
          parentToolCallId: e.parentToolCallId ?? null,
        },
        `${kind}:${e.messageId}`,
      );
      if (s) close(d, s.id, 'done', ts);
      return;
    }
    case 'tool.call': {
      const known = d.f.toolStep[e.toolCallId];
      if (known) {
        // The agent sent the call again: refresh it.
        const s = d.edit(known);
        if (!s) return;
        s.title = s.terminalId && s.title.startsWith('Running ') ? s.title : e.title || s.title;
        s.target = targetOf(e.locations, e.content) ?? s.target;
        if (e.subagent) {
          s.kind = 'subagent';
          s.agentType = e.subagent.agentType ?? s.agentType;
          if (e.subagent.description) s.title = e.subagent.description;
        }
        for (const t of terminalsOf(e.content)) d.map('terminalStep')[t] = known;
        if (e.status === 'completed' || e.status === 'failed') {
          if (e.status === 'failed') s.result = failureText(e.content) ?? s.result;
          close(d, known, e.status === 'failed' ? 'failed' : 'done', ts);
        }
        return;
      }
      const s = open(
        d,
        {
          kind: e.subagent ? 'subagent' : TOOL_KIND[e.kind],
          title: e.subagent?.description || e.title,
          target: targetOf(e.locations, e.content),
          startedAt: ts,
          itemKey: toolItemKey(e.toolCallId),
          toolCallId: e.toolCallId,
          parentToolCallId: e.parentToolCallId ?? null,
          agentType: e.subagent?.agentType ?? null,
        },
        e.toolCallId,
      );
      if (!s) return;
      d.map('toolStep')[e.toolCallId] = s.id;
      for (const t of terminalsOf(e.content)) {
        d.map('terminalStep')[t] = s.id;
        s.terminalId ??= t;
      }
      if (e.status === 'completed' || e.status === 'failed') {
        if (e.status === 'failed') s.result = failureText(e.content);
        close(d, s.id, e.status === 'failed' ? 'failed' : 'done', ts);
      }
      return;
    }
    case 'tool.update': {
      const id = d.f.toolStep[e.toolCallId];
      if (!id) return;
      const s = d.edit(id);
      if (!s) return;
      if (e.title && !(s.terminalId && s.title.startsWith('Running '))) s.title = e.title;
      if (e.subagent) {
        s.kind = 'subagent';
        s.agentType = e.subagent.agentType ?? s.agentType;
        if (e.subagent.description) s.title = e.subagent.description;
      }
      s.target = targetOf(e.locations, e.content) ?? s.target;
      for (const t of terminalsOf(e.content)) {
        d.map('terminalStep')[t] = id;
        s.terminalId ??= t;
      }
      if (e.status === 'completed' || e.status === 'failed') {
        if (e.status === 'failed') s.result = failureText(e.content) ?? s.result;
        close(d, id, e.status === 'failed' ? 'failed' : 'done', ts);
      } else if (e.status === 'in_progress' && s.state === 'waiting' && s.waitingSince === null) s.state = 'running';
      return;
    }
    case 'command.started': {
      // The command joins the tool call that reported its terminal, or else the newest open command tool call that
      // has none yet: agents call `terminal/create` before they report the terminal in the call's content.
      let owner = d.get(d.f.terminalStep[e.terminalId]);
      if (!owner || owner.endedAt !== null) {
        owner = null;
        for (let i = d.f.open.length - 1; i >= 0; i--) {
          const c = d.get(d.f.open[i]);
          if (c && c.kind === 'command' && c.toolCallId && !c.terminalId) {
            owner = c;
            break;
          }
        }
      }
      if (owner) {
        const s = d.edit(owner.id)!;
        s.terminalId = e.terminalId;
        s.title = `Running ${e.command}`;
        d.map('terminalStep')[e.terminalId] = s.id;
        return;
      }
      const s = open(d, { kind: 'command', title: `Running ${e.command}`, startedAt: ts, itemKey: commandItemKey(e.terminalId), terminalId: e.terminalId }, `cmd:${e.terminalId}`);
      if (s) d.map('terminalStep')[e.terminalId] = s.id;
      return;
    }
    case 'command.exited': {
      const id = d.f.terminalStep[e.terminalId];
      const s = id ? d.edit(id) : null;
      if (!s) return;
      const lines = e.output ? e.output.replace(/\r?\n$/, '').split(/\r?\n/).length : 0;
      s.result = e.killed || (e.exitCode === null && e.signal) ? 'stopped' : `exit ${e.exitCode ?? '?'} · ${lines} line${lines === 1 ? '' : 's'}`;
      if (!s.toolCallId) close(d, s.id, e.killed ? 'cut-off' : e.exitCode === 0 ? 'done' : 'failed', ts);
      return;
    }
    case 'permission.requested': {
      const owner = d.get(d.f.toolStep[e.toolCallId]);
      if (owner && owner.endedAt === null) {
        const s = d.edit(owner.id)!;
        s.state = 'waiting';
        s.waitingSince = ts;
        d.map('requestStep')[e.requestId] = s.id;
        return;
      }
      const s = open(d, { kind: 'approval', title: e.title, startedAt: ts, itemKey: permissionItemKey(e.requestId), toolCallId: e.toolCallId }, `perm:${e.requestId}`);
      if (!s) return;
      s.state = 'waiting';
      s.waitingSince = ts;
      d.map('requestStep')[e.requestId] = s.id;
      return;
    }
    case 'permission.decided': {
      const id = d.f.requestStep[e.requestId];
      const s = id ? d.edit(id) : null;
      if (!s) return;
      delete d.map('requestStep')[e.requestId];
      if (s.waitingSince !== null) {
        s.waitedMs += Math.max(0, ts - s.waitingSince);
        s.waitingSince = null;
      }
      if (s.kind === 'approval') {
        s.result = e.decision.outcome === 'cancelled' ? 'cancelled' : null;
        close(d, s.id, 'done', ts);
      } else if (s.endedAt === null) s.state = 'running';
      return;
    }
    // AP-10: a question asked in a form waits for the user like an approval: "Waiting for you: <question>".
    case 'question.asked': {
      const title = e.questions.length === 1 ? e.questions[0]!.text : e.message;
      const s = open(d, { kind: 'approval', title: title || 'The agent asks', startedAt: ts, itemKey: `question:${e.requestId}` }, `question:${e.requestId}`);
      if (!s) return;
      s.state = 'waiting';
      s.waitingSince = ts;
      d.map('requestStep')[e.requestId] = s.id;
      return;
    }
    case 'question.answered': {
      const id = d.f.requestStep[e.requestId];
      const s = id ? d.edit(id) : null;
      if (!s) return;
      delete d.map('requestStep')[e.requestId];
      s.result = e.outcome === 'answered' ? null : e.outcome;
      close(d, s.id, 'done', ts);
      return;
    }
    default:
      return;
  }
}

function cap(d: Draft) {
  const over = d.f.steps.length - MAX_STEPS;
  if (over <= 0) return;
  const steps = d.f.steps;
  const dropped = steps.slice(0, over);
  const byId = d.map('byId');
  const cutTurns = new Set<number>();
  for (const s of dropped) {
    delete byId[s.id];
    cutTurns.add(s.turnIndex);
  }
  d.f.steps = steps.slice(over);
  d.set('base', d.f.base + over);
  d.f.turns.forEach((t, pos) => {
    if (cutTurns.has(t.index) && !t.cut) d.editTurnAt(pos).cut = true;
  });
}

/** Folds one event; returns a new object (or the same one when nothing changed). The input is not changed. */
export function applyStep(fold: StepFold, e: SessionEvent): StepFold {
  return applyStepAll(fold, [e]);
}

/** Folds a batch with one copy of what changes; unchanged steps keep their identity. Equal to the reduce. */
export function applyStepAll(fold: StepFold, es: readonly SessionEvent[]): StepFold {
  if (!es.length) return fold;
  const d = new Draft(fold);
  for (const e of es) foldInto(d, e);
  cap(d);
  return d.changed ? d.f : fold;
}

export const stepsFrom = (events: readonly SessionEvent[]): StepFold => applyStepAll(emptySteps(), events);

const stepAt = (fold: StepFold, id: string | null | undefined): Step | null => {
  if (!id) return null;
  const i = fold.byId[id];
  return i === undefined ? null : (fold.steps[i - fold.base] ?? null);
};

/** The newest open main-agent step. */
export function currentStep(fold: StepFold): Step | null {
  return stepAt(fold, fold.openMain[fold.openMain.length - 1]);
}

/** The main-agent step before the current one; with no current step, the newest main-agent step. */
export function previousStep(fold: StepFold): Step | null {
  const cur = currentStep(fold);
  if (!cur) return stepAt(fold, fold.lastMain);
  const i = fold.byId[cur.id];
  if (i === undefined) return null;
  for (let p = i - fold.base - 1; p >= 0; p--) {
    const s = fold.steps[p]!;
    if (s.n > 0) return s.turnIndex === cur.turnIndex ? s : null;
  }
  return null;
}

/** The open turn, or null. */
export const openTurn = (fold: StepFold): StepTurn | null => (fold.turnAt >= 0 ? (fold.turns[fold.turnAt] ?? null) : null);

const VERB: Partial<Record<StepKind, string>> = {
  read: 'Reading',
  edit: 'Editing',
  delete: 'Deleting',
  move: 'Moving',
  search: 'Searching',
  fetch: 'Fetching',
};

/** The file name of a path with an optional `:line`. */
export const stepFileName = (p: string) => p.split(/[\\/]/).pop() ?? p;

/** What a step is doing, in words: "Editing app.ts", "Running pnpm test", "Sub-agent: Explore · Map the auth module". */
export function stepLine(step: Step): string {
  switch (step.kind) {
    case 'thinking':
      return step.toolCallId ? step.title || 'Thinking' : 'Thinking';
    case 'writing':
      return 'Writing a reply';
    case 'subagent':
      return `Sub-agent: ${[step.agentType, step.title].filter(Boolean).join(' · ') || 'started'}`;
    case 'approval':
      return step.title;
    case 'command':
      return step.title;
    default: {
      const verb = VERB[step.kind];
      return verb && step.target ? `${verb} ${stepFileName(step.target)}` : step.title || verb || 'Using a tool';
    }
  }
}

/** The step's state in words. */
export const STEP_STATE_LABELS: Record<StepState, string> = {
  running: 'Running',
  done: 'Done',
  failed: 'Failed',
  waiting: 'Waiting for you',
  'cut-off': 'Cut off',
};

/** How long a step took (or has taken by `now`), without the time it waited for the user. */
export function stepDuration(step: Step, now: number): number {
  const end = step.endedAt ?? now;
  return Math.max(0, end - step.startedAt);
}

/** How long a step has waited for the user in all, the open wait included. */
export const stepWaited = (step: Step, now: number) => step.waitedMs + (step.waitingSince !== null ? Math.max(0, now - step.waitingSince) : 0);

/** The steps of one turn, in order. */
export const turnSteps = (fold: StepFold, index: number): Step[] => fold.steps.filter((s) => s.turnIndex === index);
