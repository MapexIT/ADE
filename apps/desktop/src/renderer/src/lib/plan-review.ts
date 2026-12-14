import { PLAN_REVIEW_LIMITS, type PlanComment } from '@ade/contracts';
import { carryComment, commentCountText, isPlanRequest, type TimelineItem } from '@ade/session-core';
import { z } from 'zod';
import { create } from 'zustand';

/**
 * AP-13: the renderer side of plan review. Draft comments are UI state, per session, so they survive the card being
 * scrolled away, the pinned bar and a cancelled turn (they are carried to the next proposal). They are also kept in the
 * host's settings (`PLAN_DRAFTS_SETTING`), so closing ADE (which ends the turn) does not lose them either: the next
 * proposal after a restart picks them up. Sent comments are session events (`plan_review.commented`).
 */

export interface DraftComment extends PlanComment {
  id: string;
}

interface DraftsState {
  /** Per session: the request (version) the drafts are anchored to, and the drafts. */
  bySession: Record<string, { requestId: string; comments: DraftComment[] }>;
  add: (sessionId: string, requestId: string, comment: PlanComment) => string;
  edit: (sessionId: string, id: string, text: string) => void;
  remove: (sessionId: string, id: string) => void;
  clear: (sessionId: string) => void;
  /** Moves the drafts to a newer version of the plan, re-anchoring each quote in its text. */
  carry: (sessionId: string, toRequestId: string, fromText: string | null, toText: string) => void;
  /** Takes the drafts kept in the host's settings at start-up; drafts already made in this window win. */
  restore: (kept: DraftsState['bySession']) => void;
}

export const PLAN_DRAFTS_SETTING = 'ui.planDrafts';

/** A kept draft. Lenient on the text: a comment being edited may be empty for a moment. */
const KeptDraft = z.object({
  id: z.string().min(1).max(100),
  quote: z.string().max(PLAN_REVIEW_LIMITS.quote),
  start: z.number().int().nonnegative(),
  end: z.number().int().nonnegative(),
  text: z.string().max(PLAN_REVIEW_LIMITS.text),
});
const KeptSession = z.object({ requestId: z.string().min(1).max(200), comments: z.array(KeptDraft).max(PLAN_REVIEW_LIMITS.comments * 2) });

/** Reads the drafts kept in the host's settings; anything unreadable is dropped, session by session. Pure. */
export function draftsFrom(value: unknown): DraftsState['bySession'] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out: DraftsState['bySession'] = {};
  for (const [sessionId, kept] of Object.entries(value as Record<string, unknown>)) {
    const parsed = KeptSession.safeParse(kept);
    const comments = parsed.success ? parsed.data.comments.filter((c) => c.end >= c.start) : [];
    if (parsed.success && comments.length) out[sessionId] = { requestId: parsed.data.requestId, comments };
  }
  return out;
}

const EMPTY_DRAFTS: DraftComment[] = [];

export const usePlanDrafts = create<DraftsState>()((set) => ({
  bySession: {},
  add: (sessionId, requestId, comment) => {
    const id = crypto.randomUUID();
    set((s) => {
      const cur = s.bySession[sessionId];
      const comments = cur && cur.requestId === requestId ? cur.comments : [];
      return { bySession: { ...s.bySession, [sessionId]: { requestId, comments: [...comments, { ...comment, id }] } } };
    });
    return id;
  },
  edit: (sessionId, id, text) =>
    set((s) => {
      const cur = s.bySession[sessionId];
      if (!cur) return s;
      return { bySession: { ...s.bySession, [sessionId]: { ...cur, comments: cur.comments.map((c) => (c.id === id ? { ...c, text } : c)) } } };
    }),
  remove: (sessionId, id) =>
    set((s) => {
      const cur = s.bySession[sessionId];
      if (!cur) return s;
      return { bySession: { ...s.bySession, [sessionId]: { ...cur, comments: cur.comments.filter((c) => c.id !== id) } } };
    }),
  clear: (sessionId) =>
    set((s) => {
      const { [sessionId]: _gone, ...rest } = s.bySession;
      return { bySession: rest };
    }),
  carry: (sessionId, toRequestId, fromText, toText) =>
    set((s) => {
      const cur = s.bySession[sessionId];
      if (!cur || cur.requestId === toRequestId) return s;
      const comments = fromText === null ? cur.comments : cur.comments.map((c) => ({ ...carryComment(c, fromText, toText), id: c.id }));
      return { bySession: { ...s.bySession, [sessionId]: { requestId: toRequestId, comments } } };
    }),
  restore: (kept) => set((s) => ({ bySession: { ...kept, ...s.bySession } })),
}));

/** The drafts of a session (whichever version they are anchored to). */
export const useSessionDrafts = (sessionId: string): DraftComment[] => usePlanDrafts((s) => s.bySession[sessionId]?.comments ?? EMPTY_DRAFTS);

export type PermissionItem = Extract<TimelineItem, { kind: 'permission' }>;

export const isPlanItem = (item: PermissionItem): boolean => isPlanRequest({ kind: item.toolKind, detail: item.detail });

/** "Plan to review", with the draft comments counted when there are any. Used by the pinned bar and Needs you. */
export const planWaitingText = (heading: string, drafts: number): string => (drafts ? `${heading} · ${commentCountText(drafts)}` : heading);

/** Who decided, in words. */
export function decidedByText(decidedBy: string | null): string {
  if (decidedBy === 'user') return 'by you';
  if (decidedBy === 'system') return 'when the turn ended';
  if (decidedBy?.startsWith('profile:')) return `by the ${decidedBy.slice(8)} profile`;
  if (decidedBy?.startsWith('rule:')) return 'by a workspace rule';
  return 'automatically';
}

// ------------------------------------------------------------------------------------------------- the plan as text

export type LineKind = 'h1' | 'h2' | 'h3' | 'list' | 'quote' | 'code' | 'text';

export interface Segment {
  text: string;
  start: number;
  /** The draft or sent comment covering this text, if any. */
  commentId: string | null;
}

export interface PlanLine {
  kind: LineKind;
  start: number;
  segments: Segment[];
}

/**
 * The plan's Markdown, line by line, with a kind per line for styling and each line cut where a comment starts or
 * ends. Every character of the text appears exactly once, so a selection maps straight back to source offsets.
 */
export function planLines(text: string, ranges: readonly { id: string; start: number; end: number }[]): PlanLine[] {
  const lines: PlanLine[] = [];
  let offset = 0;
  let inCode = false;
  for (const raw of text.split('\n')) {
    const start = offset;
    offset += raw.length + 1;
    const fence = /^\s*(```|~~~)/.test(raw);
    const kind: LineKind = inCode || fence ? 'code' : /^#\s/.test(raw) ? 'h1' : /^##\s/.test(raw) ? 'h2' : /^#{3,6}\s/.test(raw) ? 'h3' : /^\s*([-*+]|\d+[.)])\s/.test(raw) ? 'list' : /^\s*>/.test(raw) ? 'quote' : 'text';
    if (fence) inCode = !inCode;
    const end = start + raw.length;
    const cuts = new Set<number>([start, end]);
    for (const r of ranges) {
      if (r.end <= r.start) continue;
      if (r.start > start && r.start < end) cuts.add(r.start);
      if (r.end > start && r.end < end) cuts.add(r.end);
    }
    const points = [...cuts].sort((a, b) => a - b);
    const segments: Segment[] = [];
    for (let i = 0; i < points.length - 1; i++) {
      const s = points[i]!;
      const e = points[i + 1]!;
      const covering = ranges.find((r) => r.end > r.start && r.start <= s && r.end >= e);
      segments.push({ text: text.slice(s, e), start: s, commentId: covering?.id ?? null });
    }
    lines.push({ kind, start, segments });
  }
  return lines;
}

/** Characters from the start of `container` to (node, offset), as the selection API reports a boundary. */
export function textOffset(container: Node, node: Node, offset: number): number {
  const range = document.createRange();
  range.setStart(container, 0);
  range.setEnd(node, offset);
  return range.toString().length;
}
