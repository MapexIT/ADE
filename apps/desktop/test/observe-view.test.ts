import { describe, expect, it } from 'vitest';
import { DEFAULT_OBSERVE_VIEW, OBSERVE_VIEWS, observeStorage, observeViewKey, parseObserveView, parseStreamOpen, serialiseStreamOpen, streamOpenKey } from '../src/renderer/src/lib/observe-view.ts';

describe('Observe view choice (OB-T00)', () => {
  it('opens on the board, then Agents and Teams', () => {
    expect(DEFAULT_OBSERVE_VIEW).toBe('board');
    expect(OBSERVE_VIEWS.map((v) => v.label)).toEqual(['Board', 'Agents', 'Teams']);
  });

  it('reads a stored view and falls back to the board for anything else', () => {
    expect(parseObserveView('agents')).toBe('agents');
    expect(parseObserveView('teams')).toBe('teams');
    expect(parseObserveView('board')).toBe('board');
    for (const raw of [null, undefined, '', 'Agents', '{"view":"teams"}']) expect(parseObserveView(raw)).toBe('board');
  });

  it('keeps the Stream column per workspace, closed unless stored open', () => {
    expect(parseStreamOpen(serialiseStreamOpen(true))).toBe(true);
    expect(serialiseStreamOpen(false)).toBeNull();
    expect(parseStreamOpen(null)).toBe(false);
    expect(parseStreamOpen('yes')).toBe(false);
    expect(observeViewKey('w1')).not.toBe(observeViewKey('w2'));
    expect(streamOpenKey('w1')).not.toBe(observeViewKey('w1'));
  });

  it('reads nothing and never throws without renderer storage', () => {
    expect(observeStorage.read(observeViewKey('w1'))).toBeNull();
    expect(() => observeStorage.write(observeViewKey('w1'), 'teams')).not.toThrow();
  });
});
