import type { SessionEvent, SessionEventType } from '@ade/contracts';
import { sleptWords } from './awake.ts'; // PL-16
import { splitSentences } from './lessons.ts';
import { loopTitle } from './loops.ts';
import { receiptOpenItems, receiptsFrom, repoPath } from './receipt.ts';

/**
 * PL-07 Catch up: what moved in a session since the user last had it on screen. Pure and agent-neutral, built
 * from stored events only (no model call): the host folds the events after a session's reading position with
 * `catchUpDigest`, sorts by `catchUpRank` and sends `digestLines`, so the UI and the host tests read the same UK English copy.
 */

export const CATCH_UP_LIMITS = { lines: 6, text: 400, files: 3, commands: 3, rules: 3 } as const;

/** Event types the host reads after a reading position (never chunks or command output). */
export const CATCH_UP_EVENTS = [
  'turn.ended',
  'session.state_changed',
  'command.started',
  'command.exited',
  'permission.requested',
  'permission.decided',
  'receipt.issued',
  'loop.detected',
  'notice',
  'agent.message',
  'tool.call',
  'tool.update',
  'system.resumed', // PL-16
] as const satisfies readonly SessionEventType[];

/** Event types the host reads whatever the position: turn numbers and the receipts' later checks. */
export const CATCH_UP_CONTEXT_EVENTS = ['turn.started', 'receipt.issued', 'receipt.checked', 'receipt.acknowledged'] as const satisfies readonly SessionEventType[];

/** A permission answered by a workspace rule (AP-06) rather than by the user, a profile or ADE. */
export const isRuleDecision = (decidedBy: string) => decidedBy.startsWith('rule:');

/** True when the event alone is worth catching up on. Streaming text, reads and successful commands are not. */
export function isNews(e: SessionEvent): boolean {
  switch (e.type) {
    case 'turn.ended':
    case 'loop.detected':
      return true;
    case 'session.state_changed':
      return e.to === 'interrupted';
    case 'command.exited':
      return e.exitCode !== null && e.exitCode !== 0;
    case 'permission.decided':
      return isRuleDecision(e.decidedBy);
    case 'receipt.issued':
      return e.claims.some((c) => c.status !== 'supported') || e.findings.some((f) => f.level === 'warning');
    case 'notice':
      return e.level !== 'info';
    case 'system.resumed':
      return e.sleptMs > 0;
    default:
      return false;
  }
}

export interface CatchUpTurn {
  /** Zero-based, as stored; null when the turn's start is not known. */
  index: number | null;
  stopReason: string;
}

export interface CatchUpDigest {
  /** Events after the position that are news. Zero means the session has nothing to catch up on. */
  news: number;
  /** Sequence numbers of the first and last news event; -1 without news. */
  fromSeq: number;
  toSeq: number;
  /** Time of the last news event (ISO); null without news. */
  lastAt: string | null;
  turns: CatchUpTurn[];
  interrupted: boolean;
  failedCommands: { command: string; exitCode: number }[];
  /** Requests a workspace rule answered, grouped by command (or title), most first. */
  ruleAnswers: { subject: string; count: number }[];
  receiptItems: { turnIndex: number; text: string }[];
  loops: string[];
  notices: { level: 'warning' | 'error'; text: string }[];
  /** Distinct paths the agent reported editing, relative to the worktree with `/`. */
  files: string[];
  /** The first two sentences of the agent's last message after the position. */
  agentSaid: string | null;
  /** PL-16: how long the computer slept, in total, while the session was live after the position. */
  sleptMs: number;
}

const EDIT_KINDS = new Set(['edit', 'delete', 'move']);
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();
const cut = (s: string, max: number = CATCH_UP_LIMITS.text) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);

/**
 * Folds a session's events into what happened after `seenSeq` (-1: never looked at). `events` may hold earlier
 * events too: turn starts and receipt events before the position are used for turn numbers and for the open
 * items of receipts issued after it. `roots` are the worktree paths that reported absolute paths are made
 * relative to.
 */
export function catchUpDigest(events: readonly SessionEvent[], seenSeq: number, roots: readonly string[] = []): CatchUpDigest {
  const out: CatchUpDigest = {
    news: 0,
    fromSeq: -1,
    toSeq: -1,
    lastAt: null,
    turns: [],
    interrupted: false,
    failedCommands: [],
    ruleAnswers: [],
    receiptItems: [],
    loops: [],
    notices: [],
    files: [],
    agentSaid: null,
    sleptMs: 0,
  };
  const turnIndex = new Map<string, number>();
  const commands = new Map<string, string>();
  const requests = new Map<string, string>();
  const rules = new Map<string, number>();
  const files = new Set<string>();
  const newReceipts = new Set<string>();
  let said: string | null = null;
  const addPath = (p: string) => {
    const rel = repoPath(p, [...roots]);
    if (rel) files.add(rel);
  };

  for (const e of events) {
    if (e.type === 'turn.started') turnIndex.set(e.turnId, e.index);
    if (e.type === 'permission.requested') requests.set(e.requestId, oneLine(e.detail ?? e.title));
    if (e.type === 'command.started') commands.set(e.terminalId, oneLine(e.command));
    if (e.seq <= seenSeq) continue;
    if (isNews(e)) {
      out.news++;
      if (out.fromSeq < 0) out.fromSeq = e.seq;
      out.toSeq = e.seq;
      out.lastAt = e.ts;
    }
    switch (e.type) {
      case 'turn.ended':
        out.turns.push({ index: turnIndex.get(e.turnId) ?? null, stopReason: e.stopReason });
        break;
      case 'session.state_changed':
        if (e.to === 'interrupted') out.interrupted = true;
        break;
      case 'command.exited':
        if (e.exitCode !== null && e.exitCode !== 0) out.failedCommands.push({ command: commands.get(e.terminalId) ?? 'a command', exitCode: e.exitCode });
        break;
      case 'permission.decided':
        if (isRuleDecision(e.decidedBy)) {
          const subject = requests.get(e.requestId) ?? 'a request';
          rules.set(subject, (rules.get(subject) ?? 0) + 1);
        }
        break;
      case 'receipt.issued':
        newReceipts.add(e.turnId);
        break;
      case 'loop.detected':
        out.loops.push(loopTitle(e));
        break;
      case 'notice':
        if (e.level !== 'info') out.notices.push({ level: e.level, text: oneLine(e.text) });
        break;
      case 'agent.message':
        if (e.text.trim()) said = e.text;
        break;
      case 'tool.call':
        if (EDIT_KINDS.has(e.kind)) e.locations.forEach(addPath);
        for (const c of e.content) if (c.type === 'diff') addPath(c.path);
        break;
      case 'tool.update':
        for (const c of e.content ?? []) if (c.type === 'diff') addPath(c.path);
        break;
      case 'system.resumed':
        out.sleptMs += e.sleptMs;
        break;
      default:
        break;
    }
  }

  if (newReceipts.size) {
    const receipts = receiptsFrom(events);
    for (const r of receipts) {
      if (!newReceipts.has(r.turnId)) continue;
      for (const item of receiptOpenItems(receipts, r)) out.receiptItems.push({ turnIndex: item.turnIndex, text: item.text });
    }
  }
  out.ruleAnswers = [...rules].map(([subject, count]) => ({ subject, count })).sort((a, b) => b.count - a.count || a.subject.localeCompare(b.subject));
  out.files = [...files].sort();
  if (said) out.agentSaid = cut(oneLine(splitSentences(said).slice(0, 2).join(' ')));
  return out;
}

const FAILED_STOPS = new Set(['error', 'refusal']);

/**
 * How pressing a digest is; lower comes first. 0: a turn stopped with an error or the session was interrupted;
 * 1: open receipt items or loop warnings; 2: requests a workspace rule answered; 3: everything else (clean
 * finishes, failed commands inside a finished turn, warnings).
 */
export function catchUpRank(d: CatchUpDigest): number {
  if (d.interrupted || d.turns.some((t) => FAILED_STOPS.has(t.stopReason)) || d.notices.some((n) => n.level === 'error')) return 0;
  if (d.receiptItems.length || d.loops.length) return 1;
  if (d.ruleAnswers.length) return 2;
  return 3;
}

const plural = (n: number, word: string, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;
const turnNo = (t: CatchUpTurn) => (t.index === null ? 'A turn' : `Turn ${t.index + 1}`);

function listWords(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** "Turn 2 finished.", "Turns 2 and 3 finished.", "Turns 2 to 4 finished.", "Turns 2, 4 and 5 finished." */
function finishedLine(turns: readonly CatchUpTurn[]): string | null {
  if (!turns.length) return null;
  if (turns.length === 1) return `${turnNo(turns[0]!)} finished.`;
  const known = turns.map((t) => t.index).filter((i): i is number => i !== null).sort((a, b) => a - b);
  if (known.length !== turns.length) return `${turns.length} turns finished.`;
  const contiguous = known.every((v, i) => i === 0 || v === known[i - 1]! + 1);
  return contiguous && known.length > 2 ? `Turns ${known[0]! + 1} to ${known[known.length - 1]! + 1} finished.` : `Turns ${listWords(known.map((i) => String(i + 1)))} finished.`;
}

function withMore(items: readonly string[], shown: number): string {
  const head = items.slice(0, shown);
  return items.length > shown ? `${head.join(', ')} and ${items.length - shown} more` : listWords(head);
}

/** Every line of the digest, most pressing first, in UK English. The dialog shows the first six. */
export function digestLines(d: CatchUpDigest): string[] {
  const lines: string[] = [];
  if (d.interrupted) lines.push('The session was interrupted.');
  for (const t of d.turns) if (t.stopReason === 'error') lines.push(`${turnNo(t)} ended: the agent stopped with an error.`);
  for (const t of d.turns) if (t.stopReason === 'refusal') lines.push(`${turnNo(t)} ended: the agent refused to continue.`);
  for (const n of d.notices) if (n.level === 'error') lines.push(`Error: ${n.text}`);
  for (const r of d.receiptItems) lines.push(`Turn ${r.turnIndex + 1}: ${r.text}`);
  lines.push(...d.loops);
  for (const n of d.notices) if (n.level === 'warning') lines.push(`Warning: ${n.text}`);
  if (d.sleptMs > 0) lines.push(`Slept while working: the computer slept for ${sleptWords(d.sleptMs)}.`);
  if (d.failedCommands.length) {
    const list = d.failedCommands.map((c) => `${c.command} (exit ${c.exitCode})`);
    lines.push(`${plural(d.failedCommands.length, 'command')} failed: ${withMore(list, CATCH_UP_LIMITS.commands)}`);
  }
  if (d.ruleAnswers.length) {
    const total = d.ruleAnswers.reduce((n, r) => n + r.count, 0);
    const list = d.ruleAnswers.map((r) => `${r.subject} (${r.count})`);
    lines.push(`A workspace rule answered ${plural(total, 'request')}: ${withMore(list, CATCH_UP_LIMITS.rules)}`);
  }
  for (const t of d.turns) if (t.stopReason === 'cancelled') lines.push(`${turnNo(t)} was stopped before it finished.`);
  for (const t of d.turns) {
    if (['end_turn', 'error', 'refusal', 'cancelled'].includes(t.stopReason)) continue;
    lines.push(`${turnNo(t)} ended: ${t.stopReason.replace(/_/g, ' ')}.`);
  }
  const finished = finishedLine(d.turns.filter((t) => t.stopReason === 'end_turn'));
  if (finished) lines.push(finished);
  if (d.files.length) lines.push(`${plural(d.files.length, 'file')} changed: ${withMore(d.files, CATCH_UP_LIMITS.files)}`);
  return lines.map((l) => cut(l));
}

/** The lines the dialog shows and how many were left out. */
export function shownLines(d: CatchUpDigest): { lines: string[]; more: number } {
  const all = digestLines(d);
  return { lines: all.slice(0, CATCH_UP_LIMITS.lines), more: Math.max(0, all.length - CATCH_UP_LIMITS.lines) };
}

const pad = (n: number) => String(n).padStart(2, '0');
const clock = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** "2 h 10 min ago", "5 min ago", "just now". */
export function agoText(ms: number): string {
  const min = Math.floor(Math.max(0, ms) / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  return min % 60 ? `${h} h ${min % 60} min ago` : `${h} h ago`;
}

/**
 * When the user last looked, in local time: "since 14:02 (2 h 10 min ago)", "since yesterday 18:40",
 * "since 27 Nov 18:40". Null (never looked at): "Not opened since it started".
 */
export function sinceText(seenAt: string | null, now: Date): string {
  if (!seenAt) return 'Not opened since it started';
  const at = new Date(seenAt);
  if (Number.isNaN(at.getTime())) return 'Not opened since it started';
  const days = Math.round((dayStart(now) - dayStart(at)) / 86_400_000);
  if (days <= 0) return `since ${clock(at)} (${agoText(now.getTime() - at.getTime())})`;
  if (days === 1) return `since yesterday ${clock(at)}`;
  return `since ${at.getDate()} ${MONTHS[at.getMonth()]}${at.getFullYear() !== now.getFullYear() ? ` ${at.getFullYear()}` : ''} ${clock(at)}`;
}

/** "3 sessions have news", "1 session has news". */
export const newsCountText = (n: number) => (n === 1 ? '1 session has news' : `${n} sessions have news`);
