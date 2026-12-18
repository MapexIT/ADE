import type { Session, SessionEvent } from '@ade/contracts';
import { openedSession } from '@ade/session-core';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const call = vi.fn();
vi.mock('../src/renderer/src/lib/bridge.ts', () => ({ host: { call, on: vi.fn(() => () => undefined) }, pty: { call: vi.fn() } }));

const { useStore } = await import('../src/renderer/src/lib/store.ts');

const session = { id: 's1', workspaceId: 'w1', agentId: 'fake', title: 'Session B', state: 'working' } as unknown as Session;
const message = (seq: number, text: string): SessionEvent => ({ sessionId: 's1', seq, ts: '2026-12-01T10:00:00Z', type: 'agent.message', messageId: `m${seq}`, text });
/** What the host answers to `sessions.open` for these stored events. */
const opened = (events: SessionEvent[]) => ({ session, turns: [], queued: [], opened: openedSession(events) });
const texts = () => (useStore.getState().views.s1?.items ?? []).map((i) => ('text' in i ? i.text : i.kind));

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

describe('session loading (partial views)', () => {
  beforeEach(() => {
    call.mockReset();
    useStore.setState({ workspaceId: 'w1', sessions: { s1: session }, views: {}, activity: {}, turns: {}, queued: {}, selectedSessionId: null });
  });

  it('loads the whole history when a live event arrives for a session that was never loaded', async () => {
    const detail = deferred<unknown>();
    call.mockImplementation((method: string) => (method === 'sessions.open' ? detail.promise : Promise.resolve({})));
    // Before the fix this started a view from this one event, and selecting the session never loaded the rest.
    useStore.getState().onEvent(message(5, 'latest'));
    expect(call).toHaveBeenCalledWith('sessions.open', { sessionId: 's1' });
    expect(useStore.getState().views.s1).toBeUndefined();
    detail.resolve(opened([message(1, 'first'), message(2, 'second')]));
    await vi.waitFor(() => expect(useStore.getState().views.s1).toBeDefined());
    expect(texts()).toEqual(['first', 'second', 'latest']);
    // Selecting it now finds a full view and does not load again.
    call.mockClear();
    useStore.getState().selectSession('s1');
    expect(call).not.toHaveBeenCalledWith('sessions.open', expect.anything());
  });

  it('keeps events that arrive while a load is in flight, without applying one twice', async () => {
    const detail = deferred<unknown>();
    call.mockImplementation(() => detail.promise);
    const loading = useStore.getState().loadSession('s1');
    useStore.getState().onEvent(message(2, 'second'));
    useStore.getState().onEvent(message(3, 'third'));
    detail.resolve(opened([message(1, 'first'), message(2, 'second')]));
    await loading;
    expect(texts()).toEqual(['first', 'second', 'third']);
    expect(useStore.getState().activity.s1?.counts.messages).toBe(3);
  });

  it('does not add streamed chunks a second time to a message the load already holds whole', async () => {
    const detail = deferred<unknown>();
    call.mockImplementation(() => detail.promise);
    const loading = useStore.getState().loadSession('s1');
    // The chunks arrive while the load runs; the host stored the whole message before it answered.
    const chunk = (text: string): SessionEvent => ({ sessionId: 's1', seq: 1, ts: '', type: 'agent.message.chunk', messageId: 'm2', text });
    useStore.getState().onEvent(chunk('Hello '));
    useStore.getState().onEvent(chunk('world'));
    const thought: SessionEvent = { sessionId: 's1', seq: 1, ts: '', type: 'agent.thought.chunk', messageId: 'm3', text: 'still thinking' };
    useStore.getState().onEvent(thought);
    detail.resolve(opened([message(1, 'first'), message(2, 'Hello world')]));
    await loading;
    expect(texts()).toEqual(['first', 'Hello world', 'still thinking']);
    expect(useStore.getState().views.s1?.items[1]).toMatchObject({ streaming: false });
  });

  it('shares one load between callers', async () => {
    call.mockResolvedValue(opened([message(1, 'first')]));
    await Promise.all([useStore.getState().loadSession('s1'), useStore.getState().loadSession('s1')]);
    expect(call.mock.calls.filter(([m]) => m === 'sessions.open')).toHaveLength(1);
  });
});

describe('ST-03 attachments after a send', () => {
  it('removes only the attachments that were sent; one added while the message was on its way stays', () => {
    useStore.setState({ attachments: {} });
    const a = { type: 'resource' as const, uri: 'file:///a.ts', name: 'a.ts', text: 'a', mimeType: null };
    const b = { type: 'resource' as const, uri: 'file:///b.ts', name: 'b.ts', text: 'b', mimeType: null };
    useStore.getState().attach('s1', a);
    const sent = useStore.getState().attachments.s1!;
    useStore.getState().attach('s1', b);
    expect(useStore.getState().takeAttachments('s1', sent)).toEqual([a]);
    expect(useStore.getState().attachments.s1).toEqual([b]);
    expect(useStore.getState().takeAttachments('s1')).toEqual([b]);
    expect(useStore.getState().attachments.s1).toEqual([]);
  });
});
