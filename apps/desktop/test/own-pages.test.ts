import { parseSetting, OWN_PAGES_SETTING } from '@ade/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/renderer/src/lib/bridge.ts', () => ({ host: { call: () => new Promise(() => undefined), on: () => () => undefined }, main: async () => ({}), pty: { call: async () => ({}), on: () => () => undefined } }));

const { useStore } = await import('../src/renderer/src/lib/store.ts');
const { layoutKeys, selectInDock } = await import('../src/renderer/src/lib/session-tabs-wire.ts');
const { dockById, forgetDock, NO_TABS, selected, sessionsDock, showsSession, tabSession } = await import('../src/renderer/src/lib/session-tabs.ts');
const { nextPanelId, panelType } = await import('../src/renderer/src/lib/layout.ts');
const { pageLetter, pageNameProblem } = await import('../src/renderer/src/lib/own-page-names.ts');

const pages = [{ id: 'p1', name: 'Research' }, { id: 'p2', name: 'Évi két' }];

describe('PL-19: names of the user’s own pages', () => {
  it('refuses an empty name, one that is taken, and the names of ADE’s pages, whatever the case or the spaces', () => {
    expect(pageNameProblem('  ', pages)).toMatch(/name/);
    expect(pageNameProblem('x'.repeat(41), pages)).toMatch(/40/);
    expect(pageNameProblem(' research ', pages)).toMatch(/already have/);
    expect(pageNameProblem('évi   KÉT', pages)).toMatch(/already have/);
    expect(pageNameProblem('sessions', pages)).toMatch(/ADE's own/);
    expect(pageNameProblem('pull  requests', pages)).toMatch(/ADE's own/);
    expect(pageNameProblem('Research 2', pages)).toBeNull();
  });
  it('lets a page keep its own name', () => {
    expect(pageNameProblem('RESEARCH', pages, 'p1')).toBeNull();
    expect(pageNameProblem('Research', pages, 'p2')).toMatch(/already have/);
  });
  it('has a letter for every name', () => {
    expect(pageLetter(' évi')).toBe('É');
    expect(pageLetter('')).toBe('?');
  });
  it('is checked again where it is saved', () => {
    expect(parseSetting(OWN_PAGES_SETTING, pages)).toEqual({ ok: true, value: pages });
    expect(parseSetting(OWN_PAGES_SETTING, [...pages, { id: 'p3', name: 'RESEARCH ' }])).toMatchObject({ ok: false, message: 'Two pages cannot have the same name.' });
    expect(parseSetting(OWN_PAGES_SETTING, [{ id: '../x', name: 'A' }]).ok).toBe(false);
  });
});

describe('PL-19: panels of the user’s own pages', () => {
  it('gives each page ids and settings of its own, and leaves those of Sessions as they were', () => {
    const dock = dockById('p1');
    expect(nextPanelId('session', [], dock.prefix)).toBe('p1_session');
    expect(nextPanelId('session', ['p1_session'], dock.prefix)).toBe('p1_session-2');
    expect(panelType('p1_session-2')).toBe('session');
    expect(panelType('p1_nothing')).toBeNull();
    expect(sessionsDock.prefix).toBe('');
    expect(layoutKeys('sessions').layout).toBe('layout.sessions.v1');
    expect(new Set([...Object.values(layoutKeys('p1')), ...Object.values(layoutKeys('p2'))]).size).toBe(6);
  });
});

describe('PL-19: each page keeps its own sessions', () => {
  const session = (id: string) => ({ id, workspaceId: 'w' }) as never;
  const shows = (dock: typeof sessionsDock, tab: string) => tabSession(dock.tabs.getState(), tab, 'w');
  const own = () => dockById('p1');

  beforeEach(() => {
    forgetDock('p1');
    useStore.setState({ workspaceId: 'w', tab: 'sessions', page: null, sessions: { a: session('a'), b: session('b'), c: session('c') }, selectedSessionId: null } as never);
    sessionsDock.tabs.setState({ ...NO_TABS, ids: ['session'], current: 'session' });
    sessionsDock.lists.setState(NO_TABS);
    selectInDock('a');
    sessionsDock.tabs.setState((t) => selected(t, 'w', 'a'));
    own().tabs.setState({ ids: ['p1_session'], current: 'p1_session', own: { p1_session: { w: 'b' } } });
  });

  it('selects what the page showed when it comes to the front, and back', () => {
    useStore.getState().openPage('p1');
    expect(useStore.getState()).toMatchObject({ tab: 'sessions', page: 'p1', selectedSessionId: 'b' });
    selectInDock('c');
    useStore.getState().setTab('sessions');
    expect(useStore.getState()).toMatchObject({ page: null, selectedSessionId: 'a' });
    expect(shows(sessionsDock, 'session')).toBe('a');
  });

  it('leaves Sessions alone when another page comes in between', () => {
    useStore.getState().openPage('p1');
    useStore.getState().setTab('git');
    expect(useStore.getState().selectedSessionId).toBe('b');
    expect(shows(sessionsDock, 'session')).toBe('a');
    useStore.getState().setTab('sessions');
    expect(useStore.getState().selectedSessionId).toBe('a');
  });

  it('opens a session asked for elsewhere in Sessions', () => {
    useStore.getState().openPage('p1');
    useStore.getState().selectSession('c');
    useStore.getState().set({ tab: 'sessions' });
    expect(useStore.getState()).toMatchObject({ page: null, selectedSessionId: 'c' });
    expect(shows(sessionsDock, 'session')).toBe('c');
    useStore.getState().openPage('p1');
    useStore.getState().setTab('git');
    useStore.getState().set({ tab: 'sessions', selectedSessionId: 'c' });
    expect(shows(sessionsDock, 'session')).toBe('c');
  });

  it('keeps what a page showed when a session is opened in Sessions from there', () => {
    const follow = useStore.subscribe((now) => now.page === 'p1' && own().tabs.setState((t) => selected(t, now.workspaceId, now.selectedSessionId)));
    useStore.getState().openPage('p1');
    useStore.getState().selectSession('c');
    useStore.getState().setTab('sessions');
    follow();
    expect(shows(sessionsDock, 'session')).toBe('c');
    expect(shows(own(), 'p1_session')).toBe('b');
  });

  it('shows its own session again after a switch to another repository and back', () => {
    useStore.getState().openPage('p1');
    useStore.setState({ workspaceId: 'x', sessions: {}, selectedSessionId: null } as never);
    useStore.setState({ workspaceId: 'w', sessions: { a: session('a'), b: session('b') }, selectedSessionId: 'a' } as never);
    expect(useStore.getState().selectedSessionId).toBe('b');
    expect(shows(own(), 'p1_session')).toBe('b');
  });

  it('takes the selection on a page that has no session panel, and says that it does not show it', () => {
    own().tabs.setState(NO_TABS);
    useStore.getState().openPage('p1');
    expect(useStore.getState().selectedSessionId).toBe('a');
    expect(showsSession(useStore.getState())).toBe(false);
    useStore.getState().setTab('sessions');
    expect(showsSession(useStore.getState())).toBe(true);
  });

  it('does not bring back a session that is gone', () => {
    useStore.getState().removeSessions(['b']);
    useStore.getState().openPage('p1');
    expect(useStore.getState().selectedSessionId).toBe('a');
  });
});
