import type { SessionEvent } from '@ade/contracts';
import { describe, expect, it } from 'vitest';
import { TransientBatcher, type BatcherTimers } from '../src/host/transient-batcher.ts';

/** Manual timers: `tick()` runs whatever is due. */
function fakeTimers() {
  let next = 1;
  const due = new Map<number, () => void>();
  const timers: BatcherTimers = {
    setTimeout: (fn) => {
      const id = next++;
      due.set(id, fn);
      return id;
    },
    clearTimeout: (h) => void due.delete(h as number),
  };
  return {
    timers,
    get armed() {
      return due.size;
    },
    tick() {
      const fns = [...due.values()];
      due.clear();
      for (const fn of fns) fn();
    },
  };
}

let seq = 0;
const ts = '2026-12-01T10:00:00.000Z';
const msg = (sessionId: string, messageId: string, text: string, parentToolCallId?: string): SessionEvent => ({
  sessionId, seq: seq++, ts, type: 'agent.message.chunk', messageId, text, ...(parentToolCallId ? { parentToolCallId } : {}),
});
const thought = (sessionId: string, messageId: string, text: string): SessionEvent => ({ sessionId, seq: seq++, ts, type: 'agent.thought.chunk', messageId, text });
const out = (sessionId: string, terminalId: string, chunk: string): SessionEvent => ({ sessionId, seq: seq++, ts, type: 'command.output', terminalId, chunk });
const stored = (sessionId: string, toolCallId: string): SessionEvent =>
  ({ sessionId, seq: seq++, ts, type: 'tool.call', toolCallId, title: 'Read', kind: 'read', status: 'pending', content: [], locations: [] }) as SessionEvent;

function setup(options: { maxChars?: number } = {}) {
  const t = fakeTimers();
  const published: SessionEvent[] = [];
  const batcher = new TransientBatcher((e) => published.push(e), { timers: t.timers, ...options });
  return { t, published, batcher };
}

const describeEvent = (e: SessionEvent) =>
  e.type === 'command.output' ? `${e.sessionId}:out:${e.terminalId}:${e.chunk}` : 'text' in e ? `${e.sessionId}:${e.type}:${e.text}` : `${e.sessionId}:${e.type}`;

describe('TransientBatcher (OB-T00)', () => {
  it('merges chunks of one message, keeping the first seq and ts', () => {
    const { t, published, batcher } = setup();
    const first = msg('s1', 'm1', 'Hel');
    batcher.push(first);
    batcher.push({ ...msg('s1', 'm1', 'lo '), ts: '2026-12-01T10:00:01.000Z' });
    batcher.push(msg('s1', 'm1', 'there'));
    expect(published).toHaveLength(0);
    t.tick();
    expect(published).toEqual([{ ...first, text: 'Hello there' }]);
    // The caller's event object is never changed (every bus subscriber shares it).
    expect(first).toMatchObject({ text: 'Hel' });
  });

  it('merges by key: message id, type, sub-agent and terminal stay apart, in first-arrival order', () => {
    const { t, published, batcher } = setup();
    batcher.push(thought('s1', 'm1', 'a'));
    batcher.push(msg('s1', 'm1', 'b'));
    batcher.push(msg('s1', 'm2', 'c'));
    batcher.push(msg('s1', 'm1', 'd', 'sub-1'));
    batcher.push(out('s1', 't1', 'x'));
    batcher.push(out('s1', 't2', 'y'));
    batcher.push(thought('s1', 'm1', 'e'));
    batcher.push(msg('s1', 'm1', 'f'));
    batcher.push(out('s1', 't1', 'z'));
    t.tick();
    expect(published.map(describeEvent)).toEqual([
      's1:agent.thought.chunk:ae',
      's1:agent.message.chunk:bf',
      's1:agent.message.chunk:c',
      's1:agent.message.chunk:d',
      's1:out:t1:xz',
      's1:out:t2:y',
    ]);
    expect(published[3]).toMatchObject({ parentToolCallId: 'sub-1' });
  });

  it('publishes a session’s pending chunks before its next stored event, which is never delayed', () => {
    const { t, published, batcher } = setup();
    batcher.push(msg('s1', 'm1', 'one '));
    batcher.push(msg('s1', 'm1', 'two'));
    const call = stored('s1', 'tc1');
    batcher.push(call);
    expect(published.map(describeEvent)).toEqual(['s1:agent.message.chunk:one two', 's1:tool.call']);
    expect(published[1]).toBe(call);
    expect(t.armed).toBe(0);
    t.tick();
    expect(published).toHaveLength(2);
  });

  it('does not flush other sessions for a stored event', () => {
    const { t, published, batcher } = setup();
    batcher.push(msg('s1', 'm1', 'a'));
    batcher.push(msg('s2', 'm9', 'b'));
    batcher.push(stored('s1', 'tc1'));
    expect(published.map(describeEvent)).toEqual(['s1:agent.message.chunk:a', 's1:tool.call']);
    expect(batcher.pendingSessions).toBe(1);
    t.tick();
    expect(published.map(describeEvent).at(-1)).toBe('s2:agent.message.chunk:b');
  });

  it('flushes every session on the timer and arms one timer only', () => {
    const { t, published, batcher } = setup();
    batcher.push(msg('s1', 'm1', 'a'));
    batcher.push(out('s2', 't1', 'b'));
    batcher.push(msg('s1', 'm1', 'c'));
    expect(t.armed).toBe(1);
    t.tick();
    expect(published.map(describeEvent)).toEqual(['s1:agent.message.chunk:ac', 's2:out:t1:b']);
    expect(batcher.pendingSessions).toBe(0);
    // The next chunk arms a fresh timer.
    batcher.push(msg('s1', 'm1', 'd'));
    expect(t.armed).toBe(1);
  });

  it('flushes a session at once when a merged text passes the size limit', () => {
    const { published, batcher } = setup({ maxChars: 10 });
    batcher.push(out('s1', 't1', '12345'));
    batcher.push(msg('s2', 'm1', 'x'));
    expect(published).toHaveLength(0);
    batcher.push(out('s1', 't1', '678901'));
    expect(published.map(describeEvent)).toEqual(['s1:out:t1:12345678901']);
    expect(batcher.pendingSessions).toBe(1);
  });

  it('flushes on dispose, clears the timer, and publishes directly afterwards', () => {
    const { t, published, batcher } = setup();
    batcher.push(msg('s1', 'm1', 'a'));
    batcher.dispose();
    expect(published.map(describeEvent)).toEqual(['s1:agent.message.chunk:a']);
    expect(t.armed).toBe(0);
    batcher.push(msg('s1', 'm1', 'b'));
    expect(published).toHaveLength(2);
  });

  it('works with the real timers', async () => {
    const published: SessionEvent[] = [];
    const batcher = new TransientBatcher((e) => published.push(e), { intervalMs: 10 });
    batcher.push(msg('s1', 'm1', 'a'));
    batcher.push(msg('s1', 'm1', 'b'));
    await new Promise((r) => setTimeout(r, 40));
    expect(published.map(describeEvent)).toEqual(['s1:agent.message.chunk:ab']);
    batcher.dispose();
  });
});
