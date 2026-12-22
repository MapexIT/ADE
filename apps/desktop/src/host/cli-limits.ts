import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { ChildProcess } from 'node:child_process';
import { killTree, spawnCommand, type Command } from '@ade/acp-client';
import { AGENT_LABELS, CLI_LIMITS_ASKABLE, CliLimits, type AgentId, type CliLimitWindow } from '@ade/contracts';

/**
 * ST-09: asks each CLI for its plan limits, the numbers its own `/status` (Codex) or `/usage` (Claude Code) shows.
 * ADE starts the CLI's own program, signed in through its own flow, and asks it; it never reads a credential or a file
 * of the CLI's, and never calls a usage service itself. Facts per CLI are in docs/DECISIONS.md ("CLI limits (ST-09)").
 *
 * - Codex (codex-acp 2.8, @openai/codex 0.170): `codex app-server` over newline-delimited JSON-RPC (the `jsonrpc`
 *   field left out, as codex-acp writes it). `initialize`, the `initialized` notification, then `account/read` and
 *   `account/rateLimits/read`. Windows carry `usedPercent` (0-100), `windowDurationMins` and `resetsAt` in seconds.
 * - Claude Code (Agent SDK 0.3.328, through claude-agent-acp 0.109): the SDK's `get_usage` control request
 *   (`usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET`, with `skipBehaviors`), the data behind `/usage`.
 *   The SDK marks it experimental, so any answer of another shape is "failed", never a guess.
 */

const ASK_TIMEOUT_MS = 25_000;
const MAX_REASON = 300;

export interface CliLimitsReader {
  read(agent: AgentId): Promise<CliLimits>;
}

const nowIso = () => new Date().toISOString();
const result = (agent: AgentId, rest: Partial<CliLimits> & Pick<CliLimits, 'state'>): CliLimits => ({
  agent,
  reason: null,
  plan: null,
  windows: [],
  extra: null,
  at: nowIso(),
  ...rest,
});
const failed = (agent: AgentId, reason: string): CliLimits => result(agent, { state: 'failed', reason: reason.slice(0, MAX_REASON) });
export const notSupported = (agent: AgentId): CliLimits =>
  result(agent, { state: 'not-supported', reason: `${AGENT_LABELS[agent]} has no command ADE can ask for its plan limits.` });

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const percent = (v: number | null): number | null => (v === null ? null : Math.min(100, Math.max(0, v)));
const isoFromSeconds = (v: unknown): string | null => {
  const s = num(v);
  return s === null || s <= 0 ? null : new Date(s * 1000).toISOString();
};
const isoFrom = (v: unknown): string | null => {
  const s = str(v);
  if (!s) return null;
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
};

/** Codex's own words for a window of that length (codex-acp's `formatWindowLabel`). */
export function codexWindowLabel(minutes: number | null): string {
  if (minutes === null) return 'Limit';
  if (minutes < 60) return `${minutes}m limit`;
  if (minutes < 1440) return `${Math.round(minutes / 60)}h limit`;
  if (minutes < 10080) return `${Math.round(minutes / 1440)}d limit`;
  return 'Weekly limit';
}

/**
 * The windows in Codex's `account/rateLimits/read` answer. `rateLimitsByLimitId` (one snapshot per limit) wins over
 * the single `rateLimits`, as in codex-acp. Returns null when the answer has neither.
 */
export function fromCodexRateLimits(response: unknown): { windows: CliLimitWindow[]; extra: string | null; plan: string | null } | null {
  const r = obj(response);
  if (!r) return null;
  const byId = obj(r.rateLimitsByLimitId);
  const snapshots: [string, Record<string, unknown>][] = byId
    ? Object.entries(byId).flatMap(([id, s]) => (obj(s) ? [[id, obj(s)!] as [string, Record<string, unknown>]] : []))
    : [];
  if (!snapshots.length) {
    const single = obj(r.rateLimits);
    if (!single) return null;
    snapshots.push([str(single.limitId) ?? 'codex', single]);
  }
  const windows: CliLimitWindow[] = [];
  const extras: string[] = [];
  let plan: string | null = null;
  for (const [id, s] of snapshots) {
    const name = str(s.limitName) ?? (str(s.limitId) ?? id);
    // The main limit is called "codex"; others (a model's own bucket) carry their name in front, as Codex prints them.
    const prefix = name === 'codex' ? '' : `${name} `;
    for (const key of ['primary', 'secondary'] as const) {
      const w = obj(s[key]);
      if (!w) continue;
      const used = percent(num(w.usedPercent));
      windows.push({ label: `${prefix}${codexWindowLabel(num(w.windowDurationMins))}`.slice(0, 80), usedPercent: used, resetsAt: isoFromSeconds(w.resetsAt) });
    }
    const credits = obj(s.credits);
    if (credits?.unlimited === true) extras.push(`${prefix}Credits: unlimited`);
    else if (str(credits?.balance)) extras.push(`${prefix}Credits: ${str(credits?.balance)}`);
    plan ??= str(s.planType);
  }
  return { windows: windows.slice(0, 20), extra: extras.length ? extras.join(' · ').slice(0, 200) : null, plan: plan === 'unknown' ? null : plan };
}

/** Formats an amount in minor units of a currency ("1234" in USD is "$12.34"); USD when the code is missing or unknown. */
export function moneyFormat(currency: string | null): (minor: number) => string {
  const code = currency && /^[A-Za-z]{3}$/.test(currency) ? currency.toUpperCase() : 'USD';
  let fmt: Intl.NumberFormat;
  try {
    fmt = new Intl.NumberFormat('en-GB', { style: 'currency', currency: code, currencyDisplay: 'narrowSymbol' });
  } catch {
    fmt = new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol' });
  }
  const digits = fmt.resolvedOptions().maximumFractionDigits ?? 2;
  return (minor) => fmt.format(minor / 10 ** digits);
}

const CLAUDE_WINDOWS: [string, string][] = [
  ['five_hour', '5-hour limit'],
  ['seven_day', 'Weekly limit'],
  ['seven_day_opus', 'Weekly limit (Opus)'],
  ['seven_day_sonnet', 'Weekly limit (Sonnet)'],
  ['seven_day_oauth_apps', 'Weekly limit (apps)'],
];

/** Claude Code's `get_usage` answer (`SDKControlGetUsageResponse`) as limits, or null when it has another shape. */
export function fromClaudeUsage(agent: AgentId, response: unknown): CliLimits | null {
  const r = obj(response);
  if (!r || typeof r.rate_limits_available !== 'boolean') return null;
  const plan = str(r.subscription_type);
  if (!r.rate_limits_available) return result(agent, { state: 'no-plan', plan, reason: 'Plan limits do not apply to how this CLI is signed in (an API key or a cloud provider).' });
  const limits = obj(r.rate_limits);
  if (!limits) return result(agent, { state: 'no-plan', plan, reason: 'The CLI did not report plan limits.' });
  const windows: CliLimitWindow[] = [];
  for (const [key, label] of CLAUDE_WINDOWS) {
    const w = obj(limits[key]);
    if (!w) continue;
    windows.push({ label, usedPercent: percent(num(w.utilization)), resetsAt: isoFrom(w.resets_at) });
  }
  if (Array.isArray(limits.model_scoped)) {
    for (const m of limits.model_scoped.slice(0, 10)) {
      const w = obj(m);
      const name = str(w?.display_name);
      if (!w || !name) continue;
      windows.push({ label: `Weekly limit (${name})`.slice(0, 80), usedPercent: percent(num(w.utilization)), resetsAt: isoFrom(w.resets_at) });
    }
  }
  const extraUsage = obj(limits.extra_usage);
  let extra: string | null = null;
  if (extraUsage?.is_enabled === true) {
    // Amounts are in minor units of `currency` (cents for USD), as the CLI's schema says.
    const used = num(extraUsage.used_credits);
    const cap = num(extraUsage.monthly_limit);
    const money = moneyFormat(str(extraUsage.currency));
    extra =
      used !== null && cap !== null
        ? `Extra usage: ${money(used)} of ${money(cap)} used this month`
        : used !== null
          ? `Extra usage: ${money(used)} used this month`
          : 'Extra usage: on';
  }
  return result(agent, { state: 'ok', plan, windows: windows.slice(0, 20), extra });
}

const errorText = (err: unknown) => String((err as Error)?.message ?? err).replace(/\s+/g, ' ').trim();

/** Words that say the CLI has nobody signed in, in an error it gave. */
const SIGNED_OUT = /not (logged|signed) in|log ?in required|authenticat|unauthori[sz]ed|\b401\b/i;

/** One newline-delimited JSON-RPC conversation with a child's stdin and stdout (the Codex app server's wire format). */
class LineRpc {
  private buffer = '';
  private next = 1;
  private readonly waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

  constructor(private readonly child: ChildProcess) {
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => this.data(chunk));
    const end = (why: string) => {
      for (const w of this.waiting.values()) w.reject(new Error(why));
      this.waiting.clear();
    };
    child.on('exit', (code) => end(`The CLI ended (exit code ${code ?? 'none'}) before it answered.`));
    child.on('error', (err) => end(errorText(err)));
  }

  private data(chunk: string): void {
    this.buffer += chunk;
    if (this.buffer.length > 4_000_000) this.buffer = this.buffer.slice(-1_000_000);
    let nl: number;
    while ((nl = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, nl).trim();
      this.buffer = this.buffer.slice(nl + 1);
      if (!line) continue;
      let msg: Record<string, unknown> | null = null;
      try {
        msg = obj(JSON.parse(line));
      } catch {
        continue;
      }
      const id = num(msg?.id);
      if (!msg || id === null || 'method' in msg) continue;
      const w = this.waiting.get(id);
      if (!w) continue;
      this.waiting.delete(id);
      const error = obj(msg.error);
      if (error) w.reject(new Error(str(error.message) ?? 'The CLI refused the request.'));
      else w.resolve(msg.result);
    }
  }

  request(method: string, params?: unknown): Promise<unknown> {
    const id = this.next++;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.child.stdin?.write(JSON.stringify(params === undefined ? { id, method } : { id, method, params }) + '\n');
    });
  }

  notify(method: string): void {
    this.child.stdin?.write(JSON.stringify({ method }) + '\n');
  }
}

const withTimeout = <T>(p: Promise<T>, ms: number, what: string): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${what} did not answer within ${Math.round(ms / 1000)} seconds.`)), ms);
    p.then(
      (v) => (clearTimeout(t), resolve(v)),
      (e: unknown) => (clearTimeout(t), reject(e instanceof Error ? e : new Error(String(e)))),
    );
  });

export interface RealReaderDeps {
  /** The bundled adapter's entry for an agent, from which its own CLI package is resolved. */
  adapterEntry(pkg: '@agentclientprotocol/claude-agent-acp' | '@agentclientprotocol/codex-acp'): string | null;
  /** How a Node script runs (Electron as Node, hidden windows on Windows). */
  nodeCommand(): Command;
  /** The environment a session of the agent gets. */
  environment(agent: AgentId): Record<string, string>;
  version: string;
}

/** Asks the real CLIs. Only built when ADE runs without the fake agent. */
export class RealCliLimitsReader implements CliLimitsReader {
  constructor(private readonly d: RealReaderDeps) {}

  read(agent: AgentId): Promise<CliLimits> {
    if (agent === 'codex') return this.codex();
    if (agent === 'claude-code') return this.claude();
    return Promise.resolve(notSupported(agent));
  }

  private async codex(): Promise<CliLimits> {
    const agent: AgentId = 'codex';
    const entry = this.d.adapterEntry('@agentclientprotocol/codex-acp');
    let codexJs: string;
    try {
      if (!entry) throw new Error('missing');
      // The same Codex the bundled adapter runs (codex-acp resolves `@openai/codex/bin/codex.js` from itself).
      codexJs = createRequire(entry).resolve('@openai/codex/bin/codex.js');
    } catch {
      return failed(agent, 'The Codex CLI is not bundled with this build.');
    }
    const node = this.d.nodeCommand();
    const child = spawnCommand({ command: node.command, args: [...node.args, codexJs, 'app-server'] }, { env: this.d.environment(agent), cwd: tmpdir(), stdio: ['pipe', 'pipe', 'ignore'] });
    const rpc = new LineRpc(child);
    try {
      return await withTimeout(
        (async () => {
          await rpc.request('initialize', { clientInfo: { name: 'ade', title: 'ADE', version: this.d.version }, capabilities: null });
          rpc.notify('initialized');
          const account = obj(obj(await rpc.request('account/read', { refreshToken: false }))?.account);
          if (!account) return result(agent, { state: 'signed-out', reason: 'Nobody is signed in to Codex. Sign in through Codex itself.' });
          const type = str(account.type);
          const accountPlan = str(account.planType);
          if (type !== 'chatgpt') return result(agent, { state: 'no-plan', reason: 'Codex is signed in with an API key or another provider, so plan limits do not apply.' });
          const parsed = fromCodexRateLimits(await rpc.request('account/rateLimits/read'));
          if (!parsed) return failed(agent, 'Codex answered in a shape ADE does not know.');
          return result(agent, { state: 'ok', windows: parsed.windows, extra: parsed.extra, plan: parsed.plan ?? (accountPlan === 'unknown' ? null : accountPlan) });
        })(),
        ASK_TIMEOUT_MS,
        'Codex',
      );
    } catch (err) {
      const text = errorText(err);
      return SIGNED_OUT.test(text) ? result(agent, { state: 'signed-out', reason: 'Nobody is signed in to Codex. Sign in through Codex itself.' }) : failed(agent, text);
    } finally {
      child.stdin?.end();
      if (child.pid) void killTree(child.pid);
    }
  }

  private async claude(): Promise<CliLimits> {
    const agent: AgentId = 'claude-code';
    const entry = this.d.adapterEntry('@agentclientprotocol/claude-agent-acp');
    let sdkPath: string;
    try {
      if (!entry) throw new Error('missing');
      // The same Agent SDK (and so the same Claude Code) the bundled adapter runs.
      sdkPath = createRequire(entry).resolve('@anthropic-ai/claude-agent-sdk');
    } catch {
      return failed(agent, 'The Claude Code CLI is not bundled with this build.');
    }
    const children: ChildProcess[] = [];
    let release: () => void = () => undefined;
    const held = new Promise<void>((r) => (release = r));
    // Streaming input that sends nothing: control requests need it, and no prompt (no model call) is made.
    const noPrompt = (): AsyncIterable<never> => ({
      [Symbol.asyncIterator]: () => ({ next: async () => (await held, { done: true as const, value: undefined as never }) }),
    });
    let q: { close(): void; usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET(o?: { skipBehaviors?: boolean }): Promise<unknown> } | null = null;
    try {
      const sdk = (await import(/* @vite-ignore */ pathToFileURL(sdkPath).href)) as { query(p: { prompt: AsyncIterable<never>; options: Record<string, unknown> }): typeof q };
      const env = this.d.environment(agent);
      q = sdk.query({
        prompt: noPrompt(),
        options: {
          cwd: tmpdir(),
          env,
          persistSession: false,
          settingSources: [],
          stderr: () => undefined,
          // Started with an argument array and a hidden window, and ended with its whole tree (CLAUDE.md rule 10).
          spawnClaudeCodeProcess: (o: { command: string; args: string[]; cwd?: string; env: Record<string, string | undefined> }) => {
            const child = spawnCommand({ command: o.command, args: o.args }, { cwd: o.cwd ?? tmpdir(), env: o.env as NodeJS.ProcessEnv, stdio: ['pipe', 'pipe', 'ignore'] });
            children.push(child);
            return child;
          },
        },
      });
      if (!q) return failed(agent, 'The Claude Code SDK did not start.');
      const answer = await withTimeout(q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true }), ASK_TIMEOUT_MS, 'Claude Code');
      return fromClaudeUsage(agent, answer) ?? failed(agent, 'Claude Code answered in a shape ADE does not know.');
    } catch (err) {
      const text = errorText(err);
      return SIGNED_OUT.test(text) ? result(agent, { state: 'signed-out', reason: 'Nobody is signed in to Claude Code. Sign in through Claude Code itself.' }) : failed(agent, text);
    } finally {
      release();
      try {
        q?.close();
      } catch {
        // already closed
      }
      for (const c of children) if (c.pid) void killTree(c.pid);
    }
  }
}

/**
 * End-to-end runs: the answers come from a JSON file (an array of partial `CliLimits`, by agent), read on every ask so
 * a test can change them. Without the file every CLI is "not supported". Never asks a real CLI.
 */
export class FileCliLimitsReader implements CliLimitsReader {
  constructor(private readonly file: string | null) {}

  read(agent: AgentId): Promise<CliLimits> {
    if (!this.file) return Promise.resolve(notSupported(agent));
    try {
      const list = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<CliLimits>[];
      const found = list.find((l) => l.agent === agent);
      if (!found) return Promise.resolve(notSupported(agent));
      return Promise.resolve(CliLimits.parse({ ...result(agent, { state: 'ok' }), ...found, at: nowIso() }));
    } catch (err) {
      return Promise.resolve(failed(agent, errorText(err)));
    }
  }
}

/**
 * Keeps the last answer per CLI so a page that refreshes often does not start a CLI each time, and asks each CLI at
 * most once at a time.
 */
export class CliLimitsService {
  private readonly last = new Map<AgentId, CliLimits>();
  private readonly asking = new Map<AgentId, Promise<CliLimits>>();

  constructor(
    private readonly reader: CliLimitsReader,
    private readonly clock: () => number = Date.now,
  ) {}

  async get(agents: AgentId[], maxAgeSeconds: number): Promise<CliLimits[]> {
    return Promise.all(agents.map((a) => (CLI_LIMITS_ASKABLE.includes(a) ? this.one(a, maxAgeSeconds) : Promise.resolve(notSupported(a)))));
  }

  private one(agent: AgentId, maxAgeSeconds: number): Promise<CliLimits> {
    const last = this.last.get(agent);
    // A second's slack, so a page refreshing every N seconds gets a new answer each time.
    if (last && this.clock() - Date.parse(last.at) < Math.max(0, maxAgeSeconds - 1) * 1000) return Promise.resolve(last);
    const running = this.asking.get(agent);
    if (running) return running;
    const ask = this.reader
      .read(agent)
      .catch((err: unknown) => failed(agent, errorText(err)))
      .then((answer) => {
        const stamped = { ...answer, at: new Date(this.clock()).toISOString() };
        this.last.set(agent, stamped);
        return stamped;
      })
      .finally(() => this.asking.delete(agent));
    this.asking.set(agent, ask);
    return ask;
  }
}
