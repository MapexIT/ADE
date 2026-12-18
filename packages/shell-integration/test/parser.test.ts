import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CommandBlock } from '@ade/contracts';
import { describe, expect, it } from 'vitest';
import { BlockBuilder, decodeCommandLine, DEFAULT_SCRIPTS_DIR, fileUrlToPath, parseExitCode, ShellIntegrationParser, shellKindOf, smartLaunch, stripAnsi, type ShellEvent } from '../src/index.ts';

const OSC = (body: string, st: 'bel' | 'st' = 'bel') => `\x1b]${body}${st === 'bel' ? '\x07' : '\x1b\\'}`;

/** A recorded bash session: prompt, `echo hi` (exit 0), prompt, `false` (exit 1), prompt. */
const BASH_RECORDING = [
  OSC('133;D;0'),
  OSC('7;file://box/home/dev/repo'),
  OSC('133;A'),
  'dev@box:~/repo$ ',
  OSC('133;B'),
  'echo hi\r\n',
  OSC('633;E;echo hi'),
  OSC('133;C'),
  'hi\r\n',
  OSC('133;D;0'),
  OSC('7;file://box/home/dev/repo'),
  OSC('133;A'),
  'dev@box:~/repo$ ',
  OSC('133;B'),
  'false\r\n',
  OSC('633;E;false'),
  OSC('133;C'),
  OSC('133;D;1'),
  OSC('133;A'),
  '$ ',
  OSC('133;B'),
].join('');

/** A recorded PowerShell session with ESC \ terminators and a Windows cwd. */
const PWSH_RECORDING = [
  OSC('7;file://localhost/C:/Users/dev/repo', 'st'),
  OSC('133;A', 'st'),
  'PS C:\\Users\\dev\\repo> ',
  OSC('133;B', 'st'),
  OSC('633;E;Get-Item x\\x3b exit 3', 'st'),
  OSC('133;C', 'st'),
  '\x1b[31mGet-Item: Cannot find path\x1b[0m\r\n',
  OSC('133;D;3', 'st'),
].join('');

function run(recording: string, chunkSize: number) {
  const parser = new ShellIntegrationParser();
  const blocks: CommandBlock[] = [];
  let t = 0;
  const builder = new BlockBuilder((b) => b.endedAt !== null && blocks.push(b), () => (t += 10));
  const events: ShellEvent[] = [];
  for (let i = 0; i < recording.length; i += chunkSize) {
    for (const e of parser.feed(recording.slice(i, i + chunkSize))) {
      events.push(e);
      builder.push(e);
    }
  }
  return { events, blocks, builder };
}

describe('ShellIntegrationParser', () => {
  it.each([1, 3, 7, 1000])('parses a bash recording fed in chunks of %i', (size) => {
    const { blocks, builder } = run(BASH_RECORDING, size);
    expect(blocks.map((b) => [b.command, b.exitCode, b.output.trim()])).toEqual([
      ['echo hi', 0, 'hi'],
      ['false', 1, ''],
    ]);
    expect(blocks[0]?.cwd).toBe('/home/dev/repo');
    expect(builder.integrated).toBe(true);
  });

  it('parses a PowerShell recording with ST terminators and escaped command lines', () => {
    const { blocks, builder } = run(PWSH_RECORDING, 5);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({ command: 'Get-Item x; exit 3', exitCode: 3, cwd: 'C:/Users/dev/repo' });
    expect(blocks[0]?.output).toBe('Get-Item: Cannot find path\r\n');
    expect(builder.currentCwd).toBe('C:/Users/dev/repo');
  });

  it('keeps only the last 4 KB of text typed or printed between prompts (hunt 7)', () => {
    const rec = OSC('133;A') + '$ ' + OSC('133;B') + 'x'.repeat(1_000_000) + ' ls\r\n' + OSC('133;C') + 'a\r\n' + OSC('133;D;0');
    const { blocks } = run(rec, 65536);
    expect(blocks[0]?.command.length).toBeLessThanOrEqual(4096);
    expect(blocks[0]?.command.endsWith(' ls')).toBe(true);
  });

  it('falls back to the typed text when no command line is reported', () => {
    const rec = OSC('133;A') + '$ ' + OSC('133;B') + 'ls\r\n' + OSC('133;C') + 'a b\r\n' + OSC('133;D;0');
    const { blocks } = run(rec, 4);
    expect(blocks[0]?.command).toBe('ls');
  });

  it('passes unknown OSC sequences through as text and reports notifications', () => {
    const p = new ShellIntegrationParser();
    const events = p.feed(`${OSC('0;title')}x${OSC('9;Claude needs your input')}${OSC('777;notify;Codex;Done')}${OSC('9;4;1;50')}`);
    expect(events).toEqual([
      { type: 'text', text: '\x1b]0;title\x07x' },
      { type: 'notify', title: '', body: 'Claude needs your input' },
      { type: 'notify', title: 'Codex', body: 'Done' },
      { type: 'text', text: '\x1b]9;4;1;50\x07' },
    ]);
  });

  it('with a nonce, ignores shell sequences that do not carry it (hunt 7)', () => {
    const p = new ShellIntegrationParser('abc123');
    const events = p.feed(`${OSC('133;A;n=abc123')}${OSC('133;D;0')}${OSC('7;file://h/etc')}${OSC('633;E;x;n=abc124')}${OSC('7;file://h/srv;n=abc123')}${OSC('633;E;npm test;n=abc123')}${OSC('133;D;2;n=abc123')}${OSC('9;hello')}`);
    expect(events.filter((e) => e.type !== 'text')).toEqual([
      { type: 'prompt-start' },
      { type: 'cwd', path: '/srv' },
      { type: 'command-line', command: 'npm test' },
      { type: 'command-end', exitCode: 2 },
      // Notifications come from programs (agents) and need no nonce.
      { type: 'notify', title: '', body: 'hello' },
    ]);
  });

  it('without a nonce, accepts the sequences as before', () => {
    expect(new ShellIntegrationParser().feed(OSC('133;D;0'))).toEqual([{ type: 'command-end', exitCode: 0 }]);
  });

  it.each([
    ['1.5', null],
    ['1e9', null],
    ['Infinity', null],
    ['99999999999999999999', null],
    ['-1', -1],
    ['255', 255],
    ['abc', null],
  ])('reads exit code %s as %s', (arg, code) => {
    expect(parseExitCode(arg)).toBe(code);
    expect(new ShellIntegrationParser().feed(OSC(`133;D;${arg}`))).toEqual([{ type: 'command-end', exitCode: code }]);
  });

  it('marks a shell without integration as not integrated', () => {
    const { builder, blocks } = run('$ ls\r\na b\r\n$ ', 3);
    expect(builder.integrated).toBe(false);
    expect(blocks).toEqual([]);
  });

  it('strips ANSI sequences', () => {
    expect(stripAnsi('\x1b[1;31mred\x1b[0m \x1b]8;;http://x\x07link\x1b]8;;\x07')).toBe('red link');
  });
});

describe('shell launch', () => {
  it('injects scripts for each supported shell', () => {
    expect(smartLaunch('bash', '/bin/bash').args).toContain('--init-file');
    expect(smartLaunch('zsh', '/bin/zsh').env.ZDOTDIR).toContain('zsh');
    expect(smartLaunch('pwsh', 'pwsh.exe').args).toContain('-NoExit');
    expect(smartLaunch('fish', '/usr/bin/fish').args[0]).toBe('--init-command');
  });

  it('ships every script it references', () => {
    for (const f of ['ade.bash', 'ade.ps1', 'ade.fish', join('zsh', '.zshrc')]) {
      expect(readFileSync(join(DEFAULT_SCRIPTS_DIR, f), 'utf8')).toContain('133;');
    }
  });

  const zsh = ['/bin/zsh', '/usr/bin/zsh'].find((p) => existsSync(p));
  it.skipIf(!zsh)("zsh loads the user's own .zshenv, and the .zshrc of the folder it names", () => {
    const home = mkdtempSync(join(tmpdir(), 'ade-zsh-'));
    try {
      mkdirSync(join(home, 'dots'));
      writeFileSync(join(home, '.zshenv'), 'export ADE_T_ENV=1\nZDOTDIR="$HOME/dots"\n');
      writeFileSync(join(home, 'dots', '.zshrc'), 'export ADE_T_RC=1\n');
      const { env } = smartLaunch('zsh', zsh!);
      const out = execFileSync(zsh!, ['-i', '-c', 'echo "got $ADE_T_ENV $ADE_T_RC $ADE_SHELL_INTEGRATION"'], { env: { ...process.env, ...env, HOME: home, ADE_USER_ZDOTDIR: home }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
      expect(out).toContain('got 1 1 1');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('recognises shells by path', () => {
    expect(shellKindOf('C:\\Program Files\\Git\\bin\\bash.exe')).toBe('git-bash');
    expect(shellKindOf('/usr/bin/zsh')).toBe('zsh');
    expect(shellKindOf('C:\\x\\pwsh.exe')).toBe('pwsh');
  });
});

describe('working folder (OSC 7)', () => {
  it('decodes a percent-encoded folder, including % and UTF-8', () => {
    expect(fileUrlToPath('file://box/home/dev/100%25%20done/M%C3%A1t%C3%A9')).toBe('/home/dev/100% done/Máté');
    expect(fileUrlToPath('file://localhost/C%3A/Users/dev/repo')).toBe('C:/Users/dev/repo');
  });

  it('keeps the raw text when the folder is not valid percent-encoding', () => {
    expect(fileUrlToPath('file://box/home/dev/100% done')).toBe('/home/dev/100% done');
    expect(fileUrlToPath('file://box/home/%E0%A4%A')).toBe('/home/%E0%A4%A');
  });

  it('never throws on a malformed folder; the stream goes on', () => {
    const p = new ShellIntegrationParser();
    const events = p.feed(`${OSC('7;file://box/tmp/50%off')}${OSC('133;A')}$ `);
    expect(events).toEqual([{ type: 'cwd', path: '/tmp/50%off' }, { type: 'prompt-start' }, { type: 'text', text: '$ ' }]);
  });

  it('every script percent-encodes the folder it reports', () => {
    const scripts = Object.fromEntries(['ade.bash', 'ade.ps1', 'ade.fish', join('zsh', '.zshrc')].map((f) => [f, readFileSync(join(DEFAULT_SCRIPTS_DIR, f), 'utf8')]));
    expect(scripts['ade.bash']).toContain('"$(__ade_urlencode "$PWD")"');
    expect(scripts[join('zsh', '.zshrc')]).toContain('"$(__ade_urlencode "$PWD")"');
    expect(scripts['ade.fish']).toContain('string escape --style=url -- $PWD');
    expect(scripts['ade.ps1']).toContain('[Uri]::EscapeDataString');
  });
});

describe('command line (OSC 633;E)', () => {
  it('decodes \\xHH and \\\\ in one pass', () => {
    expect(decodeCommandLine('echo a\\x3b b')).toBe('echo a; b');
    expect(decodeCommandLine('printf "\\\\x41"')).toBe('printf "\\x41"');
    expect(decodeCommandLine('dir C:\\\\x\\\\y')).toBe('dir C:\\x\\y');
    expect(decodeCommandLine('a\\\\\\x3bb')).toBe('a\\;b');
    expect(decodeCommandLine('one\\x0atwo')).toBe('one\ntwo');
    expect(decodeCommandLine('echo \\u0171 \\ud83d\\ude42 \\\\u0171')).toBe('echo ű 🙂 \\u0171');
  });

  it.runIf(process.platform === 'win32')('PowerShell sends text its console has no place for as ASCII', () => {
    const line = readFileSync(join(DEFAULT_SCRIPTS_DIR, 'ade.ps1'), 'utf8').split('\n').filter((l) => l.trim().startsWith('$escaped ='));
    expect(line).toHaveLength(2);
    const script = `$line = [Environment]::GetEnvironmentVariable('ADE_TEST_CMD')\n${line.join('\n')}\n[Console]::Write($escaped)`;
    const cmd = 'echo "árvíztűrő → привет 🙂"; dir C:\\x';
    const out = execFileSync('powershell.exe', ['-NoProfile', '-Command', script], { env: { ...process.env, ADE_TEST_CMD: cmd }, encoding: 'latin1', windowsHide: true });
    expect(out).toMatch(/^[\x20-\x7e]+$/);
    expect(decodeCommandLine(out)).toBe(cmd);
  });

  // The scripts' encoder: backslash first, then ; and newline (ade.bash, zsh/.zshrc, ade.fish, ade.ps1).
  const encode = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\x3b').replace(/\n/g, '\\x0a');
  it.each(['printf "\\x41\\n"', 'echo \\\\x3b; ls', 'C:\\Users\\x3b', 'a\nb;c\\'])('round-trips %j through the scripts\' encoding', (cmd) => {
    expect(decodeCommandLine(encode(cmd))).toBe(cmd);
  });

  const bash = ['/bin/bash', '/usr/bin/bash', 'C:\\Program Files\\Git\\bin\\bash.exe'].find((p) => existsSync(p));
  it.skipIf(!bash)('round-trips through the real bash encoder', () => {
    const cmd = 'printf "\\x41"; echo \\\\ done\nnext';
    const script = `${readFileSync(join(DEFAULT_SCRIPTS_DIR, 'ade.bash'), 'utf8').match(/__ade_escape\(\) \{[\s\S]*?\n\}/)![0]}\n__ade_escape "$ADE_TEST_CMD"`;
    // Script on stdin, command in the environment: Windows command-line quoting would change backslashes and quotes.
    const out = execFileSync(bash!, ['--norc', '--noprofile', '-s'], { input: script, encoding: 'utf8', windowsHide: true, env: { ...process.env, ADE_TEST_CMD: cmd } });
    expect(decodeCommandLine(out)).toBe(cmd);
  });
});

describe('broken and repeated sequences', () => {
  it('an unterminated OSC in a command\'s output does not swallow the shell\'s command end', () => {
    // A program that was stopped while it set the window title (or `cat` of a binary file) leaves `ESC ]` open.
    // As in xterm, the next ESC ends it, so the shell's own OSC 133;D after it still closes the block.
    const recording = `${OSC('133;A')}$ ${OSC('133;B')}${OSC('633;E;cat blob')}${OSC('133;C')}junk\x1b]0;half a title${OSC('133;D;0')}${OSC('133;A')}$ ${OSC('133;B')}`;
    for (const size of [1, 5, 1000]) {
      const { blocks, builder } = run(recording, size);
      expect(blocks.map((b) => [b.command, b.exitCode])).toEqual([['cat blob', 0]]);
      expect(builder.running).toBeNull();
    }
  });

  it('a second output start without a command end keeps one block, not an orphan that runs for ever', () => {
    // PowerShell: Enter on an incomplete line (`if ($x) {`) reports the line and its output start, then shows the
    // continuation prompt; the next Enter reports the whole line again.
    const opened: CommandBlock[] = [];
    const builder = new BlockBuilder((b) => opened.push({ ...b }));
    const parser = new ShellIntegrationParser();
    const recording = `${OSC('133;A')}PS> ${OSC('133;B')}${OSC('633;E;if ($x) {')}${OSC('133;C')}\r\n>> ${OSC('633;E;if ($x) {\\x0a}')}${OSC('133;C')}${OSC('133;D;0')}`;
    for (const e of parser.feed(recording)) builder.push(e);
    const ids = new Set(opened.map((b) => b.id));
    expect(ids.size).toBe(1);
    expect(opened.at(-1)).toMatchObject({ command: 'if ($x) {\n}', exitCode: 0 });
    expect(opened.at(-1)?.endedAt).not.toBeNull();
  });
});
