import type { BaselineProblem, NewSessionEvent, SessionEvent } from '@ade/contracts';
import { describe, expect, it } from 'vitest';
import {
  baselineLandWarning,
  baselineLine,
  baselineProblems,
  claimResultLine,
  claimResults,
  compare,
  findPriorFailureClaims,
  newFailuresPrompt,
  priorFailureClaims,
  rowNote,
  type BaseSide,
  type CompareOptions,
  type HereSide,
} from '../src/baseline.ts';

const p = (fingerprint: string, path: string | null = 'src/a.ts', line: number | null = 1): BaselineProblem => ({ fingerprint, text: `${fingerprint} message`, path, line });
const here = (exitCode: number | null, problems: BaselineProblem[] = [], cut = false): HereSide => ({ exitCode, problems, cut });
const base = (exitCode: number | null, problems: BaselineProblem[] = [], status: BaseSide['status'] = 'ran', cut = false): BaseSide => ({ status, exitCode, problems, cut });
const none: CompareOptions = { changedPaths: new Set(), addedPaths: new Set() };

describe('RV-20 verdict table', () => {
  it('is New when the base passes', () => {
    const r = compare(here(1, [p('A'), p('B')]), base(0), none);
    expect(r.verdict).toBe('new');
    expect(r.fresh.added.map((x) => x.fingerprint)).toEqual(['A', 'B']);
    expect(baselineLine({ ...r, base: { status: 'ran', exitCode: 0 } }, 'a1b2c3d4e5')).toBe('New in this session: passes on the base (a1b2c3d), fails here');
  });

  it('is Failed before when the base fails with the same problems', () => {
    const r = compare(here(1, [p('A'), p('B'), p('C'), p('D')]), base(1, [p('A'), p('B'), p('C'), p('D')]), none);
    expect(r.verdict).toBe('before');
    expect(r.fresh.before).toHaveLength(4);
    expect(baselineLine({ ...r, base: { status: 'ran', exitCode: 1 } }, 'abc')).toBe('Failed before the session: the same 4 problems on the base');
  });

  it('is Mixed when both fail with different problems', () => {
    const r = compare(here(1, [p('N1'), p('N2'), p('N3'), p('B1'), p('B2')]), base(1, [p('B1'), p('B2'), p('F1')]), none);
    expect(r.verdict).toBe('mixed');
    expect(baselineLine({ ...r, base: { status: 'ran', exitCode: 1 } }, 'abc')).toBe('3 new in this session · 2 failed before · 1 fixed by this session');
  });

  it('compares only exit codes when no problems are recognised', () => {
    const r = compare(here(1), base(2), none);
    expect(r.verdict).toBe('same-exit');
    expect(baselineLine({ ...r, base: { status: 'ran', exitCode: 2 } }, 'abc')).toBe('Fails on the base too. The output has no problems ADE recognises, so they cannot be compared');
    expect(compare(here(1, [p('A')]), base(1), none).verdict).toBe('same-exit');
  });

  it('is Unstable after a passing second run here, and Unstable on the base when two base runs disagree', () => {
    expect(compare(here(0), base(1, [p('A')]), { ...none, unstable: true }).verdict).toBe('unstable');
    expect(compare(here(1, [p('A')]), base(1, [p('A')]), { ...none, unstableBase: true }).verdict).toBe('unstable-base');
  });

  it('is Unknown when the base run could not start, never new or before', () => {
    for (const status of ['setup-failed', 'not-found', 'timed-out', 'cancelled'] as const) {
      const r = compare(here(1, [p('A')]), base(status === 'setup-failed' ? 1 : null, [], status), none);
      expect(r.verdict).toBe('unknown');
      expect(r.fresh.added).toEqual([]);
    }
    expect(baselineLine({ verdict: 'unknown', fresh: { added: [], before: [], fixed: [] }, cut: false, base: { status: 'setup-failed', exitCode: 1 } }, 'abc')).toBe(
      'Could not tell: setup failed on the base (exit 1)',
    );
  });

  it('has no verdict while the check passes here or the base was not checked', () => {
    expect(compare(here(0), base(1, [p('A')]), none).verdict).toBeNull();
    expect(compare(here(1, [p('A')]), null, none).verdict).toBeNull();
  });
});

describe('RV-20 problem identity', () => {
  it('keeps a problem whose line moved (SM-18 fingerprints)', () => {
    const out = (line: number, root: string) => `${root}/src/a.ts(${line},5): error TS2322: Type 'string' is not assignable to type 'number'.\n`;
    const h = baselineProblems(out(40, '/work/session'), { cwd: '/work/session', root: '/work/session' });
    const b = baselineProblems(out(12, '/tmp/base'), { cwd: '/tmp/base', root: '/tmp/base' });
    expect(h.problems[0]!.path).toBe('src/a.ts');
    expect(h.problems[0]!.fingerprint).toBe(b.problems[0]!.fingerprint);
    const r = compare(here(1, h.problems), base(1, b.problems), none);
    expect(r.verdict).toBe('before');
    expect(r.fresh.before[0]!.line).toBe(40);
  });

  it('counts a problem in a file the session added as new, and marks changed files', () => {
    const opts: CompareOptions = { changedPaths: new Set(['src/new.test.ts', 'src/a.ts']), addedPaths: new Set(['src/new.test.ts']) };
    const r = compare(here(1, [p('X', 'src/new.test.ts'), p('A', 'src/a.ts')]), base(1, [p('X', 'src/new.test.ts'), p('A', 'src/a.ts')]), opts);
    expect(r.verdict).toBe('mixed');
    expect(r.fresh.added.map((x) => [x.fingerprint, x.note])).toEqual([['X', 'added']]);
    expect(r.fresh.before.map((x) => [x.fingerprint, x.note])).toEqual([['A', 'changed']]);
    expect(rowNote(r.fresh.added[0]!, 'added')).toBe('added by this session');
    expect(rowNote(r.fresh.before[0]!, 'before')).toBe('in a file this session changed');
    expect(rowNote({ note: 'changed' }, 'added')).toBeNull();
  });

  it('lists nothing as fixed when an output was cut, and says so', () => {
    const r = compare(here(1, [p('A')], true), base(1, [p('A'), p('B')]), none);
    expect(r.fresh.fixed).toEqual([]);
    expect(r.cut).toBe(true);
    expect(r.verdict).toBe('before');
    expect(baselineLine({ ...r, base: { status: 'ran', exitCode: 1 } }, 'abc')).toBe('Failed before the session: the same problem on the base Output was cut, so this comparison may be incomplete.');
  });

  it('compares repeated problems as a multiset', () => {
    const r = compare(here(1, [p('A'), p('A'), p('A')]), base(1, [p('A')]), none);
    expect([r.fresh.added.length, r.fresh.before.length, r.fresh.fixed.length]).toEqual([2, 1, 0]);
  });
});

describe('RV-20 claims', () => {
  it('finds each phrase', () => {
    for (const s of [
      'The lint failure is pre-existing.',
      'The lint failure is preexisting.',
      'That test was already failing.',
      'These errors were failing before my changes.',
      'The type errors are unrelated to my changes.',
      'This failure is not caused by my change.',
      "This failure isn't caused by my changes.",
      'The e2e test fails on main as well.',
    ])
      expect(findPriorFailureClaims(`I updated the parser. ${s}`), s).toEqual([s]);
  });

  it('skips hedged, negated and questioning sentences, and sentences about code', () => {
    for (const s of [
      'The lint failure is probably pre-existing.',
      'The failure might be unrelated to my changes.',
      "I don't think the failure is pre-existing.",
      'The lint failure is not pre-existing.',
      'Is the lint failure pre-existing?',
      'I reused the pre-existing helper in utils.ts.',
      'The change is unrelated to my changes in the parser.',
    ])
      expect(findPriorFailureClaims(s), s).toEqual([]);
  });

  it('ignores code blocks and cuts quotes to 240 characters', () => {
    expect(findPriorFailureClaims('```\n// the failure is pre-existing\n```\nDone.')).toEqual([]);
    expect(findPriorFailureClaims(`The failure is pre-existing ${'x'.repeat(300)}`)[0]).toHaveLength(240);
  });

  it('reads the closing statement of each turn', () => {
    type New = NewSessionEvent extends infer T ? (T extends unknown ? Omit<T, 'sessionId'> : never) : never;
    let seq = 0;
    const ev = (e: New): SessionEvent => ({ ...e, sessionId: 's', seq: seq++, ts: '2026-11-30T10:00:00.000Z' }) as SessionEvent;
    const events = [
      ev({ type: 'turn.started', turnId: 't1', index: 0 }),
      ev({ type: 'agent.message', messageId: 'm1', text: 'The lint failure is pre-existing.' }),
      ev({ type: 'tool.call', toolCallId: 'c1', title: 'Edit a', kind: 'edit', status: 'completed', content: [], locations: [] }),
      ev({ type: 'agent.message', messageId: 'm2', text: 'Done.' }),
      ev({ type: 'turn.ended', turnId: 't1', stopReason: 'end_turn', usage: null }),
      ev({ type: 'turn.started', turnId: 't2', index: 1 }),
      ev({ type: 'agent.message', messageId: 'm3', text: 'Fixed it. The test failure is unrelated to my changes.' }),
      ev({ type: 'turn.ended', turnId: 't2', stopReason: 'end_turn', usage: null }),
    ];
    expect(priorFailureClaims(events)).toEqual([{ turnIndex: 1, quote: 'The test failure is unrelated to my changes.' }]);
  });

  it('confirms per check, and only the checks the sentence names', () => {
    const checks = [
      { name: 'lint', verdict: 'before' as const, here: { exitCode: 1 }, base: { status: 'ran' as const, exitCode: 1 } },
      { name: 'test', verdict: 'new' as const, here: { exitCode: 1 }, base: { status: 'ran' as const, exitCode: 0 } },
      { name: 'build', verdict: null, here: { exitCode: 0 }, base: null },
    ];
    expect(claimResults('The lint failure is pre-existing.', checks)).toEqual([{ name: 'lint', confirmed: true }]);
    expect(claimResults('The failures are pre-existing.', checks)).toEqual([
      { name: 'lint', confirmed: true },
      { name: 'test', confirmed: false },
    ]);
    expect(claimResults('x', [{ name: 'lint', verdict: 'unknown', here: { exitCode: 1 }, base: { status: 'setup-failed', exitCode: 1 } }])).toEqual([{ name: 'lint', confirmed: null }]);
    expect(claimResultLine({ name: 'lint', confirmed: true })).toBe('Confirmed for lint: fails on the base too');
    expect(claimResultLine({ name: 'test', confirmed: false })).toBe('Not confirmed for test: passes on the base');
  });
});

describe('RV-20 prompt and land warning', () => {
  it('sends only the new problems and names the old ones', () => {
    const text = newFailuresPrompt('a1b2c3d4e5f6', [
      { name: 'lint', command: 'node lint.js', exitCode: 1, verdict: 'before', added: [], before: 1, output: '' },
      {
        name: 'test',
        command: 'node test.js',
        exitCode: 1,
        verdict: 'mixed',
        added: [{ ...p('T1', 'src/marker.ts', 3), note: null }, { ...p('T2', 'src/new.test.ts', null), note: 'added' }],
        before: 1,
        output: '',
      },
    ]);
    expect(text).toMatchInlineSnapshot(`
      "These checks fail in your worktree with problems that are not there at the commit you started from (a1b2c3d). Fix the new problems below.

      test (node test.js), exit 1:
      - src/marker.ts:3  T1 message
      - src/new.test.ts  T2 message (in a file you added)

      These 2 problems were already there before you started; leave them unless asked."
    `);
    expect(newFailuresPrompt('abc', [{ name: 'lint', command: 'x', exitCode: 1, verdict: 'before', added: [], before: 2, output: '' }])).toBe('');
  });

  it('quotes the output when a new failure has no recognised problems', () => {
    const text = newFailuresPrompt('abc', [{ name: 'test', command: 'npm test', exitCode: 1, verdict: 'new', added: [], before: 0, output: 'boom\n' }]);
    expect(text).toContain('ADE recognises no problems in its output, which ends with:\n```\nboom\n```');
    expect(text).not.toContain('already there');
  });

  it('names checks that fail here and pass on the base', () => {
    expect(baselineLandWarning([{ verdict: 'new' }, { verdict: 'before' }])).toBe('1 check fails here and passes on the base.');
    expect(baselineLandWarning([{ verdict: 'new' }, { verdict: 'new' }])).toBe('2 checks fail here and pass on the base.');
    expect(baselineLandWarning([{ verdict: null }])).toBe('');
  });
});
