import { describe, expect, it } from 'vitest';
import { DEFAULT_FOLD, parseFold } from '../src/renderer/src/lib/session-fold.ts';

describe('WA-04: folding the session header and footer', () => {
  it('starts with both open', () => {
    expect(parseFold(null)).toEqual({ header: true, footer: true });
    expect(DEFAULT_FOLD).toEqual({ header: true, footer: true });
  });

  it('keeps each area folded only when it was folded', () => {
    expect(parseFold(JSON.stringify({ header: false, footer: true }))).toEqual({
      header: false,
      footer: true,
    });
    expect(parseFold(JSON.stringify({ footer: false }))).toEqual({ header: true, footer: false });
  });

  it('reads anything unreadable as open', () => {
    expect(parseFold('not json')).toEqual(DEFAULT_FOLD);
    expect(parseFold('42')).toEqual(DEFAULT_FOLD);
    expect(parseFold(JSON.stringify({ header: 'no' }))).toEqual(DEFAULT_FOLD);
  });
});
