import { CONTEXT_LIMITS, type BriefSection, type ContextCompaction, type ContextTurn, type ContextView, type MessageOrigin, type PlanEntry, type SessionEvent } from '@ade/contracts';
import { foldCorrections, ORIGIN_WORDS, promptText } from './lessons.ts';
import { openItems, receiptsFrom } from './receipt.ts';

/**
 * WA-13: the context gauge and fresh start. Pure and agent-neutral: everything comes from the `used` and `size` of
 * ACP usage reports and from stored events, so it is the same for every agent that reports usage. The host's
 * context watch runs `applyReport`; the renderer and `context.get` fold `contextFold`; the brief and the reminder are
 * built here with no model call.
 */

export const CONTEXT_THRESHOLDS = {
  /** A compaction is a fall of at least this share of what was in context... */
  compactFallRatio: 0.3,
  /** ...and at least this many tokens. */
  compactFallTokens: 20_000,
  /** Within a turn, a measurement is stored at most once per step of this many percent. */
  measureStep: 10,
  /** The default "nearly full" percentage; the setting runs from 60 to 95. */
  warnAt: 80,
  /** Turns needed before the popover estimates the turns left. */
  forecastMinTurns: 3,
  /** Growths (between turn ends) the median is taken over. */
  forecastWindow: 5,
  /** Characters of the agent's last message in the brief. */
  lastMessageChars: 1500,
  /** Lines of the last failing command's output in the brief. */
  failingLines: 30,
  /** Characters per token for the size estimate. */
  charsPerToken: 4,
  /** Longest single line kept for a later prompt or correction. */
  lineChars: 300,
  /** Most later prompts, corrections and files listed. */
  listMax: 40,
} as const;

export interface ContextReport {
  used: number;
  size: number;
}

/** 0 to 100, rounded and clamped (an agent can report more than its window). */
export function percentOf(used: number, size: number): number {
  if (!(size > 0) || !(used > 0)) return 0;
  return Math.min(100, Math.max(0, Math.round((used / size) * 100)));
}

/**
 * Whether `next` after `prev` in the same agent conversation is the agent shortening its memory: a fall of at least
 * 30% and 20,000 tokens. A change of window size (another model) is never a compaction.
 */
export function detectCompaction(prev: ContextReport | null, next: ContextReport): boolean {
  if (!prev || prev.size !== next.size) return false;
  const fall = prev.used - next.used;
  return fall >= CONTEXT_THRESHOLDS.compactFallTokens && fall >= prev.used * CONTEXT_THRESHOLDS.compactFallRatio;
}

// ------------------------------------------------------------------------------------------------ the host's watch

export interface ContextWatchState {
  /** The last report in this agent conversation; null after a (re)start of the agent or a fresh start. */
  last: ContextReport | null;
  turnId: string | null;
  /** The 10% step last stored in this turn (or outside a turn). */
  step: number | null;
  /** "Nearly full" was already said in this conversation. */
  warned: boolean;
}

/** The 10% step a report falls in (0 to 10), from the exact share rather than the rounded percentage. */
const stepOf = (r: ContextReport) => Math.min(10, Math.max(0, Math.floor(((r.size > 0 ? r.used / r.size : 0) * 100) / CONTEXT_THRESHOLDS.measureStep)));

export const emptyContextWatch = (): ContextWatchState => ({ last: null, turnId: null, step: null, warned: false });

export type ContextAction =
  | { kind: 'measured'; turnId: string | null; used: number; size: number }
  | { kind: 'compacted'; turnId: string | null; before: number; after: number; size: number }
  | { kind: 'warned'; turnId: string | null; used: number; size: number; percent: number };

/**
 * Folds one usage report. `end` is the report a turn ended with: it is always measured. Returns the next state and
 * what to record, in order. The input is not changed.
 */
export function applyReport(prev: ContextWatchState, report: ContextReport, warnAt: number, end = false): { state: ContextWatchState; actions: ContextAction[] } {
  const actions: ContextAction[] = [];
  const percent = percentOf(report.used, report.size);
  const step = stepOf(report);
  const state: ContextWatchState = { ...prev, last: { ...report } };
  if (detectCompaction(prev.last, report)) actions.push({ kind: 'compacted', turnId: prev.turnId, before: prev.last!.used, after: report.used, size: report.size });
  if (end || step !== prev.step || prev.last?.size !== report.size) {
    actions.push({ kind: 'measured', turnId: prev.turnId, used: report.used, size: report.size });
    state.step = step;
  }
  if (!prev.warned && percent >= warnAt) {
    actions.push({ kind: 'warned', turnId: prev.turnId, used: report.used, size: report.size, percent });
    state.warned = true;
  }
  return { state, actions };
}

/** Folds a stored event into the watch, so it can be rebuilt from the log after a restart. */
export function applyContextWatchEvent(prev: ContextWatchState, e: SessionEvent): ContextWatchState {
  switch (e.type) {
    case 'turn.started':
      return { ...prev, turnId: e.turnId, step: null };
    case 'turn.ended':
      return { ...prev, turnId: null, step: null };
    // Every agent (re)start announces itself; a reloaded conversation is not compared with what came before.
    case 'agent.features':
      return e.conversation === 'new' ? { ...emptyContextWatch(), turnId: prev.turnId } : { ...prev, last: null, step: null };
    case 'context.fresh_start':
      return { ...emptyContextWatch(), turnId: prev.turnId };
    case 'context.warned':
      return { ...prev, warned: true };
    case 'context.measured':
      return { ...prev, last: { used: e.used, size: e.size }, step: stepOf(e) };
    default:
      return prev;
  }
}

// ------------------------------------------------------------------------------------------------ the view

export interface ContextFold {
  /** The agent has reported a window size at least once in this session. */
  reported: boolean;
  /** Now, in the current conversation; null right after a fresh start until the agent reports again. */
  used: number | null;
  size: number | null;
  perTurn: ContextTurn[];
  compactions: ContextCompaction[];
  freshStarts: number;
  /** Turn id to its index, for `perTurn`. */
  turnIndex: Record<string, number>;
}

export const emptyContextFold = (): ContextFold => ({ reported: false, used: null, size: null, perTurn: [], compactions: [], freshStarts: 0, turnIndex: {} });

/** The event types `contextFold` reads, so the host can load only those. */
export const CONTEXT_EVENTS = ['turn.started', 'turn.ended', 'agent.features', 'context.measured', 'context.compacted', 'context.compaction_dismissed', 'context.fresh_start', 'context.warned'] as const satisfies readonly SessionEvent['type'][];
const CONTEXT_EVENT_SET: ReadonlySet<string> = new Set(CONTEXT_EVENTS);

const keep = <T>(list: T[], max: number) => (list.length > max ? list.slice(list.length - max) : list);

/** Folds one event. Returns the same object when the event does not concern the context. */
export function applyContextEvent(prev: ContextFold, e: SessionEvent): ContextFold {
  if (!CONTEXT_EVENT_SET.has(e.type)) return prev;
  switch (e.type) {
    case 'turn.started':
      return { ...prev, turnIndex: { ...prev.turnIndex, [e.turnId]: e.index } };
    case 'turn.ended': {
      // Events stored before WA-13 have no context fields.
      const used = e.usage?.contextUsed ?? null;
      const size = e.usage?.contextSize ?? null;
      if (used === null || size === null || !(size > 0)) return prev;
      const index = prev.turnIndex[e.turnId] ?? prev.perTurn.length;
      const perTurn = keep([...prev.perTurn.filter((t) => t.turnId !== e.turnId), { turnId: e.turnId, index, used, size }], CONTEXT_LIMITS.perTurn);
      return { ...prev, reported: true, used, size, perTurn };
    }
    case 'context.measured':
      return { ...prev, reported: true, used: e.used, size: e.size };
    case 'context.compacted':
      return {
        ...prev,
        compactions: keep([...prev.compactions, { seq: e.seq, turnId: e.turnId, before: e.before, after: e.after, size: e.size, dismissed: false }], CONTEXT_LIMITS.compactions),
      };
    case 'context.compaction_dismissed':
      return { ...prev, compactions: prev.compactions.map((c) => (c.seq === e.compactedSeq ? { ...c, dismissed: true } : c)) };
    // A hand-off, or a conversation the agent could not reload: what the one before held says nothing about this one.
    case 'agent.features':
      return e.conversation === 'new' ? { ...prev, used: null, size: null, perTurn: [] } : prev;
    case 'context.fresh_start':
      return { ...prev, used: null, size: null, perTurn: [], freshStarts: prev.freshStarts + 1 };
    default:
      return prev;
  }
}

export const contextFold = (events: readonly SessionEvent[]): ContextFold => events.reduce(applyContextEvent, emptyContextFold());

const median = (xs: readonly number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
};

/** The growth between consecutive turn ends, the most recent last. */
export function turnGrowth(perTurn: readonly Pick<ContextTurn, 'used'>[]): number[] {
  const out: number[] = [];
  for (let i = 1; i < perTurn.length; i++) out.push(perTurn[i]!.used - perTurn[i - 1]!.used);
  return out;
}

/**
 * About how many more turns fit at the median growth of the last turns. Null with fewer than three turns, when the
 * window size changed among them, or when the context is not growing.
 */
export function forecastTurns(perTurn: readonly Pick<ContextTurn, 'used' | 'size'>[]): number | null {
  if (perTurn.length < CONTEXT_THRESHOLDS.forecastMinTurns) return null;
  const recent = perTurn.slice(-(CONTEXT_THRESHOLDS.forecastWindow + 1));
  const size = recent.at(-1)!.size;
  if (recent.some((t) => t.size !== size)) return null;
  const growth = median(turnGrowth(recent));
  if (!(growth > 0)) return null;
  return Math.max(0, Math.floor((size - recent.at(-1)!.used) / growth));
}

export function contextView(fold: ContextFold, warnAt: number): ContextView {
  const percent = fold.used !== null && fold.size !== null ? percentOf(fold.used, fold.size) : null;
  return {
    reported: fold.reported,
    used: fold.used,
    size: fold.size,
    percent,
    perTurn: fold.perTurn,
    forecastTurns: forecastTurns(fold.perTurn),
    nearlyFull: percent !== null && percent >= warnAt,
    warnAt,
    compactions: fold.compactions,
    freshStarts: fold.freshStarts,
  };
}

// ------------------------------------------------------------------------------------------------ copy

const tokens = (n: number) => Math.round(n).toLocaleString('en-GB');

/** The chip: "Context 62%", "Context 84% · nearly full", or "Context not reported". */
export function contextChipText(v: Pick<ContextView, 'reported' | 'percent' | 'nearlyFull'>): string {
  if (v.percent === null) return v.reported ? 'Context: new conversation' : 'Context not reported';
  return `Context ${v.percent}%${v.nearlyFull ? ' · nearly full' : ''}`;
}

export const compactionTitle = (c: Pick<ContextCompaction, 'before' | 'after'>) =>
  `The agent shortened its memory here (${tokens(c.before)} to ${tokens(c.after)} tokens). Earlier instructions may have been summarised.`;

export const nearlyFullText = (percent: number) =>
  `The agent's context is ${percent}% full. Agents shorten their memory on their own when it fills up, and may lose earlier instructions. Fresh start, in the context chip, continues in a new conversation in the same worktree.`;

export const forecastText = (turns: number) => `At this rate, about ${turns} more ${turns === 1 ? 'turn' : 'turns'} (an estimate).`;

/** "About 2,100 tokens, 1% of the window". */
export function sizeText(estimatedTokens: number, size: number | null): string {
  const share = size ? `, ${Math.max(estimatedTokens > 0 ? 1 : 0, Math.round((estimatedTokens / size) * 100))}% of the window` : '';
  return `About ${tokens(estimatedTokens)} tokens${share}`;
}

export const estimateTokens = (text: string) => Math.ceil(text.length / CONTEXT_THRESHOLDS.charsPerToken);

// ------------------------------------------------------------------------------------------------ the brief

export interface BriefFile {
  path: string;
  additions: number;
  deletions: number;
  status: string;
}

export interface BriefInput {
  firstPrompt: string | null;
  laterPrompts: string[];
  corrections: { origin: MessageOrigin; text: string }[];
  plan: PlanEntry[];
  changedFiles: BriefFile[];
  failingCommand: { command: string; exitCode: number | null; tail: string } | null;
  receiptItems: string[];
  fence: string[];
  lastMessage: string | null;
}

export const BRIEF_SECTION_LABELS: Record<BriefSection, string> = {
  'first-prompt': 'The first prompt, in your words',
  'later-prompts': 'Later prompts (first line each)',
  corrections: 'Your corrections',
  plan: 'The plan with statuses',
  'changed-files': 'Changed files with line counts',
  'failing-command': 'The last failing command',
  receipt: 'Open receipt items',
  fence: 'The fence',
  'last-message': "The agent's last message",
};

const firstLine = (t: string) => (t.split(/\r?\n/).find((l) => l.trim()) ?? '').trim().slice(0, CONTEXT_THRESHOLDS.lineChars);
/** Quotes text line by line, so nothing in it reads as an instruction from ADE. */
const quote = (t: string) =>
  t
    .split(/\r?\n/)
    .map((l) => `> ${l}`.trimEnd())
    .join('\n');
const oneLine = (t: string) => t.replace(/\s+/g, ' ').trim().slice(0, CONTEXT_THRESHOLDS.lineChars);

/**
 * What a brief can say, from a session's stored events. Changed files come from Git, so the host adds them. Messages
 * a fresh start sent (the brief and the hand-over request) are not the user's prompts and are left out.
 */
export function briefInputFrom(events: readonly SessionEvent[]): Omit<BriefInput, 'changedFiles'> {
  const prompts: string[] = [];
  let plan: PlanEntry[] = [];
  let fence: string[] = [];
  let lastMessage: string | null = null;
  const commands = new Map<string, string>();
  let failing: BriefInput['failingCommand'] = null;
  for (const e of events) {
    switch (e.type) {
      case 'user.message':
        if (e.origin !== 'fresh-start') prompts.push(promptText(e.content));
        break;
      case 'plan.updated':
        plan = e.entries;
        break;
      case 'fence.set':
        fence = e.globs;
        break;
      case 'agent.message':
        if (!e.parentToolCallId && e.text.trim()) lastMessage = e.text.trim();
        break;
      case 'command.started':
        commands.set(e.terminalId, e.command);
        break;
      case 'command.exited':
        if (!e.killed && e.exitCode !== 0) {
          const lines = e.output.replace(/\s+$/, '').split(/\r?\n/);
          failing = { command: commands.get(e.terminalId) ?? 'a command', exitCode: e.exitCode, tail: lines.slice(-CONTEXT_THRESHOLDS.failingLines).join('\n') };
        } else if (!e.killed && commands.get(e.terminalId) === failing?.command) failing = null;
        break;
      default:
        break;
    }
  }
  const corrections = foldCorrections(events, () => null).map((c) => ({ origin: c.origin, text: c.text }));
  return {
    firstPrompt: prompts[0]?.trim() ? prompts[0] : null,
    laterPrompts: prompts.slice(1).map(firstLine).filter(Boolean),
    corrections,
    plan,
    failingCommand: failing,
    receiptItems: openItems(receiptsFrom(events)).map((i) => `Turn ${i.turnIndex + 1}: ${i.text}`),
    fence,
    lastMessage,
  };
}

const capList = <T>(list: readonly T[]) => ({ shown: list.slice(-CONTEXT_THRESHOLDS.listMax), more: Math.max(0, list.length - CONTEXT_THRESHOLDS.listMax) });

/** Each section's text, or null when it has nothing to say. */
export function briefParts(input: BriefInput): Record<BriefSection, string | null> {
  const later = capList(input.laterPrompts);
  const corrections = capList(input.corrections);
  const files = { shown: input.changedFiles.slice(0, CONTEXT_THRESHOLDS.listMax * 5), more: Math.max(0, input.changedFiles.length - CONTEXT_THRESHOLDS.listMax * 5) };
  const plan = input.plan.map((p) => `- ${p.status === 'completed' ? 'Done' : p.status === 'in_progress' ? 'In progress' : 'To do'}: ${oneLine(p.content)}`);
  return {
    'first-prompt': input.firstPrompt ? `The task, in the user's words:\n${quote(input.firstPrompt)}` : null,
    'later-prompts': later.shown.length
      ? `Later messages from the user (first line each, oldest first):\n${later.shown.map((l) => `- ${oneLine(l)}`).join('\n')}${later.more ? `\n- and ${later.more} earlier` : ''}`
      : null,
    corrections: corrections.shown.length
      ? `Corrections the user made (keep following them):\n${corrections.shown.map((c) => `- ${ORIGIN_WORDS[c.origin]}: ${oneLine(c.text)}`).join('\n')}${corrections.more ? `\n- and ${corrections.more} earlier` : ''}`
      : null,
    plan: plan.length ? `The plan so far:\n${plan.join('\n')}` : null,
    'changed-files': files.shown.length
      ? `Files changed so far (read them in the worktree; they hold the work done):\n${files.shown.map((f) => `- ${f.path} (${f.status === 'binary' ? 'binary' : `+${f.additions} -${f.deletions}`})`).join('\n')}${files.more ? `\n- and ${files.more} more` : ''}`
      : null,
    'failing-command': input.failingCommand
      ? `The last command that failed: \`${oneLine(input.failingCommand.command)}\`, ${input.failingCommand.exitCode === null ? 'stopped by a signal' : `exit code ${input.failingCommand.exitCode}`}.${input.failingCommand.tail.trim() ? ` Its last lines:\n${quote(input.failingCommand.tail)}` : ''}`
      : null,
    receipt: input.receiptItems.length ? `Claims still to check from earlier turns:\n${input.receiptItems.slice(0, 20).map((i) => `- ${oneLine(i)}`).join('\n')}` : null,
    fence: input.fence.length ? `Only change files matching: ${input.fence.map((g) => `\`${g}\``).join(', ')}.` : null,
    'last-message': input.lastMessage
      ? `Your last message before the fresh start${input.lastMessage.length > CONTEXT_THRESHOLDS.lastMessageChars ? ' (its first 1,500 characters)' : ''}:\n${quote(input.lastMessage.slice(0, CONTEXT_THRESHOLDS.lastMessageChars))}`
      : null,
  };
}

export const BRIEF_INTRO =
  'This is a fresh start of an ongoing session: ADE ended the previous agent conversation to free its context window. You are in the same worktree, which already holds everything done so far. Read the files there rather than redoing work, then carry on with the task.';

/**
 * The fresh-start brief: the chosen sections in a fixed order, built from stored events with no model call. Text from
 * the user and the agent is quoted line by line.
 */
export function buildBrief(input: BriefInput, sections: readonly BriefSection[]): string {
  const parts = briefParts(input);
  const chosen = new Set(sections);
  const body = (Object.keys(parts) as BriefSection[]).filter((s) => chosen.has(s)).flatMap((s) => (parts[s] ? [parts[s]] : []));
  return [BRIEF_INTRO, ...body].join('\n\n');
}

/** The sections that have something to say. */
export const availableSections = (input: BriefInput): BriefSection[] =>
  (Object.entries(briefParts(input)) as [BriefSection, string | null][]).filter(([, t]) => t !== null).map(([s]) => s);

export interface ReminderInput {
  corrections: { origin: MessageOrigin; text: string }[];
  lessons: string[];
  fence: string[];
  receiptItems: string[];
}

/**
 * "Remind": after the agent shortened its memory, the user's own corrections in this session, the enabled lessons
 * sent with first prompts, the fence and the open receipt items, for the user to edit and send.
 */
export function buildReminder(input: ReminderInput): string {
  const parts = ['Your memory of this conversation was just shortened, so here is what I asked earlier. Keep following it.'];
  const corrections = capList(input.corrections).shown;
  if (corrections.length) parts.push(`My corrections in this session:\n${corrections.map((c) => `- ${oneLine(c.text)}`).join('\n')}`);
  if (input.lessons.length) parts.push(`My standing notes:\n${input.lessons.map((l) => `- ${oneLine(l)}`).join('\n')}`);
  if (input.fence.length) parts.push(`Only change files matching: ${input.fence.map((g) => `\`${g}\``).join(', ')}.`);
  if (input.receiptItems.length) parts.push(`Still to check from earlier turns:\n${input.receiptItems.slice(0, 20).map((i) => `- ${oneLine(i)}`).join('\n')}`);
  if (parts.length === 1) parts.push('Re-read the task and the files you changed before you continue.');
  return parts.join('\n\n');
}
