import type { FenceSource, SessionEvent } from '@ade/contracts';

/**
 * CN-10 Fence: pure pattern matching, folding and wording. A fence is a supervisor's boundary, not a sandbox: these
 * functions only say which changed files lie outside it. Paths are relative to the repository with `/` between
 * folders; `caseInsensitive` is decided by the caller (true on Windows) so both rules are tested everywhere.
 */

export const FENCE_NOTE = 'A fence does not stop an agent. ADE reports what crosses it.';

const MAX_GLOBS = 20;

/** A path as Git and the fence see it: forward slashes, no leading `./`, no trailing slash. */
export function fencePath(path: string): string {
  return path.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').replace(/\/+$/, '');
}

/** What a fence pattern is tested with. */
export interface GlobMatcher {
  test(path: string): boolean;
}

type GlobToken = { t: 'lit'; s: string } | { t: 'star' } | { t: 'any' } | { t: 'globstar' } | { t: 'dirs' };

function globTokens(g: string): GlobToken[] {
  const out: GlobToken[] = [];
  for (let i = 0; i < g.length; ) {
    if (g.startsWith('**/', i)) {
      out.push({ t: 'dirs' });
      i += 3;
    } else if (g.startsWith('**', i)) {
      out.push({ t: 'globstar' });
      i += 2;
    } else if (g[i] === '*') {
      out.push({ t: 'star' });
      i += 1;
    } else if (g[i] === '?') {
      out.push({ t: 'any' });
      i += 1;
    } else {
      const last = out.at(-1);
      if (last?.t === 'lit') last.s += g[i];
      else out.push({ t: 'lit', s: g[i]! });
      i += 1;
    }
  }
  return out;
}

/**
 * The same language as the regular expression, matched by dynamic programming over (pattern part, position), so the
 * time is at most the product of the two lengths. Used when a pattern has two or more wildcards: there a regular
 * expression backtracks exponentially on a path it does not match (`**a**a**a**a**b` against a 120-character path
 * took 7 seconds), which froze the host on every fence check. Pure.
 */
function globDp(tokens: GlobToken[], caseInsensitive: boolean): GlobMatcher {
  return {
    test(raw) {
      const p = caseInsensitive ? raw.toLowerCase() : raw;
      const n = p.length;
      // next[j]: the tokens after this one match p from j to the end. After the last token the rest must be empty or
      // a folder's contents (`/...`).
      let next = new Uint8Array(n + 2);
      for (let j = 0; j <= n; j++) next[j] = j === n || p[j] === '/' ? 1 : 0;
      for (let i = tokens.length - 1; i >= 0; i--) {
        const tok = tokens[i]!;
        const cur = new Uint8Array(n + 2);
        let ahead = 0; // for `dirs`: some k >= j has p[k] === '/' and next[k + 1]
        for (let j = n; j >= 0; j--) {
          switch (tok.t) {
            case 'lit':
              cur[j] = p.startsWith(tok.s, j) ? next[j + tok.s.length]! : 0;
              break;
            case 'any':
              cur[j] = j < n && p[j] !== '/' ? next[j + 1]! : 0;
              break;
            case 'star':
              cur[j] = next[j] || (j < n && p[j] !== '/' && cur[j + 1]) ? 1 : 0;
              break;
            case 'globstar':
              cur[j] = next[j] || (j < n && cur[j + 1]) ? 1 : 0;
              break;
            case 'dirs':
              if (j < n && p[j] === '/' && next[j + 1]) ahead = 1;
              cur[j] = next[j] || ahead ? 1 : 0;
              break;
          }
        }
        next = cur;
      }
      return next[0] === 1;
    },
  };
}

const cache = new Map<string, GlobMatcher>();

/**
 * `*` and `?` stay within one folder, `**` crosses folders (`a/**\/b` also matches `a/b`). A pattern that matches a
 * folder covers everything inside it, so `docs` means the docs folder. Every other character is literal.
 */
export function globToRegExp(glob: string, caseInsensitive: boolean): GlobMatcher {
  const key = `${caseInsensitive ? 'i' : 's'}:${glob}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const g = fencePath(glob.trim());
  const tokens = globTokens(caseInsensitive ? g.toLowerCase() : g);
  const wild = tokens.filter((t) => t.t === 'star' || t.t === 'globstar' || t.t === 'dirs').length;
  let re = '';
  for (const tok of tokens) {
    if (tok.t === 'dirs') re += '(?:.*/)?';
    else if (tok.t === 'globstar') re += '.*';
    else if (tok.t === 'star') re += '[^/]*';
    else if (tok.t === 'any') re += '[^/]';
    else re += tok.s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  // `s`: a file name may hold a line break on Linux, and `.` must match it.
  const out: GlobMatcher = wild >= 2 ? globDp(tokens, caseInsensitive) : new RegExp(`^${re}(?:/.*)?$`, caseInsensitive ? 'is' : 's');
  if (cache.size > 500) cache.clear();
  cache.set(key, out);
  return out;
}

/** True when the path lies inside the fence. An empty fence (no fence) contains everything. */
export function inFence(path: string, globs: readonly string[], caseInsensitive: boolean): boolean {
  if (!globs.length) return true;
  const p = fencePath(path);
  return globs.some((g) => globToRegExp(g, caseInsensitive).test(p));
}

/** The paths outside the fence, in their first order and without repeats. */
export function outside(paths: readonly string[], globs: readonly string[], caseInsensitive: boolean): string[] {
  if (!globs.length) return [];
  const out: string[] = [];
  for (const raw of paths) {
    const p = fencePath(raw);
    if (p && !out.includes(p) && !inFence(p, globs, caseInsensitive)) out.push(p);
  }
  return out;
}

export interface FenceCrossing {
  turnId: string;
  turnIndex: number;
  source: FenceSource;
  path: string;
}

export interface FenceState {
  /** The current fence; empty when there is none. */
  globs: string[];
  /** Every crossing so far, one entry per turn and path, the first source that saw it. */
  crossings: FenceCrossing[];
  /** Paths put back, per turn. */
  restored: Record<string, string[]>;
}

/** Folds the session's `fence.*` events (other events are ignored). */
export function fenceFrom(events: readonly SessionEvent[]): FenceState {
  const state: FenceState = { globs: [], crossings: [], restored: {} };
  for (const e of events) {
    if (e.type === 'fence.set') state.globs = [...e.globs];
    else if (e.type === 'fence.crossed') {
      for (const path of e.paths)
        if (!state.crossings.some((c) => c.turnId === e.turnId && c.path === path)) state.crossings.push({ turnId: e.turnId, turnIndex: e.turnIndex, source: e.source, path });
    } else if (e.type === 'fence.restored') {
      const prev = state.restored[e.turnId] ?? [];
      state.restored[e.turnId] = [...prev, ...e.paths.filter((p) => !prev.includes(p))];
    }
  }
  return state;
}

/** Crossings whose files are still outside the current fence and were not put back. */
export function openCrossings(state: FenceState, caseInsensitive: boolean): FenceCrossing[] {
  return state.crossings.filter((c) => !(state.restored[c.turnId] ?? []).includes(c.path) && !inFence(c.path, state.globs, caseInsensitive));
}

const PATH_TOKEN = /[\w.@-]+(?:\/[\w.@-]+)+\/?|[\w@-]+\.[A-Za-z][\w]{0,7}/g;

/** The folder of a file path as a pattern (`packages/git/src/x.ts` gives `packages/git/src/**`); a root file stays itself. */
function folderPattern(path: string): string | null {
  const p = fencePath(path);
  if (!p || p.split('/').includes('..') || p.startsWith('/')) return null;
  const parts = p.split('/');
  const last = parts.at(-1)!;
  const isFile = /\.[A-Za-z]\w*$/.test(last) && !last.startsWith('.');
  if (!isFile) return `${p}/**`;
  if (parts.length === 1) return p;
  return `${parts.slice(0, -1).join('/')}/**`;
}

/** True when pattern `a` covers everything pattern `b` names (only for the folder patterns `suggestFence` makes). */
function covers(a: string, b: string): boolean {
  if (a === b) return true;
  if (!a.endsWith('/**')) return false;
  const base = a.slice(0, -3);
  return b.startsWith(`${base}/`);
}

/**
 * "Suggest": the folders of the paths named in the first prompt and of the files changed so far, narrowest first
 * removed when a wider suggestion covers them. URLs, absolute paths and paths with `..` are skipped.
 */
export function suggestFence(promptText: string, changedPaths: readonly string[]): string[] {
  const named = (promptText.replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, ' ').match(PATH_TOKEN) ?? []).filter((t, i, all) => {
    const before = promptText[promptText.indexOf(t) - 1];
    return before !== '/' && before !== '\\' && before !== ':' && all.indexOf(t) === i;
  });
  const candidates: string[] = [];
  for (const p of [...named, ...changedPaths]) {
    const pattern = folderPattern(p);
    if (pattern && !candidates.includes(pattern)) candidates.push(pattern);
  }
  const out = candidates.filter((c) => !candidates.some((o) => o !== c && covers(o, c)));
  return out.slice(0, MAX_GLOBS);
}

/** The part of a pattern before its first wildcard, cut back to whole folders. */
function staticPrefix(glob: string): { prefix: string; literal: boolean } {
  const g = fencePath(glob);
  const at = g.search(/[*?]/);
  if (at === -1) return { prefix: g, literal: true };
  const head = g.slice(0, at);
  return { prefix: head.includes('/') ? head.slice(0, head.lastIndexOf('/')) : '', literal: false };
}

/** True when one folder path is the other or lies inside it ('' is the repository root). */
function related(a: string, b: string, ci: boolean): boolean {
  const [x, y] = ci ? [a.toLowerCase(), b.toLowerCase()] : [a, b];
  return x === '' || y === '' || x === y || y.startsWith(`${x}/`) || x.startsWith(`${y}/`);
}

const looksLikeFile = (path: string) => /\.[A-Za-z]\w*$/.test(path.split('/').at(-1) ?? '');

/** True when two patterns may name the same file. Errs towards yes: it only warns. */
function globsMeet(a: string, b: string, ci: boolean): boolean {
  const pa = staticPrefix(a);
  const pb = staticPrefix(b);
  if (pa.literal && inFence(pa.prefix, [b], ci)) return true;
  if (pb.literal && inFence(pb.prefix, [a], ci)) return true;
  if (pa.literal && pb.literal) return false;
  if ((pa.literal && looksLikeFile(pa.prefix)) || (pb.literal && looksLikeFile(pb.prefix))) return false;
  return related(pa.prefix, pb.prefix, ci);
}

/**
 * Where fence `a` meets another session: its patterns that may name the same files as `a`, then its changed files
 * that lie inside `a`. At most `limit` entries; empty when `a` is no fence.
 */
export function fencesOverlap(a: readonly string[], b: readonly string[], bChanged: readonly string[], caseInsensitive: boolean, limit = 5): string[] {
  if (!a.length) return [];
  const out: string[] = [];
  for (const g of b) if (a.some((mine) => globsMeet(mine, g, caseInsensitive)) && !out.includes(g)) out.push(g);
  for (const p of bChanged) {
    const path = fencePath(p);
    if (inFence(path, a, caseInsensitive) && !out.includes(path)) out.push(path);
  }
  return out.slice(0, limit);
}

/** A list of names for a sentence: "a, b and 2 more". */
export function nameList(names: readonly string[], max = 3, more = 0): string {
  const shown = names.slice(0, max);
  const rest = names.length - shown.length + more;
  if (rest > 0) return `${shown.join(', ')} and ${rest} more`;
  if (shown.length <= 1) return shown.join('');
  return `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}`;
}

/** The message "Tell the agent" sends: the fence, and the files outside it when there are any. */
export function fenceMessage(globs: readonly string[], paths: readonly string[] = []): string {
  const fence = `Change only files matching: ${globs.join(', ')}. Ask before changing anything else.`;
  if (!paths.length) return fence;
  return `These files are outside this session's fence: ${paths.join(', ')}. Leave them as they were unless I agree. ${fence}`;
}

/** The chip's label: "No fence", "Fence: 2 paths" or "Fence: 2 paths, 3 files outside". */
export function fenceLabel(globs: number, outsideCount: number): string {
  if (!globs) return 'No fence';
  const base = `Fence: ${globs} ${globs === 1 ? 'path' : 'paths'}`;
  return outsideCount ? `${base}, ${outsideCount} ${outsideCount === 1 ? 'file' : 'files'} outside` : base;
}
