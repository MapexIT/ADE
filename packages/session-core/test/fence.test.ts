import { FenceGlob, FenceInputs, type DistributiveOmit, type NewSessionEvent, type SessionEvent } from '@ade/contracts';
import { describe, expect, it } from 'vitest';
import {
  fenceFrom,
  fenceLabel,
  fenceMessage,
  fencePath,
  fencesOverlap,
  globToRegExp,
  inFence,
  nameList,
  openCrossings,
  outside,
  suggestFence,
} from '../src/fence.ts';
import { projectSession } from '../src/projection.ts';

let seq = 0;
const ev = (e: DistributiveOmit<NewSessionEvent, 'sessionId'>): SessionEvent => ({ ...e, sessionId: 's1', seq: seq++, ts: '2026-11-29T10:00:00Z' }) as SessionEvent;

describe('CN-10 fence patterns', () => {
  it('keeps * and ? inside one folder and lets ** cross folders', () => {
    expect(inFence('src/a.ts', ['src/*.ts'], false)).toBe(true);
    expect(inFence('src/deep/a.ts', ['src/*.ts'], false)).toBe(false);
    expect(inFence('src/deep/a.ts', ['src/**/*.ts'], false)).toBe(true);
    expect(inFence('src/a.ts', ['src/**/*.ts'], false)).toBe(true);
    expect(inFence('packages/git/src/x.ts', ['packages/git/**'], false)).toBe(true);
    expect(inFence('packages/gitx/a.ts', ['packages/git/**'], false)).toBe(false);
    expect(inFence('a1.txt', ['a?.txt'], false)).toBe(true);
    expect(inFence('a/1.txt', ['a?1.txt'], false)).toBe(false);
    expect(inFence('README.md', ['**/*.md'], false)).toBe(true);
    expect(inFence('docs/x/README.md', ['**/*.md'], false)).toBe(true);
  });

  it('treats a bare folder as the folder and every file in it', () => {
    expect(inFence('docs/guide.md', ['docs'], false)).toBe(true);
    expect(inFence('docs/a/b/c.md', ['docs/'], false)).toBe(true);
    expect(inFence('docsx/a.md', ['docs'], false)).toBe(false);
    expect(inFence('packages/git/src/x.ts', ['packages/*'], false)).toBe(true);
  });

  it('takes other characters literally', () => {
    expect(inFence('a+b/c.ts', ['a+b/*.ts'], false)).toBe(true);
    expect(inFence('aab/c.ts', ['a+b/*.ts'], false)).toBe(false);
    expect(inFence('file.ts', ['file.ts'], false)).toBe(true);
    expect(inFence('fileXts', ['file.ts'], false)).toBe(false);
    expect(globToRegExp('(x)', false).test('(x)')).toBe(true);
  });

  it('answers at once for a pattern with many wildcards that does not match', () => {
    const started = Date.now();
    expect(inFence('a'.repeat(300), ['**a**a**a**a**a**b'], false)).toBe(false);
    expect(inFence('a'.repeat(300), ['a*a*a*a*a*a*a*b'], false)).toBe(false);
    expect(inFence(`${'x/'.repeat(150)}z`, ['**/x/**/x/**/x/**/x/**/y'], false)).toBe(false);
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it('matches patterns with several wildcards as the regular expression would', () => {
    // The pattern language as a regular expression (exponential on some inputs, fine on these).
    const reference = (g: string, ci: boolean) => {
      let re = '';
      for (let i = 0; i < g.length; ) {
        const [part, used] = g.startsWith('**/', i)
          ? ['(?:.*/)?', 3]
          : g.startsWith('**', i)
            ? ['.*', 2]
            : g[i] === '*'
              ? ['[^/]*', 1]
              : g[i] === '?'
                ? ['[^/]', 1]
                : [g[i]!.replace(/[.+^${}()|[\]\\]/g, '\\$&'), 1];
        re += part;
        i += used;
      }
      return new RegExp(`^${re}(?:/.*)?$`, ci ? 'is' : 's');
    };
    const globs = ['src/**/*.ts', '**/*.md', 'packages/*/src/**', '*/*', 'a*b*c', '**/test/**', 'a/**/b/**/c', '*.{ts}', 'x?y*/**', '**'];
    const paths = ['src/a.ts', 'src/deep/a.ts', 'src/a.tsx', 'README.md', 'docs/x/README.MD', 'packages/git/src/x.ts', 'packages/git/lib/x.ts', 'a/b', 'a/b/c', 'axbxc', 'ab/c', 'test', 'x/test/y', 'a/b/c/d', 'a/x/b/y/c', 'a/c', '*.{ts}', 'xzy1/q', 'x/y', ''];
    for (const g of globs) for (const p of paths) for (const ci of [false, true]) expect(inFence(p, [g], ci), `${g} ${p} ${ci}`).toBe(reference(g, ci).test(p));
  });

  it('matches a file whose name holds a line break (allowed on Linux)', () => {
    expect(inFence('docs/a\nb.md', ['docs'], false)).toBe(true);
    expect(inFence('docs/a\nb.md', ['docs/**'], false)).toBe(true);
    expect(inFence('src/a\nb.md', ['docs'], false)).toBe(false);
  });

  it('ignores case only when asked to (Windows)', () => {
    expect(inFence('SRC/App.ts', ['src/**'], true)).toBe(true);
    expect(inFence('SRC/App.ts', ['src/**'], false)).toBe(false);
  });

  it('normalises Windows separators and a leading ./ in paths', () => {
    expect(fencePath('.\\src\\db.ts')).toBe('src/db.ts');
    expect(inFence('src\\db.ts', ['src/*.ts'], true)).toBe(true);
    expect(outside(['src\\db.ts', 'b\\two.txt', 'b/two.txt'], ['src/**'], true)).toEqual(['b/two.txt']);
  });

  it('has nothing outside when there is no fence', () => {
    expect(inFence('anything.txt', [], false)).toBe(true);
    expect(outside(['a', 'b'], [], false)).toEqual([]);
  });

  it('rejects backslashes, absolute patterns and .. in the schema', () => {
    expect(FenceGlob.safeParse('packages/git/**').success).toBe(true);
    expect(FenceGlob.safeParse('packages\\git').error?.issues[0]?.message).toBe('use / between folders');
    expect(FenceGlob.safeParse('/etc/**').success).toBe(false);
    expect(FenceGlob.safeParse('C:/work/**').success).toBe(false);
    expect(FenceGlob.safeParse('src/../../x').success).toBe(false);
    expect(FenceGlob.safeParse('x'.repeat(201)).success).toBe(false);
    expect(FenceInputs.set.safeParse({ sessionId: 's', globs: Array.from({ length: 21 }, (_, i) => `a${i}`) }).success).toBe(false);
    expect(FenceInputs.set.parse({ sessionId: 's', globs: ['  a/**  '] })).toEqual({ sessionId: 's', globs: ['a/**'], tellAgent: false });
  });
});

describe('CN-10 fence state', () => {
  it('folds set, cross, restore, widen and remove', () => {
    const events = [
      ev({ type: 'fence.set', globs: ['a/**'] }),
      ev({ type: 'fence.crossed', turnId: 't1', turnIndex: 1, source: 'reported', paths: ['b/two.txt'], more: 0 }),
      ev({ type: 'fence.crossed', turnId: 't1', turnIndex: 1, source: 'git', paths: ['c/three.txt', 'b/two.txt'], more: 0 }),
    ];
    let state = fenceFrom(events);
    expect(state.globs).toEqual(['a/**']);
    expect(state.crossings).toEqual([
      { turnId: 't1', turnIndex: 1, source: 'reported', path: 'b/two.txt' },
      { turnId: 't1', turnIndex: 1, source: 'git', path: 'c/three.txt' },
    ]);
    expect(openCrossings(state, false).map((c) => c.path)).toEqual(['b/two.txt', 'c/three.txt']);

    events.push(ev({ type: 'fence.restored', turnId: 't1', paths: ['b/two.txt'] }));
    state = fenceFrom(events);
    expect(state.restored).toEqual({ t1: ['b/two.txt'] });
    expect(openCrossings(state, false).map((c) => c.path)).toEqual(['c/three.txt']);

    events.push(ev({ type: 'fence.set', globs: ['a/**', 'c/three.txt'] }));
    expect(openCrossings(fenceFrom(events), false)).toEqual([]);

    events.push(ev({ type: 'fence.set', globs: [] }));
    state = fenceFrom(events);
    expect(state.globs).toEqual([]);
    expect(openCrossings(state, false)).toEqual([]);
  });

  it('projects one timeline card per turn with both detectors and what was put back', () => {
    seq = 0;
    const view = projectSession([
      ev({ type: 'turn.started', turnId: 't1', index: 1 }),
      ev({ type: 'fence.crossed', turnId: 't1', turnIndex: 1, source: 'reported', paths: ['b/two.txt'], more: 0 }),
      ev({ type: 'turn.ended', turnId: 't1', stopReason: 'end_turn', usage: null }),
      ev({ type: 'fence.crossed', turnId: 't1', turnIndex: 1, source: 'git', paths: ['c/three.txt'], more: 2 }),
      ev({ type: 'fence.restored', turnId: 't1', paths: ['b/two.txt', 'c/three.txt'] }),
      ev({ type: 'fence.set', globs: ['a/**'] }),
    ]);
    const cards = view.items.filter((i) => i.kind === 'fence');
    expect(cards).toEqual([
      {
        kind: 'fence',
        key: 'fence:t1',
        turnId: 't1',
        turnIndex: 1,
        paths: [
          { path: 'b/two.txt', source: 'reported' },
          { path: 'c/three.txt', source: 'git' },
        ],
        more: 2,
        restored: ['b/two.txt', 'c/three.txt'],
      },
    ]);
  });
});

describe('CN-10 suggestions, overlaps and wording', () => {
  it('suggests the folders named in the prompt and of changed files', () => {
    expect(suggestFence('Fix the bug in packages/git/src/x.ts and update docs/guide.md', [])).toEqual(['packages/git/src/**', 'docs/**']);
    expect(suggestFence('Look at https://example.com/a/b.html and /etc/passwd and ../up/x.ts', [])).toEqual([]);
    expect(suggestFence('', ['src/a/b.ts', 'src/a/c/d.ts', 'package.json'])).toEqual(['src/a/**', 'package.json']);
    expect(suggestFence('Work in packages/git', ['packages/git/src/repo.ts'])).toEqual(['packages/git/**']);
  });

  it('finds overlaps by pattern and by the other session’s changed files', () => {
    expect(fencesOverlap(['packages/git/**'], ['packages/**'], [], false)).toEqual(['packages/**']);
    expect(fencesOverlap(['packages/git/**'], ['packages/ui/**'], [], false)).toEqual([]);
    expect(fencesOverlap(['docs'], ['docs/*.md'], [], false)).toEqual(['docs/*.md']);
    expect(fencesOverlap(['docs/a.md'], ['docs/*.txt'], [], false)).toEqual([]);
    expect(fencesOverlap(['docs/a.md'], ['docs/*.md'], [], false)).toEqual(['docs/*.md']);
    expect(fencesOverlap(['src/**'], [], ['src/db.ts', 'README.md'], false)).toEqual(['src/db.ts']);
    expect(fencesOverlap(['src/**'], [], ['SRC/db.ts'], true)).toEqual(['SRC/db.ts']);
    expect(fencesOverlap([], ['src/**'], ['src/db.ts'], false)).toEqual([]);
  });

  it('words the message, the label and lists', () => {
    expect(fenceMessage(['a/**', 'docs/*.md'])).toBe('Change only files matching: a/**, docs/*.md. Ask before changing anything else.');
    expect(fenceMessage(['a/**'], ['b/two.txt'])).toBe(
      "These files are outside this session's fence: b/two.txt. Leave them as they were unless I agree. Change only files matching: a/**. Ask before changing anything else.",
    );
    expect(fenceLabel(0, 0)).toBe('No fence');
    expect(fenceLabel(1, 0)).toBe('Fence: 1 path');
    expect(fenceLabel(2, 3)).toBe('Fence: 2 paths, 3 files outside');
    expect(nameList(['src/db.ts', 'package.json', 'x', 'y'], 2)).toBe('src/db.ts, package.json and 2 more');
    expect(nameList(['a', 'b'])).toBe('a and b');
    expect(nameList(['a'], 3, 1)).toBe('a and 1 more');
  });
});
