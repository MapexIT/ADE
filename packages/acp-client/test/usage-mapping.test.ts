import type { SessionUpdate } from '@agentclientprotocol/sdk';
import { describe, expect, it } from 'vitest';
import { readLimitWindow, readTurnTokens, readUsage } from '../src/mapping.ts';

/** WA-13: ACP `usage_update` is `used` tokens in a `size` window plus the session's cost (SDK 2.8 `UsageUpdate`). */
describe('readUsage', () => {
  it('keeps both context numbers and never calls them input tokens', () => {
    const u = readUsage({ sessionUpdate: 'usage_update', used: 124_000, size: 200_000, cost: { amount: 0.42, currency: 'USD' } } as SessionUpdate);
    expect(u).toEqual({ inputTokens: null, outputTokens: null, costUsd: 0.42, contextUsed: 124_000, contextSize: 200_000 });
  });

  it('drops a window size that makes no sense', () => {
    const u = readUsage({ sessionUpdate: 'usage_update', used: 10, size: 0 } as SessionUpdate);
    expect(u).toMatchObject({ contextUsed: null, contextSize: null, costUsd: null });
  });

  it('ignores other updates and costs in other currencies', () => {
    expect(readUsage({ sessionUpdate: 'plan', entries: [] } as SessionUpdate)).toBeNull();
    expect(readUsage({ sessionUpdate: 'usage_update', used: 1, size: 2, cost: { amount: 1, currency: 'EUR' } } as SessionUpdate)?.costUsd).toBeNull();
  });
});

/** ST-08: token counts per prompt response and limit windows in `usage_update._meta`. */
describe('readTurnTokens', () => {
  it('reads the unstable PromptResponse.usage as the agent sent it', () => {
    // Shape sent by claude-agent-acp 0.109 (`sessionUsage`) and codex-acp 2.8 (`toPromptUsage`).
    expect(readTurnTokens({ stopReason: 'end_turn', usage: { inputTokens: 12, outputTokens: 340, cachedReadTokens: 9000, cachedWriteTokens: 120, totalTokens: 9472 } })).toEqual({
      input: 12,
      output: 340,
      cachedRead: 9000,
      cachedWrite: 120,
      thought: null,
      total: 9472,
    });
    // OpenCode leaves zero cache counts out; Gemini CLI sends no cache writes.
    expect(readTurnTokens({ stopReason: 'end_turn', usage: { inputTokens: 5, outputTokens: 6, totalTokens: 11 } })).toMatchObject({ cachedRead: null, cachedWrite: null });
  });

  it('is null without usage and drops values that are not counts', () => {
    expect(readTurnTokens({ stopReason: 'end_turn' })).toBeNull();
    expect(readTurnTokens(null)).toBeNull();
    expect(readTurnTokens({ stopReason: 'end_turn', usage: { inputTokens: -1, outputTokens: 'x' } })).toBeNull();
  });
});

describe('readLimitWindow', () => {
  it("reads Claude Code's rate limit info from the update's _meta", () => {
    const u = readUsage({
      sessionUpdate: 'usage_update',
      used: 1,
      size: 2,
      _meta: { '_claude/rateLimit': { status: 'allowed_warning', resetsAt: 1_796_000_000, rateLimitType: 'five_hour', utilization: 0.82 } },
    } as SessionUpdate);
    expect(u?.limit).toEqual({ window: 'five_hour', minutes: 300, status: 'warning', utilization: 0.82, resetsAt: new Date(1_796_000_000_000).toISOString() });
  });

  it('keeps unknown window ids without a length, and ignores meta it does not know', () => {
    expect(readLimitWindow({ '_claude/rateLimit': { status: 'rejected', rateLimitType: 'overage' } })).toEqual({ window: 'overage', minutes: null, status: 'rejected', utilization: null, resetsAt: null });
    expect(readLimitWindow({ other: { status: 'allowed' } })).toBeNull();
    expect(readLimitWindow({ '_claude/rateLimit': { status: 'weird' } })).toBeNull();
    expect(readUsage({ sessionUpdate: 'usage_update', used: 1, size: 2 } as SessionUpdate)).not.toHaveProperty('limit');
  });
});
