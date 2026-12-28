import type { AgentOption, AgentQuestion, BackgroundStart, LimitWindow, PromptBlock, SubagentLaunch, ToolContent, ToolKind, TurnTokens, SessionMode } from '@ade/contracts';
import type { ContentBlock, SessionConfigOption, SessionConfigSelectOption, SessionUpdate, ToolCallContent } from '@agentclientprotocol/sdk/unstable';
import type { AgentEvent } from './types.ts';

const TOOL_KINDS: readonly ToolKind[] = ['read', 'edit', 'delete', 'move', 'search', 'execute', 'think', 'fetch', 'switch_mode', 'other'];
export const toToolKind = (k: string | null | undefined): ToolKind => (k && (TOOL_KINDS as string[]).includes(k) ? (k as ToolKind) : 'other');

export function contentText(block: ContentBlock): string {
  switch (block.type) {
    case 'text':
      return block.text;
    case 'resource_link':
      return block.uri;
    case 'resource':
      return 'text' in block.resource ? block.resource.text : block.resource.uri;
    default:
      return '';
  }
}

export function mapToolContent(content: ToolCallContent[] | null | undefined): ToolContent[] {
  if (!content) return [];
  // Content kinds ADE does not know (newer, unstable ones) are skipped, so a newer agent never breaks the timeline.
  return content.flatMap((c): ToolContent[] => {
    switch (c.type) {
      case 'diff':
        return [{ type: 'diff', path: c.path, oldText: c.oldText ?? null, newText: c.newText }];
      case 'terminal':
        return [{ type: 'terminal', terminalId: c.terminalId }];
      case 'content':
        return [{ type: 'text', text: contentText(c.content) }];
      default:
        return [];
    }
  });
}

/** The modes of an agent that offers them only as a config option (OpenCode 1.19.6); `session/set_mode` takes the same ids. */
export function readModeOption(options: readonly SessionConfigOption[]): { modes: SessionMode[]; current: string } | null {
  const o = options.find((x) => x.type === 'select' && (x.id === 'mode' || x.category === 'mode'));
  if (o?.type !== 'select') return null;
  return { modes: o.options.flatMap((c) => ('group' in c ? c.options : [c])).map((c) => ({ id: c.value, name: c.name, description: c.description ?? null })), current: o.currentValue };
}

/** WA-19: ACP's session config options as ADE shows them. The mode is left out: `modes` and the profile cover it (AP-01). */
export function readOptions(options: readonly SessionConfigOption[]): AgentOption[] {
  return options.flatMap((o): AgentOption[] => {
    if (o.category === 'mode' || o.id === 'mode') return [];
    const base = { id: o.id, name: o.name, description: o.description ?? null, category: o.category ?? null };
    if (o.type === 'boolean') return [{ ...base, value: o.currentValue, choices: [] }];
    if (o.type !== 'select') return [];
    const choice = (c: SessionConfigSelectOption, group: string | null) => ({ value: c.value, name: c.name, description: c.description ?? null, group });
    return [{ ...base, value: o.currentValue, choices: o.options.flatMap((c) => ('group' in c ? c.options.map((x) => choice(x, c.name)) : [choice(c, null)])) }];
  });
}

/** Maps ADE prompt blocks to ACP content blocks. */
export function toAcpContent(blocks: PromptBlock[], embeddedContext: boolean): ContentBlock[] {
  return blocks.map((b): ContentBlock => {
    switch (b.type) {
      case 'text':
        return { type: 'text', text: b.text };
      case 'image':
        return { type: 'image', data: b.data, mimeType: b.mimeType };
      case 'resource':
        // Agents without embedded context get the file as plain text so nothing is lost.
        return embeddedContext
          ? { type: 'resource', resource: { uri: b.uri, text: b.text, mimeType: b.mimeType } }
          : { type: 'text', text: `File ${b.name}:\n${b.text}` };
    }
  });
}

const record = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (v: unknown, max: number): string | null => (typeof v === 'string' && v.trim() ? v.slice(0, max) : null);

/**
 * WA-12: who sent an update. Verified in `@agentclientprotocol/claude-agent-acp` 0.109 (`sdk-to-acp.js`,
 * `stampParentToolUseId`): for a client that does not opt in to native sub-agent sessions, every update a sub-agent
 * makes (messages, thoughts, tool calls and their updates) reaches the parent session with
 * `_meta.claudeCode.parentToolUseId` set to the id of the Agent/Task tool call that started it. The launch call
 * itself carries `_meta.claudeCode.toolName` "Agent" or "Task" and its input in `rawInput` (`description`,
 * `prompt`, `subagent_type`, `run_in_background`). Nothing else is read from `_meta`.
 */
export function subagentFields(update: { _meta?: unknown; rawInput?: unknown }): { parentToolCallId?: string; subagent?: SubagentLaunch } {
  const claude = record(record(update._meta)?.claudeCode);
  const out: { parentToolCallId?: string; subagent?: SubagentLaunch } = {};
  const parent = str(claude?.parentToolUseId, 200);
  if (parent) out.parentToolCallId = parent;
  if (claude?.toolName === 'Agent' || claude?.toolName === 'Task') {
    const input = record(update.rawInput);
    out.subagent = {
      description: str(input?.description, 500),
      prompt: str(input?.prompt, 20_000),
      agentType: str(input?.subagent_type, 200),
      background: input?.run_in_background === true || input?.run_in_background === 'true',
    };
  }
  return out;
}

/**
 * WA-12: the output file a Claude Code background command writes to, from the text of its tool result ("Output is
 * being written to: <path>"). Only an absolute path ending in `tasks/<id>.output` counts, the shape
 * `claude-agent-acp` 0.109 itself accepts (`async-tasks.js`, `taskOutputPaths`).
 */
export function taskOutputPath(text: string): string | null {
  for (const line of text.split(/\r?\n/)) {
    const m = /: ((?:\/|[A-Za-z]:[\\/]|\\\\)[^\r\n]*?[\\/]tasks[\\/][^\s\\/]+?\.output)(?=\.(?!\w)|\s|$)/.exec(line);
    if (m) return m[1]!.slice(0, 1000);
  }
  return null;
}

const SHELL_TOOLS: ReadonlySet<unknown> = new Set(['Bash', 'PowerShell']);
const STOP_TOOLS: ReadonlySet<unknown> = new Set(['TaskStop', 'KillShell', 'KillBash']);

/**
 * WA-12: background work, as `claude-agent-acp` 0.109 reports it to a client that does not declare JetBrains AIR's
 * `asyncTasks` capability (ADE does not). Verified in `dist/tool-calls/renderer.js`, `reporters/bash.js` and
 * `sdk-to-acp.js`:
 * - A shell command started with `run_in_background` is a Bash/PowerShell call (`_meta.claudeCode.toolName`) whose
 *   `rawInput` has `run_in_background: true`. Its result returns at once with the text "Command running in background
 *   with ID: <id>. Output is being written to: <path>", and the PostToolUse report carries the structured
 *   `_meta.claudeCode.toolResponse.backgroundTaskId` (also set when Claude Code moves a long command to the background
 *   by itself).
 * - A `Monitor` call starts a monitor: `rawInput` `{ description, command | ws, timeout_ms }`, `toolResponse.taskId`.
 * - A `TaskStop` call (formerly `KillShell`) stops one: `toolResponse` `{ message, task_id, task_type, command }`.
 * - The end of a background task is not sent at all (only to AIR clients, as `async_task_*` updates); ADE reads it
 *   from Claude Code's transcript instead (see the host's `background-watch.ts`).
 * The text of a result is used only for the output path, never to decide that a call runs in the background.
 */
export function backgroundFields(update: { _meta?: unknown; rawInput?: unknown; content?: ToolCallContent[] | null }): { background?: BackgroundStart; stop?: { taskId: string } } {
  const claude = record(record(update._meta)?.claudeCode);
  const tool = claude?.toolName;
  const input = record(update.rawInput);
  const response = record(claude?.toolResponse);
  const text = (update.content ?? []).map((c) => (c.type === 'content' ? contentText(c.content) : '')).join('\n');
  if (SHELL_TOOLS.has(tool)) {
    const flagged = input?.run_in_background === true || input?.run_in_background === 'true';
    const taskId = str(response?.backgroundTaskId, 200);
    const outputPath = text ? taskOutputPath(text) : null;
    if (!flagged && !taskId && !outputPath) return {};
    return {
      background: {
        kind: 'shell',
        taskId,
        command: flagged ? str(input?.command, 20_000) : null,
        description: flagged ? (str(input?.description, 500) ?? str(input?.command_description, 500)) : null,
        outputPath,
      },
    };
  }
  if (tool === 'Monitor') {
    const ws = record(input?.ws);
    return {
      background: {
        kind: 'monitor',
        taskId: str(response?.taskId, 200),
        command: str(input?.command, 20_000) ?? str(ws?.url, 2000),
        description: str(input?.description, 500),
        outputPath: text ? taskOutputPath(text) : null,
      },
    };
  }
  if (STOP_TOOLS.has(tool)) {
    const taskId = str(response?.task_id, 200) ?? str(response?.shell_id, 200);
    return taskId ? { stop: { taskId } } : {};
  }
  return {};
}

/** WA-12: the agent reports sub-agents when its `initialize` response uses the `claudeCode` `_meta` namespace. */
export function reportsSubagents(agentCapabilities: { _meta?: unknown } | null | undefined): boolean {
  return record(record(agentCapabilities?._meta)?.claudeCode) !== null;
}

/**
 * Maps one ACP `session/update` to ADE events. Unknown update kinds map to nothing, so a newer agent
 * never breaks the timeline. `fallbackMessageId` groups chunks when the agent sends no message id.
 */
export function mapSessionUpdate(update: SessionUpdate, fallbackMessageId: string): AgentEvent[] {
  switch (update.sessionUpdate) {
    case 'agent_message_chunk': {
      const { parentToolCallId } = subagentFields(update);
      // A sub-agent's text without a message id must not join the main agent's message.
      const fallback = parentToolCallId ? `${fallbackMessageId}:${parentToolCallId}` : fallbackMessageId;
      return [{ type: 'agent.message.chunk', messageId: update.messageId ?? fallback, text: contentText(update.content), ...(parentToolCallId ? { parentToolCallId } : {}) }];
    }
    case 'agent_thought_chunk': {
      const { parentToolCallId } = subagentFields(update);
      const fallback = parentToolCallId ? `${fallbackMessageId}:${parentToolCallId}:thought` : `${fallbackMessageId}:thought`;
      return [{ type: 'agent.thought.chunk', messageId: update.messageId ?? fallback, text: contentText(update.content), ...(parentToolCallId ? { parentToolCallId } : {}) }];
    }
    case 'tool_call': {
      const { background } = backgroundFields(update);
      return [
        {
          type: 'tool.call',
          toolCallId: update.toolCallId,
          title: update.title,
          kind: toToolKind(update.kind),
          status: update.status ?? 'pending',
          content: mapToolContent(update.content),
          locations: (update.locations ?? []).map((l) => (l.line ? `${l.path}:${l.line}` : l.path)),
          ...subagentFields(update),
          ...(background ? { background } : {}),
        },
      ];
    }
    case 'tool_call_update': {
      const fields = subagentFields(update);
      // A launch update without its input says nothing new about the task; keep what an earlier report gave.
      if (fields.subagent && update.rawInput === undefined) delete fields.subagent;
      const { background, stop } = backgroundFields(update);
      const events: AgentEvent[] = [
        {
          type: 'tool.update',
          toolCallId: update.toolCallId,
          title: update.title ?? null,
          status: update.status ?? null,
          content: update.content ? mapToolContent(update.content) : null,
          // PL-10: Claude Code and OpenCode often send a read's file only in an update, once the input is known.
          ...(update.locations ? { locations: update.locations.map((l) => (l.line ? `${l.path}:${l.line}` : l.path)) } : {}),
          ...fields,
          ...(background ? { background } : {}),
        },
      ];
      // The agent stopped a background task: say so about the task, which another tool call started.
      if (stop) events.push({ type: 'background.task', toolCallId: null, taskId: stop.taskId, status: 'stopped', exitCode: null, summary: null, stoppedBy: 'agent', outputPath: null });
      return events;
    }
    case 'plan':
      return [{ type: 'plan.updated', entries: update.entries.map((e) => ({ content: e.content, priority: e.priority, status: e.status })) }];
    case 'available_commands_update':
      return [
        {
          type: 'commands.available',
          commands: update.availableCommands.map((c) =>
            c.input?.hint ? { name: c.name, description: c.description, hint: c.input.hint } : { name: c.name, description: c.description },
          ),
        },
      ];
    case 'current_mode_update':
      return [{ type: 'mode.changed', modeId: update.currentModeId, available: null }];
    case 'prompt_suggestions_update': {
      // ST-11 (ACP, unstable): each suggestion is a prompt; ADE offers its text. An entry it cannot read is skipped.
      return [{ type: 'prompt.suggestions', suggestions: promptSuggestionTexts(update) }];
    }
    case 'notice': {
      const n = update as unknown as { message?: string; severity?: string };
      const level = n.severity === 'error' ? 'error' : n.severity === 'warning' ? 'warning' : 'info';
      return n.message ? [{ type: 'notice', level, text: n.message }] : [];
    }
    default:
      return [];
  }
}

/** ST-11: the text of each suggested prompt in a `prompt_suggestions_update`; entries with no text are skipped. */
export function promptSuggestionTexts(update: unknown): string[] {
  const list = (update as { suggestions?: unknown }).suggestions;
  if (!Array.isArray(list)) return [];
  const out: string[] = [];
  for (const s of list) {
    const prompt = (s as { prompt?: unknown } | null)?.prompt;
    if (!Array.isArray(prompt)) continue;
    const text = prompt
      .map((b: unknown) => (b && typeof b === 'object' && (b as { type?: unknown }).type === 'text' && typeof (b as { text?: unknown }).text === 'string' ? (b as { text: string }).text : ''))
      .join('')
      .trim();
    if (text) out.push(text);
  }
  return out;
}

export interface UsageSnapshot {
  inputTokens: number | null;
  outputTokens: number | null;
  costUsd: number | null;
  /** WA-13: tokens in the context window now (`used`); null when the agent reported no window size. */
  contextUsed: number | null;
  /** WA-13: the context window size (`size`). */
  contextSize: number | null;
  /** ST-08: a plan limit window the agent reported with this update (from its `_meta`), or null. */
  limit?: LimitWindow | null;
}

/**
 * Reads a usage update when the agent reports one (HI-03); otherwise usage stays "not reported". ACP's
 * `usage_update` says how full the context window is (`used` of `size`) and the session's cost; it carries no
 * input or output token counts, so those stay null.
 */
export function readUsage(update: SessionUpdate): UsageSnapshot | null {
  if (update.sessionUpdate !== 'usage_update') return null;
  const cost = update.cost && update.cost.currency === 'USD' ? update.cost.amount : null;
  const valid = Number.isFinite(update.used) && update.used >= 0 && Number.isFinite(update.size) && update.size > 0;
  const limit = readLimitWindow(update._meta);
  return {
    inputTokens: null,
    outputTokens: null,
    costUsd: cost,
    contextUsed: valid ? update.used : null,
    contextSize: valid ? update.size : null,
    ...(limit ? { limit } : {}),
  };
}

const count = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);

/**
 * ST-08: the turn's token counts from ACP's unstable `PromptResponse.usage` (`inputTokens`, `outputTokens`,
 * `cachedReadTokens`, `cachedWriteTokens`, `thoughtTokens`, `totalTokens`), as the agent sent them. Claude Code,
 * Codex, OpenCode and Gemini CLI all send it (docs/DECISIONS.md). Null when the response has none.
 */
export function readTurnTokens(response: unknown): TurnTokens | null {
  const u = (response as { usage?: unknown } | null)?.usage;
  if (!u || typeof u !== 'object') return null;
  const r = u as Record<string, unknown>;
  const tokens: TurnTokens = {
    input: count(r.inputTokens),
    output: count(r.outputTokens),
    cachedRead: count(r.cachedReadTokens),
    cachedWrite: count(r.cachedWriteTokens),
    thought: count(r.thoughtTokens),
    total: count(r.totalTokens),
  };
  return Object.values(tokens).some((v) => v !== null) ? tokens : null;
}

/**
 * ST-08: limit windows that adapters attach to `usage_update._meta`, by meta key. Only claude-agent-acp sends one
 * (`_claude/rateLimit`, the Agent SDK's `SDKRateLimitInfo`: `status`, `resetsAt` in epoch seconds, `rateLimitType`,
 * `utilization`); the key is the adapter's, so any agent that sent it would be read the same way.
 */
const LIMIT_META_KEYS = ['_claude/rateLimit'] as const;

/** Lengths of the window ids ADE knows, in minutes; others stay unknown. */
const WINDOW_MINUTES: Record<string, number> = {
  five_hour: 300,
  seven_day: 10_080,
  seven_day_opus: 10_080,
  seven_day_sonnet: 10_080,
  seven_day_overage_included: 10_080,
};

export function readLimitWindow(meta: unknown): LimitWindow | null {
  if (!meta || typeof meta !== 'object') return null;
  for (const key of LIMIT_META_KEYS) {
    const info = (meta as Record<string, unknown>)[key];
    if (!info || typeof info !== 'object') continue;
    const i = info as Record<string, unknown>;
    const status = i.status === 'allowed' ? 'allowed' : i.status === 'allowed_warning' ? 'warning' : i.status === 'rejected' ? 'rejected' : null;
    if (!status) continue;
    const window = typeof i.rateLimitType === 'string' && i.rateLimitType.length > 0 && i.rateLimitType.length <= 60 ? i.rateLimitType : 'limit';
    const resets = count(i.resetsAt);
    const used = count(i.utilization);
    return {
      window,
      minutes: WINDOW_MINUTES[window] ?? null,
      status,
      // A fraction of the window (Claude Code 2.x's schema text: "usually 0-1 ... above 1 when usage runs past").
      utilization: used === null ? null : Math.min(1, used),
      // Epoch seconds; a value in milliseconds is taken as it is.
      resetsAt: resets === null || resets === 0 ? null : new Date(resets < 1e12 ? resets * 1000 : resets).toISOString(),
    };
  }
  return null;
}

/**
 * AP-10: the choice questions in an ACP form elicitation's `requestedSchema`, as Claude Code's AskUserQuestion sends
 * them (claude-agent-acp 0.109, `dist/elicitation.js`): one property per question, a string with `oneOf` options for a
 * single choice or an array whose `items.anyOf` lists them for several; the question text is the property's
 * `description`, or the form's `message` when it asks one question; the `title` is a short header. Properties without
 * options (the per-question "Other" boxes, or any other field) are not questions. Returns null when the form has no
 * choice question, so the caller can decline a form ADE cannot show.
 */
export function formQuestions(message: string, requestedSchema: unknown): AgentQuestion[] | null {
  const props = (requestedSchema as { properties?: unknown } | null)?.properties;
  if (!props || typeof props !== 'object') return null;
  const entries = Object.entries(props as Record<string, unknown>);
  const out: AgentQuestion[] = [];
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const readOptions = (list: unknown) =>
    Array.isArray(list)
      ? list.flatMap((o) => {
          const value = typeof (o as { const?: unknown })?.const === 'string' ? (o as { const: string }).const : null;
          if (value === null) return [];
          return [{ value, label: str((o as { title?: unknown }).title) ?? value, description: str((o as { description?: unknown }).description) }];
        })
      : [];
  for (const [id, raw] of entries) {
    const p = raw as { type?: unknown; title?: unknown; description?: unknown; oneOf?: unknown; enum?: unknown; items?: { anyOf?: unknown; enum?: unknown } };
    const multiSelect = p?.type === 'array';
    let options = multiSelect ? readOptions(p.items?.anyOf) : readOptions(p?.oneOf);
    const plain = multiSelect ? p.items?.enum : p?.enum;
    if (!options.length && Array.isArray(plain)) options = plain.filter((v): v is string => typeof v === 'string').map((v) => ({ value: v, label: v, description: null }));
    if (!options.length) continue;
    out.push({ id, header: str(p.title), text: str(p.description) ?? '', multiSelect, options });
  }
  if (!out.length) return null;
  // One question: the form's message is its text.
  if (out.length === 1 && !out[0]!.text) out[0]!.text = message;
  for (const q of out) if (!q.text) q.text = q.header ?? message;
  return out;
}

/** AP-13: the most characters of a plan kept in a permission request's detail (`PLAN_REVIEW_LIMITS.plan`). */
const PLAN_CHARS = 200_000;

/**
 * The detail shown on a permission request: the command of a shell call, or (AP-13) the plan of a `switch_mode` call
 * that leaves plan mode. Verified in the installed adapters: claude-agent-acp 0.109 sends ExitPlanMode with
 * `rawInput.plan` (and the plan again as a text content block); codex-acp 2.8 sends its plan review with only
 * `rawInput.plan`. Other agents may put the plan only in text content, so that is read too.
 */
export function permissionDetail(toolCall: { kind?: string | null; rawInput?: unknown; content?: readonly ToolCallContent[] | null }): string | null {
  const raw = toolCall.rawInput && typeof toolCall.rawInput === 'object' ? (toolCall.rawInput as { command?: unknown; plan?: unknown }) : undefined;
  if (raw && typeof raw.command === 'string') return raw.command;
  if (raw && Array.isArray(raw.command)) return raw.command.join(' ');
  if (toolCall.kind !== 'switch_mode') return null;
  const fromInput = raw && typeof raw.plan === 'string' && raw.plan.trim() ? raw.plan : null;
  const fromContent = (toolCall.content ?? [])
    .flatMap((c) => (c.type === 'content' && c.content.type === 'text' ? [c.content.text] : []))
    .join('\n\n');
  const plan = fromInput ?? (fromContent.trim() ? fromContent : null);
  return plan === null ? null : plan.slice(0, PLAN_CHARS);
}
