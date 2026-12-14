import { STREAM_LIMITS, TRANSIENT_EVENTS, type SessionEvent, type StreamEntry, type StreamRecent } from '@ade/contracts';
import { compareEntries, defaultStreamFilter, emptyStreamFold, matches, STREAM_CHIPS, streamStep, type StreamChip, type StreamFilter } from '@ade/session-core';
import { create } from 'zustand';
import { observeStorage } from './observe-view.ts';

/**
 * WA-16 Activity stream: the renderer's own store of stream lines (docs/ARCHITECTURE.md §21). Live lines come from
 * the `session.event` topic through `streamIntake`, which `App.tsx` calls for every event; they are buffered and
 * committed at most every 250 ms in one `set`. The backfill (`observe.recent`) replaces what is held when the stream
 * opens, keeping live lines newer than it. The main store (`lib/store.ts`) is not touched.
 */

/** A line as the renderer holds it: `id` is unique and increasing, for React keys and the unseen count. */
export interface LiveEntry extends StreamEntry {
  id: number;
}

export const COMMIT_MS = 250;

export interface StreamState {
  workspaceId: string | null;
  entries: LiveEntry[];
  /** Changes with every commit, for memoised views. */
  version: number;
  status: 'idle' | 'loading' | 'ready' | 'error';
  error: string | null;
  /** Older lines were dropped from the ring. */
  trimmed: boolean;
  /** Scrolled up: the list holds still. `pausedAfter` is the newest id shown when it paused. */
  paused: boolean;
  pausedAfter: number;
}

const initial = (): StreamState => ({ workspaceId: null, entries: [], version: 0, status: 'idle', error: null, trimmed: false, paused: false, pausedAfter: 0 });

export const useStream = create<StreamState>()(() => initial());

let fold = emptyStreamFold();
let buffer: StreamEntry[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
let nextId = 1;
/** Newest `seq` per session the last backfill covered; live lines at or below it are already held. */
let backfilled: Record<string, number> = {};
let loadToken = 0;

function cap(entries: LiveEntry[]): { entries: LiveEntry[]; trimmed: boolean } {
  return entries.length > STREAM_LIMITS.kept ? { entries: entries.slice(entries.length - STREAM_LIMITS.kept), trimmed: true } : { entries, trimmed: false };
}

/** Folds one live event. Transient events (chunks, output) cost one set lookup and nothing else. */
export function streamIntake(e: SessionEvent): void {
  if (TRANSIENT_EVENTS.has(e.type)) return;
  const lines = streamStep(fold, e);
  if (!lines.length) return;
  buffer.push(...lines);
  timer ??= setTimeout(commitStream, COMMIT_MS);
}

/** Commits the buffered lines in one `set` (called by the timer; tests call it directly). */
export function commitStream(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  const fresh = buffer.filter((e) => e.seq > (backfilled[e.sessionId] ?? -1));
  buffer = [];
  if (!fresh.length) return;
  useStream.setState((s) => {
    const added = fresh.map((e) => ({ ...e, id: nextId++ }));
    let merged = s.entries.concat(added);
    // Lines arrive almost in order; sort only when one is older than the line before it.
    const from = Math.max(1, s.entries.length);
    for (let i = from; i < merged.length; i++) {
      if (compareEntries(merged[i]!, merged[i - 1]!) < 0) {
        merged = merged.sort(compareEntries);
        break;
      }
    }
    const capped = cap(merged);
    return { entries: capped.entries, trimmed: s.trimmed || capped.trimmed, version: s.version + 1 };
  });
}

/**
 * Loads the backfill for a workspace and makes it what the stream holds, with the live lines newer than it. Lines
 * of sessions the backfill does not name (another workspace, deleted history) go.
 */
export async function loadStream(workspaceId: string, fetchRecent: (workspaceId: string) => Promise<StreamRecent>): Promise<void> {
  const held = useStream.getState().workspaceId;
  // A switch from another workspace clears; the first load keeps live lines (the merge below sorts them out).
  if (held !== null && held !== workspaceId) resetStream(workspaceId);
  else useStream.setState({ workspaceId });
  const token = ++loadToken;
  useStream.setState({ status: 'loading', error: null });
  try {
    const { entries } = await fetchRecent(workspaceId);
    if (token !== loadToken) return;
    commitStream();
    const newest: Record<string, number> = {};
    for (const e of entries) newest[e.sessionId] = Math.max(newest[e.sessionId] ?? -1, e.seq);
    backfilled = newest;
    useStream.setState((s) => {
      const live = s.entries.filter((e) => newest[e.sessionId] !== undefined && e.seq > newest[e.sessionId]!);
      const merged = entries.map((e) => ({ ...e, id: nextId++ })).concat(live).sort(compareEntries);
      const capped = cap(merged);
      return { entries: capped.entries, trimmed: capped.trimmed, status: 'ready', version: s.version + 1, paused: false, pausedAfter: 0 };
    });
  } catch (err) {
    if (token !== loadToken) return;
    useStream.setState({ status: 'error', error: err instanceof Error ? err.message : String(err) });
  }
}

/** Clears the held lines (workspace switch). The fold keeps going: it is keyed by session. */
export function resetStream(workspaceId: string | null): void {
  buffer = [];
  if (timer) clearTimeout(timer);
  timer = null;
  backfilled = {};
  loadToken++;
  useStream.setState({ ...initial(), workspaceId });
}

/** Holds the list still (scrolled up) or follows the newest line again. */
export function setPaused(paused: boolean): void {
  const s = useStream.getState();
  if (s.paused === paused) return;
  useStream.setState({ paused, pausedAfter: paused ? (s.entries.at(-1)?.id ?? 0) : 0 });
}

/** Lines that arrived since the list paused and pass the filter. */
export function unseenCount(entries: readonly LiveEntry[], pausedAfter: number, filter: StreamFilter, visible: (sessionId: string) => boolean): number {
  let n = 0;
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i]!;
    if (e.id <= pausedAfter) break;
    if (visible(e.sessionId) && matches(e, filter)) n++;
  }
  return n;
}

/** Tests only: a fresh fold and store. */
export function resetStreamForTests(): void {
  fold = emptyStreamFold();
  nextId = 1;
  resetStream(null);
}

// ---------------------------------------------------------------------------------- filters kept per workspace

export const streamFilterKey = (workspaceId: string) => `ade.observe.streamFilter.${workspaceId}`;

/** The stored chip, sessions and "Reads and searches" (never the text), or the defaults for anything else. */
export function parseStreamFilter(raw: string | null | undefined): Omit<StreamFilter, 'text'> {
  const d = defaultStreamFilter();
  if (!raw) return { chip: d.chip, sessions: d.sessions, reads: d.reads };
  try {
    const v = JSON.parse(raw) as Partial<Record<keyof StreamFilter, unknown>>;
    const chip = STREAM_CHIPS.includes(v.chip as StreamChip) ? (v.chip as StreamChip) : d.chip;
    const sessions = Array.isArray(v.sessions) ? v.sessions.filter((x): x is string => typeof x === 'string').slice(0, 200) : [];
    return { chip, sessions, reads: v.reads === true };
  } catch {
    return { chip: d.chip, sessions: d.sessions, reads: d.reads };
  }
}

export const serialiseStreamFilter = (f: Omit<StreamFilter, 'text'>): string => JSON.stringify({ chip: f.chip, sessions: f.sessions, reads: f.reads });

export const readStreamFilter = (workspaceId: string) => parseStreamFilter(observeStorage.read(streamFilterKey(workspaceId)));
export const writeStreamFilter = (workspaceId: string, f: Omit<StreamFilter, 'text'>) => observeStorage.write(streamFilterKey(workspaceId), serialiseStreamFilter(f));

/**
 * The filter the list applies: picked sessions that no longer exist (deleted, or from another machine's storage) are
 * left out, as the session menu leaves them out of its label. Otherwise a stored pick of a deleted session showed
 * "Sessions: all" over an empty stream.
 */
export function liveFilter<F extends Pick<StreamFilter, 'sessions'>>(filter: F, known: (sessionId: string) => boolean): F {
  const sessions = filter.sessions.filter(known);
  return sessions.length === filter.sessions.length ? filter : { ...filter, sessions };
}

export const CHIP_LABELS: Record<StreamChip, string> = {
  all: 'All',
  edits: 'Edits',
  commands: 'Commands',
  failures: 'Failures',
  'needs-you': 'Needs you',
  messages: 'Messages',
};

/** "42 of 380 lines", "1 line". */
export function countLine(shown: number, total: number): string {
  const unit = (n: number) => (n === 1 ? 'line' : 'lines');
  return shown === total ? `${total} ${unit(total)}` : `${shown} of ${total} ${unit(total)}`;
}

/** `HH:MM:SS` in local time. */
export function clockOf(at: string): string {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return '--:--:--';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** "12 new lines", "1 new line". */
export const newLines = (n: number) => (n === 1 ? '1 new line' : `${n} new lines`);
