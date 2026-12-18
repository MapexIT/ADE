import { describe, expect, it } from 'vitest';
import { catalogueFor, helpFor, parseCatalogue, suggestions, toAdd, wordsOf, type CommandSpec } from '../src/command-help/index.ts';

const bash = catalogueFor('bash');
const ps = catalogueFor('powershell');
const texts = (line: string, c = bash) => suggestions(line, c).map((s) => s.text);

describe('SM-24 the catalogue', () => {
  it('is complete: every command, option and subcommand says what it does, once', () => {
    const problems: string[] = [];
    const check = (spec: CommandSpec, path: string) => {
      if (!spec.text) problems.push(`${path} has no text`);
      const names = spec.options.flatMap((o) => o.names);
      for (const o of spec.options) {
        if (!o.text) problems.push(`${path} ${o.names[0]} has no text`);
        if (/\||^[-+]/.test(o.args)) problems.push(`${path} ${o.names[0]} is read wrongly: ${o.args}`);
      }
      for (const n of names) if (names.indexOf(n) !== names.lastIndexOf(n)) problems.push(`${path} has ${n} twice`);
      const subs = spec.subcommands.flatMap((s) => s.names);
      for (const n of subs) if (subs.indexOf(n) !== subs.lastIndexOf(n)) problems.push(`${path} has ${n} twice`);
      for (const s of spec.subcommands) check(s, `${path} ${s.names[0]}`);
    };
    for (const c of [bash, ps]) for (const [name, spec] of c) check(spec, name);
    expect([...new Set(problems)]).toEqual([]);
    expect(bash.size).toBeGreaterThan(100);
  });

  it('gives each shell its own commands', () => {
    expect(ps.get('ls')!.names[0]).toBe('Get-ChildItem');
    expect(bash.get('ls')!.names).toEqual(['ls']);
    expect(bash.has('get-childitem')).toBe(false);
    expect(ps.get('git')).toBeDefined();
  });

  it('reads the format', () => {
    const c = parseCatalogue('x <a> [b…] | Does x\n  -o --out <file> | Where\n  > go,g | Goes\n    --fast | Quick\n=y z\n');
    expect(c.get('z')).toEqual({ names: ['x', 'y', 'z'], args: '<a> [b…]', text: 'Does x', options: [{ names: ['-o', '--out'], args: '<file>', text: 'Where' }], subcommands: [{ names: ['go', 'g'], args: '', text: 'Goes', options: [{ names: ['--fast'], args: '', text: 'Quick' }], subcommands: [] }] });
  });
});

describe('SM-24 reading the line', () => {
  it('finds the command being typed', () => {
    const words = (line: string) => wordsOf(line).map((w) => w.text);
    expect(words('git status && npm ru')).toEqual(['npm', 'ru']);
    expect(words('cat x | grep "a | b" -i')).toEqual(['grep', '"a | b"', '-i']);
    expect(words('FOO=1 sudo apt install')).toEqual(['apt', 'install']);
    expect(words('& git st')).toEqual(['git', 'st']);
    expect(words('ls; cd ')).toEqual(['cd']);
    expect(words('npm test &')).toEqual(['npm', 'test', '&']);
    expect(words('')).toEqual([]);
  });

  it('suggests commands, subcommands and options', () => {
    expect(texts('gi')).toContain('git');
    expect(texts('git')).not.toContain('git');
    expect(texts('git comm')).toEqual(['commit']);
    expect(texts('git ')).toContain('commit');
    expect(texts('git commit --am')).toEqual(['--amend']);
    expect(texts('git stash p')).toEqual(['push', 'pop']);
    expect(texts('docker compose up --b')).toEqual(['--build']);
    expect(texts('get-ch', ps)).toEqual(['Get-ChildItem']);
    expect(texts('ls -rec', ps)).toEqual(['-Recurse']);
  });

  it('leaves values and file names to the shell', () => {
    expect(texts('git commit -m ad')).toEqual([]);
    expect(texts('git add src st')).toEqual([]);
    expect(texts('cat RE')).toEqual([]);
    expect(texts('./gi')).toEqual([]);
    expect(texts('ls ')).toEqual([]);
    expect(texts('unknown --x')).toEqual([]);
    // An option already there is not offered again.
    expect(texts('git commit --amend --am')).toEqual([]);
  });

  it('adds what was clicked, finishing a word whose start is there', () => {
    expect(toAdd('git com', 'commit')).toBe('mit');
    expect(toAdd('git commit --am', '--amend')).toBe('end');
    expect(toAdd('git commit', '--amend')).toBe(' --amend');
    expect(toAdd('git ', 'commit')).toBe('commit');
    expect(toAdd('git x', 'commit')).toBe(' commit');
    expect(toAdd('git', 'gc')).toBe(' gc');
  });

  it('explains a complete command, word by word', () => {
    expect(helpFor('gi', bash)).toBeNull();
    const help = helpFor('git commit -am "fix it" --amend', bash)!;
    expect(help).toMatchObject({ title: 'git commit', usage: 'git commit [options]' });
    expect(help.parts.map((p) => p.text)).toEqual(['git', 'commit', '-a', '-m', '"fix it"', '--amend']);
    expect(help.parts[4]).toMatchObject({ kind: 'value', meaning: 'text' });
    expect(help.parts.every((p) => p.meaning)).toBe(true);
    expect(helpFor('git sta', bash)!.parts.map((p) => p.text)).toEqual(['git']);
    expect(helpFor('C:\\tools\\git.exe push', ps)!.title).toBe('git push');
    expect(helpFor('ls -Filter *.ts', ps)).toMatchObject({ title: 'Get-ChildItem', also: ['ls', 'dir', 'gci'] });
    expect(helpFor('tar -xzf a.tgz', bash)!.parts.map((p) => p.meaning)).toEqual([expect.any(String), 'Unpack', 'With gzip, for .tar.gz', 'The archive', 'archive']);
    expect(helpFor('curl --request=POST http://x', bash)!.parts[1]).toMatchObject({ text: '--request=POST', kind: 'option' });
  });
});
