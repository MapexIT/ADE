import { REPEAT_LIMITS, type RepeatGroup, type RepeatGroupState, type RepeatKind, type RepeatOdd, type RepeatPlace, type RepeatsView } from '@ade/contracts';
import { shortHash } from './sensitive/model.ts';

/**
 * RV-23: Repeated changes. Groups the hunks of a session diff (`git diff -U0 -M`) that make the same edit, computed
 * from the text alone with no model call, so it is the same for every agent. Pure: the host hands in the patch text
 * and the review events; nothing here calls Git.
 *
 * A hunk's edit shape is the sorted set of distinct token replacements a token-level diff (Myers, the same algorithm
 * as RV-17's line diff) finds between its removed and added lines. Equal shapes are one group. Cost is bounded by the
 * limits: at most 4 000 hunks of at most 400 tokens a side, each diffed once, then hashed into buckets.
 */

// ------------------------------------------------------------------------------------------------ patch

export interface DiffHunk {
  path: string;
  /** Position of this hunk in its file, from 0. */
  index: number;
  /** First line on each side as Git reports it; with no lines on a side it is the line before the change. */
  oldStart: number;
  newStart: number;
  removed: string[];
  added: string[];
}

export interface ParsedPatch {
  hunks: DiffHunk[];
  /** Hunks beyond the limit, counted and not kept. */
  cutHunks: number;
  /** Files Git reports as binary. */
  binaryFiles: number;
}

const HUNK_HEAD = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/** Parses `git diff -U0` output into hunks. Paths come from the `+++` line (or `---` for a deleted file). */
export function parseHunks(patch: string, maxHunks: number = REPEAT_LIMITS.hunks): ParsedPatch {
  const lines = patch.split('\n');
  const hunks: DiffHunk[] = [];
  let cutHunks = 0;
  let binaryFiles = 0;
  let oldPath: string | null = null;
  let path: string | null = null;
  let index = 0;
  let cur: DiffHunk | null = null;
  let leftOld = 0;
  let leftNew = 0;
  for (const line of lines) {
    if (cur && (leftOld > 0 || leftNew > 0)) {
      if (line.startsWith('-') && leftOld > 0) {
        cur.removed.push(line.slice(1));
        leftOld--;
        continue;
      }
      if (line.startsWith('+') && leftNew > 0) {
        cur.added.push(line.slice(1));
        leftNew--;
        continue;
      }
      if (line.startsWith('\\')) continue;
      leftOld = leftNew = 0; // malformed: stop reading this hunk
    }
    if (line.startsWith('\\')) continue;
    if (line.startsWith('diff --git ')) {
      oldPath = path = null;
      index = 0;
      cur = null;
      continue;
    }
    if (line.startsWith('--- ')) {
      oldPath = stripSide(line.slice(4));
      continue;
    }
    if (line.startsWith('+++ ')) {
      path = stripSide(line.slice(4)) ?? oldPath;
      continue;
    }
    if (line.startsWith('Binary files ')) {
      binaryFiles++;
      continue;
    }
    const m = HUNK_HEAD.exec(line);
    if (m && path) {
      const oldCount = m[2] === undefined ? 1 : Number(m[2]);
      const newCount = m[4] === undefined ? 1 : Number(m[4]);
      if (hunks.length >= maxHunks) {
        cutHunks++;
        cur = null;
        continue;
      }
      cur = { path, index: index++, oldStart: Number(m[1]), newStart: Number(m[3]), removed: [], added: [] };
      hunks.push(cur);
      leftOld = oldCount;
      leftNew = newCount;
    }
  }
  return { hunks, cutHunks, binaryFiles };
}

/** `a/path`, `b/path`, a C-quoted path, or null for `/dev/null`. */
function stripSide(raw: string): string | null {
  const text = raw.replace(/\t$/, '');
  if (text === '/dev/null') return null;
  const unq = text.startsWith('"') ? unquote(text) : text;
  return /^[ab]\//.test(unq) ? unq.slice(2) : unq;
}

/** Git's C-style quoting: `\t`, `\n`, `\"`, `\\` and octal bytes, decoded as UTF-8. */
function unquote(text: string): string {
  const body = text.slice(1, text.endsWith('"') ? -1 : undefined);
  const bytes: number[] = [];
  const esc: Record<string, number> = { n: 10, t: 9, r: 13, '"': 34, '\\': 92, a: 7, b: 8, f: 12, v: 11 };
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    if (c === '\\' && i + 1 < body.length) {
      const o = /^[0-7]{3}/.exec(body.slice(i + 1));
      if (o) {
        bytes.push(parseInt(o[0], 8));
        i += 3;
        continue;
      }
      const e = esc[body[i + 1]!];
      if (e !== undefined) {
        bytes.push(e);
        i++;
        continue;
      }
    }
    bytes.push(...new TextEncoder().encode(c));
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

// ------------------------------------------------------------------------------------------------ tokens

export interface CodeToken {
  text: string;
  /** Line within the side, from 0, and character range within that line. */
  line: number;
  start: number;
  end: number;
}

/** Identifiers (Unicode letters, `_`, `$`), numbers, string literals and single punctuation characters; whitespace dropped. */
const TOKEN = /[\p{L}\p{M}_$][\p{L}\p{M}\p{N}_$]*|\p{N}[\p{L}\p{N}_.]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\S/gu;
const IDENT = /^[\p{L}\p{M}_$][\p{L}\p{M}\p{N}_$]*$/u;

export const isIdentifier = (text: string) => IDENT.test(text);

/** The tokens of each line, with positions. */
export function lex(lines: readonly string[]): CodeToken[] {
  const out: CodeToken[] = [];
  lines.forEach((l, line) => {
    for (const m of l.matchAll(TOKEN)) out.push({ text: m[0], line, start: m.index, end: m.index + m[0].length });
  });
  return out;
}

export const tokens = (text: string): string[] => lex(text.split('\n')).map((t) => t.text);

/** Tokens as one string: a space only between two word-like tokens, so `a.b(c)` stays readable. */
export function joinTokens(list: readonly string[]): string {
  let out = '';
  for (const t of list) {
    if (out && /[\p{L}\p{N}_$"'`]$/u.test(out) && /^[\p{L}\p{N}_$"'`]/u.test(t)) out += ' ';
    out += t;
  }
  return out;
}

/** One replaced run: tokens `[a0, a1)` of the old side became `[b0, b1)` of the new side (either may be empty). */
export interface TokenEdit {
  a0: number;
  a1: number;
  b0: number;
  b1: number;
}

/**
 * The replaced runs between two token lists (a minimal token diff), or null when a side has more than `cap` tokens or
 * the diff needs more than `maxD` inserted and deleted tokens. Adjacent replacements are one run.
 */
export function tokenEdits(a: readonly string[], b: readonly string[], cap: number = REPEAT_LIMITS.tokens, maxD: number = REPEAT_LIMITS.editTokens): TokenEdit[] | null {
  if (a.length > cap || b.length > cap) return null;
  const match = boundedMatch(a, b, maxD);
  if (!match) return null;
  const out: TokenEdit[] = [];
  let ai = 0;
  let bi = 0;
  for (let j = 0; j <= b.length; j++) {
    const i = j < b.length ? match[j]! : a.length;
    if (j < b.length && i === -1) continue;
    if (i > ai || j > bi) out.push({ a0: ai, a1: i, b0: bi, b1: j });
    ai = i + 1;
    bi = j + 1;
  }
  return out;
}

/**
 * Myers' greedy O((N+M)D) diff, stopped once D passes `maxD`: for each item of `b`, the index of the item of `a` it
 * is matched to, or -1. RV-17's `matchLines` is the unbounded, linear-space form of the same algorithm; a bound keeps
 * a large diff of rewritten hunks from costing N times M each.
 */
export function boundedMatch(a: readonly string[], b: readonly string[], maxD: number): Int32Array | null {
  const ids = new Map<string, number>();
  const id = (s: string) => {
    let v = ids.get(s);
    if (v === undefined) ids.set(s, (v = ids.size));
    return v;
  };
  const A = Int32Array.from(a, id);
  const B = Int32Array.from(b, id);
  const n = A.length;
  const m = B.length;
  const out = new Int32Array(m).fill(-1);
  const max = Math.min(maxD, n + m);
  const off = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  for (let d = 0; d <= max; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1]! < v[off + k + 1]!) ? v[off + k + 1]! : v[off + k - 1]! + 1;
      let y = x - k;
      while (x < n && y < m && A[x] === B[y]) {
        x++;
        y++;
      }
      v[off + k] = x;
      if (x >= n && y >= m) {
        // Walk back through the saved fronts, recording the diagonal (matched) steps.
        let cx = n;
        let cy = m;
        for (let dd = d; dd > 0; dd--) {
          const pv = trace[dd]!;
          const ck = cx - cy;
          const pk = ck === -dd || (ck !== dd && pv[off + ck - 1]! < pv[off + ck + 1]!) ? ck + 1 : ck - 1;
          const px = pv[off + pk]!;
          const py = px - pk;
          // The snake starts just after the edit: below (px, py) for an insertion, right of it for a deletion.
          const sx = pk === ck + 1 ? px : px + 1;
          while (cx > sx) out[--cy] = --cx;
          cx = px;
          cy = py;
        }
        while (cx > 0 && cy > 0) out[--cy] = --cx;
        return out;
      }
    }
  }
  return null;
}

// ------------------------------------------------------------------------------------------------ shapes

export type EditShape =
  | { type: 'formatting' }
  | { type: 'added' | 'removed'; key: string }
  | { type: 'edit'; edits: { from: string; to: string }[]; keys: string[]; runs: TokenEdit[]; old: CodeToken[]; new: CodeToken[] };

const editKey = (from: string, to: string) => `${from}\u0001${to}`;

/** A hunk's edit shape, or null when it is too large to shape (more than 400 tokens on a side, or a rewrite of more than 64 tokens). */
export function shapeOf(hunk: Pick<DiffHunk, 'removed' | 'added'>, cap: number = REPEAT_LIMITS.tokens): EditShape | null {
  const old = lex(hunk.removed);
  const neu = lex(hunk.added);
  if (old.length > cap || neu.length > cap) return null;
  if (old.length === neu.length && old.every((t, i) => t.text === neu[i]!.text)) return { type: 'formatting' };
  if (!hunk.added.length) return { type: 'removed', key: joinTokens(old.map((t) => t.text)) };
  if (!hunk.removed.length) return { type: 'added', key: joinTokens(neu.map((t) => t.text)) };
  if (editLowerBound(old, neu) > REPEAT_LIMITS.editTokens) return null;
  const runs = slideToLines(
    tokenEdits(
      old.map((t) => t.text),
      neu.map((t) => t.text),
      cap,
    )!,
    old,
    neu,
  );
  const seen = new Map<string, { from: string; to: string }>();
  for (const r of runs) {
    const from = joinTokens(old.slice(r.a0, r.a1).map((t) => t.text));
    const to = joinTokens(neu.slice(r.b0, r.b1).map((t) => t.text));
    seen.set(editKey(from, to), { from, to });
  }
  const keys = [...seen.keys()].sort();
  return { type: 'edit', edits: keys.map((k) => seen.get(k)!), keys, runs, old, new: neu };
}

/**
 * The fewest tokens any diff must insert or delete: the difference of the two token multisets. Linear, so a hunk that
 * is a rewrite rather than an edit is turned away before the token diff, which keeps the worst case of a large diff
 * bounded.
 */
export function editLowerBound(a: readonly { text: string }[], b: readonly { text: string }[]): number {
  const counts = new Map<string, number>();
  for (const t of a) counts.set(t.text, (counts.get(t.text) ?? 0) + 1);
  for (const t of b) counts.set(t.text, (counts.get(t.text) ?? 0) - 1);
  let n = 0;
  for (const v of counts.values()) n += Math.abs(v);
  return n;
}

/**
 * A pure insertion or deletion can often sit in several places (`f(a);` + `g(a);` can be read as inserting `);g(a`).
 * Slides each such run within its gap to start on a line of its own when it can, so whole added or removed lines are
 * described as lines and the same edit always gets the same description.
 */
function slideToLines(runs: TokenEdit[], old: readonly CodeToken[], neu: readonly CodeToken[]): TokenEdit[] {
  const lineStart = (toks: readonly CodeToken[], p: number) => p === 0 || p >= toks.length || toks[p - 1]!.line !== toks[p]!.line;
  return runs.map((r, i) => {
    const insert = r.a0 === r.a1 && r.b1 > r.b0;
    const remove = r.b0 === r.b1 && r.a1 > r.a0;
    if (!insert && !remove) return r;
    const toks = insert ? neu : old;
    const lo = insert ? r.b0 : r.a0;
    const hi = insert ? r.b1 : r.a1;
    const prev = runs[i - 1];
    const next = runs[i + 1];
    const minLo = insert ? Math.max(prev ? prev.b1 : 0, lo - (r.a0 - (prev ? prev.a1 : 0))) : Math.max(prev ? prev.a1 : 0, lo - (r.b0 - (prev ? prev.b1 : 0)));
    const maxHi = insert ? Math.min(next ? next.b0 : neu.length, hi + ((next ? next.a0 : old.length) - r.a1)) : Math.min(next ? next.a0 : old.length, hi + ((next ? next.b0 : neu.length) - r.b1));
    let start = lo;
    while (start > minLo && toks[start - 1]!.text === toks[start - 1 + (hi - lo)]!.text) start--;
    let best = start;
    for (let p = start; p + (hi - lo) <= maxHi; p++) {
      if (p > start && toks[p - 1]!.text !== toks[p - 1 + (hi - lo)]!.text) break;
      if (lineStart(toks, p) && lineStart(toks, p + (hi - lo))) {
        best = p;
        break;
      }
    }
    const shift = best - lo;
    return { a0: r.a0 + shift, a1: r.a1 + shift, b0: r.b0 + shift, b1: r.b1 + shift };
  });
}

// ------------------------------------------------------------------------------------------------ groups

export interface RepeatBucket {
  id: string;
  kind: RepeatKind;
  replacements: { from: string; to: string }[];
  sample: string;
  /** Indexes into the hunk list. */
  hunks: number[];
  /** Moved unchanged: pairs found. */
  blocks: number;
  /** The edit keys a Not quite the same hunk must contain (replacement and same edit only). */
  keys: string[];
}

export interface RepeatAnalysis {
  hunks: DiffHunk[];
  shapes: (EditShape | null)[];
  groups: RepeatBucket[];
  /** Place id of every hunk, grouped or not. */
  ids: string[];
  /** Group index of every hunk, or -1. */
  groupOf: Int32Array;
  cutHunks: number;
  binaryFiles: number;
}

const changed = (h: DiffHunk) => h.removed.length + h.added.length;
const firstLine = (lines: readonly string[]) => (lines.find((l) => l.trim()) ?? '').trim().slice(0, 400);

/** Pairs of a removed block (3 lines or more) and an added block elsewhere with the same tokens: [removed, added]. */
export function moves(hunks: readonly DiffHunk[], shapes: readonly (EditShape | null)[]): [number, number][] {
  const removed = new Map<string, number[]>();
  shapes.forEach((s, i) => {
    if (s?.type === 'removed' && hunks[i]!.removed.length >= 3 && s.key) removed.set(s.key, [...(removed.get(s.key) ?? []), i]);
  });
  const out: [number, number][] = [];
  shapes.forEach((s, i) => {
    if (s?.type !== 'added' || hunks[i]!.added.length < 3 || !s.key) return;
    const from = removed.get(s.key);
    const r = from?.shift();
    if (r !== undefined) out.push([r, i]);
  });
  return out;
}

/** Buckets equal shapes into groups (3 places at least; Formatting only 3 changed lines; Moved unchanged one pair). */
export function groupHunks(hunks: readonly DiffHunk[], shapes: readonly (EditShape | null)[]): RepeatBucket[] {
  const used = new Set<number>();
  const groups: RepeatBucket[] = [];
  const pairs = moves(hunks, shapes);
  if (pairs.length) {
    const list = pairs.flatMap(([r, a]) => [r, a]).sort((x, y) => x - y);
    for (const i of list) used.add(i);
    groups.push({ id: shortHash('moved'), kind: 'moved', replacements: [], sample: firstLine(hunks[pairs[0]![0]]!.removed), hunks: list, blocks: pairs.length, keys: [] });
  }
  const buckets = new Map<string, number[]>();
  shapes.forEach((s, i) => {
    if (!s || used.has(i)) return;
    const key = s.type === 'formatting' ? 'formatting' : s.type === 'edit' ? `${s.keys.length > 3 ? 'same-edit' : 'replacement'}\n${s.keys.join('\n')}` : `${s.type}\n${s.key}`;
    if (s.type !== 'formatting' && s.type !== 'edit' && !s.key) return;
    buckets.set(key, [...(buckets.get(key) ?? []), i]);
  });
  for (const [key, list] of buckets) {
    const s = shapes[list[0]!]!;
    if (s.type === 'formatting') {
      if (list.reduce((n, i) => n + changed(hunks[i]!), 0) < REPEAT_LIMITS.minPlaces) continue;
      groups.push({ id: shortHash(key), kind: 'formatting', replacements: [], sample: '', hunks: list, blocks: 0, keys: [] });
      continue;
    }
    if (list.length < REPEAT_LIMITS.minPlaces) continue;
    if (s.type === 'edit') {
      const kind = s.keys.length > 3 ? 'same-edit' : 'replacement';
      groups.push({ id: shortHash(key), kind, replacements: s.edits.slice(0, 50), sample: '', hunks: list, blocks: 0, keys: s.keys });
    } else {
      const h = hunks[list[0]!]!;
      groups.push({ id: shortHash(key), kind: s.type === 'added' ? 'line-added' : 'line-removed', replacements: [], sample: firstLine(s.type === 'added' ? h.added : h.removed), hunks: list, blocks: 0, keys: [] });
    }
  }
  const lines = (g: RepeatBucket) => g.hunks.reduce((n, i) => n + changed(hunks[i]!), 0);
  return groups.sort((a, b) => lines(b) - lines(a) || a.hunks.length - b.hunks.length || (a.id < b.id ? -1 : 1));
}

/** Normalised text of a side: lines joined with `\n`, a trailing `\r` dropped, so CRLF and LF checkouts agree. */
const norm = (lines: readonly string[]) => lines.map((l) => l.replace(/\r$/, '')).join('\n');

/** A place id: path, normalised old and new text and the occurrence of that pair in the file. */
export function placeId(path: string, oldText: string, newText: string, occurrence: number): string {
  return `p${shortHash(`${path}\u0000${oldText}\u0000${newText}\u0000${occurrence}`)}`;
}

/** Place ids of every hunk, in order. */
export function placeIds(hunks: readonly DiffHunk[]): string[] {
  const seen = new Map<string, number>();
  return hunks.map((h) => {
    const o = norm(h.removed);
    const n = norm(h.added);
    const k = `${h.path}\u0000${o}\u0000${n}`;
    const occ = seen.get(k) ?? 0;
    seen.set(k, occ + 1);
    return placeId(h.path, o, n, occ);
  });
}

/** Parses, shapes and groups a patch. The expensive half of RV-23; the host caches it per base and tree. */
export function analyse(patch: string, maxHunks: number = REPEAT_LIMITS.hunks): RepeatAnalysis {
  const parsed = parseHunks(patch, maxHunks);
  const shapes = parsed.hunks.map((h) => shapeOf(h));
  const groups = groupHunks(parsed.hunks, shapes);
  const groupOf = new Int32Array(parsed.hunks.length).fill(-1);
  groups.forEach((g, gi) => g.hunks.forEach((i) => (groupOf[i] = gi)));
  return { hunks: parsed.hunks, shapes, groups, ids: placeIds(parsed.hunks), groupOf, cutHunks: parsed.cutHunks, binaryFiles: parsed.binaryFiles };
}

// ------------------------------------------------------------------------------------------------ odd ones

const quote = (s: string) => `\`${s.length > 40 ? `${s.slice(0, 39)}…` : s}\``;

/** "also changes `timeout` to `timeoutMs`", "also adds 2 lines", "also removes `x` and 1 more change". */
export function describeExtra(shape: Extract<EditShape, { type: 'edit' }>, extraKeys: ReadonlySet<string>): string {
  const parts: string[] = [];
  const done = new Set<string>();
  for (const r of shape.runs) {
    const from = joinTokens(shape.old.slice(r.a0, r.a1).map((t) => t.text));
    const to = joinTokens(shape.new.slice(r.b0, r.b1).map((t) => t.text));
    const k = editKey(from, to);
    if (!extraKeys.has(k) || done.has(k)) continue;
    done.add(k);
    // Lines whose every token is in the run: whole lines added or removed.
    const whole = (all: CodeToken[], lo: number, hi: number) => {
      const inside = new Set(all.slice(lo, hi).map((t) => t.line));
      for (let i = 0; i < all.length; i++) if ((i < lo || i >= hi) && inside.has(all[i]!.line)) inside.delete(all[i]!.line);
      return inside.size;
    };
    const addLines = whole(shape.new, r.b0, r.b1);
    const delLines = whole(shape.old, r.a0, r.a1);
    if (addLines > 1 && delLines === 0) parts.push(`adds ${addLines} lines`);
    else if (delLines > 1 && addLines === 0) parts.push(`removes ${delLines} lines`);
    else if (!from) parts.push(`adds ${quote(to)}`);
    else if (!to) parts.push(`removes ${quote(from)}`);
    else parts.push(`changes ${quote(from)} to ${quote(to)}`);
  }
  const shown = parts.slice(0, 2);
  const more = parts.length - shown.length;
  return `also ${shown.join(' and ')}${more ? ` and ${more} more change${more === 1 ? '' : 's'}` : ''}`;
}

/** Hunks whose shape contains all of a group's replacements and at least one more. Never places of the group. */
export function oddOnes(group: RepeatBucket, shapes: readonly (EditShape | null)[], byKey?: ReadonlyMap<string, number[]>): { hunk: number; extra: string }[] {
  if (group.kind !== 'replacement' && group.kind !== 'same-edit') return [];
  const own = new Set(group.hunks);
  const want = new Set(group.keys);
  const candidates = byKey ? (group.keys.map((k) => byKey.get(k) ?? []).sort((a, b) => a.length - b.length)[0] ?? []) : shapes.map((_, i) => i);
  const out: { hunk: number; extra: string }[] = [];
  for (const i of candidates) {
    const s = shapes[i];
    if (own.has(i) || s?.type !== 'edit' || s.keys.length <= want.size) continue;
    if (!group.keys.every((k) => s.keys.includes(k))) continue;
    out.push({ hunk: i, extra: describeExtra(s, new Set(s.keys.filter((k) => !want.has(k)))) });
  }
  return out;
}

/** Edit key to the hunks whose shape has it, for fast odd-one look-ups. */
export function keyIndex(shapes: readonly (EditShape | null)[]): Map<string, number[]> {
  const out = new Map<string, number[]>();
  shapes.forEach((s, i) => {
    if (s?.type === 'edit') for (const k of s.keys) out.set(k, [...(out.get(k) ?? []), i]);
  });
  return out;
}

// ------------------------------------------------------------------------------------------------ coverage and rest

/** Changed lines in groups and in all analysed hunks. */
export function coverage(a: Pick<RepeatAnalysis, 'hunks' | 'groupOf'>): { coveredLines: number; changedLines: number } {
  let coveredLines = 0;
  let changedLines = 0;
  a.hunks.forEach((h, i) => {
    changedLines += changed(h);
    if (a.groupOf[i]! >= 0) coveredLines += changed(h);
  });
  return { coveredLines, changedLines };
}

/** The line a hunk is opened at in the diff: its first new line, or where its lines were removed. */
export const hunkLine = (h: DiffHunk) => Math.max(1, h.added.length ? h.newStart : h.newStart + 1);

/** For each file with grouped changes, the lines of its changes outside every group (empty: all in groups). */
export function fileRest(a: Pick<RepeatAnalysis, 'hunks' | 'groupOf'>): { path: string; lines: number[] }[] {
  const files = new Map<string, { grouped: boolean; lines: number[] }>();
  a.hunks.forEach((h, i) => {
    const f = files.get(h.path) ?? { grouped: false, lines: [] };
    if (a.groupOf[i]! >= 0) f.grouped = true;
    else f.lines.push(hunkLine(h));
    files.set(h.path, f);
  });
  return [...files].filter(([, f]) => f.grouped).map(([path, f]) => ({ path, lines: f.lines }));
}

// ------------------------------------------------------------------------------------------------ review state

export interface RepeatsReviewed {
  groupId: string;
  placeIds: readonly string[];
  on: boolean;
  filesMarked: readonly string[];
}

/**
 * Reviewed place ids, groups whose last event marked them, the RV-15 file marks groups made, and per group the place
 * ids it marked that are still reviewed, rebuilt from `repeats.reviewed` events in order.
 */
export function reviewFold(events: readonly RepeatsReviewed[]): { reviewed: Set<string>; marked: Set<string>; filesMarked: Set<string>; byGroup: Map<string, Set<string>> } {
  const reviewed = new Set<string>();
  const marked = new Set<string>();
  const filesMarked = new Set<string>();
  const byGroup = new Map<string, Set<string>>();
  for (const e of events) {
    const mine = byGroup.get(e.groupId) ?? new Set<string>();
    byGroup.set(e.groupId, mine);
    for (const id of e.placeIds) {
      if (e.on) {
        reviewed.add(id);
        mine.add(id);
      } else {
        reviewed.delete(id);
        for (const set of byGroup.values()) set.delete(id);
      }
    }
    for (const f of e.filesMarked) {
      if (e.on) filesMarked.add(f);
      else filesMarked.delete(f);
    }
    if (e.on) marked.add(e.groupId);
    else marked.delete(e.groupId);
  }
  return { reviewed, marked, filesMarked, byGroup };
}

/** Place ids a group marked that are no longer among its places: the places that changed since review. */
export function stalePlaces(byGroup: ReadonlyMap<string, ReadonlySet<string>>, groupId: string, current: ReadonlySet<string>): string[] {
  return [...(byGroup.get(groupId) ?? [])].filter((id) => !current.has(id));
}

/** Files whose every analysed hunk is a reviewed place. Files with left-out parts never qualify. */
export function fullyReviewed(a: Pick<RepeatAnalysis, 'hunks' | 'ids'>, reviewed: ReadonlySet<string>, leftOut: ReadonlySet<string> = new Set()): Set<string> {
  const ok = new Map<string, boolean>();
  a.hunks.forEach((h, i) => ok.set(h.path, (ok.get(h.path) ?? true) && reviewed.has(a.ids[i]!)));
  return new Set([...ok].filter(([p, v]) => v && !leftOut.has(p)).map(([p]) => p));
}

const clip = (s: string) => (s.length > REPEAT_LIMITS.placeText ? s.slice(0, REPEAT_LIMITS.placeText) : s);

/** Character ranges of tokens `[from, to)` in the side's text joined with `\n`. */
function ranges(lines: readonly string[], toks: readonly CodeToken[], from: number, to: number): [number, number][] {
  const offsets: number[] = [];
  let at = 0;
  for (const l of lines) {
    offsets.push(at);
    at += l.length + 1;
  }
  const out: [number, number][] = [];
  for (let i = from; i < to && out.length < 400; i++) {
    const t = toks[i]!;
    const s = offsets[t.line]! + t.start;
    const e = offsets[t.line]! + t.end;
    if (e <= REPEAT_LIMITS.placeText) out.push([s, e]);
  }
  return out;
}

function place(a: RepeatAnalysis, i: number, reviewed: ReadonlySet<string>, keys?: ReadonlySet<string>): RepeatPlace {
  const h = a.hunks[i]!;
  const s = a.shapes[i];
  const marks: RepeatPlace['marks'] = { old: [], new: [] };
  if (s?.type === 'edit') {
    for (const r of s.runs) {
      if (keys) {
        const k = editKey(joinTokens(s.old.slice(r.a0, r.a1).map((t) => t.text)), joinTokens(s.new.slice(r.b0, r.b1).map((t) => t.text)));
        if (!keys.has(k)) continue;
      }
      marks.old.push(...ranges(h.removed, s.old, r.a0, r.a1));
      marks.new.push(...ranges(h.added, s.new, r.b0, r.b1));
    }
    marks.old = marks.old.slice(0, 400);
    marks.new = marks.new.slice(0, 400);
  }
  return {
    id: a.ids[i]!,
    path: h.path,
    oldLine: h.removed.length ? h.oldStart : 0,
    newLine: h.added.length ? h.newStart : 0,
    oldText: clip(norm(h.removed)),
    newText: clip(norm(h.added)),
    marks,
    reviewed: reviewed.has(a.ids[i]!),
  };
}

export interface RepeatViewInputs {
  reviewed: ReadonlySet<string>;
  marked: ReadonlySet<string>;
  /** Per group, the place ids it marked that are still reviewed (from `reviewFold`). */
  byGroup?: ReadonlyMap<string, ReadonlySet<string>>;
  /** Files RV-15 already shows as Reviewed: a group never claims to finish them. */
  reviewedFiles: ReadonlySet<string>;
  /** Files with parts left out of the analysis (binary, large or beyond the limits). */
  leftOut?: ReadonlySet<string>;
  /** Hunks and files left out before parsing (the 4 MB cut and large files). */
  skipped?: { hunks: number; files: number };
  tree: string;
}

/** The renderer's view of an analysis with the current review state applied. Cheap: no diffing happens here. */
export function repeatsView(a: RepeatAnalysis, input: RepeatViewInputs): RepeatsView {
  const byKey = keyIndex(a.shapes);
  const leftOut = input.leftOut ?? new Set<string>();
  // Per file: hunks not yet reviewed, so a group's "finishes" count costs only its own places.
  const open = new Map<string, number>();
  a.hunks.forEach((h, i) => {
    if (!input.reviewed.has(a.ids[i]!)) open.set(h.path, (open.get(h.path) ?? 0) + 1);
    else if (!open.has(h.path)) open.set(h.path, 0);
  });
  const groups: RepeatGroup[] = a.groups.map((g) => {
    const keys = g.keys.length ? new Set(g.keys) : undefined;
    const places = g.hunks.map((i) => place(a, i, input.reviewed, keys));
    const stale = input.byGroup ? stalePlaces(input.byGroup, g.id, new Set(places.map((p) => p.id))).length : 0;
    const unreviewed = places.filter((p) => !p.reviewed).length;
    const marked = input.marked.has(g.id);
    const state: RepeatGroupState = marked && (stale > 0 || unreviewed > 0) ? 'changed-since' : unreviewed === 0 ? 'reviewed' : 'not-reviewed';
    const closing = new Map<string, number>();
    for (const p of places) if (!p.reviewed) closing.set(p.path, (closing.get(p.path) ?? 0) + 1);
    const finishes = [...closing].filter(([path, n]) => open.get(path) === n && !leftOut.has(path) && !input.reviewedFiles.has(path)).length;
    const odd = oddOnes(g, a.shapes, byKey);
    const oddRows: RepeatOdd[] = odd.slice(0, REPEAT_LIMITS.odd).map(({ hunk, extra }) => {
      const h = a.hunks[hunk]!;
      return { path: h.path, newLine: hunkLine(h), oldText: clip(norm(h.removed)), newText: clip(norm(h.added)), extra };
    });
    const ident = g.kind === 'replacement' && g.replacements.length === 1 && isIdentifier(g.replacements[0]!.from) && isIdentifier(g.replacements[0]!.to);
    return {
      id: g.id,
      kind: g.kind,
      replacements: g.replacements.map((r) => ({ from: r.from.slice(0, 400), to: r.to.slice(0, 400) })),
      sample: g.sample,
      places,
      files: new Set(places.map((p) => p.path)).size,
      blocks: g.blocks,
      lines: g.hunks.reduce((n, i) => n + (g.kind === 'moved' ? a.hunks[i]!.added.length : changed(a.hunks[i]!)), 0),
      odd: oddRows,
      oddCut: Math.max(0, odd.length - oddRows.length),
      state,
      changed: state === 'changed-since' ? stale + unreviewed : 0,
      canLookBehind: ident,
      finishes,
    };
  });
  return {
    groups,
    ...coverage(a),
    rest: fileRest(a),
    skipped: { hunks: a.cutHunks + (input.skipped?.hunks ?? 0), files: a.binaryFiles + (input.skipped?.files ?? 0) },
    tree: input.tree,
  };
}

/** Files to mark (on) or unmark (off) in RV-15 when a group's places change state. */
export function filesToMark(
  a: Pick<RepeatAnalysis, 'hunks' | 'ids'>,
  before: ReadonlySet<string>,
  after: ReadonlySet<string>,
  opts: { on: boolean; reviewedFiles: ReadonlySet<string>; madeByGroups: ReadonlySet<string>; leftOut?: ReadonlySet<string> },
): string[] {
  const was = fullyReviewed(a, before, opts.leftOut);
  const now = fullyReviewed(a, after, opts.leftOut);
  if (opts.on) return [...now].filter((p) => !was.has(p) && !opts.reviewedFiles.has(p));
  return [...was].filter((p) => !now.has(p) && opts.madeByGroups.has(p));
}
