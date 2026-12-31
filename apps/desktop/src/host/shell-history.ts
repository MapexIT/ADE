import { open } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { CommandFound } from '@ade/contracts';
import { hasWords, searchWords } from '@ade/shell-integration';
import type { Runner } from './connectors.ts';

/** The shells whose own saved history SM-11 searches. */
export type HistoryShell = 'powershell' | 'bash';

/** At most this much of the end of a history file is read; older commands are left out. */
export const SHELL_HISTORY_MAX_BYTES = 4 * 1024 * 1024;

/**
 * Commands from a PSReadLine history file, oldest first. PSReadLine saves a multi-line command with a backtick at
 * the end of each line but the last. Pure.
 */
export function parsePsReadLine(text: string): string[] {
  const out: string[] = [];
  let pending: string[] = [];
  for (const raw of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    if (raw.endsWith('`')) {
      pending.push(raw.slice(0, -1));
      continue;
    }
    const command = [...pending, raw].join('\n');
    pending = [];
    if (command.trim()) out.push(command);
  }
  if (pending.length) out.push(pending.join('\n'));
  return out;
}

/** Commands from a bash history file, oldest first. `#1733312345` lines are timestamps (HISTTIMEFORMAT), not commands. Pure. */
export function parseBashHistory(text: string): string[] {
  return text.split(/\r?\n/).filter((l) => l.trim() && !/^#\d+$/.test(l));
}

/** Newest first, each command once, with every word of the query (case ignored), at most `limit`. Pure. */
export function newestMatching(commands: readonly string[], query: string, limit: number): string[] {
  const words = searchWords(query);
  const seen = new Set<string>();
  const out: string[] = [];
  for (let i = commands.length - 1; i >= 0 && out.length < limit; i--) {
    const c = commands[i]!;
    if (seen.has(c)) continue;
    seen.add(c);
    if (hasWords(c, words)) out.push(c);
  }
  return out;
}

export interface ShellHistoryDeps {
  /** Reads the last `max` bytes of a file as UTF-8 with its modification time, or null when it is missing. */
  readTail: (path: string, max: number) => Promise<{ text: string; mtimeMs: number } | null>;
  run: Runner;
  /** PowerShell executables on this machine (pwsh and Windows PowerShell); each is asked for its HistorySavePath. */
  powershells: () => string[];
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  home?: string;
}

/**
 * SM-11: the shells' own saved history, so Command history finds what was typed before ADE or outside it. PowerShell's
 * file is wherever `(Get-PSReadLineOption).HistorySavePath` says (asked once per executable); bash's is `$HISTFILE`
 * or `~/.bash_history`. Read-only: ADE never writes or trims these files. Each file is parsed again only when it
 * changed.
 */
export class ShellHistory {
  private psPaths: Promise<string[]> | null = null;
  private cache = new Map<string, { mtimeMs: number; commands: string[] }>();

  constructor(private readonly deps: ShellHistoryDeps) {}

  private home(): string {
    return this.deps.home ?? homedir();
  }

  /** Where PSReadLine saves when it cannot be asked: its documented default for the platform. */
  private psDefault(): string {
    const { env, platform } = this.deps;
    if (platform === 'win32') return join(env.APPDATA ?? join(this.home(), 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'PowerShell', 'PSReadLine', 'ConsoleHost_history.txt');
    return join(env.XDG_DATA_HOME || join(this.home(), '.local', 'share'), 'powershell', 'PSReadLine', 'ConsoleHost_history.txt');
  }

  /** `(Get-PSReadLineOption).HistorySavePath` from each PowerShell, printed as UTF-8 so a non-ASCII home survives. */
  private powershellPaths(): Promise<string[]> {
    this.psPaths ??= (async () => {
      const script = '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; (Get-PSReadLineOption).HistorySavePath';
      const found = new Set<string>();
      for (const exe of this.deps.powershells()) {
        const res = await this.deps.run(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], this.deps.env).catch(() => null);
        const path = res && res.code === 0 ? res.stdout.trim().split(/\r?\n/).pop()?.trim() : '';
        if (path) found.add(path);
      }
      if (!found.size) found.add(this.psDefault());
      return [...found];
    })();
    return this.psPaths;
  }

  private bashPath(): string {
    return this.deps.env.HISTFILE || join(this.home(), '.bash_history');
  }

  private async commands(path: string, shell: HistoryShell): Promise<{ commands: string[]; mtimeMs: number }> {
    const file = await this.deps.readTail(path, SHELL_HISTORY_MAX_BYTES).catch(() => null);
    if (!file) return { commands: [], mtimeMs: 0 };
    const cached = this.cache.get(path);
    if (cached && cached.mtimeMs === file.mtimeMs) return cached;
    const entry = { mtimeMs: file.mtimeMs, commands: shell === 'powershell' ? parsePsReadLine(file.text) : parseBashHistory(file.text) };
    this.cache.set(path, entry);
    return entry;
  }

  /**
   * Matching commands from every shell's history, newest first per file. The files keep no times, so `at` is the
   * file's last change for all of its commands.
   */
  async search(query: string, limit = 200): Promise<CommandFound[]> {
    const files: { path: string; shell: HistoryShell }[] = [...(await this.powershellPaths()).map((path) => ({ path, shell: 'powershell' as const })), { path: this.bashPath(), shell: 'bash' }];
    const out: CommandFound[] = [];
    for (const { path, shell } of files) {
      const { commands, mtimeMs } = await this.commands(path, shell);
      const at = new Date(mtimeMs || Date.now()).toISOString();
      for (const command of newestMatching(commands, query, limit)) {
        const run = { id: null, at, exitCode: null, durationMs: null, cwd: null, sessionId: null, terminalId: null, blockId: null, hasOutput: false };
        out.push({ source: shell, command, runs: [run], runCount: 1, lines: [], lineCount: 0 });
      }
    }
    return out;
  }
}

/** The last `max` bytes of a file as UTF-8 (from the first whole line when cut) with its modification time; null when missing. */
export async function readTail(path: string, max: number): Promise<{ text: string; mtimeMs: number } | null> {
  const handle = await open(path, 'r').catch(() => null);
  if (!handle) return null;
  try {
    const { size, mtimeMs } = await handle.stat();
    const length = Math.min(size, max);
    const buf = Buffer.alloc(length);
    await handle.read(buf, 0, length, size - length);
    let text = buf.toString('utf8');
    if (length < size) text = text.slice(text.indexOf('\n') + 1);
    return { text, mtimeMs };
  } finally {
    await handle.close();
  }
}
