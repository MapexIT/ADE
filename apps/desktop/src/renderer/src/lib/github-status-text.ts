import type { GitHubWatchStatus } from '@ade/contracts';

const CLI_WORDS: Record<GitHubWatchStatus['cli'], string> = { checking: 'Checking…', ready: 'Ready', 'needs-sign-in': 'Needs sign-in', 'not-installed': 'Not installed' };

/**
 * The words for the GitHub CLI row in Coding CLIs: its state, whether ADE uses it for pull request notifications,
 * and how the last check went. Pure.
 */
export function gitHubStatusText(s: GitHubWatchStatus, locale = 'en-GB'): { state: string; inUse: boolean; detail: string; check: string } {
  const detail =
    s.cli === 'checking'
      ? 'Checking whether gh is signed in.'
      : s.via === 'gh'
      ? 'In use: review requests and reviews of your pull requests are checked with your own gh login.'
      : s.via === 'gh-token'
        ? 'In use with the GitHub token stored in Settings, because gh is not signed in. Run gh auth login in a terminal to use your own login.'
        : s.via === 'token'
          ? 'Not in use: pull requests are checked through the GitHub REST API with the token stored in Settings.'
          : s.cli === 'not-installed'
            ? 'Install the GitHub CLI and run gh auth login, or store a GitHub token in Settings, to be told about pull requests.'
            : 'Run gh auth login in a terminal, or store a GitHub token in Settings, to be told about pull requests.';
  const time = s.checkedAt ? new Date(s.checkedAt).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' }) : null;
  const check = !time
    ? s.via === 'none'
      ? 'Not checked yet.'
      : 'Checking pull requests now.'
    : s.via === 'none'
      ? `Checked at ${time}: nothing to check with.`
      : s.ok
        ? `Checked at ${time}: ${s.found === 1 ? '1 pull request needs you' : `${s.found} pull requests need you`}.`
        : `Checked at ${time}: GitHub could not be reached or refused; the last list is kept.`;
  return { state: CLI_WORDS[s.cli], inUse: s.via === 'gh' || s.via === 'gh-token', detail, check };
}
