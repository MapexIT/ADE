import type { AgentRuntime, LaunchWrapper } from '@ade/acp-client';
import { RpcError, type TurnTokens } from '@ade/contracts';

export interface AskOptions {
  cwd: string;
  prompt: string;
  baseEnv: NodeJS.ProcessEnv;
  wrapper?: LaunchWrapper | null;
  timeoutMs: number;
  timeoutMessage: string;
  signal?: AbortSignal;
  /** SR-12: start from a copy of this agent conversation (ACP `session/fork`) instead of a new one. */
  forkSessionId?: string;
  /** SR-12: each piece of the main agent's reply as it arrives. */
  onChunk?: (text: string) => void;
  /** SR-12: called once for every permission request, each of them refused. */
  onRefused?: () => void;
}

export interface AskResult {
  text: string;
  /** The prompt response's token counts, or null when the agent sent none. */
  tokens: TurnTokens | null;
  /** The cost the agent reported for this conversation, or null. */
  costUsd: number | null;
  /** Permission requests refused. */
  refused: number;
}

/**
 * SR-12: starts an agent once with the read-only profile, sends one prompt and streams its reply. Every permission
 * request is refused, so the agent cannot change anything, and the agent and its process tree are closed at the end
 * (also on a timeout or an abort). Not a session: nothing lands from it.
 */
export async function askStream(runtime: AgentRuntime, opts: AskOptions): Promise<AskResult> {
  const agent = await runtime.start({
    cwd: opts.cwd,
    permissionProfile: 'read-only',
    baseEnv: opts.baseEnv,
    ...(opts.wrapper ? { wrapper: opts.wrapper } : {}),
    ...(opts.forkSessionId ? { forkSessionId: opts.forkSessionId } : {}),
  });
  try {
    let reply = '';
    let refused = 0;
    agent.onEvent((e) => {
      if (e.type !== 'agent.message.chunk' || e.parentToolCallId) return;
      reply += e.text;
      opts.onChunk?.(e.text);
    });
    agent.onPermissionRequest(async (request) => {
      refused++;
      opts.onRefused?.();
      const reject = request.options.find((o) => o.kind === 'reject_once') ?? request.options.find((o) => o.kind === 'reject_always');
      return reject ? { outcome: 'selected', optionId: reject.optionId } : { outcome: 'cancelled' };
    });
    let timer: NodeJS.Timeout | undefined;
    let onAbort: (() => void) | undefined;
    await Promise.race([
      agent.prompt([{ type: 'text', text: opts.prompt }]),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new RpcError('timeout', opts.timeoutMessage)), opts.timeoutMs);
        timer.unref();
      }),
      // Aborting ends the wait; the finally block below closes the agent and its process tree.
      new Promise((_, reject) => {
        if (!opts.signal) return;
        onAbort = () => reject(new RpcError('cancelled', 'Cancelled.'));
        if (opts.signal.aborted) onAbort();
        else opts.signal.addEventListener('abort', onAbort, { once: true });
      }),
    ]).finally(() => {
      clearTimeout(timer);
      if (onAbort) opts.signal?.removeEventListener('abort', onAbort);
    });
    return { text: reply, tokens: agent.turnTokens ?? null, costUsd: agent.usage?.costUsd ?? null, refused };
  } finally {
    await agent.close().catch(() => undefined);
  }
}

/**
 * Starts an agent once with the read-only profile, sends one prompt and returns its reply. Every permission
 * request is refused, so the agent cannot change anything. Used by the review assistant (RV-14) and for drafting
 * terminal commands (SM-10). Not a session: nothing lands from it.
 */
export async function askOnce(
  runtime: AgentRuntime,
  opts: { cwd: string; prompt: string; baseEnv: NodeJS.ProcessEnv; wrapper?: LaunchWrapper | null; timeoutMs: number; timeoutMessage: string; signal?: AbortSignal },
): Promise<string> {
  return (await askStream(runtime, opts)).text;
}
