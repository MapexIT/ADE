import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CommandBlock, CommandRecord, CommandSearchResult, TerminalInfo } from '@ade/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CommandHistoryRepo, likePattern, outputToKeep, trigramQuery } from '../src/host/command-history.ts';
import { migrate, openDatabase, type Database } from '../src/host/db.ts';
import { COMMANDS_FIRST, filterFor, resultSections, searchRunning } from '../src/renderer/src/lib/command-search.ts';
import { terminalShortcut } from '../src/renderer/src/lib/terminal-shortcuts.ts';
import { removeTemp } from './cleanup.ts';

vi.mock('../src/renderer/src/lib/bridge.ts', () => ({ host: { on: () => undefined }, pty: { on: () => undefined }, main: () => undefined, platform: () => 'linux' }));

let db: Database;
const setup = (budget?: number) => {
  db = openDatabase(':memory:');
  migrate(db);
  return new CommandHistoryRepo(db, budget);
};
afterEach(() => {
  try {
    db.close();
  } catch {
    // closed by the test
  }
});
const rec = (command: string, output: string, more: Partial<CommandRecord> = {}): CommandRecord => ({ workspaceId: 'w1', sessionId: null, command, cwd: '/repo', exitCode: 0, terminalId: 't1', blockId: 'b1', durationMs: 5, output, ...more });
const names = (r: { found: { command: string }[] }) => r.found.map((f) => f.command);
const outputs = () => Number(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM command_output')?.n);

describe('SM-11 what commands printed', () => {
  it('is found by any part of a word, in any case, with its lines', () => {
    const h = setup();
    h.record(rec('pnpm dev', 'ready\nError: listen EADDRINUSE :::3000\n', { exitCode: 1 }));
    h.record(rec('ls', 'README.md\nsmørrebrød.TXT\n'));
    const { found, more } = h.byOutput({ query: 'addrinu' });
    expect(more).toBe(false);
    expect(found).toMatchObject([{ command: 'pnpm dev', runCount: 1, lineCount: 1, lines: [{ n: 2, text: 'Error: listen EADDRINUSE :::3000', ranges: [[15, 22]] }], runs: [{ exitCode: 1, durationMs: 5, terminalId: 't1', blockId: 'b1', hasOutput: true }] }]);
    expect(names(h.byOutput({ query: 'SMØRREBRØD' }))).toEqual(['ls']);
    expect(names(h.byOutput({ query: 'pnpm 3000' }))).toEqual(['pnpm dev']);
    expect(names(h.byOutput({ query: 'ready 3000' }))).toEqual([]);
    expect(names(h.byOutput({ query: '' }))).toEqual([]);
    expect(h.output(found[0]!.runs[0]!.id!)).toEqual({ output: 'ready\nError: listen EADDRINUSE :::3000', truncated: false });
    expect(h.output('gone')).toBeNull();
  });

  it('finds words of one or two letters, and text SQLite would read as a pattern', () => {
    const h = setup();
    h.record(rec('a', 'ok 7\n'));
    h.record(rec('b', 'say "hi" 100% a_b *x\n'));
    expect(names(h.byOutput({ query: '7' }))).toEqual(['a']);
    for (const q of ['100%', 'a_b', '"say \\"', '*x']) expect([q, names(h.byOutput({ query: q }))]).toEqual([q, q.includes('\\') ? [] : ['b']]);
    expect(names(h.byOutput({ query: '"hi"' }))).toEqual(['b']);
    expect(names(h.byOutput({ query: 'NOT OR' }))).toEqual([]);
  });

  it('lists a command once, with its runs newest first', () => {
    const h = setup();
    h.record(rec('test', 'fail one\n', { exitCode: 1 }));
    h.record(rec('test', 'fail two\n', { exitCode: 1 }));
    h.record(rec('test', 'all well\n'));
    const [f, ...rest] = h.byOutput({ query: 'fail' }).found;
    expect(rest).toEqual([]);
    expect([f!.runCount, f!.lines[0]!.text]).toEqual([2, 'fail two']);
    expect(h.byCommand({ query: 'test' }).found[0]).toMatchObject({ runCount: 3, runs: [{ exitCode: 0 }, { exitCode: 1 }, { exitCode: 1 }] });
    expect(h.byCommand({ query: 'test', failed: true }).found[0]!.runCount).toBe(2);
  });

  it('keeps to the repository, the terminal and failed runs', () => {
    const h = setup();
    h.record(rec('one', 'needle'));
    h.record(rec('two', 'needle', { workspaceId: 'w2', terminalId: 't2', exitCode: 2 }));
    expect(names(h.byOutput({ query: 'needle' }))).toEqual(['two', 'one']);
    expect(names(h.byOutput({ query: 'needle', workspaceId: 'w1' }))).toEqual(['one']);
    expect(names(h.byOutput({ query: 'needle', terminalId: 't2' }))).toEqual(['two']);
    expect(names(h.byOutput({ query: 'needle', failed: true }))).toEqual(['two']);
    expect(names(h.byCommand({ query: '', terminalId: 't1' }))).toEqual(['one']);
  });

  it('finds commands by their words in any order, also with letters outside a-z', () => {
    const h = setup();
    h.record(rec('git commit --amend', ''));
    h.record(rec('echo ÆBLE', ''));
    expect(names(h.byCommand({ query: 'amend git' }))).toEqual(['git commit --amend']);
    expect(names(h.byCommand({ query: 'æble' }))).toEqual(['echo ÆBLE']);
    expect(names(h.byCommand({ query: 'øble' }))).toEqual([]);
    expect(likePattern('a%æ')).toBe('%a\\%_%');
    expect(trigramQuery(['ab', 'a"bc'])).toBe('"a""b" AND """bc"');
    expect(trigramQuery(['ab'])).toBeNull();
  });

  it('goes with the command, the terminal and the switch in Settings', () => {
    const h = setup();
    h.record(rec('one', 'needle'));
    h.record(rec('two', 'needle', { terminalId: 't2' }));
    h.record(rec('off', 'needle'), false);
    h.record(rec('claude --continue', 'needle'));
    expect(outputs()).toBe(2);
    h.clear('w1', ['one']);
    expect(names(h.byOutput({ query: 'needle' }))).toEqual(['two']);
    h.forgetOutput('t2');
    expect(names(h.byOutput({ query: 'needle' }))).toEqual([]);
    expect(names(h.byCommand({ query: 'two' }))).toEqual(['two']);
    h.record(rec('three', 'needle'));
    h.forgetOutput();
    expect(outputs()).toBe(0);
    db.exec("INSERT INTO command_output_fts(command_output_fts) VALUES('integrity-check')");
  });

  it('drops the oldest output when there is too much, and keeps the commands', () => {
    const h = setup(100);
    for (const c of ['one', 'two', 'three']) h.record(rec(c, `${c} ${'x'.repeat(40)}`));
    expect(names(h.byOutput({ query: 'xxx' }))).toEqual(['three', 'two']);
    expect(names(h.byCommand({ query: '' })).sort()).toEqual(['one', 'three', 'two']);
  });

  it('masks secrets and keeps the line numbers', () => {
    const token = `ghp_${'a1B2'.repeat(10)}`;
    expect(outputToKeep(`one\r\nDB_PASSWORD=hunter22x\r\ntoken ${token}\r\nhttps://me:pw12345@host/\r\nlast\r\n`).split('\n')).toEqual(['one', 'DB_PASSWORD=[redacted]', 'token [redacted]', 'https://me:[redacted]@host/', 'last']);
  });

  it('is there after a restart, and answers at once in a large history', () => {
    const root = mkdtempSync(join(tmpdir(), 'ade-search-'));
    const path = join(root, 'ade.db');
    db = openDatabase(path);
    migrate(db);
    const h = new CommandHistoryRepo(db);
    const line = (i: number) => `src/file-${i % 97}.ts(${i},7): error TS${2000 + (i % 800)}: something is not assignable ${(i * 2654435761) % 1e9}\n`;
    db.transaction(() => {
      for (let i = 0; i < 300; i++) h.record(rec(`build ${i}`, Array.from({ length: 300 }, (_, l) => line(i * 300 + l)).join('') + (i === 3 ? 'the needle in it\n' : '')));
    });
    db.close();
    db = openDatabase(path);
    migrate(db);
    const again = new CommandHistoryRepo(db);
    const started = performance.now();
    expect(names(again.byOutput({ query: 'needle' }))).toEqual(['build 3']);
    expect(names(again.byOutput({ query: 'zebra' }))).toEqual([]);
    const ms = performance.now() - started;
    // Without the index both searches would read all 8 MB; the bound is generous for a busy computer.
    expect(ms).toBeLessThan(200);
    db.close();
    removeTemp(root);
  }, 60_000);
});

describe('SM-11 the lists', () => {
  const terminal = { id: 't1', cwd: '/repo', sessionId: null } as TerminalInfo;
  const block = (command: string, output: string): CommandBlock => ({ id: 'b9', command, cwd: null, startedAt: 1, endedAt: null, exitCode: null, output, truncated: false });
  const item = (command: string) => ({ source: 'terminal' as const, command, runs: [], runCount: 1, lines: [], lineCount: 0 });
  const found = (over: Partial<CommandSearchResult>): CommandSearchResult => ({ commands: [], outputs: [], commandsMore: false, outputsMore: false, saved: [], ...over });
  const none = { commands: [], outputs: [] };

  it('finds commands that still run, but not what an agent CLI drew', () => {
    const live = searchRunning([{ terminal, block: block('pnpm dev', 'Local: http://localhost:5173/\n') }, { terminal, block: block('claude', 'localhost\n') }], { query: 'localhost' });
    expect(live.outputs.map((o) => o.command)).toEqual(['pnpm dev']);
    expect(searchRunning([{ terminal, block: block('pnpm dev', '') }], { query: 'dev', failed: true })).toEqual(none);
  });

  it('shows a command found both ways once, and in Output when only that is asked for', () => {
    const both = found({ commands: [item('a')], outputs: [item('a'), item('b')], saved: [item('s')] });
    expect(resultSections(both, none, 'all', false).map((s) => [s.key, s.items.map((i) => i.command)])).toEqual([['command', ['a']], ['output', ['b']], ['saved', ['s']]]);
    expect(resultSections(both, none, 'output', false).map((s) => [s.key, s.items.map((i) => i.command)])).toEqual([['output', ['a', 'b']]]);
    expect(resultSections(both, none, 'command', false).map((s) => s.key)).toEqual(['command', 'saved']);
  });

  it('leaves room for the output until every command is asked for', () => {
    const many = found({ commands: Array.from({ length: 50 }, (_, i) => item(`c${i}`)), outputs: [item('o')] });
    expect(resultSections(many, none, 'all', false)[0]).toMatchObject({ count: 50, items: { length: COMMANDS_FIRST } });
    expect(resultSections(many, none, 'all', true)[0]!.items).toHaveLength(50);
    expect(resultSections({ ...many, outputs: [] }, none, 'all', false)[0]!.items).toHaveLength(50);
  });

  it('filters the block by a word its output has', () => {
    expect(filterFor('pnpm dev', 'listen EADDRINUSE\n', 'pnpm eaddrinuse')).toBe('eaddrinuse');
    expect(filterFor('pnpm dev', 'fine\n', 'pnpm')).toBeNull();
  });

  it('has Ctrl Shift F', () => {
    const key = { ctrlKey: true, metaKey: false, shiftKey: true, altKey: false, key: 'F' };
    expect(terminalShortcut(key)).toBe('history');
    expect(terminalShortcut({ ...key, shiftKey: false })).toBeNull();
  });
});
