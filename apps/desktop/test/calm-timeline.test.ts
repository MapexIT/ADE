import type { TimelineItem } from '@ade/session-core';
import { describe, expect, it } from 'vitest';
import { calmRows, foldOf, summarise } from '../src/renderer/src/lib/calm-timeline.ts';

const turn = (index: number, stopReason: string | null) => ({ kind: 'turn', key: `t${index}`, index, stopReason }) as TimelineItem;
const user = (k: string) => ({ kind: 'user', key: k, content: [{ type: 'text', text: 'do it' }] }) as TimelineItem;
const msg = (k: string, text = 'words', streaming = false) => ({ kind: 'agent-message', key: k, text, streaming }) as TimelineItem;
const tool = (k: string, toolKind: string, status = 'completed') => ({ kind: 'tool-call', key: k, toolCallId: k, title: `${toolKind} ${k}`, toolKind, status, content: [], locations: [] }) as unknown as TimelineItem;
const cmd = (k: string, exitCode: number | null, running = false) => ({ kind: 'command', key: k, terminalId: k, command: 'npm test', cwd: '/', output: '', truncated: false, running, exitCode, signal: null, killed: false }) as TimelineItem;

describe('WA-01 calm timeline rows', () => {
  it('folds an ended turn’s work and in-between sentences into one line before the final answer', () => {
    const items = [turn(0, 'end_turn'), user('u'), msg('m1', 'Let me look'), tool('a', 'read'), tool('b', 'read'), cmd('c', 1), msg('m2', 'Now edit'), tool('d', 'edit'), msg('fin', 'Done.')];
    const rows = calmRows(items, new Map([['fin', {}]]), new Set());
    expect(rows.map((r) => (r.kind === 'work' ? `work(${r.indices.length})` : r.key))).toEqual(['t0', 'u', 'work(6)', 'fin']);
    const work = rows[2]!;
    expect(work.kind === 'work' && work.summary).toEqual({ steps: 4, parts: ['edited 1 file', 'ran 1 command', 'read 2 files', '2 notes'], failed: 1, now: null });
  });

  it('unfolds into every item, set under the line, and says which line hides an item', () => {
    const items = [turn(0, 'end_turn'), user('u'), tool('a', 'read'), msg('fin')];
    const finals = new Map([['fin', {}]]);
    const folded = calmRows(items, finals, new Set());
    expect(foldOf(folded, items, 'a')).toBe('work:a');
    const open = calmRows(items, finals, new Set(['work:a']));
    expect(open.map((r) => [r.key, r.kind === 'item' ? r.inGroup : r.open])).toEqual([['t0', null], ['u', null], ['work:a', true], ['a', 'work:a'], ['fin', null]]);
    expect(foldOf(open, items, 'a')).toBeNull();
  });

  it('while a turn runs, the agent’s sentences stay and the newest step is said in words', () => {
    const items = [turn(0, null), user('u'), tool('a', 'search'), msg('m1', 'Found it'), cmd('c', null, true)];
    const rows = calmRows(items, new Map(), new Set());
    // A terminal command stays in view while its turn runs: it can be opened and stopped there.
    expect(rows.map((r) => (r.kind === 'work' ? `work:${r.live}` : r.key))).toEqual(['t0', 'u', 'work:false', 'm1', 'c']);
    const live = calmRows([turn(0, null), tool('a', 'read', 'in_progress')], new Map(), new Set()).at(-1)!;
    expect(live.kind === 'work' && live.summary.now).toBe('read a');
    // Once the turn ended, it folds with the rest.
    expect(calmRows([turn(0, 'end_turn'), cmd('c', 0)], new Map(), new Set()).map((r) => r.key)).toEqual(['t0', 'work:c']);
    // Unless its dialog is open.
    expect(calmRows([turn(0, 'end_turn'), cmd('c', 0)], new Map(), new Set(), new Set(['c'])).map((r) => r.key)).toEqual(['t0', 'c']);
  });

  it('never folds what needs the user or a lone sentence', () => {
    const perm = { kind: 'permission', key: 'p', title: 'Run', options: [], detail: null } as unknown as TimelineItem;
    const items = [turn(0, null), tool('a', 'execute'), perm, msg('m')];
    expect(calmRows(items, new Map(), new Set()).map((r) => r.key)).toEqual(['t0', 'work:a', 'p', 'm']);
  });

  it('keeps a tool call that started a sub-agent or a background task in view', () => {
    const items = [turn(0, null), tool('a', 'read'), tool('sub', 'other'), tool('b', 'read')];
    expect(calmRows(items, new Map(), new Set(), new Set(['sub'])).map((r) => r.key)).toEqual(['t0', 'work:a', 'sub', 'work:b']);
  });

  it('folds a replayed exchange on its own, not into the turn before it (SR-10, SM-23)', () => {
    const replayed = (k: string) => ({ kind: 'user', key: k, content: [{ type: 'text', text: 'asked in the CLI' }], replayed: true }) as TimelineItem;
    const items = [turn(0, 'end_turn'), user('u'), msg('fin', 'Turn answer'), replayed('r'), msg('m1', 'Let me look'), tool('a', 'read'), msg('rfin', 'Replayed answer')];
    const rows = calmRows(items, new Map([['fin', {}], ['rfin', {}]]), new Set());
    expect(rows.map((r) => (r.kind === 'work' ? `work(${r.indices.length})` : r.key))).toEqual(['t0', 'u', 'fin', 'r', 'work(2)', 'rfin']);
  });

  it('says a work line is live while any of its steps runs, naming the newest running one', () => {
    const rows = calmRows([turn(0, null), user('u'), tool('a', 'read', 'in_progress'), tool('b', 'search'), tool('c', 'read')], new Map(), new Set());
    const work = rows.at(-1)!;
    expect(work.kind === 'work' && [work.live, work.summary.now]).toEqual([true, 'read a']);
    expect(summarise([tool('a', 'read', 'in_progress'), tool('b', 'edit', 'pending'), tool('c', 'read')]).now).toBe('edit b');
    expect(summarise([tool('a', 'read'), tool('b', 'edit')]).now).toBeNull();
  });

  it('keeps an unfolded stretch unfolded when a command in it is opened', () => {
    const items = [turn(0, 'end_turn'), user('u'), tool('a', 'read'), cmd('c', 0), tool('b', 'read'), tool('d', 'edit'), msg('fin')];
    const finals = new Map([['fin', {}]]);
    const rows = calmRows(items, finals, new Set(['work:a']), new Set(['c']));
    expect(rows.map((r) => [r.key, r.kind === 'item' ? r.inGroup : r.open])).toEqual([
      ['t0', null],
      ['u', null],
      ['work:a', true],
      ['a', 'work:a'],
      ['c', 'work:a'],
      ['b', 'work:a'],
      ['d', 'work:a'],
      ['fin', null],
    ]);
    // Folded, it stays folded on both sides.
    expect(calmRows(items, finals, new Set(), new Set(['c'])).map((r) => (r.kind === 'work' ? `${r.key}:${r.open}` : r.key))).toEqual(['t0', 'u', 'work:a:false', 'c', 'work:b:false', 'fin']);
  });

  it('counts terminal commands and run tools as one', () => {
    expect(summarise([tool('a', 'execute'), cmd('b', 0)]).parts).toEqual(['ran 2 commands']);
  });
});
