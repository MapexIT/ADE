import type { TimelineItem } from '@ade/session-core';

/**
 * WA-01 readability: what the timeline shows as rows. The agent's work (tool calls, commands, thoughts) folds into one
 * quiet line per stretch, so the eye goes to what was asked, what needs the user and what the agent answered. In an
 * ended turn with a final answer, the agent's in-between sentences fold in with the work too: the answer is what the
 * turn produced. Unfolded, every item shows as before, set in under the line. Pure; no store, so tests import it.
 */
export type CalmRow =
  | { kind: 'item'; key: string; index: number; inGroup: string | null }
  | { kind: 'work'; key: string; indices: number[]; open: boolean; live: boolean; summary: WorkSummary };

export interface WorkSummary {
  steps: number;
  /** Counted parts in words, changes first and notes last: `edited 2 files`, `ran 3 commands`, `read 4 files`. */
  parts: string[];
  failed: number;
  /** The newest step still going, in words; null when none is. */
  now: string | null;
}

type Item = TimelineItem;
const STEP = new Set<Item['kind']>(['tool-call', 'command', 'agent-thought']);

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const KIND_WORDS: Record<string, (n: number) => string> = {
  read: (n) => `read ${plural(n, 'file', 'files')}`,
  edit: (n) => `edited ${plural(n, 'file', 'files')}`,
  delete: (n) => `deleted ${plural(n, 'file', 'files')}`,
  move: (n) => `moved ${plural(n, 'file', 'files')}`,
  search: (n) => `searched ${plural(n, 'time', 'times')}`,
  execute: (n) => `ran ${plural(n, 'command', 'commands')}`,
  fetch: (n) => `fetched ${plural(n, 'page', 'pages')}`,
  think: (n) => `thought ${plural(n, 'time', 'times')}`,
  switch_mode: (n) => `switched mode ${plural(n, 'time', 'times')}`,
  other: (n) => `used ${plural(n, 'tool', 'tools')}`,
  command: (n) => `ran ${plural(n, 'command', 'commands')}`,
  message: (n) => plural(n, 'note', 'notes'),
};

const ORDER = ['edit', 'delete', 'move', 'execute', 'read', 'search', 'fetch', 'other', 'switch_mode', 'think', 'message'];

const running = (i: Item) =>
  (i.kind === 'tool-call' && (i.status === 'pending' || i.status === 'in_progress')) || (i.kind === 'command' && i.running) || (i.kind === 'agent-thought' && i.streaming) || (i.kind === 'agent-message' && i.streaming);

const failed = (i: Item) => (i.kind === 'tool-call' && i.status === 'failed') || (i.kind === 'command' && !i.running && ((i.exitCode !== null && i.exitCode !== 0) || i.killed));

function stepWords(i: Item): string {
  if (i.kind === 'tool-call') return i.title;
  if (i.kind === 'command') return `Running ${i.command}`;
  if (i.kind === 'agent-thought') return 'Thinking';
  return 'Writing';
}

export function summarise(items: readonly Item[]): WorkSummary {
  const counts = new Map<string, number>();
  for (const i of items) {
    const k = i.kind === 'tool-call' ? i.toolKind : i.kind === 'command' ? 'command' : i.kind === 'agent-thought' ? 'think' : 'message';
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  // A command run as a tool and a terminal command read as one count.
  const ran = (counts.get('execute') ?? 0) + (counts.get('command') ?? 0);
  if (ran) {
    counts.delete('command');
    counts.set('execute', ran);
  }
  // What changed things first, then what looked; the agent's notes last.
  const parts = ORDER.filter((k) => counts.has(k)).map((k) => KIND_WORDS[k]!(counts.get(k)!));
  // Not only the last step: a command or a sub-agent can still run while later steps have finished.
  const going = items.findLast(running);
  return {
    steps: items.filter((i) => i.kind !== 'agent-message').length,
    parts,
    failed: items.filter(failed).length,
    now: going ? stepWords(going) : null,
  };
}

/** The rows for the timeline: `open` holds the keys of the work lines the user unfolded. */
/** `keep` holds what stays in view: tool calls that started a sub-agent or a background task (by tool call id), which open from there, and items with something open on them (by key). */
export function calmRows(items: readonly Item[], finals: ReadonlyMap<string, unknown>, open: ReadonlySet<string>, keep: ReadonlySet<string> = new Set()): CalmRow[] {
  // Which agent messages fold in: the in-between ones of an ended turn that has a final answer.
  const foldMessage = new Set<number>();
  let turnStart = -1;
  const closeTurn = (end: number) => {
    const fin = items.slice(turnStart + 1, end).findLastIndex((i) => i.kind === 'agent-message' && finals.has(i.key));
    if (turnStart < 0 || fin < 0) return;
    for (let j = turnStart + 1; j < turnStart + 1 + fin; j++) if (items[j]!.kind === 'agent-message') foldMessage.add(j);
  };
  // A replayed user message (SR-10, SM-23) starts an exchange of its own, as finalAnswers reads it.
  const boundary = (i: Item) => i.kind === 'turn' || i.kind === 'fresh-start' || (i.kind === 'user' && !!i.replayed);
  items.forEach((i, n) => {
    if (boundary(i)) {
      closeTurn(n);
      turnStart = n;
    }
  });
  closeTurn(items.length);

  const rows: CalmRow[] = [];
  let run: number[] = [];
  const flush = () => {
    if (!run.length) return;
    const first = items[run[0]!]!;
    const members = run.map((n) => items[n]!);
    // A lone sentence is not worth a fold.
    if (members.every((m) => m.kind === 'agent-message')) {
      for (const n of run) rows.push({ kind: 'item', key: items[n]!.key, index: n, inGroup: null });
      run = [];
      return;
    }
    const key = `work:${first.key}`;
    const isOpen = open.has(key);
    const summary = summarise(members);
    rows.push({ kind: 'work', key, indices: run, open: isOpen, live: summary.now !== null, summary });
    if (isOpen) for (const n of run) rows.push({ kind: 'item', key: items[n]!.key, index: n, inGroup: key });
    run = [];
  };
  // A terminal command stays in view until its turn ends: it can be opened and stopped, and its end is news.
  let turnLive = false;
  items.forEach((i, n) => {
    if (i.kind === 'turn') turnLive = i.stopReason === null;
    else if (i.kind === 'user' && i.replayed) turnLive = false;
    const stays = (i.kind === 'tool-call' && keep.has(i.toolCallId)) || (i.kind === 'command' && (turnLive || keep.has(i.key)));
    // A step held in view only because something is open on it (a command's dialog) stays in its work line while that
    // line is unfolded, where it shows anyway: split out, it would cut the line in two and fold the steps after it.
    const heldInOpenRun = stays && keep.has(i.key) && !(i.kind === 'command' && turnLive) && open.has(`work:${items[run[0] ?? n]!.key}`);
    if ((STEP.has(i.kind) && (!stays || heldInOpenRun)) || foldMessage.has(n)) run.push(n);
    else {
      flush();
      rows.push({ kind: 'item', key: i.key, index: n, inGroup: null });
    }
  });
  flush();
  return rows;
}

/** The work line an item folds into, when it is folded away. */
export function foldOf(rows: readonly CalmRow[], items: readonly Item[], key: string): string | null {
  const index = items.findIndex((i) => i.key === key);
  const row = rows.find((r) => r.kind === 'work' && r.indices.includes(index));
  return row && row.kind === 'work' && !row.open ? row.key : null;
}
