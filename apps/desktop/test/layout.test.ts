import { describe, expect, it } from 'vitest';
import type { Session } from '@ade/contracts';
import { nextPanelId, PANELS, panelSession, panelType, placePanel } from '../src/renderer/src/lib/layout.ts';

const openSet =
  (...ids: string[]) =>
  (id: string) =>
    ids.includes(id);

describe('panel placement', () => {
  it('puts the editor as a tab beside the session when it is open', () => {
    expect(placePanel('editor', openSet('session', 'sessions'))).toEqual({
      id: 'editor',
      component: 'editor',
      title: 'Editor',
      position: { referencePanel: 'session', direction: 'within' },
    });
  });

  it('falls back to another open panel when the session panel is closed', () => {
    expect(placePanel('editor', openSet('inspector', 'terminal')).position).toEqual({
      referencePanel: 'inspector',
      direction: 'left',
    });
    expect(placePanel('session', openSet('terminal')).position).toEqual({
      referencePanel: 'terminal',
      direction: 'above',
    });
  });

  it('fills the empty dock when every panel is closed, instead of naming a missing reference', () => {
    for (const p of PANELS) {
      const opts = placePanel(p.id, openSet());
      expect(opts).not.toHaveProperty('position');
      expect(opts).not.toHaveProperty('initialWidth');
    }
  });

  it('never refers to the panel being added', () => {
    for (const p of PANELS) expect(p.places.every((x) => x.ref !== p.id)).toBe(true);
  });

  it('keeps split sizes only for splits', () => {
    expect(placePanel('sessions', openSet('session'))).toMatchObject({ initialWidth: 280 });
    expect(placePanel('terminal', openSet('session'))).toMatchObject({ initialHeight: 240 });
  });
});

describe('PL-14: several panels of one type', () => {
  it('reads the type of first and later panels, and nothing else', () => {
    expect(panelType('session')).toBe('session');
    expect(panelType('terminal-2')).toBe('terminal');
    expect(panelType('editor-12')).toBe('editor');
    expect(panelType('session-1')).toBeNull();
    expect(panelType('session-x')).toBeNull();
    expect(panelType('board')).toBeNull();
  });

  it('gives a later panel the lowest free number, and the plain id when it is free', () => {
    expect(nextPanelId('session', [])).toBe('session');
    expect(nextPanelId('session', ['session'])).toBe('session-2');
    expect(nextPanelId('session', ['session', 'session-2', 'session-4'])).toBe('session-3');
    expect(nextPanelId('session', ['session-2'])).toBe('session');
  });

  it('shows the pinned session while it exists, else the selected one', () => {
    const a = { id: 'a', title: 'A' } as Session;
    const b = { id: 'b', title: 'B' } as Session;
    const state = { sessions: { a, b }, selectedSessionId: 'a' };
    expect(panelSession(state, undefined)).toBe(a);
    expect(panelSession(state, null)).toBe(a);
    expect(panelSession(state, 'b')).toBe(b);
    expect(panelSession(state, 'gone')).toBe(a);
    expect(panelSession({ sessions: {}, selectedSessionId: null }, 'gone')).toBeNull();
  });
});
