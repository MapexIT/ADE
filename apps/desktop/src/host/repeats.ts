import { REPEAT_LIMITS, RpcError, type LeftBehind, type RepeatsView, type ReviewProgress, type SessionEventOf } from '@ade/contracts';
import { blobSizes, changedBlobs, changedEntries, git } from '@ade/git';
import { analyse, filesToMark, repeatsView, reviewFold, stalePlaces, type RepeatAnalysis, type RepeatsReviewed } from '@ade/session-core';
import type { Repositories } from './repositories.ts';
import { classifyReview } from './review-progress.ts';

const CACHE_SIZE = 20;
const GREP_TIMEOUT_MS = 5_000;
/** Large files beyond this many are left out by filtering, not by pathspec, to keep the command line short. */
const MAX_EXCLUDES = 100;

type ReviewedEvent = Omit<SessionEventOf<'repeats.reviewed'>, 'sessionId' | 'seq' | 'ts'>;

export interface RepeatsDeps {
  repos: Repositories;
  /** `ReviewService`: the all-turns range and the RV-15 file marks. */
  review: {
    allTurnsRange(sessionId: string): Promise<{ from: string; to: string; worktree: string }>;
    markReviewedNow(sessionId: string, paths: readonly string[], at: string): Promise<ReviewProgress>;
    unmarkReviewed(sessionId: string, paths: string[]): Promise<ReviewProgress>;
  };
  /** `SessionService.record`: stores and publishes an event. */
  record(sessionId: string, event: ReviewedEvent): unknown;
}

interface Analysed {
  analysis: RepeatAnalysis;
  /** Files with parts not looked at: never finished by a group. */
  leftOut: Set<string>;
  skipped: { hunks: number; files: number };
}

interface Current extends Analysed {
  from: string;
  to: string;
  worktree: string;
  tree: string;
  blobs: Map<string, string>;
}

/**
 * RV-23: repeated changes in a session's diff (all turns), computed on demand from `git diff -U0 -M` with no model
 * call. The analysis is cached per base commit and snapshot tree, so an unchanged worktree is never analysed twice;
 * review state is applied on every request from `repeats.reviewed` events and the RV-15 marks.
 */
export class RepeatsService {
  private readonly cache = new Map<string, Analysed>();

  constructor(private readonly deps: RepeatsDeps) {}

  async get(sessionId: string): Promise<RepeatsView> {
    return this.view(sessionId, await this.current(sessionId));
  }

  /** Marks (or unmarks) a group's places as reviewed, and the RV-15 marks of the files that finishes (or reopens). */
  async mark(sessionId: string, groupId: string, placeIds: string[], on: boolean): Promise<RepeatsView> {
    const cur = await this.current(sessionId);
    const group = cur.analysis.groups.find((g) => g.id === groupId);
    const fold = reviewFold(this.events(sessionId));
    if (!group && on) throw new RpcError('not_found', 'That group is no longer in the diff. Review has been reloaded.');
    const events = this.events(sessionId);
    const own = new Set((group?.hunks ?? []).map((i) => cur.analysis.ids[i]!));
    // Unmark also takes back places this group marked that have changed since (their ids are no longer current).
    const asked = on ? placeIds : [...placeIds, ...events.filter((e) => e.on && e.groupId === groupId).flatMap((e) => e.placeIds)];
    const valid = [...new Set(asked)].filter((id) => (on ? own.has(id) && !fold.reviewed.has(id) : fold.reviewed.has(id)));
    // Marking again settles places that changed since: their old ids stop counting for this group.
    const stale = on ? stalePlaces(fold.byGroup, groupId, own) : [];
    if (on && !valid.length && !stale.length) return this.view(sessionId, cur);
    if (stale.length) this.deps.record(sessionId, { type: 'repeats.reviewed', groupId, placeIds: stale, on: false, filesMarked: [] });
    const after = new Set(fold.reviewed);
    for (const id of valid) {
      if (on) after.add(id);
      else after.delete(id);
    }
    const reviewedFiles = this.reviewedFiles(sessionId, cur.blobs);
    const files = filesToMark(cur.analysis, fold.reviewed, after, { on, reviewedFiles, madeByGroups: fold.filesMarked, leftOut: cur.leftOut });
    this.deps.record(sessionId, { type: 'repeats.reviewed', groupId, placeIds: valid, on, filesMarked: files });
    if (files.length) {
      if (on) await this.deps.review.markReviewedNow(sessionId, files, cur.to);
      else await this.deps.review.unmarkReviewed(sessionId, files);
    }
    return this.view(sessionId, cur);
  }

  /**
   * Left behind: places in the snapshot that still use the old name of a one-word rename, as a whole word
   * (`git grep -n -w -F`, 5 s, at most 50). Git's word boundaries are ASCII, so every hit is checked again here.
   */
  async leftBehind(sessionId: string, groupId: string): Promise<LeftBehind> {
    const cur = await this.current(sessionId);
    const view = this.view(sessionId, cur);
    const group = view.groups.find((g) => g.id === groupId);
    if (!group) throw new RpcError('not_found', 'That group is no longer in the diff.');
    if (!group.canLookBehind) throw new RpcError('not_supported', 'Left behind applies to a group that replaces one name with another.');
    const name = group.replacements[0]!.from;
    let out: string;
    try {
      out = await git(['grep', '-n', '-z', '-w', '-F', '-I', '--no-color', '-e', name, cur.to, '--'], { cwd: cur.worktree, okCodes: [1], timeoutMs: GREP_TIMEOUT_MS });
    } catch {
      return { name, places: [], cut: true };
    }
    const word = new RegExp(`(?<![\\p{L}\\p{M}\\p{N}_$])${escapeRe(name)}(?![\\p{L}\\p{M}\\p{N}_$])`, 'u');
    const prefix = `${cur.to}:`;
    const places: LeftBehind['places'] = [];
    let more = false;
    for (const row of out.split('\n')) {
      const [file = '', line = '', ...rest] = row.split('\0');
      const text = rest.join('\0');
      if (!file || !/^\d+$/.test(line) || !word.test(text)) continue;
      if (places.length >= REPEAT_LIMITS.leftBehind) {
        more = true;
        break;
      }
      const path = file.startsWith(prefix) ? file.slice(prefix.length) : file;
      places.push({ path, line: Number(line), text: text.trim().slice(0, 400), inChangedFile: cur.blobs.has(path) });
    }
    return { name, places, cut: more };
  }

  private events(sessionId: string): RepeatsReviewed[] {
    return this.deps.repos.events.listOfTypes(sessionId, ['repeats.reviewed']).flatMap((e) => (e.type === 'repeats.reviewed' ? [e] : []));
  }

  private reviewedFiles(sessionId: string, blobs: Map<string, string>): Set<string> {
    const progress = classifyReview(blobs, this.deps.repos.reviewMarks.list(sessionId));
    return new Set(progress.files.filter((f) => f.state === 'reviewed').map((f) => f.path));
  }

  private view(sessionId: string, cur: Current): RepeatsView {
    const fold = reviewFold(this.events(sessionId));
    return repeatsView(cur.analysis, {
      reviewed: fold.reviewed,
      marked: fold.marked,
      byGroup: fold.byGroup,
      reviewedFiles: this.reviewedFiles(sessionId, cur.blobs),
      leftOut: cur.leftOut,
      skipped: cur.skipped,
      tree: cur.tree,
    });
  }

  private async current(sessionId: string): Promise<Current> {
    const { from, to, worktree } = await this.deps.review.allTurnsRange(sessionId);
    const [tree, blobs] = await Promise.all([git(['rev-parse', `${to}^{tree}`], { cwd: worktree }).then((t) => t.trim()), changedBlobs(worktree, from, to)]);
    const key = `${from}\n${tree}`;
    let hit = this.cache.get(key);
    if (hit) {
      this.cache.delete(key);
    } else {
      hit = await this.analyse(worktree, from, to);
    }
    this.cache.set(key, hit);
    if (this.cache.size > CACHE_SIZE) this.cache.delete(this.cache.keys().next().value!);
    return { ...hit, from, to, worktree, tree, blobs };
  }

  private async analyse(cwd: string, from: string, to: string): Promise<Analysed> {
    const entries = await changedEntries(cwd, from, to);
    const sizes = await blobSizes(cwd, entries.flatMap((e) => [e.oldSha, e.newSha]));
    const big = entries.filter((e) => Math.max(sizes.get(e.oldSha) ?? 0, sizes.get(e.newSha) ?? 0) > REPEAT_LIMITS.bigFile).map((e) => e.path);
    const excludes = big.slice(0, MAX_EXCLUDES).map((p) => `:(exclude,literal)${p}`);
    const raw = await git(['diff', '-U0', '-M', '--no-color', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/', from, to, '--', '.', ...excludes], { cwd, binary: true });
    let text: string;
    let cutHunks = 0;
    if (raw.length > REPEAT_LIMITS.patchBytes) {
      // Cut at the last file boundary inside the limit; the hunks after it are counted, not read.
      const at = raw.lastIndexOf('\ndiff --git ', REPEAT_LIMITS.patchBytes);
      const end = at > 0 ? at + 1 : 0;
      text = raw.subarray(0, end).toString('utf8');
      cutHunks = countHunks(raw, end);
    } else {
      text = raw.toString('utf8');
    }
    const bigSet = new Set(big);
    const analysis = analyse(text);
    if (big.length > MAX_EXCLUDES) {
      // Rare: filter the large files the pathspec did not exclude.
      const keep = analysis.hunks.map((h) => !bigSet.has(h.path));
      if (keep.some((k) => !k)) return this.filtered(text.split('\n'), bigSet, big.length, cutHunks);
    }
    const leftOut = new Set(bigSet);
    if (analysis.cutHunks > 0 && analysis.hunks.length) leftOut.add(analysis.hunks.at(-1)!.path);
    return { analysis, leftOut, skipped: { hunks: cutHunks, files: big.length } };
  }

  /** Drops the sections of large files from a patch and analyses the rest. */
  private filtered(lines: string[], big: Set<string>, bigCount: number, cutHunks: number): Analysed {
    const keep: string[] = [];
    let skip = false;
    for (const l of lines) {
      if (l.startsWith('diff --git ')) skip = [...big].some((p) => l.endsWith(` b/${p}`));
      if (!skip) keep.push(l);
    }
    const analysis = analyse(keep.join('\n'));
    const leftOut = new Set(big);
    if (analysis.cutHunks > 0 && analysis.hunks.length) leftOut.add(analysis.hunks.at(-1)!.path);
    return { analysis, leftOut, skipped: { hunks: cutHunks, files: bigCount } };
  }
}

/** Hunk headers in `buf` from byte `start` on. */
function countHunks(buf: Buffer, start: number): number {
  const needle = Buffer.from('\n@@ -');
  let n = 0;
  for (let at = buf.indexOf(needle, start); at !== -1; at = buf.indexOf(needle, at + needle.length)) n++;
  return n;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
