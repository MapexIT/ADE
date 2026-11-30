import type { SessionUpdate } from '@agentclientprotocol/sdk';
import { describe, expect, it } from 'vitest';
import { readUsage } from '../src/mapping.ts';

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
