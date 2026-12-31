import { describe, expect, it } from 'vitest';
import { clipLine, findInOutput, hasWords, searchWords, splitLines, wordRanges } from '../src/command-search.ts';

describe('SM-11 the words of a search', () => {
  it('splits on spaces, keeps quoted text together and drops repeats and case', () => {
    expect(searchWords('  pnpm  Test pnpm ')).toEqual(['pnpm', 'test']);
    expect(searchWords('"cannot find" module')).toEqual(['cannot find', 'module']);
    expect(searchWords('"cannot fi')).toEqual(['cannot fi']);
    expect(searchWords('--grep="a b')).toEqual(['--grep="a', 'b']);
    expect(searchWords('"" "  "')).toEqual([]);
  });

  it('finds every word in any order, in any case', () => {
    expect(hasWords('git commit --amend', ['amend', 'git'])).toBe(true);
    expect(hasWords('git commit', ['amend', 'git'])).toBe(false);
    expect(hasWords('SMØRREBRØD', ['smørrebrød'])).toBe(true);
    expect(hasWords('anything', [])).toBe(true);
  });

  it('marks the words without overlaps', () => {
    expect(wordRanges('Test testing', ['test'])).toEqual([[0, 4], [5, 9]]);
    expect(wordRanges('abcdef', ['abcd', 'cdef'])).toEqual([[0, 6]]);
    expect(wordRanges('x', ['y'])).toEqual([]);
  });
});

describe('SM-11 finding a command by its output', () => {
  const output = 'starting\r\nError: listen EADDRINUSE 3000\r\n    at Server\r\ndone 3000\r\n';

  it('takes a word from the command and the rest from one line', () => {
    expect(findInOutput(output, 'pnpm dev', searchWords('pnpm eaddrinuse'))).toEqual({ count: 1, lines: [{ n: 2, text: 'Error: listen EADDRINUSE 3000', ranges: [[14, 24]] }] });
  });

  it('wants the words that are not in the command on the same line', () => {
    expect(findInOutput(output, 'pnpm dev', searchWords('starting done'))).toBeNull();
    expect(findInOutput(output, 'pnpm dev', searchWords('3000 error'))?.lines.map((l) => l.n)).toEqual([2]);
  });

  it('prefers lines with every word, and does not count the command as output', () => {
    expect(findInOutput('dev one\ntwo\ndev two\n', 'dev', searchWords('dev two'))?.lines.map((l) => l.n)).toEqual([3]);
    expect(findInOutput('one\n', 'dev', searchWords('dev'))).toBeNull();
    expect(findInOutput('one\n', 'dev', [])).toBeNull();
  });

  it('counts every line and returns the first ones', () => {
    const r = findInOutput('a\n'.repeat(9), 'x', ['a'], 2);
    expect([r?.count, r?.lines.map((l) => l.n)]).toEqual([9, [1, 2]]);
  });

  it('reads the last state of a line that was redrawn', () => {
    expect(splitLines('10%\r50%\r100%\nok\n')).toEqual(['100%', 'ok']);
  });

  it('cuts a long line around its match', () => {
    const text = `${'x'.repeat(1000)}needle${'y'.repeat(1000)}`;
    const c = clipLine({ n: 1, text, ranges: [[1000, 1006]] }, 100);
    expect(c.text.length).toBe(102);
    expect(c.text.slice(...c.ranges[0]!)).toBe('needle');
  });
});
