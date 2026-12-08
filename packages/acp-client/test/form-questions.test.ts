import { describe, expect, it } from 'vitest';
import { formQuestions } from '../src/mapping.ts';

describe('AP-10: questions from a form elicitation', () => {
  it("reads Claude Code's AskUserQuestion form: one question takes the message, Other boxes are not questions", () => {
    const schema = {
      type: 'object',
      properties: {
        question_0: { type: 'string', title: 'Approach', oneOf: [{ const: 'Patch (Recommended)', title: 'Patch (Recommended)', description: 'Smallest change' }, { const: 'Rewrite', title: 'Rewrite' }] },
        question_0_custom: { type: 'string', title: 'Other', description: 'Type your own answer (optional).' },
      },
    };
    expect(formQuestions('How should I fix it?', schema)).toEqual([
      {
        id: 'question_0',
        header: 'Approach',
        text: 'How should I fix it?',
        multiSelect: false,
        options: [
          { value: 'Patch (Recommended)', label: 'Patch (Recommended)', description: 'Smallest change' },
          { value: 'Rewrite', label: 'Rewrite', description: null },
        ],
      },
    ]);
  });

  it('reads several questions with their own text, and a multi-select one', () => {
    const qs = formQuestions('Please answer the following questions.', {
      properties: {
        question_0: { type: 'string', description: 'Which DB?', oneOf: [{ const: 'pg', title: 'Postgres' }] },
        question_1: { type: 'array', title: 'Extras', description: 'Which extras?', items: { anyOf: [{ const: 'a', title: 'A' }, { const: 'b', title: 'B' }] } },
      },
    })!;
    expect(qs.map((q) => [q.id, q.text, q.multiSelect, q.options.map((o) => `${o.value}=${o.label}`)])).toEqual([
      ['question_0', 'Which DB?', false, ['pg=Postgres']],
      ['question_1', 'Which extras?', true, ['a=A', 'b=B']],
    ]);
  });

  it('returns null for a form with no choice question, so ADE declines it', () => {
    expect(formQuestions('Your email?', { properties: { email: { type: 'string', format: 'email' } } })).toBeNull();
    expect(formQuestions('x', null)).toBeNull();
  });
});
