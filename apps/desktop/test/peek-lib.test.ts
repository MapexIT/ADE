import { describe, expect, it } from 'vitest';
import {
  changesLine,
  chipPlacement,
  contextSession,
  initialPeek,
  isPeekShortcut,
  outcomeText,
  panelWidth,
  parsePinned,
  peekOrder,
  peekReducer,
  peekTarget,
  serialisePinned,
  sinceText,
  tail,
  targetOf,
  type ElementLike,
  type PeekState,
} from '../src/renderer/src/lib/peek.ts';

const open = (id = 's1'): PeekState => peekReducer(initialPeek(), { type: 'open', sessionId: id });
const pinned = (id = 's1'): PeekState => peekReducer(open(id), { type: 'pin' });

describe('PL-09 peekReducer', () => {
  it('opens on a session and remembers it', () => {
    expect(open('s1')).toMatchObject({ open: true, sessionId: 's1', lastSessionId: 's1', pinned: false });
    // Opening another session moves an open peek, and a pinned one stays pinned.
    expect(peekReducer(open('s1'), { type: 'open', sessionId: 's2' })).toMatchObject({ sessionId: 's2', lastSessionId: 's2' });
    expect(peekReducer(pinned('s1'), { type: 'open', sessionId: 's2' })).toMatchObject({ sessionId: 's2', pinned: true });
  });

  it('follows focus only while open and not pinned', () => {
    expect(peekReducer(open('s1'), { type: 'retarget', sessionId: 's2' })).toMatchObject({ sessionId: 's2', lastSessionId: 's2' });
    const p = pinned('s1');
    expect(peekReducer(p, { type: 'retarget', sessionId: 's2' })).toBe(p);
    const closed = initialPeek();
    expect(peekReducer(closed, { type: 'retarget', sessionId: 's2' })).toBe(closed);
    const same = open('s1');
    expect(peekReducer(same, { type: 'retarget', sessionId: 's1' })).toBe(same);
  });

  it('closes, unpins, and keeps the last session for the next peek', () => {
    expect(peekReducer(open('s1'), { type: 'close' })).toMatchObject({ open: false, sessionId: null, lastSessionId: 's1' });
    expect(peekReducer(pinned('s1'), { type: 'close' })).toMatchObject({ open: false, pinned: false, lastSessionId: 's1' });
    const closed = initialPeek();
    expect(peekReducer(closed, { type: 'close' })).toBe(closed);
  });

  it('pins only an open peek, and unpins', () => {
    expect(pinned('s1').pinned).toBe(true);
    const closed = initialPeek();
    expect(peekReducer(closed, { type: 'pin' })).toBe(closed);
    expect(peekReducer(pinned('s1'), { type: 'unpin' })).toMatchObject({ pinned: false, open: true, sessionId: 's1' });
    const o = open();
    expect(peekReducer(o, { type: 'unpin' })).toBe(o);
    const p = pinned();
    expect(peekReducer(p, { type: 'pin' })).toBe(p);
  });

  it('closes an unpinned peek on a page switch and keeps a pinned one', () => {
    expect(peekReducer(open('s1'), { type: 'tabChanged', tab: 'review', selectedSessionId: 's9' })).toMatchObject({ open: false });
    const p = pinned('s1');
    expect(peekReducer(p, { type: 'tabChanged', tab: 'review', selectedSessionId: 's1' })).toBe(p);
    expect(peekReducer(p, { type: 'tabChanged', tab: 'sessions', selectedSessionId: 's1' })).toBe(p);
  });

  it('closes an unpinned peek when its session comes on screen', () => {
    expect(peekReducer(open('s1'), { type: 'selectedChanged', tab: 'sessions', selectedSessionId: 's1' })).toMatchObject({ open: false });
    const o = open('s1');
    expect(peekReducer(o, { type: 'selectedChanged', tab: 'sessions', selectedSessionId: 's2' })).toBe(o);
    expect(peekReducer(o, { type: 'selectedChanged', tab: 'review', selectedSessionId: 's1' })).toBe(o);
    const p = pinned('s1');
    expect(peekReducer(p, { type: 'selectedChanged', tab: 'sessions', selectedSessionId: 's1' })).toBe(p);
  });

  it('closes and unpins when the peeked session is deleted, and forgets its draft', () => {
    let s = peekReducer(pinned('s1'), { type: 'draft', sessionId: 's1', text: 'hi' });
    s = peekReducer(s, { type: 'draft', sessionId: 's2', text: 'keep' });
    const after = peekReducer(s, { type: 'sessionsRemoved', ids: ['s1'] });
    expect(after).toMatchObject({ open: false, pinned: false, sessionId: null, lastSessionId: null, drafts: { s2: 'keep' } });
    expect(peekReducer(open('s1'), { type: 'sessionsRemoved', ids: ['s3'] })).toMatchObject({ open: true, sessionId: 's1' });
  });

  it('restores a pin that still exists on a workspace switch and drops an unknown one', () => {
    expect(peekReducer(open('s1'), { type: 'workspaceChanged', pinnedSessionId: 'w2s', sessionIds: ['w2s'] })).toMatchObject({ open: true, pinned: true, sessionId: 'w2s' });
    expect(peekReducer(pinned('s1'), { type: 'workspaceChanged', pinnedSessionId: 'gone', sessionIds: ['w2s'] })).toMatchObject({ open: false, pinned: false, sessionId: null, lastSessionId: null });
    expect(peekReducer(pinned('s1'), { type: 'workspaceChanged', pinnedSessionId: null, sessionIds: [] })).toMatchObject({ open: false, pinned: false });
  });

  it('keeps drafts per session until sent', () => {
    let s = peekReducer(open(), { type: 'draft', sessionId: 's1', text: 'one' });
    s = peekReducer(s, { type: 'draft', sessionId: 's2', text: 'two' });
    expect(s.drafts).toEqual({ s1: 'one', s2: 'two' });
    s = peekReducer(s, { type: 'sent', sessionId: 's1' });
    expect(s.drafts).toEqual({ s2: 'two' });
    expect(peekReducer(s, { type: 'sent', sessionId: 's1' })).toBe(s);
    expect(peekReducer(s, { type: 'draft', sessionId: 's2', text: '' }).drafts).toEqual({});
  });
});

describe('PL-09 shortcut and targets', () => {
  const key = (over: Partial<KeyboardEvent>) => ({ code: 'Space', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...over }) as KeyboardEvent;
  it('matches Ctrl Shift Space and Meta Shift Space only', () => {
    expect(isPeekShortcut(key({ ctrlKey: true, shiftKey: true }))).toBe(true);
    expect(isPeekShortcut(key({ metaKey: true, shiftKey: true }))).toBe(true);
    expect(isPeekShortcut(key({ ctrlKey: true, shiftKey: true, altKey: true }))).toBe(false);
    expect(isPeekShortcut(key({ ctrlKey: true }))).toBe(false);
    expect(isPeekShortcut(key({ shiftKey: true }))).toBe(false);
    expect(isPeekShortcut(key({ ctrlKey: true, shiftKey: true, code: 'KeyP' }))).toBe(false);
  });

  // A tiny element tree: each node knows its selectors (as attribute names or classes) and its parent.
  class Stub implements ElementLike {
    constructor(
      readonly attrs: Record<string, string>,
      readonly parent: Stub | null = null,
    ) {}
    matches(selector: string): boolean {
      return selector.split(',').some((part) => {
        const p = part.trim();
        if (p.startsWith('.')) return (this.attrs.class ?? '').split(' ').includes(p.slice(1));
        const m = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(p);
        return !!m && m[1]! in this.attrs && (m[2] === undefined || this.attrs[m[1]!] === m[2]);
      });
    }
    closest(selector: string): Stub | null {
      if (this.matches(selector)) return this;
      return this.parent ? this.parent.closest(selector) : null;
    }
    getAttribute(name: string) {
      return this.attrs[name] ?? null;
    }
  }

  it('finds the nearest reference, and none inside dialogs, terminals and editors', () => {
    const page = new Stub({});
    const ref = new Stub(peekTarget('s1'), page);
    const inner = new Stub({ class: 'title' }, ref);
    expect(targetOf(inner)?.sessionId).toBe('s1');
    expect(targetOf(inner)?.element).toBe(ref);
    expect(targetOf(page)).toBeNull();
    expect(targetOf(null)).toBeNull();
    const dialog = new Stub({ role: 'dialog' }, page);
    expect(targetOf(new Stub(peekTarget('s2'), dialog))).toBeNull();
    expect(targetOf(new Stub(peekTarget('s3'), new Stub({ class: 'xterm' }, page)))).toBeNull();
    expect(targetOf(new Stub(peekTarget('s4'), new Stub({ class: 'monaco-editor' }, page)))).toBeNull();
    expect(targetOf(new Stub({ 'data-peek-session': '' }, page))).toBeNull();
  });
});

describe('PL-09 context session', () => {
  const sessions = {
    a: { id: 'a', state: 'ready' as const, createdAt: '2026-12-01T09:00:00Z' },
    b: { id: 'b', state: 'working' as const, createdAt: '2026-12-01T09:01:00Z' },
    c: { id: 'c', state: 'working' as const, createdAt: '2026-12-01T09:02:00Z' },
    d: { id: 'd', state: 'waiting-on-user' as const, createdAt: '2026-12-01T09:03:00Z' },
  };
  const base = { focused: null, last: null, inbox: [], sessions, lastEventAt: { b: 10, c: 20 }, selected: 'a' };

  it('takes the focused, then the last peeked, then the oldest Needs-you item, then the newest working, then the selected', () => {
    expect(contextSession({ ...base, focused: 'a', last: 'b' })).toBe('a');
    expect(contextSession({ ...base, focused: 'gone', last: 'b' })).toBe('b');
    const inbox = [
      { sessionId: 'c', createdAt: '2026-12-01T10:00:00Z' },
      { sessionId: 'd', createdAt: '2026-12-01T09:30:00Z' },
      { sessionId: '', createdAt: '2026-12-01T08:00:00Z' },
    ];
    expect(contextSession({ ...base, last: 'gone', inbox })).toBe('d');
    // `d` is live too (waiting on you) but has no events recorded; `c` has the newest.
    expect(contextSession(base)).toBe('c');
    expect(contextSession({ ...base, sessions: { a: sessions.a } })).toBe('a');
    expect(contextSession({ ...base, sessions: { a: sessions.a, e: { id: 'e', state: 'ready', createdAt: '2026-12-02T00:00:00Z' } }, selected: null })).toBe('e');
  });

  it('is null with no sessions', () => {
    expect(contextSession({ ...base, sessions: {}, focused: 'a', last: 'a', selected: 'a' })).toBeNull();
  });
});

describe('PL-09 title menu order', () => {
  const s = (id: string, state: string, createdAt = '2026-12-01T09:00:00Z') => ({ id, title: id.toUpperCase(), state, createdAt }) as never;
  it('puts a session with a pending request under Needs you and leaves ended sessions out', () => {
    const groups = peekOrder([s('a', 'working'), s('b', 'ready'), s('c', 'landed'), s('d', 'discarded'), s('e', 'interrupted'), s('f', 'working', '2026-12-01T10:00:00Z')], [{ sessionId: 'a' }]);
    expect(groups.map((g) => [g.label, g.sessions.map((x) => x.id)])).toEqual([
      ['Needs you', ['a', 'e']],
      ['Working', ['f']],
      ['Ready for review', ['b']],
    ]);
    expect(groups[0]!.sessions[1]!.state).toBe('Interrupted');
    expect(peekOrder([s('c', 'landed')], [])).toEqual([]);
  });
});

describe('PL-09 tail and changes', () => {
  const n = (k: number) => Array.from({ length: k }, (_, i) => i);
  it('keeps the last 40 items and says when there are earlier ones', () => {
    expect(tail(n(3))).toEqual({ items: [0, 1, 2], earlier: false });
    expect(tail(n(40)).earlier).toBe(false);
    expect(tail(n(40)).items).toHaveLength(40);
    const more = tail(n(45));
    expect(more.earlier).toBe(true);
    expect(more.items[0]).toBe(5);
    expect(more.items).toHaveLength(40);
  });

  const f = (path: string, additions: number, deletions: number, status: 'modified' | 'binary' = 'modified') => ({ path, status, additions, deletions });
  it('says the changes in numbers, binary files counted without lines', () => {
    expect(changesLine([])).toEqual({ line: 'No changes yet', top: [] });
    expect(changesLine([f('a.ts', 3, 1)]).line).toBe('1 file changed · +3 −1');
    const many = changesLine([f('a.ts', 1, 0), f('b.ts', 50, 10), f('c.png', 0, 0, 'binary'), f('d.ts', 5, 5), f('e.ts', 2, 2), f('g.ts', 30, 0), f('h.ts', 0, 1)]);
    expect(many.line).toBe('7 files changed · +88 −18');
    expect(many.top.map((x) => x.path)).toEqual(['b.ts', 'g.ts', 'd.ts', 'e.ts', 'a.ts']);
  });
});

describe('PL-09 chip placement, pin storage and sizes', () => {
  const viewport = { width: 1400, height: 900 };
  it('sits outside the right edge when 96 px are free', () => {
    const p = chipPlacement({ left: 100, top: 200, right: 400, bottom: 244 }, viewport);
    expect(p.inside).toBe(false);
    expect(p.left).toBe(404);
  });
  it('sits inside the top right corner otherwise, and never off screen', () => {
    const p = chipPlacement({ left: 1000, top: 200, right: 1350, bottom: 260 }, viewport);
    expect(p).toMatchObject({ inside: true, top: 204 });
    expect(p.left).toBe(1350 - 84 - 4);
    const edge = chipPlacement({ left: -50, top: -40, right: 20, bottom: -10 }, viewport);
    expect(edge.left).toBeGreaterThanOrEqual(4);
    expect(edge.top).toBeGreaterThanOrEqual(4);
    const bottom = chipPlacement({ left: 100, top: 895, right: 300, bottom: 940 }, viewport);
    expect(bottom.top).toBeLessThanOrEqual(900 - 28 - 4);
  });

  it('reads a stored pin and ignores anything malformed', () => {
    expect(parsePinned(serialisePinned('abc'))).toBe('abc');
    expect(parsePinned(null)).toBeNull();
    expect(parsePinned('')).toBeNull();
    expect(parsePinned('{')).toBeNull();
    expect(parsePinned('"abc"')).toBeNull();
    expect(parsePinned('{"sessionId":42}')).toBeNull();
    expect(parsePinned(`{"sessionId":"${'x'.repeat(201)}"}`)).toBeNull();
  });

  it('sizes the panel for the window', () => {
    expect(panelWidth(1600)).toBe(440);
    expect(panelWidth(900)).toBe(440);
    expect(panelWidth(760)).toBe(440);
    expect(panelWidth(700)).toBe(684);
  });

  it('says how long a turn has run', () => {
    expect(sinceText(0, 12_000)).toBe('12 s');
    expect(sinceText(0, 72_000)).toBe('1 min 12 s');
    expect(sinceText(0, 3_720_000)).toBe('1 h 2 min');
    expect(sinceText(10, 0)).toBe('0 s');
  });

  it('says how the turn ended', () => {
    expect(outcomeText(3, 'end_turn')).toEqual({ text: 'Turn 3 finished', strong: false });
    expect(outcomeText(2, 'cancelled').text).toBe('Turn 2 was cancelled');
    expect(outcomeText(2, 'error')).toEqual({ text: 'Stopped with an error', strong: true });
    expect(outcomeText(1, 'max_tokens').text).toBe('Turn 1 ended: max tokens');
    expect(outcomeText(0, null).text).toBe('No turns yet');
  });
});
