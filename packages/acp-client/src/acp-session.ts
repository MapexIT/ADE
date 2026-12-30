import { type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { remoteFor } from '@ade/remote';
import { dirname, isAbsolute } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import type { AgentCapabilities, AgentOption, PermissionDecision, PromptBlock, SessionMode, TurnTokens } from '@ade/contracts';
import {
  client as acpClient,
  ndJsonStream,
  RequestError,
  type AnyMessage,
  type ClientConnection,
  type InitializeResponse,
  type McpServer,
  type SessionConfigOption,
  type SessionModeState,
  type Stream,
  // ST-11: the unstable entry, whose schema knows `session.promptSuggestions` and `prompt_suggestions_update`; the
  // stable one drops both. Same API; its schema is a superset of the stable one.
} from '@agentclientprotocol/sdk/unstable';
// SR-12: `session/fork` is still unstable in ACP, so its types come from the SDK's unstable entry (types only).
import type { AgentCapabilities as UnstableAgentCapabilities, ClientCapabilities as UnstableClientCapabilities, ForkSessionRequest, ForkSessionResponse } from '@agentclientprotocol/sdk/unstable';
import { redactSecrets } from './env.ts';
import { insideRoot } from './inside.ts';
import { APP_VERSION, redactSecrets as redactText } from '@ade/contracts';
import { formQuestions, mapSessionUpdate, permissionDetail, readModeOption, readOptions, readTurnTokens, readUsage, reportsSubagents, toAcpContent, toToolKind, type UsageSnapshot } from './mapping.ts';
import { killTree, spawnCommand, type Command } from './process.ts';
import type { AgentEvent, AgentSession, ChildLike, LaunchWrapper, McpServerSpec, PermissionHandler, QuestionHandler, StartOptions, StopReason } from './types.ts';

export const ADE_CLIENT_INFO = { name: 'ade', title: 'ADE', version: APP_VERSION };

/** Thrown when the agent refuses to start a session because the user is not signed in. */
export class AgentAuthRequiredError extends Error {
  constructor(message = 'The agent needs you to sign in through its own flow.') {
    super(message);
    this.name = 'AgentAuthRequiredError';
  }
}

function tap(stream: Stream, log: ((direction: 'in' | 'out', body: string) => void) | undefined): Stream {
  if (!log) return stream;
  const incoming = new TransformStream<AnyMessage, AnyMessage>({
    transform(msg, controller) {
      log('in', redactSecrets(JSON.stringify(msg)));
      controller.enqueue(msg);
    },
  });
  const outgoing = new TransformStream<AnyMessage, AnyMessage>({
    transform(msg, controller) {
      log('out', redactSecrets(JSON.stringify(msg)));
      controller.enqueue(msg);
    },
  });
  void outgoing.readable.pipeTo(stream.writable).catch(() => undefined);
  return { readable: stream.readable.pipeThrough(incoming), writable: outgoing.writable };
}

/** HI-17: spawns on this machine, or through the wrapper when it starts processes itself (on a remote machine). */
function startProcess(wrapper: LaunchWrapper | undefined, cmd: Command, cwd: string, env: Record<string, string>, stdin: boolean): ChildLike {
  if (wrapper?.spawn) return wrapper.spawn(cmd, { cwd, env, stdin });
  const spec = wrapper ? wrapper.wrap(cmd, { cwd, env }) : { cmd, cwd, env };
  return spawnCommand(spec.cmd, { cwd: spec.cwd, env: spec.env, stdio: [stdin ? 'pipe' : 'ignore', 'pipe', 'pipe'] }) as ChildProcess;
}

/** Ends a process this session started and its whole tree, wherever it runs. */
async function endProcess(wrapper: LaunchWrapper | undefined, child: ChildLike, onlyWhileRunning = false): Promise<void> {
  if (onlyWhileRunning && child.exitCode !== null) return;
  if (wrapper?.killTree) await wrapper.killTree(child);
  else if (child.pid) await killTree(child.pid);
}

/** The file system a path is on: this machine's, or a remote machine's over its connection (HI-17). */
const fsOf = (path: string) => remoteFor(path)?.fs ?? { readFile, writeFile, mkdir, stat };

/** The largest file an agent reads through ADE (as the editor's limit). */
export const MAX_AGENT_READ = 5 * 1024 * 1024;

/**
 * ACP `fs/read_text_file` on a path already checked to be inside the worktree. Hunt 7: only a regular file of a sane
 * size; a FIFO or a device would block the read or never end, and a huge file would fill the host's memory.
 */
export async function readAgentFile(full: string, shown: string, line?: number | null, limit?: number | null): Promise<string> {
  const info = await fsOf(full).stat(full);
  if (!info.isFile()) throw new RequestError(-32602, `Refused: ${shown} is not a regular file`);
  if (info.size > MAX_AGENT_READ) throw new RequestError(-32602, `Refused: ${shown} is larger than ${MAX_AGENT_READ / 1024 / 1024} MB; read part of it with a command instead`);
  const text = (await fsOf(full).readFile(full)).toString('utf8');
  if (line == null && limit == null) return text;
  const lines = text.split('\n');
  const start = Math.max(0, (line ?? 1) - 1);
  return lines.slice(start, limit != null ? start + limit : undefined).join('\n');
}

interface LocalTerminal {
  child: ChildLike;
  output: string;
  truncated: boolean;
  limit: number;
  exit: Promise<{ exitCode: number | null; signal: string | null }>;
  exitStatus: { exitCode: number | null; signal: string | null } | null;
  killed: boolean;
}

/** Output kept per command for `terminal/output` when the agent sets no limit, and stored in the timeline. */
const DEFAULT_OUTPUT_LIMIT = 1_000_000;
const STORED_OUTPUT_LIMIT = 64_000;

const toMcp = (s: McpServerSpec): McpServer =>
  'url' in s
    ? { type: 'http', name: s.name, url: s.url, headers: Object.entries(s.headers).map(([name, value]) => ({ name, value })) }
    : { name: s.name, command: s.command, args: s.args, env: Object.entries(s.env).map(([name, value]) => ({ name, value })) };

/**
 * Adapter from the official ACP SDK to ADE's `AgentSession`. One instance owns one agent process.
 * ADE advertises `fs` and `terminal`; when the agent uses them, the operation runs inside the worktree
 * and any path outside it is refused.
 */
export class AcpAgentSession implements AgentSession {
  capabilities!: AgentCapabilities;
  agentSessionId = '';
  modes: SessionMode[] = [];
  currentModeId: string | null = null;
  readonly exited: Promise<{ code: number | null; error: string | null }>;

  private readonly listeners = new Set<(e: AgentEvent) => void>();
  private readonly usageListeners = new Set<(u: UsageSnapshot) => void>();
  /** SR-10: events replayed before anyone listened, kept only with `replayHistory`. */
  private backlog: AgentEvent[] | null = null;
  private permissionHandler: PermissionHandler | null = null;
  private questionHandler: QuestionHandler | null = null;
  private readonly pendingPermissions = new Map<string, AbortController>();
  private readonly terminals = new Map<string, LocalTerminal>();
  private connection!: ClientConnection;
  private messageCounter = 0;
  /**
   * Fallback message ids, for agents that send none (ACP makes `messageId` optional). Unique per process, so a
   * restarted agent's messages never join ones stored before, and renewed at every prompt, tool call and (when a
   * conversation is replayed) user message, so one turn's reply never joins another's.
   */
  private readonly messagePrefix = randomUUID().slice(0, 8);
  private currentMessage = '';
  private lastUsage: UsageSnapshot | null = null;
  private closed = false;
  /** Set by `cancel` until the next prompt: requests the agent sends after it was told to stop are answered cancelled. */
  private cancelRequested = false;
  /** The conversation `session/resume` or `session/load` is bringing back, before its answer sets `agentSessionId`. */
  private loadingSessionId: string | null = null;
  private stderr = '';

  private readonly child: ChildLike;
  private readonly cwd: string;
  private readonly env: Record<string, string>;
  private readonly opts: StartOptions;

  private constructor(child: ChildLike, cwd: string, env: Record<string, string>, opts: StartOptions) {
    this.child = child;
    this.cwd = cwd;
    this.env = env;
    this.opts = opts;
    this.exited = new Promise((done) => {
      child.once('error', (err) => done({ code: null, error: err.message }));
      child.once('exit', (code) => {
        const crashed = !this.closed && code !== 0;
        done({ code, error: crashed ? this.stderr.slice(-2000) || `Agent exited with code ${code}` : null });
      });
    });
    child.stderr?.on('data', (d: Buffer) => {
      this.stderr = (this.stderr + d.toString()).slice(-8000);
    });
  }

  get pid(): number | null {
    return this.child.pid ?? null;
  }

  get usage(): UsageSnapshot | null {
    return this.lastUsage;
  }

  private lastTokens: TurnTokens | null = null;

  /** ST-08: the token counts of the last prompt response, or null when the agent sent none. */
  get turnTokens(): TurnTokens | null {
    return this.lastTokens;
  }

  /** Spawns the agent, runs `initialize`, then `session/new` (or `session/resume` or `session/load` when resuming). */
  static async start(cmd: Command, env: Record<string, string>, opts: StartOptions): Promise<AcpAgentSession> {
    const child = startProcess(opts.wrapper, cmd, opts.cwd, env, true);
    const session = new AcpAgentSession(child, opts.cwd, env, opts);
    let onAbort: (() => void) | undefined;
    try {
      // An agent that never finishes starting can still be stopped: the abort ends the wait and the process.
      const aborted = new Promise<never>((_, reject) => {
        onAbort = () => reject(new Error('The agent start was stopped.'));
        if (opts.signal?.aborted) onAbort();
        else opts.signal?.addEventListener('abort', onAbort, { once: true });
      });
      aborted.catch(() => undefined);
      await Promise.race([session.connect(), aborted]);
      return session;
    } catch (err) {
      await session.close();
      throw err;
    } finally {
      if (onAbort) opts.signal?.removeEventListener('abort', onAbort);
    }
  }

  private emit(event: AgentEvent) {
    if (!this.listeners.size && this.opts.replayHistory) {
      this.backlog ??= [];
      if (this.backlog.length < 5000) this.backlog.push(event);
      return;
    }
    for (const l of this.listeners) l(event);
  }

  private nextMessageId() {
    return `${this.messagePrefix}-m${++this.messageCounter}`;
  }

  /** The worktree as the agent sees it (a Linux path for WSL sessions). */
  private get agentCwd(): string {
    return this.opts.wrapper?.toAgentPath(this.cwd) ?? this.cwd;
  }

  /**
   * CN-01: a path the agent names, refused unless it (and any link on the way) stays in the session worktree. ST-12: or
   * in one of the linked worktrees; a relative path is always taken from the session worktree.
   */
  private async inside(agentPath: string): Promise<string> {
    const path = this.opts.wrapper ? this.opts.wrapper.toHostPath(agentPath) : agentPath;
    const full = await insideRoot(this.cwd, path, !remoteFor(this.cwd));
    if (full !== null) return full;
    if (isAbsolute(path)) {
      for (const root of this.opts.additionalDirectories ?? []) {
        const linked = await insideRoot(root, path, !remoteFor(root));
        if (linked !== null) return linked;
      }
    }
    throw new RequestError(-32602, `Refused: ${path} is outside the session worktree`);
  }

  private async connect() {
    const stream = tap(
      ndJsonStream(
        Writable.toWeb(this.child.stdin!) as WritableStream<Uint8Array>,
        Readable.toWeb(this.child.stdout!) as ReadableStream<Uint8Array>,
      ),
      this.opts.onProtocolMessage,
    );
    this.currentMessage = this.nextMessageId();

    const app = acpClient({ name: 'ade' })
      .onNotification('session/update', ({ params }) => {
        // An update for a conversation this client never opened (another session id) is not shown in this one.
        const expected = this.agentSessionId || this.loadingSessionId;
        if (expected && params.sessionId !== expected) return;
        const update = params.update;
        if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'user_message_chunk') this.currentMessage = this.nextMessageId();
        const read = readUsage(update);
        if (read) {
          // The cost is cumulative per conversation; an update without one (Claude Code's mid-turn reports) keeps it.
          const usage = read.costUsd === null && this.lastUsage?.costUsd != null ? { ...read, costUsd: this.lastUsage.costUsd } : read;
          this.lastUsage = usage;
          for (const l of this.usageListeners) l(usage);
        }
        if (update.sessionUpdate === 'current_mode_update') this.currentModeId = update.currentModeId;
        if (update.sessionUpdate === 'config_option_update') {
          const mode = this.currentModeId;
          this.readModels(update.configOptions);
          if (this.currentModeId && this.currentModeId !== mode) this.emit({ type: 'mode.changed', modeId: this.currentModeId, available: this.modes });
          this.emit({ type: 'options.changed', options: this.options, chosen: null });
        }
        // SR-10: what the user said in the CLI, only while a conversation is replayed; a live turn's words are ADE's own.
        if (update.sessionUpdate === 'user_message_chunk' && update.content.type === 'text' && this.opts.replayHistory && !this.listeners.size) {
          this.emit({ type: 'user.message', content: [{ type: 'text', text: update.content.text }], queued: false, origin: 'cli' });
        }
        for (const e of mapSessionUpdate(update, this.currentMessage)) this.emit(e);
        if (update.sessionUpdate === 'tool_call') this.currentMessage = this.nextMessageId();
      })
      .onRequest('session/request_permission', async ({ params, signal }) => {
        // ACP: after session/cancel the agent should stop asking; one that asks anyway is answered cancelled at once.
        if (this.cancelRequested) return { outcome: { outcome: 'cancelled' as const } };
        const requestId = randomUUID();
        const controller = new AbortController();
        signal.addEventListener('abort', () => controller.abort());
        this.pendingPermissions.set(requestId, controller);
        try {
          // The command of a shell call, or (AP-13) the plan of a call that leaves plan mode.
          const detail = permissionDetail(params.toolCall);
          const handler = this.permissionHandler;
          const decision: PermissionDecision = handler
            ? await handler(
                {
                  requestId,
                  toolCallId: params.toolCall.toolCallId,
                  title: params.toolCall.title ?? 'Permission requested',
                  kind: params.toolCall.kind ? toToolKind(params.toolCall.kind) : null,
                  detail,
                  locations: (params.toolCall.locations ?? []).map((l) => l.path),
                  options: params.options.map((o) => ({ optionId: o.optionId, name: o.name, kind: o.kind })),
                },
                controller.signal,
              )
            : { outcome: 'cancelled' };
          return { outcome: decision };
        } finally {
          this.pendingPermissions.delete(requestId);
        }
      })
      // AP-10: a form of questions (Claude Code's AskUserQuestion). ADE shows choice questions; a form it cannot show
      // (no choices, a URL, or not tied to this session) is declined, as an agent without a form-capable client sees.
      .onRequest('elicitation/create', async ({ params, signal }) => {
        const p = params as { mode?: unknown; message?: unknown; requestedSchema?: unknown; toolCallId?: unknown; sessionId?: unknown };
        const questions = p.mode === 'form' && p.sessionId === this.agentSessionId ? formQuestions(typeof p.message === 'string' ? p.message : '', p.requestedSchema) : null;
        const handler = this.questionHandler;
        if (this.cancelRequested) return { action: 'cancel' };
        if (!questions || !handler) return { action: 'decline' };
        const requestId = randomUUID();
        const controller = new AbortController();
        signal.addEventListener('abort', () => controller.abort());
        this.pendingPermissions.set(requestId, controller);
        try {
          const reply = await handler(
            { requestId, toolCallId: typeof p.toolCallId === 'string' ? p.toolCallId : null, message: typeof p.message === 'string' ? p.message : '', questions },
            controller.signal,
          );
          if (reply.outcome === 'answered') return { action: 'accept', content: reply.answers };
          return { action: reply.outcome === 'skipped' ? 'decline' : 'cancel' };
        } finally {
          this.pendingPermissions.delete(requestId);
        }
      })
      .onRequest('fs/read_text_file', async ({ params }) => {
        const full = await this.inside(params.path);
        return { content: await readAgentFile(full, params.path, params.line, params.limit) };
      })
      .onRequest('fs/write_text_file', async ({ params }) => {
        const full = await this.inside(params.path);
        await fsOf(full).mkdir(dirname(full), { recursive: true });
        await fsOf(full).writeFile(full, params.content);
        return {};
      })
      .onRequest('terminal/create', async ({ params }) => {
        const cwd = params.cwd ? await this.inside(params.cwd) : this.cwd;
        const env = { ...this.env, ...Object.fromEntries((params.env ?? []).map((e) => [e.name, e.value])) };
        // Commands the agent asks ADE to run go through the same wrapper as the agent itself (CN-07).
        const raw = { command: params.command, args: params.args ?? [] };
        const child = startProcess(this.opts.wrapper, raw, cwd, env, false);
        const id = randomUUID();
        const limit = (params as { outputByteLimit?: number | null }).outputByteLimit ?? DEFAULT_OUTPUT_LIMIT;
        const term: LocalTerminal = {
          child,
          output: '',
          truncated: false,
          limit,
          exitStatus: null,
          killed: false,
          exit: new Promise((done) => {
            child.once('error', () => done({ exitCode: null, signal: null }));
            // 'close' rather than 'exit': it fires after stdout and stderr are drained, so no output is lost.
            child.once('close', (code, sig) => done({ exitCode: code, signal: sig }));
          }),
        };
        // TM-04: the command shows live in the timeline; the stored copy is a redacted tail.
        this.emit({ type: 'command.started', terminalId: id, command: [params.command, ...(params.args ?? [])].join(' '), cwd });
        void term.exit.then((s) => {
          term.exitStatus = s;
          const tail = term.output.length > STORED_OUTPUT_LIMIT ? term.output.slice(term.output.length - STORED_OUTPUT_LIMIT) : term.output;
          this.emit({
            type: 'command.exited',
            terminalId: id,
            exitCode: s.exitCode,
            signal: s.signal,
            output: redactText(tail),
            truncated: term.truncated || tail.length < term.output.length,
            killed: term.killed,
          });
        });
        // A letter of more than one byte can be cut in two between chunks, so each stream keeps the rest for the next.
        const onData = (text: StringDecoder) => (d: Buffer) => {
          const chunk = text.write(d);
          if (!chunk) return;
          term.output += chunk;
          if (term.output.length > term.limit) {
            term.output = term.output.slice(term.output.length - term.limit);
            term.truncated = true;
          }
          this.emit({ type: 'command.output', terminalId: id, chunk: redactText(chunk) });
        };
        child.stdout?.on('data', onData(new StringDecoder('utf8')));
        child.stderr?.on('data', onData(new StringDecoder('utf8')));
        this.terminals.set(id, term);
        return { terminalId: id };
      })
      .onRequest('terminal/output', ({ params }) => {
        const t = this.terminals.get(params.terminalId);
        if (!t) throw new RequestError(-32602, 'Unknown terminal');
        return { output: t.output, truncated: t.truncated, exitStatus: t.exitStatus };
      })
      .onRequest('terminal/wait_for_exit', async ({ params }) => {
        const t = this.terminals.get(params.terminalId);
        if (!t) throw new RequestError(-32602, 'Unknown terminal');
        return await t.exit;
      })
      .onRequest('terminal/kill', async ({ params }) => {
        const t = this.terminals.get(params.terminalId);
        if (t && t.exitStatus === null) {
          t.killed = true;
          await endProcess(this.opts.wrapper, t.child);
        }
        return {};
      })
      .onRequest('terminal/release', async ({ params }) => {
        const t = this.terminals.get(params.terminalId);
        if (t && t.exitStatus === null) await endProcess(this.opts.wrapper, t.child);
        this.terminals.delete(params.terminalId);
        return {};
      });

    this.connection = app.connect(stream);
    const agent = this.connection.agent;

    // ST-11: `session.promptSuggestions` (ACP, unstable): ADE offers the agent's suggested next prompt in the composer.
    // Left out when the user turned suggestions off, so the agent neither predicts nor sends them.
    const clientCapabilities: UnstableClientCapabilities = {
      fs: { readTextFile: true, writeTextFile: true },
      terminal: true,
      // AP-10: form elicitations, so Claude Code may ask its questions (without this it disallows AskUserQuestion).
      elicitation: { form: {} },
      session: {
        ...(this.opts.promptSuggestions === false ? {} : { promptSuggestions: {} }),
        // WA-19: on/off settings (fast mode) come as real toggles instead of a two-value list.
        configOptions: { boolean: {} },
      },
    };
    const init: InitializeResponse = await agent.request('initialize', {
      protocolVersion: 1,
      clientCapabilities,
      clientInfo: ADE_CLIENT_INFO,
    });
    const caps = init.agentCapabilities ?? {};
    this.capabilities = {
      protocolVersion: init.protocolVersion,
      loadSession: caps.loadSession ?? false,
      resumeSession: caps.sessionCapabilities?.resume != null,
      promptImage: caps.promptCapabilities?.image ?? false,
      promptEmbeddedContext: caps.promptCapabilities?.embeddedContext ?? false,
      mcpHttp: caps.mcpCapabilities?.http ?? false,
      authMethods: (init.authMethods ?? []).map((m) => ({ id: m.id, name: m.name })),
      ...(init.agentInfo?.name ? { agentName: init.agentInfo.name } : {}),
      ...(init.agentInfo?.version ? { agentVersion: init.agentInfo.version } : {}),
      subagents: reportsSubagents(caps),
      fork: !!(caps as UnstableAgentCapabilities).sessionCapabilities?.fork,
      // ST-12: extra workspace roots on session/new, load and fork (`sessionCapabilities.additionalDirectories`).
      additionalDirectories: caps.sessionCapabilities?.additionalDirectories != null,
    };

    // HTTP servers are passed only to agents that advertise HTTP MCP support (ACP session setup).
    // A foreign agent (WSL) cannot start host commands, so it only gets HTTP servers. HI-17: an agent on another
    // machine cannot reach this machine's loopback servers (ADE's built-in tools) either.
    const mcpServers = (this.opts.mcpServers ?? [])
      .filter((s) => ('url' in s ? this.capabilities.mcpHttp && !(this.opts.wrapper?.kind === 'ssh' && isLoopbackUrl(s.url)) : !this.opts.wrapper?.foreign))
      .map(toMcp);
    const meta = this.opts.sessionMeta ? { _meta: this.opts.sessionMeta } : {};
    // ST-12: linked worktrees go only to an agent that advertises them; otherwise the session tells it in the prompt.
    const extraRoots = this.opts.additionalDirectories ?? [];
    const dirs = extraRoots.length && this.capabilities.additionalDirectories ? { additionalDirectories: extraRoots.map((d) => this.opts.wrapper?.toAgentPath(d) ?? d) } : {};
    let modes: SessionModeState | null | undefined;
    let configOptions: SessionConfigOption[] | null | undefined;
    try {
      if (this.opts.resumeSessionId && this.capabilities.resumeSession && !this.opts.replayHistory) {
        // ADE has the conversation in its own log, so an agent that can go on without sending it all again does.
        this.loadingSessionId = this.opts.resumeSessionId;
        const res = await agent.request('session/resume', { sessionId: this.opts.resumeSessionId, cwd: this.agentCwd, ...dirs, mcpServers, ...meta });
        this.agentSessionId = this.opts.resumeSessionId;
        modes = res?.modes;
        configOptions = res?.configOptions;
      } else if (this.opts.resumeSessionId && this.capabilities.loadSession) {
        this.loadingSessionId = this.opts.resumeSessionId;
        const res = await agent.request('session/load', { sessionId: this.opts.resumeSessionId, cwd: this.agentCwd, ...dirs, mcpServers, ...meta });
        this.agentSessionId = this.opts.resumeSessionId;
        modes = res?.modes;
        configOptions = res?.configOptions;
      } else if (this.opts.forkSessionId) {
        // SR-12: a copy of an existing conversation, in this process and `cwd`; the original is not touched.
        if (!this.capabilities.fork) throw new Error('The agent does not advertise session/fork.');
        const params: ForkSessionRequest = { sessionId: this.opts.forkSessionId, cwd: this.agentCwd, ...dirs, mcpServers, ...meta };
        const res = await agent.request<ForkSessionResponse, ForkSessionRequest>('session/fork', params);
        this.agentSessionId = res.sessionId;
        modes = res.modes;
        configOptions = res.configOptions;
      } else {
        const res = await agent.request('session/new', { cwd: this.agentCwd, ...dirs, mcpServers, ...meta });
        this.agentSessionId = res.sessionId;
        modes = res.modes;
        configOptions = res.configOptions;
      }
    } catch (err) {
      // ACP reserves -32000 for "authentication required".
      if (err instanceof RequestError && err.code === -32000) throw new AgentAuthRequiredError(err.message);
      throw err;
    }
    this.ownModes = !!modes;
    this.readModels(configOptions);
    if (modes) {
      this.modes = modes.availableModes.map((m) => ({ id: m.id, name: m.name, description: m.description ?? null }));
      this.currentModeId = modes.currentModeId;
    }
    if (this.currentModeId) this.emit({ type: 'mode.changed', modeId: this.currentModeId, available: this.modes });
  }

  onEvent(listener: (event: AgentEvent) => void): () => void {
    this.listeners.add(listener);
    const replayed = this.backlog;
    this.backlog = null;
    for (const e of replayed ?? []) listener(e);
    return () => this.listeners.delete(listener);
  }

  onUsage(listener: (usage: UsageSnapshot) => void): () => void {
    this.usageListeners.add(listener);
    return () => this.usageListeners.delete(listener);
  }

  onPermissionRequest(handler: PermissionHandler): void {
    this.permissionHandler = handler;
  }

  onQuestion(handler: QuestionHandler): void {
    this.questionHandler = handler;
  }

  /** CN-11: the commands this agent runs through ADE right now (`terminal/create`), by pid. */
  commandPids(): number[] {
    return [...this.terminals.values()].flatMap((t) => (t.child.pid && t.exitStatus === null ? [t.child.pid] : []));
  }

  async killCommand(terminalId: string): Promise<boolean> {
    const t = this.terminals.get(terminalId);
    if (!t || t.exitStatus !== null) return false;
    t.killed = true;
    await endProcess(this.opts.wrapper, t.child);
    return true;
  }

  async prompt(content: PromptBlock[]): Promise<StopReason> {
    this.lastTokens = null;
    this.cancelRequested = false;
    this.currentMessage = this.nextMessageId();
    const res = await this.connection.agent.request('session/prompt', {
      sessionId: this.agentSessionId,
      prompt: toAcpContent(content, this.capabilities.promptEmbeddedContext),
    });
    this.lastTokens = readTurnTokens(res);
    return res.stopReason;
  }

  /** Sends `session/cancel` and answers every pending permission request as cancelled (ACP requirement). */
  async cancel(): Promise<void> {
    this.cancelRequested = true;
    for (const c of this.pendingPermissions.values()) c.abort();
    await this.connection.agent.notify('session/cancel', { sessionId: this.agentSessionId });
  }

  async setMode(modeId: string): Promise<void> {
    await this.connection.agent.request('session/set_mode', { sessionId: this.agentSessionId, modeId });
    this.currentModeId = modeId;
  }

  private modelOptionId: string | null = null;
  models: { id: string; name: string }[] = [];
  currentModelId: string | null = null;

  options: AgentOption[] = [];
  /** The agent has ACP session modes. OpenCode has none and offers its modes only as the config option `mode`. */
  private ownModes = false;

  private readModels(options: SessionConfigOption[] | null | undefined) {
    if (options) this.options = readOptions(options);
    const mode = this.ownModes ? null : options && readModeOption(options);
    if (mode) {
      this.modes = mode.modes;
      this.currentModeId = mode.current;
    }
    const opt = options?.find((o) => o.category === 'model' && o.type === 'select');
    if (!opt || opt.type !== 'select') return;
    this.modelOptionId = opt.id;
    this.currentModelId = String(opt.currentValue);
    this.models = opt.options.flatMap((o) => ('group' in o ? o.options : [o])).map((o) => ({ id: o.value, name: o.name }));
  }

  async setModel(modelId: string, unlisted = false): Promise<void> {
    if (!this.modelOptionId || (!unlisted && !this.models.some((m) => m.id === modelId))) throw new Error(`The agent does not offer the model ${modelId}.`);
    const res = await this.connection.agent.request('session/set_config_option', { sessionId: this.agentSessionId, configId: this.modelOptionId, value: modelId });
    this.readModels(res?.configOptions);
    this.currentModelId = modelId;
  }

  async setOption(optionId: string, value: string | boolean, unlisted = false): Promise<void> {
    const option = this.options.find((o) => o.id === optionId);
    if (!option) throw new Error(`The agent does not offer the setting ${optionId}.`);
    const toggle = typeof option.value === 'boolean';
    if (toggle ? typeof value !== 'boolean' : typeof value !== 'string' || (!unlisted && !option.choices.some((c) => c.value === value))) throw new Error(`The agent does not offer that value for ${option.name}.`);
    const base = { sessionId: this.agentSessionId, configId: optionId };
    const res = await this.connection.agent.request('session/set_config_option', typeof value === 'boolean' ? { ...base, type: 'boolean', value } : { ...base, value });
    // Changing one can change the others (another model has other effort levels), so the agent's full answer is read.
    this.readModels(res?.configOptions);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const t of this.terminals.values()) if (t.exitStatus === null) await endProcess(this.opts.wrapper, t.child);
    this.terminals.clear();
    try {
      this.connection?.close();
    } catch {
      // ignore
    }
    await endProcess(this.opts.wrapper, this.child, true);
  }
}

/** HI-17: a URL on this machine only (localhost, 127.x, ::1). */
export function isLoopbackUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.replace(/^\[|\]$/g, '');
    return host === 'localhost' || host === '::1' || /^127\./.test(host) || host.endsWith('.localhost');
  } catch {
    return true;
  }
}
