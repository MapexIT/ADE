import {
  TOUR_LIMITS,
  type CoverageResult,
  type FileChange,
  type SessionEvent,
  type SkimReason,
  type TourEvidence,
  type TourGroup,
  type TourItem,
  type TourStop,
  type TourStopState,
  type TourView,
  type VerifyCategory,
} from '@ade/contracts';
import { contentHash } from './loops.ts';
import { applyEvidence, emptyEvidence, isTestPath, type EvidenceState } from './receipt.ts';
import { lockfileEcosystem } from './sensitive/model.ts';
import { deciderLabel, type LineOrigin, type TracedFile } from './trace.ts';

/**
 * RV-27: Review tour. Orders a session's change set as stops for one guided pass, built from ADE's own records with
 * no model call, so it is the same for every agent:
 *
 * 1. Stops are grouped by prompt (the turn whose checkpoints first show the lines, as RV-17 Trace finds it), then
 *    "You" (edits made in ADE) and "Turn unknown", then one closing Skim stop.
 * 2. One stop is one file's changes in one prompt. When a later prompt edited the same region again (pieces of one
 *    diff hunk from different turns), those stops are one stop, shown with the latest prompt.
 * 3. Within a prompt: sensitive changes (RV-18) first, then each file before the changed files that import it,
 *    with each test file right after the code it tests (by name, else by what it imports). Path order breaks ties.
 * 4. Lockfiles, generated files, renames without edits, formatting-only changes, binaries and mode changes go to
 *    Skim, unless a sensitive finding is on them: a flagged file is never hidden in Skim.
 * 5. Each stop carries its evidence in words: the approval tied to the edit, the latest check of each kind that ran
 *    after it, and the lines no test ran (RV-25), or "No coverage data".
 */

// ------------------------------------------------------------------------------------------------ inputs

export interface TourFile {
  path: string;
  oldPath: string | null;
  status: FileChange['status'];
  additions: number;
  deletions: number;
  /** RV-17's trace of the file; null for binary files. */
  traced: TracedFile | null;
  /** Origin of each traced line, parallel to `traced.lines`. */
  origins: readonly LineOrigin[] | null;
  /** The file's text now, for imports and generated markers; null when not read. */
  text: string | null;
  /** Git's metadata of the file (modes and blobs): the fingerprint of a file without lines. */
  blob: string;
  /** Only the mode changed (Git reports no lines). */
  modeOnly?: boolean;
}

export interface TourFinding {
  path: string;
  line: number | null;
  turnIndex: number | null;
  title: string;
  weight: 'close' | 'look';
}

export interface TourCheck {
  /** The command, or the name of ADE's check. */
  label: string;
  categories: VerifyCategory[];
  ok: boolean;
  /** "exit 1", "completed", ... */
  result: string;
  seq: number;
  turnIndex: number | null;
  by: 'agent' | 'ade';
}

export interface TourApproval {
  title: string;
  decision: string;
  decidedBy: string;
}

/** What the session's events say, folded once per tour. */
export interface TourFacts {
  /** Tool call id to the seq of its last content and its turn. */
  calls: Map<string, { seq: number; turnIndex: number }>;
  /** Tool call id to the approvals asked for it. */
  approvals: Map<string, TourApproval[]>;
  /** Turn index to the seq of its `turn.ended`. */
  turnEnds: Map<number, number>;
  checks: TourCheck[];
  /** Turn index to its prompt. */
  prompts: Map<number, string>;
  /** Stop key to the fingerprint it was reviewed with (from `tour.reviewed`). */
  marks: Map<string, string>;
}

export type TourCoverage =
  | { status: 'none'; reason: string | null }
  | { status: 'out-of-date' }
  | { status: 'measured'; untested: ReadonlyMap<string, readonly [number, number][]>; notInReport: ReadonlySet<string> };

export interface TourInputs {
  files: readonly TourFile[];
  facts: TourFacts;
  findings: readonly TourFinding[];
  coverage: TourCoverage;
}

// ------------------------------------------------------------------------------------------------ facts

const CHECK_CATEGORIES: readonly Exclude<VerifyCategory, 'verified'>[] = ['tests', 'build', 'lint', 'types'];

/** Folds the session's events into what the tour needs. Pure; the events are not changed. */
export function tourFacts(events: readonly SessionEvent[]): TourFacts {
  const calls = new Map<string, { seq: number; turnIndex: number }>();
  const approvals = new Map<string, TourApproval[]>();
  const turnEnds = new Map<number, number>();
  const checks: TourCheck[] = [];
  const prompts = new Map<number, string>();
  const marks = new Map<string, string>();
  const requests = new Map<string, Extract<SessionEvent, { type: 'permission.requested' }>>();
  const turnIndexById = new Map<string, number>();
  let turn: number | null = null;
  let lastPrompt = '';
  let ev: EvidenceState = emptyEvidence();
  const flush = () => {
    if (ev.turnId === null) return;
    for (const c of ev.commands) {
      const categories = c.categories.filter((k) => k !== 'verified');
      if (categories.length) checks.push({ label: c.command, categories, ok: c.ok, result: c.result, seq: c.seq, turnIndex: ev.turnIndex, by: 'agent' });
    }
  };
  for (const e of events) {
    if (e.type === 'turn.started') {
      flush();
      turn = e.index;
      turnIndexById.set(e.turnId, e.index);
      prompts.set(e.index, lastPrompt);
      lastPrompt = '';
    }
    ev = applyEvidence(ev, e);
    switch (e.type) {
      case 'user.message':
        if (turn === null) lastPrompt = e.content.map((b) => (b.type === 'text' ? b.text : b.type === 'resource' ? `[${b.name}]` : '[image]')).join('\n');
        break;
      case 'turn.ended': {
        const index = turnIndexById.get(e.turnId);
        if (index !== undefined) turnEnds.set(index, e.seq);
        turn = null;
        break;
      }
      case 'tool.call':
        if (turn !== null) calls.set(e.toolCallId, { seq: e.seq, turnIndex: turn });
        break;
      case 'tool.update': {
        const c = calls.get(e.toolCallId);
        if (c && e.content) c.seq = e.seq;
        break;
      }
      case 'permission.requested':
        requests.set(e.requestId, e);
        if (!approvals.has(e.toolCallId)) approvals.set(e.toolCallId, []);
        approvals.get(e.toolCallId)!.push({ title: e.title, decision: 'Not decided', decidedBy: 'nobody yet' });
        break;
      case 'permission.decided': {
        const r = requests.get(e.requestId);
        if (!r) break;
        const list = approvals.get(r.toolCallId)!;
        const i = [...requests.values()].filter((x) => x.toolCallId === r.toolCallId).indexOf(r);
        const decision = e.decision.outcome === 'cancelled' ? 'Cancelled' : (r.options.find((o) => o.optionId === (e.decision as { optionId: string }).optionId)?.name ?? 'Answered');
        if (list[i]) list[i] = { title: r.title, decision, decidedBy: deciderLabel(e.decidedBy) };
        break;
      }
      case 'receipt.checked':
        for (const c of e.checks) {
          const categories = c.categories.filter((k) => k !== 'verified');
          if (!categories.length) continue;
          checks.push({ label: c.name, categories, ok: c.exitCode === 0, result: c.exitCode === null ? 'stopped' : `exit ${c.exitCode}`, seq: e.seq, turnIndex: null, by: 'ade' });
        }
        break;
      case 'tour.reviewed':
        for (const s of e.stops) {
          if (e.on) marks.set(s.key, s.fingerprint);
          else marks.delete(s.key);
        }
        break;
      default:
        break;
    }
  }
  flush();
  checks.sort((a, b) => a.seq - b.seq);
  return { calls, approvals, turnEnds, checks, prompts, marks };
}

/** RV-25's result as the tour needs it: only a current, measured result gives lines. */
export function tourCoverage(result: Pick<CoverageResult, 'status' | 'reason' | 'outOfDate' | 'files' | 'notInReport'> | null): TourCoverage {
  if (!result) return { status: 'none', reason: null };
  if (result.status !== 'measured') return { status: 'none', reason: result.reason };
  if (result.outOfDate) return { status: 'out-of-date' };
  return { status: 'measured', untested: new Map(result.files.map((f) => [f.path, f.untested])), notInReport: new Set(result.notInReport) };
}

// ------------------------------------------------------------------------------------------------ imports

export type ImportLanguage = 'js' | 'python' | 'go' | 'csharp' | 'rust';

export function importLanguage(path: string): ImportLanguage | null {
  if (/\.(?:[cm]?[jt]sx?|vue|svelte|astro)$/i.test(path)) return 'js';
  if (/\.pyi?$/i.test(path)) return 'python';
  if (/\.go$/i.test(path)) return 'go';
  if (/\.cs$/i.test(path)) return 'csharp';
  if (/\.rs$/i.test(path)) return 'rust';
  return null;
}

const MAX_IMPORT_TEXT = 512 * 1024;

/** The module specifiers a file names, by simple patterns per language (comments are not removed: a rare extra edge is harmless). */
export function importSpecifiers(path: string, text: string): string[] {
  const lang = importLanguage(path);
  if (!lang) return [];
  const src = text.length > MAX_IMPORT_TEXT ? text.slice(0, MAX_IMPORT_TEXT) : text;
  const out: string[] = [];
  const all = (re: RegExp, group = 1) => {
    for (const m of src.matchAll(re)) if (m[group]) out.push(m[group]);
  };
  switch (lang) {
    case 'js':
      all(/\b(?:import|export)\s[^'"`;]*?\bfrom\s*['"]([^'"\n]+)['"]/g);
      all(/\bimport\s*['"]([^'"\n]+)['"]/g);
      all(/\b(?:require|import)\s*\(\s*['"]([^'"\n]+)['"]\s*\)/g);
      break;
    case 'python':
      all(/^[ \t]*from\s+(\.*[\w.]*)\s+import\s+([\w*, ()\t]+)/gm);
      for (const m of src.matchAll(/^[ \t]*from\s+(\.+)\s+import\s+([\w, \t]+)/gm)) for (const name of m[2]!.split(',')) if (name.trim()) out.push(`${m[1]}${name.trim().split(/\s+/)[0]}`);
      for (const m of src.matchAll(/^[ \t]*import\s+([\w., \t]+)/gm)) for (const name of m[1]!.split(',')) if (name.trim()) out.push(name.trim().split(/\s+/)[0]!);
      break;
    case 'go':
      all(/^\s*import\s+(?:[\w.]+\s+)?"([^"]+)"/gm);
      for (const block of src.matchAll(/^\s*import\s*\(([\s\S]*?)\)/gm)) for (const m of block[1]!.matchAll(/(?:^|\n)\s*(?:[\w.]+\s+)?"([^"]+)"/g)) out.push(m[1]!);
      break;
    case 'csharp':
      all(/^\s*(?:global\s+)?using\s+(?:static\s+)?(?:\w+\s*=\s*)?([\w.]+)\s*;/gm);
      break;
    case 'rust':
      all(/^\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+(\w+)\s*;/gm);
      for (const m of src.matchAll(/^\s*(?:pub(?:\([^)]*\))?\s+)?use\s+([\w:]+)/gm)) out.push(`use:${m[1]}`);
      break;
  }
  return [...new Set(out)];
}

const dirOf = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');
const baseOf = (path: string) => path.slice(path.lastIndexOf('/') + 1);
const stripExt = (path: string) => path.replace(/\.[^./]+$/, '');

/** `a/b/../c` to `a/c`; null when it climbs out of the repository. */
function normalise(path: string): string | null {
  const out: string[] = [];
  for (const part of path.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!out.length) return null;
      out.pop();
    } else out.push(part);
  }
  return out.join('/');
}

const JS_INDEX = /^(?:index|mod|__init__)$/;

/**
 * The changed files a specifier can mean. Relative specifiers resolve against the importing file; others match a
 * changed file whose path without extension ends with the specifier's segments (so aliases and package-relative
 * imports work without reading any configuration). Go and C# name a folder (package or namespace): every changed
 * file directly in a folder ending with those segments.
 */
export function resolveImport(spec: string, from: string, paths: readonly string[]): string[] {
  const lang = importLanguage(from);
  if (!lang) return [];
  const byStem = (stem: string, exact: boolean) =>
    paths.filter((p) => {
      if (p === from) return false;
      const s = stripExt(p);
      const hit = exact ? s === stem || s === `${stem}/index` || p === stem : s === stem || s.endsWith(`/${stem}`);
      return hit || (exact ? false : JS_INDEX.test(baseOf(s)) && (dirOf(s) === stem || dirOf(s).endsWith(`/${stem}`)));
    });
  const byDir = (dir: string) => paths.filter((p) => p !== from && importLanguage(p) === lang && (dirOf(p) === dir || dirOf(p).endsWith(`/${dir}`)));
  switch (lang) {
    case 'js': {
      if (spec.startsWith('.')) {
        const target = normalise(`${dirOf(from)}/${spec}`);
        if (target === null) return [];
        // TypeScript's ESM style names the emitted `.js` file.
        const stem = /\.[cm]?jsx?$/.test(target) ? stripExt(target) : target;
        return byStem(stem, true).concat(stem !== target ? paths.filter((p) => p === target) : []).filter((p, i, a) => a.indexOf(p) === i);
      }
      // A bare package name is never a changed file; an alias (`@app/lib/c`, `~/lib/c`) names an unknown root, so
      // the longest tail of at least two segments that a changed file ends with counts.
      const parts = spec.replace(/^[@~#]\/?/, '').replace(/\.[cm]?jsx?$/, '').split('/').filter(Boolean);
      for (let k = 0; k + 2 <= parts.length; k++) {
        const hit = byStem(parts.slice(k).join('/'), false);
        if (hit.length) return hit;
      }
      return [];
    }
    case 'python': {
      const dots = /^\.*/.exec(spec)![0].length;
      const rest = spec.slice(dots).split('.').filter(Boolean);
      if (dots) {
        let dir = dirOf(from);
        for (let i = 1; i < dots; i++) dir = dirOf(dir);
        for (let n = rest.length; n >= 1; n--) {
          const hit = byStem([dir, ...rest.slice(0, n)].filter(Boolean).join('/'), true);
          if (hit.length) return hit;
        }
        return rest.length ? [] : paths.filter((p) => p === [dir, '__init__.py'].filter(Boolean).join('/'));
      }
      for (let n = rest.length; n >= 1; n--) {
        const hit = byStem(rest.slice(0, n).join('/'), false);
        if (hit.length) return hit;
      }
      return [];
    }
    case 'go':
    case 'csharp': {
      // A Go import path or a C# namespace names a folder: the longest tail of it that a changed folder ends with.
      const parts = spec.split(lang === 'go' ? '/' : '.').filter(Boolean);
      for (let k = 0; k < parts.length; k++) {
        const hit = byDir(parts.slice(k).join('/'));
        if (hit.length) return hit;
      }
      return [];
    }
    case 'rust': {
      if (!spec.startsWith('use:')) {
        const dir = dirOf(from);
        const own = baseOf(from) === 'mod.rs' || baseOf(from) === 'lib.rs' || baseOf(from) === 'main.rs' ? dir : stripExt(from);
        return paths.filter((p) => p === normalise(`${own}/${spec}.rs`) || p === normalise(`${own}/${spec}/mod.rs`) || p === normalise(`${dir}/${spec}.rs`) || p === normalise(`${dir}/${spec}/mod.rs`));
      }
      const parts = spec.slice(4).split('::');
      const head = parts[0];
      const isModFile = ['mod.rs', 'lib.rs', 'main.rs'].includes(baseOf(from));
      // The folder that holds the submodules of the module named by the path's head.
      let base: string;
      if (head === 'crate') base = from.includes('/src/') ? from.slice(0, from.indexOf('/src/') + 4) : from.startsWith('src/') ? 'src' : dirOf(from);
      else if (head === 'self') base = isModFile ? dirOf(from) : stripExt(from);
      else if (head === 'super') base = isModFile ? dirOf(dirOf(from)) : dirOf(from);
      else return [];
      const rest = parts.slice(1);
      for (let n = rest.length; n >= 0; n--) {
        const stem = [base, ...rest.slice(0, n)].filter(Boolean).join('/');
        const hit = paths.filter((p) => p !== from && (p === `${stem}.rs` || p === `${stem}/mod.rs`));
        if (hit.length) return hit;
      }
      return [];
    }
  }
}

/** For each changed file, the other changed files it imports. Files without text or a known language import nothing. */
export function importGraph(files: readonly { path: string; text: string | null }[]): Map<string, Set<string>> {
  const paths = files.map((f) => f.path);
  const out = new Map<string, Set<string>>();
  for (const f of files) {
    const deps = new Set<string>();
    if (f.text !== null) for (const spec of importSpecifiers(f.path, f.text)) for (const p of resolveImport(spec, f.path, paths)) deps.add(p);
    deps.delete(f.path);
    out.set(f.path, deps);
  }
  return out;
}

// ------------------------------------------------------------------------------------------------ tests

/** The name of the code a test file tests (`foo` for `foo.test.ts`, `test_foo.py`, `foo_test.go`, `FooTests.cs`); null for other files. */
export function testSubject(path: string): string | null {
  if (!isTestPath(path)) return null;
  const name = baseOf(path);
  const patterns: RegExp[] = [
    /^(.+?)\.(?:test|spec)\.[cm]?[jt]sx?$/i,
    /^test_(.+)\.py$/i,
    /^(.+?)_test\.(?:go|py)$/i,
    /^(.+?)_spec\.rb$/i,
    /^(.+?)Tests?\.(?:cs|java|kt)$/,
  ];
  for (const re of patterns) {
    const m = re.exec(name);
    if (m?.[1]) return m[1];
  }
  // A plain file in a test folder (`tests/parser.rs`, `__tests__/parser.ts`).
  return stripExt(name) || null;
}

/** The longest shared folder prefix, in segments: the nearer of two same-named files wins. */
function sharedDepth(a: string, b: string): number {
  const x = a.split('/');
  const y = b.split('/');
  let n = 0;
  while (n < x.length - 1 && n < y.length - 1 && x[n] === y[n]) n++;
  return n;
}

// ------------------------------------------------------------------------------------------------ skim

const GENERATED_PATH = [
  /(?:^|\/)(?:dist|build|out|generated|__generated__|gen)\//,
  /\.min\.(?:js|css)$/i,
  /\.(?:generated|gen)\.\w+$/i,
  /\.g\.(?:cs|dart)$/i,
  /\.designer\.cs$/i,
  /_pb2(?:_grpc)?\.pyi?$/,
  /\.pb(?:\.gw)?\.go$/,
  /\.snap$/,
  /(?:^|\/)__snapshots__\//,
];
const GENERATED_MARK = /@generated\b|<auto-generated|\bauto-generated\b|\bautogenerated\b|Code generated .* DO NOT EDIT|\bDO NOT EDIT\b/i;

/** Generated by a tool: by path, or by a marker in the first five lines. */
export function isGenerated(path: string, text: string | null): boolean {
  if (GENERATED_PATH.some((re) => re.test(path))) return true;
  if (!text) return false;
  return GENERATED_MARK.test(text.split('\n', 5).join('\n'));
}

const squash = (lines: readonly string[]) => lines.join('').replace(/\s+/g, '');

/** Every hunk of the traced file only changes white space (indentation, wrapping, blank lines). */
export function formattingOnly(file: TracedFile): boolean {
  if (!file.hunks.length) return false;
  return file.hunks.every((h) => {
    const lines = h.lines.map((i) => file.lines[i]!);
    return squash(lines.filter((l) => l.side === 'old').map((l) => l.text)) === squash(lines.filter((l) => l.side === 'new').map((l) => l.text));
  });
}

/** Why a file belongs in Skim, or null when it is reviewed in its prompt. */
export function skimReason(f: TourFile): SkimReason | null {
  if (lockfileEcosystem(f.path) !== null) return 'lockfile';
  if (!f.traced) return f.status === 'renamed' && !f.additions && !f.deletions ? 'rename' : f.modeOnly ? 'mode' : 'binary';
  if (!f.traced.hunks.length) return f.status === 'renamed' ? 'rename' : f.modeOnly ? 'mode' : 'empty';
  if (isGenerated(f.path, f.text)) return 'generated';
  if (formattingOnly(f.traced)) return 'formatting';
  return null;
}

export const SKIM_WORDS: Record<SkimReason, string> = {
  lockfile: 'Lockfile',
  generated: 'Generated',
  rename: 'Renamed, no edits',
  formatting: 'Formatting only',
  binary: 'Binary',
  mode: 'Mode change only',
  empty: 'Empty file',
};

// ------------------------------------------------------------------------------------------------ pieces

type Node = 'user' | 'unknown' | number;
const nodeKey = (n: Node) => (typeof n === 'number' ? `t${n}` : n);

interface Piece {
  node: Node;
  /** Indexes into the traced file's lines. */
  lines: number[];
  toolCallIds: Set<string>;
  unreported: boolean;
}

/** One file's changed lines cut by origin: one piece per turn (or You, Turn unknown), with the hunks pieces share. */
function filePieces(traced: TracedFile, origins: readonly LineOrigin[]): { pieces: Map<string, Piece>; links: [string, string][] } {
  const pieces = new Map<string, Piece>();
  const links: [string, string][] = [];
  for (const hunk of traced.hunks) {
    const seen: string[] = [];
    for (const i of hunk.lines) {
      const o = origins[i];
      const node: Node = !o || o.kind === 'unknown' || (o.turnIndex === null && o.kind !== 'user') ? 'unknown' : o.kind === 'user' ? 'user' : o.turnIndex!;
      const key = nodeKey(node);
      let p = pieces.get(key);
      if (!p) pieces.set(key, (p = { node, lines: [], toolCallIds: new Set(), unreported: false }));
      p.lines.push(i);
      if (o?.toolCallId) p.toolCallIds.add(o.toolCallId);
      if (o?.kind === 'unreported') p.unreported = true;
      if (!seen.includes(key)) seen.push(key);
    }
    // Pieces of one hunk from different turns are one region edited again: they become one stop.
    const turns = seen.filter((k) => k.startsWith('t'));
    for (let j = 1; j < turns.length; j++) links.push([turns[0]!, turns[j]!]);
  }
  return { pieces, links };
}

/** Union-find over the keys of one file's pieces. */
function components(keys: readonly string[], links: readonly [string, string][]): string[][] {
  const parent = new Map(keys.map((k) => [k, k]));
  const find = (k: string): string => {
    let r = k;
    while (parent.get(r) !== r) r = parent.get(r)!;
    parent.set(k, r);
    return r;
  };
  for (const [a, b] of links) parent.set(find(a), find(b));
  const out = new Map<string, string[]>();
  for (const k of keys) {
    const r = find(k);
    if (!out.has(r)) out.set(r, []);
    out.get(r)!.push(k);
  }
  return [...out.values()];
}

interface Draft {
  key: string;
  group: string;
  path: string;
  item: TourItem;
  /** Texts of the stop's lines, for the fingerprint. */
  body: string[];
  turns: number[];
  toolCallIds: Set<string>;
  unreported: boolean;
  /** For coverage: added lines in the file now. */
  added: number[];
  sensitive: TourFinding[];
  skim: SkimReason | null;
}

const turnOfNode = (k: string) => (k.startsWith('t') ? Number(k.slice(1)) : null);

function draftsFor(f: TourFile, reason: SkimReason | null): Draft[] {
  const blank = { toolCallIds: new Set<string>(), unreported: false, sensitive: [], added: [] as number[] };
  if (!f.traced || !f.origins || !f.traced.hunks.length) {
    return [
      {
        ...blank,
        key: `${f.path}@file`,
        group: 'unknown',
        path: f.path,
        item: { path: f.path, oldPath: f.oldPath, line: 0, side: 'new', additions: f.additions, deletions: f.deletions, reason },
        body: [f.oldPath ?? '', f.blob],
        turns: [],
        skim: reason,
      },
    ];
  }
  const traced = f.traced;
  const { pieces, links } = filePieces(traced, f.origins);
  const out: Draft[] = [];
  for (const keys of components([...pieces.keys()], links)) {
    const parts = keys.map((k) => pieces.get(k)!);
    const turns = keys.map(turnOfNode).filter((t): t is number => t !== null).sort((a, b) => a - b);
    const lines = parts.flatMap((p) => p.lines).sort((a, b) => a - b);
    const traceLines = lines.map((i) => traced.lines[i]!);
    const added = traceLines.filter((l) => l.side === 'new').map((l) => l.line);
    const removed = traceLines.filter((l) => l.side === 'old').map((l) => l.line);
    const first = added.length ? { line: Math.min(...added), side: 'new' as const } : { line: Math.min(...removed), side: 'old' as const };
    const node = turns.length ? `t${turns[0]}` : keys[0]!;
    out.push({
      key: `${f.path}@${node}`,
      group: turns.length ? `t${turns.at(-1)}` : keys[0]!,
      path: f.path,
      item: { path: f.path, oldPath: f.oldPath, line: first.line, side: first.side, additions: added.length, deletions: removed.length, reason },
      body: traceLines.map((l) => `${l.side === 'new' ? '+' : '-'}${l.text}`),
      turns,
      toolCallIds: new Set(parts.flatMap((p) => [...p.toolCallIds])),
      unreported: parts.some((p) => p.unreported),
      added,
      sensitive: [],
      skim: reason,
    });
  }
  return out;
}

/** Puts each finding on one stop of its file: the stop with its line, else the one its turn wrote, else the first. */
function placeFindings(drafts: readonly Draft[], findings: readonly TourFinding[]): void {
  const byPath = new Map<string, Draft[]>();
  for (const d of drafts) {
    if (!byPath.has(d.path)) byPath.set(d.path, []);
    byPath.get(d.path)!.push(d);
  }
  for (const f of findings) {
    const mine = byPath.get(f.path);
    if (!mine?.length) continue;
    const target =
      (f.line !== null ? mine.find((d) => d.added.includes(f.line!)) : undefined) ??
      (f.turnIndex !== null ? mine.find((d) => d.turns.includes(f.turnIndex!)) : undefined) ??
      mine[0]!;
    target.sensitive.push(f);
  }
}

// ------------------------------------------------------------------------------------------------ order

/**
 * One group's stops in tour order: sensitive first (Look closely before Worth a look), then code with each file
 * before the files that import it, each test right after the code it tests. Path order breaks every tie and cycles.
 */
export function orderStops<T extends { path: string; sensitive: readonly { weight: 'close' | 'look' }[] }>(
  stops: readonly T[],
  graph: ReadonlyMap<string, ReadonlySet<string>>,
): { order: T[]; testOf: Map<T, string>; imports: Map<T, string[]> } {
  const byPath = (a: T, b: T) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  const weight = (s: T) => (s.sensitive.some((f) => f.weight === 'close') ? 0 : 1);
  const sensitive = stops.filter((s) => s.sensitive.length).sort((a, b) => weight(a) - weight(b) || byPath(a, b));
  const rest = stops.filter((s) => !s.sensitive.length);
  const tests = rest.filter((s) => isTestPath(s.path));
  const code = rest.filter((s) => !isTestPath(s.path)).sort(byPath);
  // Each file before the files that import it (Kahn's algorithm, smallest path first; a cycle falls back to path order).
  const inGroup = new Set(code.map((s) => s.path));
  const deps = new Map(code.map((s) => [s, [...(graph.get(s.path) ?? [])].filter((p) => inGroup.has(p) && p !== s.path)]));
  const placed = new Set<string>();
  const sorted: T[] = [];
  const waiting = [...code];
  while (waiting.length) {
    let i = waiting.findIndex((s) => deps.get(s)!.every((p) => placed.has(p)));
    if (i < 0) i = 0;
    const [s] = waiting.splice(i, 1);
    sorted.push(s!);
    placed.add(s!.path);
  }
  // Each test right after the code it tests: by name, else the first file it imports.
  const subjects = [...sensitive, ...sorted];
  const testOf = new Map<T, string>();
  const after = new Map<T, T[]>();
  const loose: T[] = [];
  for (const t of tests.sort(byPath)) {
    const stem = testSubject(t.path)?.toLowerCase() ?? null;
    const named = stem ? subjects.filter((s) => stripExt(baseOf(s.path)).toLowerCase() === stem).sort((a, b) => sharedDepth(b.path, t.path) - sharedDepth(a.path, t.path) || byPath(a, b))[0] : undefined;
    const imported = named ?? subjects.find((s) => graph.get(t.path)?.has(s.path));
    if (!imported) {
      loose.push(t);
      continue;
    }
    testOf.set(t, imported.path);
    if (!after.has(imported)) after.set(imported, []);
    after.get(imported)!.push(t);
  }
  const order: T[] = [];
  for (const s of subjects) order.push(s, ...(after.get(s) ?? []));
  order.push(...loose);
  const shown = new Set<string>();
  const imports = new Map<T, string[]>();
  for (const s of order) {
    imports.set(s, [...(graph.get(s.path) ?? [])].filter((p) => shown.has(p)).sort().slice(0, 20));
    shown.add(s.path);
  }
  return { order, testOf, imports };
}

// ------------------------------------------------------------------------------------------------ evidence

const turnLabel = (t: number) => `turn ${t + 1}`;
const clip = (s: string, n = 200) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** The approval tied to the stop's edits, in words. */
export function approvalSentence(group: string, toolCallIds: ReadonlySet<string>, unreported: boolean, approvals: ReadonlyMap<string, readonly TourApproval[]>): string {
  if (group === 'user') return 'You made this edit in ADE, so no approval applies.';
  if (group === 'unknown') return 'Turn unknown: ADE cannot tie this change to an edit or an approval.';
  const asked = [...toolCallIds].flatMap((id) => approvals.get(id) ?? []);
  if (asked.length) {
    const a = asked.at(-1)!;
    const more = asked.length > 1 ? ` (${asked.length} approvals; the last shown)` : '';
    return clip(`${a.decision} by ${a.decidedBy}: "${clip(a.title, 160)}"${more}.`, 600);
  }
  if (!toolCallIds.size) return unreported ? 'Not reported as an edit, so no approval is tied to it.' : 'No reported edit, so no approval is tied to it.';
  return `The agent did not ask for approval for this edit${unreported ? '; some lines were not reported as an edit' : ''}.`;
}

const CATEGORY_WORDS: Record<Exclude<VerifyCategory, 'verified'>, string> = { tests: 'Tests', build: 'Build', lint: 'Lint', types: 'Type check' };

/** The seq after which a check counts for the stop; null when ADE cannot tell when the change was made. */
export function editSeq(group: string, turns: readonly number[], toolCallIds: ReadonlySet<string>, unreported: boolean, facts: Pick<TourFacts, 'calls' | 'turnEnds'>): number | null {
  if (group === 'user' || group === 'unknown' || !turns.length) return null;
  const last = turns.at(-1)!;
  const seqs = [...toolCallIds].map((id) => facts.calls.get(id)?.seq);
  // A change without a reported edit could have been made at any time in its turn: only checks after the turn count.
  if (unreported || !seqs.length || seqs.some((s) => s === undefined)) return facts.turnEnds.get(last) ?? null;
  return Math.max(...(seqs as number[]));
}

/** The latest check of each kind that ran after the change, in words. */
export function checkSentences(after: number | null, checks: readonly TourCheck[]): string[] {
  if (after === null) return ['ADE cannot tell when this change was made, so no check is tied to it.'];
  const out: string[] = [];
  for (const category of CHECK_CATEGORIES) {
    const runs = checks.filter((c) => c.seq > after && c.categories.includes(category));
    const last = runs.at(-1);
    if (!last) continue;
    const where = last.by === 'ade' ? "ADE's check" : last.turnIndex !== null ? turnLabel(last.turnIndex) : 'the agent';
    out.push(clip(last.ok ? `${CATEGORY_WORDS[category]} passed afterwards: ${clip(last.label)} (${where}).` : `${CATEGORY_WORDS[category]} failed when last run afterwards: ${clip(last.label)} (${last.result}, ${where}).`, 600));
  }
  return out.length ? out : ['No test, build, lint or type check ran after this change.'];
}

const rangesWords = (lines: readonly number[]) => {
  const out: string[] = [];
  for (let i = 0; i < lines.length; ) {
    let j = i;
    while (j + 1 < lines.length && lines[j + 1] === lines[j]! + 1) j++;
    out.push(i === j ? `${lines[i]}` : `${lines[i]}-${lines[j]}`);
    i = j + 1;
  }
  return out.join(', ');
};

/** The stop's added lines no test ran, from RV-25, in words. */
export function coverageSentence(path: string, added: readonly number[], coverage: TourCoverage): string {
  if (coverage.status === 'none') return coverage.reason ? clip(`No coverage data: ${coverage.reason}`, 600) : 'No coverage data.';
  if (coverage.status === 'out-of-date') return 'No coverage data for the latest turn: the coverage result is out of date.';
  if (isTestPath(path)) return 'Test file: not counted for coverage.';
  if (!added.length) return 'No added lines to measure.';
  if (coverage.notInReport.has(path)) return 'Not in the coverage report, so not counted.';
  const ranges = coverage.untested.get(path);
  if (!ranges) return 'No added line here that the report counts.';
  const mine = new Set(added);
  const untested: number[] = [];
  for (const [a, b] of ranges) for (let n = a; n <= b; n++) if (mine.has(n)) untested.push(n);
  if (!untested.length) return 'Tests ran every counted line in this stop.';
  return clip(`${untested.length} line${untested.length === 1 ? '' : 's'} no test ran: ${rangesWords(untested)}.`, 600);
}

// ------------------------------------------------------------------------------------------------ state

/**
 * A stop's review state. A mark counts when its fingerprint is the stop's own. A stop without a mark that shares its
 * file with a mark whose stop is gone (a later turn rewrote the region it showed) is changed since review too.
 */
export function stopStates(stops: readonly Pick<TourStop, 'key' | 'fingerprint' | 'items'>[], marks: ReadonlyMap<string, string>): TourStopState[] {
  const keys = new Set(stops.map((s) => s.key));
  const orphanPaths = new Set<string>();
  for (const k of marks.keys()) if (!keys.has(k) && k.includes('@')) orphanPaths.add(k.slice(0, k.lastIndexOf('@')));
  return stops.map((s) => {
    const mark = marks.get(s.key);
    if (mark !== undefined) return mark === s.fingerprint ? 'reviewed' : 'changed';
    return s.items.some((i) => orphanPaths.has(i.path)) ? 'changed' : 'unreviewed';
  });
}

// ------------------------------------------------------------------------------------------------ build

const GROUP_RANK = (g: string) => (g.startsWith('t') ? 0 : g === 'user' ? 1 : g === 'unknown' ? 2 : 3);
const SKIM_KEY = 'skim';

export function buildTour(input: TourInputs): TourView {
  const { facts, coverage } = input;
  const notes: string[] = [];
  const reasons = new Map(input.files.map((f) => [f.path, skimReason(f)]));
  const drafts = input.files.flatMap((f) => draftsFor(f, reasons.get(f.path) ?? null));
  placeFindings(drafts, input.findings);
  // A flagged file is never hidden in Skim; a file without lines that is flagged goes to the turn of its finding.
  for (const d of drafts) {
    if (!d.sensitive.length) continue;
    d.skim = null;
    d.item = { ...d.item, reason: null };
    if (!d.turns.length && d.key.endsWith('@file')) {
      const t = d.sensitive.find((f) => f.turnIndex !== null)?.turnIndex ?? null;
      if (t !== null) {
        d.turns = [t];
        d.group = `t${t}`;
      }
    }
  }
  const skim = drafts.filter((d) => d.skim !== null).sort((a, b) => (a.path < b.path ? -1 : 1));
  const reviewable = drafts.filter((d) => d.skim === null);
  const graph = importGraph(input.files.map((f) => ({ path: f.path, text: f.text })));
  const groupKeys = [...new Set(reviewable.map((d) => d.group))].sort((a, b) => GROUP_RANK(a) - GROUP_RANK(b) || (turnOfNode(a) ?? 0) - (turnOfNode(b) ?? 0));
  const stops: Omit<TourStop, 'state'>[] = [];
  const groups: TourGroup[] = [];
  for (const g of groupKeys) {
    const turnIndex = turnOfNode(g);
    const prompt = turnIndex !== null ? (facts.prompts.get(turnIndex) ?? null) : null;
    groups.push({ key: g, kind: turnIndex !== null ? 'turn' : (g as 'user' | 'unknown'), turnIndex, prompt: prompt === null ? null : clip(prompt.trim(), TOUR_LIMITS.text) });
    const { order, testOf, imports } = orderStops(
      reviewable.filter((d) => d.group === g),
      graph,
    );
    for (const d of order) {
      const after = editSeq(g, d.turns, d.toolCallIds, d.unreported, facts);
      const evidence: TourEvidence = {
        approval: approvalSentence(g, d.toolCallIds, d.unreported, facts.approvals),
        checks: checkSentences(after, facts.checks),
        coverage: coverageSentence(d.path, d.added, coverage),
      };
      stops.push({
        key: d.key,
        fingerprint: contentHash([d.path, d.item.oldPath ?? '', ...d.body].join('\n')),
        kind: 'change',
        group: g,
        items: [d.item],
        turns: d.turns,
        role: d.sensitive.length ? 'sensitive' : isTestPath(d.path) ? 'test' : 'code',
        testOf: testOf.get(d) ?? null,
        imports: imports.get(d) ?? [],
        sensitive: d.sensitive.slice(0, 20).map((f) => ({ title: clip(f.title, 400), weight: f.weight })),
        unreported: d.unreported,
        evidence,
      });
    }
  }
  if (skim.length) {
    groups.push({ key: SKIM_KEY, kind: 'skim', turnIndex: null, prompt: null });
    const items = skim.slice(0, TOUR_LIMITS.items).map((d) => d.item);
    if (skim.length > items.length) notes.push(`Skim lists the first ${items.length} of ${skim.length} files.`);
    stops.push({
      key: SKIM_KEY,
      fingerprint: contentHash(skim.map((d) => [d.path, d.item.reason, d.item.oldPath ?? '', ...d.body].join('\n')).join('\n\n')),
      kind: 'skim',
      group: SKIM_KEY,
      items,
      turns: [...new Set(skim.flatMap((d) => d.turns))].sort((a, b) => a - b),
      role: 'skim',
      testOf: null,
      imports: [],
      sensitive: [],
      unreported: skim.some((d) => d.unreported),
      evidence: {
        approval: 'Skim: lockfiles, generated files, renames, formatting-only changes, binaries and mode changes. A glance is usually enough.',
        checks: [],
        coverage: 'Not measured for these files.',
      },
    });
  }
  let kept = stops;
  if (stops.length > TOUR_LIMITS.stops) {
    kept = [...stops.slice(0, TOUR_LIMITS.stops - 1), stops.at(-1)!];
    notes.push(`The tour shows ${TOUR_LIMITS.stops} of ${stops.length} stops; the others are still in the Files view.`);
  }
  const usedGroups = new Set(kept.map((s) => s.group));
  const states = stopStates(kept, facts.marks);
  const withState: TourStop[] = kept.map((s, i) => ({ ...s, state: states[i]! }));
  return {
    groups: groups.filter((g) => usedGroups.has(g.key)),
    stops: withState,
    reviewed: states.filter((s) => s === 'reviewed').length,
    changed: states.filter((s) => s === 'changed').length,
    notes,
  };
}

// ------------------------------------------------------------------------------------------------ navigation

/** The index after `from` (or before it, with `step` -1), clamped to the tour; null when there is nowhere to go. */
export function stepStop(count: number, from: number, step: 1 | -1): number | null {
  const to = from + step;
  return to < 0 || to >= count ? null : to;
}

/** The first stop after `from` (wrapping) that is not reviewed as it is now; null when every stop is reviewed. */
export function nextOpenStop(states: readonly TourStopState[], from: number): number | null {
  for (let k = 1; k <= states.length; k++) {
    const i = (from + k + states.length) % states.length;
    if (states[i] !== 'reviewed') return i;
  }
  return null;
}

/** "Stop 3 of 12 · 2 reviewed · 1 changed since you reviewed". */
export function tourProgressLabel(view: Pick<TourView, 'stops' | 'reviewed' | 'changed'>, index: number | null): string {
  const parts = [index === null ? `${view.stops.length} stop${view.stops.length === 1 ? '' : 's'}` : `Stop ${index + 1} of ${view.stops.length}`, `${view.reviewed} reviewed`];
  if (view.changed) parts.push(`${view.changed} changed since you reviewed`);
  return parts.join(' · ');
}

/** The group's heading: "Turn 3", "You", "Turn unknown" or "Skim". */
export function tourGroupTitle(g: Pick<TourGroup, 'kind' | 'turnIndex'>): string {
  if (g.kind === 'turn') return `Turn ${(g.turnIndex ?? 0) + 1}`;
  if (g.kind === 'user') return 'Your edits';
  if (g.kind === 'unknown') return 'Turn unknown';
  return 'Skim';
}

export const STOP_STATE_WORDS: Record<TourStopState, string> = { unreviewed: 'Not reviewed', reviewed: 'Reviewed', changed: 'Changed since you reviewed' };
