import type { Session, SessionEvent } from '@ade/contracts';
import { activityFrom, applyEvent, projectSession } from '@ade/session-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const call = vi.fn();
vi.mock('../src/renderer/src/lib/bridge.ts', () => ({ host: { call, on: vi.fn(() => () => undefined) }, pty: { call: vi.fn() } }));

const { useStore, flushEvents, HIDDEN_FLUSH_MS } = await import('../src/renderer/src/lib/store.ts');

const SESSIONS = Array.from({ length: 8 }, (_, i) => `s${i + 1}`);
const T0 = Date.parse('2026-12-01T10:00:00.000Z');

function sessionOf(id: string): Session {
  return { id, workspaceId: 'w1', agentId: 'fake', title: id, state: 'working', createdAt: new Date(T0).toISOString() } as unknown as Session;
}

/** The stored start of a turn for every session, then `n` chunks spread over the sessions with a few stored events between. */
function scenario(n: number, spanMs = 10_000) {
  const seqs = new Map<string, number>();
  const nextSeq = (id: string) => {
    const v = (seqs.get(id) ?? 0) + 1;
    seqs.set(id, v);
    return v;
  };
  const start = SESSIONS.map((id): SessionEvent => ({ sessionId: id, seq: nextSeq(id), ts: new Date(T0).toISOString(), type: 'turn.started', turnId: `t-${id}`, index: 0 }));
  const live: SessionEvent[] = [];
  for (let i = 0; i < n; i++) {
    const id = SESSIONS[i % SESSIONS.length]!;
    const ts = new Date(T0 + Math.floor((i / n) * spanMs)).toISOString();
    const round = Math.floor(i / SESSIONS.length);
    const message = `m-${id}-${Math.floor(round / 20)}`;
    if (round % 40 === 39) {
      live.push({ sessionId: id, seq: nextSeq(id), ts, type: 'agent.message', messageId: message, text: `final ${round}` });
      live.push({ sessionId: id, seq: nextSeq(id), ts, type: 'tool.call', toolCallId: `c-${id}-${round}`, title: 'Read a.ts', kind: 'read', status: 'in_progress', content: [], locations: ['a.ts'] } as SessionEvent);
    } else if (round % 7 === 3) live.push({ sessionId: id, seq: seqs.get(id) ?? 0, ts, type: 'agent.thought.chunk', messageId: `${message}-t`, text: `think ${i} ` });
    else live.push({ sessionId: id, seq: seqs.get(id) ?? 0, ts, type: 'agent.message.chunk', messageId: message, text: `w${i} ` });
  }
  return { start, live };
}

function seed(start: SessionEvent[]) {
  const sessions = Object.fromEntries(SESSIONS.map((id) => [id, sessionOf(id)]));
  const views = Object.fromEntries(SESSIONS.map((id) => [id, projectSession(start.filter((e) => e.sessionId === id))]));
  const activity = Object.fromEntries(SESSIONS.map((id) => [id, activityFrom(start.filter((e) => e.sessionId === id))]));
  useStore.setState({ workspaceId: 'w1', sessions, views, activity, turns: {}, queued: {}, selectedSessionId: null, follow: false, suggestions: [] });
}

/** Folding one event at a time, as the store did before batching. */
function unbatched(start: SessionEvent[], live: SessionEvent[]) {
  return Object.fromEntries(
    SESSIONS.map((id) => {
      const all = [...start, ...live].filter((e) => e.sessionId === id);
      return [id, { view: live.filter((e) => e.sessionId === id).reduce(applyEvent, projectSession(start.filter((e) => e.sessionId === id))), activity: activityFrom(all) }];
    }),
  );
}

let sets = 0;
let unsubscribe: () => void = () => undefined;

beforeEach(() => {
  call.mockReset();
  call.mockResolvedValue({ turns: [], queued: [] });
  flushEvents();
  sets = 0;
  unsubscribe = useStore.subscribe(() => sets++);
});

afterEach(() => {
  unsubscribe();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('store batching (OB-T00)', () => {
  it('folds 1,000 chunk events for 8 sessions in one set per flush, with the same views as folding one at a time', () => {
    const { start, live } = scenario(1000);
    seed(start);
    sets = 0;
    for (const e of live) useStore.getState().onEvent(e);
    expect(sets).toBe(0);
    flushEvents();
    expect(sets).toBe(1);
    const expected = unbatched(start, live);
    const s = useStore.getState();
    for (const id of SESSIONS) {
      expect(s.views[id]).toEqual(expected[id]!.view);
      expect(s.activity[id]).toEqual(expected[id]!.activity);
    }
  });

  it('gives the same views when flushed in many small batches', () => {
    const { start, live } = scenario(600);
    seed(start);
    sets = 0;
    let flushes = 0;
    live.forEach((e, i) => {
      useStore.getState().onEvent(e);
      if (i % 37 === 36) {
        flushEvents();
        flushes++;
      }
    });
    flushEvents();
    flushes++;
    expect(sets).toBeLessThanOrEqual(flushes);
    const expected = unbatched(start, live);
    for (const id of SESSIONS) expect(useStore.getState().views[id]).toEqual(expected[id]!.view);
  });

  it('updates once per animation frame while the window is visible', () => {
    const frames: (() => void)[] = [];
    vi.stubGlobal('document', { visibilityState: 'visible' });
    vi.stubGlobal('requestAnimationFrame', (fn: () => void) => frames.push(fn));
    vi.stubGlobal('cancelAnimationFrame', () => undefined);
    const { start, live } = scenario(200);
    seed(start);
    sets = 0;
    for (const e of live.slice(0, 100)) useStore.getState().onEvent(e);
    expect(frames).toHaveLength(1);
    frames.shift()!();
    expect(sets).toBe(1);
    for (const e of live.slice(100)) useStore.getState().onEvent(e);
    expect(frames).toHaveLength(1);
    frames.shift()!();
    expect(sets).toBe(2);
  });

  it('flushes on a timer when the window is hidden (no animation frames come)', () => {
    vi.useFakeTimers();
    const raf = vi.fn();
    vi.stubGlobal('document', { visibilityState: 'hidden' });
    vi.stubGlobal('requestAnimationFrame', raf);
    const { start, live } = scenario(80);
    seed(start);
    sets = 0;
    for (const e of live) useStore.getState().onEvent(e);
    expect(raf).not.toHaveBeenCalled();
    vi.advanceTimersByTime(HIDDEN_FLUSH_MS - 1);
    expect(sets).toBe(0);
    vi.advanceTimersByTime(1);
    expect(sets).toBe(1);
  });

  it('still flushes when the window is hidden after a frame was asked for', () => {
    vi.useFakeTimers();
    vi.stubGlobal('document', { visibilityState: 'visible' });
    vi.stubGlobal('requestAnimationFrame', () => 1);
    vi.stubGlobal('cancelAnimationFrame', () => undefined);
    const { start, live } = scenario(16);
    seed(start);
    sets = 0;
    for (const e of live) useStore.getState().onEvent(e);
    vi.advanceTimersByTime(HIDDEN_FLUSH_MS);
    expect(sets).toBe(1);
  });

  it('runs the side effects per event, in order, after the fold', () => {
    const { start } = scenario(0);
    seed(start);
    const e: SessionEvent = { sessionId: 's1', seq: 99, ts: new Date(T0).toISOString(), type: 'turn.ended', turnId: 't-s1', stopReason: 'end_turn', usage: null } as SessionEvent;
    useStore.getState().onEvent(e);
    expect(call).not.toHaveBeenCalled();
    flushEvents();
    expect(call).toHaveBeenCalledWith('sessions.brief', { sessionId: 's1' });
    expect(useStore.getState().activity.s1?.outcome?.stopReason).toBe('end_turn');
  });

  it('does not bring back a session dropped before the frame', () => {
    const { start, live } = scenario(16);
    seed(start);
    for (const e of live) useStore.getState().onEvent(e);
    useStore.getState().removeSessions(['s1']);
    flushEvents();
    expect(useStore.getState().views.s1).toBeUndefined();
    expect(useStore.getState().views.s2).toBeDefined();
  });

  it.skipIf(!process.env.ADE_BENCH)('bench: 8 sessions, 40 chunks a second each for 10 s, folded per frame in under 400 ms', () => {
    const { start, live } = scenario(8 * 40 * 10);
    const frameMs = 1000 / 60;
    const run = (perFrame: boolean) => {
      seed(start);
      sets = 0;
      const began = performance.now();
      let frameEnd = T0 + frameMs;
      for (const e of live) {
        if (perFrame && Date.parse(e.ts) >= frameEnd) {
          flushEvents();
          while (Date.parse(e.ts) >= frameEnd) frameEnd += frameMs;
        }
        useStore.getState().onEvent(e);
        if (!perFrame) flushEvents();
      }
      flushEvents();
      return { ms: performance.now() - began, sets };
    };
    const batched = run(true);
    const single = run(false);
    console.log(`[bench] ${live.length} events: per frame ${batched.ms.toFixed(0)} ms in ${batched.sets} store updates; per event ${single.ms.toFixed(0)} ms in ${single.sets}`);
    expect(batched.ms).toBeLessThan(400);
  });
});
