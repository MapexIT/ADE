/**
 * WA-14 Live steps, renderer side: the words the Now strip and the Steps pane use, the live tail, filters, the
 * replay controller, edit line counts, one shared one-second ticker, and the small UI store (pane open, follow,
 * hide output). Pure apart from the ticker, the store and `stepsStorage`, which never throws.
 */
import { useSyncExternalStore } from 'react';
import { create } from 'zustand';
import type { SessionUsage, ToolContent } from '@ade/contracts';
import { matchLines, type Step, type StepTurn, type TimelineItem } from '@ade/session-core';
import { stripAnsi } from './format.ts';

// ------------------------------------------------------------------ words

/** A running clock: "0:07", "1:04", "1:02:03". */
export function clockText(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

/** A finished duration: "under 1 s", "2 s", "1 min 4 s", "4 min", "1 h 2 min". */
export function durationWords(ms: number): string {
  if (ms < 1000) return 'under 1 s';
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 ? `${m} min ${s % 60} s` : `${m} min`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
}

/** A step's duration in words; "duration not recorded" for a thought or reply stored before start times existed. */
export function stepDurationWords(step: Step, now: number): string {
  if (!step.startKnown) return 'duration not recorded';
  return durationWords((step.endedAt ?? now) - step.startedAt);
}

/** Usage as the agent last reported it: "Context 62% · $0.42", "Context 62%", "$0.42" or "Usage not reported". */
export function usageWords(u: Pick<SessionUsage, 'used' | 'size' | 'costUsd'> | null | undefined): string {
  const parts: string[] = [];
  if (u && u.used !== null && u.size) parts.push(`Context ${Math.min(100, Math.round((u.used / u.size) * 100))}%`);
  if (u && u.costUsd !== null) parts.push(`$${u.costUsd.toFixed(2)}`);
  return parts.length ? parts.join(' · ') : 'Usage not reported';
}

/** How a turn ended, in words: "finished", "cancelled", "stopped with an error". */
export function turnOutcome(stopReason: string | null): string {
  if (stopReason === null) return 'running';
  if (stopReason === 'end_turn') return 'finished';
  if (stopReason === 'cancelled' || stopReason === 'interrupted') return 'cancelled';
  if (/error|fail|refusal/i.test(stopReason)) return 'stopped with an error';
  return `ended: ${stopReason.replace(/_/g, ' ')}`;
}

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** "Turn 3 finished · 27 steps · 4 min 12 s". */
export function turnEndLine(turn: StepTurn): string {
  const took = turn.endedAt !== null ? durationWords(turn.endedAt - turn.startedAt) : '';
  return [`Turn ${turn.index + 1} ${turnOutcome(turn.stopReason)}`, count(turn.steps, 'step'), took].filter(Boolean).join(' · ');
}

/** The turn fold's heading: "Turn 3 · 27 steps · 4 min 12 s · Finished" or "Turn 3 · 14 steps so far · 2 min 5 s". */
export function turnHeading(turn: StepTurn, now: number): string {
  if (turn.endedAt === null) return `Turn ${turn.index + 1} · ${turn.steps} step${turn.steps === 1 ? '' : 's'} so far · ${durationWords(now - turn.startedAt)}`;
  const outcome = turnOutcome(turn.stopReason);
  return `Turn ${turn.index + 1} · ${count(turn.steps, 'step')} · ${durationWords(turn.endedAt - turn.startedAt)} · ${outcome[0]!.toUpperCase()}${outcome.slice(1)}`;
}

// ------------------------------------------------------------------ the live tail

/** How much of the end of a streaming text the tail reads before splitting it into lines. */
export const TAIL_CHARS = 2000;

/**
 * The last `n` non-empty lines of text being produced, plain: colour codes removed, and a carriage return inside a
 * line (a progress bar redrawing itself) keeps only what was written after it.
 */
export function tailLines(text: string, n = 3): string[] {
  const end = stripAnsi(text.length > TAIL_CHARS ? text.slice(text.length - TAIL_CHARS) : text);
  const lines = end
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => {
      const cr = l.lastIndexOf('\r');
      return (cr >= 0 ? l.slice(cr + 1) : l).trimEnd();
    })
    .filter((l) => l.trim());
  return lines.slice(-n);
}

/** The text a step is producing now: a running command's output, or the thought or reply being written. */
export function tailSource(step: Step | null, items: readonly TimelineItem[]): string | null {
  if (!step || step.endedAt !== null) return null;
  if (step.terminalId) {
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i]!;
      if (it.kind === 'command' && it.terminalId === step.terminalId) return it.running ? it.output : null;
    }
    return null;
  }
  if ((step.kind === 'thinking' || step.kind === 'writing') && step.itemKey) {
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i]!;
      if (it.key === step.itemKey && (it.kind === 'agent-message' || it.kind === 'agent-thought')) return it.text;
    }
  }
  return null;
}

// ------------------------------------------------------------------ filters

export type StepFilter = 'all' | 'edits' | 'commands' | 'failed' | 'waited';

export const STEP_FILTERS: { value: StepFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'edits', label: 'Edits' },
  { value: 'commands', label: 'Commands' },
  { value: 'failed', label: 'Failed' },
  { value: 'waited', label: 'Waited for you' },
];

export function matchesFilter(step: Step, filter: StepFilter): boolean {
  switch (filter) {
    case 'all':
      return true;
    case 'edits':
      return step.kind === 'edit' || step.kind === 'delete' || step.kind === 'move';
    case 'commands':
      return step.kind === 'command';
    case 'failed':
      return step.state === 'failed';
    case 'waited':
      return step.waitedMs > 0 || step.waitingSince !== null || step.kind === 'approval';
  }
}

/** "12 of 27 steps", or "27 steps" when nothing is filtered out. */
export const shownCount = (shown: number, total: number) => (shown === total ? count(total, 'step') : `${shown} of ${count(total, 'step')}`);

// ------------------------------------------------------------------ replay

/** Milliseconds between steps while a turn replays (GN-03 uses the same pace). */
export const REPLAY_STEP_MS = 600;

export interface ReplayState {
  /** The index of the step shown, or null when following the latest. */
  cursor: number | null;
  playing: boolean;
}

export const replayIdle = (): ReplayState => ({ cursor: null, playing: false });

export type ReplayAction = { type: 'play' } | { type: 'stop' } | { type: 'tick' } | { type: 'next' } | { type: 'previous' } | { type: 'seek'; index: number } | { type: 'latest' };

/**
 * The replay controller as a reducer over `total` steps. `play` starts at the first step (or goes on from the step
 * shown); each `tick` moves one step on and the last tick stops on the last step; Previous, Next and the slider stop
 * playing and move by hand; `latest` ends the replay.
 */
export function replayReducer(s: ReplayState, a: ReplayAction, total: number): ReplayState {
  if (total <= 0) return replayIdle();
  const last = total - 1;
  switch (a.type) {
    case 'play':
      return { cursor: s.cursor === null || s.cursor >= last ? 0 : s.cursor, playing: true };
    case 'stop':
      return { ...s, playing: false };
    case 'tick':
      if (!s.playing || s.cursor === null) return s;
      return s.cursor + 1 >= last ? { cursor: last, playing: false } : { cursor: s.cursor + 1, playing: true };
    case 'next':
      return { cursor: Math.min(last, (s.cursor ?? -1) + 1), playing: false };
    case 'previous':
      return { cursor: Math.max(0, (s.cursor ?? total) - 1), playing: false };
    case 'seek':
      return { cursor: Math.max(0, Math.min(last, a.index)), playing: false };
    case 'latest':
      return replayIdle();
  }
}

// ------------------------------------------------------------------ edit line counts

/** Lines compared per side before an edit reads "large change". */
export const DIFF_LINE_LIMIT = 2000;
const diffCache = new Map<string, string | null>();

/** "+12 −3" for the diffs of an edit, "large change" past the limit, or null without a diff. Memoised per tool call. */
export function diffStat(toolCallId: string, content: readonly ToolContent[]): string | null {
  const key = `${toolCallId}:${content.length}`;
  if (diffCache.has(key)) return diffCache.get(key)!;
  let added = 0;
  let removed = 0;
  let any = false;
  let large = false;
  for (const c of content) {
    if (c.type !== 'diff') continue;
    any = true;
    const a = c.oldText ? c.oldText.split('\n') : [];
    const b = c.newText.split('\n');
    if (a.length > DIFF_LINE_LIMIT || b.length > DIFF_LINE_LIMIT) {
      large = true;
      break;
    }
    const map = matchLines(a, b);
    const kept = map.reduce((n, v) => (v >= 0 ? n + 1 : n), 0);
    added += b.length - kept;
    removed += a.length - kept;
  }
  const out = !any ? null : large ? 'large change' : `+${added} −${removed}`;
  if (diffCache.size > 2000) diffCache.clear();
  diffCache.set(key, out);
  return out;
}

// ------------------------------------------------------------------ one shared ticker

let second = Date.now();
const listeners = new Set<() => void>();
let ticker: ReturnType<typeof setInterval> | null = null;

function subscribeSecond(fn: () => void) {
  listeners.add(fn);
  if (!ticker) {
    second = Date.now();
    ticker = setInterval(() => {
      second = Date.now();
      for (const l of listeners) l();
    }, 1000);
  }
  return () => {
    listeners.delete(fn);
    if (!listeners.size && ticker) {
      clearInterval(ticker);
      ticker = null;
    }
  };
}

/** The time, updated once a second by one timer shared by every clock that uses it. */
export const useSecond = (): number => useSyncExternalStore(subscribeSecond, () => second);

// ------------------------------------------------------------------ the UI store

export const stepsOutputKey = (workspaceId: string) => `ade.steps.output.${workspaceId}`;

export const stepsStorage = {
  read(key: string): string | null {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  write(key: string, value: string | null): void {
    try {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    } catch {
      // not kept; output shows next time
    }
  },
};

interface StepsUi {
  /** The session whose Steps pane is open. */
  paneOpen: string | null;
  /** Whether the session's timeline sticks to the newest item (set by the timeline). */
  following: Record<string, boolean>;
  /** A request to scroll the timeline to the newest item and follow again; `seq` changes per request. */
  followRequest: { sessionId: string; seq: number } | null;
  /** Hide output in the strip, per workspace. */
  hideOutput: Record<string, boolean>;
  setFollowing(sessionId: string, on: boolean): void;
  follow(sessionId: string): void;
  togglePane(sessionId: string): void;
  setHideOutput(workspaceId: string, hide: boolean): void;
  hideOutputFor(workspaceId: string | null): boolean;
}

export const useStepsUi = create<StepsUi>((set, get) => ({
  paneOpen: null,
  following: {},
  followRequest: null,
  hideOutput: {},
  setFollowing(sessionId, on) {
    if ((get().following[sessionId] ?? true) === on) return;
    set((s) => ({ following: { ...s.following, [sessionId]: on } }));
  },
  follow(sessionId) {
    set((s) => ({ following: { ...s.following, [sessionId]: true }, followRequest: { sessionId, seq: (s.followRequest?.seq ?? 0) + 1 } }));
  },
  togglePane(sessionId) {
    set((s) => ({ paneOpen: s.paneOpen === sessionId ? null : sessionId }));
  },
  setHideOutput(workspaceId, hide) {
    stepsStorage.write(stepsOutputKey(workspaceId), hide ? 'hidden' : null);
    set((s) => ({ hideOutput: { ...s.hideOutput, [workspaceId]: hide } }));
  },
  hideOutputFor(workspaceId) {
    if (!workspaceId) return false;
    const known = get().hideOutput[workspaceId];
    return known ?? stepsStorage.read(stepsOutputKey(workspaceId)) === 'hidden';
  },
}));
