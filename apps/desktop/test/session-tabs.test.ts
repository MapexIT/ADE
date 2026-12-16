import { describe, expect, it } from 'vitest';
import { activated, ANY_WORKSPACE, NO_TABS, opened, otherTabSessions, selected, tabsFrom, tabSession } from '../src/renderer/src/lib/session-tabs.ts';

const two = () => selected(activated(opened(opened(NO_TABS, ['session'], null, 'w', 'a'), ['session', 'session-2'], null, 'w', 'a'), 'session-2'), 'w', 'b');

describe('PL-14: independent session tabs', () => {
  it('starts a new tab on the selected session, and changes only the current one after that', () => {
    const t = two();
    expect(tabSession(t, 'session', 'w')).toBe('a');
    expect(tabSession(t, 'session-2', 'w')).toBe('b');
    const back = selected(activated(t, 'session'), 'w', 'c');
    expect(tabSession(back, 'session', 'w')).toBe('c');
    expect(tabSession(back, 'session-2', 'w')).toBe('b');
    expect(otherTabSessions(back, 'w')).toEqual(['b']);
  });

  it('lets two tabs show the same session', () => {
    const t = selected(two(), 'w', 'a');
    expect(tabSession(t, 'session', 'w')).toBe('a');
    expect(tabSession(t, 'session-2', 'w')).toBe('a');
  });

  it('makes the active or else the first tab current when the current one closes, and forgets the closed one', () => {
    const t = opened(two(), ['session'], null, 'w', 'b');
    expect(t.current).toBe('session');
    expect(tabSession(t, 'session', 'w')).toBe('a');
    expect(t.own['session-2']).toBeUndefined();
    expect(opened(two(), [], null, 'w', 'b').current).toBeNull();
    expect(opened({ ...two(), ids: ['session', 'session-2', 'session-3'], current: 'gone' }, ['session', 'session-2'], 'session-2', 'w', 'b').current).toBe('session-2');
  });

  it('keeps a session per workspace', () => {
    const t = selected(two(), 'other', 'x');
    expect(tabSession(t, 'session-2', 'w')).toBe('b');
    expect(tabSession(t, 'session-2', 'other')).toBe('x');
    expect(tabSession(t, 'session', 'other')).toBeNull();
    expect(tabSession(t, 'session', null)).toBeNull();
  });

  it('shows what an earlier version pinned until the tab is given something in that workspace', () => {
    const t = { ids: ['session', 'session-2'], current: 'session-2', own: { 'session-2': { [ANY_WORKSPACE]: 'p' } } };
    expect(tabSession(t, 'session-2', 'w')).toBe('p');
    expect(tabSession(selected(t, 'w', null), 'session-2', 'w')).toBeNull();
  });

  it('ignores an unknown tab and a selection with no tab open', () => {
    const t = two();
    expect(activated(t, 'session-9')).toBe(t);
    expect(activated(t, 'session-2')).toBe(t);
    expect(selected(t, 'w', 'b')).toBe(t);
    expect(selected(NO_TABS, 'w', 'a')).toBe(NO_TABS);
  });

  it('reads back what it saved and nothing else', () => {
    const { current, own } = two();
    expect(tabsFrom(JSON.parse(JSON.stringify({ current, own })))).toEqual({ current, own });
    for (const bad of [null, undefined, 3, 'x', { own: [1], current: 4 }, { own: { session: null } }]) expect(tabsFrom(bad)).toEqual({ current: null, own: {} });
    expect(tabsFrom({ own: { session: { w: 4, x: 'a' } } }).own).toEqual({ session: { x: 'a' } });
  });
});
