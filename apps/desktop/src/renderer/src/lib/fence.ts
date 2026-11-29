import { useEffect } from 'react';
import { create } from 'zustand';
import { FenceGlob, type FenceView } from '@ade/contracts';
import { host } from './bridge.ts';
import { useStore } from './store.ts';

/**
 * CN-10: each session's fence view from the host (patterns, files outside, overlaps). Refreshed when the session's
 * events move on, at most about once a second, so a streaming turn does not snapshot the worktree on every chunk.
 */
interface FenceStore {
  views: Record<string, FenceView>;
  put(sessionId: string, view: FenceView): void;
}

export const useFences = create<FenceStore>((set) => ({
  views: {},
  put: (sessionId, view) => set((s) => ({ views: { ...s.views, [sessionId]: view } })),
}));

const THROTTLE_MS = 900;
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const lastRun = new Map<string, number>();

export function refreshFence(sessionId: string, now = false): void {
  if (timers.has(sessionId)) return;
  const wait = now ? 0 : Math.max(0, THROTTLE_MS - (Date.now() - (lastRun.get(sessionId) ?? 0)));
  timers.set(
    sessionId,
    setTimeout(() => {
      timers.delete(sessionId);
      lastRun.set(sessionId, Date.now());
      void host
        .call('fence.get', { sessionId })
        .then((view) => useFences.getState().put(sessionId, view))
        .catch(() => undefined);
    }, wait),
  );
}

/** The session's fence view, kept fresh while a component that shows it is mounted. */
export function useFenceView(sessionId: string): FenceView | null {
  const lastSeq = useStore((s) => s.views[sessionId]?.lastSeq ?? -1);
  useEffect(() => refreshFence(sessionId), [sessionId, lastSeq]);
  return useFences((s) => s.views[sessionId] ?? null);
}

/** The lines of the "May change" box: trimmed, blank lines dropped, each checked like the host checks it. */
export function parseFence(text: string): { globs: string[]; errors: string[] } {
  const globs: string[] = [];
  const errors: string[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line) return;
    const parsed = FenceGlob.safeParse(line);
    if (!parsed.success) errors.push(`Line ${i + 1}: ${parsed.error.issues[0]?.message ?? 'not a pattern'}`);
    else if (!globs.includes(parsed.data)) globs.push(parsed.data);
  });
  if (globs.length > 20) errors.push('Use at most 20 patterns.');
  return { globs, errors };
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** "Matches 14 of the 14 files changed so far." or "3 changed files are outside this fence." */
export function matchLine(view: Pick<FenceView, 'changed' | 'outside'>, globs: number): string {
  if (!globs) return 'No fence: every file may change.';
  if (!view.changed) return 'No files changed so far.';
  if (!view.outside.length) return `Matches ${view.changed} of the ${plural(view.changed, 'file')} changed so far.`;
  return view.outside.length === 1 ? '1 changed file is outside this fence.' : `${view.outside.length} changed files are outside this fence.`;
}

export { plural };
