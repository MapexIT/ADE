import { describe, expect, it } from 'vitest';
import {
  commandLineAt,
  destructiveReason,
  draftedCommand,
  extractShellCommands,
  findSecrets,
  inlineViewFor,
  isMultiLinePaste,
  parseTestSummary,
} from '../src/renderer/src/lib/terminal-intel.ts';

describe('SM-09 and SM-10 suggested commands', () => {
  it('finds shell blocks and strips prompts, ignoring other languages and comments', () => {
    const reply = 'Run this:\n```bash\n$ pnpm test --run\n```\nand in code:\n```ts\nconst a = 1;\n```\n```powershell\nPS C:\\> Get-ChildItem\n# a comment\n```';
    expect(extractShellCommands(reply)).toEqual(['pnpm test --run', 'Get-ChildItem']);
  });

  it('reads a drafted command from a block or the first line', () => {
    expect(draftedCommand('```sh\nls -la\n```')).toBe('ls -la');
    expect(draftedCommand('`git status`\nThis shows changes.')).toBe('git status');
    expect(draftedCommand('')).toBeNull();
  });
});

describe('SM-14 guard rails', () => {
  it('flags destructive commands and not ordinary ones', () => {
    expect(destructiveReason('rm -rf node_modules')).toBe('deletes files recursively or by force');
    expect(destructiveReason('git push --force origin main')).toBe('rewrites the remote branch');
    expect(destructiveReason('git reset --hard HEAD~1')).toBe('throws away uncommitted changes');
    expect(destructiveReason('Remove-Item .\\build -Recurse -Force')).toBe('deletes files recursively');
    expect(destructiveReason('psql -c "DROP TABLE users"')).toBe('deletes database data');
    expect(destructiveReason('git push origin main')).toBeNull();
    expect(destructiveReason('rm notes.txt')).toBeNull();
    expect(destructiveReason('pnpm test')).toBeNull();
    expect(destructiveReason('format D: /q')).toBe('formats a drive');
    for (const c of ['dotnet format MyApp.sln', 'pnpm format src', 'please format this file']) expect(destructiveReason(c)).toBeNull();
  });

  it('spots multi-line pastes and secrets', () => {
    expect(isMultiLinePaste('ls\n')).toBe(false);
    expect(isMultiLinePaste('cd a\nrm b\n')).toBe(true);
    expect(findSecrets(`token ${'ghp_'}${'a'.repeat(36)} and key AKIA${'B'.repeat(16)}`)).toEqual(['an AWS access key', 'a GitHub token']);
    expect(findSecrets('-----BEGIN OPENSSH PRIVATE KEY-----')).toEqual(['a private key']);
    expect(findSecrets('Tests 3 passed')).toEqual([]);
  });
});

describe('SM-12 inline viewers and test summaries', () => {
  it('parses vitest, jest, pytest, dotnet and go output', () => {
    expect(parseTestSummary(' × src/a.test.ts > adds 3ms\n Test Files  1 failed (1)\n      Tests  1 failed | 4 passed (5)')).toEqual({
      framework: 'vitest',
      passed: 4,
      failed: 1,
      skipped: 0,
      failures: ['src/a.test.ts > adds'],
    });
    expect(parseTestSummary('  ● math › adds\nTests:       1 failed, 2 passed, 3 total')).toMatchObject({ framework: 'jest', failed: 1, passed: 2, failures: ['math › adds'] });
    expect(parseTestSummary('FAILED tests/test_a.py::test_x - assert\n===== 1 failed, 3 passed in 0.12s =====')).toMatchObject({ framework: 'pytest', failed: 1, passed: 3, failures: ['tests/test_a.py::test_x'] });
    expect(parseTestSummary('  Failed Demo.Tests.Adds [12 ms]\nFailed!  - Failed:     1, Passed:     5, Skipped:     0, Total:     6')).toMatchObject({ framework: 'dotnet', failed: 1, passed: 5, failures: ['Demo.Tests.Adds'] });
    expect(parseTestSummary('--- FAIL: TestAdd (0.00s)\n--- PASS: TestSub (0.00s)\nFAIL\tdemo\t0.01s')).toMatchObject({ framework: 'go', failed: 1, passed: 1, failures: ['TestAdd'] });
    expect(parseTestSummary('hello')).toBeNull();
  });

  it('chooses JSON, CSV, Markdown, image and test views', () => {
    expect(inlineViewFor('cat data.json', '{"a": [1, 2]}')).toEqual({ kind: 'json', value: { a: [1, 2] } });
    expect(inlineViewFor('cat people.csv', 'name,age\n"Smith, J",40')).toEqual({ kind: 'csv', rows: [['name', 'age'], ['Smith, J', '40']] });
    expect(inlineViewFor('cat README.md', '# Title\nText')).toEqual({ kind: 'markdown', source: '# Title\nText' });
    expect(inlineViewFor('open docs/diagram.png', '')).toEqual({ kind: 'image', path: 'docs/diagram.png' });
    expect(inlineViewFor('pnpm test', 'Tests  2 passed (2)')).toMatchObject({ kind: 'tests' });
    expect(inlineViewFor('echo hi', 'hi')).toBeNull();
  });
});

describe('SM-12 JSON after a shell echo', () => {
  it('finds JSON on the last lines', () => {
    expect(inlineViewFor('node -e x', 'PS C:\repo> node -e x\n{"ok":true}')).toEqual({ kind: 'json', value: { ok: true } });
  });
});

describe('CR-06 test summaries: more than one report', () => {
  it('adds up every project of a dotnet test run, not just the first', () => {
    const out = [
      'Passed!  - Failed:     0, Passed:     5, Skipped:     0, Total:     5, Duration: 40 ms - Core.Tests.dll (net8.0)',
      '  Failed Api.Tests.Rejects [3 ms]',
      'Failed!  - Failed:     2, Passed:     3, Skipped:     1, Total:     6, Duration: 50 ms - Api.Tests.dll (net8.0)',
    ].join('\r\n');
    expect(parseTestSummary(out)).toMatchObject({ framework: 'dotnet', failed: 2, passed: 8, skipped: 1, failures: ['Api.Tests.Rejects'] });
  });

  it('reads the summary of pytest -q, which has no rule around it', () => {
    expect(parseTestSummary('..F.\r\nFAILED tests/test_a.py::test_x - assert 1 == 2\r\n1 failed, 3 passed in 0.12s\r\n')).toMatchObject({ framework: 'pytest', failed: 1, passed: 3, failures: ['tests/test_a.py::test_x'] });
  });
});

describe('SM-14 guard rails: commands it missed', () => {
  it.each(['rm --recursive --force build', 'rm --force notes.txt', 'rm -r --force build', 'git restore .', 'git restore -- .'])('asks before %j', (command) => {
    expect(destructiveReason(command)).not.toBeNull();
  });

  it('still lets ordinary commands through', () => {
    expect(destructiveReason('git restore --staged .')).toBeNull();
    expect(destructiveReason('rm notes.txt')).toBeNull();
  });

  it('treats a paste with carriage returns only as several lines', () => {
    expect(isMultiLinePaste('echo one\recho two')).toBe(true);
    expect(isMultiLinePaste('echo one\r')).toBe(false);
  });
});

describe('SM-14 guard rails: a command longer than the terminal is wide', () => {
  /** A 20-column terminal: `$ git push --force origin main` wraps after `--f`. */
  const buffer = (rows: string[], wrappedFrom: number) => ({
    baseY: 0,
    cursorY: rows.length - 1,
    getLine: (y: number) => (rows[y] === undefined ? undefined : { isWrapped: y >= wrappedFrom, translateToString: (trim?: boolean) => (trim ? rows[y]!.trimEnd() : rows[y]!) }),
  });

  it('reads every row of the wrapped line, so the guard sees the whole command', () => {
    const b = buffer(['$ ls', 'a.txt b.txt         ', '$ git push --force o', 'rigin main          '], 3);
    expect(commandLineAt(b)).toBe('$ git push --force origin main');
    expect(destructiveReason(commandLineAt(b))).not.toBeNull();
  });

  it('reads one row when the line fits', () => {
    expect(commandLineAt(buffer(['$ ls', '$ rm -rf build      '], 9))).toBe('$ rm -rf build');
  });
});
