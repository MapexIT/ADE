import type { Scorecard, ScoreSession } from '@ade/contracts';
import { buildScorecard } from '@ade/session-core';
import { describe, expect, it } from 'vitest';
import {
  cellEvidence,
  cellLabel,
  column,
  columnEvidence,
  compareEvidence,
  compareSummary,
  compareText,
  decimal,
  durationText,
  money,
  rateText,
  readPeriod,
  scoreAgent,
  scorecardMarkdown,
  shade,
  steeringText,
  summaryText,
  writePeriod,
} from '../src/renderer/src/lib/scorecard.ts';
import { pageForKey, pageForShiftKey, pageShortcut } from '../src/renderer/src/lib/pages.ts';

function session(over: Partial<ScoreSession>): ScoreSession {
  return {
    id: 'x',
    title: 'X',
    agentId: 'codex',
    createdAt: '2026-11-01T09:00:00.000Z',
    outcome: 'open',
    compareGroup: null,
    turns: 1,
    corrections: 0,
    undone: 0,
    asked: 0,
    claims: 0,
    unsupported: 0,
    loops: 0,
    workingMs: 0,
    costUsd: null,
    areas: [],
    ...over,
  };
}

const card: Scorecard = buildScorecard(
  [
    session({ id: 'a', title: 'Rework | the migration order', outcome: 'landed', corrections: 5, undone: 2, areas: ['packages/git'], costUsd: 0.41, compareGroup: 'g', createdAt: '2026-11-03T09:00:00.000Z' }),
    session({ id: 'b', title: 'Second', agentId: 'claude-code', outcome: 'discarded', areas: ['packages/git'], compareGroup: 'g', createdAt: '2026-11-03T09:00:01.000Z' }),
    session({ id: 'c', title: 'Third', outcome: 'open', claims: 2, unsupported: 1 }),
  ],
  { days: 30 },
);

describe('scorecard formatting', () => {
  it('writes rates as a count out of a total, with the percentage', () => {
    expect(rateText({ n: 9, of: 12 })).toBe('9 of 12 (75%)');
    expect(rateText({ n: 1, of: 3 })).toBe('1 of 3 (33%)');
    expect(rateText({ n: 0, of: 0 })).toBe('–');
    expect(rateText({ n: 0, of: 0 }, 'None ended')).toBe('None ended');
  });

  it('formats numbers, durations and money', () => {
    expect(decimal(2)).toBe('2');
    expect(decimal(0.45)).toBe('0.5');
    expect(decimal(1.25)).toBe('1.3');
    expect(durationText(20_000)).toBe('under 1 min');
    expect(durationText(6 * 60_000)).toBe('6 min');
    expect(durationText(80 * 60_000)).toBe('1 h 20 min');
    expect(durationText(120 * 60_000)).toBe('2 h');
    expect(durationText(0)).toBe('0 min');
    expect(money(0.413)).toBe('$0.41');
    expect(money(12.6)).toBe('$13');
  });

  it('shows an agent ADE does not know by its id', () => {
    expect(scoreAgent('codex')).toBe('Codex');
    expect(scoreAgent('someone-new')).toBe('someone-new');
  });

  it('remembers the period as 30, 90 or all', () => {
    expect(readPeriod(undefined)).toBe(30);
    expect(readPeriod(90)).toBe(90);
    expect(readPeriod('all')).toBeNull();
    expect(readPeriod('nonsense')).toBe(30);
    expect(writePeriod(null)).toBe('all');
    expect(writePeriod(30)).toBe(30);
  });

  it('shades a matrix cell only from five ended sessions, in four steps', () => {
    expect(shade({ n: 4, of: 4 }, 5)).toBe(0);
    expect(shade({ n: 5, of: 5 }, 5)).toBe(80);
    expect(shade({ n: 3, of: 5 }, 5)).toBe(60);
    expect(shade({ n: 2, of: 5 }, 5)).toBe(40);
    expect(shade({ n: 0, of: 5 }, 5)).toBe(20);
  });

  it('names a cell for assistive technology', () => {
    expect(cellLabel('codex', column('landed'), card.rows[0]!)).toBe('Codex, landed 1 of 1 (100%), show sessions');
    expect(cellLabel('claude-code', column('cost'), card.rows[1]!)).toBe('Claude Code, cost not reported, show sessions');
  });

  it('sums up the period and the compare runs', () => {
    expect(summaryText(card)).toBe('3 sessions by 2 agents. 2 ended, 1 landed.');
    const summary = compareSummary(card);
    expect(summary).toEqual({ runs: 1, wins: [{ agentId: 'codex', n: 1 }], none: 0, open: 0 });
    expect(compareText(summary)).toBe('1 run. Landed: Codex 1.');
    expect(compareText({ runs: 3, wins: [], none: 2, open: 1 })).toBe('3 runs. Landed: none 2. Still open: 1.');
    expect(compareText({ runs: 0, wins: [], none: 0, open: 0 })).toBe('No compare runs in this period.');
    expect(steeringText({ corrections: 5, undone: 1 })).toBe('5 corrections, 1 undone turn');
  });
});

describe('scorecard evidence', () => {
  it('lists the sessions behind a column', () => {
    const landed = columnEvidence(card, 'codex', 'landed');
    expect(landed.items.map((i) => [i.session.id, i.metric])).toEqual([['a', 'Landed']]);
    expect(landed.title).toBe('Codex · Landed: 1 session');
    expect(columnEvidence(card, 'codex', 'sessions').items.map((i) => i.session.id)).toEqual(['a', 'c']);
    expect(columnEvidence(card, 'codex', 'unsupported').items[0]!.metric).toBe('1 of 2 claims without proof');
    expect(columnEvidence(card, 'codex', 'corrections').items[0]!.metric).toBe('5 corrections');
  });

  it('lists the sessions behind a matrix cell and the compare runs', () => {
    expect(cellEvidence(card, 'codex', 'packages/git').items.map((i) => i.session.id)).toEqual(['a']);
    expect(compareEvidence(card).items.map((i) => [i.session.id, i.metric])).toEqual([
      ['a', 'Run 1 · Landed'],
      ['b', 'Run 1 · Discarded'],
    ]);
  });
});

describe('Copy as Markdown', () => {
  it('copies the three tables and the steering list', () => {
    const md = scorecardMarkdown(card, 'demo-repo');
    expect(md).toContain('## Scorecard: demo-repo (last 30 days)');
    expect(md).toContain('| Agent | Sessions | Landed | Turns to land | Corrections | Undone turns | Asked you | Claims without proof | Loop warnings | Time working | Cost |');
    expect(md).toContain('| Codex (few sessions) | 2 | 1 of 1 (100%) |');
    expect(md).toContain('### By area (landed out of ended)');
    expect(md).toContain('| Agent | packages/git |');
    expect(md).toContain('| Claude Code | 0 of 1 (0%) |');
    expect(md).toContain('### Compare runs\n\n1 run. Landed: Codex 1.');
    // A pipe in a title cannot break the table or the list.
    expect(md).toContain('1. "Rework \\| the migration order" - Codex - 5 corrections, 2 undone turns');
  });
});

describe('Scorecard page shortcut', () => {
  it('is Ctrl Shift S, and the digits keep their pages', () => {
    expect(pageShortcut('scorecard')).toBe('Ctrl Shift S');
    expect(pageShortcut('integrate')).toBe('Ctrl 0');
    expect(pageForKey('0')?.tab).toBe('integrate');
    const key = (k: string, over: Partial<KeyboardEvent> = {}) => ({ key: k, ctrlKey: true, metaKey: false, shiftKey: true, altKey: false, ...over });
    expect(pageForShiftKey(key('S'))?.tab).toBe('scorecard');
    expect(pageForShiftKey(key('s', { shiftKey: false }))).toBeUndefined();
    expect(pageForShiftKey(key('S', { altKey: true }))).toBeUndefined();
    expect(pageForShiftKey(key('L'))).toBeUndefined();
  });
});
