import { ASIDE_LIMITS, type AsideAsOf, type AsideView, type SessionEvent, type SessionEventType, type TurnTokens } from '@ade/contracts';
import { briefInputFrom, CONTEXT_THRESHOLDS, type BriefFile } from './context.ts';
import { currentStep, openTurn, STEP_STATE_LABELS, stepLine, stepsFrom, type StepFold } from './steps.ts';

/**
 * SR-12 Ask aside, pure (docs/FEATURES.md, SR-12; docs/ARCHITECTURE.md §25). The brief ADE builds from stored events
 * with no model call, the prompt the aside's agent gets, where the session stood when it was asked, and the fold from
 * `aside.*` events to the Aside pane's cards. Agent-neutral: it reads only generic session events.
 */

export const ASIDE_EVENTS = ['aside.asked', 'aside.answered', 'aside.failed', 'aside.deleted', 'aside.pinned'] as const satisfies readonly SessionEventType[];

/** True for every `aside.*` event: none of them is part of the session's conversation. */
export const isAsideEvent = (e: { type: string }): boolean => e.type.startsWith('aside.');

// ------------------------------------------------------------------------------------------------ as of

/** Where the session stands: its open turn (or last turn) and the step it is on (or the last step of that turn). */
export function asideAsOf(fold: StepFold): AsideAsOf {
  const turn = openTurn(fold) ?? fold.turns.at(-1) ?? null;
  if (!turn) return { turn: null, step: null };
  const current = currentStep(fold);
  return { turn: turn.index + 1, step: current && current.turnIndex === turn.index ? current.n : turn.steps };
}

const clockOf = (iso: string) => {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

/** "as of step 14 of turn 3, 14:02". `clock` turns the ISO time into the shown time (the machine's by default). */
export function asOfText(asOf: AsideAsOf, askedAt: string, clock: (iso: string) => string = clockOf): string {
  const at = clock(askedAt);
  if (asOf.turn === null) return `before the first turn, ${at}`;
  if (!asOf.step) return `at the start of turn ${asOf.turn}, ${at}`;
  return `as of step ${asOf.step} of turn ${asOf.turn}, ${at}`;
}

// ------------------------------------------------------------------------------------------------ the brief

export interface AsideBriefInput {
  firstPrompt: string | null;
  laterPrompts: string[];
  plan: { status: string; content: string }[];
  /** The last steps in words, oldest first. */
  steps: string[];
  changedFiles: BriefFile[];
  /** The step it is on now, in words, or null when nothing runs. */
  current: string | null;
  lastMessage: string | null;
}

/** One step in words: "Turn 3, step 12: Editing app.ts (Done · exit 1 · 4 lines)". */
const stepWords = (s: { turnIndex: number; n: number; state: keyof typeof STEP_STATE_LABELS; result: string | null }, line: string) =>
  `Turn ${s.turnIndex + 1}, step ${s.n}: ${oneLine(line)} (${STEP_STATE_LABELS[s.state]}${s.result ? ` · ${oneLine(s.result)}` : ''})`;

/** What the brief can say, from the session's stored events; the changed files come from Git (the host adds them). */
export function asideBriefInput(events: readonly SessionEvent[], changedFiles: readonly BriefFile[], steps = ASIDE_LIMITS.steps): AsideBriefInput {
  const b = briefInputFrom(events.filter((e) => !isAsideEvent(e)));
  const fold = stepsFrom(events);
  const main = fold.steps.filter((s) => s.n > 0);
  const current = currentStep(fold);
  return {
    firstPrompt: b.firstPrompt,
    laterPrompts: b.laterPrompts,
    plan: b.plan.map((p) => ({ status: p.status, content: p.content })),
    steps: main.slice(-steps).map((s) => stepWords(s, stepLine(s))),
    changedFiles: [...changedFiles],
    current: current ? `Step ${current.n} of turn ${current.turnIndex + 1}: ${oneLine(stepLine(current))} (${STEP_STATE_LABELS[current.state]})` : null,
    lastMessage: b.lastMessage,
  };
}

const oneLine = (t: string) => t.replace(/\s+/g, ' ').trim().slice(0, CONTEXT_THRESHOLDS.lineChars);
/** Quotes text line by line, so nothing in it reads as an instruction from ADE. */
const quote = (t: string) =>
  t
    .split(/\r?\n/)
    .map((l) => `> ${l}`.trimEnd())
    .join('\n');
const cutChars = (t: string, max: number) => (t.length > max ? `${t.slice(0, max)}\n[cut]` : t);

export const ASIDE_BRIEF_INTRO =
  'ADE wrote this brief from the stored events of a coding session, with no model call. Another run of the agent is working on that session right now in its own worktree; it does not see this.';

interface Budget {
  steps: number;
  later: number;
  files: number;
  first: number;
  message: number;
}

/** Each budget is tried in turn until the brief fits in `ASIDE_LIMITS.briefBytes`. */
const BUDGETS: readonly Budget[] = [
  { steps: ASIDE_LIMITS.steps, later: 40, files: 200, first: 6000, message: 1500 },
  { steps: 15, later: 20, files: 100, first: 4000, message: 1000 },
  { steps: 8, later: 10, files: 40, first: 2000, message: 600 },
  { steps: 3, later: 3, files: 10, first: 800, message: 300 },
];

const more = (n: number, words: string) => (n > 0 ? `\n- and ${n} ${words}` : '');

function render(input: AsideBriefInput, b: Budget): string {
  const later = input.laterPrompts.slice(-b.later);
  const steps = input.steps.slice(-b.steps);
  const files = input.changedFiles.slice(0, b.files);
  const plan = input.plan.map((p) => `- ${p.status === 'completed' ? 'Done' : p.status === 'in_progress' ? 'In progress' : 'To do'}: ${oneLine(p.content)}`);
  const parts = [
    ASIDE_BRIEF_INTRO,
    input.firstPrompt ? `The task, in the user's words:\n${quote(cutChars(input.firstPrompt, b.first))}` : null,
    later.length ? `Later messages from the user (first line each, oldest first):\n${later.map((l) => `- ${oneLine(l)}`).join('\n')}${more(input.laterPrompts.length - later.length, 'earlier')}` : null,
    plan.length ? `The plan so far:\n${plan.join('\n')}` : null,
    steps.length ? `The last ${steps.length === 1 ? 'step' : `${steps.length} steps`}, oldest first:\n${steps.map((s) => `- ${s}`).join('\n')}` : null,
    files.length
      ? `Files changed so far, against the session's base (this folder holds them as they are now):\n${files.map((f) => `- ${f.path} (${f.status === 'binary' ? 'binary' : `+${f.additions} -${f.deletions}`})`).join('\n')}${more(input.changedFiles.length - files.length, 'more')}`
      : null,
    input.current ? `What it is doing now: ${input.current}` : null,
    input.lastMessage ? `The agent's last message:\n${quote(cutChars(input.lastMessage, b.message))}` : null,
  ];
  return parts.filter((p): p is string => p !== null).join('\n\n');
}

const encoder = new TextEncoder();
export const byteLength = (t: string) => encoder.encode(t).length;

/** Cuts text to at most `max` UTF-8 bytes without splitting a character. */
function cutBytes(t: string, max: number): string {
  if (byteLength(t) <= max) return t;
  let lo = 0;
  let hi = t.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (byteLength(t.slice(0, mid)) <= max) lo = mid;
    else hi = mid - 1;
  }
  // Never end on half of a surrogate pair.
  const code = t.charCodeAt(lo - 1);
  return t.slice(0, code >= 0xd800 && code <= 0xdbff ? lo - 1 : lo);
}

const CUT_NOTE = '\n[ADE cut the brief to 24 KB]';

/** The brief, at most 24 KB: lists shrink first, then the whole text is cut and says so. */
export function buildAsideBrief(input: AsideBriefInput): { text: string; bytes: number; cut: boolean } {
  for (const [i, budget] of BUDGETS.entries()) {
    const text = render(input, budget);
    const bytes = byteLength(text);
    if (bytes <= ASIDE_LIMITS.briefBytes) return { text, bytes, cut: i > 0 };
  }
  const text = cutBytes(render(input, BUDGETS.at(-1)!), ASIDE_LIMITS.briefBytes - byteLength(CUT_NOTE)) + CUT_NOTE;
  return { text, bytes: byteLength(text), cut: true };
}

/** About how many tokens a text is (4 characters a token), for the label. */
export const asideTokens = (bytes: number) => Math.max(0, Math.round(bytes / CONTEXT_THRESHOLDS.charsPerToken / 100) * 100);

/** The label for where the context came from. */
export function asideContextLabel(mode: 'fork' | 'brief', bytes: number): string {
  if (mode === 'fork') return "Using the agent's conversation";
  return `Using a brief from ADE · about ${asideTokens(bytes).toLocaleString('en-GB')} tokens`;
}

// ------------------------------------------------------------------------------------------------ the prompt

export const ASIDE_SENTENCE = 'Asked aside: the agent keeps working and does not see this';

/**
 * What the aside's agent is sent: what it is for, the context (the brief, or nothing when it forked the agent's own
 * conversation), the earlier question and answer for a follow-up (quoted), then the question as the user wrote it.
 */
export function asidePrompt(o: { mode: 'fork' | 'brief'; brief: string | null; question: string; earlier: readonly { question: string; answer: string }[] }): string {
  const parts = [
    'This is a side question from the user, asked aside. Answer it once, in words.',
    'Change no file and run nothing that writes: you are in a temporary copy of the session folder, every permission request is refused, and nothing you do here reaches the session.',
    o.mode === 'fork'
      ? 'Your conversation so far is the context. It is a copy: the original carries on without you and will not see this.'
      : `The context, from ADE:\n\n${o.brief ?? ''}`,
    ...o.earlier.map((e) => `Earlier in this aside the user asked:\n${quote(e.question)}\nThe answer was:\n${quote(e.answer)}`),
    `The question:\n${o.question}`,
  ];
  return parts.join('\n\n');
}

/** What Send to the agent puts in the message box, to edit. Nothing is sent. */
export const sendToAgentText = (a: { question: string; answer: string }) => `I asked aside: ${a.question.trim()}\n\nThe answer was:\n${a.answer.trim()}`;

// ------------------------------------------------------------------------------------------------ the fold

const num = (v: number | null | undefined) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);

/** Input plus output tokens, or the total, or null when the agent reported none. */
export function asideTokenCount(t: TurnTokens | null): number | null {
  if (!t) return null;
  const input = num(t.input);
  const output = num(t.output);
  if (input !== null || output !== null) return (input ?? 0) + (output ?? 0);
  return num(t.total);
}

/**
 * The asides of one session, pinned first and then newest first. `live` holds the answer streamed so far for asides
 * still running; deleted asides are gone.
 */
export function asideFold(events: readonly SessionEvent[], live: Readonly<Record<string, string>> = {}): AsideView[] {
  const byId = new Map<string, AsideView & { seq: number }>();
  for (const e of events) {
    switch (e.type) {
      case 'aside.asked':
        byId.set(e.asideId, {
          id: e.asideId,
          sessionId: e.sessionId,
          question: e.question,
          followUpOf: e.followUpOf,
          mode: e.mode,
          context: e.context,
          contextBytes: e.contextBytes,
          asOf: e.asOf,
          askedAt: e.ts,
          sandbox: e.sandbox,
          status: 'running',
          answer: live[e.asideId] ?? '',
          failure: null,
          reason: null,
          durationMs: null,
          tokens: null,
          costUsd: null,
          refused: 0,
          pinned: false,
          seq: e.seq,
        });
        break;
      case 'aside.answered': {
        const a = byId.get(e.asideId);
        if (a) Object.assign(a, { status: 'answered', answer: e.text, durationMs: e.durationMs, tokens: asideTokenCount(e.tokens), costUsd: e.costUsd, refused: e.refused });
        break;
      }
      case 'aside.failed': {
        const a = byId.get(e.asideId);
        if (a) Object.assign(a, { status: e.failure === 'cancelled' ? 'cancelled' : 'failed', answer: e.partial, failure: e.failure, reason: e.reason, durationMs: e.durationMs, refused: e.refused });
        break;
      }
      case 'aside.pinned': {
        const a = byId.get(e.asideId);
        if (a) a.pinned = e.on;
        break;
      }
      case 'aside.deleted':
        byId.delete(e.asideId);
        break;
      default:
        break;
    }
  }
  return [...byId.values()].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.seq - a.seq).map(({ seq: _seq, ...a }) => a);
}

/** Asides of the session still running, by id (asked, not answered, failed or deleted). */
export function runningAsides(events: readonly SessionEvent[]): string[] {
  const open = new Set<string>();
  for (const e of events) {
    if (e.type === 'aside.asked') open.add(e.asideId);
    else if (e.type === 'aside.answered' || e.type === 'aside.failed' || e.type === 'aside.deleted') open.delete(e.asideId);
  }
  return [...open];
}

/** The chain of earlier questions and answers a follow-up includes, oldest first. */
export function followUpChain(asides: readonly AsideView[], id: string | null): { question: string; answer: string }[] {
  const out: { question: string; answer: string }[] = [];
  const seen = new Set<string>();
  let at = id;
  while (at && !seen.has(at) && out.length < 10) {
    seen.add(at);
    const a = asides.find((x) => x.id === at);
    if (!a) break;
    out.unshift({ question: a.question, answer: a.answer });
    at = a.followUpOf;
  }
  return out;
}

/** The sandbox state in words: "Read-only · Not sandboxed". */
export const asideSandboxText = (sandbox: AsideView['sandbox']) =>
  `Read-only · ${sandbox === 'sandboxed' ? 'Sandboxed' : sandbox === 'commands-sandboxed' ? 'Commands sandboxed' : 'Not sandboxed'}`;

/** "12 s", "1 min 4 s". */
export function asideDurationText(ms: number | null): string {
  if (ms === null) return 'not finished';
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  return `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ''}`;
}

/** Tokens and cost in words, or "not reported". */
export function asideUsageText(a: Pick<AsideView, 'tokens' | 'costUsd'>): string {
  const parts = [a.tokens !== null ? `${Math.round(a.tokens).toLocaleString('en-GB')} tokens` : null, a.costUsd !== null ? `$${a.costUsd.toFixed(2)}` : null].filter(Boolean);
  return parts.length ? parts.join(' · ') : 'Tokens and cost not reported';
}
