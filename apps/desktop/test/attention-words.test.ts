import { describe, expect, it } from 'vitest';
import { attentionChipText, attentionChoiceLabel, deliveryTime } from '../src/renderer/src/lib/attention-words.ts';

const iso = (h: number, m: number) => new Date(2026, 11, 19, h, m).toISOString();

describe('AP-17 attention chip words', () => {
  it('says the next delivery and how many are held', () => {
    expect(attentionChipText({ minutes: 30, nextAt: iso(14, 30), held: 6, summary: '' })).toBe('Next delivery 14:30, 6 held');
    expect(attentionChipText({ minutes: 15, nextAt: iso(9, 0), held: 0, summary: '' })).toBe('Next delivery 09:00, 0 held');
  });

  it('says nothing while off or before the host answered', () => {
    expect(attentionChipText(null)).toBeNull();
    expect(attentionChipText({ minutes: 0, nextAt: null, held: 0, summary: '' })).toBeNull();
  });

  it('formats the time and the choices', () => {
    expect(deliveryTime(iso(0, 5))).toBe('00:05');
    expect([0, 15, 30, 60, 120].map(attentionChoiceLabel)).toEqual(['Off', 'Every 15 minutes', 'Every 30 minutes', 'Every hour', 'Every 2 hours']);
  });
});
