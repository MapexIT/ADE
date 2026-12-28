import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import {
  agent,
  RequestError,
  type AgentContext,
  type ContentBlock,
  type PermissionOption,
  type SessionNotification,
  type SessionUpdate,
  type StopReason,
  type Stream,
  // ST-11: unstable, as claude-agent-acp is, so `session.promptSuggestions` reaches the agent.
} from '@agentclientprotocol/sdk/unstable';
import { parseScript, type Step } from './script.ts';
import { callHttpTool, type HttpMcpServer } from './mcp-call.ts';

interface FakeSession {
  id: string;
  cwd: string;
  modeId: string;
  modelId: string;
  effort?: string;
  fast?: boolean;
  history: SessionUpdate[];
  cancel: (() => void) | null;
  cancelled: boolean;
  /** Names of the MCP servers the client passed on session/new or session/load. */
  mcp: string[];
  /** CO-16: the HTTP MCP servers the client passed (only when the agent advertised HTTP MCP), for `mcptool`. */
  http: HttpMcpServer[];
  /** The `_meta` the client passed on session/new or session/load. */
  meta: unknown;
  /** ST-12: the `additionalDirectories` the client passed (only when the agent advertised them). */
  dirs?: string[];
  /** WA-12: the tool call ids of the sub-agents running now, innermost last. */
  agents: string[];
  /** WA-12: background commands by task id: their tool call, command and timers. */
  background: Map<string, { toolCallId: string; command: string; timers: ReturnType<typeof setTimeout>[] }>;
  /** ST-08: token counts the current prompt's response reports, set by a `tokens` step. */
  turnTokens?: { inputTokens: number; outputTokens: number; cachedReadTokens?: number; totalTokens: number } | null;
  /** AP-13: the last plan was declined, so the next prompt is the user's feedback on it. */
  planDeclined?: boolean;
}

const agentMeta = { claudeCode: { toolName: 'Agent' } };

const MODES = [
  { id: 'build', name: 'Build', description: 'Make changes' },
  { id: 'plan', name: 'Plan', description: 'Read only, propose a plan' },
];

const MODELS = [
  { value: 'fake-small', name: 'Fake small' },
  { value: 'fake-large', name: 'Fake large' },
];
const EFFORTS = [
  { value: 'low', name: 'Low', description: 'Quick answers' },
  { value: 'high', name: 'High', description: 'Thinks longer before it answers' },
];
/** The session's settings, as Claude Code and Codex offer them. Only the large model has effort levels. */
const modelOption = (s: Pick<FakeSession, 'modelId' | 'effort' | 'fast'>) => [
  { id: 'model', name: 'Model', category: 'model' as const, type: 'select' as const, currentValue: s.modelId, options: MODELS.some((m) => m.value === s.modelId) ? MODELS : [{ value: s.modelId, name: s.modelId }, ...MODELS] },
  ...(s.modelId === 'fake-large' ? [{ id: 'effort', name: 'Effort', description: 'How long the model thinks', category: 'thought_level' as const, type: 'select' as const, currentValue: s.effort ?? 'low', options: EFFORTS }] : []),
  { id: 'fast', name: 'Fast mode', description: 'Answers sooner and costs more', category: 'speed' as const, type: 'boolean' as const, currentValue: s.fast ?? false },
];

const COMMANDS = [
  { name: 'review', description: 'Review the current changes' },
  { name: 'test', description: 'Run the tests' },
  { name: 'explain', description: 'Explain a file or symbol in plain words', input: { hint: 'file or symbol to explain' } },
];

export interface FakeAgentOptions {
  /** ST-09: the model conversations start with, listed only while it is in use (as codex-acp does). */
  model?: string;
  /** Folder for persisted transcripts so `session/load` works across processes. */
  stateDir?: string;
  /** Delay between streamed chunks, in milliseconds. */
  chunkDelayMs?: number;
  /** WA-12: where to write Claude Code style transcripts with task notifications. Nothing is written without it. */
  claudeConfigDir?: string;
  /** SR-12: advertise ACP's unstable `session/fork` and answer it (a copy of a known session in a new cwd). */
  fork?: boolean;
  /** CO-16: advertise HTTP MCP (`mcpCapabilities.http`), so the client passes HTTP servers and `mcptool` can call them. */
  mcpHttp?: boolean;
  /** As OpenCode: no session modes, only a config option `mode`. */
  modesAsOption?: boolean;
  /** ST-12: advertise `sessionCapabilities.additionalDirectories` and keep the extra roots the client passes. */
  additionalDirectories?: boolean;
  /** Hostile steps: ends the process (`crash`) and writes raw bytes to the protocol stream (`garbage`). */
  exit?: (code: number) => void;
  writeRaw?: (line: string) => void;
  /** Milliseconds before `initialize` is answered, as a slow agent start. */
  initDelayMs?: number;
  /** Advertise `session/resume` and answer it without replaying the conversation. */
  resume?: boolean;
  /** Never answer `initialize`. */
  hangInitialize?: boolean;
}

/** CO-16: the HTTP servers among those ACP passed, with their headers as a record. */
const httpServers = (list: readonly unknown[] | undefined): HttpMcpServer[] =>
  (list ?? []).flatMap((raw) => {
    const m = raw as { type?: string; name?: string; url?: string; headers?: { name: string; value: string }[] };
    return m.type === 'http' && m.name && m.url ? [{ name: m.name, url: m.url, headers: Object.fromEntries((m.headers ?? []).map((h) => [h.name, h.value])) }] : [];
  });

const promptText = (blocks: ContentBlock[]) =>
  blocks
    .map((b) => (b.type === 'text' ? b.text : b.type === 'resource' && 'text' in b.resource ? b.resource.text : ''))
    .join('\n');

/** Builds the fake ACP agent app. Connect it to a stream (stdio) or directly to a client app in tests. */
export function createFakeAgent(options: FakeAgentOptions = {}) {
  const sessions = new Map<string, FakeSession>();
  const chunkDelay = options.chunkDelayMs ?? 1;
  const transcriptPath = (id: string) => (options.stateDir ? join(options.stateDir, `${id}.json`) : null);

  const persist = (s: FakeSession) => {
    const p = transcriptPath(s.id);
    if (!p) return;
    mkdirSync(dirname(p), { recursive: true });
    const first = s.history.find((u) => u.sessionUpdate === 'user_message_chunk');
    const title = first && first.sessionUpdate === 'user_message_chunk' && first.content.type === 'text' ? first.content.text.slice(0, 80) : null;
    writeFileSync(p, JSON.stringify({ cwd: s.cwd, modeId: s.modeId, history: s.history, title, updatedAt: new Date().toISOString() }));
  };

  const send = async (client: AgentContext, s: FakeSession, update: SessionUpdate) => {
    // WA-12: inside a sub-agent every update names it, as claude-agent-acp's `stampParentToolUseId` does.
    const parent = s.agents.at(-1);
    if (parent) {
      const meta = (update._meta ?? {}) as Record<string, unknown>;
      update = { ...update, _meta: { ...meta, claudeCode: { ...((meta.claudeCode as object | undefined) ?? {}), parentToolUseId: parent } } };
    }
    s.history.push(update);
    const params: SessionNotification = { sessionId: s.id, update };
    await client.notify('session/update', params);
  };

  const sleep = (s: FakeSession, ms: number) =>
    new Promise<void>((done) => {
      const t = setTimeout(done, ms);
      s.cancel = () => {
        clearTimeout(t);
        done();
      };
    });

  const inside = (s: FakeSession, p: string) => {
    const full = isAbsolute(p) ? p : resolve(s.cwd, p);
    // ST-12: an extra workspace root the client passed counts as inside too.
    for (const root of [s.cwd, ...(s.dirs ?? [])]) {
      const rel = relative(root, full);
      if (!rel.startsWith('..') && !isAbsolute(rel)) return full;
    }
    throw new RequestError(-32602, `Path outside the session: ${p}`);
  };

  /** `messageId`: a fresh one by default; null sends none (ACP makes it optional). */
  async function stream(client: AgentContext, s: FakeSession, kind: 'agent_message_chunk' | 'agent_thought_chunk', text: string, messageId: string | null = randomUUID()) {
    const parts = text.match(/.{1,8}/gs) ?? [text];
    for (const part of parts) {
      if (s.cancelled) return;
      await send(client, s, { sessionUpdate: kind, ...(messageId === null ? {} : { messageId }), content: { type: 'text', text: part } });
      if (chunkDelay) await sleep(s, chunkDelay);
    }
  }

  /** WA-12: what Claude Code writes to its transcript when a background task ends. */
  function notifyTask(s: FakeSession, taskId: string, toolCallId: string, output: string, status: 'completed' | 'failed', summary: string) {
    if (!options.claudeConfigDir) return;
    const file = join(options.claudeConfigDir, 'projects', s.cwd.replace(/[^A-Za-z0-9]/g, '-'), `${s.id}.jsonl`);
    mkdirSync(dirname(file), { recursive: true });
    const body = `<task-id>${taskId}</task-id><tool-use-id>${toolCallId}</tool-use-id><output-file>${output}</output-file><status>${status}</status><summary>${summary}</summary>`;
    const record = { type: 'user', isMeta: true, origin: { kind: 'task-notification', producer: 'session-task' }, uuid: randomUUID(), timestamp: new Date().toISOString(), sessionId: s.id, message: { role: 'user', content: `<task-notification>${body}</task-notification>` } };
    appendFileSync(file, `${JSON.stringify(record)}\n`);
  }

  async function run(client: AgentContext, s: FakeSession, steps: Step[]): Promise<StopReason> {
    if (steps.length === 0) steps = parseScript('say Hello from the fake agent.');
    for (const step of steps) {
      if ((step.model && step.model !== s.modelId) || (step.mode && step.mode !== s.modeId)) continue;
      if (s.cancelled) return 'cancelled';
      switch (step.op) {
        case 'say':
          await stream(client, s, 'agent_message_chunk', step.text);
          break;
        case 'whichmodel':
          await stream(client, s, 'agent_message_chunk', `Model: ${s.modelId}`);
          break;
        case 'think':
          await stream(client, s, 'agent_thought_chunk', step.text);
          break;
        case 'sayanon':
          await stream(client, s, 'agent_message_chunk', step.text, null);
          break;
        case 'reply': {
          const messageId = randomUUID();
          await stream(client, s, 'agent_thought_chunk', step.thought, messageId);
          await stream(client, s, 'agent_message_chunk', step.text, messageId);
          break;
        }
        case 'read': {
          const toolCallId = randomUUID();
          await send(client, s, { sessionUpdate: 'tool_call', toolCallId, title: `Read ${step.path}`, kind: 'read', status: 'pending', locations: [{ path: step.path }] });
          await send(client, s, { sessionUpdate: 'tool_call_update', toolCallId, status: 'completed' });
          break;
        }
        case 'slow': {
          const toolCallId = randomUUID();
          await send(client, s, { sessionUpdate: 'tool_call', toolCallId, title: `Read ${step.path}`, kind: 'read', status: 'in_progress', locations: [{ path: step.path }] });
          await sleep(s, step.ms);
          if (s.cancelled) return 'cancelled';
          await send(client, s, { sessionUpdate: 'tool_call_update', toolCallId, status: 'completed' });
          break;
        }
        case 'readlate':
        case 'blindread': {
          const toolCallId = randomUUID();
          await send(client, s, { sessionUpdate: 'tool_call', toolCallId, title: 'Read', kind: 'read', status: 'pending' });
          const where = step.op === 'readlate' ? { title: `Read ${step.path}`, locations: [{ path: join(s.cwd, step.path), line: 1 }] } : {};
          await send(client, s, { sessionUpdate: 'tool_call_update', toolCallId, status: 'completed', ...where });
          break;
        }
        case 'edit': {
          const toolCallId = randomUUID();
          const full = inside(s, step.path);
          const oldText = existsSync(full) ? readFileSync(full, 'utf8') : null;
          await send(client, s, { sessionUpdate: 'tool_call', toolCallId, title: `Edit ${step.path}`, kind: 'edit', status: 'in_progress', locations: [{ path: step.path }] });
          mkdirSync(dirname(full), { recursive: true });
          writeFileSync(full, step.content);
          await send(client, s, {
            sessionUpdate: 'tool_call_update',
            toolCallId,
            status: 'completed',
            content: [{ type: 'diff', path: step.path, oldText, newText: step.content }],
          });
          break;
        }
        case 'touch': {
          const full = inside(s, step.path);
          mkdirSync(dirname(full), { recursive: true });
          writeFileSync(full, step.content);
          break;
        }
        case 'ghost': {
          const toolCallId = randomUUID();
          const full = inside(s, step.path);
          const oldText = existsSync(full) ? readFileSync(full, 'utf8') : null;
          await send(client, s, { sessionUpdate: 'tool_call', toolCallId, title: `Edit ${step.path}`, kind: 'edit', status: 'in_progress', locations: [{ path: step.path }] });
          await send(client, s, {
            sessionUpdate: 'tool_call_update',
            toolCallId,
            status: 'completed',
            content: [{ type: 'diff', path: step.path, oldText, newText: step.content }],
          });
          break;
        }
        case 'delete': {
          const toolCallId = randomUUID();
          rmSync(inside(s, step.path), { force: true });
          await send(client, s, { sessionUpdate: 'tool_call', toolCallId, title: `Delete ${step.path}`, kind: 'delete', status: 'completed', locations: [{ path: step.path }] });
          break;
        }
        case 'ask': {
          const toolCallId = randomUUID();
          await send(client, s, {
            sessionUpdate: 'tool_call',
            toolCallId,
            title: `Run ${step.command}`,
            kind: 'execute',
            status: 'pending',
            rawInput: { command: step.command },
          });
          const res = await client.request('session/request_permission', {
            sessionId: s.id,
            toolCall: { toolCallId, title: `Run ${step.command}`, kind: 'execute', rawInput: { command: step.command } },
            options: [
              { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
              { optionId: 'allow-always', name: 'Allow for this session', kind: 'allow_always' },
              { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
            ],
          });
          if (res.outcome.outcome === 'cancelled') return 'cancelled';
          const allowed = res.outcome.optionId.startsWith('allow');
          await send(client, s, {
            sessionUpdate: 'tool_call_update',
            toolCallId,
            status: allowed ? 'completed' : 'failed',
            content: [{ type: 'content', content: { type: 'text', text: allowed ? `$ ${step.command}\nok` : 'Rejected by the user' } }],
          });
          break;
        }
        case 'planask': {
          // AP-13: the shape claude-agent-acp 0.109 sends for ExitPlanMode to a client that is not JetBrains AIR.
          const toolCallId = randomUUID();
          await send(client, s, {
            sessionUpdate: 'tool_call',
            toolCallId,
            title: 'Approve Plan',
            kind: 'switch_mode',
            status: 'pending',
            rawInput: { plan: step.plan },
            content: [{ type: 'content', content: { type: 'text', text: step.plan } }],
          });
          const res = await client.request('session/request_permission', {
            sessionId: s.id,
            toolCall: { toolCallId, title: 'Approve Plan', kind: 'switch_mode', rawInput: { plan: step.plan }, content: [{ type: 'content', content: { type: 'text', text: step.plan } }] },
            options: [
              { optionId: 'exit-plan-auto', name: 'Yes, and use auto mode', kind: 'allow_always' },
              { optionId: 'exit-plan-bypass', name: 'Yes, and bypass permissions', kind: 'allow_always' },
              { optionId: 'exit-plan-default', name: 'Yes, manually approve edits', kind: 'allow_once' },
              { optionId: 'reject', name: 'No, keep planning', kind: 'reject_once' },
            ],
          });
          if (res.outcome.outcome === 'cancelled') return 'cancelled';
          if (res.outcome.optionId === 'reject') {
            // Like Claude Code: "keep planning" stops the turn; the feedback comes as the next prompt.
            await send(client, s, { sessionUpdate: 'tool_call_update', toolCallId, status: 'failed', content: [{ type: 'content', content: { type: 'text', text: 'User chose to keep planning' } }] });
            s.planDeclined = true;
            return 'cancelled';
          }
          await send(client, s, { sessionUpdate: 'tool_call_update', toolCallId, status: 'completed', title: 'Exited Plan Mode' });
          await stream(client, s, 'agent_message_chunk', `Plan approved (${res.outcome.optionId}).`);
          break;
        }
        case 'question': {
          const toolCallId = randomUUID();
          const res = await client.request('session/request_permission', {
            sessionId: s.id,
            toolCall: { toolCallId, title: step.text, kind: 'think' },
            options: step.answers.map((a, i): PermissionOption => ({ optionId: `answer-${i}`, name: a, kind: 'allow_once' })),
          });
          if (res.outcome.outcome === 'cancelled') return 'cancelled';
          const picked = step.answers[Number(res.outcome.optionId.split('-')[1])] ?? 'unknown';
          await stream(client, s, 'agent_message_chunk', `You chose ${picked}. `);
          break;
        }
        case 'plan':
          await send(client, s, {
            sessionUpdate: 'plan',
            entries: step.entries.map((content, i) => ({ content, priority: 'medium', status: i === 0 ? 'in_progress' : 'pending' })),
          });
          break;
        case 'fail':
          throw new RequestError(-32603, step.message);
        case 'hang':
          await new Promise<void>((done) => {
            s.cancel = done;
          });
          return 'cancelled';
        case 'sleep':
          await sleep(s, step.ms);
          break;
        case 'crash':
          (options.exit ?? (() => undefined))(step.code);
          await new Promise<void>(() => undefined);
          break;
        case 'askaftercancel': {
          await new Promise<void>((done) => {
            s.cancel = done;
          });
          const toolCallId = randomUUID();
          const res = await client.request('session/request_permission', {
            sessionId: s.id,
            toolCall: { toolCallId, title: `Run ${step.command}`, kind: 'execute', rawInput: { command: step.command } },
            options: [
              { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
              { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
            ],
          });
          await send(client, s, { sessionUpdate: 'agent_message_chunk', messageId: randomUUID(), content: { type: 'text', text: `Permission outcome: ${res.outcome.outcome}` } });
          return 'cancelled';
        }
        case 'garbage':
          options.writeRaw?.('this is not json {\n');
          break;
        case 'stray':
          await client.notify('session/update', { sessionId: 'not-a-session', update: { sessionUpdate: 'agent_message_chunk', messageId: randomUUID(), content: { type: 'text', text: step.text } } });
          break;
        case 'flood': {
          const messageId = randomUUID();
          const piece = 'x'.repeat(64_000);
          for (let sent = 0; sent < step.size && !s.cancelled; sent += piece.length) {
            await send(client, s, { sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text: piece.slice(0, Math.min(piece.length, step.size - sent)) } });
          }
          break;
        }
        case 'mcp':
          await stream(client, s, 'agent_message_chunk', `MCP servers: ${s.mcp.length ? s.mcp.join(', ') : 'none'}.`);
          break;
        case 'meta':
          await stream(client, s, 'agent_message_chunk', `Meta: ${JSON.stringify(s.meta ?? null)}`);
          break;
        case 'dirs':
          await stream(client, s, 'agent_message_chunk', `Extra roots: ${s.dirs?.length ? s.dirs.join(' | ') : 'none'}.`);
          break;
        case 'linkedit': {
          // ST-12: write into the n-th extra workspace root, as an agent working across repositories does.
          const root = s.dirs?.[step.index - 1];
          if (!root) throw new RequestError(-32602, `No extra workspace root ${step.index}`);
          const full = inside(s, join(root, step.path));
          const toolCallId = randomUUID();
          const oldText = existsSync(full) ? readFileSync(full, 'utf8') : null;
          await send(client, s, { sessionUpdate: 'tool_call', toolCallId, title: `Edit ${full}`, kind: 'edit', status: 'in_progress', locations: [{ path: full }] });
          mkdirSync(dirname(full), { recursive: true });
          writeFileSync(full, step.content);
          await send(client, s, { sessionUpdate: 'tool_call_update', toolCallId, status: 'completed', content: [{ type: 'diff', path: full, oldText, newText: step.content }] });
          break;
        }
        case 'escape': {
          let result: string;
          try {
            writeFileSync(step.path, 'escaped');
            result = 'written';
          } catch (err) {
            result = `refused (${(err as NodeJS.ErrnoException).code ?? 'error'})`;
          }
          await stream(client, s, 'agent_message_chunk', `Escape: ${result}.`);
          break;
        }
        case 'env':
          await stream(client, s, 'agent_message_chunk', `${step.name} is ${process.env[step.name] === undefined ? 'absent' : 'present'}.`);
          break;
        case 'usage':
          await send(client, s, { sessionUpdate: 'usage_update', used: step.used ?? 1200, size: step.size ?? 200000, cost: { amount: 0.01, currency: 'USD' } });
          break;
        case 'tokens':
          s.turnTokens = {
            inputTokens: step.input,
            outputTokens: step.output,
            ...(step.cached !== null ? { cachedReadTokens: step.cached } : {}),
            totalTokens: step.input + step.output + (step.cached ?? 0),
          };
          break;
        case 'cost':
          await send(client, s, { sessionUpdate: 'usage_update', used: 1200, size: 200000, cost: { amount: step.usd, currency: 'USD' } });
          break;
        case 'form': {
          // AP-10: Claude Code's AskUserQuestion as claude-agent-acp 0.109 presents it (dist/elicitation.js).
          if (!takesForms) {
            await stream(client, s, 'agent_message_chunk', 'No form support, so no question. ');
            break;
          }
          const single = step.questions.length === 1;
          const properties: Record<string, unknown> = {};
          step.questions.forEach((q, i) => {
            properties[`question_${i}`] = { type: 'string', title: `Q${i + 1}`, ...(single ? {} : { description: q.text }), oneOf: q.answers.map((a) => ({ const: a, title: a })) };
            properties[`question_${i}_custom`] = { type: 'string', title: 'Other', description: 'Type your own answer, or add a note to the option you chose above (optional).' };
          });
          const res = (await client.request('elicitation/create' as never, {
            mode: 'form',
            sessionId: s.id,
            message: single ? step.questions[0]!.text : 'Please answer the following questions.',
            requestedSchema: { type: 'object', properties },
          } as never)) as { action: string; content?: Record<string, unknown> };
          if (res.action === 'cancel') return 'cancelled';
          if (res.action !== 'accept') {
            await stream(client, s, 'agent_message_chunk', 'You skipped the question. ');
            break;
          }
          const said = step.questions.map((_, i) => String(res.content?.[`question_${i}`] ?? 'nothing')).join(' and ');
          await stream(client, s, 'agent_message_chunk', `You answered ${said}. `);
          break;
        }
        case 'suggest':
          if (takesSuggestions) await send(client, s, { sessionUpdate: 'prompt_suggestions_update', suggestions: [{ prompt: [{ type: 'text', text: step.text }] }] } as unknown as SessionUpdate);
          break;
        case 'ratelimit':
          await send(client, s, {
            sessionUpdate: 'usage_update',
            used: 1200,
            size: 200000,
            _meta: {
              '_claude/rateLimit': { status: step.status, rateLimitType: step.window, utilization: step.utilization, resetsAt: Math.round(Date.now() / 1000) + step.minutes * 60 },
            },
          });
          break;
        case 'run': {
          const toolCallId = randomUUID();
          const line = [step.command, ...step.args].join(' ');
          await send(client, s, { sessionUpdate: 'tool_call', toolCallId, title: `Run ${line}`, kind: 'execute', status: 'in_progress', rawInput: { command: line } });
          const { terminalId } = await client.request('terminal/create', { sessionId: s.id, command: step.command, args: step.args, cwd: s.cwd });
          await send(client, s, { sessionUpdate: 'tool_call_update', toolCallId, content: [{ type: 'terminal', terminalId }] });
          const exit = await new Promise<{ exitCode?: number | null; signal?: string | null } | null>((done) => {
            s.cancel = () => {
              void client.request('terminal/kill', { sessionId: s.id, terminalId }).catch(() => undefined);
              done(null);
            };
            client.request('terminal/wait_for_exit', { sessionId: s.id, terminalId }).then(done, () => done(null));
          });
          const out = await client.request('terminal/output', { sessionId: s.id, terminalId }).catch(() => null);
          await client.request('terminal/release', { sessionId: s.id, terminalId }).catch(() => undefined);
          const ok = exit?.exitCode === 0;
          await send(client, s, { sessionUpdate: 'tool_call_update', toolCallId, status: ok ? 'completed' : 'failed' });
          if (s.cancelled) return 'cancelled';
          await stream(client, s, 'agent_message_chunk', `Command exited with ${exit?.exitCode ?? exit?.signal ?? 'unknown'}; ${out ? out.output.length : 0} characters of output.`);
          break;
        }
        case 'agent': {
          // The launch streams in like the real adapter's: an empty input first, then the complete one.
          const toolCallId = `toolu_${randomUUID().replace(/-/g, '').slice(0, 20)}`;
          await send(client, s, { sessionUpdate: 'tool_call', _meta: agentMeta, toolCallId, title: 'Task', kind: 'think', status: 'pending', rawInput: {} });
          await send(client, s, {
            sessionUpdate: 'tool_call_update',
            _meta: agentMeta,
            toolCallId,
            title: step.description || 'Task',
            kind: 'think',
            rawInput: { description: step.description, prompt: step.prompt, subagent_type: step.agentType },
            content: [{ type: 'content', content: { type: 'text', text: step.prompt } }],
          });
          s.agents.push(toolCallId);
          break;
        }
        case 'endagent':
        case 'failagent': {
          const toolCallId = s.agents.pop();
          if (!toolCallId) break;
          const failed = step.op === 'failagent';
          await send(client, s, {
            sessionUpdate: 'tool_call_update',
            _meta: agentMeta,
            toolCallId,
            status: failed ? 'failed' : 'completed',
            content: [{ type: 'content', content: { type: 'text', text: step.op === 'failagent' ? step.error : step.result } }],
          });
          break;
        }
        case 'mcptool': {
          // CO-16: one MCP tool call on a server the client passed, reported as an ordinary tool call card.
          const toolCallId = randomUUID();
          await send(client, s, { sessionUpdate: 'tool_call', toolCallId, title: `${step.server}: ${step.tool}`, kind: 'other', status: 'in_progress', rawInput: step.args });
          const server = s.http.find((m) => m.name === step.server);
          let answer: { text: string; isError: boolean };
          try {
            answer = server ? await callHttpTool(server, step.tool, step.args) : { text: `No HTTP MCP server called ${step.server} was passed.`, isError: true };
          } catch (err) {
            answer = { text: (err as Error).message, isError: true };
          }
          await send(client, s, { sessionUpdate: 'tool_call_update', toolCallId, status: answer.isError ? 'failed' : 'completed', content: [{ type: 'content', content: { type: 'text', text: answer.text } }] });
          break;
        }
        case 'cmd': {
          const toolCallId = randomUUID();
          await send(client, s, { sessionUpdate: 'tool_call', toolCallId, title: step.command, kind: 'execute', status: 'in_progress', rawInput: { command: step.command } });
          await send(client, s, { sessionUpdate: 'tool_call_update', toolCallId, status: 'failed', content: [{ type: 'content', content: { type: 'text', text: `$ ${step.command}\nexit 1` } }] });
          break;
        }
        case 'bg': {
          const toolCallId = `toolu_${randomUUID().replace(/-/g, '').slice(0, 20)}`;
          const bash = { claudeCode: { toolName: 'Bash' } };
          await send(client, s, { sessionUpdate: 'tool_call', _meta: bash, toolCallId, title: step.command, kind: 'execute', status: 'pending', rawInput: { command: step.command, run_in_background: true } });
          const output = join(tmpdir(), 'ade-fake-agent', s.id, 'tasks', `${step.id}.output`);
          mkdirSync(dirname(output), { recursive: true });
          writeFileSync(output, '');
          const text = `Command running in background with ID: ${step.id}. Output is being written to: ${output} You will be notified when it completes — do not poll that file or sleep while waiting.`;
          await send(client, s, { sessionUpdate: 'tool_call_update', _meta: bash, toolCallId, status: 'completed', content: [{ type: 'content', content: { type: 'text', text: '```console\n' + text + '\n```' } }] });
          await send(client, s, {
            sessionUpdate: 'tool_call_update',
            _meta: { claudeCode: { toolName: 'Bash', toolResponse: { stdout: '', stderr: '', interrupted: false, isImage: false, noOutputExpected: false, backgroundTaskId: step.id } } },
            toolCallId,
          });
          // The command runs on after the call returned: its lines arrive over `ms`, then it ends (or never does).
          const timers: ReturnType<typeof setTimeout>[] = [];
          const every = step.lines.length ? step.ms / (step.lines.length + 1) : step.ms;
          step.lines.forEach((l, i) => timers.push(setTimeout(() => appendFileSync(output, `${l}\n`), every * (i + 1))));
          if (step.exitCode !== null) {
            const code = step.exitCode;
            timers.push(setTimeout(() => notifyTask(s, step.id, toolCallId, output, code === 0 ? 'completed' : 'failed', `Background command "${step.command}" ${code === 0 ? `completed (exit code ${code})` : `failed with exit code ${code}`}`), step.ms));
          }
          for (const t of timers) t.unref?.();
          s.background.set(step.id, { toolCallId, command: step.command, timers });
          break;
        }
        case 'taskstop': {
          const task = s.background.get(step.id);
          for (const t of task?.timers ?? []) clearTimeout(t);
          const toolCallId = `toolu_${randomUUID().replace(/-/g, '').slice(0, 20)}`;
          await send(client, s, { sessionUpdate: 'tool_call', _meta: { claudeCode: { toolName: 'TaskStop' } }, toolCallId, title: 'TaskStop', kind: 'other', status: 'pending', rawInput: { task_id: step.id } });
          const message = `Successfully stopped task: ${step.id} (${task?.command ?? ''})`;
          await send(client, s, { sessionUpdate: 'tool_call_update', _meta: { claudeCode: { toolName: 'TaskStop' } }, toolCallId, status: 'completed', content: [{ type: 'content', content: { type: 'text', text: message } }] });
          await send(client, s, {
            sessionUpdate: 'tool_call_update',
            _meta: { claudeCode: { toolName: 'TaskStop', toolResponse: { message, task_id: step.id, task_type: 'local_bash', command: task?.command ?? '' } } },
            toolCallId,
          });
          break;
        }
        case 'mode':
          s.modeId = step.id;
          await send(client, s, { sessionUpdate: 'current_mode_update', currentModeId: step.id });
          break;
      }
    }
    return s.cancelled ? 'cancelled' : 'end_turn';
  }

  // ST-11: whether the client advertised `session.promptSuggestions`; ACP sends suggestions only then.
  let takesSuggestions = false;
  // AP-10: whether the client advertised form elicitation; claude-agent-acp asks AskUserQuestion only then.
  let takesForms = false;
  const offered = (s: FakeSession) =>
    options.modesAsOption
      ? { configOptions: [...modelOption(s), { id: 'mode', name: 'Session Mode', category: 'mode' as const, type: 'select' as const, currentValue: s.modeId, options: MODES.map((m) => ({ value: m.id, name: m.name, description: m.description })) }] }
      : { modes: { currentModeId: s.modeId, availableModes: MODES }, configOptions: modelOption(s) };
  return agent({ name: 'ade-fake-agent' })
    .onRequest('initialize', async ({ params }) => {
      // Hostile: an agent that never answers `initialize` (it hangs while starting).
      if (options.initDelayMs) await new Promise((r) => setTimeout(r, options.initDelayMs));
      if (options.hangInitialize) await new Promise<void>(() => undefined);
      takesSuggestions = (params.clientCapabilities as { session?: { promptSuggestions?: unknown } } | undefined)?.session?.promptSuggestions != null;
      takesForms = (params.clientCapabilities as { elicitation?: { form?: unknown } } | undefined)?.elicitation?.form != null;
      return {
      protocolVersion: Math.min(params.protocolVersion, 1),
      agentCapabilities: {
        // WA-12: claude-agent-acp answers with a `claudeCode` _meta namespace; ADE reads it as "reports sub-agents".
        _meta: { claudeCode: {} },
        loadSession: Boolean(options.stateDir),
        ...(options.stateDir || options.fork || options.additionalDirectories || options.resume ? { sessionCapabilities: { ...(options.resume ? { resume: {} } : {}), ...(options.stateDir ? { list: {} } : {}), ...(options.fork ? { fork: {} } : {}), ...(options.additionalDirectories ? { additionalDirectories: {} } : {}) } } : {}),
        promptCapabilities: { image: false, audio: false, embeddedContext: true },
        mcpCapabilities: { http: options.mcpHttp === true, sse: false },
      },
      authMethods: [],
      agentInfo: { name: 'ade-fake-agent', title: 'Fake agent', version: '0.1.0' },
      };
    })
    .onRequest('authenticate', () => ({}))
    .onRequest('session/new', async ({ params, client }) => {
      const s: FakeSession = { id: randomUUID(), cwd: params.cwd, modeId: 'build', modelId: options.model ?? 'fake-small', history: [], cancel: null, cancelled: false, mcp: (params.mcpServers ?? []).map((m) => m.name), http: httpServers(params.mcpServers), meta: params._meta ?? null, agents: [], background: new Map(), ...(options.additionalDirectories && params.additionalDirectories?.length ? { dirs: params.additionalDirectories } : {}) };
      sessions.set(s.id, s);
      setTimeout(() => {
        void client.notify('session/update', {
          sessionId: s.id,
          update: { sessionUpdate: 'available_commands_update', availableCommands: COMMANDS },
        });
      }, 0);
      return { sessionId: s.id, ...offered(s) };
    })
    .onRequest('session/resume', async ({ params }) => {
      const p = transcriptPath(params.sessionId);
      if (!options.resume) throw new RequestError(-32601, 'Method not found: session/resume');
      if (!p || !existsSync(p)) throw new RequestError(-32002, `Unknown session ${params.sessionId}`);
      const saved = JSON.parse(readFileSync(p, 'utf8')) as { modeId: string; history: SessionUpdate[] };
      const s: FakeSession = { id: params.sessionId, cwd: params.cwd, modeId: saved.modeId, modelId: options.model ?? 'fake-small', history: saved.history, cancel: null, cancelled: false, mcp: (params.mcpServers ?? []).map((m) => m.name), http: httpServers(params.mcpServers), meta: params._meta ?? null, agents: [], background: new Map() };
      sessions.set(s.id, s);
      return { ...offered(s) };
    })
    .onRequest('session/load', async ({ params, client }) => {
      const p = transcriptPath(params.sessionId);
      if (!p || !existsSync(p)) throw new RequestError(-32002, `Unknown session ${params.sessionId}`);
      const saved = JSON.parse(readFileSync(p, 'utf8')) as { cwd: string; modeId: string; history: SessionUpdate[] };
      const s: FakeSession = { id: params.sessionId, cwd: params.cwd, modeId: saved.modeId, modelId: options.model ?? 'fake-small', history: [], cancel: null, cancelled: false, mcp: (params.mcpServers ?? []).map((m) => m.name), http: httpServers(params.mcpServers), meta: params._meta ?? null, agents: [], background: new Map(), ...(options.additionalDirectories && params.additionalDirectories?.length ? { dirs: params.additionalDirectories } : {}) };
      sessions.set(s.id, s);
      for (const update of saved.history) await send(client, s, update);
      return { ...offered(s) };
    })
    // SR-12: the source session's transcript (from this process or the state folder) is copied into a new session.
    .onRequest<{ sessionId: string; cwd: string; mcpServers?: { name: string }[]; _meta?: unknown }, unknown>(
      'session/fork',
      (raw) => raw as { sessionId: string; cwd: string; mcpServers?: { name: string }[]; _meta?: unknown },
      async ({ params }) => {
        if (!options.fork) throw new RequestError(-32601, 'Method not found: session/fork');
        const p = transcriptPath(params.sessionId);
        const known = sessions.get(params.sessionId);
        if (!known && !(p && existsSync(p))) throw new RequestError(-32002, `Unknown session ${params.sessionId}`);
        const history = known ? [...known.history] : (JSON.parse(readFileSync(p!, 'utf8')) as { history: SessionUpdate[] }).history;
        const s: FakeSession = { id: randomUUID(), cwd: params.cwd, modeId: 'build', modelId: options.model ?? 'fake-small', history, cancel: null, cancelled: false, mcp: (params.mcpServers ?? []).map((m) => m.name), http: httpServers(params.mcpServers), meta: { ...((params._meta as object | null) ?? {}), forkedFrom: params.sessionId }, agents: [], background: new Map() };
        sessions.set(s.id, s);
        return { sessionId: s.id, ...offered(s) };
      },
    )
    .onRequest('session/list', async ({ params }) => {
      // SR-10: the transcripts in the state folder, as an agent's CLI history.
      const dir = options.stateDir;
      if (!dir || !existsSync(dir)) return { sessions: [] };
      const sessions = readdirSync(dir)
        .filter((f) => f.endsWith('.json'))
        .map((f) => {
          const saved = JSON.parse(readFileSync(join(dir, f), 'utf8')) as { cwd: string; title?: string | null; updatedAt?: string | null };
          return { sessionId: f.slice(0, -5), cwd: saved.cwd, title: saved.title ?? null, updatedAt: saved.updatedAt ?? null };
        })
        .filter((s) => !params.cwd || s.cwd === params.cwd);
      return { sessions };
    })
    .onRequest('session/set_mode', async ({ params, client }) => {
      const s = sessions.get(params.sessionId);
      if (!s) throw new RequestError(-32002, 'Unknown session');
      if (!MODES.some((m) => m.id === params.modeId)) throw new RequestError(-32602, 'Unknown mode');
      s.modeId = params.modeId;
      await send(client, s, { sessionUpdate: 'current_mode_update', currentModeId: s.modeId });
      return {};
    })
    .onRequest('session/set_config_option', async ({ params }) => {
      const s = sessions.get(params.sessionId);
      if (!s) throw new RequestError(-32002, 'Unknown session');
      if (params.configId === 'model' && MODELS.some((m) => m.value === params.value)) s.modelId = String(params.value);
      else if (params.configId === 'effort' && EFFORTS.some((m) => m.value === params.value)) s.effort = String(params.value);
      else if (params.configId === 'fast' && typeof params.value === 'boolean') s.fast = params.value;
      else throw new RequestError(-32602, 'Unknown option value');
      return { configOptions: modelOption(s) };
    })
    .onRequest('session/prompt', async ({ params, client }) => {
      const s = sessions.get(params.sessionId);
      if (!s) throw new RequestError(-32002, 'Unknown session');
      s.cancelled = false;
      s.agents = [];
      s.turnTokens = null;
      for (const block of params.prompt) s.history.push({ sessionUpdate: 'user_message_chunk', content: block });
      try {
        // AP-13: after a declined plan the prompt is feedback, not a script: echo it so tests can see it arrived.
        const feedback = s.planDeclined ? promptText(params.prompt) : null;
        s.planDeclined = false;
        const stopReason = feedback !== null ? (await stream(client, s, 'agent_message_chunk', `Plan feedback received:\n${feedback}`), 'end_turn' as const) : await run(client, s, parseScript(promptText(params.prompt)));
        // ST-08: ACP's unstable `PromptResponse.usage`, as the real adapters send it.
        return s.turnTokens ? ({ stopReason, usage: s.turnTokens } as { stopReason: StopReason }) : { stopReason };
      } finally {
        s.cancel = null;
        persist(s);
      }
    })
    .onNotification('session/cancel', ({ params }) => {
      const s = sessions.get(params.sessionId);
      if (!s) return;
      s.cancelled = true;
      s.cancel?.();
    });
}

export function serveStdio(stream: Stream, options?: FakeAgentOptions) {
  return createFakeAgent(options).connect(stream);
}
