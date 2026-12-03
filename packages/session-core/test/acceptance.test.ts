import type { SessionEvent } from '@ade/contracts';
import { describe, expect, it } from 'vitest';
import {
  acceptanceChipText,
  acceptanceFrom,
  acceptanceLandWarning,
  acceptanceOpenLines,
  buildView,
  changedLinesIn,
  criteriaFrom,
  evidenceRequest,
  filteredCommand,
  findTestName,
  judgeCitation,
  parseCriteria,
  parseEvidenceBlock,
  runCovers,
  sessionSeen,
  tellAgentText,
  typedCriteria,
  type CitationFacts,
  type Judged,
} from '../src/acceptance.ts';

let seq = 0;
const ev = (e: Record<string, unknown>): SessionEvent => ({ sessionId: 's', seq: seq++, ts: '2026-12-03T10:00:00Z', ...e }) as SessionEvent;
const facts = (over: Partial<CitationFacts> = {}): CitationFacts => ({ text: null, baseText: null, runs: [], lastChange: null, ...over });

describe('criteria', () => {
  it('reads list items under the heading of a work item description', () => {
    const description = '## Story\nAs a user I want...\n\n## Acceptance criteria\n- Logs in with email\n* [ ] Shows an error on a **wrong** password\n1. Locks after 5 tries\n\nNotes below\n## Notes\n- not a criterion';
    expect(criteriaFrom(description)).toEqual(['Logs in with email', 'Shows an error on a wrong password', 'Locks after 5 tries']);
  });

  it('reads one per line when there is no list, up to the first blank line', () => {
    expect(criteriaFrom('Fix it.\r\n\r\n**Acceptance criteria:**\r\nFirst thing\r\nSecond thing\r\n\r\nThis is task T1 of the plan.')).toEqual(['First thing', 'Second thing']);
  });

  it('reads an inline criterion and nothing when there is no section', () => {
    expect(criteriaFrom('Acceptance criteria: the page loads')).toEqual(['the page loads']);
    expect(criteriaFrom('Just do the thing')).toEqual([]);
  });

  it('keeps at most 30 and caps each one', () => {
    const many = Array.from({ length: 40 }, (_, i) => `- item ${i + 1}`).join('\n');
    expect(parseCriteria(many)).toHaveLength(30);
    expect(parseCriteria(`- ${'x'.repeat(900)}`)[0]).toHaveLength(500);
    expect(typedCriteria('a\n\n- b\n 3. c ')).toEqual(['a', 'b', 'c']);
  });

  it('reads a Plan task brief as the prompt starts with it', () => {
    const prompt = 'Add the parser.\n\n### Acceptance criteria\n- parses YAML\n- rejects tabs\n\nThis is task T1 of the plan "P": Parser.';
    expect(criteriaFrom(prompt)).toEqual(['parses YAML', 'rejects tabs']);
  });
});

describe('evidence block', () => {
  it('maps a well-formed block by number', () => {
    const text = 'Done.\n\n```ade-evidence\n1. test: test/login.test.ts :: logs in with email\n2. code: src/login.ts:10-24\n3. not done: needs the lockout design\n```\n';
    expect(parseEvidenceBlock(text)).toEqual({
      found: true,
      entries: [
        { number: 1, citation: { kind: 'test', file: 'test/login.test.ts', name: 'logs in with email' } },
        { number: 2, citation: { kind: 'code', file: 'src/login.ts', from: 10, to: 24 } },
        { number: 3, citation: { kind: 'not-done', reason: 'needs the lockout design' } },
      ],
    });
  });

  it('reads the other citation shapes and marks malformed lines with the line', () => {
    const text = '~~~ade-evidence\r\n1) code `src/a.ts#L3-L5`\r\n2: test src/a.test.ts > "suite > case"\r\n3. code: src/b.ts line 7\r\n4. it works, trust me\r\n5. test: no-separator here\r\nunnumbered line\r\n~~~';
    const { entries } = parseEvidenceBlock(text);
    expect(entries.map((e) => e.citation)).toEqual([
      { kind: 'code', file: 'src/a.ts', from: 3, to: 5 },
      { kind: 'test', file: 'src/a.test.ts', name: 'suite > case' },
      { kind: 'code', file: 'src/b.ts', from: 7, to: 7 },
      { kind: 'unreadable', line: '4. it works, trust me' },
      { kind: 'unreadable', line: '5. test: no-separator here' },
    ]);
  });

  it('takes the last block, and the later line for a repeated number', () => {
    const text = '```ade-evidence\n1. not done: first\n```\nthen\n```ade-evidence\n1. not done: second\n1. not done: third\n```';
    expect(parseEvidenceBlock(text).entries).toEqual([{ number: 1, citation: { kind: 'not-done', reason: 'third' } }]);
  });

  it('says when there is no block', () => {
    expect(parseEvidenceBlock('All done, tests pass.\n```ts\nconst a = 1;\n```')).toEqual({ found: false, entries: [] });
  });

  it('the request names the block and every criterion', () => {
    const text = evidenceRequest(['one', 'two']);
    expect(text).toContain('1. one\n2. two');
    expect(text).toContain('```ade-evidence');
    expect(parseEvidenceBlock(text).found).toBe(true);
  });
});

describe('judging a citation', () => {
  const testText = "import test from 'node:test';\r\ntest('logs in', () => {});\r\n";
  const cite = { kind: 'test', file: 'test/x.test.ts', name: 'logs in' } as const;

  it('reads Citation broken when the test file or the test name is missing', () => {
    expect(judgeCitation(cite, facts())).toMatchObject({ status: 'broken', detail: 'Citation broken: test/x.test.ts not found' });
    expect(judgeCitation({ ...cite, name: 'logs out' }, facts({ text: testText }))).toMatchObject({ status: 'broken', detail: 'Citation broken: test "logs out" not found in test/x.test.ts' });
  });

  it('reads Test not run, Shown, out of date and Test failed by the order of runs and changes', () => {
    expect(judgeCitation(cite, facts({ text: testText }))).toMatchObject({ status: 'not-run', target: { path: 'test/x.test.ts', line: 2 } });
    const pass = { command: 'node --test test/x.test.ts', ok: true, result: 'exit 0', seq: 10 };
    expect(judgeCitation(cite, facts({ text: testText, runs: [pass], lastChange: 5 }))).toMatchObject({ status: 'shown', detail: 'Shown: node --test test/x.test.ts (exit 0) passed after the last change.' });
    expect(judgeCitation(cite, facts({ text: testText, runs: [pass], lastChange: 12 }))).toMatchObject({ status: 'stale' });
    const fail = { command: 'pnpm vitest run test/x.test.ts', ok: false, result: 'exit 1', seq: 14 };
    expect(judgeCitation(cite, facts({ text: testText, runs: [pass, fail], lastChange: 12 }))).toMatchObject({ status: 'failed', detail: 'Test failed: pnpm vitest run test/x.test.ts (exit 1).' });
    const other = { command: 'node --test test/other.test.ts', ok: false, result: 'exit 1', seq: 20 };
    expect(judgeCitation(cite, facts({ text: testText, runs: [pass, other], lastChange: 5 }))).toMatchObject({ status: 'shown' });
  });

  it('counts a whole-suite test command and a run naming the file', () => {
    expect(runCovers('pnpm test', 'test/x.test.ts')).toBe(true);
    expect(runCovers('npx vitest run x.test.ts', 'test/x.test.ts')).toBe(true);
    expect(runCovers('C:\\node.exe --test test\\x.test.ts', 'test/x.test.ts')).toBe(true);
    expect(runCovers('npx vitest run test/y.test.ts', 'test/x.test.ts')).toBe(false);
    expect(runCovers('ls -la', 'test/x.test.ts')).toBe(false);
  });

  it('checks cited code lines, CRLF normalised, and says which lines the session changed', () => {
    const base = 'a\nb\nc\n';
    const now = 'a\r\nB\r\nc\r\nd\r\n';
    const code = (from: number, to: number) => ({ kind: 'code', file: 'src/a.ts', from, to }) as const;
    expect(judgeCitation(code(3, 9), facts({ text: now, baseText: base }))).toMatchObject({ status: 'broken', detail: 'Citation broken: lines 3–9 not found in src/a.ts (4 lines)' });
    expect(judgeCitation(code(1, 1), facts({ text: now, baseText: base }))).toMatchObject({ status: 'code-only', detail: 'Code cited only: line 1 of src/a.ts, existing code.', target: { changed: false } });
    expect(judgeCitation(code(1, 4), facts({ text: now, baseText: base }))).toMatchObject({ detail: 'Code cited only: lines 1–4 of src/a.ts, 2 of them added or changed by this session.', target: { line: 1, changed: true } });
    expect(judgeCitation(code(1, 1), facts())).toMatchObject({ status: 'broken', detail: 'Citation broken: src/a.ts not found' });
    expect(changedLinesIn(null, 'x\ny\n', 1, 2)).toBe(2);
  });

  it('reads not done and unreadable entries', () => {
    expect(judgeCitation({ kind: 'not-done', reason: '' }, facts())).toMatchObject({ status: 'not-done', detail: 'Agent says not done: no reason given.' });
    expect(judgeCitation({ kind: 'unreadable', line: '4. hm' }, facts())).toMatchObject({ status: 'unreadable', detail: 'Could not read: 4. hm' });
  });

  it('finds a test by its last name part', () => {
    expect(findTestName("describe('suite', () => {\n  it('case', () => {});\n});", 'suite > case')).toBe(2);
  });
});

describe('the fold and the view', () => {
  it('keeps evidence and ticks of unchanged criteria when criteria are edited', () => {
    const events = [
      ev({ type: 'acceptance.set', criteria: ['a', 'b', 'c'], source: 'work-item' }),
      ev({ type: 'acceptance.evidence', turnId: 't', turnIndex: 0, found: true, entries: [{ number: 1, citation: { kind: 'not-done', reason: 'x' } }, { number: 2, citation: { kind: 'not-done', reason: 'y' } }] }),
      ev({ type: 'acceptance.checked', number: 3, on: true, note: 'tried it' }),
      ev({ type: 'acceptance.checked', number: 1, on: true, note: null }),
      ev({ type: 'acceptance.checked', number: 1, on: false, note: null }),
      ev({ type: 'acceptance.set', criteria: ['a', 'B', 'c', 'd'], source: 'typed' }),
    ];
    const fold = acceptanceFrom(events);
    expect(fold.criteria).toEqual(['a', 'B', 'c', 'd']);
    expect(fold.evidence?.entries.map((e) => e.number)).toEqual([1]);
    expect([...fold.checks.keys()]).toEqual([3]);
  });

  it('reads every state, counts shown and words the chip and the land warning', () => {
    const fold = acceptanceFrom([
      ev({ type: 'acceptance.set', criteria: ['one', 'two', 'three', 'four'], source: 'prompt' }),
      ev({
        type: 'acceptance.evidence',
        turnId: 't',
        turnIndex: 2,
        found: true,
        entries: [
          { number: 1, citation: { kind: 'test', file: 'a.test.ts', name: 'x' } },
          { number: 2, citation: { kind: 'code', file: 'gone.ts', from: 1, to: 2 } },
          { number: 3, citation: { kind: 'not-done', reason: 'later' } },
        ],
      }),
      ev({ type: 'acceptance.checked', number: 3, on: true, note: 'did it by hand' }),
    ]);
    const judged = new Map<number, Judged>([
      [1, { status: 'shown', detail: 'Shown: x.', target: { path: 'a.test.ts', line: 1, changed: false } }],
      [2, judgeCitation({ kind: 'code', file: 'gone.ts', from: 1, to: 2 }, facts())],
      [3, judgeCitation({ kind: 'not-done', reason: 'later' }, facts())],
    ]);
    const view = buildView(fold, judged);
    expect(view.criteria.map((c) => c.status)).toEqual(['shown', 'broken', 'checked', 'no-answer']);
    expect(view.criteria[2]).toMatchObject({ underlying: 'not-done', note: 'did it by hand', detail: 'Checked by you: did it by hand' });
    expect(view.criteria[3]!.detail).toBe('No answer: the evidence block has no line for this criterion.');
    expect(view).toMatchObject({ shown: 2, evidence: 'found', evidenceTurn: 2, citedTests: 1, source: 'prompt' });
    expect(acceptanceChipText(view)).toBe('Acceptance: 2 of 4 shown');
    expect(acceptanceChipText(null)).toBe('No criteria');
    expect(acceptanceOpenLines(view)).toEqual(['Criterion 2 (Citation broken): two', 'Criterion 4 (No answer): four']);
    expect(acceptanceLandWarning(view)).toBe('2 acceptance criteria are not shown: Criterion 2 (Citation broken): two; Criterion 4 (No answer): four.');
    expect(tellAgentText(view)).toContain('2. two (Citation broken: gone.ts not found)');
  });

  it('says No evidence block found after a reply without one', () => {
    const fold = acceptanceFrom([ev({ type: 'acceptance.set', criteria: ['one'], source: 'typed' }), ev({ type: 'acceptance.evidence', turnId: 't', turnIndex: 0, found: false, entries: [] })]);
    const view = buildView(fold, new Map());
    expect(view.evidence).toBe('missing');
    expect(view.criteria[0]!.detail).toBe('No answer: no evidence block found in the last reply.');
  });
});

describe('what ADE saw across turns', () => {
  it('keeps every turn’s commands and reported edits, with repository paths', () => {
    seq = 0;
    const events = [
      ev({ type: 'turn.started', turnId: 't1', index: 0 }),
      ev({ type: 'tool.call', toolCallId: 'e1', title: 'Edit', kind: 'edit', status: 'completed', content: [{ type: 'diff', path: '/w/src/a.ts', oldText: 'a', newText: 'b' }], locations: [] }),
      ev({ type: 'command.started', terminalId: 'x', command: 'node --test a.test.mjs', cwd: '/w' }),
      ev({ type: 'command.exited', terminalId: 'x', exitCode: 0, signal: null, output: '', truncated: false, killed: false }),
      ev({ type: 'turn.ended', turnId: 't1', stopReason: 'end_turn', usage: null }),
      ev({ type: 'run.finished', runId: 'r1', exitCode: 1 }),
      ev({ type: 'turn.started', turnId: 't2', index: 1 }),
      ev({ type: 'tool.call', toolCallId: 'e2', title: 'Edit', kind: 'edit', status: 'completed', content: [{ type: 'diff', path: 'src/a.ts', oldText: 'b', newText: 'c' }], locations: [] }),
      ev({ type: 'turn.ended', turnId: 't2', stopReason: 'end_turn', usage: null }),
    ];
    const seen = sessionSeen(events, ['/w']);
    expect(seen.commands).toEqual([{ command: 'node --test a.test.mjs', ok: true, result: 'exit 0', seq: 3 }]);
    expect(seen.turns.map((t) => [t.turnId, t.endSeq, [...t.edits]])).toEqual([
      ['t1', 4, [['src/a.ts', 1]]],
      ['t2', 8, [['src/a.ts', 7]]],
    ]);
    expect(seen.runs).toEqual([{ runId: 'r1', exitCode: 1, seq: 5 }]);
  });
});

describe('Run cited tests filters', () => {
  const t = [{ file: 'test/x.test.ts', name: 'suite > logs in (ok)' }];
  it('narrows Vitest, Jest, Node and pytest, and runs the rest as configured', () => {
    expect(filteredCommand(['pnpm', 'vitest', 'run'], t)).toEqual({ argv: ['pnpm', 'vitest', 'run', 'test/x.test.ts', '-t', 'logs in \\(ok\\)'], filtered: true });
    expect(filteredCommand(['C:\\bin\\node.exe', '--test'], t)).toEqual({ argv: ['C:\\bin\\node.exe', '--test', '--test-name-pattern=logs in \\(ok\\)', 'test/x.test.ts'], filtered: true });
    expect(filteredCommand(['python', '-m', 'pytest'], t).filtered).toBe(true);
    expect(filteredCommand(['npm', 'test'], t)).toEqual({ argv: ['npm', 'test'], filtered: false });
  });
});
