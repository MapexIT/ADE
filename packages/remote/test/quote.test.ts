import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { shJoin, shQuote } from '../src/quote.ts';
import { REMOTE_DECODER, terminalCommand, terminalScript, wrapForLoginShell } from '../src/ssh.ts';

/** A POSIX `sh` to check the quoting against: Linux's own, or Git for Windows' on Windows. Null skips those tests. */
function findSh(): string | null {
  if (process.platform !== 'win32') return '/bin/sh';
  for (const p of ['C:\\Program Files\\Git\\usr\\bin\\sh.exe', 'C:\\Program Files\\Git\\bin\\sh.exe']) if (existsSync(p)) return p;
  return null;
}
const sh = findSh();

const NASTY = [
  '',
  'plain',
  'two words',
  "it's",
  "''",
  '"double"',
  '$HOME',
  '${HOME}',
  '$(whoami)',
  '`whoami`',
  'back\\slash',
  'line\nbreak',
  'tab\there',
  '-n',
  '--version',
  '-e \\n',
  '~',
  '~/x',
  '*',
  '?',
  '[a]',
  'a;b',
  'a&&b',
  'a|b',
  'a>b',
  '#comment',
  '!history',
  'naïve ünïcode 日本',
  "mix 'of' \"all\" $x `y` \\z\n",
];

describe('shQuote (HI-17)', () => {
  it('leaves safe words alone and quotes everything else', () => {
    expect(shQuote('plain')).toBe('plain');
    expect(shQuote('/home/me/project')).toBe('/home/me/project');
    expect(shQuote('')).toBe("''");
    expect(shQuote('two words')).toBe("'two words'");
    expect(shQuote("it's")).toBe("'it'\\''s'");
    expect(shQuote('$HOME')).toBe("'$HOME'");
    expect(shQuote('~')).toBe("'~'");
    expect(shQuote('-n')).toBe('-n');
    expect(shQuote('-e \\n')).toBe("'-e \\n'");
    expect(shQuote('line\nbreak')).toBe("'line\nbreak'");
  });

  it('refuses a NUL character', () => {
    expect(() => shQuote('a\0b')).toThrow(/NUL/);
  });

  it.skipIf(!sh)('round-trips every nasty argument through a real sh', () => {
    const script = `printf '%s\\0' ${shJoin(NASTY)}`;
    const out = execFileSync(sh!, ['-c', script], { encoding: 'utf8', windowsHide: true });
    expect(out.split('\0').slice(0, -1)).toEqual(NASTY);
  });

  it.skipIf(!sh)('a terminal command passes the folder and the program through sh unchanged', () => {
    const folder = "/tmp/it's a $dir `x`";
    const script = terminalScript(folder, ['printf', '%s|', '-n', '$HOME', 'a b', ...NASTY.filter((a) => a !== '')]);
    // Replace `cd` with printing, so nothing has to exist, and leave the user's own
    // shell and its profile out: the outer string is what the remote login shell runs.
    const probe = wrapForLoginShell(script.replace('cd "$1" || exit', 'printf "%s|" "$1"'));
    const out = execFileSync(sh!, ['-c', probe], { encoding: 'utf8', windowsHide: true, env: { ...process.env, SHELL: '' } });
    expect(out).toBe(`${folder}|-n|$HOME|a b|${NASTY.filter((a) => a !== '').join('|')}|`);
  });

  it('the login shell only sees fixed text and base64, whatever the arguments (hunt 7)', () => {
    const cmd = terminalCommand("/srv/it's \\ $x\n;y", ['node', ...NASTY]);
    expect(cmd.startsWith(`${REMOTE_DECODER} `)).toBe(true);
    expect(cmd.slice(REMOTE_DECODER.length + 1)).toMatch(/^[A-Za-z0-9+/=]+$/);
    // The decoder itself: no backslash, newline, `!`, `;`, backtick or nested single quote for fish or csh to read.
    expect(REMOTE_DECODER).not.toMatch(/[\\\n!;`]/);
    expect(REMOTE_DECODER.split("'")).toHaveLength(3);
  });
});
