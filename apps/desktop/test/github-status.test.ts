import { describe, expect, it } from 'vitest';
import type { GitHubWatchStatus } from '@ade/contracts';
import { gitHubStatusText } from '../src/renderer/src/lib/github-status-text.ts';

const st = (over: Partial<GitHubWatchStatus>): GitHubWatchStatus => ({ cli: 'ready', via: 'gh', checkedAt: '2026-12-03T09:05:00', ok: true, found: 0, seq: 1, ...over });

describe('GitHub CLI row in Coding CLIs (AP-07)', () => {
  it('says gh is ready and in use, and how the last check went', () => {
    const t = gitHubStatusText(st({ found: 1 }));
    expect(t).toMatchObject({ state: 'Ready', inUse: true });
    expect(t.detail).toContain('your own gh login');
    expect(t.check).toBe('Checked at 09:05: 1 pull request needs you.');
    expect(gitHubStatusText(st({ found: 3 })).check).toContain('3 pull requests need you');
  });

  it('says when gh runs with the stored token, or is not used at all', () => {
    expect(gitHubStatusText(st({ cli: 'needs-sign-in', via: 'gh-token' }))).toMatchObject({ state: 'Needs sign-in', inUse: true });
    const rest = gitHubStatusText(st({ cli: 'not-installed', via: 'token' }));
    expect(rest).toMatchObject({ state: 'Not installed', inUse: false });
    expect(rest.detail).toContain('REST API');
    expect(gitHubStatusText(st({ cli: 'needs-sign-in', via: 'none' })).detail).toContain('gh auth login');
  });

  it('says when nothing was checked yet or GitHub could not be reached', () => {
    expect(gitHubStatusText(st({ checkedAt: null, via: 'none' })).check).toBe('Not checked yet.');
    // Signed in and the first round still reading workspaces.
    expect(gitHubStatusText(st({ checkedAt: null })).check).toBe('Checking pull requests now.');
    expect(gitHubStatusText(st({ cli: 'checking', via: 'none', checkedAt: null }))).toMatchObject({ state: 'Checking…', inUse: false, detail: 'Checking whether gh is signed in.' });
    expect(gitHubStatusText(st({ ok: false })).check).toContain('could not be reached');
  });
});
