import type { ReadingRate, ReviewBudgetSettings, ReviewBudgetState, ReviewNextReason, ReviewWaiting } from '@ade/contracts';

/**
 * PL-21: Review budget, the pure part. Deterministic: the same diff, marks and rate always give the same minutes.
 * No model call, nothing about any one agent.
 */

/** The default reading rate: 8 weighted lines a minute (480 an hour, under the 500 lines an hour where careful review falls off). */
export const DEFAULT_READING_RATE: ReadingRate = { linesPerMinute: 8, samples: 0 };
/** A skimmed line costs this share of a read line (20 times faster). */
export const SKIM_WEIGHT = 0.05;
/** A file that is only skimmed (a lockfile, a pure move) counts at most this many skim lines, however long. */
export const SKIM_FILE_CAP = 500;
/** A pure move or rename, or a binary file, counts as this many skim lines. */
export const MOVE_SKIM_LINES = 20;
/** The rate never learns past these bounds, in weighted lines a minute. */
export const MIN_RATE = 2;
export const MAX_RATE = 60;
/** Weight of a new stretch in the moving average. */
export const RATE_ALPHA = 0.25;
/** A stretch teaches the rate only with at least this much reading and these many weighted lines marked reviewed. */
export const MIN_SAMPLE_SECONDS = 60;
export const MIN_SAMPLE_LINES = 20;
/** Reading time beyond this in one stretch is not counted (a screen left open). */
export const MAX_SAMPLE_SECONDS = 45 * 60;

const LOCKFILES = new Set([
  'package-lock.json',
  'npm-shrinkwrap.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'bun.lockb',
  'bun.lock',
  'cargo.lock',
  'gemfile.lock',
  'poetry.lock',
  'pipfile.lock',
  'uv.lock',
  'composer.lock',
  'go.sum',
  'packages.lock.json',
  'flake.lock',
  'mix.lock',
  'pubspec.lock',
  'podfile.lock',
  'package.resolved',
  'gradle.lockfile',
]);

/** A dependency lockfile: written by a tool, skimmed rather than read. Either path separator, any case. */
export function isLockfile(path: string): boolean {
  const name = (path.split(/[\\/]/).pop() ?? '').toLowerCase();
  return LOCKFILES.has(name) || name.endsWith('.lock') || name.endsWith('.lockfile');
}

/** One changed file of a session, as Git counts it (base to now). */
export interface ChangedFileLines {
  path: string;
  /** `renamed` with no added or deleted lines is a pure move. */
  status: 'added' | 'modified' | 'deleted' | 'renamed' | 'binary';
  additions: number;
  deletions: number;
  /** Added and deleted lines once whitespace and blank lines are ignored (`git diff -w --ignore-blank-lines`). */
  additionsIgnoringSpace: number;
  deletionsIgnoringSpace: number;
}

export interface FileWeight {
  lines: number;
  skimLines: number;
}

/**
 * The lines one file asks of a reviewer. The diff is base to now, so an edit made and redone over many turns counts
 * once. Lockfiles, pure moves and binary files are skimmed; whitespace-only lines are skimmed, the rest is read.
 */
export function fileWeight(f: ChangedFileLines): FileWeight {
  const changed = f.additions + f.deletions;
  if (f.status === 'binary' || (f.status === 'renamed' && changed === 0)) return { lines: 0, skimLines: MOVE_SKIM_LINES };
  if (isLockfile(f.path)) return { lines: 0, skimLines: Math.min(changed, SKIM_FILE_CAP) };
  const meaningful = Math.min(changed, Math.max(0, f.additionsIgnoringSpace + f.deletionsIgnoringSpace));
  const spaceOnly = changed - meaningful;
  return { lines: meaningful, skimLines: spaceOnly };
}

/** Lines as read at the full rate. */
export const weighted = (w: FileWeight): number => w.lines + w.skimLines * SKIM_WEIGHT;

/** Minutes of reading at `rate`. */
export const minutesFor = (w: FileWeight, rate: ReadingRate): number => weighted(w) / rate.linesPerMinute;

export interface SessionMeasure {
  /** The unreviewed files only. */
  waiting: FileWeight & { files: number };
  /** Weighted lines of the files marked reviewed as they are now (for learning the rate). */
  reviewedWeighted: number;
}

/** A session's waiting review: every changed file except those marked reviewed as they are now (RV-15). */
export function measureSession(files: readonly ChangedFileLines[], reviewed: ReadonlySet<string>): SessionMeasure {
  let lines = 0;
  let skimLines = 0;
  let count = 0;
  let reviewedWeighted = 0;
  for (const f of files) {
    const w = fileWeight(f);
    if (reviewed.has(f.path)) {
      reviewedWeighted += weighted(w);
      continue;
    }
    if (w.lines === 0 && w.skimLines === 0) continue;
    lines += w.lines;
    skimLines += w.skimLines;
    count++;
  }
  return { waiting: { lines, skimLines, files: count }, reviewedWeighted };
}

/** The rate after one review stretch: a bounded moving average. A stretch too short to say anything is ignored. */
export function learnRate(rate: ReadingRate, seconds: number, linesReviewed: number): ReadingRate {
  const counted = Math.min(seconds, MAX_SAMPLE_SECONDS);
  if (counted < MIN_SAMPLE_SECONDS || linesReviewed < MIN_SAMPLE_LINES) return rate;
  const sample = clampRate(linesReviewed / (counted / 60));
  // The first stretch replaces the default; later ones move the average a quarter of the way.
  const next = rate.samples === 0 ? sample : rate.linesPerMinute + RATE_ALPHA * (sample - rate.linesPerMinute);
  return { linesPerMinute: Math.round(clampRate(next) * 100) / 100, samples: rate.samples + 1 };
}

const clampRate = (n: number) => Math.min(MAX_RATE, Math.max(MIN_RATE, n));

/** Whole minutes for the meter, rounded up so a little waiting never reads as none. */
export const wholeMinutes = (minutes: number): number => (minutes <= 0 ? 0 : Math.ceil(minutes - 1e-9));

export function budgetState(settings: ReviewBudgetSettings, minutesWaiting: number): ReviewBudgetState {
  if (settings.mode === 'off') return 'off';
  return minutesWaiting > settings.minutes ? 'over' : 'within';
}

/** Hold applies only to a new session the user starts; follow-ups, workflow runs, Sentinel and the rest never wait. */
export const holdsNewSessions = (settings: ReviewBudgetSettings, state: ReviewBudgetState): boolean => settings.mode === 'hold' && state === 'over';

/**
 * The session to review next, and why. One that holds at least half of the waiting review goes first (finishing it
 * frees the most); otherwise the one that finished longest ago (it has waited longest and is the most likely to go
 * stale). Ties go to the larger share, then the session id, so the answer never flickers.
 */
export function reviewNext(waiting: readonly ReviewWaiting[]): { sessionId: string; reason: ReviewNextReason; words: string } | null {
  const open = waiting.filter((w) => w.minutes > 0);
  if (!open.length) return null;
  const total = open.reduce((n, w) => n + w.minutes, 0);
  const largest = [...open].sort((a, b) => b.minutes - a.minutes || a.sessionId.localeCompare(b.sessionId))[0]!;
  if (open.length === 1 || largest.minutes * 2 >= total) {
    const share = Math.round((largest.minutes / total) * 100);
    return {
      sessionId: largest.sessionId,
      reason: 'largest-share',
      words: open.length === 1 ? 'The only finished session waiting for review' : `Largest share of the waiting review (${share}%)`,
    };
  }
  const oldest = [...open].sort((a, b) => (a.finishedAt ?? '\uffff').localeCompare(b.finishedAt ?? '\uffff') || b.minutes - a.minutes || a.sessionId.localeCompare(b.sessionId))[0]!;
  return { sessionId: oldest.sessionId, reason: 'oldest-finished', words: 'Oldest finished of the sessions waiting for review' };
}

/** "About 25 min", "Under a minute", "None". */
export function minutesWords(minutes: number): string {
  if (minutes <= 0) return 'None';
  if (minutes < 1) return 'Under a minute';
  const m = wholeMinutes(minutes);
  if (m < 60) return `About ${m} min`;
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return `About ${h} h${rest ? ` ${rest} min` : ''}`;
}

/** The meter's sentence: the state said in words, never by colour alone. */
export function budgetWords(state: ReviewBudgetState, settings: ReviewBudgetSettings, minutesWaiting: number): string {
  if (state === 'off') return minutesWaiting ? `${minutesWaiting} min of review waiting · no budget set` : 'No review waiting · no budget set';
  const of = `${minutesWaiting} of ${settings.minutes} min`;
  if (state === 'within') return `Within budget · ${of}`;
  return settings.mode === 'hold' ? `Over budget · ${of} · new sessions wait` : `Over budget · ${of}`;
}
