import { describe, expect, it } from 'vitest';
import type { TimelineItem } from '@ade/session-core';
import { finalAnswerLabel, finalAnswers } from '../src/renderer/src/lib/final-answer.ts';

const turn = (index: number, stopReason: string | null): TimelineItem => ({ kind: 'turn', key: `turn:${index}`, turnId: `t${index}`, index, stopReason });
const msg = (id: string, text: string, streaming = false): TimelineItem => ({ kind: 'agent-message', key: `agent-message:${id}`, messageId: id, text, streaming });
const tool = (id: string): TimelineItem =>
  ({ kind: 'tool-call', key: `tool:${id}`, toolCallId: id, title: 'Read a.ts', toolKind: 'read', status: 'completed', locations: ['a.ts'], content: [] }) as unknown as TimelineItem;

describe('Final answer (WA-17)', () => {
  it('marks the last agent message of a finished turn, not the ones before a tool call', () => {
    const marks = finalAnswers([turn(0, 'end_turn'), msg('a', 'Let me look.'), tool('x'), msg('b', '  Done: fixed the bug.\n')]);
    expect([...marks.keys()]).toEqual(['agent-message:b']);
    expect(marks.get('agent-message:b')).toEqual({ label: 'Final answer', text: 'Done: fixed the bug.', latest: true });
  });

  it('marks nothing while the turn runs or the reply still streams', () => {
    expect(finalAnswers([turn(0, null), msg('a', 'Working on it')]).size).toBe(0);
    expect(finalAnswers([turn(0, 'end_turn'), msg('a', 'Half a sent', true)]).size).toBe(0);
  });

  it('gives each ended turn its own answer and skips a turn with no message', () => {
    const marks = finalAnswers([turn(0, 'end_turn'), msg('a', 'First'), turn(1, 'end_turn'), tool('y'), turn(2, 'cancelled'), msg('c', 'Partial'), turn(3, null), msg('d', 'Now')]);
    expect([...marks.keys()]).toEqual(['agent-message:a', 'agent-message:c']);
    // Only the newest one is lit.
    expect([...marks.values()].map((m) => m.latest)).toEqual([false, true]);
    expect(marks.get('agent-message:c')?.label).toBe('Last answer · stopped: cancelled');
  });

  it('labels a turn cut short by a crash or a restart as stopped, with the reason in words', () => {
    expect(finalAnswerLabel('crashed')).toBe('Last answer · stopped: the agent stopped unexpectedly');
    expect(finalAnswerLabel('interrupted')).toBe('Last answer · stopped: ADE was closed');
    expect(finalAnswers([turn(0, 'crashed'), msg('a', 'Half done')]).get('agent-message:a')?.label).toBe('Last answer · stopped: the agent stopped unexpectedly');
  });

  it('gives a replayed exchange its own answer and leaves the turn before it its own (SR-10, SM-23)', () => {
    const replayed = (k: string): TimelineItem => ({ kind: 'user', key: k, content: [{ type: 'text', text: 'asked in the CLI' }], replayed: true });
    const marks = finalAnswers([turn(0, 'end_turn'), msg('a', 'Turn answer'), replayed('r1'), msg('b', 'Thinking aloud'), tool('x'), msg('c', 'Replayed answer'), replayed('r2'), msg('d', 'Second replayed')]);
    expect([...marks.keys()]).toEqual(['agent-message:a', 'agent-message:c', 'agent-message:d']);
    expect(marks.get('agent-message:c')?.label).toBe('Final answer');
    // A session continued from a CLI: its history has no turn of ADE's, only replayed exchanges.
    expect([...finalAnswers([replayed('r1'), msg('a', 'One'), replayed('r2'), msg('b', 'Two'), turn(0, null)]).keys()]).toEqual(['agent-message:a', 'agent-message:b']);
  });

  it('ignores blank replies', () => {
    expect(finalAnswers([turn(0, 'end_turn'), msg('a', ' \n ')]).size).toBe(0);
  });

  it('says why a turn stopped in words', () => {
    expect(finalAnswerLabel('end_turn')).toBe('Final answer');
    expect(finalAnswerLabel('max_tokens')).toBe('Last answer · stopped: reached the output limit');
    expect(finalAnswerLabel('refusal')).toBe('Last answer · stopped: the agent refused');
    expect(finalAnswerLabel('something_new')).toBe('Last answer · stopped: something_new');
  });
});
