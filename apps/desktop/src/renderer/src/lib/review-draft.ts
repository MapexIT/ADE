import type { ReviewComment } from './review.ts';
import { useCallback } from 'react';
import { create } from 'zustand';

/** What the user has put together on a session's Review and not sent or landed yet. */
export interface ReviewDraft {
  /** Files that do not land. */
  leftOut: ReadonlySet<string>;
  /** The line comment being written. */
  comment: { path: string; line: number; text: string } | null;
  /** Comments collected for one message. */
  pending: ReviewComment[];
  commitMessage: string;
  /** The agent is writing the commit message. */
  drafting: boolean;
}

const EMPTY: ReviewDraft = { leftOut: new Set(), comment: null, pending: [], commitMessage: '', drafting: false };

/**
 * RV-02: a review belongs to its session, not to the page that shows it: it is there again after looking at another page
 * or session, and an answer that comes late goes to the session it was asked for. Kept while the window is open.
 */
export const useReviewDrafts = create<{ bySession: Readonly<Record<string, ReviewDraft>> }>(() => ({ bySession: {} }));

export const reviewDraft = (sessionId: string): ReviewDraft => useReviewDrafts.getState().bySession[sessionId] ?? EMPTY;

export function changeReviewDraft(sessionId: string, change: (d: ReviewDraft) => Partial<ReviewDraft>): void {
  useReviewDrafts.setState((s) => {
    const now = s.bySession[sessionId] ?? EMPTY;
    return { bySession: { ...s.bySession, [sessionId]: { ...now, ...change(now) } } };
  });
}

/** After it landed or was discarded there is nothing left to decide. */
export function dropReviewDraft(sessionId: string): void {
  useReviewDrafts.setState((s) => {
    if (!(sessionId in s.bySession)) return s;
    const { [sessionId]: _done, ...bySession } = s.bySession;
    return { bySession };
  });
}

/** The commit message an agent wrote for a session, unless the user wrote one meanwhile. */
export function takeDraftedMessage(sessionId: string, before: string, message: string | null | undefined): void {
  changeReviewDraft(sessionId, (d) => ({ drafting: false, ...(message && d.commitMessage === before ? { commitMessage: message } : {}) }));
}

export function useReviewDraft(sessionId: string | null): [ReviewDraft, (change: (d: ReviewDraft) => Partial<ReviewDraft>) => void] {
  const draft = useReviewDrafts((s) => (sessionId ? s.bySession[sessionId] : undefined) ?? EMPTY);
  const change = useCallback((c: (d: ReviewDraft) => Partial<ReviewDraft>) => void (sessionId && changeReviewDraft(sessionId, c)), [sessionId]);
  return [draft, change];
}
