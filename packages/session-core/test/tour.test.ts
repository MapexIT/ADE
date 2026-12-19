import type { NewSessionEvent, SessionEvent, ToolContent, ToolKind, ToolStatus } from '@ade/contracts';
import { TOUR_LIMITS } from '@ade/contracts';
import { describe, expect, it } from 'vitest';
import { lineOrigins, traceFile, type EditReport, type Transition, type TraceVersion } from '../src/trace.ts';
import {
  approvalSentence,
  buildTour,
  checkSentences,
  coverageSentence,
  editSeq,
  formattingOnly,
  importGraph,
  importLanguage,
  importSpecifiers,
  isGenerated,
  nextOpenStop,
  orderStops,
  resolveImport,
  skimReason,
  SKIM_WORDS,
  stepStop,
  stopStates,
  testSubject,
  tourCoverage,
  tourFacts,
  tourGroupTitle,
  tourProgressLabel,
  STOP_STATE_WORDS,
  type TourCheck,
  type TourFacts,
  type TourFile,
  type TourInputs,
} from '../src/tour.ts';

// ------------------------------------------------------------------------------------------------ helpers

type DistributiveNew = NewSessionEvent extends infer T ? (T extends unknown ? Omit<T, 'sessionId'> : never) : never;
let seq = 0;
const ev = (e: DistributiveNew): SessionEvent => ({ ...e, sessionId: 's1', seq: seq++, ts: '2026-12-19T10:00:00.000Z' }) as SessionEvent;
const prompt = (text: string) => ev({ type: 'user.message', content: [{ type: 'text', text }], queued: false });
const started = (index: number) => ev({ type: 'turn.started', turnId: `turn${index}`, index });
const ended = (index: number) => ev({ type: 'turn.ended', turnId: `turn${index}`, stopReason: 'end_turn', usage: null });
const call = (id: string, kind: ToolKind = 'edit', title = `Edit ${id}`, status: ToolStatus = 'pending', content: ToolContent[] = []) =>
  ev({ type: 'tool.call', toolCallId: id, title, kind, status, content, locations: [] });
const update = (id: string, status: ToolStatus | null, content: ToolContent[] | null = null) => ev({ type: 'tool.update', toolCallId: id, title: null, status, content });
const run = (command: string, exitCode: number | null): SessionEvent[] => {
  const terminalId = `term${seq}`;
  return [ev({ type: 'command.started', terminalId, command, cwd: '/w' }), ev({ type: 'command.exited', terminalId, exitCode, signal: null, output: '', truncated: false, killed: false })];
};
const asked = (requestId: string, toolCallId: string, title: string) =>
  ev({
    type: 'permission.requested',
    requestId,
    toolCallId,
    title,
    kind: 'edit',
    detail: null,
    options: [
      { optionId: 'once', name: 'Allow once', kind: 'allow_once' },
      { optionId: 'no', name: 'Reject', kind: 'reject_once' },
    ],
  });
const decided = (requestId: string, optionId: string | null, decidedBy = 'user') =>
  ev({ type: 'permission.decided', requestId, decision: optionId === null ? { outcome: 'cancelled' } : { outcome: 'selected', optionId }, decidedBy, note: null });

const t = (turnIndex: number): Transition => ({ kind: 'agent', turnIndex });
const you: Transition = { kind: 'user' };

/**
 * A changed file from its versions: the base, then each later version with how it came. Every agent version is
 * reported as an edit by tool call `<path>#<turn>` unless `unreported` lists the turn.
 */
function file(path: string, versions: [string | null, ...[string | null, Transition][]], extra: Partial<TourFile> & { unreported?: number[] } = {}): TourFile {
  const [base, ...rest] = versions;
  const list: TraceVersion[] = [{ text: base, via: { kind: 'unknown' } }, ...rest.map(([text, via]) => ({ text, via }))];
  const traced = traceFile(list);
  const reports = new Map<number, EditReport[]>();
  let prev = base;
  for (const [text, via] of rest) {
    if (via.kind === 'agent' && !extra.unreported?.includes(via.turnIndex)) {
      reports.set(via.turnIndex, [...(reports.get(via.turnIndex) ?? []), { toolCallId: `${path}#${via.turnIndex}`, path, oldText: prev, newText: text ?? '', seq: 0 }]);
    }
    prev = text;
  }
  const last = list.at(-1)!.text;
  const { unreported: _u, ...rest2 } = extra;
  return {
    path,
    oldPath: null,
    status: base === null ? 'added' : last === null ? 'deleted' : 'modified',
    additions: traced.additions,
    deletions: traced.deletions,
    traced,
    origins: lineOrigins(traced, path, reports),
    text: last,
    blob: `100644 100644 ${'a'.repeat(40)} ${'b'.repeat(40)}`,
    ...rest2,
  };
}

const noFacts = (): TourFacts => ({ calls: new Map(), approvals: new Map(), turnEnds: new Map(), checks: [], prompts: new Map(), marks: new Map() });
const inputs = (files: TourFile[], over: Partial<TourInputs> = {}): TourInputs => ({ files, facts: noFacts(), findings: [], coverage: { status: 'none', reason: null }, ...over });
const paths = (view: ReturnType<typeof buildTour>) => view.stops.map((s) => (s.kind === 'skim' ? 'skim' : s.items[0]!.path));

// ------------------------------------------------------------------------------------------------ facts

describe('tourFacts', () => {
  it('reads prompts, tool call order, turn ends and approvals', () => {
    seq = 0;
    const events = [
      prompt('Add the parser'),
      started(0),
      call('c1'),
      asked('r1', 'c1', 'Edit src/a.ts'),
      decided('r1', 'once'),
      update('c1', 'completed', [{ type: 'diff', path: 'src/a.ts', oldText: null, newText: 'x' }]),
      call('c2'),
      asked('r2', 'c2', 'Edit src/b.ts'),
      decided('r2', null, 'rule:abc'),
      asked('r3', 'c2', 'Edit src/b.ts again'),
      decided('r3', 'zzz', 'profile:Careful'),
      update('c2', 'completed'),
      ended(0),
      prompt('Now the tests'),
      started(1),
      asked('r4', 'c3', 'Run'),
      ended(1),
    ];
    const f = tourFacts(events);
    expect([...f.prompts]).toEqual([
      [0, 'Add the parser'],
      [1, 'Now the tests'],
    ]);
    // The seq of the last content, not of the last status update.
    expect(f.calls.get('c1')).toEqual({ seq: 5, turnIndex: 0 });
    expect(f.calls.get('c2')).toEqual({ seq: 6, turnIndex: 0 });
    expect([...f.turnEnds]).toEqual([
      [0, 12],
      [1, 16],
    ]);
    expect(f.approvals.get('c1')).toEqual([{ title: 'Edit src/a.ts', decision: 'Allow once', decidedBy: 'you' }]);
    expect(f.approvals.get('c2')).toEqual([
      { title: 'Edit src/b.ts', decision: 'Cancelled', decidedBy: 'a workspace rule' },
      { title: 'Edit src/b.ts again', decision: 'Answered', decidedBy: 'the Careful profile' },
    ]);
    expect(f.approvals.get('c3')).toEqual([{ title: 'Run', decision: 'Not decided', decidedBy: 'nobody yet' }]);
  });

  it('ignores a decision without its request and tool calls outside a turn', () => {
    seq = 0;
    const f = tourFacts([decided('nope', 'once'), call('outside'), update('missing', 'completed', [])]);
    expect(f.approvals.size).toBe(0);
    expect(f.calls.size).toBe(0);
  });

  it('collects checks the agent ran and ADE ran, in order, and only check kinds', () => {
    seq = 0;
    const events = [
      started(0),
      ...run('pnpm test', 0),
      ...run('ls -la', 0),
      call('x1', 'execute', 'cargo build'),
      update('x1', 'failed'),
      ended(0),
      started(1),
      ...run('pnpm lint', 1),
      ended(1),
      ev({
        type: 'receipt.checked',
        turnId: 'turn1',
        turnIndex: 1,
        checks: [
          { name: 'Tests', categories: ['tests'], exitCode: 0 },
          { name: 'Hang', categories: ['build'], exitCode: null },
          { name: 'Claim', categories: ['verified'], exitCode: 0 },
        ],
      }),
    ];
    const f = tourFacts(events);
    expect(f.checks.map((c) => [c.label, c.categories.join(','), c.ok, c.result, c.turnIndex, c.by])).toEqual([
      ['pnpm test', 'tests', true, 'exit 0', 0, 'agent'],
      ['cargo build', 'build', false, 'failed', 0, 'agent'],
      ['pnpm lint', 'lint', false, 'exit 1', 1, 'agent'],
      ['Tests', 'tests', true, 'exit 0', null, 'ade'],
      ['Hang', 'build', false, 'stopped', null, 'ade'],
    ]);
  });

  it('folds tour marks: the latest event per stop wins and unmarking removes it', () => {
    seq = 0;
    const f = tourFacts([
      ev({ type: 'tour.reviewed', stops: [{ key: 'a@t0', fingerprint: 'f1' }, { key: 'b@t0', fingerprint: 'f2' }], on: true }),
      ev({ type: 'tour.reviewed', stops: [{ key: 'a@t0', fingerprint: 'f3' }], on: true }),
      ev({ type: 'tour.reviewed', stops: [{ key: 'b@t0', fingerprint: '' }], on: false }),
    ]);
    expect([...f.marks]).toEqual([['a@t0', 'f3']]);
  });
});

describe('tourCoverage', () => {
  it('gives lines only for a current measured result', () => {
    expect(tourCoverage(null)).toEqual({ status: 'none', reason: null });
    expect(tourCoverage({ status: 'not-found', reason: 'No coverage report found at lcov.info', outOfDate: false, files: [], notInReport: [] })).toEqual({ status: 'none', reason: 'No coverage report found at lcov.info' });
    expect(tourCoverage({ status: 'measured', reason: null, outOfDate: true, files: [], notInReport: [] })).toEqual({ status: 'out-of-date' });
    const c = tourCoverage({ status: 'measured', reason: null, outOfDate: false, files: [{ path: 'a.ts', measured: 3, untested: [[2, 3]], untestedCount: 2 }], notInReport: ['b.ts'] });
    expect(c.status).toBe('measured');
    if (c.status !== 'measured') return;
    expect(c.untested.get('a.ts')).toEqual([[2, 3]]);
    expect(c.notInReport.has('b.ts')).toBe(true);
  });
});

// ------------------------------------------------------------------------------------------------ imports

describe('imports', () => {
  it('knows the languages', () => {
    expect(['a.ts', 'a.tsx', 'a.mjs', 'a.cjs', 'a.vue', 'a.py', 'a.pyi', 'a.go', 'a.cs', 'a.rs', 'a.md', 'Makefile'].map(importLanguage)).toEqual([
      'js', 'js', 'js', 'js', 'js', 'python', 'python', 'go', 'csharp', 'rust', null, null,
    ]);
    expect(importSpecifiers('README.md', "import x from './y'")).toEqual([]);
  });

  it('reads JS and TS specifiers', () => {
    const text = [
      "import a from './a';",
      "import type { B } from '../b/index.js';",
      "import {\n  c,\n  d,\n} from '@app/lib/c';",
      "export * from './e';",
      "import './side-effect.css';",
      "const f = require('./f');",
      "const g = await import('./g');",
      "import a2 from './a';",
    ].join('\n');
    expect(importSpecifiers('src/x/main.ts', text)).toEqual(['./a', '../b/index.js', '@app/lib/c', './e', './side-effect.css', './f', './g']);
  });

  it('reads Python, Go, C# and Rust specifiers', () => {
    expect(importSpecifiers('pkg/app.py', 'from .models import User\nfrom . import util, helpers as h\nimport os, pkg.core\nfrom ..base import X')).toEqual([
      '.models', '.', '..base', '.util', '.helpers', 'os', 'pkg.core',
    ]);
    expect(importSpecifiers('cmd/main.go', 'import "fmt"\nimport (\n  "example.com/app/internal/store"\n  log "example.com/app/pkg/log"\n)')).toEqual([
      'fmt', 'example.com/app/internal/store', 'example.com/app/pkg/log',
    ]);
    expect(importSpecifiers('App/Program.cs', 'using System;\nglobal using App.Services;\nusing static App.Util.Math;\nusing Alias = App.Data;')).toEqual(['System', 'App.Services', 'App.Util.Math', 'App.Data']);
    expect(importSpecifiers('src/lib.rs', 'mod parser;\npub mod lexer;\npub(crate) mod util;\nuse crate::parser::Parser;\nuse std::io;')).toEqual(['parser', 'lexer', 'util', 'use:crate::parser::Parser', 'use:std::io']);
  });

  it('cuts very long texts before reading them', () => {
    const text = `${' '.repeat(600 * 1024)}\nimport a from './a';`;
    expect(importSpecifiers('x.ts', text)).toEqual([]);
  });

  it('resolves JS specifiers: relative, emitted .js names, index files and aliases', () => {
    const all = ['src/x/a.ts', 'src/b/index.ts', 'src/lib/c.tsx', 'src/x/e.js', 'src/x/main.ts', 'src/x/f.ts', 'src/util.ts'];
    expect(resolveImport('./a', 'src/x/main.ts', all)).toEqual(['src/x/a.ts']);
    expect(resolveImport('./a.js', 'src/x/main.ts', all)).toEqual(['src/x/a.ts']);
    expect(resolveImport('../b', 'src/x/main.ts', all)).toEqual(['src/b/index.ts']);
    expect(resolveImport('../b/index.js', 'src/x/main.ts', all)).toEqual(['src/b/index.ts']);
    expect(resolveImport('./e.js', 'src/x/main.ts', all)).toEqual(['src/x/e.js']);
    expect(resolveImport('@app/lib/c', 'src/x/main.ts', all)).toEqual(['src/lib/c.tsx']);
    expect(resolveImport('~/lib/c', 'src/x/main.ts', all)).toEqual(['src/lib/c.tsx']);
    expect(resolveImport('@src/b', 'src/x/main.ts', all)).toEqual(['src/b/index.ts']);
    // One segment after an alias is too loose to match.
    expect(resolveImport('~/b', 'src/x/main.ts', all)).toEqual([]);
    expect(resolveImport('react', 'src/x/main.ts', all)).toEqual([]);
    expect(resolveImport('../../../out', 'src/x/main.ts', all)).toEqual([]);
    expect(resolveImport('./main', 'src/x/main.ts', all)).toEqual([]);
    expect(resolveImport('./a', 'notes.md', all)).toEqual([]);
  });

  it('resolves Python specifiers, relative and absolute', () => {
    const all = ['pkg/__init__.py', 'pkg/models.py', 'pkg/util.py', 'base.py', 'pkg/core/__init__.py', 'pkg/app.py'];
    expect(resolveImport('.models', 'pkg/app.py', all)).toEqual(['pkg/models.py']);
    expect(resolveImport('.', 'pkg/app.py', all)).toEqual(['pkg/__init__.py']);
    expect(resolveImport('.util', 'pkg/app.py', all)).toEqual(['pkg/util.py']);
    expect(resolveImport('..base', 'pkg/app.py', all)).toEqual(['base.py']);
    expect(resolveImport('.missing', 'pkg/app.py', all)).toEqual([]);
    expect(resolveImport('pkg.core', 'pkg/app.py', all)).toEqual(['pkg/core/__init__.py']);
    expect(resolveImport('pkg.models.User', 'pkg/app.py', all)).toEqual(['pkg/models.py']);
    expect(resolveImport('os', 'pkg/app.py', all)).toEqual([]);
  });

  it('resolves Go and C# imports to the changed files in the folder they name', () => {
    const go = ['internal/store/store.go', 'internal/store/cache.go', 'internal/store/sub/x.go', 'cmd/main.go', 'pkg/log/log.go', 'pkg/log/README.md'];
    expect(resolveImport('example.com/app/internal/store', 'cmd/main.go', go)).toEqual(['internal/store/store.go', 'internal/store/cache.go']);
    expect(resolveImport('example.com/app/pkg/log', 'cmd/main.go', go)).toEqual(['pkg/log/log.go']);
    expect(resolveImport('fmt', 'cmd/main.go', go)).toEqual([]);
    const cs = ['src/App/Services/Mailer.cs', 'src/App/Program.cs', 'src/Other/Thing.cs'];
    expect(resolveImport('App.Services', 'src/App/Program.cs', cs)).toEqual(['src/App/Services/Mailer.cs']);
    expect(resolveImport('System.IO', 'src/App/Program.cs', cs)).toEqual([]);
  });

  it('resolves Rust modules and use paths', () => {
    const all = ['src/lib.rs', 'src/parser.rs', 'src/lexer/mod.rs', 'src/a/b.rs', 'src/a/c.rs', 'src/a.rs', 'src/a/b/inner.rs'];
    expect(resolveImport('parser', 'src/lib.rs', all)).toEqual(['src/parser.rs']);
    expect(resolveImport('lexer', 'src/lib.rs', all)).toEqual(['src/lexer/mod.rs']);
    expect(resolveImport('inner', 'src/a/b.rs', all)).toEqual(['src/a/b/inner.rs']);
    expect(resolveImport('use:crate::parser::Parser', 'src/a/b.rs', all)).toEqual(['src/parser.rs']);
    expect(resolveImport('use:super::c::Thing', 'src/a/b.rs', all)).toEqual(['src/a/c.rs']);
    expect(resolveImport('use:self::inner::X', 'src/a/b.rs', all)).toEqual(['src/a/b/inner.rs']);
    expect(resolveImport('use:super::Item', 'src/a/b/inner.rs', all)).toEqual(['src/a/b.rs']);
    expect(resolveImport('use:std::io', 'src/lib.rs', all)).toEqual([]);
    expect(resolveImport('use:crate::nothing', 'crates/x/src/lib.rs', ['crates/x/src/nothing.rs', 'crates/x/src/lib.rs'])).toEqual(['crates/x/src/nothing.rs']);
  });

  it('builds the graph among changed files only', () => {
    const g = importGraph([
      { path: 'src/a.ts', text: "import { b } from './b';\nimport x from 'lodash';" },
      { path: 'src/b.ts', text: "export const b = 1; import './a';" },
      { path: 'src/c.ts', text: null },
      { path: 'src/self.ts', text: "import './self';" },
    ]);
    expect([...g.get('src/a.ts')!]).toEqual(['src/b.ts']);
    expect([...g.get('src/b.ts')!]).toEqual(['src/a.ts']);
    expect([...g.get('src/c.ts')!]).toEqual([]);
    expect([...g.get('src/self.ts')!]).toEqual([]);
  });
});

// ------------------------------------------------------------------------------------------------ tests and skim

describe('testSubject', () => {
  it('names the code a test file tests', () => {
    expect(testSubject('src/parser.test.ts')).toBe('parser');
    expect(testSubject('src/parser.spec.tsx')).toBe('parser');
    expect(testSubject('tests/test_parser.py')).toBe('parser');
    expect(testSubject('pkg/parser_test.go')).toBe('parser');
    expect(testSubject('app/parser_test.py')).toBe('parser');
    expect(testSubject('spec/parser_spec.rb')).toBe('parser');
    expect(testSubject('Tests/ParserTests.cs')).toBe('Parser');
    expect(testSubject('src/test/ParserTest.java')).toBe('Parser');
    expect(testSubject('tests/parser.rs')).toBe('parser');
    expect(testSubject('src/__tests__/parser.ts')).toBe('parser');
    expect(testSubject('src/parser.ts')).toBeNull();
  });
});

describe('skim', () => {
  it('finds generated files by path or marker', () => {
    expect(isGenerated('dist/app.js', null)).toBe(true);
    expect(isGenerated('src/app.min.js', null)).toBe(true);
    expect(isGenerated('src/schema.generated.ts', null)).toBe(true);
    expect(isGenerated('Models/Thing.g.cs', null)).toBe(true);
    expect(isGenerated('Forms/Main.Designer.cs', null)).toBe(true);
    expect(isGenerated('api/thing_pb2.py', null)).toBe(true);
    expect(isGenerated('api/thing.pb.go', null)).toBe(true);
    expect(isGenerated('src/__snapshots__/a.test.ts.snap', null)).toBe(true);
    expect(isGenerated('src/a.go', '// Code generated by protoc-gen-go. DO NOT EDIT.\npackage a')).toBe(true);
    expect(isGenerated('src/a.ts', '/* @generated */\nexport {}')).toBe(true);
    expect(isGenerated('src/a.cs', '// <auto-generated />\nclass A {}')).toBe(true);
    expect(isGenerated('src/a.ts', 'a\nb\nc\nd\ne\n// @generated is mentioned late')).toBe(false);
    expect(isGenerated('src/build.ts', 'export {}')).toBe(false);
  });

  it('tells formatting-only changes from real ones', () => {
    expect(formattingOnly(file('a.ts', ['f(a,b)\n', ['f(a, b)\n', t(0)]]).traced!)).toBe(true);
    expect(formattingOnly(file('a.ts', ['if (x) {\n  y();\n}\n', ['if (x) {\n    y();\n}\n\n', t(0)]]).traced!)).toBe(true);
    expect(formattingOnly(file('a.ts', ['f(a,b)\n', ['f(a,c)\n', t(0)]]).traced!)).toBe(false);
    expect(formattingOnly(file('a.ts', ['x\n', ['x\n', t(0)]]).traced!)).toBe(false);
  });

  it('gives each kind of file its reason', () => {
    expect(skimReason(file('pnpm-lock.yaml', ['a\n', ['b\n', t(0)]]))).toBe('lockfile');
    expect(skimReason(file('dist/a.js', ['a\n', ['b\n', t(0)]]))).toBe('generated');
    expect(skimReason(file('a.ts', ['f(a,b)\n', ['f(a, b)\n', t(0)]]))).toBe('formatting');
    expect(skimReason(file('a.ts', ['a\n', ['b\n', t(0)]]))).toBeNull();
    const none = { traced: null, origins: null, text: null };
    expect(skimReason({ ...file('logo.png', [null, ['x', t(0)]]), ...none })).toBe('binary');
    expect(skimReason({ ...file('b.ts', ['a\n', ['a\n', t(0)]]), ...none, status: 'renamed', oldPath: 'a.ts', additions: 0, deletions: 0 })).toBe('rename');
    expect(skimReason({ ...file('b.ts', ['a\n', ['a\n', t(0)]]), status: 'renamed', oldPath: 'a.ts' })).toBe('rename');
    expect(skimReason({ ...file('run.sh', ['a\n', ['a\n', t(0)]]), modeOnly: true })).toBe('mode');
    expect(skimReason({ ...file('run.sh', ['a\n', ['a\n', t(0)]]), ...none, modeOnly: true })).toBe('mode');
    expect(skimReason(file('empty.txt', [null, ['', t(0)]]))).toBe('empty');
    expect(Object.keys(SKIM_WORDS)).toHaveLength(7);
  });
});

// ------------------------------------------------------------------------------------------------ order

describe('orderStops', () => {
  const stop = (path: string, weight: 'close' | 'look' | null = null) => ({ path, sensitive: weight ? [{ weight }] : [] });

  it('puts sensitive stops first, Look closely before Worth a look', () => {
    const { order } = orderStops([stop('a.ts'), stop('z.yml', 'look'), stop('m.json', 'close'), stop('b.json', 'look')], new Map());
    expect(order.map((s) => s.path)).toEqual(['m.json', 'b.json', 'z.yml', 'a.ts']);
  });

  it('puts each file before the files that import it, path order otherwise and for cycles', () => {
    const graph = new Map([
      ['a.ts', new Set(['c.ts'])],
      ['c.ts', new Set(['d.ts'])],
      ['x.ts', new Set(['y.ts'])],
      ['y.ts', new Set(['x.ts'])],
      ['b.ts', new Set(['outside.ts'])],
    ]);
    const { order, imports } = orderStops(['a.ts', 'b.ts', 'c.ts', 'd.ts', 'x.ts', 'y.ts'].map((p) => stop(p)), graph);
    expect(order.map((s) => s.path)).toEqual(['b.ts', 'd.ts', 'c.ts', 'a.ts', 'x.ts', 'y.ts']);
    expect(order.map((s) => imports.get(s))).toEqual([[], [], ['d.ts'], ['c.ts'], [], ['x.ts']]);
  });

  it('puts each test right after the code it tests: by name (the nearest), else by import, else at the end', () => {
    const graph = new Map([['tests/helpers.test.ts', new Set(['src/b.ts'])]]);
    const stops = [stop('src/a.ts'), stop('src/b.ts'), stop('lib/a.ts'), stop('src/a.test.ts'), stop('tests/helpers.test.ts'), stop('tests/loose.test.ts'), stop('src/c.ts', 'close')];
    const { order, testOf } = orderStops(stops, graph);
    expect(order.map((s) => s.path)).toEqual(['src/c.ts', 'lib/a.ts', 'src/a.ts', 'src/a.test.ts', 'src/b.ts', 'tests/helpers.test.ts', 'tests/loose.test.ts']);
    expect(Object.fromEntries([...testOf].map(([s, p]) => [s.path, p]))).toEqual({ 'src/a.test.ts': 'src/a.ts', 'tests/helpers.test.ts': 'src/b.ts' });
  });

  it('can put a test after a sensitive subject', () => {
    const { order } = orderStops([stop('src/auth.test.ts'), stop('src/auth.ts', 'close'), stop('src/z.ts')], new Map());
    expect(order.map((s) => s.path)).toEqual(['src/auth.ts', 'src/auth.test.ts', 'src/z.ts']);
  });
});

// ------------------------------------------------------------------------------------------------ evidence

describe('evidence', () => {
  it('says which approval allowed the edit, or why there is none', () => {
    const approvals = new Map([
      ['c1', [{ title: 'Edit src/a.ts', decision: 'Allow once', decidedBy: 'you' }]],
      ['c2', [{ title: 'First', decision: 'Reject', decidedBy: 'you' }, { title: 'Second', decision: 'Allow always', decidedBy: 'a workspace rule' }]],
    ]);
    expect(approvalSentence('t0', new Set(['c1']), false, approvals)).toBe('Allow once by you: "Edit src/a.ts".');
    expect(approvalSentence('t0', new Set(['c2']), false, approvals)).toBe('Allow always by a workspace rule: "Second" (2 approvals; the last shown).');
    expect(approvalSentence('t0', new Set(['c9']), false, approvals)).toBe('The agent did not ask for approval for this edit.');
    expect(approvalSentence('t0', new Set(['c9']), true, approvals)).toBe('The agent did not ask for approval for this edit; some lines were not reported as an edit.');
    expect(approvalSentence('t0', new Set(), true, approvals)).toBe('Not reported as an edit, so no approval is tied to it.');
    expect(approvalSentence('t0', new Set(), false, approvals)).toBe('No reported edit, so no approval is tied to it.');
    expect(approvalSentence('user', new Set(), false, approvals)).toBe('You made this edit in ADE, so no approval applies.');
    expect(approvalSentence('unknown', new Set(), false, approvals)).toBe('Turn unknown: ADE cannot tie this change to an edit or an approval.');
    const long = new Map([['c', [{ title: 'x'.repeat(500), decision: 'Allow once', decidedBy: 'you' }]]]);
    expect(approvalSentence('t0', new Set(['c']), false, long).length).toBeLessThanOrEqual(600);
  });

  it('finds when the change was made', () => {
    const facts = { calls: new Map([['c1', { seq: 5, turnIndex: 0 }], ['c2', { seq: 9, turnIndex: 1 }]]), turnEnds: new Map([[0, 7], [1, 12]]) };
    expect(editSeq('t1', [0, 1], new Set(['c1', 'c2']), false, facts)).toBe(9);
    // Not reported, or a call ADE does not know: only checks after the turn count.
    expect(editSeq('t1', [0, 1], new Set(['c1']), true, facts)).toBe(12);
    expect(editSeq('t0', [0], new Set(['c7']), false, facts)).toBe(7);
    expect(editSeq('t0', [0], new Set(), false, facts)).toBe(7);
    expect(editSeq('t3', [3], new Set(), false, facts)).toBeNull();
    expect(editSeq('user', [], new Set(), false, facts)).toBeNull();
    expect(editSeq('unknown', [], new Set(), false, facts)).toBeNull();
  });

  it('names the latest check of each kind after the change', () => {
    const check = (label: string, categories: TourCheck['categories'], ok: boolean, seq: number, by: TourCheck['by'] = 'agent', turnIndex: number | null = 0): TourCheck => ({ label, categories, ok, result: ok ? 'exit 0' : 'exit 1', seq, turnIndex, by });
    const checks = [check('pnpm test', ['tests'], true, 3), check('pnpm test', ['tests'], false, 8, 'agent', 1), check('pnpm lint && tsc', ['lint', 'types'], true, 9, 'agent', 1), check('Build', ['build'], true, 11, 'ade', null), check('x', ['tests'], true, 12, 'agent', null)];
    expect(checkSentences(5, checks)).toEqual([
      'Tests passed afterwards: x (the agent).',
      "Build passed afterwards: Build (ADE's check).",
      'Lint passed afterwards: pnpm lint && tsc (turn 2).',
      'Type check passed afterwards: pnpm lint && tsc (turn 2).',
    ]);
    expect(checkSentences(5, checks.slice(0, 2))).toEqual(['Tests failed when last run afterwards: pnpm test (exit 1, turn 2).']);
    expect(checkSentences(20, checks)).toEqual(['No test, build, lint or type check ran after this change.']);
    expect(checkSentences(null, checks)).toEqual(['ADE cannot tell when this change was made, so no check is tied to it.']);
  });

  it('says which lines no test ran, or that there is no coverage data', () => {
    const measured = tourCoverage({ status: 'measured', reason: null, outOfDate: false, files: [{ path: 'a.ts', measured: 9, untested: [[3, 5], [9, 9]], untestedCount: 4 }, { path: 'b.ts', measured: 2, untested: [], untestedCount: 0 }], notInReport: ['c.ts'] });
    expect(coverageSentence('a.ts', [1, 2, 3, 4, 9, 10], measured)).toBe('3 lines no test ran: 3-4, 9.');
    expect(coverageSentence('a.ts', [5], measured)).toBe('1 line no test ran: 5.');
    expect(coverageSentence('a.ts', [1, 2], measured)).toBe('Tests ran every counted line in this stop.');
    expect(coverageSentence('b.ts', [1], measured)).toBe('Tests ran every counted line in this stop.');
    expect(coverageSentence('c.ts', [1], measured)).toBe('Not in the coverage report, so not counted.');
    expect(coverageSentence('d.md', [1], measured)).toBe('No added line here that the report counts.');
    expect(coverageSentence('a.test.ts', [1], measured)).toBe('Test file: not counted for coverage.');
    expect(coverageSentence('a.ts', [], measured)).toBe('No added lines to measure.');
    expect(coverageSentence('a.ts', [1], { status: 'none', reason: null })).toBe('No coverage data.');
    expect(coverageSentence('a.ts', [1], { status: 'none', reason: 'Could not run: no such command' })).toBe('No coverage data: Could not run: no such command');
    expect(coverageSentence('a.ts', [1], { status: 'out-of-date' })).toBe('No coverage data for the latest turn: the coverage result is out of date.');
  });
});

// ------------------------------------------------------------------------------------------------ state

describe('stopStates', () => {
  const s = (key: string, fingerprint: string, path = key.split('@')[0]!) => ({ key, fingerprint, items: [{ path, oldPath: null, line: 1, side: 'new' as const, additions: 1, deletions: 0, reason: null }] });

  it('is reviewed with the same fingerprint, changed with another, unreviewed without a mark', () => {
    const marks = new Map([
      ['a.ts@t0', 'f1'],
      ['b.ts@t0', 'old'],
    ]);
    expect(stopStates([s('a.ts@t0', 'f1'), s('b.ts@t0', 'new'), s('c.ts@t0', 'x')], marks)).toEqual(['reviewed', 'changed', 'unreviewed']);
  });

  it('marks a stop changed when a reviewed stop of its file is gone', () => {
    const marks = new Map([
      ['a.ts@t0', 'f1'],
      ['skim', 'f2'],
    ]);
    expect(stopStates([s('a.ts@t1', 'f9'), s('b.ts@t1', 'f3')], marks)).toEqual(['changed', 'unreviewed']);
    expect(stopStates([s('skim', 'f2', 'x.lock')], marks)).toEqual(['reviewed']);
  });
});

// ------------------------------------------------------------------------------------------------ build

describe('buildTour', () => {
  it('groups stops by prompt, then You, then Turn unknown, then Skim', () => {
    const view = buildTour(
      inputs(
        [
          file('src/late.ts', ['a\n', ['b\n', t(2)]]),
          file('src/early.ts', ['a\n', ['b\n', t(0)]]),
          file('src/mine.ts', ['a\n', ['b\n', you]]),
          file('src/odd.ts', ['a\n', ['b\n', { kind: 'unknown' }]]),
          file('pnpm-lock.yaml', ['a\n', ['b\n', t(0)]]),
        ],
        { facts: { ...noFacts(), prompts: new Map([[0, '  Add the parser  '], [2, 'Fix it']]) } },
      ),
    );
    expect(view.groups.map((g) => [g.key, g.kind, g.turnIndex, g.prompt])).toEqual([
      ['t0', 'turn', 0, 'Add the parser'],
      ['t2', 'turn', 2, 'Fix it'],
      ['user', 'user', null, null],
      ['unknown', 'unknown', null, null],
      ['skim', 'skim', null, null],
    ]);
    expect(paths(view)).toEqual(['src/early.ts', 'src/late.ts', 'src/mine.ts', 'src/odd.ts', 'skim']);
    expect(view.stops.map((s) => s.key)).toEqual(['src/early.ts@t0', 'src/late.ts@t2', 'src/mine.ts@user', 'src/odd.ts@unknown', 'skim']);
    expect(view.stops.at(-1)!.items.map((i) => [i.path, i.reason])).toEqual([['pnpm-lock.yaml', 'lockfile']]);
    expect(view.stops[2]!.evidence.approval).toBe('You made this edit in ADE, so no approval applies.');
    expect(view.reviewed).toBe(0);
    expect(view.notes).toEqual([]);
    expect(tourProgressLabel(view, null)).toBe('5 stops · 0 reviewed');
  });

  it('shows a region edited again by a later prompt as one stop, with the later prompt', () => {
    const view = buildTour(inputs([file('src/a.ts', ['keep\nold\nkeep2\n', ['keep\nnew1\nmore\nkeep2\n', t(0)], ['keep\nnew2\nmore\nkeep2\n', t(1)]])]));
    expect(view.stops).toHaveLength(1);
    const [stop] = view.stops;
    expect(stop!.key).toBe('src/a.ts@t0');
    expect(stop!.group).toBe('t1');
    expect(stop!.turns).toEqual([0, 1]);
    expect(stop!.items[0]).toMatchObject({ line: 2, side: 'new', additions: 2, deletions: 1 });
  });

  it('keeps separate regions of separate prompts as separate stops', () => {
    const base = 'a\nb\nc\nd\ne\nf\ng\nh\n';
    const view = buildTour(inputs([file('src/a.ts', [base, ['A\nb\nc\nd\ne\nf\ng\nh\n', t(0)], ['A\nb\nc\nd\ne\nf\ng\nH\n', t(1)]])]));
    expect(view.stops.map((s) => [s.key, s.group, s.turns])).toEqual([
      ['src/a.ts@t0', 't0', [0]],
      ['src/a.ts@t1', 't1', [1]],
    ]);
  });

  it('shows deletions on the old side and marks lines not reported as an edit', () => {
    const view = buildTour(inputs([file('src/gone.ts', ['x\ny\n', [null, t(0)]], { unreported: [0] })]));
    expect(view.stops[0]!.items[0]).toMatchObject({ line: 1, side: 'old', additions: 0, deletions: 2 });
    expect(view.stops[0]!.unreported).toBe(true);
    expect(view.stops[0]!.evidence.approval).toBe('Not reported as an edit, so no approval is tied to it.');
  });

  it('orders within a prompt: sensitive first, imports, tests after their code', () => {
    const files = [
      file('src/app.ts', [null, ["import { util } from './util';\n", t(0)]]),
      file('src/util.ts', [null, ['export const util = 1;\n', t(0)]]),
      file('src/util.test.ts', [null, ["import { util } from './util';\n", t(0)]]),
      file('package.json', ['{}\n', ['{"dependencies":{"x":"1"}}\n', t(0)]]),
    ];
    const view = buildTour(inputs(files, { findings: [{ path: 'package.json', line: 1, turnIndex: 0, title: 'Adds dependency x 1, new to this repository', weight: 'close' }] }));
    expect(paths(view)).toEqual(['package.json', 'src/util.ts', 'src/util.test.ts', 'src/app.ts']);
    expect(view.stops.map((s) => s.role)).toEqual(['sensitive', 'code', 'test', 'code']);
    expect(view.stops[0]!.sensitive).toEqual([{ title: 'Adds dependency x 1, new to this repository', weight: 'close' }]);
    expect(view.stops[2]!.testOf).toBe('src/util.ts');
    expect(view.stops[3]!.imports).toEqual(['src/util.ts']);
  });

  it('never hides a flagged file in Skim, and puts a flagged file without lines in its turn', () => {
    const files: TourFile[] = [
      file('pnpm-lock.yaml', ['a\n', ['b\n', t(0)]]),
      { ...file('tool.bin', [null, ['x', t(1)]]), traced: null, origins: null, text: null, status: 'binary' },
      { ...file('logo.png', [null, ['x', t(1)]]), traced: null, origins: null, text: null, status: 'binary' },
      { ...file('blob.dat', [null, ['x', t(1)]]), traced: null, origins: null, text: null, status: 'binary' },
    ];
    const findings = [
      { path: 'pnpm-lock.yaml', line: null, turnIndex: 0, title: 'Lockfile changed without its manifest', weight: 'look' as const },
      { path: 'tool.bin', line: null, turnIndex: 1, title: 'Binary file added', weight: 'look' as const },
      { path: 'blob.dat', line: null, turnIndex: null, title: 'File over 1 MB', weight: 'look' as const },
      { path: 'missing.ts', line: 3, turnIndex: 0, title: 'Not in the change set', weight: 'close' as const },
    ];
    const view = buildTour(inputs(files, { findings }));
    expect(view.stops.map((s) => [s.key, s.group, s.role])).toEqual([
      ['pnpm-lock.yaml@t0', 't0', 'sensitive'],
      ['tool.bin@file', 't1', 'sensitive'],
      ['blob.dat@file', 'unknown', 'sensitive'],
      ['skim', 'skim', 'skim'],
    ]);
    expect(view.stops[1]!.items[0]).toMatchObject({ line: 0, reason: null });
    expect(view.stops.at(-1)!.items.map((i) => [i.path, i.reason])).toEqual([['logo.png', 'binary']]);
  });

  it('collects renames, formatting-only changes and generated files in Skim', () => {
    const files: TourFile[] = [
      { ...file('src/new-name.ts', ['a\n', ['a\n', t(0)]]), status: 'renamed', oldPath: 'src/old-name.ts', additions: 0, deletions: 0 },
      file('src/fmt.ts', ['f(a,b)\n', ['f(a, b)\n', t(0)]]),
      file('src/api.generated.ts', ['a\n', ['b\n', t(0)]]),
    ];
    const view = buildTour(inputs(files));
    expect(view.stops).toHaveLength(1);
    expect(view.stops[0]!.items.map((i) => [i.path, i.oldPath, i.reason])).toEqual([
      ['src/api.generated.ts', null, 'generated'],
      ['src/fmt.ts', null, 'formatting'],
      ['src/new-name.ts', 'src/old-name.ts', 'rename'],
    ]);
    expect(view.stops[0]!.turns).toEqual([0]);
    expect(view.stops[0]!.evidence.checks).toEqual([]);
  });

  it('gives every stop its evidence', () => {
    seq = 0;
    const events = [
      prompt('Do it'),
      started(0),
      call('src/a.ts#0'),
      asked('r1', 'src/a.ts#0', 'Edit src/a.ts'),
      decided('r1', 'once'),
      update('src/a.ts#0', 'completed', [{ type: 'diff', path: 'src/a.ts', oldText: 'a\n', newText: 'b\nc\n' }]),
      ...run('pnpm test', 0),
      ended(0),
    ];
    const coverage = tourCoverage({ status: 'measured', reason: null, outOfDate: false, files: [{ path: 'src/a.ts', measured: 2, untested: [[2, 2]], untestedCount: 1 }], notInReport: [] });
    const view = buildTour(inputs([file('src/a.ts', ['a\n', ['b\nc\n', t(0)]])], { facts: tourFacts(events), coverage }));
    expect(view.stops[0]!.evidence).toEqual({
      approval: 'Allow once by you: "Edit src/a.ts".',
      checks: ['Tests passed afterwards: pnpm test (turn 1).'],
      coverage: '1 line no test ran: 2.',
    });
  });

  it('marks stops reviewed, and changed since review once a new turn rewrites them', () => {
    const before = buildTour(inputs([file('src/a.ts', ['a\n', ['b\n', t(0)]]), file('src/b.ts', ['a\n', ['b\n', t(0)]])]));
    const marks = new Map(before.stops.map((s) => [s.key, s.fingerprint]));
    const same = buildTour(inputs([file('src/a.ts', ['a\n', ['b\n', t(0)]]), file('src/b.ts', ['a\n', ['b\n', t(0)]])], { facts: { ...noFacts(), marks } }));
    expect(same.stops.map((s) => s.state)).toEqual(['reviewed', 'reviewed']);
    expect(same.reviewed).toBe(2);
    const after = buildTour(inputs([file('src/a.ts', ['a\n', ['b\n', t(0)], ['c\n', t(1)]]), file('src/b.ts', ['a\n', ['b\n', t(0)]])], { facts: { ...noFacts(), marks } }));
    // Turn 2 rewrote the line turn 1 wrote: one stop (removed by turn 1, written by turn 2), changed since review.
    expect(after.stops.map((s) => [s.key, s.group, s.state])).toEqual([
      ['src/b.ts@t0', 't0', 'reviewed'],
      ['src/a.ts@t0', 't1', 'changed'],
    ]);
    expect(after.changed).toBe(1);
    expect(tourProgressLabel(after, 0)).toBe('Stop 1 of 2 · 1 reviewed · 1 changed since you reviewed');
  });

  it('keeps the fingerprint when only line numbers move', () => {
    const a = buildTour(inputs([file('src/a.ts', ['x\n', ['y\n', t(0)]])]));
    const b = buildTour(inputs([file('src/a.ts', ['top\nx\n', ['top\ny\n', t(0)]])]));
    expect(a.stops[0]!.fingerprint).toBe(b.stops[0]!.fingerprint);
  });

  it('cuts a tour beyond the limit and keeps Skim last', () => {
    const files = Array.from({ length: TOUR_LIMITS.stops + 1 }, (_, i) => file(`src/f${String(i).padStart(5, '0')}.ts`, ['a\n', ['b\n', t(0)]]));
    files.push(file('yarn.lock', ['a\n', ['b\n', t(0)]]));
    const view = buildTour(inputs(files));
    expect(view.stops).toHaveLength(TOUR_LIMITS.stops);
    expect(view.stops.at(-1)!.kind).toBe('skim');
    expect(view.notes).toEqual([`The tour shows ${TOUR_LIMITS.stops} of ${TOUR_LIMITS.stops + 2} stops; the others are still in the Files view.`]);
  });

  it('is empty for an empty change set', () => {
    expect(buildTour(inputs([]))).toEqual({ groups: [], stops: [], reviewed: 0, changed: 0, notes: [] });
  });
});

// ------------------------------------------------------------------------------------------------ navigation

describe('navigation and words', () => {
  it('steps within the tour', () => {
    expect(stepStop(3, 0, 1)).toBe(1);
    expect(stepStop(3, 2, 1)).toBeNull();
    expect(stepStop(3, 0, -1)).toBeNull();
    expect(stepStop(3, 2, -1)).toBe(1);
  });

  it('finds the next stop not reviewed, wrapping', () => {
    expect(nextOpenStop(['reviewed', 'unreviewed', 'changed'], 0)).toBe(1);
    expect(nextOpenStop(['unreviewed', 'reviewed', 'reviewed'], 1)).toBe(0);
    expect(nextOpenStop(['reviewed', 'reviewed'], 0)).toBeNull();
    expect(nextOpenStop(['changed'], 0)).toBe(0);
    expect(nextOpenStop([], 0)).toBeNull();
  });

  it('has words for groups and states', () => {
    expect(tourGroupTitle({ kind: 'turn', turnIndex: 2 })).toBe('Turn 3');
    expect(tourGroupTitle({ kind: 'user', turnIndex: null })).toBe('Your edits');
    expect(tourGroupTitle({ kind: 'unknown', turnIndex: null })).toBe('Turn unknown');
    expect(tourGroupTitle({ kind: 'skim', turnIndex: null })).toBe('Skim');
    expect(STOP_STATE_WORDS).toEqual({ unreviewed: 'Not reviewed', reviewed: 'Reviewed', changed: 'Changed since you reviewed' });
    expect(tourProgressLabel({ stops: [{} as never], reviewed: 1, changed: 0 }, null)).toBe('1 stop · 1 reviewed');
  });
});
