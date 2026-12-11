import { describe, expect, it } from 'vitest';
import {
  addedLines,
  coberturaParser,
  detectFormat,
  fromRanges,
  goParser,
  hitsByPath,
  istanbulParser,
  lcovParser,
  mapReportPath,
  measure,
  oldTestPlan,
  onlyNewTests,
  parseReport,
  rangesText,
  reportExtensions,
  toRanges,
  turnSplit,
  type ParsedReport,
} from '../src/coverage.ts';

const lines = (r: ParsedReport, i = 0) => Object.fromEntries(r.files[i]!.lines);

describe('lcov parser', () => {
  it('reads SF and DA records, with and without checksums, and CRLF', () => {
    const r = lcovParser.parse('TN:\r\nSF:src/a.js\r\nFN:1,f\r\nDA:1,3\r\nDA:2,0,abc\r\nend_of_record\r\nSF:src/b.js\nDA:5,1\nend_of_record\n');
    expect(r.files.map((f) => f.path)).toEqual(['src/a.js', 'src/b.js']);
    expect(lines(r)).toEqual({ 1: 3, 2: 0 });
    expect(lines(r, 1)).toEqual({ 5: 1 });
  });

  it('merges two records for one file by taking the most hits', () => {
    const r = lcovParser.parse('SF:a.js\nDA:1,0\nDA:2,1\nend_of_record\nSF:a.js\nDA:1,2\nDA:2,0\nend_of_record\n');
    expect(r.files).toHaveLength(1);
    expect(lines(r)).toEqual({ 1: 2, 2: 1 });
  });

  it('keeps Windows paths as written and ignores DA outside a record', () => {
    const r = lcovParser.parse('DA:1,1\nSF:C:\\work\\repo\\src\\a.js\nDA:4,0\nend_of_record\n');
    expect(r.files[0]!.path).toBe('C:\\work\\repo\\src\\a.js');
    expect(lines(r)).toEqual({ 4: 0 });
  });

  it('rejects text without SF lines', () => {
    expect(() => lcovParser.parse('hello')).toThrow('no SF:');
  });
});

describe('Istanbul JSON parser', () => {
  const json = {
    '/abs/repo/src/a.js': {
      path: '/abs/repo/src/a.js',
      statementMap: { '0': { start: { line: 1, column: 0 }, end: { line: 1, column: 9 } }, '1': { start: { line: 2 } }, '2': { start: { line: 2 } }, '3': { start: { line: 4 } } },
      s: { '0': 1, '1': 0, '2': 5, '3': 0 },
    },
    'src/old.js': { data: { statementMap: { '0': { start: { line: 3 } } }, s: { '0': 2 } } },
  };

  it('counts a line by the most hits of the statements starting on it', () => {
    const r = istanbulParser.parse(JSON.stringify(json));
    expect(r.files.map((f) => f.path)).toEqual(['/abs/repo/src/a.js', 'src/old.js']);
    expect(lines(r)).toEqual({ 1: 1, 2: 5, 4: 0 });
    expect(lines(r, 1)).toEqual({ 3: 2 });
  });

  it('rejects bad JSON and arrays', () => {
    expect(() => istanbulParser.parse('{')).toThrow('not valid JSON');
    expect(() => istanbulParser.parse('[]')).toThrow('not an Istanbul');
  });
});

describe('Cobertura parser', () => {
  const xml = `<?xml version="1.0" ?>
<coverage line-rate="0.5" version="1.9">
  <sources>
    <source>/abs/repo/src</source>
    <source>C:\\agent\\work\\repo</source>
  </sources>
  <packages><package name="p"><classes>
    <class name="A" filename="pkg/a.py" line-rate="0.5">
      <methods><method name="f"><lines><line number="2" hits="1"/></lines></method></methods>
      <lines>
        <line number="1" hits="1"/>
        <line hits="0" number="2" branch="false"/>
        <line number='3' hits='0'/>
      </lines>
    </class>
    <class name="B" filename="Tom &amp; Jerry.cs"><lines><line number="7" hits="4"/></lines></class>
  </classes></package></packages>
</coverage>`;

  it('reads classes, lines in any attribute order, sources and entities', () => {
    const r = coberturaParser.parse(xml);
    expect(r.sources).toEqual(['/abs/repo/src', 'C:\\agent\\work\\repo']);
    expect(r.files.map((f) => f.path)).toEqual(['pkg/a.py', 'Tom & Jerry.cs']);
    expect(lines(r)).toEqual({ 1: 1, 2: 1, 3: 0 });
    expect(lines(r, 1)).toEqual({ 7: 4 });
  });

  it('rejects XML that is not a coverage report', () => {
    expect(() => coberturaParser.parse('<html></html>')).toThrow('<coverage>');
  });
});

describe('Go coverprofile parser', () => {
  it('spreads each block over its lines, keeps the most hits and skips empty blocks', () => {
    const r = goParser.parse('mode: count\nexample.com/m/pkg/a.go:3.10,5.2 2 1\nexample.com/m/pkg/a.go:5.2,7.3 1 0\nexample.com/m/pkg/a.go:9.1,9.5 0 0\n');
    expect(r.files[0]!.path).toBe('example.com/m/pkg/a.go');
    expect(lines(r)).toEqual({ 3: 1, 4: 1, 5: 1, 6: 0, 7: 0 });
  });

  it('reads Windows paths with a drive colon', () => {
    const r = goParser.parse('mode: set\r\nC:\\src\\m\\a.go:1.1,2.2 1 1\r\n');
    expect(r.files[0]!.path).toBe('C:\\src\\m\\a.go');
    expect(lines(r)).toEqual({ 1: 1, 2: 1 });
  });

  it('rejects text without the mode line', () => {
    expect(() => goParser.parse('a.go:1.1,2.2 1 1')).toThrow('mode:');
  });
});

describe('format detection', () => {
  it('detects each format from its content, and from the usual names', () => {
    expect(detectFormat('TN:\nSF:a\nDA:1,1\nend_of_record\n')).toBe('lcov');
    expect(detectFormat('{"a":{"statementMap":{},"s":{}}}')).toBe('istanbul');
    expect(detectFormat('<coverage><packages><class filename="a"/></packages></coverage>')).toBe('cobertura');
    expect(detectFormat('mode: set\na.go:1.1,1.2 1 1\n')).toBe('go');
    expect(detectFormat('mode: atomic\n', 'cover.out')).toBe('go');
    expect(detectFormat('just text')).toBeNull();
  });

  it('parseReport says why a report cannot be read', () => {
    expect(parseReport('just text', null)).toEqual({ error: 'its format is not lcov, Istanbul JSON, Cobertura XML or Go coverprofile' });
    expect(parseReport('{', 'istanbul')).toEqual({ error: 'it is not a valid Istanbul JSON report: it is not valid JSON' });
    const ok = parseReport('SF:a.js\nDA:1,1\nend_of_record\n', null);
    expect('format' in ok && ok.format).toBe('lcov');
  });
});

describe('mapping report paths onto the worktree', () => {
  const known = new Set(['src/math.js', 'pkg/a.py', 'internal/x/a.go', 'lib/a.go']);

  it('maps a POSIX absolute path under the copy', () => {
    expect(mapReportPath('/tmp/ade/cov1/src/math.js', { roots: ['/tmp/ade/cov1'], cwd: '', known })).toBe('src/math.js');
  });

  it('maps a Windows absolute path with backslashes, ignoring the drive letter case', () => {
    const roots = ['C:\\Users\\me\\AppData\\Roaming\\ADE\\coverage-tmp\\abcd1234'];
    expect(mapReportPath('c:\\Users\\me\\AppData\\Roaming\\ADE\\coverage-tmp\\abcd1234\\src\\math.js', { roots, cwd: '', known })).toBe('src/math.js');
    expect(mapReportPath('C:/Users/me/AppData/Roaming/ADE/coverage-tmp/abcd1234/src/math.js', { roots, cwd: '', known })).toBe('src/math.js');
    expect(mapReportPath('file:///C:/Users/me/AppData/Roaming/ADE/coverage-tmp/abcd1234/src/math.js', { roots, cwd: '', known })).toBe('src/math.js');
  });

  it('maps relative paths, with backslashes, from the configuration folder or the root', () => {
    expect(mapReportPath('src\\math.js', { roots: [], cwd: '', known })).toBe('src/math.js');
    expect(mapReportPath('./math.js', { roots: [], cwd: 'src', known })).toBe('src/math.js');
    expect(mapReportPath('../src/math.js', { roots: [], cwd: 'web', known })).toBe('src/math.js');
  });

  it('maps through Cobertura sources, absolute and relative', () => {
    expect(mapReportPath('a.py', { roots: ['/abs/repo'], cwd: '', sources: ['/abs/repo/pkg'], known })).toBe('pkg/a.py');
    expect(mapReportPath('a.py', { roots: ['C:\\w\\repo'], cwd: '', sources: ['C:\\w\\repo\\pkg\\'], known })).toBe('pkg/a.py');
    expect(mapReportPath('a.py', { roots: [], cwd: '', sources: ['pkg'], known })).toBe('pkg/a.py');
  });

  it('falls back to a unique match on trailing segments (Go module paths, foreign roots)', () => {
    expect(mapReportPath('example.com/m/internal/x/a.go', { roots: [], cwd: '', known })).toBe('internal/x/a.go');
    expect(mapReportPath('/home/runner/work/repo/src/math.js', { roots: ['/tmp/other'], cwd: '', known })).toBe('src/math.js');
    expect(mapReportPath('D:\\a\\repo\\src\\math.js', { roots: ['C:\\x'], cwd: '', known })).toBe('src/math.js');
    // `a.go` alone would match two files: no guess.
    expect(mapReportPath('a.go', { roots: [], cwd: '', known: new Set(['x/a.go', 'y/a.go']) })).toBeNull();
    // A segment must match whole: "mysrc/math.js" is not "src/math.js".
    expect(mapReportPath('/elsewhere/mysrc/math.js', { roots: [], cwd: '', known })).toBeNull();
  });

  it('compares without case on Windows only', () => {
    expect(mapReportPath('SRC/Math.js', { roots: [], cwd: '', known })).toBeNull();
    expect(mapReportPath('SRC/Math.js', { roots: [], cwd: '', known, caseInsensitive: true })).toBe('src/math.js');
  });

  it('merges hits of two report paths for the same file', () => {
    const report: ParsedReport = {
      sources: [],
      files: [
        { path: '/r/src/math.js', lines: new Map([[1, 0], [2, 1]]) },
        { path: 'src\\math.js', lines: new Map([[1, 3]]) },
        { path: 'unrelated.js', lines: new Map([[1, 1]]) },
      ],
    };
    const hits = hitsByPath(report, { roots: ['/r'], cwd: '', known });
    expect([...hits.keys()]).toEqual(['src/math.js']);
    expect(Object.fromEntries(hits.get('src/math.js')!)).toEqual({ 1: 3, 2: 1 });
    expect([...reportExtensions(report)].sort()).toEqual(['.js']);
  });
});

describe('added lines and ranges', () => {
  const patch = [
    'diff --git a/src/math.js b/src/math.js',
    'index 1..2 100644',
    '--- a/src/math.js',
    '+++ b/src/math.js',
    '@@ -2,0 +3,2 @@',
    '+a',
    '+b',
    '@@ -5 +7 @@',
    '-old',
    '+new',
    'diff --git a/gone.js b/gone.js',
    '--- a/gone.js',
    '+++ /dev/null',
    '@@ -1 +0,0 @@',
    '-x',
    '',
  ].join('\n');

  it('reads the new-side line numbers each file gained', () => {
    expect(Object.fromEntries(addedLines(patch))).toEqual({ 'src/math.js': [3, 4, 7] });
  });

  it('turns lines into ranges and back', () => {
    expect(toRanges([9, 3, 4, 5, 4])).toEqual([[3, 5], [9, 9]]);
    expect(fromRanges([[3, 5], [9, 9]])).toEqual([3, 4, 5, 9]);
    expect(rangesText([[3, 5], [9, 9]])).toBe('3-5, 9');
  });
});

describe('measure', () => {
  it('counts only added lines the report lists, leaves out tests, and names files missing from the report', () => {
    const added = new Map([
      ['src/math.js', [1, 2, 3, 4, 5, 6, 7, 8]],
      ['src/new.js', [1, 2]],
      ['README.md', [1]],
      ['test/math.test.js', [1, 2]],
    ]);
    const hits = new Map([
      ['src/math.js', new Map([[1, 1], [2, 0], [3, 0], [5, 0], [6, 2], [8, 0]])],
      ['test/math.test.js', new Map([[1, 1]])],
    ]);
    const m = measure(added, hits, new Set(['.js']));
    expect(m.files).toEqual([{ path: 'src/math.js', measured: [[1, 3], [5, 6], [8, 8]], untested: [[2, 3], [5, 5], [8, 8]] }]);
    expect(m.notInReport).toEqual(['src/new.js']);
  });
});

describe('turn split', () => {
  it('groups never-run lines by turn, then You, then unknown', () => {
    const files = [{ path: 'a.js', measured: [[1, 6]] as [number, number][], untested: [[1, 6]] as [number, number][] }];
    const origins = new Map([
      [
        'a.js',
        [
          { line: 1, side: 'new' as const, turnIndex: 4, kind: 'agent' as const },
          { line: 2, side: 'new' as const, turnIndex: 4, kind: 'unreported' as const },
          { line: 3, side: 'new' as const, turnIndex: 1, kind: 'agent' as const },
          { line: 4, side: 'new' as const, turnIndex: null, kind: 'user' as const },
          { line: 5, side: 'old' as const, turnIndex: 2, kind: 'agent' as const },
        ],
      ],
    ]);
    expect(turnSplit(files, origins)).toEqual([
      { kind: 'agent', turnIndex: 1, untested: 1 },
      { kind: 'agent', turnIndex: 4, untested: 2 },
      { kind: 'user', turnIndex: null, untested: 1 },
      { kind: 'unknown', turnIndex: null, untested: 2 },
    ]);
  });
});

describe('old tests', () => {
  it('restores changed and deleted test files and removes added ones', () => {
    expect(
      oldTestPlan([
        { path: 'src/a.js', status: 'modified' },
        { path: 'test/a.test.js', status: 'modified' },
        { path: 'test/new.test.js', status: 'added' },
        { path: 'old_test.go', status: 'deleted' },
        { path: 'test/moved.test.js', status: 'renamed', oldPath: 'test/was.test.js' },
      ]),
    ).toEqual({ restore: ['old_test.go', 'test/a.test.js', 'test/was.test.js'], remove: ['test/moved.test.js', 'test/new.test.js'] });
  });

  it('finds lines that ran only with the new tests', () => {
    const coverage = [
      { path: 'a.js', measured: [[1, 6]] as [number, number][], untested: [[6, 6]] as [number, number][] },
      { path: 'b.js', measured: [[1, 2]] as [number, number][], untested: [] },
      { path: 'c.js', measured: [[1, 1]] as [number, number][], untested: [] },
    ];
    const old = { files: [{ path: 'a.js', measured: [[1, 6]] as [number, number][], untested: [[3, 6]] as [number, number][] }], notInReport: ['b.js'] };
    expect(onlyNewTests(coverage, old)).toEqual([
      { path: 'a.js', lines: [[3, 5]], count: 3 },
      { path: 'b.js', lines: [[1, 2]], count: 2 },
    ]);
  });
});
