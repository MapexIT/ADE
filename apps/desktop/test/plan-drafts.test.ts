import { describe, expect, it } from 'vitest';
import { draftsFrom, usePlanDrafts } from '../src/renderer/src/lib/plan-review.ts';

describe('AP-13: draft plan comments survive closing ADE', () => {
  it('round-trips the drafts through the value kept in the host settings', () => {
    const store = usePlanDrafts.getState();
    store.clear('s1');
    store.add('s1', 'req-1', { quote: 'Do it.', start: 10, end: 16, text: 'Why?' });
    store.add('s1', 'req-1', { quote: '', start: 0, end: 0, text: 'Overall fine' });
    // What App.tsx saves with settings.set, after the JSON trip through SQLite.
    const kept = JSON.parse(JSON.stringify(usePlanDrafts.getState().bySession)) as unknown;
    // A restart: the renderer starts empty and restores.
    usePlanDrafts.setState({ bySession: {} });
    usePlanDrafts.getState().restore(draftsFrom(kept));
    const after = usePlanDrafts.getState().bySession['s1'];
    expect(after?.requestId).toBe('req-1');
    expect(after?.comments.map((c) => c.text)).toEqual(['Why?', 'Overall fine']);
  });

  it('lets drafts made in this window win over kept ones', () => {
    usePlanDrafts.setState({ bySession: {} });
    usePlanDrafts.getState().add('s2', 'req-new', { quote: '', start: 0, end: 0, text: 'fresh' });
    usePlanDrafts.getState().restore({ s2: { requestId: 'req-old', comments: [{ id: 'a', quote: '', start: 0, end: 0, text: 'stale' }] }, s3: { requestId: 'r', comments: [{ id: 'b', quote: '', start: 0, end: 0, text: 'kept' }] } });
    const s = usePlanDrafts.getState().bySession;
    expect(s['s2']?.comments.map((c) => c.text)).toEqual(['fresh']);
    expect(s['s3']?.comments.map((c) => c.text)).toEqual(['kept']);
  });

  it('drops unreadable kept values session by session', () => {
    expect(draftsFrom(null)).toEqual({});
    expect(draftsFrom('x')).toEqual({});
    expect(draftsFrom([1])).toEqual({});
    const r = draftsFrom({ ok: { requestId: 'r', comments: [{ id: 'a', quote: 'q', start: 1, end: 2, text: '' }] }, bad: { requestId: '', comments: [] }, worse: 3, empty: { requestId: 'r', comments: [] } });
    expect(Object.keys(r)).toEqual(['ok']);
    expect(draftsFrom({ inverted: { requestId: 'r', comments: [{ id: 'a', quote: 'q', start: 5, end: 2, text: 't' }] } })).toEqual({});
  });
});
