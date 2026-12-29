import { randomBytes, randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { existsSync } from 'node:fs';
import { delimiter, extname, resolve } from 'node:path';
import { ensureRuntimeDir, parseDestination, parseVirtual, sshArgs, terminalCommand } from '@ade/remote';
import { batchCommand, findOnPath, killTree, toSpawnable } from '@ade/acp-client';
import { REMOTE_UNSUPPORTED, RpcError, type AgentCliFinished, type AgentId, type CommandBlock, type ShellKind, type TerminalInfo, type TerminalKind, type WatchFired, type WatchRule } from '@ade/contracts';
import {
  alertEligible,
  alertStep,
  detectAgentCli,
  BlockBuilder,
  detectShells,
  initialAlert,
  initialWatch,
  isSameOrInside,
  nextAlertWakeAt,
  nextWakeAt,
  normaliseShellPath,
  plainLaunch,
  ShellIntegrationParser,
  smartLaunch,
  stripAnsi,
  watchStep,
  type AlertEvent,
  type AlertState,
  type ShellEvent,
  type ShellProbe,
  type WatchEvent,
  type WatchState,
  rejoinConptyWraps,
} from '@ade/shell-integration';

/** The parts of node-pty the manager uses. Injected so tests run without a real pty. */
export interface PtyLike {
  readonly pid: number;
  onData(listener: (data: string) => void): unknown;
  onExit(listener: (e: { exitCode: number; signal?: number }) => void): unknown;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(signal?: string): void;
}

export type PtyFactory = (
  file: string,
  args: string[],
  opts: { cwd: string; env: Record<string, string>; cols: number; rows: number; name: string },
) => PtyLike;

export interface TerminalEvents {
  data(id: string, data: string): void;
  block(id: string, block: CommandBlock): void;
  exit(id: string, exitCode: number | null): void;
  changed(info: TerminalInfo): void;
  runFinished(runId: string, exitCode: number | null, output: string): void;
  /** SM-19: a watch fired. Optional so callers that do not watch need not handle it. */
  watchFired?(fired: WatchFired): void;
  /** SM-22: an agent CLI finished its turn or exited in a terminal with Telegram alerts on. */
  agentFinished?(finished: AgentCliFinished): void;
}

export type RunWhenReadyResult = { started: boolean; reason?: 'not-smart' | 'timeout' | 'gone' };

interface PendingRun {
  command: string;
  resolve(result: RunWhenReadyResult): void;
  timer: NodeJS.Timeout;
}

interface Terminal {
  info: TerminalInfo;
  pty: PtyLike;
  parser: ShellIntegrationParser | null;
  builder: BlockBuilder | null;
  idleTimer: NodeJS.Timeout | null;
  fallbackTimer: NodeJS.Timeout | null;
  runId: string | null;
  output: string;
  /** SM-19: the watch reducer's state and its one re-armed timer. */
  watch: WatchState;
  watchTimer: NodeJS.Timeout | null;
  /** SM-22: the agent CLI alert reducer's state and its one re-armed timer. */
  alert: AlertState;
  alertTimer: NodeJS.Timeout | null;
  /** SM-21: the shell has shown its prompt and no command runs. */
  atPrompt: boolean;
  promptTimer: NodeJS.Timeout | null;
  pending: PendingRun[];
  /** The folder it started in; `info.cwd` follows the shell's `cd`. */
  startCwd: string;
  /** SM-02: fell back to plain because the shell was slow to start; it becomes smart when its integration speaks. */
  late: boolean;
  /** SM-22: the Telegram choice it started with, for when it becomes smart late. */
  telegramChoice: boolean;
  /** TM-06: told when the pty has exited. */
  exitWaiters: (() => void)[];
}

const AGENT_IDLE_MS = 3000;
const INTEGRATION_GRACE_MS = 5000;
/** Only ADE's shell integration marks these, in a terminal ADE started with it. */
const LATE_EVENTS = new Set<ShellEvent['type']>(['prompt-start', 'command-start', 'output-start']);
const RUN_OUTPUT_LIMIT = 200_000;
/** SM-21: how long `runWhenReady` waits for a prompt. */
export const READY_TIMEOUT_MS = 15_000;
/** fish marks only the prompt start (no OSC 133;B), so a prompt counts as ready this long after it starts. */
const PROMPT_SETTLE_MS = 200;
/** TM-06: how long `kill` waits for a killed terminal's pty to report its exit. */
export const KILL_WAIT_MS = 5000;

/**
 * CR-11: the variables a pty starts with, later layers winning. Windows names are not case sensitive, so there a later
 * `PATH` replaces an inherited `Path` instead of sitting beside it (Windows would read only one of the two).
 */
export function mergeEnv(platform: NodeJS.Platform, ...layers: Record<string, string>[]): Record<string, string> {
  const out: Record<string, string> = {};
  const names = new Map<string, string>();
  for (const layer of layers) {
    for (const [name, value] of Object.entries(layer)) {
      if (value === undefined) continue;
      if (platform === 'win32') {
        const known = names.get(name.toUpperCase());
        if (known !== undefined && known !== name) delete out[known];
        names.set(name.toUpperCase(), name);
      }
      out[name] = value;
    }
  }
  return out;
}

/**
 * Owns every pty: tabs, smart blocks, agent awareness and runs (TM-01, SM-01 to SM-05, CR-02/03).
 * One instance lives in the pty utility process.
 */
export class TerminalManager {
  private readonly terminals = new Map<string, Terminal>();
  /**
   * HI-17 / SM-16: terminals in a remote workspace run the system `ssh` with a forced tty: `cd` into the folder,
   * then the login shell (or the program). `base` is `<userData>/remote-hosts`; `local` (tests only) runs the
   * shell here instead, as this machine stands in for the remote one.
   */
  remote: { base: string; ssh: () => string | null; local?: boolean; runtimeDir?: string; control?: string | null } | null = null;

  /** SM-23: where the `ade` command is, and the folder it leaves its requests in. */
  handover: { bin: string; inbox: string } | null = null;

  constructor(
    private readonly spawnPty: PtyFactory,
    private readonly events: TerminalEvents,
    private readonly scriptsDir?: string,
    private readonly platform: NodeJS.Platform = process.platform,
    /** Where to look for shells; tests pass a fake file system. */
    private readonly shellProbe?: ShellProbe,
  ) {}

  shells() {
    return detectShells(this.platform, ...(this.shellProbe ? [this.shellProbe] : []));
  }

  list(): TerminalInfo[] {
    return [...this.terminals.values()].map((t) => t.info);
  }

  clearBlocks(id: string): void {
    this.terminals.get(id)?.builder?.clearFinished();
  }

  blocks(id: string): CommandBlock[] {
    const t = this.terminals.get(id);
    if (!t?.builder) return [];
    return t.builder.running ? [...t.builder.blocks, t.builder.running] : t.builder.blocks;
  }

  /** The first shell found; with none, PowerShell from the PATH on Windows and `/bin/sh` (not bash, so plain) elsewhere. */
  private defaultShell(): { id: ShellKind; path: string; plainOnly?: boolean } {
    const found = this.shells()[0];
    if (found) return found;
    return this.platform === 'win32' ? { id: 'powershell', path: 'powershell.exe' } : { id: 'bash', path: '/bin/sh', plainOnly: true };
  }

  /** Resolves a program so it can run without a shell (npm `.cmd` shims become `node script.js`). */
  private resolveProgram(command: string[], cwd: string): { file: string; args: string[] } {
    const [head = '', ...rest] = command;
    // node-pty's own error for a missing program is a bare "File not found:" without the name.
    const found = /[\\/]/.test(head) ? resolve(cwd, head) : findOnPath(head);
    if (found && !existsSync(found)) throw new RpcError('not_found', `${head} was not found in ${cwd}.`);
    if (!found) throw new RpcError('not_found', `${head || 'The command'} was not found on the PATH.`);
    const ext = extname(found).toLowerCase();
    if (this.platform === 'win32' && (ext === '.cmd' || ext === '.bat')) {
      const spawnable = toSpawnable(found, findOnPath('node') ?? 'node');
      if (spawnable) return { file: spawnable.command, args: [...spawnable.args, ...rest] };
      // A batch file that is not an npm shim can only run through cmd.exe. The arguments come from the
      // user's own run configuration, never from an agent.
      const batch = batchCommand(found);
      return { file: batch.command, args: [...batch.args, ...rest] };
    }
    return { file: found, args: rest };
  }

  create(opts: {
    kind: TerminalKind;
    shell?: ShellKind;
    cwd: string;
    cols: number;
    rows: number;
    sessionId: string | null;
    command?: string[];
    title?: string;
    runId?: string;
    env?: Record<string, string>;
    agentId?: AgentId;
    telegram?: boolean;
    /** TM-01: a restored terminal's name the user gave it. */
    name?: string;
    workspaceId?: string | null;
  }): TerminalInfo {
    const id = randomUUID();
    let file: string;
    let args: string[];
    let extraEnv: Record<string, string> = {};
    let smart = false;
    let shellName: string;
    let spawnCwd = opts.cwd;
    const remote = this.remote ? parseVirtual(this.remote.base, opts.cwd) : null;
    let note: string | null = null;
    let shOnly = false;
    let nonce: string | null = null;

    if (remote && !this.remote!.local) {
      // A run without the variables it was given would only look like it worked. They are secrets, so not in ssh's arguments.
      if (opts.env && Object.keys(opts.env).length) throw new RpcError('remote_unsupported', 'Environment sets are not sent to another machine yet. Choose no environment for this run configuration, or set the variables on that machine.');
      const ssh = this.remote!.ssh();
      const destination = parseDestination(remote.destination);
      if (!ssh) throw new RpcError('no_ssh', 'The OpenSSH client (ssh) was not found on this computer.');
      if (!destination) throw new RpcError('bad_host', `${remote.destination} is not a host ADE can reach.`);
      file = ssh;
      const control = this.remote!.control ?? null;
      if (control && this.remote!.runtimeDir) ensureRuntimeDir(this.remote!.runtimeDir);
      args = sshArgs({ destination, batch: false, tty: true, command: terminalCommand(remote.remotePath, opts.command), control });
      shellName = opts.command?.[0] ?? 'ssh';
      spawnCwd = homedir();
      if (opts.kind === 'smart') note = `Remote terminal on ${remote.destination}. Command blocks: ${REMOTE_UNSUPPORTED.toLowerCase()} yet.`;
    } else if (opts.command?.length) {
      ({ file, args } = this.resolveProgram(opts.command, remote ? remote.remotePath : opts.cwd));
      shellName = opts.command[0]!;
    } else {
      const shells = this.shells();
      const chosen: { id: ShellKind; path: string; plainOnly?: boolean } = (opts.shell && shells.find((s) => s.id === opts.shell)) || this.defaultShell();
      // `/bin/sh` may be dash, which refuses bash's --init-file: it runs as a plain terminal and says so.
      shellName = chosen.plainOnly ? 'sh' : chosen.id;
      shOnly = !!chosen.plainOnly;
      if (shOnly && opts.kind === 'smart') note = 'No bash, zsh or fish was found, so this terminal runs /bin/sh as a plain terminal.';
      const launch = opts.kind === 'smart' && !chosen.plainOnly ? smartLaunch(chosen.id, chosen.path, this.scriptsDir) : plainLaunch(chosen.path);
      file = launch.file;
      args = launch.args;
      smart = launch.integrated;
      // Hunt 7: the shell appends this to its integration sequences, so a program's output cannot forge them.
      if (smart) nonce = randomBytes(16).toString('hex');
      extraEnv = launch.env;
    }

    const env = mergeEnv(this.platform, process.env as Record<string, string>, extraEnv, opts.env ?? {}, { TERM_PROGRAM: 'ADE', COLORTERM: 'truecolor' }, this.handover && !remote && !opts.runId ? { ADE_TERMINAL: id, ADE_INBOX: this.handover.inbox, PATH: `${this.handover.bin}${delimiter}${opts.env?.PATH ?? process.env.PATH ?? ''}` } : {}, nonce ? { ADE_SHELL_NONCE: nonce } : {});
    const pty = this.spawnPty(file, args, { cwd: remote && !this.remote!.local ? spawnCwd : remote ? remote.remotePath : opts.cwd, env, cols: opts.cols, rows: opts.rows, name: 'xterm-256color' });
    const info: TerminalInfo = {
      id,
      kind: opts.kind,
      shell: shellName,
      cwd: opts.cwd,
      sessionId: opts.sessionId,
      title:
        opts.title ??
        (remote
          ? `${opts.kind === 'agent-ui' ? `${shellName} UI` : 'Remote'} · ${remote.destination}`
          : opts.kind === 'agent-ui'
            ? `${shellName} UI`
            : `${opts.kind === 'smart' && !shOnly ? 'Smart' : 'Plain'} · ${shellName}`),
      pid: pty.pid,
      smart,
      agentState: opts.kind === 'agent-ui' ? 'working' : 'none',
      agentId: opts.kind === 'agent-ui' ? (opts.agentId ?? null) : null,
      command: opts.kind === 'agent-ui' ? (opts.command?.join(' ') ?? null) : null,
      watch: null,
      // SM-22: on by default in smart PowerShell and bash; a restored terminal keeps its remembered choice.
      telegram: alertEligible({ kind: opts.kind, shell: shellName, smart }) ? (opts.telegram ?? true) : null,
      name: opts.name ?? null,
      workspaceId: opts.workspaceId ?? null,
    };
    const term: Terminal = {
      info,
      pty,
      parser: smart || opts.kind === 'agent-ui' ? new ShellIntegrationParser(nonce) : null,
      builder: smart ? new BlockBuilder((b) => this.events.block(id, b), Date.now, `${id.slice(0, 4)}-`) : null,
      idleTimer: null,
      fallbackTimer: null,
      runId: opts.runId ?? null,
      output: '',
      watch: initialWatch(),
      watchTimer: null,
      alert: initialAlert(),
      alertTimer: null,
      atPrompt: false,
      promptTimer: null,
      pending: [],
      startCwd: opts.cwd,
      late: false,
      telegramChoice: opts.telegram ?? true,
      exitWaiters: [],
    };
    this.terminals.set(id, term);
    // HI-17: say once, in the terminal, what a remote terminal (or a /bin/sh fallback) does not have.
    if (note) this.events.data(id, `\x1b[2m${note}\x1b[0m\r\n`);

    if (smart) {
      // SM-02: a shell that does not report integration falls back to a plain terminal with a notice. The parser keeps
      // listening, so a slow profile (conda, a network drive) gets its smart terminal once the shell is ready.
      term.fallbackTimer = setTimeout(() => {
        if (term.builder && !term.builder.integrated) {
          term.builder = null;
          term.late = true;
          this.clearWatch(term);
          this.clearAlert(term);
          this.update(term, { smart: false, watch: null, telegram: null });
          this.settlePending(term, { started: false, reason: 'not-smart' });
          this.events.data(id, '\r\n\x1b[33m[ADE] Shell integration has not started yet; this terminal runs as a plain terminal until it does.\x1b[0m\r\n');
        }
      }, INTEGRATION_GRACE_MS);
    }

    pty.onData((data) => this.onData(term, data));
    pty.onExit(({ exitCode }) => this.onExit(term, exitCode));
    return info;
  }

  /** SM-02: the integration of a slow shell arrived after the fallback: blocks, watches and alerts work from here on. */
  private becomeSmart(term: Terminal) {
    const { id, kind, shell } = term.info;
    term.late = false;
    term.builder = new BlockBuilder((b) => this.events.block(id, b), Date.now, `${id.slice(0, 4)}-`);
    this.update(term, { smart: true, telegram: alertEligible({ kind, shell, smart: true }) ? term.telegramChoice : null });
    this.events.data(id, '\r\n\x1b[2m[ADE] The shell is ready; this is a smart terminal now.\x1b[0m\r\n');
  }

  private update(term: Terminal, patch: Partial<TerminalInfo>) {
    term.info = { ...term.info, ...patch };
    this.events.changed(term.info);
  }

  private onData(term: Terminal, data: string) {
    this.events.data(term.info.id, data);
    if (term.runId) {
      term.output += data;
      if (term.output.length > RUN_OUTPUT_LIMIT) term.output = term.output.slice(-RUN_OUTPUT_LIMIT);
    }
    let notified = false;
    if (term.parser) {
      // One terminal's odd output must never crash the pty process (and with it every other terminal).
      try {
        for (const raw of term.parser.feed(data)) {
          // SM-13: OSC 7 gives `C:/x` (PowerShell) or `/c/x` (Git Bash) on Windows; ADE uses the native form.
          const e: ShellEvent = raw.type === 'cwd' ? { ...raw, path: normaliseShellPath(raw.path, this.platform) } : raw;
          if (term.late && LATE_EVENTS.has(e.type)) this.becomeSmart(term);
          term.builder?.push(e);
          if (term.builder) this.onShellEvent(term, e);
          if (e.type === 'cwd' && !term.late && e.path !== term.info.cwd) this.update(term, { cwd: e.path });
          if (e.type === 'notify' && term.info.kind === 'agent-ui') {
            notified = true;
            this.update(term, { agentState: 'waiting' });
          }
        }
      } catch (err) {
        console.error(`[pty] shell integration failed for terminal ${term.info.id}:`, err);
      }
    }
    if (term.info.kind === 'agent-ui' && !notified) {
      // SM-04: output means working; a quiet agent UI is waiting for the user.
      if (term.info.agentState !== 'working' && term.info.agentState !== 'finished') this.update(term, { agentState: 'working' });
      if (term.idleTimer) clearTimeout(term.idleTimer);
      term.idleTimer = setTimeout(() => {
        if (term.info.agentState === 'working') this.update(term, { agentState: 'waiting' });
      }, AGENT_IDLE_MS);
    }
  }

  /** SM-19 and SM-21: block boundaries and output feed the watch; prompts release commands waiting to run. */
  private onShellEvent(term: Terminal, e: ShellEvent) {
    const at = Date.now();
    switch (e.type) {
      case 'prompt-start':
        if (term.promptTimer) clearTimeout(term.promptTimer);
        term.promptTimer = setTimeout(() => {
          term.promptTimer = null;
          term.atPrompt = true;
          this.flushPending(term);
        }, PROMPT_SETTLE_MS);
        return;
      case 'command-start':
        if (term.promptTimer) clearTimeout(term.promptTimer);
        term.promptTimer = null;
        term.atPrompt = true;
        this.flushPending(term);
        return;
      case 'output-start': {
        if (term.promptTimer) clearTimeout(term.promptTimer);
        term.promptTimer = null;
        term.atPrompt = false;
        const running = term.builder?.running;
        // Enter on an empty line is not a command; a watch waiting for the next one keeps waiting.
        if (running && running.command.trim()) {
          this.stepWatch(term, { type: 'start', blockId: running.id, command: running.command, at });
          if (term.info.telegram !== null) this.stepAlert(term, { type: 'start', blockId: running.id, command: running.command, at });
        }
        return;
      }
      case 'text':
        if (term.watch.running) this.stepWatch(term, { type: 'output', text: e.text, at });
        if (term.alert.cli) this.stepAlert(term, { type: 'output', at });
        return;
      case 'notify':
        if (term.alert.cli) this.stepAlert(term, { type: 'notify', at });
        return;
      case 'command-end':
        if (term.watch.running) this.stepWatch(term, { type: 'end', exitCode: e.exitCode, at });
        if (term.alert.cli) this.stepAlert(term, { type: 'end', exitCode: e.exitCode, at });
        return;
      default:
        return;
    }
  }

  private stepWatch(term: Terminal, event: WatchEvent) {
    const { state, fired } = watchStep(term.watch, event);
    term.watch = state;
    const at = Date.now();
    for (const f of fired) this.events.watchFired?.({ id: term.info.id, ...f, at });
    if (term.info.watch !== state.rule) this.update(term, { watch: state.rule });
    if (term.watchTimer) clearTimeout(term.watchTimer);
    term.watchTimer = null;
    const wake = nextWakeAt(state);
    if (wake !== null) term.watchTimer = setTimeout(() => this.stepWatch(term, { type: 'timer', at: Date.now() }), Math.max(0, wake - at));
  }

  /** SM-22: feeds the alert reducer; an alert leaves only while the terminal's Telegram switch is on. */
  private stepAlert(term: Terminal, event: AlertEvent) {
    const { state, fired } = alertStep(term.alert, event);
    term.alert = state;
    const at = Date.now();
    if (term.info.telegram === true) for (const f of fired) this.events.agentFinished?.({ id: term.info.id, cli: f.cli, outcome: f.outcome, exitCode: f.exitCode, durationMs: Math.round(f.durationMs), at });
    if (term.alertTimer) clearTimeout(term.alertTimer);
    term.alertTimer = null;
    const wake = nextAlertWakeAt(state);
    if (wake !== null) term.alertTimer = setTimeout(() => this.stepAlert(term, { type: 'timer', at: Date.now() }), Math.max(0, wake - at));
  }

  private clearAlert(term: Terminal) {
    if (term.alertTimer) clearTimeout(term.alertTimer);
    term.alertTimer = null;
    term.alert = initialAlert();
  }

  /**
   * SM-23: closes the agent CLI in a terminal the way a user does, with Ctrl C: the first may stop its turn or clear
   * its input, and most CLIs want a second one to leave. Its conversation is kept by the CLI. True once it has ended.
   */
  async endCli(id: string): Promise<boolean> {
    const running = () => {
      const t = this.terminals.get(id);
      if (!t) return false;
      return t.info.kind === 'agent-ui' || !!(t.builder?.running && detectAgentCli(t.builder.running.command));
    };
    for (let press = 0; press < 6 && running(); press++) {
      this.terminals.get(id)?.pty.write('\x03');
      for (let waited = 0; waited < 700 && running(); waited += 50) await new Promise((r) => setTimeout(r, 50));
    }
    // A CLI that saves on its way out takes a moment.
    for (let waited = 0; waited < 3000 && running(); waited += 50) await new Promise((r) => setTimeout(r, 50));
    return !running();
  }

  /** TM-01: names a terminal (any kind); null goes back to the name ADE gives it. The pty boundary checked the name. */
  rename(id: string, name: string | null): void {
    const t = this.terminals.get(id);
    if (!t) throw new RpcError('not_found', 'This terminal has closed.');
    if (t.info.name !== name) this.update(t, { name });
  }

  /** SM-22: turns Telegram alerts on or off for one terminal. Only where they are offered. */
  setTelegram(id: string, on: boolean): void {
    const t = this.terminals.get(id);
    if (!t) throw new RpcError('not_found', 'This terminal has closed.');
    if (t.info.telegram === null) throw new RpcError('not_supported', 'Telegram alerts work in smart PowerShell and bash terminals only.');
    if (t.info.telegram !== on) this.update(t, { telegram: on });
  }

  private clearWatch(term: Terminal) {
    if (term.watchTimer) clearTimeout(term.watchTimer);
    term.watchTimer = null;
    term.watch = initialWatch();
  }

  /** SM-19: watches the running command, or the next one; null stops watching. Smart terminals only. */
  watch(id: string, rule: WatchRule | null): void {
    const t = this.terminals.get(id);
    if (!t) throw new RpcError('not_found', 'This terminal has closed.');
    if (!t.builder) throw new RpcError('not_supported', 'Watching needs a smart terminal.');
    this.stepWatch(t, { type: 'set', rule, at: Date.now() });
  }

  /**
   * SM-21: types one command into a smart shell when its prompt is ready, the same way a keystroke or Re-run does.
   * Waits for the next prompt while the shell starts or a command runs.
   */
  runWhenReady(id: string, command: string): Promise<RunWhenReadyResult> {
    const t = this.terminals.get(id);
    if (!t) return Promise.resolve({ started: false, reason: 'gone' });
    if (!t.builder) return Promise.resolve({ started: false, reason: 'not-smart' });
    return new Promise((resolve) => {
      const entry: PendingRun = {
        command,
        resolve,
        timer: setTimeout(() => {
          t.pending = t.pending.filter((p) => p !== entry);
          resolve({ started: false, reason: 'timeout' });
        }, READY_TIMEOUT_MS),
      };
      t.pending.push(entry);
      this.flushPending(t);
    });
  }

  private flushPending(term: Terminal) {
    if (!term.atPrompt || term.builder?.running) return;
    const next = term.pending.shift();
    if (!next) return;
    clearTimeout(next.timer);
    // One command per prompt; the rest wait for the prompt after it.
    term.atPrompt = false;
    term.pty.write(`${next.command}\r`);
    next.resolve({ started: true });
  }

  private settlePending(term: Terminal, result: RunWhenReadyResult) {
    for (const p of term.pending) {
      clearTimeout(p.timer);
      p.resolve(result);
    }
    term.pending = [];
  }

  private onExit(term: Terminal, exitCode: number | null) {
    if (term.idleTimer) clearTimeout(term.idleTimer);
    if (term.fallbackTimer) clearTimeout(term.fallbackTimer);
    if (term.promptTimer) clearTimeout(term.promptTimer);
    this.clearWatch(term);
    this.clearAlert(term);
    this.settlePending(term, { started: false, reason: 'gone' });
    if (term.info.kind === 'agent-ui') this.update(term, { agentState: 'finished' });
    this.events.exit(term.info.id, exitCode);
    if (term.runId) this.events.runFinished(term.runId, exitCode, stripAnsi(rejoinConptyWraps(term.output)));
    this.terminals.delete(term.info.id);
    for (const w of term.exitWaiters.splice(0)) w();
  }

  write(id: string, data: string) {
    const t = this.terminals.get(id);
    if (!t) return;
    t.pty.write(data);
    // SM-22: Enter typed into an agent CLI starts its turn.
    if (t.alert.cli) this.stepAlert(t, { type: 'input', data, at: Date.now() });
  }

  resize(id: string, cols: number, rows: number) {
    const t = this.terminals.get(id);
    if (!t) return;
    try {
      t.pty.resize(cols, rows);
    } catch {
      return; // It ended this moment; its exit is on the way.
    }
    if (t.watch.running) this.stepWatch(t, { type: 'resize', at: Date.now() });
    if (t.alert.cli) this.stepAlert(t, { type: 'resize', at: Date.now() });
  }

  /** TM-06: kills the process tree, not just the shell, and waits (up to `KILL_WAIT_MS`) until the pty has exited. */
  async kill(id: string) {
    const t = this.terminals.get(id);
    if (!t) return;
    const exited = new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, KILL_WAIT_MS);
      t.exitWaiters.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
    const hangUp = () => {
      try {
        t.pty.kill();
      } catch {
        // already gone
      }
    };
    // Linux: hang up first (node-pty sends SIGHUP). An interactive shell ignores SIGTERM and runs each job in its own
    // process group, out of reach of the group kill; on SIGHUP it ends its jobs itself. Then the tree kill.
    if (this.platform !== 'win32') hangUp();
    await killTree(t.pty.pid, this.platform);
    if (this.platform === 'win32') hangUp();
    await exited;
  }

  /**
   * TM-06: ends a session's terminals before its worktree goes away: those started for the session and, given its
   * worktree, every terminal started or now working inside it (a shell's folder locks the worktree on Windows).
   * Resolves once they have exited. Returns the ids it killed.
   */
  async killSession(sessionId: string, worktree?: string | null): Promise<string[]> {
    const inside = (p: string) => !!worktree && isSameOrInside(p, worktree, this.platform);
    const ids = [...this.terminals.values()].filter((t) => t.info.sessionId === sessionId || inside(t.startCwd) || inside(t.info.cwd)).map((t) => t.info.id);
    await Promise.all(ids.map((id) => this.kill(id)));
    return ids;
  }

  /** CR-02/03: a run is a program in a pty (no shell), reported as a terminal and as a run result. */
  run(opts: { command: string[]; cwd: string; sessionId: string | null; runId: string; cols?: number; rows?: number; env?: Record<string, string>; workspaceId?: string | null }): { terminalId: string; terminal: TerminalInfo } {
    const info = this.create({
      kind: 'plain',
      cwd: opts.cwd,
      cols: opts.cols ?? 120,
      rows: opts.rows ?? 30,
      sessionId: opts.sessionId,
      command: opts.command,
      title: `Run · ${opts.command.join(' ')}`,
      runId: opts.runId,
      workspaceId: opts.workspaceId ?? null,
      ...(opts.env ? { env: opts.env } : {}),
    });
    return { terminalId: info.id, terminal: info };
  }

  async dispose() {
    await Promise.all([...this.terminals.keys()].map((id) => this.kill(id)));
  }
}
