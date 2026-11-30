import type { PrBoard, PrRow } from '@ade/contracts';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/renderer/src/lib/bridge.ts', () => ({ host: { call: vi.fn(), on: vi.fn(() => () => undefined) } }));

const { attribution, batchCandidates, checkedLine, mergeRequest, sections, yoursCount } = await import('../src/renderer/src/lib/pull-requests.ts');

const NOW = Date.parse('2026-11-30T14:30:00Z');

const row = (number: number, extra: Partial<PrRow> = {}): PrRow => ({
  sessionId: `s${number}`,
  sessionTitle: `Session ${number}`,
  agentId: 'fake',
  sessionState: 'ready',
  url: `https://github.com/acme/web/pull/${number}`,
  number,
  title: `Change ${number}`,
  branch: `ade/change-${number}`,
  base: 'main',
  state: 'open',
  review: { decision: null, by: [], waitingSince: null },
  checks: [],
  pushedHead: null,
  remoteHead: null,
  ahead: 0,
  diverged: false,
  unpushedFiles: 0,
  behindBase: 0,
  conflicts: false,
  newComments: 0,
  stackedOn: null,
  finishedAt: null,
  note: null,
  checkedAt: null,
  next: { kind: 'waiting', text: 'Waiting for review', yours: false },
  ...extra,
});

describe('RV-19 page helpers', () => {
  it('says when the page last checked, and keeps the time while offline', () => {
    expect(checkedLine({ checkedAt: new Date(NOW - 2 * 60_000).toISOString(), problem: null }, NOW)).toBe('Checked 2 minutes ago');
    expect(checkedLine({ checkedAt: new Date(NOW - 20_000).toISOString(), problem: null }, NOW)).toBe('Checked just now');
    expect(checkedLine({ checkedAt: null, problem: null }, NOW)).toBe('Not checked yet');
    expect(checkedLine({ checkedAt: new Date(NOW - 60_000).toISOString(), problem: 'offline' }, NOW)).toMatch(/^Could not reach GitHub · last checked \d\d:\d\d$/);
  });

  it('puts a stacked pull request under the one it sits on, and recent finished ones in the fold', () => {
    const rows = [
      row(14, { stackedOn: 12 }),
      row(13),
      row(12),
      row(11, { state: 'merged', finishedAt: new Date(NOW - 86_400_000).toISOString(), next: { kind: 'merged', text: 'Merged', yours: false } }),
      row(10, { state: 'closed', finishedAt: new Date(NOW - 20 * 86_400_000).toISOString(), next: { kind: 'closed', text: 'Closed without merging', yours: false } }),
      row(9, { sessionState: 'discarded', next: { kind: 'session-ended', text: 'Session discarded · pull request still open', yours: false } }),
    ];
    const { active, finished } = sections(rows, NOW);
    expect(active.map((a) => [a.row.number, a.depth])).toEqual([
      [13, 0],
      [12, 0],
      [14, 1],
    ]);
    expect(finished.map((r) => r.number)).toEqual([11, 9]);
  });

  it('counts the steps that are yours and picks the rows for the batch send', () => {
    const board: PrBoard = {
      rows: [row(1, { next: { kind: 'checks-fail', text: '1 check fails', yours: true } }), row(2, { next: { kind: 'new-comments', text: '1 new review comment', yours: true } }), row(3)],
      checkedAt: null,
      problem: null,
      problemText: null,
    };
    expect(yoursCount(board)).toBe(2);
    expect(yoursCount(undefined)).toBe(0);
    expect(batchCandidates(board.rows).map((r) => r.number)).toEqual([1]);
  });

  it('words the base attribution and the merge request', () => {
    expect(attribution({ onBase: 'fails', sentInTurn: null }, 'main')).toBe('Fails on main too');
    expect(attribution({ onBase: 'passes', sentInTurn: 2 }, 'main')).toBe('New in this pull request · Sent in turn 2');
    expect(attribution({ onBase: 'not-compared', sentInTurn: null }, 'main')).toBe('Not compared');
    expect(mergeRequest(row(5, { ahead: 2 }), ['a.ts'])).toContain('GitHub has 2 commits on ade/change-5');
  });
});
