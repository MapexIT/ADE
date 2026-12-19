import { describe, expect, it } from 'vitest';
import { seenAlready } from '../src/host/seen-already.ts';
import { viewingIds } from '../src/renderer/src/lib/viewing-ids.ts';

describe('a finished turn in a session on screen makes no notice', () => {
  const viewing = new Set(['s1']);

  it('drops a finished turn of a session being looked at', () => {
    expect(seenAlready({ sessionId: 's1', kind: 'turn-finished' }, viewing)).toBe(true);
  });

  it('keeps a finished turn of a session not on screen', () => {
    expect(seenAlready({ sessionId: 's2', kind: 'turn-finished' }, viewing)).toBe(false);
    expect(seenAlready({ sessionId: 's1', kind: 'turn-finished' }, new Set())).toBe(false);
  });

  it('keeps failures, questions and anything without a kind or session', () => {
    expect(seenAlready({ sessionId: 's1', kind: 'turn-failed' }, viewing)).toBe(false);
    expect(seenAlready({ sessionId: 's1', kind: 'question' }, viewing)).toBe(false);
    expect(seenAlready({ sessionId: 's1' }, viewing)).toBe(false);
    expect(seenAlready({ sessionId: '', kind: 'turn-finished' }, new Set(['']))).toBe(false);
  });
});

describe('viewingIds', () => {
  it('lists sessions on screen once, sorted', () => {
    expect(viewingIds([{ sessionId: 'b', onScreen: true }, { sessionId: 'a', onScreen: true }, { sessionId: 'b', onScreen: true }, { sessionId: 'c', onScreen: false }], true)).toEqual(['a', 'b']);
  });

  it('is empty when the window is hidden or not focused', () => {
    expect(viewingIds([{ sessionId: 'a', onScreen: true }], false)).toEqual([]);
  });
});
