import type { AgentCli, ShellKind, TerminalKind } from '@ade/contracts';

/**
 * SM-22: Telegram alerts when an agent CLI in a smart terminal finishes. A pure reducer fed by the pty process (which
 * sees every keystroke and every byte of output, even when no window shows the terminal). It decides when a turn or
 * a run has ended; it never touches a timer, a pty or the network. `nextAlertWakeAt` says when the caller should send
 * the next `timer` event.
 *
 * A terminal user interface does not say when its turn ends, so ADE reads it from the terminal the way SM-04 does for
 * agent terminal interfaces: Enter starts a turn, output means the agent is working, and output that stops for
 * `ALERT_QUIET_MS` means the turn is over (or the agent waits for an answer). A desktop notification the agent prints
 * itself (OSC 9 or OSC 777) ends the turn at once. The CLI's command block ending is the run ending.
 *
 * Every turn the user started with Enter reports when it ends, however short, and so does every exit. The one turn
 * that can stay silent is the one the CLI's start opened: launching a bare `claude` is not a question answered.
 */

/** Command names and npm packages that start each agent CLI: the agents ADE knows (SM-04, WA-12). */
const BINARIES: Record<string, AgentCli> = { claude: 'claude-code', codex: 'codex', opencode: 'opencode', gemini: 'gemini' };
const PACKAGES: Record<string, AgentCli> = {
  '@anthropic-ai/claude-code': 'claude-code',
  claude: 'claude-code',
  '@openai/codex': 'codex',
  codex: 'codex',
  'opencode-ai': 'opencode',
  opencode: 'opencode',
  '@google/gemini-cli': 'gemini',
};

/** The words of each command, split at `&&`, `||`, `;` and new lines; a quoted part is one word without its quotes. */
function commandsOf(line: string): string[][] {
  const out: string[][] = [[]];
  for (const m of line.trim().matchAll(/&&|\|\||;|[\r\n]+|(?:"[^"]*"|'[^']*'|[^\s;"'&|]|&(?!&)|\|(?!\|))+/g)) {
    if (/^(?:&&|\|\||;|[\r\n]+)$/.test(m[0])) out.push([]);
    else out.at(-1)!.push(m[0].replace(/"([^"]*)"|'([^']*)'/g, (_, a?: string, b?: string) => a ?? b ?? ''));
  }
  return out;
}

const bare = (word: string) =>
  word
    .split(/[\\/]/)
    .at(-1)!
    .replace(/\.(?:exe|cmd|ps1)$/i, '')
    .toLowerCase();

/** Programs that only start the one after them. */
const LAUNCHERS = new Set(['env', 'sudo', 'winpty', 'command', 'time', 'exec', 'nohup']);
/** npm package runners, with the words after them that belong to them. */
const RUNNERS: Record<string, string | null> = { npx: null, pnpx: null, bunx: null, npm: 'exec', pnpm: 'dlx', yarn: 'dlx', bun: 'x' };

function cliOf(words: readonly string[]): AgentCli | null {
  let i = 0;
  // `NAME=value`, `$env:NAME = value` is a command of its own (`;`), and PowerShell's `&`.
  while (i < words.length && (words[i] === '&' || /^[A-Za-z_]\w*=/.test(words[i]!) || LAUNCHERS.has(bare(words[i]!)))) i++;
  const first = bare((words[i] ?? '').replace(/^&/, ''));
  if (Object.hasOwn(RUNNERS, first)) {
    let rest = words.slice(i + 1);
    const verb = RUNNERS[first];
    if (verb) {
      if (rest[0] !== verb) return null;
      rest = rest.slice(1);
    }
    // The package is the first word that is no option; an option's value (`--registry <url>`) can stand before it.
    const plain = rest.filter((w) => !w.startsWith('-'));
    const pkg = /^https?:/i.test(plain[0] ?? '') ? plain[1] : plain[0];
    const name = (pkg ?? '').replace(/(.)@[^@/]*$/, '$1').toLowerCase();
    return Object.hasOwn(PACKAGES, name) ? PACKAGES[name]! : null;
  }
  return Object.hasOwn(BINARIES, first) ? BINARIES[first]! : null;
}

/**
 * The agent CLI a command line starts: `claude`, `codex`, `opencode` or `gemini` (with a folder, `.exe`, `.cmd` or
 * `.ps1`, and PowerShell's `&` or `.\`), or one of their npm packages in any version through `npx` and its like. Also
 * after variables, `sudo` and other launchers, and after `cd folder &&`. Null for anything else. Pure.
 */
export function detectAgentCli(command: string): AgentCli | null {
  return commandsOf(command).map(cliOf).findLast((c) => c !== null) ?? null;
}

/** Whether the command only asks an agent CLI for something and holds no conversation (`codex login`, `claude --version`). Pure. */
export function isAgentChore(command: string): boolean {
  const words = commandsOf(command).findLast((w) => cliOf(w) !== null);
  return !!words && words.some((w, i) => i > 0 && (/^(?:--version|--help|-h)$/.test(w) || (/^(?:login|logout|auth|mcp|update|upgrade|doctor|config|models)$/.test(w) && (cliOf(words.slice(0, i)) !== null && cliOf(words.slice(0, i - 1)) === null))));
}

/**
 * The folder an agent CLI starts in when its command line changes folder first (`cd api && claude`), from the folder the
 * line was typed in. A folder only the shell can work out (`~`, `-`, a variable) leaves the one it was typed in. Pure.
 */
export function agentCliFolder(command: string, cwd: string): string {
  const commands = commandsOf(command);
  const windows = /^[A-Za-z]:/.test(cwd);
  let folder = cwd;
  for (const words of commands.slice(0, commands.findLastIndex((w) => cliOf(w) !== null))) {
    if (!/^(?:cd|chdir|set-location|sl|pushd)$/i.test(words[0] ?? '')) continue;
    const args = words.slice(1).filter((w) => !/^(?:\/d|--|-path|-literalpath)$/i.test(w));
    if (args.length !== 1 || /^[-~]|[$%`]/.test(args[0]!)) return cwd;
    // Git Bash writes `C:\x` as `/c/x`.
    const to = windows ? args[0]!.replace(/^\/([A-Za-z])(?=\/|$)/, '$1:') : args[0]!;
    folder = /^(?:[A-Za-z]:|[\\/])/.test(to) ? to : `${folder.replace(/[\\/]+$/, '')}/${to}`;
  }
  return folder;
}

/** The shells SM-22 is offered for: PowerShell (Windows PowerShell and pwsh) and bash (Git Bash included). */
export const ALERT_SHELLS: readonly ShellKind[] = ['powershell', 'pwsh', 'bash', 'git-bash'];

/** Whether a terminal can send SM-22 alerts at all: a smart terminal with working integration, in PowerShell or bash. Pure. */
export function alertEligible(t: { kind: TerminalKind; shell: string; smart: boolean }): boolean {
  return t.kind === 'smart' && t.smart && (ALERT_SHELLS as readonly string[]).includes(t.shell);
}

/** Output that stops this long ends a turn. Agent CLIs animate a spinner or a timer while they work. */
export const ALERT_QUIET_MS = 4000;
/**
 * The turn the CLI's start opened reports only when its output itself lasts this long, so `claude "fix the tests"`
 * reports and a CLI that only loads and paints its prompt does not. Turns started with Enter and exits have no minimum.
 */
export const ALERT_START_MIN_MS = 5000;
/** Output this soon after a resize is the program repainting, not the agent working. */
export const ALERT_RESIZE_SETTLE_MS = 500;

export type AlertEvent =
  /** A command block opened with this command line. */
  | { type: 'start'; blockId: string; command: string; at: number }
  /** Keystrokes or a paste sent to the terminal. */
  | { type: 'input'; data: string; at: number }
  /** Output of the running command. */
  | { type: 'output'; at: number }
  /** The program printed a desktop notification (OSC 9 or OSC 777). */
  | { type: 'notify'; at: number }
  | { type: 'resize'; at: number }
  /** The running command block ended. */
  | { type: 'end'; exitCode: number | null; at: number }
  | { type: 'timer'; at: number };

export interface AlertFire {
  cli: AgentCli;
  outcome: 'turn' | 'exit';
  exitCode: number | null;
  durationMs: number;
  blockId: string;
}

export interface AlertState {
  cli: AgentCli | null;
  blockId: string | null;
  /** When the CLI started. */
  startedAt: number;
  /** `working` from Enter (or the start) until the output stops; `waiting` until the next Enter. */
  phase: 'idle' | 'working' | 'waiting';
  turnStartedAt: number;
  lastOutputAt: number;
  /**
   * The first output of the turn that the CLI's start opened, or null before it. A slow start (loading Node, MCP
   * servers, an update check) is silence and then one paint of the prompt: the start turn counts only when its output
   * itself lasts `ALERT_START_MIN_MS`, so launching a bare `claude` that is slow to load never reports a finished turn.
   */
  startOutputAt: number | null;
  /** Whether the turn in progress is the one the CLI's start opened. */
  fromStart: boolean;
  resizedAt: number;
}

export function initialAlert(): AlertState {
  return { cli: null, blockId: null, startedAt: 0, phase: 'idle', turnStartedAt: 0, lastOutputAt: 0, startOutputAt: null, fromStart: false, resizedAt: -Infinity };
}

/** One step of the reducer: the next state and what fired (at most one alert). Pure. */
export function alertStep(state: AlertState, event: AlertEvent): { state: AlertState; fired: AlertFire[] } {
  const none = (s: AlertState) => ({ state: s, fired: [] as AlertFire[] });
  switch (event.type) {
    case 'start': {
      const cli = detectAgentCli(event.command);
      if (!cli) return none(initialAlert());
      // The start counts as a turn, so `claude "fix the tests"` reports; a CLI that only shows its prompt is too short.
      return none({ ...initialAlert(), cli, blockId: event.blockId, startedAt: event.at, phase: 'working', turnStartedAt: event.at, lastOutputAt: event.at, fromStart: true });
    }
    case 'input': {
      // The line breaks of pasted text (between the paste marks) are not Enter.
      // eslint-disable-next-line no-control-regex
      if (!state.cli || !/[\r\n]/.test(event.data.replace(/\x1b\[200~[\s\S]*?(\x1b\[201~|$)/g, ''))) return none(state);
      // Enter while working (a queued message, a permission answer) keeps the turn it belongs to. Enter while the
      // CLI's start is still printing makes it the user's turn, which reports however short it is.
      if (state.phase === 'working') return none(state.fromStart ? { ...state, turnStartedAt: event.at, fromStart: false } : state);
      return none({ ...state, phase: 'working', turnStartedAt: event.at, lastOutputAt: event.at, fromStart: false });
    }
    case 'output':
      if (!state.cli || state.phase !== 'working' || event.at - state.resizedAt < ALERT_RESIZE_SETTLE_MS) return none(state);
      return none({ ...state, lastOutputAt: event.at, startOutputAt: state.fromStart && state.startOutputAt === null ? event.at : state.startOutputAt });
    case 'resize':
      return none({ ...state, resizedAt: event.at });
    case 'notify': {
      // The agent said itself that it needs the user: the turn is over, however short.
      if (!state.cli || state.phase !== 'working') return none(state);
      const fire = turnFire(state, event.at);
      return { state: { ...state, phase: 'waiting', fromStart: false }, fired: [fire] };
    }
    case 'timer': {
      if (!state.cli || state.phase !== 'working' || event.at - state.lastOutputAt < ALERT_QUIET_MS) return none(state);
      const fire = turnFire(state, state.lastOutputAt);
      // A turn the user started always reports. The start turn is measured by how long the CLI printed, not by how
      // long it took to load, and reports only when it worked on a prompt it was given.
      const report = !state.fromStart || state.lastOutputAt - (state.startOutputAt ?? state.lastOutputAt) >= ALERT_START_MIN_MS;
      return { state: { ...state, phase: 'waiting', fromStart: false }, fired: report ? [fire] : [] };
    }
    case 'end': {
      if (!state.cli) return none(state);
      const durationMs = Math.max(0, event.at - state.startedAt);
      // Every exit reports, however short the run.
      return { state: initialAlert(), fired: [{ cli: state.cli, outcome: 'exit', exitCode: event.exitCode, durationMs, blockId: state.blockId ?? '' }] };
    }
  }
}

function turnFire(state: AlertState, endedAt: number): AlertFire {
  return { cli: state.cli!, outcome: 'turn', exitCode: null, durationMs: Math.max(0, endedAt - state.turnStartedAt), blockId: state.blockId ?? '' };
}

/** When the caller should send the next `timer` event, or null when nothing waits on time. Pure. */
export function nextAlertWakeAt(state: AlertState): number | null {
  return state.cli && state.phase === 'working' ? state.lastOutputAt + ALERT_QUIET_MS : null;
}
