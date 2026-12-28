import { describe, expect, it } from 'vitest';
import {
  ALERT_START_MIN_MS,
  ALERT_QUIET_MS,
  alertEligible,
  alertStep,
  agentCliFolder,
  detectAgentCli,
  isAgentChore,
  initialAlert,
  nextAlertWakeAt,
  type AlertEvent,
  type AlertFire,
  type AlertState,
} from '../src/agent-alert.ts';

/** Runs events in order and collects every alert. */
function run(events: AlertEvent[], from: AlertState = initialAlert()) {
  let state = from;
  const fired: AlertFire[] = [];
  for (const e of events) {
    const r = alertStep(state, e);
    state = r.state;
    fired.push(...r.fired);
  }
  return { state, fired };
}

/** Output every 200 ms from `from` to `to`, as a spinner prints it. */
const spin = (from: number, to: number): AlertEvent[] => {
  const out: AlertEvent[] = [];
  for (let at = from; at <= to; at += 200) out.push({ type: 'output', at });
  return out;
};

const start = (command = 'claude', at = 0): AlertEvent => ({ type: 'start', blockId: 'b1', command, at });

describe('detectAgentCli (SM-22)', () => {
  it('recognises the agent CLIs, with folders, extensions, PowerShell call syntax and npx', () => {
    const cases: [string, string][] = [
      ['claude', 'claude-code'],
      ['claude --resume abc', 'claude-code'],
      ['claude.exe', 'claude-code'],
      ['C:\\tools\\claude.cmd -p hi', 'claude-code'],
      ['.\\claude.cmd', 'claude-code'],
      ['./claude', 'claude-code'],
      ['/usr/local/bin/claude', 'claude-code'],
      ['& "C:\\Program Files\\claude.exe"', 'claude-code'],
      ['npx @anthropic-ai/claude-code', 'claude-code'],
      ['npx -y claude', 'claude-code'],
      ['codex', 'codex'],
      ['codex.ps1 resume', 'codex'],
      ['npx @openai/codex@latest', 'codex'],
      ['opencode', 'opencode'],
      ['npx opencode-ai', 'opencode'],
      ['gemini', 'gemini'],
      ['npx @google/gemini-cli', 'gemini'],
      ['npx @openai/codex@0.98.0', 'codex'],
      ['npx -y @google/gemini-cli@nightly', 'gemini'],
      ['npx --registry https://npm.example @openai/codex', 'codex'],
      ['pnpm dlx opencode-ai', 'opencode'],
      ['npm exec -- @openai/codex', 'codex'],
      ['ANTHROPIC_MODEL=opus claude', 'claude-code'],
      ['env X="a b" codex', 'codex'],
      ['$env:X="1"; claude', 'claude-code'],
      ['cd api && claude', 'claude-code'],
      ['cd "my api"; gemini', 'gemini'],
      ['winpty claude', 'claude-code'],
      ['echo hi\nclaude', 'claude-code'],
      ['sudo -E true; claude', 'claude-code'],
    ];
    for (const [command, cli] of cases) expect(detectAgentCli(command), command).toBe(cli);
  });

  it('ignores other commands, including ones that only mention an agent', () => {
    for (const c of ['claudette', 'echo claude', 'pnpm test', 'git commit -m claude', 'npx prettier', 'codexx', '', 'npm run claude', 'npx constructor', 'constructor x', 'npm install @openai/codex', 'echo "x && claude"', 'grep claude a.txt | sort']) expect(detectAgentCli(c), c).toBeNull();
  });
});

describe('what a CLI command is for (SM-23)', () => {
  it('tells a chore from a conversation', () => {
    for (const c of ['codex login', 'claude --version', 'npx -y @openai/codex mcp list', 'gemini --help']) expect(isAgentChore(c), c).toBe(true);
    for (const c of ['claude', 'codex resume abcdef', 'claude "login page is broken"', 'claude login-page', 'claude -p "fix" config', 'ls --help']) expect(isAgentChore(c), c).toBe(false);
  });

  it('reads the folder it starts in', () => {
    const from = (command: string, cwd = '/r') => agentCliFolder(command, cwd);
    expect(from('cd api && claude')).toBe('/r/api');
    expect(from('cd "my api"; gemini')).toBe('/r/my api');
    expect(from('cd a && cd b && claude')).toBe('/r/a/b');
    expect(from('cd /srv && claude && cd later')).toBe('/srv');
    expect(from('cd /d D:\\x && claude', 'C:\\r')).toBe('D:\\x');
    expect(from('cd /c/x && claude', 'C:\\r')).toBe('c:/x');
    for (const c of ['claude', 'claude && cd api', 'cd ~/x && claude', 'cd - && claude', 'cd "$HOME" && claude']) expect(from(c), c).toBe('/r');
  });
});

describe('alertEligible (SM-22)', () => {
  it('offers alerts only in smart PowerShell and bash terminals with working integration', () => {
    for (const shell of ['powershell', 'pwsh', 'bash', 'git-bash']) expect(alertEligible({ kind: 'smart', shell, smart: true }), shell).toBe(true);
    for (const shell of ['zsh', 'fish', 'ssh']) expect(alertEligible({ kind: 'smart', shell, smart: true }), shell).toBe(false);
    expect(alertEligible({ kind: 'plain', shell: 'bash', smart: false })).toBe(false);
    // A smart terminal whose integration never started runs as a plain one.
    expect(alertEligible({ kind: 'smart', shell: 'bash', smart: false })).toBe(false);
    expect(alertEligible({ kind: 'agent-ui', shell: 'claude', smart: false })).toBe(false);
  });
});

describe('alertStep (SM-22)', () => {
  it('ignores commands that are not agent CLIs', () => {
    const { state, fired } = run([start('npm test'), ...spin(0, 10_000), { type: 'timer', at: 20_000 }, { type: 'end', exitCode: 1, at: 21_000 }]);
    expect(fired).toEqual([]);
    expect(state.cli).toBeNull();
    expect(nextAlertWakeAt(state)).toBeNull();
  });

  it('sends nothing when the CLI only shows its prompt after starting', () => {
    const { state, fired } = run([start(), ...spin(0, 1000), { type: 'timer', at: 1000 + ALERT_QUIET_MS }]);
    expect(fired).toEqual([]);
    expect(state.phase).toBe('waiting');
  });

  it('sends nothing when a slow-starting CLI paints its prompt after a few seconds of loading', () => {
    // Node and MCP servers load in silence, a banner appears, then the prompt: output ends after the 5 s minimum.
    const { fired } = run([start(), { type: 'output', at: 2000 }, { type: 'output', at: 3500 }, ...spin(4000, 5400), { type: 'timer', at: 5400 + ALERT_QUIET_MS }]);
    expect(fired).toEqual([]);
  });

  it('still reports the start as a turn when the CLI works on a prompt it was given', () => {
    const { fired } = run([start('claude "fix the tests"'), ...spin(1400, 30_000), { type: 'timer', at: 30_000 + ALERT_QUIET_MS }]);
    expect(fired).toEqual([{ cli: 'claude-code', outcome: 'turn', exitCode: null, durationMs: 30_000, blockId: 'b1' }]);
  });

  it('reports one finished turn: Enter starts it, output keeps it going, quiet ends it', () => {
    const typed: AlertEvent[] = [...'fix it'].map((c, i) => ({ type: 'input', data: c, at: 10_000 + i }));
    const { state, fired } = run([
      start(),
      ...spin(0, 800),
      { type: 'timer', at: 800 + ALERT_QUIET_MS },
      ...typed,
      { type: 'input', data: '\r', at: 20_000 },
      ...spin(20_000, 32_000),
    ]);
    expect(fired).toEqual([]);
    expect(nextAlertWakeAt(state)).toBe(32_000 + ALERT_QUIET_MS);
    // A timer that comes early does nothing; the one after the quiet fires once.
    const early = alertStep(state, { type: 'timer', at: 33_000 });
    expect(early.fired).toEqual([]);
    const done = run([{ type: 'timer', at: 32_000 + ALERT_QUIET_MS }, { type: 'timer', at: 60_000 }, ...spin(61_000, 70_000), { type: 'timer', at: 90_000 }], state);
    expect(done.fired).toEqual([{ cli: 'claude-code', outcome: 'turn', exitCode: null, durationMs: 12_000, blockId: 'b1' }]);
    // Output while waiting (keystrokes echoed, a redraw) is not a new turn.
    expect(done.state.phase).toBe('waiting');
  });

  it('gives one message per turn when Enter is pressed again while the agent works', () => {
    const { fired } = run([
      start('codex'),
      { type: 'timer', at: ALERT_QUIET_MS },
      { type: 'input', data: '\r', at: 10_000 },
      ...spin(10_000, 14_000),
      { type: 'input', data: 'and the docs\r', at: 14_100 },
      ...spin(14_200, 20_000),
      { type: 'timer', at: 20_000 + ALERT_QUIET_MS },
    ]);
    expect(fired).toHaveLength(1);
    expect(fired[0]).toMatchObject({ cli: 'codex', outcome: 'turn', durationMs: 10_000 });
  });

  it('reports every turn the user started, however short (a one-line answer)', () => {
    const { fired } = run([start(), { type: 'timer', at: ALERT_QUIET_MS }, { type: 'input', data: 'hi\r', at: 10_000 }, { type: 'output', at: 10_300 }, { type: 'timer', at: 10_300 + ALERT_QUIET_MS }]);
    expect(fired).toEqual([{ cli: 'claude-code', outcome: 'turn', exitCode: null, durationMs: 300, blockId: 'b1' }]);
  });

  it('reports a turn the user started while the CLI was still starting, however short', () => {
    // Enter during the start's output makes the turn the user's: the start minimum no longer applies.
    const { fired } = run([start(), ...spin(0, 600), { type: 'input', data: 'hi\r', at: 700 }, ...spin(800, 1400), { type: 'timer', at: 1400 + ALERT_QUIET_MS }]);
    expect(fired).toEqual([{ cli: 'claude-code', outcome: 'turn', exitCode: null, durationMs: 700, blockId: 'b1' }]);
  });

  it('keeps the start minimum for the start turn only', () => {
    const short = run([start('claude "hi"'), ...spin(1000, 1000 + ALERT_START_MIN_MS - 200), { type: 'timer', at: 10_000 }]);
    expect(short.fired).toEqual([]);
  });

  it('ends a turn at once when the agent prints a notification, and only once', () => {
    const { fired } = run([start(), { type: 'timer', at: ALERT_QUIET_MS }, { type: 'input', data: '\r', at: 10_000 }, ...spin(10_000, 11_000), { type: 'notify', at: 11_100 }, { type: 'timer', at: 30_000 }, { type: 'notify', at: 31_000 }]);
    expect(fired).toEqual([{ cli: 'claude-code', outcome: 'turn', exitCode: null, durationMs: 1100, blockId: 'b1' }]);
  });

  it('reports the exit with its code and the run time, and no turn for a run that ends while working', () => {
    const { state, fired } = run([start('opencode', 1000), { type: 'timer', at: 1000 + ALERT_QUIET_MS }, { type: 'input', data: '\r', at: 10_000 }, ...spin(10_000, 15_000), { type: 'end', exitCode: 3, at: 15_100 }, { type: 'timer', at: 40_000 }]);
    expect(fired).toEqual([{ cli: 'opencode', outcome: 'exit', exitCode: 3, durationMs: 14_100, blockId: 'b1' }]);
    expect(state).toEqual(initialAlert());
  });

  it('reports every exit, however short the run (claude --version)', () => {
    expect(run([start('claude --version'), { type: 'output', at: 100 }, { type: 'end', exitCode: 0, at: 300 }]).fired).toEqual([
      { cli: 'claude-code', outcome: 'exit', exitCode: 0, durationMs: 300, blockId: 'b1' },
    ]);
  });

  it('does not count a repaint after a resize as work', () => {
    const { fired } = run([
      start(),
      { type: 'timer', at: ALERT_QUIET_MS },
      { type: 'input', data: '\r', at: 10_000 },
      ...spin(10_000, 10_400),
      { type: 'timer', at: 10_400 + ALERT_QUIET_MS },
      { type: 'resize', at: 20_000 },
      { type: 'output', at: 20_100 },
      { type: 'timer', at: 30_000 },
    ]);
    // The short turn reports once; the repaint after it starts nothing.
    expect(fired).toEqual([{ cli: 'claude-code', outcome: 'turn', exitCode: null, durationMs: 400, blockId: 'b1' }]);
    // A resize while working does not stretch the turn either.
    const working = run([start(), { type: 'input', data: '\r', at: 0 }, ...spin(0, 6000), { type: 'resize', at: 6100 }, { type: 'output', at: 6200 }, { type: 'timer', at: 6000 + ALERT_QUIET_MS }]);
    expect(working.fired).toEqual([{ cli: 'claude-code', outcome: 'turn', exitCode: null, durationMs: 6000, blockId: 'b1' }]);
  });
});
