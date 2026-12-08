import { describe, expect, it } from 'vitest';
import { autoAnswersOn, recommendedAnswers, recommendedOption } from '../src/auto-answer.ts';

const opt = (label: string) => ({ value: label, label, description: null });
const q = (id: string, labels: string[], multiSelect = false) => ({ id, header: null, text: id, multiSelect, options: labels.map(opt) });

describe('AP-11: the recommended answer', () => {
  it('picks the option labelled recommended, wherever it is, else the first', () => {
    expect(recommendedOption(q('a', ['One', 'Two (Recommended)'])).value).toBe('Two (Recommended)');
    expect(recommendedOption(q('a', ['One', 'Two (recommended) '])).value).toBe('Two (recommended) ');
    expect(recommendedOption(q('a', ['Recommended plan', 'Other'])).value).toBe('Recommended plan');
    expect(recommendedOption(q('a', ['First', 'Second'])).value).toBe('First');
  });

  it('answers every question, a multi-select one with that single option', () => {
    expect(recommendedAnswers([q('a', ['x', 'y (Recommended)']), q('b', ['p', 'q'], true)])).toEqual({ a: 'y (Recommended)', b: ['p'] });
  });

  it('is off until switched on, and the last switch wins', () => {
    expect(autoAnswersOn([])).toBe(false);
    expect(autoAnswersOn([{ type: 'auto_answers.changed', enabled: true }, { type: 'turn.started' }])).toBe(true);
    expect(autoAnswersOn([{ type: 'auto_answers.changed', enabled: true }, { type: 'auto_answers.changed', enabled: false }])).toBe(false);
  });
});
