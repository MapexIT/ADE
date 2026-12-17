import type { SessionEvent } from '@ade/contracts';
import { describe, expect, it } from 'vitest';
import { applyEvent, fillItems, isElided, keysToFill, LIGHT_TEXT, openedSession, outlineItems, projectSession, WHOLE_ITEMS } from '../src/index.ts';

const big = 'x'.repeat(LIGHT_TEXT + 1);
// A file read or a command's output is usually several kilobytes.
const heavy = 'x'.repeat(4000);
let seq = 0;
const ev = (e: Record<string, unknown>) => ({ sessionId: 's', seq: seq++, ts: '2026-12-17T10:00:00Z', ...e }) as SessionEvent;

/** `n` finished tool calls with a large result each, in one turn, and a reply at the end. */
function conversation(n: number): SessionEvent[] {
  seq = 0;
  const out: SessionEvent[] = [ev({ type: 'user.message', content: [{ type: 'text', text: 'Fix it' }, { type: 'resource', uri: 'file:///a', name: 'a.ts', text: big, mimeType: null }] }), ev({ type: 'turn.started', turnId: 't1', index: 0 })];
  for (let i = 0; i < n; i++) {
    out.push(ev({ type: 'tool.call', toolCallId: `c${i}`, title: `Read f${i}.ts`, kind: 'read', status: 'completed', content: [{ type: 'text', text: heavy }], locations: [`f${i}.ts`] }));
  }
  out.push(ev({ type: 'agent.thought', messageId: 'th', text: big }), ev({ type: 'agent.message', messageId: 'm', text: big }), ev({ type: 'turn.ended', turnId: 't1', stopReason: 'end_turn', usage: null }));
  return out;
}

describe('WA-01 a conversation opened at its end', () => {
  it('keeps every item and the newest ones whole, and leaves out only what weighs', () => {
    const events = conversation(1000);
    const full = projectSession(events);
    const { view, stored } = openedSession(events);
    expect(view.items.map((i) => i.key)).toEqual(full.items.map((i) => i.key));
    expect(view.items.slice(-WHOLE_ITEMS)).toEqual(full.items.slice(-WHOLE_ITEMS));
    const older = view.items.slice(0, -WHOLE_ITEMS);
    expect(older.filter((i) => i.kind === 'tool-call').every(isElided)).toBe(true);
    // What was said stays whole; an attachment keeps its name.
    expect(older[0]).toMatchObject({ kind: 'user', content: [{ type: 'text', text: 'Fix it' }, { type: 'resource', name: 'a.ts', text: '' }] });
    expect(JSON.stringify(view).length).toBeLessThan(JSON.stringify(full).length / 5);
    expect(stored).toContain('agent.message\u0000m');
  });

  it('fills the items it is given, and leaves an item that changed meanwhile alone', () => {
    const events = conversation(200);
    const full = projectSession(events).items;
    const items = outlineItems(full);
    const keys = keysToFill(items, 0, 5, 40);
    expect(keys.length).toBeGreaterThan(5);
    const filled = fillItems(items, full.filter((i) => keys.includes(i.key)));
    for (const k of keys) expect(filled.find((i) => i.key === k)).toEqual(full.find((i) => i.key === k));
    expect(fillItems(filled, [])).toBe(filled);
    // Nothing near the end is missing, so nothing is asked for there.
    expect(keysToFill(items, items.length - 10, items.length - 1, 40)).toEqual([]);
  });

  it('an update with new content makes an older item whole again; one without keeps it waiting', () => {
    const events = conversation(200);
    const view = openedSession(events).view;
    const withContent = applyEvent(view, ev({ type: 'tool.update', toolCallId: 'c0', content: [{ type: 'text', text: 'new' }] }));
    expect(withContent.items.find((i) => i.key === 'tool:c0')).toMatchObject({ content: [{ type: 'text', text: 'new' }] });
    expect(isElided(withContent.items.find((i) => i.key === 'tool:c0'))).toBe(false);
    const titleOnly = applyEvent(view, ev({ type: 'tool.update', toolCallId: 'c1', title: 'Renamed' }));
    expect(titleOnly.items.find((i) => i.key === 'tool:c1')).toMatchObject({ title: 'Renamed', elided: true });
  });

  it('leaves a short conversation, and anything still running, as it is', () => {
    const events = conversation(20);
    expect(openedSession(events).view.items).toEqual(projectSession(events).items);
    seq = 0;
    const running = [ev({ type: 'turn.started', turnId: 't', index: 0 }), ev({ type: 'tool.call', toolCallId: 'r', title: 'Run', kind: 'execute', status: 'in_progress', content: [{ type: 'text', text: big }], locations: [] }), ...conversation(200).slice(2)];
    expect(isElided(outlineItems(projectSession(running).items).find((i) => i.key === 'tool:r'))).toBe(false);
  });
});
