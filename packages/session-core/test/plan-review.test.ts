import type { PermissionOption, PlanComment, SessionEvent } from '@ade/contracts';
import { describe, expect, it } from 'vitest';
import {
  carryComment,
  commentStatus,
  earlierComments,
  foldPlanReviews,
  formatPlanNote,
  inDocumentOrder,
  isAnchored,
  isPlanRequest,
  latestApproved,
  planReviewHeading,
  planVersionOf,
  previousVersion,
  rejectOptionOf,
  selectionAnchor,
  tokenize,
  wordDiff,
  type DiffPart,
} from '../src/plan-review.ts';
import { emptyView, projectSession } from '../src/projection.ts';

const OPTIONS: PermissionOption[] = [
  { optionId: 'exit-plan-auto', name: 'Yes, and use auto mode', kind: 'allow_always' },
  { optionId: 'exit-plan-default', name: 'Yes, manually approve edits', kind: 'allow_once' },
  { optionId: 'reject', name: 'No, keep planning', kind: 'reject_once' },
];

let seq = 0;
const base = () => ({ sessionId: 's1', turnId: null, seq: seq++, ts: `2026-12-13T10:00:${String(seq).padStart(2, '0')}.000Z` });
const requested = (requestId: string, detail: string | null, kind: 'switch_mode' | 'execute' | null = 'switch_mode'): SessionEvent => ({
  ...base(),
  type: 'permission.requested',
  requestId,
  toolCallId: `t-${requestId}`,
  title: 'Approve Plan',
  kind,
  detail,
  options: OPTIONS,
});
const decided = (requestId: string, optionId: string | null, decidedBy = 'user'): SessionEvent => ({
  ...base(),
  type: 'permission.decided',
  requestId,
  decision: optionId ? { outcome: 'selected', optionId } : { outcome: 'cancelled' },
  decidedBy,
  note: null,
});
const commented = (requestId: string, version: number, comments: PlanComment[]): SessionEvent => ({ ...base(), type: 'plan_review.commented', requestId, version, comments });
const at = (text: string, quote: string, comment: string): PlanComment => {
  const start = text.indexOf(quote);
  return { quote, start, end: start + quote.length, text: comment };
};

const V1 = '# Plan\n\n1. Add a cache to the loader.\n2. Write tests with vitest.\n3. Update the docs.';
const V2 = '# Plan\n\n1. Add an LRU cache to the loader.\n2. Write tests with vitest.\n3. Update the docs.';

describe('AP-13: which requests are plan reviews', () => {
  it('needs the switch_mode kind and plan text', () => {
    expect(isPlanRequest({ kind: 'switch_mode', detail: '# Plan' })).toBe(true);
    expect(isPlanRequest({ kind: 'switch_mode', detail: '   \n' })).toBe(false);
    expect(isPlanRequest({ kind: 'switch_mode', detail: null })).toBe(false);
    expect(isPlanRequest({ kind: 'execute', detail: '# Plan' })).toBe(false);
    expect(isPlanRequest({ kind: null, detail: '# Plan' })).toBe(false);
  });

  it('finds the reject option, preferring reject once, or none', () => {
    expect(rejectOptionOf(OPTIONS)?.optionId).toBe('reject');
    expect(rejectOptionOf([{ optionId: 'n', name: 'Never', kind: 'reject_always' }, ...OPTIONS])?.optionId).toBe('reject');
    expect(rejectOptionOf([{ optionId: 'n', name: 'Never', kind: 'reject_always' }])?.optionId).toBe('n');
    expect(rejectOptionOf(OPTIONS.slice(0, 2))).toBeNull();
  });
});

describe('AP-13: versions', () => {
  it('numbers revisions until one is approved, then starts again at 1', () => {
    const fold = foldPlanReviews([
      requested('a', V1),
      commented('a', 1, [at(V1, 'cache', 'Which cache?')]),
      decided('a', 'reject'),
      requested('x', 'git status', 'execute'),
      requested('b', V2),
      decided('b', 'exit-plan-default'),
      requested('c', '# Another plan'),
    ]);
    expect(fold.versions.map((v) => [v.requestId, v.version, v.chain, v.state])).toEqual([
      ['a', 1, 0, 'commented'],
      ['b', 2, 0, 'approved'],
      ['c', 1, 1, 'waiting'],
    ]);
    const b = planVersionOf(fold, 'b')!;
    expect(previousVersion(fold, b)?.requestId).toBe('a');
    expect(previousVersion(fold, planVersionOf(fold, 'c')!)).toBeNull();
    expect(latestApproved(fold)).toMatchObject({ requestId: 'b', version: 2, optionId: 'exit-plan-default', decidedBy: 'user', text: V2 });
    expect(planVersionOf(fold, 'x')).toBeNull();
  });

  it('a withdrawn or declined proposal still counts as a version; neither is approved', () => {
    const fold = foldPlanReviews([requested('a', V1), decided('a', null, 'system'), requested('b', V1), decided('b', 'reject'), requested('c', V2)]);
    expect(fold.versions.map((v) => [v.version, v.state, v.decidedBy])).toEqual([
      [1, 'withdrawn', 'system'],
      [2, 'declined', 'user'],
      [3, 'waiting', null],
    ]);
    expect(latestApproved(fold)).toBeNull();
  });

  it('ignores a repeated request and events for requests it does not know', () => {
    const fold = foldPlanReviews([requested('a', V1), requested('a', V2), decided('zzz', 'reject'), commented('zzz', 1, [at(V1, 'cache', 'x')])]);
    expect(fold.versions).toHaveLength(1);
    expect(fold.versions[0]!.text).toBe(V1);
  });

  it('is part of the session view and rebuilds from stored events', () => {
    const events = [requested('a', V1), commented('a', 1, [at(V1, 'cache', 'Which cache?')]), decided('a', 'reject'), requested('b', V2)];
    const view = projectSession(events);
    expect(view.planReviews.versions.map((v) => v.version)).toEqual([1, 2]);
    expect(view.planReviews.versions[0]!.comments).toHaveLength(1);
    expect(emptyView().planReviews.versions).toEqual([]);
    // The permission items stay in the timeline as they were.
    expect(view.items.filter((i) => i.kind === 'permission')).toHaveLength(2);
  });
});

describe('AP-13: word diff', () => {
  const rebuild = (parts: DiffPart[], side: 'a' | 'b') => parts.filter((p) => p.op === 'same' || p.op === (side === 'a' ? 'del' : 'add')).map((p) => p.text).join('');

  it('tokenises words, whitespace and punctuation without losing a character', () => {
    expect(tokenize('Add a cache, now!').map((t) => t.text)).toEqual(['Add', ' ', 'a', ' ', 'cache', ',', ' ', 'now', '!']);
    expect(tokenize('Größe ändern').map((t) => t.text)).toEqual(['Größe', ' ', 'ändern']);
    expect(tokenize('').length).toBe(0);
  });

  it('marks the words that changed and rebuilds both texts', () => {
    const parts = wordDiff(V1, V2);
    expect(parts.filter((p) => p.op !== 'same').map((p) => [p.op, p.text])).toEqual([
      ['del', 'a'],
      ['add', 'an LRU'],
    ]);
    expect(rebuild(parts, 'a')).toBe(V1);
    expect(rebuild(parts, 'b')).toBe(V2);
  });

  it('records where each run sits in both texts', () => {
    for (const p of wordDiff('one two three', 'one 2 three four')) {
      if (p.op !== 'add') expect('one two three'.slice(p.aStart, p.aStart + p.text.length)).toBe(p.text);
      if (p.op !== 'del') expect('one 2 three four'.slice(p.bStart, p.bStart + p.text.length)).toBe(p.text);
    }
  });

  it('handles empty and identical texts', () => {
    expect(wordDiff('', '')).toEqual([]);
    expect(wordDiff('same', 'same')).toEqual([{ op: 'same', text: 'same', aStart: 0, bStart: 0 }]);
    expect(wordDiff('', 'new')).toEqual([{ op: 'add', text: 'new', aStart: 0, bStart: 0 }]);
    expect(wordDiff('old', '')).toEqual([{ op: 'del', text: 'old', aStart: 0, bStart: 0 }]);
  });

  it('falls back to a whole replacement for very large middles, still exact', () => {
    const a = Array.from({ length: 2500 }, (_, i) => `a${i}`).join(' ');
    const b = Array.from({ length: 2500 }, (_, i) => `b${i}`).join(' ');
    const parts = wordDiff(a, b);
    expect(rebuild(parts, 'a')).toBe(a);
    expect(rebuild(parts, 'b')).toBe(b);
  });
});

describe('AP-13: whether an earlier comment was addressed', () => {
  it('says Text changed when a word in the quote changed, and unchanged otherwise', () => {
    expect(commentStatus(at(V1, 'Add a cache to the loader.', 'Which cache?'), V1, V2)).toBe('changed');
    expect(commentStatus(at(V1, 'Write tests with vitest.', 'Fine'), V1, V2)).toBe('unchanged');
    expect(commentStatus(at(V1, 'Update the docs.', 'Which docs?'), V1, V1.replace('docs', 'README'))).toBe('changed');
  });

  it('counts an insertion inside the quote, but not at its edges', () => {
    const t = 'run the tests now';
    expect(commentStatus(at(t, 'the tests', 'x'), t, 'run the unit tests now')).toBe('changed');
    expect(commentStatus(at(t, 'the tests', 'x'), t, 'run all the tests now')).toBe('unchanged');
    expect(commentStatus(at(t, 'the tests', 'x'), t, 'run the tests right now')).toBe('unchanged');
  });

  it('judges a whole-plan comment by any change', () => {
    const whole: PlanComment = { quote: '', start: 0, end: 0, text: 'Too long' };
    expect(commentStatus(whole, V1, V1)).toBe('unchanged');
    expect(commentStatus(whole, V1, V2)).toBe('changed');
  });

  it('falls back to looking for the quote when the offsets do not match', () => {
    const stale: PlanComment = { quote: 'vitest', start: 0, end: 6, text: 'x' };
    expect(isAnchored(stale, V1)).toBe(false);
    expect(commentStatus(stale, V1, V2)).toBe('unchanged');
    expect(commentStatus(stale, V1, V2.replace('vitest', 'jest'))).toBe('changed');
  });

  it('lists every comment from earlier versions of the same plan with its status', () => {
    const V3 = V2.replace('Update the docs.', 'Update the README.');
    const fold = foldPlanReviews([
      requested('a', V1),
      commented('a', 1, [at(V1, 'Add a cache to the loader.', 'Which cache?')]),
      decided('a', 'reject'),
      requested('b', V2),
      commented('b', 2, [at(V2, 'Update the docs.', 'Which docs?'), at(V2, 'Write tests', 'Good')]),
      decided('b', 'reject'),
      requested('c', V3),
    ]);
    const list = earlierComments(fold, planVersionOf(fold, 'c')!);
    expect(list.map((e) => [e.version, e.comment.text, e.status])).toEqual([
      [1, 'Which cache?', 'changed'],
      [2, 'Which docs?', 'changed'],
      [2, 'Good', 'unchanged'],
    ]);
    expect(earlierComments(fold, planVersionOf(fold, 'a')!)).toEqual([]);
  });
});

describe('AP-13: carrying drafts to a new version', () => {
  it('keeps unchanged text in its new place', () => {
    const c = at(V1, 'Write tests', 'Good');
    const moved = carryComment(c, V1, V2);
    expect(V2.slice(moved.start, moved.end)).toBe('Write tests');
    expect(moved.start).toBe(c.start + 'an LRU'.length - 'a'.length);
  });

  it('finds the quote elsewhere when its surroundings changed, else leaves it unanchored', () => {
    const c = at(V1, 'cache', 'Which?');
    const moved = carryComment(c, V1, V2);
    expect(V2.slice(moved.start, moved.end)).toBe('cache');
    const gone = carryComment(at(V1, 'Update the docs.', 'x'), V1, '# Plan\n\nNothing else.');
    expect(gone.end).toBe(gone.start);
    expect(gone.quote).toBe('Update the docs.');
  });

  it('picks the copy of a repeated quote nearest its old place', () => {
    const a = 'test one. test two. test three.';
    const c = { quote: 'test', start: a.lastIndexOf('test'), end: a.lastIndexOf('test') + 4, text: 'x' };
    const b = `Intro. ${a.replace('two', '2')}`;
    expect(carryComment(c, a, b).start).toBe(b.lastIndexOf('test'));
  });

  it('leaves whole-plan comments and identical texts alone', () => {
    const whole: PlanComment = { quote: '', start: 0, end: 0, text: 'x' };
    expect(carryComment(whole, V1, V2)).toBe(whole);
    const c = at(V1, 'cache', 'x');
    expect(carryComment(c, V1, V1)).toBe(c);
  });
});

describe('AP-13: selections, order and the note', () => {
  it('trims whitespace from a selection and refuses an empty one', () => {
    expect(selectionAnchor('ab  cd  ef', 2, 8)).toEqual({ quote: 'cd', start: 4, end: 6 });
    expect(selectionAnchor('ab  cd', 6, 4)).toEqual({ quote: 'cd', start: 4, end: 6 });
    expect(selectionAnchor('ab   cd', 2, 5)).toBeNull();
    expect(selectionAnchor('abc', -5, 99)).toEqual({ quote: 'abc', start: 0, end: 3 });
  });

  it('orders comments as the document reads, whole-plan comments first', () => {
    const late = at(V1, 'Update', 'third');
    const early = at(V1, 'cache', 'second');
    const whole: PlanComment = { quote: '', start: 0, end: 0, text: 'first' };
    expect(inDocumentOrder([late, early, whole]).map((c) => c.text)).toEqual(['first', 'second', 'third']);
  });

  it('formats one note with each quote followed by its comment', () => {
    const note = formatPlanNote(2, [at(V1, '2. Write tests with vitest.\n3. Update', 'Use the e2e suite too.'), at(V1, 'cache', '  Which cache?  '), { quote: '', start: 0, end: 0, text: 'Shorter, please.' }]);
    expect(note).toBe(
      [
        'Comments on your plan (version 2, 3 comments). Please revise the plan and propose it again.',
        'On the plan as a whole:\nShorter, please.',
        '> cache\nWhich cache?',
        '> 2. Write tests with vitest.\n> 3. Update\nUse the e2e suite too.',
      ].join('\n\n'),
    );
    expect(formatPlanNote(1, [at(V1, 'cache', 'x')])).toContain('(version 1, 1 comment)');
  });

  it('heads the card with the version from the second proposal on', () => {
    expect(planReviewHeading(1)).toBe('Plan to review');
    expect(planReviewHeading(2)).toBe('Plan to review · version 2');
  });
});
