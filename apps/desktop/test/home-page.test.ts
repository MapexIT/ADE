import { describe, expect, it } from 'vitest';
import { HOME_PAGE_SETTING, parseSetting } from '@ade/contracts';
import { homeKey, homeTarget } from '../src/renderer/src/lib/home-target.ts';

describe('PL-20: the home page', () => {
  const tabs = ['sessions', 'plan', 'observe'];
  it('opens an ADE page by tab, a page of your own by id, and Sessions otherwise', () => {
    expect(homeTarget('observe', tabs, ['pab12'])).toEqual({ tab: 'observe' });
    expect(homeTarget('plan', tabs, ['pab12'])).toEqual({ tab: 'plan' });
    expect(homeTarget('pab12', tabs, ['pab12'])).toEqual({ page: 'pab12' });
    // Deleted, unset or anything else: Sessions.
    expect(homeTarget('pdead', tabs, ['pab12'])).toEqual({ tab: 'sessions' });
    expect(homeTarget(null, tabs, [])).toEqual({ tab: 'sessions' });
    expect(homeTarget(42, tabs, [])).toEqual({ tab: 'sessions' });
    expect(homeKey({ page: 'pab12' })).toBe('pab12');
    expect(homeKey({ tab: 'observe' })).toBe('observe');
  });
  it('stores only a page name or id', () => {
    expect(parseSetting(HOME_PAGE_SETTING, 'pull-requests').ok).toBe(true);
    expect(parseSetting(HOME_PAGE_SETTING, 'p0a1b2c3d4e5f').ok).toBe(true);
    expect(parseSetting(HOME_PAGE_SETTING, '../x').ok).toBe(false);
    expect(parseSetting(HOME_PAGE_SETTING, 3).ok).toBe(false);
  });
});
