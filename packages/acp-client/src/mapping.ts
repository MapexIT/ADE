import type { PromptBlock, SubagentLaunch, ToolContent, ToolKind } from '@ade/contracts';
import type { ContentBlock, SessionUpdate, ToolCallContent } from '@agentclientprotocol/sdk';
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
  return content.map((c): ToolContent => {
    switch (c.type) {
      case 'diff':
        return { type: 'diff', path: c.path, oldText: c.oldText ?? null, newText: c.newText };
      case 'terminal':
        return { type: 'terminal', terminalId: c.terminalId };
      case 'content':
        return { type: 'text', text: contentText(c.content) };
    }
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
    case 'tool_call':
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
        },
      ];
    case 'tool_call_update': {
      const fields = subagentFields(update);
      // A launch update without its input says nothing new about the task; keep what an earlier report gave.
      if (fields.subagent && update.rawInput === undefined) delete fields.subagent;
      return [
        {
          type: 'tool.update',
          toolCallId: update.toolCallId,
          title: update.title ?? null,
          status: update.status ?? null,
          content: update.content ? mapToolContent(update.content) : null,
          ...fields,
        },
      ];
    }
    case 'plan':
      return [{ type: 'plan.updated', entries: update.entries.map((e) => ({ content: e.content, priority: e.priority, status: e.status })) }];
    case 'available_commands_update':
      return [{ type: 'commands.available', commands: update.availableCommands.map((c) => ({ name: c.name, description: c.description })) }];
    case 'current_mode_update':
      return [{ type: 'mode.changed', modeId: update.currentModeId, available: null }];
    case 'notice': {
      const n = update as unknown as { message?: string; severity?: string };
      const level = n.severity === 'error' ? 'error' : n.severity === 'warning' ? 'warning' : 'info';
      return n.message ? [{ type: 'notice', level, text: n.message }] : [];
    }
    default:
      return [];
  }
}

export interface UsageSnapshot {
  inputTokens: number | null;
  outputTokens: number | null;
  costUsd: number | null;
}

/** Reads a usage update when the agent reports one (HI-03); otherwise usage stays "not reported". */
export function readUsage(update: SessionUpdate): UsageSnapshot | null {
  if (update.sessionUpdate !== 'usage_update') return null;
  const cost = update.cost && update.cost.currency === 'USD' ? update.cost.amount : null;
  return { inputTokens: update.used, outputTokens: null, costUsd: cost };
}
