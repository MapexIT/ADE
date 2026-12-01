import { STALE_LIMITS, type SessionEvent, type StaleFoundEntry, type StaleRead, type StaleReadsView, type StaleSource, type ToolKind } from '@ade/contracts';
import { repoPath } from './receipt.ts';

/**
 * PL-10 Stale reads: pure folding and wording. A session's read set is every file its agent opened with a read or
 * search tool (ACP tool calls with locations) or that the user attached to a prompt. A file in it that changed
 * elsewhere since the session's base, and that the session did not change itself, is a stale read. The host does the
 * Git work and hands the results in; nothing here touches the disk.
 */

const READ_KINDS: ReadonlySet<ToolKind> = new Set(['read', 'search']);

export const STALE_WORDS = {
  chip: 'Stale reads',
  landed: 'Landed from another session',
  checkout: 'Changed in your checkout',
  live: 'Being changed by a live session',
  notLanded: 'Not landed yet',
  notCommitted: 'not committed',
  seen: 'Seen',
  notReported: 'Reads not reported',
  notReportedDetail: 'This agent does not say which files it reads, so ADE cannot tell when one of them changes.',
  tracks: 'ADE tracks the files the agent opened with its file tools; reads through shell commands are not seen.',
  ask: 'Check whether your work still holds and say what you changed.',
} as const;

/** The order of the popover's groups. */
export const STALE_ORDER: readonly StaleSource[] = ['landed', 'checkout', 'live'];

export interface ReadEntry {
  /** Relative to the repository, `/` between folders. */
  path: string;
  /** The turn (0-based) of the last read. */
  turn: number;
  count: number;
  /** Position of the last read among all reads; higher is more recent. */
  order: number;
}

export interface ReadSet {
  /** Most recently read first, at most `STALE_LIMITS.readSet`. */
  entries: ReadEntry[];
  /** The agent sent at least one location on a read or search tool call. */
  reported: boolean;
  /** Completed turns in which the agent made at least one tool call. */
  toolTurns: number;
}

/** A location as the agent sent it, without a `:line` (or `:line:column`) suffix. A drive letter is kept. */
export function stripLine(location: string): string {
  return location.replace(/(?<!^[A-Za-z]):\d+(?::\d+)?$/, '');
}

/** The repository path of a file attachment's URI (`file:///src/a.ts`, `file:///C:/repo/src/a.ts`), or null. */
export function attachmentPath(uri: string, roots: string[]): string | null {
  if (!uri.startsWith('file://')) return null;
  let rest: string;
  try {
    rest = decodeURIComponent(uri.slice('file://'.length));
  } catch {
    return null;
  }
  if (/^\/[A-Za-z]:[\\/]/.test(rest)) rest = rest.slice(1);
  // An absolute path inside the worktree; otherwise the composer's own form, the repository path after `file:///`.
  if (roots.some((r) => samePrefix(rest, r))) return repoPath(rest, roots);
  return /^[A-Za-z]:/.test(rest) ? null : repoPath(rest.replace(/^\/+/, ''), roots);
}

function samePrefix(path: string, root: string): boolean {
  const p = path.replace(/\\/g, '/');
  const r = root.replace(/\\/g, '/').replace(/\/+$/, '');
  return /^[A-Za-z]:/.test(r) ? p.toLowerCase().startsWith(`${r.toLowerCase()}/`) : p.startsWith(`${r}/`);
}

/**
 * Folds a session's events into its read set. `roots` are the worktree path and its real path; locations outside
 * them are dropped. `keep` maps a repository path to the path as Git tracks it at the base commit, or null to drop it
 * (directories, untracked and ignored files). Updates that replace a call's locations count as reads of the same call.
 */
export function readSet(events: readonly SessionEvent[], roots: string[], keep: (path: string) => string | null = (p) => p): ReadSet {
  const kinds = new Map<string, ToolKind>();
  /** Paths each call has already been counted for, so an update repeating its locations is not a second read. */
  const counted = new Map<string, Set<string>>();
  const reads = new Map<string, ReadEntry>();
  let turn = 0;
  let order = 0;
  let reported = false;
  let toolsThisTurn = false;
  let toolTurns = 0;
  const add = (path: string) => {
    const kept = keep(path);
    if (kept === null) return;
    const prev = reads.get(kept);
    order++;
    reads.set(kept, { path: kept, turn, count: (prev?.count ?? 0) + 1, order });
  };
  const fromCall = (toolCallId: string, locations: readonly string[]) => {
    if (!locations.length) return;
    reported = true;
    const done = counted.get(toolCallId) ?? new Set<string>();
    counted.set(toolCallId, done);
    for (const loc of locations) {
      const rel = repoPath(stripLine(loc.trim()), roots);
      if (rel === null || done.has(rel)) continue;
      done.add(rel);
      add(rel.replace(/\/+$/, ''));
    }
  };
  for (const e of events) {
    switch (e.type) {
      case 'turn.started':
        turn = e.index;
        toolsThisTurn = false;
        break;
      case 'turn.ended':
        if (toolsThisTurn) toolTurns++;
        toolsThisTurn = false;
        break;
      case 'tool.call':
        toolsThisTurn = true;
        kinds.set(e.toolCallId, e.kind);
        if (READ_KINDS.has(e.kind)) fromCall(e.toolCallId, e.locations);
        break;
      case 'tool.update': {
        const kind = kinds.get(e.toolCallId);
        if (kind && READ_KINDS.has(kind) && e.locations) fromCall(e.toolCallId, e.locations);
        break;
      }
      case 'user.message':
        for (const b of e.content) {
          if (b.type !== 'resource') continue;
          const rel = attachmentPath(b.uri, roots);
          if (rel) add(rel);
        }
        break;
      default:
        break;
    }
  }
  const entries = [...reads.values()].sort((a, b) => b.order - a.order).slice(0, STALE_LIMITS.readSet);
  return { entries, reported, toolTurns };
}

/** "Reads not reported": the agent finished a turn with tool calls and never said which file a read was about. */
export const readsSupported = (set: Pick<ReadSet, 'reported' | 'toolTurns'>): boolean => set.reported || set.toolTurns === 0;

/** A change in the checkout against the session's base (criterion 3), whitespace-only changes already dropped. */
export interface CheckoutChange {
  path: string;
  added: number;
  removed: number;
  binary: boolean;
  /** The blob id of the checkout's version; null when it is deleted there. */
  blob: string | null;
  committed: boolean;
}

/** The newest `session.landed` of another session that lists a path. */
export interface LandedBy {
  sessionId: string;
  title: string;
  at: string;
}

/** A live session's change to a file, from its base to its newest checkpoint. */
export interface LiveChange {
  path: string;
  sessionId: string;
  title: string;
  added: number;
  removed: number;
  binary: boolean;
  blob: string | null;
}

/** Path to the blob ids of it the user marked as seen. A null blob (deleted) is stored as the empty string. */
export type SeenFold = Map<string, Set<string>>;

const blobKey = (blob: string | null) => blob ?? '';

export function seenFold(events: readonly SessionEvent[]): SeenFold {
  const out: SeenFold = new Map();
  for (const e of events) {
    if (e.type !== 'stale.seen') continue;
    for (const s of e.entries) {
      const set = out.get(s.path) ?? new Set<string>();
      set.add(blobKey(s.upstreamBlob));
      out.set(s.path, set);
    }
  }
  return out;
}

export const isSeen = (seen: SeenFold, path: string, blob: string | null): boolean => seen.get(path)?.has(blobKey(blob)) ?? false;

/** Every (path, version) already recorded by a `stale.found`, so each is recorded once. */
export function foundFold(events: readonly SessionEvent[]): Set<string> {
  const out = new Set<string>();
  for (const e of events) if (e.type === 'stale.found') for (const f of e.entries) out.add(`${f.path}\0${blobKey(f.upstreamBlob)}`);
  return out;
}

/** The entries to record in a new `stale.found`: versions never recorded before, at most the event's limit. */
export function newlyFound(entries: readonly StaleRead[], found: ReadonlySet<string>): StaleFoundEntry[] {
  return entries
    .filter((e) => !found.has(`${e.path}\0${blobKey(e.upstreamBlob)}`))
    .slice(0, STALE_LIMITS.found)
    .map((e) => ({ path: e.path, source: e.source, upstreamBlob: e.upstreamBlob, otherSessionId: e.otherSessionId }));
}

export interface StaleInput {
  reads: readonly ReadEntry[];
  /** Paths this session changed itself (base to its newest checkpoint). */
  own: readonly string[];
  checkout: readonly CheckoutChange[];
  /** By path: the other session that landed it. */
  landed: ReadonlyMap<string, LandedBy>;
  /** Most recently active session first. */
  live: readonly LiveChange[];
  seen: SeenFold;
  caseInsensitive?: boolean;
}

/**
 * The stale reads (criteria 2 to 5): files read and changed elsewhere, in group order. The checkout comes first, an
 * uncommitted change a later landing lists is labelled with that session, and a live session's change counts only
 * for files not already listed. Files the session changed itself are left out and counted in `bothChanged`.
 */
export function staleReads(input: StaleInput): { entries: StaleRead[]; bothChanged: number } {
  const key = (p: string) => (input.caseInsensitive ? p.toLowerCase() : p);
  const reads = new Map(input.reads.map((r) => [key(r.path), r]));
  const own = new Set(input.own.map(key));
  const listed = new Set<string>();
  const both = new Set<string>();
  const out: StaleRead[] = [];
  for (const c of input.checkout) {
    const k = key(c.path);
    const read = reads.get(k);
    if (!read || listed.has(k)) continue;
    if (own.has(k)) {
      both.add(k);
      continue;
    }
    listed.add(k);
    const by = c.committed ? undefined : input.landed.get(c.path);
    out.push({
      path: read.path,
      source: by ? 'landed' : 'checkout',
      readTurn: read.turn,
      readCount: read.count,
      upstreamBlob: c.blob,
      committed: c.committed,
      otherSessionId: by?.sessionId ?? null,
      otherTitle: by?.title ?? null,
      otherAt: by?.at ?? null,
      added: c.added,
      removed: c.removed,
      binary: c.binary,
      seen: isSeen(input.seen, read.path, c.blob),
    });
  }
  for (const l of input.live) {
    const k = key(l.path);
    const read = reads.get(k);
    if (!read || listed.has(k)) continue;
    if (own.has(k)) {
      both.add(k);
      continue;
    }
    listed.add(k);
    out.push({
      path: read.path,
      source: 'live',
      readTurn: read.turn,
      readCount: read.count,
      upstreamBlob: l.blob,
      committed: true,
      otherSessionId: l.sessionId,
      otherTitle: l.title,
      otherAt: null,
      added: l.added,
      removed: l.removed,
      binary: l.binary,
      seen: isSeen(input.seen, read.path, l.blob),
    });
  }
  const rank = (s: StaleSource) => STALE_ORDER.indexOf(s);
  out.sort((a, b) => rank(a.source) - rank(b.source) || a.path.localeCompare(b.path));
  return { entries: out, bothChanged: both.size };
}

// ------------------------------------------------------------------------------------------- words

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

export const unseenStale = (view: Pick<StaleReadsView, 'entries'> | null | undefined): StaleRead[] => (view ? view.entries.filter((e) => !e.seen) : []);

/** "Stale reads: 2". */
export const staleChipText = (count: number): string => `${STALE_WORDS.chip}: ${count}`;

/** The chip's accessible name, the count in words. */
export function staleChipLabel(count: number): string {
  return `${count} ${plural(count, 'file this agent read has', 'files this agent read have')} changed elsewhere. Show stale reads`;
}

/** The timeline card's title. */
export const staleCardTitle = (count: number): string =>
  count === 1 ? 'A file this agent read has changed elsewhere' : 'Files this agent read have changed elsewhere';

/** "read in turn 3" or "read in turn 3, 2 times". */
export function readWhen(e: Pick<StaleRead, 'readTurn' | 'readCount'>): string {
  return `read in turn ${e.readTurn + 1}${e.readCount > 1 ? `, ${e.readCount} times` : ''}`;
}

/** Where the newer version is, in words, for one row. */
export function sourceDetail(e: Pick<StaleRead, 'source' | 'committed' | 'otherTitle' | 'otherAt'>, time?: (iso: string) => string): string {
  if (e.source === 'landed') return `landed from ${e.otherTitle ?? 'another session'}${e.otherAt && time ? `, ${time(e.otherAt)}` : ''}`;
  if (e.source === 'live') return `being changed by ${e.otherTitle ?? 'a live session'}`;
  return e.committed ? 'committed in your checkout' : `in your checkout, ${STALE_WORDS.notCommitted}`;
}

/** "+12 −4 in your checkout", "+3 −0 in Fix login", "deleted in your checkout" or "binary file in your checkout". */
export function countsText(e: Pick<StaleRead, 'source' | 'added' | 'removed' | 'binary' | 'upstreamBlob' | 'otherTitle'>): string {
  const where = e.source === 'live' ? `in ${e.otherTitle ?? 'a live session'}` : 'in your checkout';
  if (e.upstreamBlob === null) return `deleted ${where}`;
  if (e.binary) return `binary file changed ${where}`;
  return `+${e.added} −${e.removed} ${where}`;
}

/** "1 more file you both changed: see Rebase". */
export const bothChangedText = (n: number): string => `${n} more ${plural(n, 'file', 'files')} you both changed: see Rebase`;

/** The line above Land in Review. */
export const staleReviewLine = (n: number): string =>
  `${n} ${plural(n, 'file this agent read has', 'files this agent read have')} changed since. See stale reads`;

/** One line per open entry, for the land audit entry. */
export const staleLandLines = (entries: readonly StaleRead[]): string[] =>
  entries.filter((e) => !e.seen).map((e) => `${e.path}: ${STALE_WORDS[e.source]}${e.otherTitle ? ` (${e.otherTitle})` : ''}`);

/**
 * The drafted message for Tell the agent: the files with their source and each upstream difference, capped at
 * `cap` characters of differences in total ("and 3 more files, differences left out"), then the request.
 */
export function tellAgentPrompt(entries: readonly StaleRead[], diffs: ReadonlyMap<string, string>, cap: number = STALE_LIMITS.promptDiffs): string {
  const lines: string[] = [
    entries.length === 1 ? 'A file you read earlier in this session has changed elsewhere since:' : 'Files you read earlier in this session have changed elsewhere since:',
    '',
  ];
  for (const e of entries) lines.push(`- ${e.path} (${readWhen(e)}): ${STALE_WORDS[e.source]}${e.otherTitle ? `, ${e.otherTitle}` : ''}${e.source === 'checkout' && !e.committed ? `, ${STALE_WORDS.notCommitted}` : ''}`);
  let used = 0;
  let left = 0;
  const blocks: string[] = [];
  for (const e of entries) {
    const diff = diffs.get(e.path)?.trimEnd() ?? '';
    const block = diff ? `${e.path}:\n\`\`\`diff\n${diff}\n\`\`\`` : `${e.path}: ${e.upstreamBlob === null ? 'deleted' : e.binary ? 'a binary file changed' : 'no difference available'}.`;
    if (used + block.length > cap) {
      left++;
      continue;
    }
    used += block.length;
    blocks.push(block);
  }
  if (blocks.length) lines.push('', 'The differences against the version you read:', '', blocks.join('\n\n'));
  if (left) lines.push('', `And ${left} more ${plural(left, 'file', 'files')}, differences left out.`);
  lines.push('', STALE_WORDS.ask);
  return lines.join('\n');
}
