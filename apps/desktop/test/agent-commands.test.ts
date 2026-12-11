import { describe, expect, it } from 'vitest';
import { commandInText, commandText, inputHintText, parseKnown, rankCommands, slashQuery, withCommand, withRecent } from '../src/renderer/src/lib/agent-commands.ts';

const COMMANDS = [
  { name: 'review', description: 'Review the current changes' },
  { name: 'compact', description: 'Clear history but keep a summary', hint: 'what to focus the summary on' },
  { name: 'init', description: 'Write instructions for the project' },
  { name: 'pr-comments', description: 'Show review comments of the pull request' },
];
const names = (list: { command: { name: string } }[]) => list.map((r) => r.command.name);

describe('ST-04 agent commands', () => {
  it('reads the query only while a bare /word is typed', () => {
    expect(slashQuery('/')).toBe('');
    expect(slashQuery('/rev')).toBe('rev');
    expect(slashQuery('/review ')).toBeNull();
    expect(slashQuery('review')).toBeNull();
    expect(slashQuery(' /review')).toBeNull();
  });

  it('ranks name prefix, then name contains, then description', () => {
    expect(names(rankCommands(COMMANDS, 'co'))).toEqual(['compact', 'pr-comments']);
    expect(names(rankCommands(COMMANDS, 'project'))).toEqual(['init']);
    expect(names(rankCommands(COMMANDS, 'comment'))).toEqual(['pr-comments']);
    expect(names(rankCommands(COMMANDS, 'summary'))).toEqual(['compact']);
    expect(names(rankCommands(COMMANDS, 'zzz'))).toEqual([]);
    expect(rankCommands(COMMANDS, 'SUM')[0]?.score).toBe(2);
  });

  it('lists everything for an empty query, the recently used first', () => {
    expect(names(rankCommands(COMMANDS, ''))).toEqual(['review', 'compact', 'init', 'pr-comments']);
    expect(names(rankCommands(COMMANDS, '/', ['init', 'compact']))).toEqual(['init', 'compact', 'review', 'pr-comments']);
  });

  it('finds the command in the text and what follows it', () => {
    expect(commandInText('/compact the tests', COMMANDS)).toEqual({ command: COMMANDS[1], rest: 'the tests' });
    expect(commandInText('/compact', COMMANDS)?.rest).toBe('');
    expect(commandInText('/unknown x', COMMANDS)).toBeNull();
    expect(commandInText('please /compact', COMMANDS)).toBeNull();
    expect(commandText(COMMANDS[0]!)).toBe('/review ');
  });

  it('shows the input hint only until something is typed after the command', () => {
    expect(inputHintText('/compact ', COMMANDS)).toBe('what to focus the summary on');
    expect(inputHintText('/compact tests', COMMANDS)).toBeNull();
    expect(inputHintText('/review ', COMMANDS)).toBeNull();
  });

  it('puts a picked command in front of what was written, replacing one already there', () => {
    expect(withCommand('', { name: 'review' })).toBe('/review ');
    expect(withCommand('/rev', { name: 'review' })).toBe('/review ');
    expect(withCommand('the login form', { name: 'compact' })).toBe('/compact the login form');
    expect(withCommand('/review the login form', { name: 'compact' })).toBe('/compact the login form');
  });

  it('keeps six recent commands, newest first, without repeats', () => {
    expect(withRecent(['a', 'b'], 'b')).toEqual(['b', 'a']);
    expect(withRecent(['a', 'b', 'c', 'd', 'e', 'f'], 'g')).toEqual(['g', 'a', 'b', 'c', 'd', 'e']);
  });

  it('reads the remembered lists, dropping unknown agents and broken entries', () => {
    const raw = JSON.stringify({
      'claude-code': { commands: [COMMANDS[1]], at: 1, recent: ['compact'] },
      codex: { commands: [{ name: 'x' }], at: 1 },
      nobody: { commands: [], at: 1 },
      opencode: { commands: [COMMANDS[0]], at: 2 },
    });
    expect(parseKnown(raw)).toEqual({
      'claude-code': { commands: [COMMANDS[1]], at: 1, recent: ['compact'] },
      opencode: { commands: [COMMANDS[0]], at: 2, recent: [] },
    });
    expect(parseKnown('not json')).toEqual({});
    expect(parseKnown(null)).toEqual({});
  });
});
