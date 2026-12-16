import type { PermissionOption, PlanComment, SessionEvent, ToolKind } from '@ade/contracts';

/**
 * AP-13 Plan review. Pure: which permission requests are plans, how proposals become versions, a word-level diff
 * between versions, whether an earlier comment's text changed, where a draft lands in a newer version, and the note
 * that carries the comments to the agent. No model call anywhere; the same rules serve every agent.
 */

/** What became of one proposal. */
export type PlanVersionState = 'waiting' | 'approved' | 'commented' | 'declined' | 'withdrawn';

export interface PlanVersion {
  requestId: string;
  /** 1 for the first proposal after the session started or after the last approved plan, then 2, 3 and so on. */
  version: number;
  /** Proposals that belong together (revisions of one plan) share a chain; an approved plan ends its chain. */
  chain: number;
  title: string;
  text: string;
  options: PermissionOption[];
  state: PlanVersionState;
  optionId: string | null;
  decidedBy: string | null;
  /** The comments sent on this version (`plan_review.commented`). */
  comments: PlanComment[];
  requestedAt: string;
  decidedAt: string | null;
}

export interface PlanReviewFold {
  versions: PlanVersion[];
}

export const emptyPlanReviews = (): PlanReviewFold => ({ versions: [] });

/** A permission request is a plan review when its tool call switches mode and it carries the plan as text. */
export function isPlanRequest(request: { kind: ToolKind | null; detail: string | null }): boolean {
  return request.kind === 'switch_mode' && typeof request.detail === 'string' && request.detail.trim().length > 0;
}

/**
 * AP-13, CN-12: an answer to "leave plan mode" that also puts the agent in full access, where nothing asks any more
 * (Claude Code: "Yes, and bypass permissions"). Read from the option's id and words, for every agent.
 */
export function grantsFullAccess(request: { kind: ToolKind | null }, option: Pick<PermissionOption, 'optionId' | 'name' | 'kind'>): boolean {
  return request.kind === 'switch_mode' && option.kind.startsWith('allow') && /bypass|full[ -]?access|yolo/i.test(`${option.optionId} ${option.name}`);
}

const update = (fold: PlanReviewFold, requestId: string, map: (v: PlanVersion) => PlanVersion): PlanReviewFold => {
  const i = fold.versions.findIndex((v) => v.requestId === requestId);
  if (i < 0) return fold;
  const versions = fold.versions.slice();
  versions[i] = map(fold.versions[i]!);
  return { versions };
};

export function applyPlanReviewEvent(fold: PlanReviewFold, e: SessionEvent): PlanReviewFold {
  switch (e.type) {
    case 'permission.requested': {
      if (!isPlanRequest(e) || fold.versions.some((v) => v.requestId === e.requestId)) return fold;
      const last = fold.versions.at(-1);
      const fresh = !last || last.state === 'approved';
      const chain = last ? (fresh ? last.chain + 1 : last.chain) : 0;
      const version = fresh ? 1 : last.version + 1;
      return {
        versions: [
          ...fold.versions,
          { requestId: e.requestId, version, chain, title: e.title, text: e.detail ?? '', options: e.options, state: 'waiting', optionId: null, decidedBy: null, comments: [], requestedAt: e.ts, decidedAt: null },
        ],
      };
    }
    case 'plan_review.commented':
      return update(fold, e.requestId, (v) => ({ ...v, comments: e.comments }));
    case 'permission.decided':
      return update(fold, e.requestId, (v) => {
        if (e.decision.outcome === 'cancelled') return { ...v, state: 'withdrawn', decidedBy: e.decidedBy, decidedAt: e.ts };
        const optionId = e.decision.optionId;
        const option = v.options.find((o) => o.optionId === optionId);
        const state: PlanVersionState = option?.kind.startsWith('allow') ? 'approved' : v.comments.length ? 'commented' : 'declined';
        return { ...v, state, optionId, decidedBy: e.decidedBy, decidedAt: e.ts };
      });
    default:
      return fold;
  }
}

export function foldPlanReviews(events: readonly SessionEvent[]): PlanReviewFold {
  return events.reduce(applyPlanReviewEvent, emptyPlanReviews());
}

export const planVersionOf = (fold: PlanReviewFold, requestId: string): PlanVersion | null => fold.versions.find((v) => v.requestId === requestId) ?? null;

/** The version this one revises (same chain, one version earlier), if any. */
export function previousVersion(fold: PlanReviewFold, current: PlanVersion): PlanVersion | null {
  return fold.versions.find((v) => v.chain === current.chain && v.version === current.version - 1) ?? null;
}

/** The plan approved last in the session, if any. */
export const latestApproved = (fold: PlanReviewFold): PlanVersion | null => fold.versions.findLast((v) => v.state === 'approved') ?? null;

/** The agent's option that declines the plan, which carries the comments; null when it offers none. */
export const rejectOptionOf = (options: readonly PermissionOption[]): PermissionOption | null =>
  options.find((o) => o.kind === 'reject_once') ?? options.find((o) => o.kind === 'reject_always') ?? null;

// ------------------------------------------------------------------------------------------------- word diff

export type DiffOp = 'same' | 'add' | 'del';

/** A run of the diff. `aStart` is its offset in the old text (for `add`, where it is inserted); `bStart` in the new. */
export interface DiffPart {
  op: DiffOp;
  text: string;
  aStart: number;
  bStart: number;
}

interface Token {
  text: string;
  start: number;
}

const TOKEN = /\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu;

/** Words, runs of whitespace and single other characters; together they cover the text exactly. */
export function tokenize(text: string): Token[] {
  return [...text.matchAll(TOKEN)].map((m) => ({ text: m[0], start: m.index }));
}

/** Above this many cells the middle of the diff is shown as removed and added whole, so a huge plan cannot stall. */
const DIFF_CELLS = 4_000_000;

/** A word-level diff of two texts: runs of unchanged, removed and added text in reading order. */
export function wordDiff(a: string, b: string): DiffPart[] {
  const A = tokenize(a);
  const B = tokenize(b);
  let pre = 0;
  while (pre < A.length && pre < B.length && A[pre]!.text === B[pre]!.text) pre++;
  let suf = 0;
  while (suf < A.length - pre && suf < B.length - pre && A[A.length - 1 - suf]!.text === B[B.length - 1 - suf]!.text) suf++;
  const am = A.slice(pre, A.length - suf);
  const bm = B.slice(pre, B.length - suf);
  const ops: { op: DiffOp; a: number; b: number }[] = [];
  for (let i = 0; i < pre; i++) ops.push({ op: 'same', a: i, b: i });
  const n = am.length;
  const m = bm.length;
  if (n * m > DIFF_CELLS) {
    for (let i = 0; i < n; i++) ops.push({ op: 'del', a: pre + i, b: -1 });
    for (let j = 0; j < m; j++) ops.push({ op: 'add', a: -1, b: pre + j });
  } else {
    // Longest common subsequence over the middle, filled from the end so it can be walked forwards.
    const w = m + 1;
    const lcs = new Uint32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        lcs[i * w + j] = am[i]!.text === bm[j]!.text ? lcs[(i + 1) * w + j + 1]! + 1 : Math.max(lcs[(i + 1) * w + j]!, lcs[i * w + j + 1]!);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && am[i]!.text === bm[j]!.text) ops.push({ op: 'same', a: pre + i++, b: pre + j++ });
      else if (j < m && (i === n || lcs[i * w + j + 1]! > lcs[(i + 1) * w + j]!)) ops.push({ op: 'add', a: -1, b: pre + j++ });
      else ops.push({ op: 'del', a: pre + i++, b: -1 });
    }
  }
  for (let k = 0; k < suf; k++) ops.push({ op: 'same', a: A.length - suf + k, b: B.length - suf + k });

  const parts: DiffPart[] = [];
  let aPos = 0;
  let bPos = 0;
  for (const o of ops) {
    const text = o.op === 'add' ? B[o.b]!.text : A[o.a]!.text;
    const last = parts.at(-1);
    if (last && last.op === o.op) last.text += text;
    else parts.push({ op: o.op, text, aStart: aPos, bStart: bPos });
    if (o.op !== 'add') aPos += text.length;
    if (o.op !== 'del') bPos += text.length;
  }
  return parts;
}

/** True when nothing in the diff touches the old range [start, end): no removal overlaps it, no addition sits inside. */
function untouched(parts: readonly DiffPart[], start: number, end: number): boolean {
  for (const p of parts) {
    if (p.op === 'del' && p.aStart < end && p.aStart + p.text.length > start) return false;
    if (p.op === 'add' && p.aStart > start && p.aStart < end) return false;
  }
  return true;
}

/** Where the old offset lands in the new text, through the unchanged runs; null inside a removal. */
function mapOffset(parts: readonly DiffPart[], offset: number, edge: 'start' | 'end'): number | null {
  for (const p of parts) {
    if (p.op !== 'same') continue;
    const inside = edge === 'start' ? offset >= p.aStart && offset < p.aStart + p.text.length : offset > p.aStart && offset <= p.aStart + p.text.length;
    if (inside) return p.bStart + (offset - p.aStart);
  }
  return null;
}

// ------------------------------------------------------------------------------------------------- comments

/** A comment on the plan as a whole, rather than on quoted text. */
export const isWholePlanComment = (c: PlanComment): boolean => c.quote === '';

/** Whether the comment points at text in its version (a whole-plan comment always does). */
export const isAnchored = (c: PlanComment, text: string): boolean => c.quote === '' || (c.end > c.start && text.slice(c.start, c.end) === c.quote);

export type AddressedStatus = 'changed' | 'unchanged';

/**
 * Whether an earlier comment's text changed between the version it was made on and a newer one. A whole-plan comment
 * counts any change. A comment whose offsets no longer match its quote is judged by whether the quote is still there.
 */
export function commentStatus(comment: PlanComment, oldText: string, newText: string): AddressedStatus {
  if (comment.quote === '') return oldText === newText ? 'unchanged' : 'changed';
  if (!isAnchored(comment, oldText)) return newText.includes(comment.quote) ? 'unchanged' : 'changed';
  return untouched(wordDiff(oldText, newText), comment.start, comment.end) ? 'unchanged' : 'changed';
}

export const ADDRESSED_LABELS: Record<AddressedStatus, string> = { changed: 'Text changed', unchanged: 'Text unchanged' };

/** Every comment sent on an earlier version of this plan, oldest first, each with whether its text changed since. */
export function earlierComments(fold: PlanReviewFold, current: PlanVersion): { version: number; comment: PlanComment; status: AddressedStatus }[] {
  return fold.versions
    .filter((v) => v.chain === current.chain && v.version < current.version && v.comments.length)
    .flatMap((v) => v.comments.map((comment) => ({ version: v.version, comment, status: commentStatus(comment, v.text, current.text) })));
}

/**
 * Moves a draft comment from one version's text to another's. Unchanged text keeps its place through the diff;
 * otherwise the nearest copy of the quote is taken; failing that the comment stays, unanchored (`start === end`).
 */
export function carryComment(comment: PlanComment, oldText: string, newText: string): PlanComment {
  if (comment.quote === '' || oldText === newText) return comment;
  if (isAnchored(comment, oldText)) {
    const parts = wordDiff(oldText, newText);
    if (untouched(parts, comment.start, comment.end)) {
      const start = mapOffset(parts, comment.start, 'start');
      const end = mapOffset(parts, comment.end, 'end');
      if (start !== null && end !== null && newText.slice(start, end) === comment.quote) return { ...comment, start, end };
    }
  }
  const found = nearestIndex(newText, comment.quote, Math.round((comment.start / Math.max(1, oldText.length)) * newText.length));
  if (found >= 0) return { ...comment, start: found, end: found + comment.quote.length };
  const at = Math.min(comment.start, newText.length);
  return { ...comment, start: at, end: at };
}

function nearestIndex(text: string, quote: string, near: number): number {
  let best = -1;
  for (let i = text.indexOf(quote); i >= 0; i = text.indexOf(quote, i + 1)) {
    if (best < 0 || Math.abs(i - near) < Math.abs(best - near)) best = i;
  }
  return best;
}

/** Turns a selection in the plan into a comment's anchor: whitespace at either end is left out. Null when empty. */
export function selectionAnchor(text: string, start: number, end: number): { quote: string; start: number; end: number } | null {
  let s = Math.max(0, Math.min(start, end));
  let e = Math.min(text.length, Math.max(start, end));
  while (s < e && /\s/.test(text[s]!)) s++;
  while (e > s && /\s/.test(text[e - 1]!)) e--;
  return e > s ? { quote: text.slice(s, e), start: s, end: e } : null;
}

/** Document order: comments on the plan as a whole first, then by where their text starts. */
export function inDocumentOrder<T extends PlanComment>(comments: readonly T[]): T[] {
  return comments
    .map((c, i) => ({ c, i }))
    .sort((x, y) => Number(!isWholePlanComment(x.c)) - Number(!isWholePlanComment(y.c)) || x.c.start - y.c.start || x.c.end - y.c.end || x.i - y.i)
    .map((x) => x.c);
}

/** The one note that declines the plan: each quote followed by its comment, in document order. */
export function formatPlanNote(version: number, comments: readonly PlanComment[]): string {
  const blocks = inDocumentOrder(comments).map((c) => {
    const head = isWholePlanComment(c) ? 'On the plan as a whole:' : c.quote.split(/\r?\n/).map((l) => `> ${l}`).join('\n');
    return `${head}\n${c.text.trim()}`;
  });
  const count = commentCountText(comments.length);
  return [`Comments on your plan (version ${version}, ${count}). Please revise the plan and propose it again.`, ...blocks].join('\n\n');
}

export const commentCountText = (n: number): string => (n === 1 ? '1 comment' : `${n} comments`);

/** "Plan to review", and from the second proposal on "Plan to review · version 2". */
export const planReviewHeading = (version: number): string => (version > 1 ? `Plan to review · version ${version}` : 'Plan to review');
