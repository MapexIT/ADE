import type { SentinelActivityType, SentinelChangeType, SentinelItem, SentinelKind, SentinelListInput, SentinelWatch } from '@ade/contracts';
import { create } from 'zustand';
import { host } from './bridge.ts';

/**
 * CO-17 Sentinel: the watched items and where the picker stands, kept here so leaving the page loses neither. The words
 * and filters are pure and unit tested.
 */

/** The way down the picker: platform, kind, repository or project, then the item. */
export interface SentinelPath {
  source: 'github' | 'shortcut' | null;
  kind: 'issue' | 'pull' | 'project' | null;
  place: { id: string; name: string } | null;
}
export const START: SentinelPath = { source: null, kind: null, place: null };

interface SentinelStore {
  watches: SentinelWatch[] | null;
  /** Pull requests opened from a Sentinel session. */
  pulls: string[];
  path: SentinelPath;
  go(path: SentinelPath): void;
  load(): Promise<void>;
}

export const useSentinel = create<SentinelStore>((set) => ({
  watches: null,
  pulls: [],
  path: START,
  go: (path) => set({ path }),
  async load() {
    const { watches, pulls } = await host.call('sentinel.view', {});
    set({ watches, pulls });
  },
}));

/** Keeps the watched items up to date; used by the top bar, so it runs while the app does. */
export function followSentinel(): () => void {
  void useSentinel.getState().load().catch(() => undefined);
  return host.on('sentinel.changed', ({ watches, pulls }) => useSentinel.setState({ watches, pulls }));
}

/** Items that need the user: something waits for them, or the item cannot be read or worked on. */
export const sentinelAttention = (watches: readonly Pick<SentinelWatch, 'held' | 'problem' | 'stopping'>[] | null) => (watches ?? []).filter((w) => w.held.length || w.problem || w.stopping?.waits).length;

const sameUrl = (a: string, b: string) => a.replace(/\/+$/, '').toLowerCase() === b.replace(/\/+$/, '').toLowerCase();
/** The Sentinel is on this pull request, or one of its sessions opened it: it is merged on GitHub only, so ADE's merge buttons lead there. Pure. */
export const onSentinel = (s: Pick<SentinelStore, 'watches' | 'pulls'>, url: string) => !!s.watches?.some((w) => sameUrl(w.url, url)) || s.pulls.some((p) => sameUrl(p, url));
export const useOnSentinel = (url: string) => useSentinel((s) => onSentinel(s, url));

/** A pull request that can still be merged. Pure. */
export const isOpenPull = (w: Pick<SentinelWatch, 'kind' | 'state'>) => w.kind === 'pull' && /^open\b/i.test(w.state);

/** The next question the picker asks. Pure. */
export function stepOf(path: SentinelPath): 'source' | 'kind' | 'place' | 'item' {
  if (!path.source) return 'source';
  if (path.source === 'shortcut') return 'item';
  if (!path.kind) return 'kind';
  return path.place ? 'item' : 'place';
}

export const listInput = (path: SentinelPath): SentinelListInput | null => {
  if (path.source === 'shortcut') return { from: 'shortcut' };
  if (!path.kind || !path.place) return null;
  return path.kind === 'project' ? { from: 'project', projectId: path.place.id } : { from: 'repo', repo: path.place.id, kind: path.kind };
};

const KINDS = { issue: 'Issues', pull: 'Pull requests', project: 'Project items' } as const;

/** The trail above the list: every step taken, each with the place it goes back to. Pure. */
export function trailOf(path: SentinelPath): { label: string; path: SentinelPath }[] {
  return [
    ...(path.source ? [{ label: path.source === 'github' ? 'GitHub' : 'Shortcut', path: { ...START, source: path.source } }] : []),
    ...(path.kind ? [{ label: KINDS[path.kind], path: { ...path, place: null } }] : []),
    ...(path.place ? [{ label: path.place.name, path }] : []),
  ];
}

/** Rows whose words all appear in one of the texts. Pure. */
export function matching<T>(rows: readonly T[], query: string, textOf: (row: T) => string): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return rows.filter((r) => {
    const text = textOf(r).toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

export const KIND_WORDS: Record<SentinelKind, string> = { issue: 'Issue', pull: 'Pull request', draft: 'Project draft', story: 'Story' };
export const CHANGE_WORDS: Record<SentinelChangeType, string> = { comment: 'Comment', review: 'Review', edited: 'Edited', 'ci-failed': 'CI failed', conflict: 'Merge conflict', state: 'State' };
export const siteOf = (item: Pick<SentinelItem, 'source'>) => (item.source === 'github' ? 'GitHub' : 'Shortcut');

export const ACTIVITY_TYPES: readonly { type: SentinelActivityType; label: string }[] = [
  { type: 'watch', label: 'Watching' },
  { type: 'change', label: 'News' },
  { type: 'held', label: 'Waiting for you' },
  { type: 'session', label: 'Sessions' },
  { type: 'comment', label: 'Comments' },
  { type: 'push', label: 'Pull request changes' },
  { type: 'problem', label: 'Problems' },
];

/** What the item's session is doing, in words. Pure. */
export function sessionLine(w: Pick<SentinelWatch, 'session' | 'stopping'>): string {
  const s = w.session;
  if (w.stopping?.waits === 'changes') return 'The session has finished. Its changes are not on the pull request or in your checkout yet: look at them, then end the session.';
  if (w.stopping?.waits === 'interrupted') return 'The session was interrupted before it finished. Open it to go on, or end it.';
  if (w.stopping) return 'Not watched any more. The CLI finishes its task, then the session ends.';
  if (!s) return 'No session yet: nothing has happened since you started watching.';
  if (!s.live) return 'The last session has ended. News starts a new one.';
  if (s.state === 'waiting-on-user') return 'The session waits for your answer.';
  if (s.state === 'queued') return 'The session waits for a free slot.';
  if (s.state === 'working' || s.state === 'starting') return 'The session is working on it.';
  if (s.state === 'interrupted') return 'The session was interrupted. News or a message continues it.';
  return 'The session has finished and waits for news.';
}

/** Why the work cannot be pushed to the pull request now, or null. Pure. */
export function pushBlocked(w: Pick<SentinelWatch, 'kind' | 'pull' | 'session'>): string | null {
  if (w.kind !== 'pull' || !w.pull || !w.session?.live) return 'No open session has changes for this pull request.';
  if (w.pull.fork) return 'This pull request comes from a fork, so ADE does not push to it.';
  if (['working', 'starting', 'queued', 'waiting-on-user'].includes(w.session.state)) return 'Wait for the agent to finish first.';
  return null;
}
