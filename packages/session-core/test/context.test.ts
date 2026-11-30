import type { NewSessionEvent, SessionEvent } from '@ade/contracts';
import { describe, expect, it } from 'vitest';
import {
  applyContextWatchEvent,
  applyReport,
  availableSections,
  BRIEF_INTRO,
  briefInputFrom,
  buildBrief,
  buildReminder,
  contextChipText,
  contextFold,
  contextView,
  detectCompaction,
  emptyContextWatch,
  forecastTurns,
  percentOf,
  sizeText,
  type BriefInput,
  type ContextWatchState,
} from '../src/context.ts';
import { projectSession } from '../src/projection.ts';

let seq = 0;
type DistributiveNew = NewSessionEvent extends infer T ? (T extends unknown ? Omit<T, 'sessionId'> : never) : never;
const ev = (e: DistributiveNew): SessionEvent => ({ ...e, sessionId: 's1', seq: seq++, ts: new Date(Date.parse('2026-11-30T10:00:00Z') + seq * 1000).toISOString() }) as SessionEvent;
const usage = (used: number | null, size: number | null) => ({ inputTokens: null, outputTokens: null, costUsd: null, contextUsed: used, contextSize: size });
const started = (turnId: string, index: number) => ev({ type: 'turn.started', turnId, index });
const ended = (turnId: string, used: number | null, size: number | null = 200_000) => ev({ type: 'turn.ended', turnId, stopReason: 'end_turn', usage: usage(used, size) });
const text = (t: string, origin?: 'composer' | 'interrupt' | 'review-comment' | 'loop-redirect' | 'fresh-start') =>
  ev({ type: 'user.message', content: [{ type: 'text', text: t }], queued: false, ...(origin ? { origin } : {}) });

describe('detectCompaction', () => {
  const at = (used: number, size = 200_000) => ({ used, size });
  it('needs a fall of 30% and 20,000 tokens', () => {
    expect(detectCompaction(at(150_000), at(41_000))).toBe(true);
    expect(detectCompaction(at(100_000), at(70_000))).toBe(true); // exactly 30% and 30,000
    expect(detectCompaction(at(100_000), at(71_000))).toBe(false); // a 29% fall
    expect(detectCompaction(at(50_000), at(30_500))).toBe(false); // 39% but only 19,500 tokens
  });
  it('never calls a change of window size a compaction', () => {
    expect(detectCompaction(at(150_000, 200_000), at(40_000, 1_000_000))).toBe(false);
  });
  it('has nothing to compare with first', () => {
    expect(detectCompaction(null, at(10))).toBe(false);
  });
});

describe('percentOf', () => {
  it('clamps when the agent reports more than its window', () => {
    expect(percentOf(250_000, 200_000)).toBe(100);
    expect(percentOf(124_000, 200_000)).toBe(62);
    expect(percentOf(0, 200_000)).toBe(0);
    expect(percentOf(5, 0)).toBe(0);
  });
});

describe('applyReport (the host watch)', () => {
  const run = (state: ContextWatchState, used: number, size = 200_000, end = false) => applyReport(state, { used, size }, 80, end);
  it('measures once per 10% step within a turn and always at the turn end', () => {
    let s = applyContextWatchEvent(emptyContextWatch(), started('t1', 0));
    const kinds: string[][] = [];
    for (const used of [10_000, 12_000, 19_000, 21_000, 22_000]) {
      const out = run(s, used);
      s = out.state;
      kinds.push(out.actions.map((a) => a.kind));
    }
    expect(kinds).toEqual([['measured'], [], [], ['measured'], []]);
    expect(run(s, 22_000, 200_000, true).actions.map((a) => a.kind)).toEqual(['measured']);
  });

  it('warns once per conversation and reports a compaction', () => {
    let s = applyContextWatchEvent(emptyContextWatch(), started('t1', 0));
    const all: string[] = [];
    for (const used of [50_000, 170_000, 40_000, 175_000]) {
      const out = run(s, used);
      s = out.state;
      all.push(...out.actions.map((a) => a.kind));
    }
    expect(all.filter((k) => k === 'warned')).toHaveLength(1);
    expect(all.filter((k) => k === 'compacted')).toHaveLength(1);
    const compacted = applyReport({ ...s, last: { used: 148_000, size: 200_000 } }, { used: 41_000, size: 200_000 }, 80).actions.find((a) => a.kind === 'compacted');
    expect(compacted).toMatchObject({ before: 148_000, after: 41_000, size: 200_000, turnId: 't1' });
  });

  it('does not compare across a restart of the agent or a fresh start', () => {
    let s: ContextWatchState = { ...emptyContextWatch(), last: { used: 150_000, size: 200_000 }, warned: true };
    s = applyContextWatchEvent(s, ev({ type: 'agent.features', subagents: false }));
    expect(run(s, 10_000).actions.some((a) => a.kind === 'compacted')).toBe(false);
    s = { ...s, last: { used: 150_000, size: 200_000 } };
    s = applyContextWatchEvent(s, ev({ type: 'context.fresh_start', fromAgentSessionId: 'a', toAgentSessionId: 'b', usedBefore: 150_000, sizeBefore: 200_000, briefChars: 100, sections: [] }));
    const out = run(s, 170_000);
    expect(out.actions.map((a) => a.kind)).toEqual(['measured', 'warned']);
  });

  it('measures a change of window size even within the same step', () => {
    let s = run(applyContextWatchEvent(emptyContextWatch(), started('t1', 0)), 10_000).state;
    const out = run(s, 50_000, 1_000_000);
    expect(out.actions.map((a) => a.kind)).toEqual(['measured']);
    s = out.state;
    expect(s.last).toEqual({ used: 50_000, size: 1_000_000 });
  });
});

describe('forecastTurns', () => {
  const turns = (...used: number[]) => used.map((u) => ({ used: u, size: 200_000 }));
  it('is null with fewer than three turns', () => {
    expect(forecastTurns(turns(10_000, 30_000))).toBeNull();
  });
  it('uses the median growth of the recent turns', () => {
    // growths 20k, 20k, 50k: median 20k; 80k left -> 4 turns
    expect(forecastTurns(turns(50_000, 70_000, 90_000, 120_000))).toBe(4);
  });
  it('is null when the context is not growing or the window changed', () => {
    expect(forecastTurns(turns(50_000, 40_000, 30_000))).toBeNull();
    expect(forecastTurns([{ used: 10, size: 100 }, { used: 20, size: 100 }, { used: 30, size: 200 }])).toBeNull();
  });
});

describe('contextFold and contextView', () => {
  it('reads turn ends, compactions, dismissals and fresh starts', () => {
    const events = [
      started('t1', 0),
      ended('t1', 50_000),
      started('t2', 1),
      ev({ type: 'context.measured', turnId: 't2', used: 170_000, size: 200_000 }),
      ev({ type: 'context.warned', turnId: 't2', used: 170_000, size: 200_000, percent: 85 }),
      ended('t2', 170_000),
      started('t3', 2),
      ev({ type: 'context.compacted', turnId: 't3', before: 170_000, after: 40_000, size: 200_000 }),
      ended('t3', 40_000),
    ];
    const v = contextView(contextFold(events), 80);
    expect(v).toMatchObject({ reported: true, used: 40_000, size: 200_000, percent: 20, nearlyFull: false, freshStarts: 0 });
    expect(v.perTurn.map((t) => [t.index, t.used])).toEqual([[0, 50_000], [1, 170_000], [2, 40_000]]);
    expect(v.compactions).toHaveLength(1);
    const compactedSeq = v.compactions[0]!.seq;
    const after = contextFold([...events, ev({ type: 'context.compaction_dismissed', compactedSeq }), ev({ type: 'context.fresh_start', fromAgentSessionId: 'a', toAgentSessionId: 'b', usedBefore: 40_000, sizeBefore: 200_000, briefChars: 10, sections: [] })]);
    expect(after.compactions[0]!.dismissed).toBe(true);
    expect(contextView(after, 80)).toMatchObject({ reported: true, percent: null, perTurn: [], freshStarts: 1 });
  });

  it('says "not reported" for an agent without usage and for events stored before WA-13', () => {
    const legacy = { ...ended('t1', null), usage: { inputTokens: 1200, outputTokens: null, costUsd: 0.01 } } as unknown as SessionEvent;
    const v = contextView(contextFold([started('t1', 0), legacy]), 80);
    expect(v.reported).toBe(false);
    expect(contextChipText(v)).toBe('Context not reported');
  });

  it('words the chip', () => {
    expect(contextChipText({ reported: true, percent: 62, nearlyFull: false })).toBe('Context 62%');
    expect(contextChipText({ reported: true, percent: 84, nearlyFull: true })).toBe('Context 84% · nearly full');
    expect(sizeText(2100, 200_000)).toBe('About 2,100 tokens, 1% of the window');
  });

  it('puts the card, the notice and the divider in the timeline', () => {
    const view = projectSession([
      started('t1', 0),
      ev({ type: 'context.warned', turnId: 't1', used: 170_000, size: 200_000, percent: 85 }),
      ev({ type: 'context.compacted', turnId: 't1', before: 148_000, after: 41_000, size: 200_000 }),
      ended('t1', 41_000),
      ev({ type: 'context.fresh_start', fromAgentSessionId: 'a', toAgentSessionId: 'b', usedBefore: 168_000, sizeBefore: 200_000, briefChars: 10, sections: [] }),
      ev({ type: 'context.measured', turnId: 't2', used: 4_000, size: 200_000 }),
    ]);
    const kinds = view.items.map((i) => i.kind);
    expect(kinds).toEqual(['turn', 'notice', 'context-compacted', 'fresh-start']);
    expect(view.items[3]).toMatchObject({ before: 84, after: 2 });
    expect(view.context.used).toBe(4_000);
  });
});

describe('the brief', () => {
  const input: BriefInput = {
    firstPrompt: 'Fix the login bug.\nKeep the API stable.',
    laterPrompts: ['Also add a test', 'Use vitest'],
    corrections: [{ origin: 'reject-note', text: 'Do not touch package.json' }],
    plan: [
      { content: 'Reproduce', priority: 'high', status: 'completed' },
      { content: 'Patch', priority: 'high', status: 'in_progress' },
    ],
    changedFiles: [{ path: 'src/login.ts', additions: 12, deletions: 3, status: 'modified' }],
    failingCommand: { command: 'pnpm test', exitCode: 1, tail: 'FAIL login\n1 failed' },
    receiptItems: ['Turn 2: Says the tests pass; no test run seen'],
    fence: ['src/**'],
    lastMessage: 'I patched the handler.',
  };

  it('builds every section in a fixed order (snapshot)', () => {
    expect(buildBrief(input, ['last-message', 'first-prompt', 'later-prompts', 'corrections', 'plan', 'changed-files', 'failing-command', 'receipt', 'fence'])).toMatchInlineSnapshot(`
      "This is a fresh start of an ongoing session: ADE ended the previous agent conversation to free its context window. You are in the same worktree, which already holds everything done so far. Read the files there rather than redoing work, then carry on with the task.

      The task, in the user's words:
      > Fix the login bug.
      > Keep the API stable.

      Later messages from the user (first line each, oldest first):
      - Also add a test
      - Use vitest

      Corrections the user made (keep following them):
      - Reject note: Do not touch package.json

      The plan so far:
      - Done: Reproduce
      - In progress: Patch

      Files changed so far (read them in the worktree; they hold the work done):
      - src/login.ts (+12 -3)

      The last command that failed: \`pnpm test\`, exit code 1. Its last lines:
      > FAIL login
      > 1 failed

      Claims still to check from earlier turns:
      - Turn 2: Says the tests pass; no test run seen

      Only change files matching: \`src/**\`.

      Your last message before the fresh start:
      > I patched the handler."
    `);
  });

  it('leaves out unticked and empty sections', () => {
    const brief = buildBrief({ ...input, plan: [] }, ['first-prompt', 'plan']);
    expect(brief).toBe(`${BRIEF_INTRO}\n\nThe task, in the user's words:\n> Fix the login bug.\n> Keep the API stable.`);
    expect(availableSections({ ...input, plan: [], fence: [] })).not.toContain('plan');
  });

  it('reads its input from stored events', () => {
    const events = [
      text('Fix the login bug\n\nStanding notes from the user:\n- Use pnpm'),
      started('t1', 0),
      ev({ type: 'plan.updated', entries: [{ content: 'Patch', priority: 'high', status: 'pending' }] }),
      ev({ type: 'command.started', terminalId: 'x', command: 'pnpm test', cwd: '/w' }),
      ev({ type: 'command.exited', terminalId: 'x', exitCode: 1, signal: null, output: Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n'), truncated: false, killed: false }),
      ev({ type: 'agent.message', messageId: 'm1', text: 'Done for now.' }),
      ended('t1', 10_000),
      text('Stop editing the README', 'interrupt'),
      text('Now the docs\nsecond line', 'composer'),
      text('brief text', 'fresh-start'),
      ev({ type: 'fence.set', globs: ['src/**'] }),
    ];
    const got = briefInputFrom(events);
    expect(got.firstPrompt).toBe('Fix the login bug');
    expect(got.laterPrompts).toEqual(['Stop editing the README', 'Now the docs']);
    expect(got.corrections).toEqual([{ origin: 'interrupt', text: 'Stop editing the README' }]);
    expect(got.failingCommand?.tail.split('\n')).toHaveLength(30);
    expect(got.failingCommand?.tail.endsWith('line 39')).toBe(true);
    expect(got.lastMessage).toBe('Done for now.');
    expect(got.fence).toEqual(['src/**']);
    expect(got.plan).toHaveLength(1);
  });
});

describe('buildReminder', () => {
  it('picks only the corrections, not ordinary messages', () => {
    const events = [
      text('Build the page', 'composer'),
      text('Use the existing button component', 'review-comment'),
      text('Stop running the full test suite', 'loop-redirect'),
      text('Thanks, now add docs', 'composer'),
    ];
    const corrections = briefInputFrom(events).corrections;
    const reminder = buildReminder({ corrections, lessons: ['Write UK English'], fence: ['src/**'], receiptItems: [] });
    expect(reminder).toContain('- Use the existing button component');
    expect(reminder).toContain('- Stop running the full test suite');
    expect(reminder).not.toContain('Build the page');
    expect(reminder).not.toContain('now add docs');
    expect(reminder).toContain('My standing notes:\n- Write UK English');
    expect(reminder).toContain('`src/**`');
  });
  it('still says something with nothing to remind of', () => {
    expect(buildReminder({ corrections: [], lessons: [], fence: [], receiptItems: [] })).toContain('Re-read the task');
  });
});
