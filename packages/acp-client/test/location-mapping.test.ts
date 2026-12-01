import type { SessionUpdate } from '@agentclientprotocol/sdk';
import { describe, expect, it } from 'vitest';
import { mapSessionUpdate } from '../src/mapping.ts';

/** PL-10: read locations, as claude-agent-acp 0.109 and OpenCode 1.19 send them (often only in an update). */
describe('PL-10 tool call locations', () => {
  it('keeps the line as a suffix on a call', () => {
    const [e] = mapSessionUpdate({ sessionUpdate: 'tool_call', toolCallId: 't', title: 'Read a.ts', kind: 'read', locations: [{ path: '/w/a.ts', line: 3 }, { path: '/w/b.ts' }] } as SessionUpdate, 'm');
    expect(e).toMatchObject({ type: 'tool.call', locations: ['/w/a.ts:3', '/w/b.ts'] });
  });

  it('passes locations an update replaces, and leaves them out when it does not', () => {
    const [withLocations] = mapSessionUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 't', status: 'in_progress', locations: [{ path: '/w/a.ts', line: 1 }] } as SessionUpdate, 'm');
    expect(withLocations).toMatchObject({ type: 'tool.update', locations: ['/w/a.ts:1'] });
    const [without] = mapSessionUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 't', status: 'completed' } as SessionUpdate, 'm');
    expect(without).not.toHaveProperty('locations');
  });
});
