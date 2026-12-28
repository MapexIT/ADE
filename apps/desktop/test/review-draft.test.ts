import { beforeEach, describe, expect, it } from 'vitest';
import { changeReviewDraft, dropReviewDraft, reviewDraft, takeDraftedMessage, useReviewDrafts } from '../src/renderer/src/lib/review-draft.ts';

describe('what a review holds before it is sent or landed (RV-02)', () => {
  beforeEach(() => useReviewDrafts.setState({ bySession: {} }));

  it('is kept per session', () => {
    changeReviewDraft('a', () => ({ leftOut: new Set(['x.ts']), pending: [{ path: 'x.ts', line: 1, text: 'No' }] }));
    expect(reviewDraft('b').leftOut.size).toBe(0);
    expect([...reviewDraft('a').leftOut]).toEqual(['x.ts']);
    expect(reviewDraft('a').pending).toHaveLength(1);
  });

  it('gives a late commit message to the session it was asked for', () => {
    changeReviewDraft('a', () => ({ drafting: true }));
    changeReviewDraft('b', () => ({ commitMessage: 'Mine' }));
    takeDraftedMessage('a', '', 'From the agent');
    expect(reviewDraft('a')).toMatchObject({ drafting: false, commitMessage: 'From the agent' });
    expect(reviewDraft('b')).toMatchObject({ drafting: false, commitMessage: 'Mine' });
  });

  it('never replaces what the user typed meanwhile, and a failure only ends the wait', () => {
    changeReviewDraft('a', () => ({ drafting: true, commitMessage: 'Typed' }));
    takeDraftedMessage('a', '', 'From the agent');
    expect(reviewDraft('a')).toMatchObject({ drafting: false, commitMessage: 'Typed' });
    takeDraftedMessage('a', 'Typed', undefined);
    expect(reviewDraft('a').commitMessage).toBe('Typed');
  });

  it('is gone once the session ended', () => {
    changeReviewDraft('a', () => ({ commitMessage: 'Done' }));
    dropReviewDraft('a');
    expect(useReviewDrafts.getState().bySession).toEqual({});
  });
});
