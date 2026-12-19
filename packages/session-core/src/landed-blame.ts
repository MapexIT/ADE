import { LANDED_BLAME_LIMITS, type BlameMatch, type LandedHunk, type LandingRecord, type TraceDetail, type TraceKind } from '@ade/contracts';
import type { DiffHunk } from './repeats.ts';

/**
 * RV-28 Blame after landing. Pure: the host hands in Git's output and ADE's landing records; nothing here calls Git.
 *
 * At landing, `landedHunks` keeps the added lines of the landed patch with the RV-17 origin of each. For blame,
 * `matchBlame` ties every blamed commit to a landing: by commit (a landing commit, or one of its commits), then by
 * patch-id (a commit whose patch is a landing's patch: squash, rebase or cherry-pick, made after that landing), then
 * by exact line content within the commit as a last resort. A line whose text more than one landing added says so
 * and names none; a line no landing explains is "Not from an ADE session". Nothing is ever guessed.
 */

// ------------------------------------------------------------------------------------------------ blame

export interface BlameEntry {
  /** 1-based line in the file now. */
  line: number;
  /** 1-based line in the blamed commit's version of the file. */
  origLine: number;
  hash: string;
  /** The file's path in the blamed commit (it may have been renamed since). */
  filename: string;
  author: string;
  /** Author time in seconds. */
  time: number;
  /** Committer time in seconds: when the commit was made, also for a rebased or cherry-picked one. */
  committed: number;
  summary: string;
  text: string;
}

const HEADER = /^([0-9a-f]{40,64}) (\d+) (\d+)(?: \d+)?$/;

/** Reads `git blame --porcelain`. Commit details come once per commit; CRLF line ends are dropped. */
export function parseBlamePorcelain(out: string, maxLines: number = LANDED_BLAME_LIMITS.blameLines): BlameEntry[] {
  const info = new Map<string, { author: string; time: number; committed: number; summary: string; filename: string }>();
  const entries: BlameEntry[] = [];
  let hash = '';
  let origLine = 0;
  let line = 0;
  for (const raw of out.split('\n')) {
    if (raw.startsWith('\t')) {
      const i = info.get(hash);
      if (!i) continue;
      if (entries.length >= maxLines) break;
      entries.push({ line, origLine, hash, filename: i.filename, author: i.author, time: i.time, committed: i.committed, summary: i.summary, text: raw.slice(1).replace(/\r$/, '') });
      continue;
    }
    const m = HEADER.exec(raw);
    if (m) {
      hash = m[1]!;
      origLine = Number(m[2]);
      line = Number(m[3]);
      if (!info.has(hash)) info.set(hash, { author: '', time: 0, committed: 0, summary: '', filename: '' });
      continue;
    }
    const i = info.get(hash);
    if (!i) continue;
    if (raw.startsWith('author ')) i.author = raw.slice(7);
    else if (raw.startsWith('author-time ')) i.time = Number(raw.slice(12)) || 0;
    else if (raw.startsWith('committer-time ')) i.committed = Number(raw.slice(15)) || 0;
    else if (raw.startsWith('summary ')) i.summary = raw.slice(8);
    else if (raw.startsWith('filename ')) i.filename = unquotePath(raw.slice(9));
  }
  return entries;
}

/** Git quotes a path with unusual characters in C style. */
function unquotePath(text: string): string {
  if (!text.startsWith('"') || !text.endsWith('"')) return text;
  const bytes: number[] = [];
  const body = text.slice(1, -1);
  const simple: Record<string, number> = { n: 10, t: 9, r: 13, '"': 34, '\\': 92, a: 7, b: 8, f: 12, v: 11 };
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    if (c !== '\\') {
      bytes.push(...new TextEncoder().encode(c));
      continue;
    }
    const next = body[i + 1] ?? '';
    if (/[0-7]/.test(next)) {
      bytes.push(parseInt(body.slice(i + 1, i + 4), 8));
      i += 3;
    } else {
      bytes.push(simple[next] ?? next.charCodeAt(0));
      i += 1;
    }
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

/** A blamed line that is not committed yet. */
export const isUncommitted = (hash: string) => /^0+$/.test(hash);

// ------------------------------------------------------------------------------------------------ landing

/** RV-17's answer for one landed line, which `landedHunks` folds into a short list of origins. */
export interface OriginKey {
  turnIndex: number | null;
  toolCallId: string | null;
  kind: TraceKind;
}

/**
 * The added lines of a landed patch (`git diff -U0`, parsed by `parseHunks`), each with the index of its origin in
 * `keys`, or -1 when the trace has no answer for it. At most `max` lines are kept; `truncated` says more landed.
 */
export function landedHunks(
  diff: readonly DiffHunk[],
  traceOf: (path: string, line: number) => OriginKey | null,
  max: number = LANDED_BLAME_LIMITS.lines,
): { hunks: LandedHunk[]; keys: OriginKey[]; truncated: boolean } {
  const keys: OriginKey[] = [];
  const index = new Map<string, number>();
  const hunks: LandedHunk[] = [];
  let kept = 0;
  let truncated = false;
  for (const h of diff) {
    if (!h.added.length) continue;
    if (kept >= max) {
      truncated = true;
      break;
    }
    const take = h.added.slice(0, max - kept);
    if (take.length < h.added.length) truncated = true;
    const origins = take.map((_, i) => {
      const o = traceOf(h.path, h.newStart + i);
      if (!o) return -1;
      const key = `${o.turnIndex}\n${o.toolCallId ?? ''}\n${o.kind}`;
      let at = index.get(key);
      if (at === undefined) {
        at = keys.length;
        keys.push({ turnIndex: o.turnIndex, toolCallId: o.toolCallId, kind: o.kind });
        index.set(key, at);
      }
      return at;
    });
    hunks.push({ path: h.path, start: h.newStart, lines: take.map((l) => l.replace(/\r$/, '')), origins });
    kept += take.length;
  }
  return { hunks, keys, truncated };
}

/** A prompt in one short line: whitespace folded, cut at `max` characters. */
export function shortPrompt(prompt: string | null, max: number = LANDED_BLAME_LIMITS.prompt): string | null {
  const text = (prompt ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return null;
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/** The approval behind an edit in words, from RV-17's trace detail; null when no approval was asked in the turn. */
export function approvalText(permissions: TraceDetail['permissions']): string | null {
  const first = permissions[0];
  if (!first) return null;
  const more = permissions.length > 1 ? ` (and ${permissions.length - 1} more)` : '';
  return `${first.forToolCall ? '' : 'Earlier in the turn: '}${first.title}: ${first.decision}, by ${first.decidedBy}${more}`;
}

// ------------------------------------------------------------------------------------------------ matching

export interface MatchedLine {
  entry: BlameEntry;
  match: BlameMatch;
  /** Index into the landings given to `matchBlame`, or null. */
  landing: number | null;
  /** Index into that landing's origins, or null: "Turn unknown". */
  origin: number | null;
}

/** A rebased or cherry-picked commit is made after its landing; this much clock difference is allowed. */
export const LANDING_SLACK_S = 120;

const seconds = (iso: string) => Math.floor(Date.parse(iso) / 1000);

/** A line that says something: blank lines, lone brackets and the like would match any landing. */
export function meaningfulLine(text: string): boolean {
  const t = text.trim();
  return t.length >= 3 && /[\p{L}\p{N}]/u.test(t);
}

/** The added lines of a landing in these paths, as [line, text, origin]. */
function addedIn(l: LandingRecord, paths: ReadonlySet<string>): [number, string, number][] {
  const out: [number, string, number][] = [];
  for (const h of l.hunks) {
    if (!paths.has(h.path)) continue;
    h.lines.forEach((text, i) => out.push([h.start + i, text, h.origins[i] ?? -1]));
  }
  return out;
}

/**
 * The origin of a line inside a landing it is known to come from. `exact`: the blamed commit is the landing commit,
 * so the line number in the commit is the line number that landed. Otherwise only the text counts, and two landed
 * lines with the same text from different turns give no answer.
 */
function originIn(added: [number, string, number][], origLine: number, text: string, exact: boolean): number | null {
  const same = added.filter(([, t]) => t === text);
  if (!same.length) return null;
  if (exact) {
    const hit = same.find(([n]) => n === origLine);
    if (hit) return hit[2] < 0 ? null : hit[2];
  }
  const origins = new Set(same.map(([, , o]) => o));
  if (origins.size !== 1) return null;
  const o = same[0]![2];
  return o < 0 ? null : o;
}

/** The newest of several landings (records carry ISO times). */
function newest(ids: number[], landings: readonly LandingRecord[]): number | null {
  if (!ids.length) return null;
  return ids.reduce((a, b) => (landings[b]!.landedAt > landings[a]!.landedAt ? b : a));
}

/**
 * Ties every blamed line of `path` to a landing of `landings`. `patchIds` holds the `git patch-id --stable` of the
 * blamed commits that have one. Lines not committed yet are matched by content only, against every landing.
 */
export function matchBlame(path: string, entries: readonly BlameEntry[], patchIds: ReadonlyMap<string, string>, landings: readonly LandingRecord[]): MatchedLine[] {
  const byHash = new Map<string, BlameEntry[]>();
  for (const e of entries) {
    const list = byHash.get(e.hash);
    if (list) list.push(e);
    else byHash.set(e.hash, [e]);
  }
  const out = new Map<BlameEntry, MatchedLine>();
  const pathsOf = (e: BlameEntry) => new Set([path, e.filename].filter(Boolean));
  for (const [hash, group] of byHash) {
    const uncommitted = isUncommitted(hash);
    const committed = group[0]!.committed;
    // A landing can only explain a commit made after it, or lines not committed yet.
    const eligible = (l: LandingRecord) => uncommitted || !committed || seconds(l.landedAt) <= committed + LANDING_SLACK_S;
    let landing: number | null = null;
    let match: BlameMatch = 'none';
    if (!uncommitted) {
      landing = newest(
        landings.flatMap((l, i) => (l.commit === hash || l.commits.includes(hash) ? [i] : [])),
        landings,
      );
      if (landing !== null) match = 'commit';
      const pid = patchIds.get(hash);
      if (landing === null && pid) {
        landing = newest(
          landings.flatMap((l, i) => (l.patchId === pid && eligible(l) ? [i] : [])),
          landings,
        );
        if (landing !== null) match = 'patch-id';
      }
    }
    if (landing !== null) {
      const l = landings[landing]!;
      for (const e of group) out.set(e, { entry: e, match, landing, origin: originIn(addedIn(l, pathsOf(e)), e.origLine, e.text, match === 'commit') });
      continue;
    }
    // Last resort: the exact text of the line, among the lines each eligible landing added to this file.
    const candidates = (e: BlameEntry) => {
      const paths = pathsOf(e);
      return landings.flatMap((l, i) => (eligible(l) && l.hunks.some((h) => paths.has(h.path) && h.lines.includes(e.text)) ? [i] : []));
    };
    const cands = new Map(group.map((e) => [e, candidates(e)]));
    // Landings that alone explain some meaningful line of this commit: they settle lines more than one landing added.
    const sure = new Set<number>();
    for (const e of group) if (meaningfulLine(e.text) && cands.get(e)!.length === 1) sure.add(cands.get(e)![0]!);
    for (const e of group) {
      const c = cands.get(e)!;
      const among = c.length > 1 || !meaningfulLine(e.text) ? c.filter((i) => sure.has(i)) : c;
      if (among.length === 1) {
        const i = among[0]!;
        out.set(e, { entry: e, match: 'line-content', landing: i, origin: originIn(addedIn(landings[i]!, pathsOf(e)), e.origLine, e.text, false) });
      } else if (c.length > 1 && meaningfulLine(e.text)) out.set(e, { entry: e, match: 'several', landing: null, origin: null });
      else out.set(e, { entry: e, match: 'none', landing: null, origin: null });
    }
  }
  return entries.map((e) => out.get(e)!);
}
