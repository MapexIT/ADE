import { applyEvent, emptyView, type SessionView } from '@ade/session-core';
import type { DistributiveOmit, NewSessionEvent, SessionEvent } from '@ade/contracts';
import { describe, expect, it } from 'vitest';
import { tailGrowth } from '../src/renderer/src/lib/timeline-follow.ts';

let seq = 0;
const ev = (e: DistributiveOmit<NewSessionEvent, 'sessionId'>, transient = false): SessionEvent =>
  ({ sessionId: 's1', seq: transient ? seq : ++seq, ts: '2026-12-01T10:00:00Z', ...e }) as SessionEvent;
const grows = (before: SessionView, event: SessionEvent) => {
  const after = applyEvent(before, event);
  return { after, grew: tailGrowth(after.items.at(-1)) !== tailGrowth(before.items.at(-1)) };
};

describe('WA-01 the timeline follows the newest item as it grows', () => {
  it('a streaming thought, command output and a tool call update count as growth, not only a reply', () => {
    let v = applyEvent(emptyView(), ev({ type: 'agent.thought.chunk', messageId: 't', text: 'Let me ' }, true));
    let step = grows(v, ev({ type: 'agent.thought.chunk', messageId: 't', text: 'think.' }, true));
    expect(step.grew).toBe(true);
    v = applyEvent(step.after, ev({ type: 'command.started', terminalId: 'x', command: 'npm test', cwd: '/w' }));
    step = grows(v, ev({ type: 'command.output', terminalId: 'x', chunk: 'PASS a.test.ts\n' }, true));
    expect(step.grew).toBe(true);
    v = applyEvent(step.after, ev({ type: 'tool.call', toolCallId: 'c', title: 'Edit a.ts', kind: 'edit', status: 'pending', content: [], locations: [] }));
    step = grows(v, ev({ type: 'tool.update', toolCallId: 'c', title: null, status: 'completed', content: [{ type: 'diff', path: 'a.ts', oldText: 'a', newText: 'b' }] }));
    expect(step.grew).toBe(true);
  });

  it('an item that cannot grow reads as zero', () => {
    expect(tailGrowth(undefined)).toBe(0);
    expect(tailGrowth({ kind: 'notice', key: 'n', level: 'info', text: 'hi' })).toBe(0);
  });
});
