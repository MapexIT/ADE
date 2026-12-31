import type { CommandBlock, CommandFound, CommandRun, CommandSearchInput, CommandSearchResult, TerminalInfo } from '@ade/contracts';
import { detectAgentCli } from '@ade/shell-integration/agent-alert';
import { clipLine, findInOutput, hasWords, searchWords } from '@ade/shell-integration/command-search';
import { create } from 'zustand';

/** SM-11: the search over commands and their output (one dialog, opened from any terminal). */
interface CommandSearchState {
  open: boolean;
  /** The terminal it was opened from: a chosen command is pasted there. */
  terminalId: string | null;
  /** A block a terminal should bring into view, with the text to filter its output by. */
  jump: { terminalId: string; blockId: string; find: string | null } | null;
}
export const useCommandSearch = create<CommandSearchState>(() => ({ open: false, terminalId: null, jump: null }));
export const openCommandSearch = (terminalId: string | null) => useCommandSearch.setState({ open: true, terminalId });
export const closeCommandSearch = () => useCommandSearch.setState({ open: false });

/** A result; `running` for a command that has not ended, whose output so far is in the terminal process. */
export type FoundItem = CommandFound & { running?: { output: string; truncated: boolean } };

export type SearchWhere = 'all' | 'command' | 'output';
export interface ResultSection {
  key: 'command' | 'output' | 'saved';
  title: string;
  items: FoundItem[];
  /** How many there are, more than `items` while the list is cut short. */
  count: number;
  more: boolean;
}

/** With everything shown, commands leave room for what was found in the output. */
export const COMMANDS_FIRST = 30;

const foundRunning = (t: TerminalInfo, b: CommandBlock): FoundItem => {
  const run: CommandRun = { id: null, at: new Date(b.startedAt).toISOString(), exitCode: null, durationMs: null, cwd: b.cwd ?? t.cwd, sessionId: t.sessionId, terminalId: t.id, blockId: b.id, hasOutput: b.output.trim() !== '' };
  return { source: 'terminal', command: b.command, runs: [run], runCount: 1, lines: [], lineCount: 0, running: { output: b.output, truncated: b.truncated } };
};

/** Commands that still run (a dev server, a watcher) and match, by their text or by their output so far. */
export function searchRunning(running: readonly { terminal: TerminalInfo; block: CommandBlock }[], input: Pick<CommandSearchInput, 'query' | 'failed'>): { commands: FoundItem[]; outputs: FoundItem[] } {
  const words = searchWords(input.query);
  const commands: FoundItem[] = [];
  const outputs: FoundItem[] = [];
  if (input.failed) return { commands, outputs };
  for (const { terminal, block } of running) {
    if (!block.command.trim()) continue;
    const item = foundRunning(terminal, block);
    if (hasWords(block.command, words)) commands.push(item);
    // An agent's CLI redraws its screen: what it printed is not text to search.
    const hit = detectAgentCli(block.command) ? null : findInOutput(block.output, block.command, words, 3);
    if (hit) outputs.push({ ...item, lines: hit.lines.map((l) => clipLine(l)), lineCount: hit.count });
  }
  return { commands, outputs };
}

const keyOf = (i: FoundItem) => `${i.source}:${i.command}:${i.running ? i.runs[0]!.blockId : ''}`;

/** The lists as shown: what still runs first, then what was found by the command, by its output, and by the shells. */
export function resultSections(found: CommandSearchResult, live: { commands: FoundItem[]; outputs: FoundItem[] }, where: SearchWhere, everyCommand: boolean): ResultSection[] {
  const sections: ResultSection[] = [];
  const commands: FoundItem[] = [...live.commands, ...found.commands];
  if (where !== 'output' && commands.length) {
    const items = where === 'all' && !everyCommand && found.outputs.length + live.outputs.length > 0 ? commands.slice(0, COMMANDS_FIRST) : commands;
    sections.push({ key: 'command', title: 'Commands', items, count: commands.length, more: found.commandsMore });
  }
  if (where !== 'command') {
    // Listed once: a command found by its text shows the lines of its output in its preview.
    const listed = new Set(where === 'all' ? commands.map(keyOf) : []);
    const items = [...live.outputs, ...found.outputs].filter((i) => !listed.has(keyOf(i)));
    if (items.length) sections.push({ key: 'output', title: 'Found in the output', items, count: items.length, more: found.outputsMore });
  }
  // The shell saves a command when it starts, so one that still runs is there too.
  const running = new Set(live.commands.map((i) => i.command));
  const saved = found.saved.filter((i) => !running.has(i.command));
  if (where !== 'output' && saved.length) sections.push({ key: 'saved', title: 'Saved by your shells', items: saved, count: saved.length, more: false });
  return sections;
}

/** What to filter a block by, so the lines that were found show: the longest word the output has. */
export function filterFor(command: string, output: string, query: string): string | null {
  const words = searchWords(query);
  const hit = findInOutput(output, command, words, 1);
  if (!hit) return null;
  const line = hit.lines[0]!.text.toLowerCase();
  return words.filter((w) => line.includes(w)).sort((a, b) => b.length - a.length)[0] ?? null;
}
