import type { GitHubWatchStatus } from '@ade/contracts';
import { create } from 'zustand';
import { host } from './bridge.ts';

export { gitHubStatusText } from './github-status-text.ts';

/** AP-07: the GitHub CLI state and what the pull request check uses, as the host last reported it. */
export const useGitHubStatus = create<{ status: GitHubWatchStatus | null; load: (recheck?: boolean) => Promise<void> }>((set) => ({
  status: null,
  load: async (recheck = false) => {
    const status = await host.call('github.watchStatus', { recheck }).catch(() => null);
    // A late answer must not replace a newer report that arrived while it was on its way.
    if (status) set((s) => (s.status && s.status.seq > status.seq ? s : { status }));
  },
}));

/** Follows the host's status after each round. Returns the unsubscribe. */
export function followGitHubStatus(): () => void {
  void useGitHubStatus.getState().load();
  return host.on('github.watchStatus', (status) => useGitHubStatus.setState((s) => (s.status && s.status.seq > status.seq ? s : { status })));
}
