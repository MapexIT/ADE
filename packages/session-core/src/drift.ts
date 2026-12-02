import { DRIFT_LIMITS, type DriftFinding, type DriftKind, type DriftPlace, type DriftSide, type DriftState } from '@ade/contracts';

/**
 * PL-12 Drift. Pure functions over `git diff -U0 -M` output: which significant lines each session added, which names
 * it declared and removed, and where two sessions (or a session and the repository at its base) wrote the same thing.
 * No Node imports, no model; the same input gives the same findings on every platform. Runs are found by indexing one
 * side's normalised lines and extending maximal matches from the other side, so a pass is linear in the added lines
 * apart from lines that occur very often, which never start a run (`DRIFT_LIMITS.commonLine`).
 */

// ------------------------------------------------------------------------------------------- patch parsing

export interface DriftLine {
  /** 1-based line in the new file (added) or the old file (removed). */
  line: number;
  text: string;
}

export interface DriftHunk {
  added: DriftLine[];
  removed: DriftLine[];
}

export interface DriftFile {
  path: string;
  oldPath: string | null;
  status: 'added' | 'deleted' | 'modified' | 'renamed';
  binary: boolean;
  hunks: DriftHunk[];
}

function unquote(p: string): string {
  if (!p.startsWith('"') || !p.endsWith('"')) return p;
  return p.slice(1, -1).replace(/\\(["\\])/g, '$1').replace(/\\t/g, '\t').replace(/\\n/g, '\n');
}

/** `--- a/x`, `+++ b/x` or `/dev/null`; Git adds a tab after a name with a space. */
function headerPath(rest: string): string | null {
  const p = unquote(rest.replace(/\t$/, ''));
  if (p === '/dev/null') return null;
  return p.replace(/^[ab]\//, '');
}

/** The path of `diff --git a/x b/x` when the two halves agree (binary files and mode changes have no --- line). */
function gitLinePath(rest: string): string | null {
  const n = (rest.length - 5) / 2;
  if (!Number.isInteger(n) || n < 1) return null;
  if (!rest.startsWith('a/') || rest.slice(n + 2, n + 5) !== ' b/') return null;
  const a = rest.slice(2, n + 2);
  return a === rest.slice(n + 5) ? a : null;
}

/** Parses `git diff -U0 -M --no-color` text. CRLF line ends are dropped, so Windows and Linux read the same lines. */
export function parsePatch(patch: string): DriftFile[] {
  const files: DriftFile[] = [];
  const lines = patch.split('\n');
  let file: DriftFile | null = null;
  let hunk: DriftHunk | null = null;
  let oldNo = 0;
  let newNo = 0;
  let oldLeft = 0;
  let newLeft = 0;
  for (const raw of lines) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (hunk && (oldLeft > 0 || newLeft > 0)) {
      if (line.startsWith('-') && oldLeft > 0) {
        hunk.removed.push({ line: oldNo++, text: line.slice(1) });
        oldLeft--;
        continue;
      }
      if (line.startsWith('+') && newLeft > 0) {
        hunk.added.push({ line: newNo++, text: line.slice(1) });
        newLeft--;
        continue;
      }
      if (line.startsWith('\\')) continue;
      if (line.startsWith(' ')) {
        oldNo++;
        newNo++;
        oldLeft--;
        newLeft--;
        continue;
      }
    }
    if (line.startsWith('\\')) continue;
    if (line.startsWith('diff --git ')) {
      const p = gitLinePath(line.slice(11));
      file = { path: p ?? '', oldPath: null, status: 'modified', binary: false, hunks: [] };
      files.push(file);
      hunk = null;
      continue;
    }
    if (!file) continue;
    if (line.startsWith('new file mode')) file.status = 'added';
    else if (line.startsWith('deleted file mode')) file.status = 'deleted';
    else if (line.startsWith('rename from ')) {
      file.oldPath = unquote(line.slice(12));
      file.status = 'renamed';
    } else if (line.startsWith('rename to ')) file.path = unquote(line.slice(10));
    else if (line.startsWith('Binary files ') || line === 'GIT binary patch') file.binary = true;
    else if (line.startsWith('--- ')) {
      const p = headerPath(line.slice(4));
      if (p && file.status === 'renamed') file.oldPath = p;
      if (p && !file.path) file.path = p;
    } else if (line.startsWith('+++ ')) {
      const p = headerPath(line.slice(4));
      if (p) file.path = p;
    } else if (line.startsWith('@@')) {
      const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (!m) continue;
      oldNo = Number(m[1]);
      oldLeft = m[2] === undefined ? 1 : Number(m[2]);
      newNo = Number(m[3]);
      newLeft = m[4] === undefined ? 1 : Number(m[4]);
      // With a count of 0 the start names the line before the change.
      if (oldLeft === 0) oldNo++;
      if (newLeft === 0) newNo++;
      hunk = { added: [], removed: [] };
      file.hunks.push(hunk);
    }
  }
  return files.filter((f) => f.path);
}

// ------------------------------------------------------------------------------------------- what counts

const IGNORED_PATH = [
  /(^|\/)(node_modules|dist|build|out|vendor|target|\.git)\//,
  /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.lock|Gemfile\.lock|poetry\.lock|composer\.lock|go\.sum|Pipfile\.lock|packages\.lock\.json|uv\.lock)$/i,
  /\.min\.[a-z0-9]+$/i,
  /(\.snap|\.snapshot)$/i,
  /(^|\/)__snapshots__\//,
  /\.(generated|g)\.[a-z0-9]+$/i,
  /\.(map|svg|png|jpe?g|gif|ico|pdf|woff2?|ttf|lock)$/i,
];

/** Lockfiles, minified and generated files, snapshots and build output are never compared. */
export function ignoredPath(path: string): boolean {
  return IGNORED_PATH.some((r) => r.test(path));
}

const IMPORT_LINE =
  /^(import\b|export\s+(\*|\{[^}]*\})\s*from\b|from\s+[\w.]+\s+import\b|using\s+(static\s+)?[\w.]+\s*(=\s*[\w.]+\s*)?;|#\s*(include|import)\b|@import\b|(const|let|var)\s+[\w{}\s,:]+=\s*require\(|require\(|use\s+[\w:{}, *]+;|package\s+[\w.]+;?$|extern\s+crate\b|mod\s+\w+;$)/;
const COMMENT_LINE = /^(\/\/|\/\*|\*\/|\*(\s|$)|<!--|#\s|#$|--\s)/;
const PUNCTUATION_ONLY = /^[\p{P}\p{S}\s]*$/u;

/** A line that says something: not blank, not only punctuation, not an import, using or include, not a comment. */
export function significant(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  if (PUNCTUATION_ONLY.test(t)) return false;
  if (IMPORT_LINE.test(t)) return false;
  if (COMMENT_LINE.test(t)) return false;
  return true;
}

export const driftNormalise = (text: string): string => text.trim().replace(/\s+/g, ' ');

const KEYWORDS = new Set(
  (
    'function return const let var if else for while do switch case break continue class interface type export default async await new ' +
    'throw try catch finally import from def fn func fun struct enum trait impl pub mut static public private protected internal ' +
    'true false null undefined nil None True False this self yield in of is as not and or lambda with match where val'
  ).split(' '),
);

/** The line with every identifier that is not a keyword replaced by `_`: "identical once names are ignored". */
export const namesIgnored = (text: string): string => driftNormalise(text).replace(/[A-Za-z_$][\w$]*/g, (w) => (KEYWORDS.has(w) ? w : '_'));

/** FNV-1a, 32 bits, as eight hex digits. */
export function fnv1a(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** Two FNV-1a hashes (forward and of the reversed text): 64 bits, enough for ids that must not collide in practice. */
const hash64 = (text: string) => fnv1a(text) + fnv1a(`${text.length}:${[...text].reverse().join('')}`);

// ------------------------------------------------------------------------------------------- declarations

const NAME = '([A-Za-z_$][\\w$]*)';
const DECLARATIONS: RegExp[] = [
  // JavaScript and TypeScript functions
  new RegExp(`^\\s*(?:export\\s+)?(?:default\\s+)?(?:async\\s+)?function\\s*\\*?\\s*${NAME}`),
  // classes, interfaces, structs, enums, traits, records, protocols, objects (TS, C#, Java, Kotlin, Swift, Rust, Go types)
  new RegExp(
    `^\\s*(?:export\\s+)?(?:default\\s+)?(?:declare\\s+)?(?:(?:public|private|protected|internal|fileprivate|open|abstract|static|sealed|partial|final|data|pub(?:\\([^)]*\\))?)\\s+)*(?:class|interface|struct|enum|trait|record|protocol|object)\\s+${NAME}`,
  ),
  // Go type declarations
  new RegExp(`^type\\s+${NAME}\\s+(?:struct|interface|func|\\[|map|[A-Za-z])`),
  // TypeScript type aliases
  new RegExp(`^(?:export\\s+)?(?:declare\\s+)?type\\s+${NAME}\\s*(?:<[^=]*>)?\\s*=`),
  // top-level const, let and var (declaration position: no indentation)
  new RegExp(`^(?:export\\s+)?(?:declare\\s+)?(?:const|let|var)\\s+${NAME}\\s*[:=]`),
  // Python
  new RegExp(`^\\s*(?:async\\s+)?def\\s+${NAME}\\s*\\(`),
  // Go functions and methods
  new RegExp(`^func\\s+(?:\\([^)]*\\)\\s*)?${NAME}\\s*[([]`),
  // Rust
  new RegExp(`^\\s*(?:pub(?:\\([^)]*\\))?\\s+)?(?:const\\s+)?(?:async\\s+)?(?:unsafe\\s+)?(?:extern\\s+"[^"]*"\\s+)?fn\\s+${NAME}`),
  // Kotlin
  new RegExp(`^\\s*(?:(?:public|private|protected|internal|open|override|suspend|inline|operator|infix)\\s+)*fun\\s+(?:<[^>]*>\\s*)?(?:[\\w.]+\\.)?${NAME}\\s*\\(`),
  // Swift
  new RegExp(`^\\s*(?:(?:public|private|fileprivate|internal|open|static|override|final|mutating|@\\w+)\\s+)*func\\s+${NAME}`),
  // C# and Java methods with at least one modifier
  new RegExp(
    `^\\s*(?:(?:public|private|protected|internal|static|async|override|virtual|abstract|sealed|final|synchronized|extern|unsafe)\\s+)+[\\w<>\\[\\],.?]+\\s+${NAME}\\s*(?:<[^>]*>)?\\s*\\(`,
  ),
];

/** Names too common to mean two sessions built the same thing. */
const STOP_NAMES = new Set(
  (
    'main init setup teardown test tests render handler handle index default constructor tostring equals hashcode props state value ' +
    'result data options config error name type item items list self this args params context request response input output start ' +
    'stop run update create delete get set app props styles logger router server client module exports program string config ' +
    'setup describe before after beforeeach aftereach dispose close open load save reset clear apply call build parse format ' +
    'value values keys entries next done mock mocks fixture fixtures helper helpers utils util'
  ).split(' '),
);

/** Whether a declared name is worth comparing: long enough, not a common word, not a dunder. */
export function comparableName(name: string): boolean {
  return name.length >= DRIFT_LIMITS.minName && !STOP_NAMES.has(name.toLowerCase()) && !/^__.*__$/.test(name);
}

/** The name a line declares, if a pattern recognises it. */
export function declaration(text: string): string | null {
  for (const r of DECLARATIONS) {
    const m = r.exec(text);
    if (m?.[1]) return m[1];
  }
  return null;
}

/** Every comparable name declared in the lines, with its first line. */
export function declarations(lines: readonly DriftLine[], path: string): Map<string, DriftPlace> {
  const out = new Map<string, DriftPlace>();
  for (const l of lines) {
    const name = declaration(l.text);
    if (name && comparableName(name) && !out.has(name)) out.set(name, { path, line: l.line });
  }
  return out;
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Places in the lines that use `name` as a whole word. */
export function usesOf(name: string, lines: readonly DriftLine[], path: string): DriftPlace[] {
  const r = new RegExp(`(?<![\\w$])${escapeRegExp(name)}(?![\\w$])`);
  return lines.filter((l) => r.test(l.text) && declaration(l.text) !== name).map((l) => ({ path, line: l.line }));
}

// ------------------------------------------------------------------------------------------- per session

export interface BlockLine {
  line: number;
  text: string;
  norm: string;
  names: string;
}

/** The significant added lines of one hunk, in order. */
export interface Block {
  path: string;
  lines: BlockLine[];
}

export interface DriftAnalysis {
  files: DriftFile[];
  blocks: Block[];
  /** Comparable names declared in added lines, with the first place. */
  declared: Map<string, DriftPlace>;
  /** Comparable names declared in removed lines (old line numbers). */
  removed: Map<string, DriftPlace>;
  addedFiles: string[];
  deletedFiles: Set<string>;
  /** Removed line numbers per old path, to tell moved code from code that was already there. */
  removedLines: Map<string, Set<number>>;
  addedLines: number;
}

/** Everything one session's diff contributes; cached by the host per base and checkpoint. */
export function driftAnalyse(allFiles: readonly DriftFile[], leaveOut: (path: string) => boolean = () => false): DriftAnalysis {
  const files = allFiles.filter((f) => !f.binary && !ignoredPath(f.path) && !leaveOut(f.path));
  const blocks: Block[] = [];
  const declared = new Map<string, DriftPlace>();
  const removed = new Map<string, DriftPlace>();
  const removedLines = new Map<string, Set<number>>();
  let addedLines = 0;
  for (const f of files) {
    const oldPath = f.oldPath ?? f.path;
    for (const h of f.hunks) {
      addedLines += h.added.length;
      const lines = h.added.filter((l) => significant(l.text)).map((l) => ({ line: l.line, text: l.text, norm: driftNormalise(l.text), names: namesIgnored(l.text) }));
      if (lines.length) blocks.push({ path: f.path, lines });
      for (const [n, p] of declarations(h.added, f.path)) if (!declared.has(n)) declared.set(n, p);
      for (const [n, p] of declarations(h.removed, oldPath)) if (!removed.has(n)) removed.set(n, p);
      if (h.removed.length) {
        const set = removedLines.get(oldPath) ?? new Set<number>();
        for (const l of h.removed) set.add(l.line);
        removedLines.set(oldPath, set);
      }
    }
  }
  return {
    files,
    blocks,
    declared,
    removed,
    addedFiles: files.filter((f) => f.status === 'added').map((f) => f.path),
    deletedFiles: new Set(files.filter((f) => f.status === 'deleted').map((f) => f.path)),
    removedLines,
    addedLines,
  };
}

// ------------------------------------------------------------------------------------------- shared runs

export interface RunSide {
  block: number;
  start: number;
  /** Exclusive. */
  end: number;
}

export interface SharedRun {
  a: RunSide;
  b: RunSide;
  /** True when the text matches line for line; false when it matches only once names are ignored. */
  exact: boolean;
}

function longEnough(lines: readonly BlockLine[]): boolean {
  if (new Set(lines.map((l) => l.names)).size < DRIFT_LIMITS.minDistinctLines) return false;
  if (lines.length >= DRIFT_LIMITS.minLines) return true;
  return lines.length >= 2 && lines.reduce((n, l) => n + l.norm.length, 0) >= DRIFT_LIMITS.minChars;
}

const overlaps = (x: RunSide, y: RunSide) => x.block === y.block && x.start < y.end && y.start < x.end;

/**
 * Maximal runs of lines two sets of blocks share once names are ignored, at least 6 significant lines (or 240
 * characters). Overlapping runs merge into the longest.
 */
export function sharedRuns(a: readonly Block[], b: readonly Block[]): SharedRun[] {
  const index = new Map<string, [number, number][]>();
  a.forEach((blk, bi) =>
    blk.lines.forEach((l, li) => {
      const at = index.get(l.names);
      if (at) at.push([bi, li]);
      else index.set(l.names, [[bi, li]]);
    }),
  );
  const runs: SharedRun[] = [];
  b.forEach((blk, bj) => {
    const lb = blk.lines;
    for (let k = 0; k < lb.length; k++) {
      const at = index.get(lb[k]!.names);
      if (!at || at.length > DRIFT_LIMITS.commonLine) continue;
      for (const [bi, li] of at) {
        const la = a[bi]!.lines;
        // Only maximal runs: the lines before must differ.
        if (li > 0 && k > 0 && la[li - 1]!.names === lb[k - 1]!.names) continue;
        let m = 0;
        while (li + m < la.length && k + m < lb.length && la[li + m]!.names === lb[k + m]!.names) m++;
        const slice = la.slice(li, li + m);
        if (!longEnough(slice)) continue;
        let exact = true;
        for (let i = 0; i < m; i++) if (la[li + i]!.norm !== lb[k + i]!.norm) exact = false;
        runs.push({ a: { block: bi, start: li, end: li + m }, b: { block: bj, start: k, end: k + m }, exact });
      }
    }
  });
  runs.sort((x, y) => y.a.end - y.a.start - (x.a.end - x.a.start) || x.a.block - y.a.block || x.a.start - y.a.start || x.b.block - y.b.block || x.b.start - y.b.start);
  const kept: SharedRun[] = [];
  for (const r of runs) if (!kept.some((k) => overlaps(k.a, r.a) || overlaps(k.b, r.b))) kept.push(r);
  return kept;
}

// ------------------------------------------------------------------------------------------- findings

export interface DriftSessionInput {
  id: string;
  analysis: DriftAnalysis;
  /** Comparable names declared at the session's base, from one `git grep` (null when it was not checked). */
  baseDeclared: Map<string, DriftPlace[]> | null;
  /** The first user prompt's text. */
  prompt: string;
  workItemRef: string | null;
  /** Compare group, bulk run and workflow run ids: sessions started together on purpose share one. */
  groups: string[];
}

/** A finding before Intended is applied. */
export type RawDriftFinding = Omit<DriftFinding, 'state'>;

const NO_SIDE = (sessionId: string): DriftSide => ({ sessionId, path: '', line: 0, lines: 0 });

/** Stable id: kind, both sides' sessions and paths, the name and an anchor (the run's first normalised line). */
export function driftFindingId(kind: DriftKind, a: DriftSide, b: DriftSide, name: string | null, anchor = ''): string {
  return `${kind}:${hash64([kind, a.sessionId ?? '', b.sessionId ?? '', a.path, b.path, name ?? '', anchor].join('\u0000'))}`;
}

function sideOf(sessionId: string | null, block: Block, from: number, to: number): DriftSide {
  const first = block.lines[from]!;
  const last = block.lines[to - 1]!;
  return { sessionId, path: block.path, line: first.line, lines: last.line - first.line + 1 };
}

function finding(kind: DriftKind, a: DriftSide, b: DriftSide, name: string | null, lineCount: number, text: string, anchor = '', places: DriftPlace[] = []): RawDriftFinding {
  // Same and near-identical lines share an id, so an edit that turns one into the other keeps Intended's answer.
  const idKind = kind === 'near-lines' ? 'same-lines' : kind;
  return { id: driftFindingId(idKind, a, b, name, anchor), kind, a, b, name, lineCount, hash: fnv1a(text), places };
}

/**
 * The anchor of each run in an id: its order among the runs between the same two files, by first line. An edit inside
 * a run, or lines added above it, keeps the id; the hash of the text tells that it changed.
 */
function runAnchors(runs: readonly { pathA: string; pathB: string; lineA: number }[]): string[] {
  const order = runs.map((r, i) => ({ ...r, i })).sort((p, q) => (p.pathA < q.pathA ? -1 : p.pathA > q.pathA ? 1 : p.pathB < q.pathB ? -1 : p.pathB > q.pathB ? 1 : p.lineA - q.lineA));
  const out: string[] = new Array<string>(runs.length);
  const seen = new Map<string, number>();
  for (const r of order) {
    const k = `${r.pathA}\u0000${r.pathB}`;
    const n = seen.get(k) ?? 0;
    seen.set(k, n + 1);
    out[r.i] = String(n);
  }
  return out;
}

/** Built twice, same and near-identical lines, between two sessions. */
function lineFindings(x: DriftSessionInput, y: DriftSessionInput): RawDriftFinding[] {
  const runs = sharedRuns(x.analysis.blocks, y.analysis.blocks);
  const anchors = runAnchors(runs.map((r) => ({ pathA: x.analysis.blocks[r.a.block]!.path, pathB: y.analysis.blocks[r.b.block]!.path, lineA: x.analysis.blocks[r.a.block]!.lines[r.a.start]!.line })));
  return runs.map((r, i) => {
    const bx = x.analysis.blocks[r.a.block]!;
    const by = y.analysis.blocks[r.b.block]!;
    const a = sideOf(x.id, bx, r.a.start, r.a.end);
    const b = sideOf(y.id, by, r.b.start, r.b.end);
    const ta = bx.lines.slice(r.a.start, r.a.end).map((l) => l.norm);
    const tb = by.lines.slice(r.b.start, r.b.end).map((l) => l.norm);
    return finding(r.exact ? 'same-lines' : 'near-lines', a, b, null, Math.max(a.lines, b.lines), [...ta, '\u0000', ...tb].join('\n'), anchors[i]);
  });
}

const declaredAtBase = (s: DriftSessionInput, name: string) => (s.baseDeclared?.get(name)?.length ?? 0) > 0;

/** Built twice, same new name and same new file. */
function nameFindings(x: DriftSessionInput, y: DriftSessionInput, covered: RawDriftFinding[]): RawDriftFinding[] {
  const out: RawDriftFinding[] = [];
  for (const [name, px] of x.analysis.declared) {
    const py = y.analysis.declared.get(name);
    if (!py) continue;
    // A declaration a session rewrites is not new; one the base has is "Already in the repository".
    if (x.analysis.removed.has(name) || y.analysis.removed.has(name) || declaredAtBase(x, name) || declaredAtBase(y, name)) continue;
    const within = (side: DriftSide, p: DriftPlace) => side.path === p.path && p.line >= side.line && p.line < side.line + side.lines;
    if (covered.some((f) => within(f.a, px) && within(f.b, py))) continue;
    out.push(finding('same-name', { sessionId: x.id, path: px.path, line: px.line, lines: 1 }, { sessionId: y.id, path: py.path, line: py.line, lines: 1 }, name, 1, name));
  }
  const ys = new Set(y.analysis.addedFiles);
  for (const path of x.analysis.addedFiles) {
    if (!ys.has(path)) continue;
    const count = (s: DriftSessionInput) => s.analysis.files.find((f) => f.path === path)?.hunks.reduce((n, h) => n + h.added.length, 0) ?? 0;
    out.push(finding('same-file', { sessionId: x.id, path, line: 1, lines: count(x) }, { sessionId: y.id, path, line: 1, lines: count(y) }, null, Math.max(count(x), count(y)), path));
  }
  return out;
}

/** Removed here, used there: `x` removes a declaration that `y`'s new code still uses. */
function removedFindings(x: DriftSessionInput, y: DriftSessionInput): RawDriftFinding[] {
  const out: RawDriftFinding[] = [];
  for (const [name, p] of x.analysis.removed) {
    if (x.analysis.declared.has(name) || y.analysis.declared.has(name)) continue;
    // Still declared at the base in a file x keeps: the name goes on existing.
    const elsewhere = x.baseDeclared?.get(name)?.some((d) => d.path !== p.path && !x.analysis.deletedFiles.has(d.path)) ?? false;
    if (elsewhere) continue;
    const places: DriftPlace[] = [];
    for (const blk of y.analysis.files) {
      if (x.analysis.deletedFiles.has(blk.path)) continue;
      for (const h of blk.hunks) places.push(...usesOf(name, h.added, blk.path));
    }
    if (!places.length) continue;
    const first = places[0]!;
    out.push(
      finding(
        'removed-used',
        { sessionId: x.id, path: p.path, line: p.line, lines: 1 },
        { sessionId: y.id, path: first.path, line: first.line, lines: 1 },
        name,
        places.length,
        `${name}\u0000${places.map((q) => `${q.path}:${q.line}`).join(',')}`,
        '',
        places.slice(0, DRIFT_LIMITS.places),
      ),
    );
  }
  return out;
}

const words = (text: string) => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** Same request: one work item, or near-identical first prompts, unless the two were started together on purpose. */
export function sameRequest(
  a: Pick<DriftSessionInput, 'prompt' | 'workItemRef' | 'groups'>,
  b: Pick<DriftSessionInput, 'prompt' | 'workItemRef' | 'groups'>,
): { by: 'work-item'; ref: string } | { by: 'prompt'; overlap: number } | null {
  if (a.groups.some((g) => b.groups.includes(g))) return null;
  if (a.workItemRef && a.workItemRef === b.workItemRef) return { by: 'work-item', ref: a.workItemRef };
  const wa = words(a.prompt);
  const wb = words(b.prompt);
  if (wa.length < DRIFT_LIMITS.requestMinWords || wb.length < DRIFT_LIMITS.requestMinWords) return null;
  const sa = new Set(wa);
  const sb = new Set(wb);
  let both = 0;
  for (const w of sa) if (sb.has(w)) both++;
  const overlap = both / (sa.size + sb.size - both);
  return overlap >= DRIFT_LIMITS.requestOverlap ? { by: 'prompt', overlap } : null;
}

/** Every finding between pairs of sessions (Built twice, Removed here used there, Same request), most lines first. */
export function driftFindings(sessions: readonly DriftSessionInput[]): RawDriftFinding[] {
  const sorted = [...sessions].sort((p, q) => (p.id < q.id ? -1 : p.id > q.id ? 1 : 0));
  const out: RawDriftFinding[] = [];
  for (let i = 0; i < sorted.length; i++) {
    for (let j = i + 1; j < sorted.length; j++) {
      const x = sorted[i]!;
      const y = sorted[j]!;
      const lines = lineFindings(x, y);
      out.push(...lines, ...nameFindings(x, y, lines), ...removedFindings(x, y), ...removedFindings(y, x));
      const req = sameRequest(x, y);
      if (req) {
        const name = req.by === 'work-item' ? req.ref : null;
        out.push(finding('same-request', NO_SIDE(x.id), NO_SIDE(y.id), name, 0, req.by === 'work-item' ? req.ref : `${words(x.prompt).join(' ')}\u0000${words(y.prompt).join(' ')}`));
      }
    }
  }
  return orderFindings(out);
}

const KIND_ORDER: DriftKind[] = ['same-lines', 'near-lines', 'in-repository', 'removed-used', 'same-name', 'same-file', 'same-request'];

export function orderFindings<T extends RawDriftFinding>(list: readonly T[]): T[] {
  return [...list].sort((p, q) => q.lineCount - p.lineCount || KIND_ORDER.indexOf(p.kind) - KIND_ORDER.indexOf(q.kind) || (p.id < q.id ? -1 : p.id > q.id ? 1 : 0));
}

// ------------------------------------------------------------------------------------------- the repository

export interface GrepHit {
  path: string;
  line: number;
  text: string;
}

/** The two most distinctive lines of each long enough block: the longest ones. */
function distinctive(block: Block): string[] {
  if (!longEnough(block.lines)) return [];
  return [...block.lines]
    .map((l) => l.text.trim())
    .filter((t) => t.length >= 16)
    .sort((p, q) => q.length - p.length || (p < q ? -1 : 1))
    .slice(0, 2);
}

/**
 * Fixed-string patterns for one `git grep` at the session's base: the names it declares and removes (so the base's
 * declarations are known) and two distinctive lines per added block. At most 200, names first.
 */
export function repositoryPatterns(a: DriftAnalysis): string[] {
  const out = new Set<string>();
  for (const n of a.declared.keys()) out.add(n);
  for (const n of a.removed.keys()) out.add(n);
  for (const b of a.blocks) for (const l of distinctive(b)) out.add(l);
  return [...out].filter((p) => !p.includes('\n')).slice(0, DRIFT_LIMITS.patterns);
}

/** `git grep -n -z` output (`<commit>:<path>\0<line>\0<text>`) as hits; CR is dropped. */
export function parseGrep(out: string, commit: string): GrepHit[] {
  const hits: GrepHit[] = [];
  const prefix = `${commit}:`;
  for (const row of out.split('\n')) {
    if (!row) continue;
    const parts = row.split('\0');
    if (parts.length < 3) continue;
    const path = parts[0]!.startsWith(prefix) ? parts[0]!.slice(prefix.length) : parts[0]!;
    const line = Number(parts[1]);
    if (!Number.isInteger(line)) continue;
    hits.push({ path, line, text: parts.slice(2).join('\0').replace(/\r$/, '') });
  }
  return hits;
}

/** Names declared at the base, from the hits (a hit counts only when its line declares the name). */
export function baseDeclarations(hits: readonly GrepHit[], names: Iterable<string>): Map<string, DriftPlace[]> {
  const wanted = new Set(names);
  const out = new Map<string, DriftPlace[]>();
  for (const h of hits) {
    const name = declaration(h.text);
    if (!name || !wanted.has(name)) continue;
    const list = out.get(name) ?? [];
    list.push({ path: h.path, line: h.line });
    out.set(name, list);
  }
  return out;
}

/** Base files where both distinctive lines of a block were found: the ones worth reading to confirm a match. */
export function repositoryCandidates(a: DriftAnalysis, hits: readonly GrepHit[]): string[] {
  const at = new Map<string, Set<string>>();
  for (const h of hits) {
    const t = h.text.trim();
    const set = at.get(t) ?? new Set<string>();
    set.add(h.path);
    at.set(t, set);
  }
  const paths = new Set<string>();
  for (const b of a.blocks) {
    const [p, q] = distinctive(b);
    if (!p || !q) continue;
    const inP = [...(at.get(p) ?? [])];
    for (const path of inP) if (at.get(q)?.has(path)) paths.add(path);
  }
  return [...paths].sort().slice(0, DRIFT_LIMITS.repositoryFiles);
}

/** The significant lines of a whole file, as one block per run of lines (blank and punctuation lines are skipped). */
export function fileBlock(path: string, text: string): Block {
  const lines: BlockLine[] = [];
  text.split('\n').forEach((raw, i) => {
    const t = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (significant(t)) lines.push({ line: i + 1, text: t, norm: driftNormalise(t), names: namesIgnored(t) });
  });
  return { path, lines };
}

/**
 * Already in the repository for one session: declarations whose name the base declares in another file, and added
 * runs that the base already has in a file (`baseFiles`, read for the candidates). Code the session moved (the base
 * lines are among its removed lines) does not count.
 */
export function repositoryFindings(s: DriftSessionInput, baseFiles: ReadonlyMap<string, string>): RawDriftFinding[] {
  const out: RawDriftFinding[] = [];
  const a = s.analysis;
  for (const [name, p] of a.declared) {
    if (a.removed.has(name)) continue;
    const there = (s.baseDeclared?.get(name) ?? []).filter((d) => d.path !== p.path && !a.deletedFiles.has(d.path) && !a.removedLines.get(d.path)?.has(d.line));
    const first = there[0];
    if (!first) continue;
    out.push(finding('in-repository', { sessionId: s.id, path: p.path, line: p.line, lines: 1 }, { sessionId: null, path: first.path, line: first.line, lines: 1 }, name, 1, `${name}\u0000${first.path}`));
  }
  const files = [...baseFiles.entries()].sort(([p], [q]) => (p < q ? -1 : 1)).map(([path, text]) => fileBlock(path, text));
  if (files.length) {
    const runs = sharedRuns(files, a.blocks).filter((r) => {
      const base = files[r.a.block]!;
      const moved = a.removedLines.get(base.path);
      if (moved && base.lines.slice(r.a.start, r.a.end).every((l) => moved.has(l.line))) return false;
      return !a.deletedFiles.has(base.path);
    });
    const anchors = runAnchors(runs.map((r) => ({ pathA: a.blocks[r.b.block]!.path, pathB: files[r.a.block]!.path, lineA: a.blocks[r.b.block]!.lines[r.b.start]!.line })));
    runs.forEach((r, i) => {
      const base = files[r.a.block]!;
      const mine = a.blocks[r.b.block]!;
      const side = sideOf(s.id, mine, r.b.start, r.b.end);
      const other = sideOf(null, base, r.a.start, r.a.end);
      // A declaration inside the run is not reported a second time.
      const covered = out.findIndex((f) => f.name && f.a.path === side.path && f.a.line >= side.line && f.a.line < side.line + side.lines && f.b.path === other.path);
      if (covered >= 0) out.splice(covered, 1);
      const text = mine.lines.slice(r.b.start, r.b.end).map((l) => l.norm).join('\n');
      out.push(finding('in-repository', side, other, null, side.lines, text, `run:${anchors[i]}`));
    });
  }
  return out;
}

// ------------------------------------------------------------------------------------------- Intended and finds

/** Intended answers, by finding id: every hash the user marked. */
export function driftSeenFold(events: readonly { type: string; findingId?: string; hash?: string }[]): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const e of events) {
    if (e.type !== 'drift.seen' || !e.findingId || e.hash === undefined) continue;
    const set = out.get(e.findingId) ?? new Set<string>();
    set.add(e.hash);
    out.set(e.findingId, set);
  }
  return out;
}

/** New, Intended (the user marked this hash), or Changed since (marked, and the lines changed after). */
export function driftStateOf(f: RawDriftFinding, seen: ReadonlyMap<string, ReadonlySet<string>>): DriftState {
  const marks = seen.get(f.id);
  if (!marks) return 'new';
  return marks.has(f.hash) ? 'intended' : 'changed-since';
}

export function driftWithStates(list: readonly RawDriftFinding[], seen: ReadonlyMap<string, ReadonlySet<string>>): DriftFinding[] {
  return list.map((f) => ({ ...f, state: driftStateOf(f, seen) }));
}

export const driftInvolves = (f: Pick<DriftFinding, 'a' | 'b'>, sessionId: string) => f.a.sessionId === sessionId || f.b.sessionId === sessionId;

/** Findings that name the session and are not marked Intended: the chip's count. */
export const driftOpenFor = (list: readonly DriftFinding[], sessionId: string) => list.filter((f) => driftInvolves(f, sessionId) && f.state !== 'intended');

/** Ids already recorded in the session's `drift.found` events. */
export function driftFoundIds(events: readonly { type: string; findingIds?: string[] }[]): Set<string> {
  const out = new Set<string>();
  for (const e of events) if (e.type === 'drift.found') for (const id of e.findingIds ?? []) out.add(id);
  return out;
}

// ------------------------------------------------------------------------------------------- words

export const DRIFT_WORDS = {
  section: 'Drift',
  honest: 'ADE compares text, not meaning. Similar code can be right.',
  languages: 'Names are recognised in TypeScript, JavaScript, Python, Go, Rust, C#, Java, Kotlin and Swift.',
  kinds: {
    'same-lines': 'Built twice',
    'near-lines': 'Built twice',
    'same-name': 'Built twice',
    'same-file': 'Built twice',
    'in-repository': 'Already in the repository',
    'removed-used': 'Removed here, used there',
    'same-request': 'Same request',
  } satisfies Record<DriftKind, string>,
  states: { new: 'New', 'changed-since': 'Changed since', intended: 'Intended' } satisfies Record<DriftState, string>,
  stillWorking: 'Still working',
  skipped: { 'too-large': 'Too large to compare', 'repository-not-checked': 'Already in the repository was not checked', failed: 'Could not be compared' },
} as const;

const lineWord = (n: number) => (n === 1 ? '1 line' : `${n} lines`);
export const driftRange = (s: DriftSide) => (s.lines > 1 ? `${s.line} to ${s.line + s.lines - 1}` : `line ${s.line}`);

/** The middle of a row, e.g. "Same 14 lines" or "Near-identical 14 lines (names differ)". */
export function driftMeasure(f: Pick<DriftFinding, 'kind' | 'lineCount'>): string {
  if (f.kind === 'same-lines') return `Same ${lineWord(f.lineCount)}`;
  if (f.kind === 'near-lines') return `Near-identical ${lineWord(f.lineCount)} (names differ)`;
  return '';
}

/** The row's sentence after the kind, with session names from `nameOf`. */
export function driftSentence(f: Pick<DriftFinding, 'kind' | 'a' | 'b' | 'name' | 'lineCount' | 'places'>, nameOf: (id: string | null) => string): string {
  const a = nameOf(f.a.sessionId);
  const b = nameOf(f.b.sessionId);
  switch (f.kind) {
    case 'same-lines':
    case 'near-lines':
      return `${a} and ${b} · ${driftMeasure(f)} · ${f.a.path} ${driftRange(f.a)} and ${f.b.path} ${driftRange(f.b)}`;
    case 'same-name':
      return `${a} and ${b} both add ${f.name ?? ''}`;
    case 'same-file':
      return `${a} and ${b} both create ${f.a.path}`;
    case 'in-repository':
      return f.name ? `${a} adds ${f.name}; ${f.b.path} line ${f.b.line} has it` : `${a} adds ${lineWord(f.lineCount)} that ${f.b.path} ${driftRange(f.b)} already has`;
    case 'removed-used':
      return `${a} removes ${f.name ?? ''}; ${b}'s new code uses it in ${f.lineCount === 1 ? '1 place' : `${f.lineCount} places`}`;
    case 'same-request':
      return f.name ? `${a} and ${b} were both started from ${f.name}` : `${a} and ${b} were started with near-identical prompts`;
  }
}

/** One line from one session's point of view, for the `drift.found` event and its timeline card. */
export function driftSummary(f: Pick<DriftFinding, 'kind' | 'a' | 'b' | 'name' | 'lineCount' | 'places'>, sessionId: string, nameOf: (id: string | null) => string): string {
  const mineA = f.a.sessionId === sessionId;
  const other = nameOf(mineA ? f.b.sessionId : f.a.sessionId);
  switch (f.kind) {
    case 'same-lines':
      return `${other} added the same ${lineWord(f.lineCount)} as this session.`;
    case 'near-lines':
      return `${other} added ${lineWord(f.lineCount)} that match this session's once names are ignored.`;
    case 'same-name':
      return `${other} also adds ${f.name ?? ''}.`;
    case 'same-file':
      return `${other} also creates ${f.a.path}.`;
    case 'in-repository':
      return f.name ? `This session adds ${f.name}; ${f.b.path} line ${f.b.line} already has it.` : `This session adds ${lineWord(f.lineCount)} that ${f.b.path} already has.`;
    case 'removed-used':
      return mineA ? `${other}'s new code uses ${f.name ?? ''}, which this session removes.` : `${other} removes ${f.name ?? ''}, which this session's new code uses.`;
    case 'same-request':
      return f.name ? `${other} was also started from ${f.name}.` : `${other} was started with a near-identical prompt.`;
  }
}

/** The polite announcement once per pass. */
export const driftCountText = (n: number) => (n === 1 ? '1 drift finding' : `${n} drift findings`);
