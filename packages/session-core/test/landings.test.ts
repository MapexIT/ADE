import type { BaselineProblem, TrySide } from '@ade/contracts';
import { describe, expect, it } from 'vitest';
import { attributeCheckout, compareFailures, culpritVerdict, fileState, foldLandings, landingSentence, summaryLine, tryRunVerdict, tryVerdict, type AuditLike } from '../src/landings.ts';

const row = (id: string, ts: string, action: string, detail: Record<string, unknown>, sessionId: string | null = 's1'): AuditLike => ({ id, ts, sessionId, action, detail });

describe('foldLandings', () => {
  const apply = row('a1', '2026-12-01T10:00:00Z', 'session.land.apply', {
    landingId: 'L1',
    files: ['a.txt', 'b.txt'],
    blobs: { 'a.txt': ['b0', 'b1'], 'b.txt': [null, 'n1'] },
    stats: { 'a.txt': [3, 1], 'b.txt': [5, 0] },
    from: 'f',
    to: 't',
    how: 'clean',
    checkoutHead: 'h',
    checkoutBranch: 'main',
    title: 'Fix login',
    identity: { shape: 'star', fill: 'solid', name: 'Kestrel' },
    agent: 'fake',
    unreviewed: ['a.txt'],
    receiptWarnings: ['x', 'y'],
    sensitive: [],
    staleReads: ['z'],
  });

  it('reads an apply landing with its blobs, stats and what it carried', () => {
    const [l] = foldLandings([apply]);
    expect(l).toMatchObject({ id: 'L1', kind: 'apply', title: 'Fix login', how: 'clean', checkoutBranch: 'main', agentId: 'fake' });
    expect(l!.blobs!['b.txt']).toEqual([null, 'n1']);
    expect(l!.stats['a.txt']).toEqual([3, 1]);
    expect(l!.carried).toEqual({ unreviewed: 1, receipts: 2, sensitive: 0, staleReads: 1 });
    expect(l!.identity?.name).toBe('Kestrel');
  });

  it('attaches take back and land again, settles and expires, newest landing first', () => {
    const list = foldLandings([
      row('x3', '2026-12-01T12:00:00Z', 'landing.landed-again', { landingId: 'L1', files: [{ path: 'a.txt', how: 'clean' }] }),
      apply,
      row('x2', '2026-12-01T11:00:00Z', 'landing.taken-back', { landingId: 'L1', files: [{ path: 'a.txt', how: 'clean' }, { path: 'b.txt', how: 'failed' }] }),
      row('c1', '2026-12-01T13:00:00Z', 'session.land.commit', { landingId: 'L2', files: ['c.txt'], commit: 'abc', branch: 'ade/x' }, 's2'),
      row('x4', '2026-12-01T14:00:00Z', 'landing.committed', { landingId: 'L1', files: { 'a.txt': 'c0ffee' } }),
      row('x5', '2026-12-01T15:00:00Z', 'landing.settled', { landingId: 'L1' }),
      row('x6', '2026-12-01T16:00:00Z', 'landing.expired', { landingId: 'L1' }),
      row('x7', '2026-12-01T16:00:00Z', 'landing.taken-back', { landingId: 'nope', files: [] }),
    ]);
    expect(list.map((l) => l.id)).toEqual(['L2', 'L1']);
    const l1 = list[1]!;
    expect(l1.history.map((h) => h.action)).toEqual(['taken-back', 'landed-again']);
    expect(l1.history[0]!.files[1]).toEqual({ path: 'b.txt', how: 'failed' });
    expect(l1.committed).toEqual({ 'a.txt': 'c0ffee' });
    expect(l1.settledAt).toBe('2026-12-01T15:00:00Z');
    expect(l1.expired).toBe(true);
    expect(list[0]).toMatchObject({ kind: 'commit', commit: 'abc', branch: 'ade/x', sessionId: 's2' });
  });

  it('lists a landing from before Landings as legacy, keyed by its audit id, and keeps keep and merged rows', () => {
    const list = foldLandings([
      row('old', '2026-11-01T10:00:00Z', 'session.land.apply', { files: ['a.txt'], how: 'clean' }),
      row('k', '2026-11-02T10:00:00Z', 'session.land.keep', { files: ['k.txt'], reverted: [] }),
      row('m', '2026-11-03T10:00:00Z', 'session.land.merged', { files: [], pullRequest: 'https://github.com/o/r/pull/7', branch: 'ade/m' }),
      row('n', '2026-11-04T10:00:00Z', 'session.land.other', {}),
      row('d', '2026-11-04T10:00:00Z', 'session.discarded', {}),
    ]);
    expect(list.map((l) => [l.id, l.kind])).toEqual([
      ['m', 'merged'],
      ['k', 'keep'],
      ['old', 'legacy'],
    ]);
    expect(list[0]!.pullRequestUrl).toContain('/pull/7');
  });
});

describe('fileState', () => {
  it('reads every state from the blobs', () => {
    expect(fileState({ before: 'b', after: 'a', working: 'a', head: 'b' })).toBe('as-landed');
    expect(fileState({ before: 'b', after: 'a', working: 'a', head: 'a' })).toBe('committed');
    expect(fileState({ before: 'b', after: 'a', working: 'x', head: 'a' })).toBe('committed');
    expect(fileState({ before: 'b', after: 'a', working: 'b', head: 'b' })).toBe('taken-back');
    expect(fileState({ before: null, after: 'a', working: null, head: null })).toBe('taken-back');
    expect(fileState({ before: 'b', after: 'a', working: null, head: 'b' })).toBe('gone');
    expect(fileState({ before: 'b', after: 'a', working: 'x', head: 'b' })).toBe('changed-since');
  });

  it('treats a deleted file as landed while it is still absent', () => {
    expect(fileState({ before: 'b', after: null, working: null, head: 'b' })).toBe('as-landed');
    expect(fileState({ before: 'b', after: null, working: null, head: null })).toBe('committed');
    expect(fileState({ before: 'b', after: null, working: 'b', head: 'b' })).toBe('taken-back');
  });
});

describe('landingSentence', () => {
  const f = (state: 'as-landed' | 'changed-since' | 'committed' | 'taken-back' | 'gone', commit: string | null = null) => ({ state, commit });
  it('says what the files add up to', () => {
    expect(landingSentence('apply', [f('as-landed'), f('as-landed')]).sentence).toBe('In your checkout, not committed');
    expect(landingSentence('apply', [f('committed', 'a1b2c3d4'), f('committed', 'a1b2c3d4')]).sentence).toBe('Committed in a1b2c3d');
    expect(landingSentence('apply', [f('committed', 'a'), f('committed', 'b')]).sentence).toBe('Committed');
    expect(landingSentence('apply', [f('committed'), f('committed'), f('committed'), f('committed'), f('as-landed'), f('as-landed')])).toEqual({ state: 'partly-committed', sentence: 'Partly committed (4 of 6 files)' });
    expect(landingSentence('apply', [f('changed-since'), f('gone'), f('as-landed'), f('as-landed'), f('as-landed'), f('committed')])).toEqual({ state: 'changed-since', sentence: 'Changed since it landed (2 of 6 files)' });
    expect(landingSentence('apply', [f('taken-back'), f('taken-back')]).state).toBe('taken-back');
    expect(landingSentence('apply', [f('taken-back'), f('as-landed')]).sentence).toBe('Partly taken back (1 of 2 files)');
  });

  it('names the kinds that have no file states', () => {
    expect(landingSentence('commit', [], { branch: 'ade/fix', pullRequest: 12 }).sentence).toBe('On its own branch, ade/fix (pull request #12)');
    expect(landingSentence('merged', [], { pullRequest: 3 }).sentence).toBe('Merged on GitHub (pull request #3)');
    expect(landingSentence('keep', []).state).toBe('kept');
    expect(landingSentence('legacy', []).state).toBe('legacy');
  });
});

describe('attributeCheckout', () => {
  it('counts a file in two landings once and names the other landing on it', () => {
    const { summary, alsoIn } = attributeCheckout(
      ['a.txt', 'b.txt', 'c.txt', 'mine.txt', 'a.txt'],
      [
        { id: 'L1', files: [{ path: 'a.txt', state: 'as-landed' }, { path: 'b.txt', state: 'changed-since' }] },
        { id: 'L2', files: [{ path: 'a.txt', state: 'changed-since' }, { path: 'c.txt', state: 'taken-back' }] },
      ],
    );
    expect(summary).toEqual({ changed: 4, asLanded: 1, changedSince: 1, fromNoSession: 2 });
    expect(alsoIn.get('L1')?.get('a.txt')).toEqual(['L2']);
    expect(alsoIn.get('L2')?.get('a.txt')).toEqual(['L1']);
    expect(alsoIn.get('L1')?.has('b.txt')).toBe(false);
    expect(summaryLine(summary)).toBe('4 changed files in your checkout: 1 as landed, 1 changed since, 2 from no session.');
    expect(summaryLine({ changed: 0, asLanded: 0, changedSince: 0, fromNoSession: 0 })).toBe('Your checkout has no changed files.');
  });
});

describe('Try without', () => {
  const p = (fingerprint: string): BaselineProblem => ({ fingerprint, text: fingerprint, path: 'src/a.ts', line: 1 });
  const side = (exitCode: number | null, ...fps: string[]): TrySide => ({ exitCode, problems: fps.map(p), cut: false });

  it('follows each failure by name: gone, still there, new', () => {
    expect(compareFailures([p('x'), p('y'), p('y')], [p('y'), p('z')]).map((r) => `${r.name}:${r.verdict}`)).toEqual(['x:gone', 'y:still', 'y:gone', 'z:new']);
  });

  it('gives each check a verdict in words, by exit code when nothing is recognised', () => {
    expect(tryVerdict('typecheck', 'c', side(1, 'x'), side(0), 'this landing').verdict).toBe('typecheck fails because of this landing');
    expect(tryVerdict('test', 'c', side(1), side(1), 'this landing').verdict).toBe('test fails with and without this landing');
    expect(tryVerdict('test', 'c', side(1, 'x', 'y'), side(1, 'y'), 'this landing').verdict).toBe('1 of 2 test failures go away without this landing');
    expect(tryVerdict('test', 'c', side(0), side(0), 'it').verdict).toBe('test passes with and without it');
    expect(tryVerdict('test', 'c', side(0), side(2, 'n'), 'it').verdict).toBe('test fails only without it');
    expect(tryVerdict('test', 'c', side(1), null, 'it').verdict).toBe('test did not run without it');
  });

  it('names a culprit landing and sums up a run', () => {
    const withSides = [side(1, 'x', 'y'), side(1)];
    const gone = [tryVerdict('a', 'a', withSides[0]!, side(0), 'it'), tryVerdict('b', 'b', withSides[1]!, side(0), 'it')];
    expect(culpritVerdict(withSides, gone)).toBe('Passes without it');
    const none = [tryVerdict('a', 'a', withSides[0]!, side(1, 'x', 'y'), 'it'), tryVerdict('b', 'b', withSides[1]!, side(1), 'it')];
    expect(culpritVerdict(withSides, none)).toBe('Fails without it too');
    const some = [tryVerdict('a', 'a', withSides[0]!, side(1, 'y'), 'it'), tryVerdict('b', 'b', withSides[1]!, side(1), 'it')];
    expect(culpritVerdict(withSides, some)).toBe('1 of 3 failures go away without it');
    expect(culpritVerdict([side(0)], [tryVerdict('a', 'a', side(0), side(0), 'it')])).toBe('Nothing fails with it, so there is nothing to explain');
    expect(tryRunVerdict(gone, 1)).toContain('a fails because of it');
    expect(tryRunVerdict(none, 1)).toBe('No single landing explains it. Tick two and try again.');
    expect(tryRunVerdict([tryVerdict('a', 'a', side(0), side(0), 'it')], 1)).toBe('Every check passes with and without it');
  });
});
