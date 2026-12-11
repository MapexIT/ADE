import { COVERAGE_LIMITS, COVERAGE_REPORT_PATHS, type CoverageFileResult, type CoverageFormat, type CoverageTurnRow, type LineRange } from '@ade/contracts';
import { isTestPath, repoPath } from './receipt.ts';
import { parseHunks } from './repeats.ts';

/**
 * RV-25 Untested changes: the pure half. Coverage reports are read by one parser per format (a Strategy), their file
 * paths are mapped onto the repository, and the lines this session added (from `git diff -U0`, parsed by RV-23's
 * hunk parser) are set against them. Nothing here touches the disk or Git; the host hands in text.
 */

// ------------------------------------------------------------------------------------------------ reports

/** Hits per 1-based line of one file, as a report gives it. Lines a report leaves out are not code to it. */
export interface FileHits {
  /** The path exactly as the report wrote it. */
  path: string;
  lines: Map<number, number>;
}

export interface ParsedReport {
  files: FileHits[];
  /** Folders the report says its relative paths start from (Cobertura's `<source>`). */
  sources: string[];
}

/** One report format: how to recognise it and how to read it. */
export interface ReportParser {
  readonly format: CoverageFormat;
  /** True when the text looks like this format (used when the format is not given). */
  detect(text: string): boolean;
  /** Throws a plain `Error` with a short reason when the text is not this format. */
  parse(text: string): ParsedReport;
}

function addHit(files: Map<string, FileHits>, path: string, line: number, hits: number) {
  if (!Number.isFinite(line) || line < 1 || !Number.isFinite(hits)) return;
  let f = files.get(path);
  if (!f) {
    f = { path, lines: new Map() };
    files.set(path, f);
  }
  f.lines.set(line, Math.max(f.lines.get(line) ?? 0, Math.max(0, hits)));
}

/** lcov tracefile: `SF:<path>`, `DA:<line>,<hits>[,<checksum>]`, `end_of_record`. */
export const lcovParser: ReportParser = {
  format: 'lcov',
  detect: (text) => /^SF:/m.test(text) && /^end_of_record/m.test(text),
  parse(text) {
    const files = new Map<string, FileHits>();
    let current: string | null = null;
    let any = false;
    for (const raw of text.split('\n')) {
      const line = raw.replace(/\r$/, '');
      if (line.startsWith('SF:')) {
        current = line.slice(3).trim();
        any = true;
        if (current && !files.has(current)) files.set(current, { path: current, lines: new Map() });
      } else if (line.startsWith('DA:') && current) {
        const [l, h] = line.slice(3).split(',');
        addHit(files, current, Number(l), Number(h));
      } else if (line === 'end_of_record') {
        current = null;
      }
    }
    if (!any) throw new Error('it has no SF: lines');
    return { files: [...files.values()], sources: [] };
  },
};

interface IstanbulFile {
  path?: unknown;
  statementMap?: Record<string, { start?: { line?: unknown } }>;
  s?: Record<string, unknown>;
  data?: IstanbulFile;
}

/**
 * Istanbul's `coverage-final.json`: per file a `statementMap` and the hit count `s` of each statement. A line's hits
 * are the most of the statements that start on it, as Istanbul's own line coverage counts them.
 */
export const istanbulParser: ReportParser = {
  format: 'istanbul',
  detect: (text) => /^\s*\{/.test(text) && text.includes('"statementMap"'),
  parse(text) {
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error('it is not valid JSON');
    }
    if (!json || typeof json !== 'object' || Array.isArray(json)) throw new Error('it is not an Istanbul coverage object');
    const files = new Map<string, FileHits>();
    for (const [key, value] of Object.entries(json as Record<string, IstanbulFile>)) {
      const entry = value?.data ?? value;
      if (!entry || typeof entry !== 'object' || !entry.statementMap || !entry.s) continue;
      const path = typeof entry.path === 'string' ? entry.path : key;
      files.set(path, { path, lines: new Map() });
      for (const [id, loc] of Object.entries(entry.statementMap)) {
        addHit(files, path, Number(loc?.start?.line), Number(entry.s[id] ?? 0));
      }
    }
    if (!files.size && Object.keys(json).length) throw new Error('it has no statement maps');
    return { files: [...files.values()], sources: [] };
  },
};

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decodeXml = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });

function attributes(text: string): Map<string, string> {
  const out = new Map<string, string>();
  const re = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) out.set(m[1]!, decodeXml(m[2] ?? m[3] ?? ''));
  return out;
}

/**
 * Cobertura XML (coverlet for .NET, coverage.py's `coverage xml`, and many others): `<class filename="...">` holds
 * `<line number="3" hits="1"/>`; relative file names start from one of the `<source>` folders.
 */
export const coberturaParser: ReportParser = {
  format: 'cobertura',
  detect: (text) => /<coverage[\s>]/.test(text) && /<class\s/.test(text),
  parse(text) {
    if (!/<coverage[\s>]/.test(text)) throw new Error('it has no <coverage> element');
    const sources: string[] = [];
    for (const m of text.matchAll(/<source>([\s\S]*?)<\/source>/g)) {
      const s = decodeXml(m[1]!.trim());
      if (s) sources.push(s);
    }
    const files = new Map<string, FileHits>();
    let current: string | null = null;
    for (const m of text.matchAll(/<(\/?)(class|line)\b([^>]*?)\/?>/g)) {
      const [, close, tag, attrs = ''] = m;
      if (tag === 'class') {
        if (close) {
          current = null;
          continue;
        }
        current = attributes(attrs).get('filename') ?? null;
        if (current && !files.has(current)) files.set(current, { path: current, lines: new Map() });
      } else if (!close && current) {
        const a = attributes(attrs);
        addHit(files, current, Number(a.get('number')), Number(a.get('hits') ?? 0));
      }
    }
    return { files: [...files.values()], sources };
  },
};

const GO_BLOCK = /^(.+):(\d+)\.\d+,(\d+)\.\d+ (\d+) (\d+)$/;

/** Go coverprofile (`go test -coverprofile`): `mode: set`, then `file.go:L1.C1,L2.C2 statements count` per block. */
export const goParser: ReportParser = {
  format: 'go',
  detect: (text) => /^mode: (set|count|atomic)\s*$/m.test(text.split('\n', 1)[0] ?? ''),
  parse(text) {
    const lines = text.split('\n').map((l) => l.replace(/\r$/, ''));
    if (!/^mode: /.test(lines[0] ?? '')) throw new Error('it does not start with "mode:"');
    const files = new Map<string, FileHits>();
    for (const line of lines.slice(1)) {
      const m = GO_BLOCK.exec(line.trim());
      if (!m) continue;
      const [, path, from, to, statements, count] = m;
      if (!files.has(path!)) files.set(path!, { path: path!, lines: new Map() });
      if (Number(statements) === 0) continue;
      const end = Math.min(Number(to), Number(from) + 10_000);
      for (let l = Number(from); l <= end; l++) addHit(files, path!, l, Number(count));
    }
    return { files: [...files.values()], sources: [] };
  },
};

/** Every parser by format; `detectFormat` tries them in this order. */
export const REPORT_PARSERS: Record<CoverageFormat, ReportParser> = { lcov: lcovParser, istanbul: istanbulParser, cobertura: coberturaParser, go: goParser };

/** The format a file is in, from its name first (the usual paths) and then its content. */
export function detectFormat(text: string, path?: string): CoverageFormat | null {
  const name = path?.replace(/\\/g, '/').split('/').pop()?.toLowerCase() ?? '';
  const byName = COVERAGE_REPORT_PATHS.find((p) => p.path.split('/').pop() === name)?.format ?? (name.endsWith('.info') ? 'lcov' : null);
  if (byName && REPORT_PARSERS[byName].detect(text)) return byName;
  return (Object.values(REPORT_PARSERS).find((p) => p.detect(text))?.format ?? null) as CoverageFormat | null;
}

/** Reads a report in the given format, or the one it looks like. The error is a reason in words. */
export function parseReport(text: string, format: CoverageFormat | null, path?: string): { format: CoverageFormat; report: ParsedReport } | { error: string } {
  const f = format ?? detectFormat(text, path);
  if (!f) return { error: 'its format is not lcov, Istanbul JSON, Cobertura XML or Go coverprofile' };
  try {
    return { format: f, report: REPORT_PARSERS[f].parse(text) };
  } catch (err) {
    return { error: `it is not a valid ${f === 'istanbul' ? 'Istanbul JSON' : f === 'cobertura' ? 'Cobertura XML' : f === 'go' ? 'Go coverprofile' : 'lcov'} report: ${(err as Error).message}` };
  }
}

// ------------------------------------------------------------------------------------------------ paths

export interface PathContext {
  /** Absolute folders the report's absolute paths may start with: the copy the tests ran in, and its real path. */
  roots: readonly string[];
  /** The run configuration's folder relative to the repository ('' for the root), where relative paths start. */
  cwd: string;
  /** Cobertura `<source>` folders. */
  sources?: readonly string[];
  /** Repository paths that matter (the changed files); only these are ever returned. */
  known: ReadonlySet<string>;
  /** Compare without case (Windows). */
  caseInsensitive?: boolean;
}

const slashes = (p: string) => p.replace(/\\/g, '/');
const DRIVE = /^[A-Za-z]:\//;
const isAbsolute = (p: string) => p.startsWith('/') || DRIVE.test(p);

/** `a/./b/../c` to `a/c`; null when it climbs out of the repository. */
function normalise(p: string): string | null {
  const out: string[] = [];
  for (const part of p.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!out.length) return null;
      out.pop();
    } else out.push(part);
  }
  return out.join('/') || null;
}

const joinRel = (...parts: string[]) => normalise(parts.filter(Boolean).join('/'));

/**
 * Maps a path from a report onto a changed file of the repository, or null. Tried in order: an absolute path under
 * one of the roots; a relative path from the configuration's folder, from the repository root and from each
 * Cobertura source; then a unique match on whole trailing path segments (Go's module paths, and absolute paths from
 * a folder ADE does not know, such as a container's).
 */
export function mapReportPath(raw: string, ctx: PathContext): string | null {
  const p = slashes(raw.trim().replace(/^file:\/\//, '')).replace(/^\/([A-Za-z]:\/)/, '$1');
  if (!p) return null;
  const fold = (s: string) => (ctx.caseInsensitive ? s.toLowerCase() : s);
  const known = new Map([...ctx.known].map((k) => [fold(k), k]));
  const candidates: (string | null)[] = [];
  const cwd = slashes(ctx.cwd).replace(/^\.\/?/, '');
  if (isAbsolute(p)) {
    candidates.push(repoPath(p, [...ctx.roots]));
  } else {
    candidates.push(joinRel(cwd, p), normalise(p));
  }
  for (const source of ctx.sources ?? []) {
    const s = slashes(source).replace(/\/+$/, '');
    if (isAbsolute(p)) continue;
    if (isAbsolute(s)) {
      const rel = repoPath(`${s}/${p}`, [...ctx.roots]);
      candidates.push(rel ? normalise(rel) : null);
    } else candidates.push(joinRel(cwd, s, p), joinRel(s, p));
  }
  for (const c of candidates) {
    const hit = c ? known.get(fold(c)) : undefined;
    if (hit) return hit;
  }
  // Trailing segments: the longest changed path that ends the report's path, when only one has that length.
  const folded = fold(p);
  let best: string | null = null;
  let bestLen = 0;
  let tie = false;
  for (const [k, original] of known) {
    if (folded === k || folded.endsWith(`/${k}`)) {
      if (k.length > bestLen) {
        best = original;
        bestLen = k.length;
        tie = false;
      } else if (k.length === bestLen) tie = true;
    }
  }
  return best && !tie ? best : null;
}

/** The report's hits keyed by repository path (only changed files). Two report paths for one file are merged. */
export function hitsByPath(report: ParsedReport, ctx: Omit<PathContext, 'sources'>): Map<string, Map<number, number>> {
  const out = new Map<string, Map<number, number>>();
  for (const f of report.files) {
    const path = mapReportPath(f.path, { ...ctx, sources: report.sources });
    if (!path) continue;
    const lines = out.get(path) ?? new Map<number, number>();
    for (const [l, h] of f.lines) lines.set(l, Math.max(lines.get(l) ?? 0, h));
    out.set(path, lines);
  }
  return out;
}

/** File extensions (lower case, with the dot) the report covers, for "not in the report". */
export function reportExtensions(report: ParsedReport): Set<string> {
  const out = new Set<string>();
  for (const f of report.files) {
    const ext = extension(f.path);
    if (ext) out.add(ext);
  }
  return out;
}

function extension(path: string): string | null {
  const name = slashes(path).split('/').pop() ?? '';
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot).toLowerCase() : null;
}

// ------------------------------------------------------------------------------------------------ added lines

/** No hunk is left out of a coverage measurement; the patch itself is capped by the host. */
const ALL_HUNKS = 1_000_000;

/** The 1-based new-side line numbers each file gained, from `git diff -U0` text. */
export function addedLines(patch: string): Map<string, number[]> {
  const out = new Map<string, number[]>();
  for (const h of parseHunks(patch, ALL_HUNKS).hunks) {
    if (!h.added.length) continue;
    const list = out.get(h.path) ?? [];
    for (let i = 0; i < h.added.length; i++) list.push(h.newStart + i);
    out.set(h.path, list);
  }
  return out;
}

/** Sorted line numbers to inclusive ranges: [3, 4, 5, 9] to [[3, 5], [9, 9]]. */
export function toRanges(lines: Iterable<number>): LineRange[] {
  const sorted = [...new Set(lines)].sort((a, b) => a - b);
  const out: LineRange[] = [];
  for (const l of sorted) {
    const last = out[out.length - 1];
    if (last && l === last[1] + 1) last[1] = l;
    else out.push([l, l]);
  }
  return out;
}

export function fromRanges(ranges: readonly LineRange[]): number[] {
  const out: number[] = [];
  for (const [a, b] of ranges) for (let l = a; l <= b; l++) out.push(l);
  return out;
}

export const rangeCount = (ranges: readonly LineRange[]) => ranges.reduce((n, [a, b]) => n + (b - a + 1), 0);

/** "7-12, 20" for a prompt; "line 7" or "lines 7-12" for one range. */
export const rangesText = (ranges: readonly LineRange[]) => ranges.map(([a, b]) => (a === b ? String(a) : `${a}-${b}`)).join(', ');

export interface Measurement {
  files: CoverageFileResult[];
  notInReport: string[];
}

/**
 * Sets the added lines against the report. Test files are left out (their own coverage says nothing). A line the
 * report does not list is not code to the tool (a blank line, a comment, a brace) and is not counted. A changed file
 * the report does not mention at all is "not in the report" when the report covers other files of its kind
 * (extension); otherwise (a README, a lock file) it is not mentioned.
 */
export function measure(added: ReadonlyMap<string, readonly number[]>, hits: ReadonlyMap<string, ReadonlyMap<number, number>>, extensions: ReadonlySet<string>): Measurement {
  const files: CoverageFileResult[] = [];
  const notInReport: string[] = [];
  for (const [path, lines] of [...added].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (isTestPath(path) || !lines.length) continue;
    const fileHits = hits.get(path);
    if (!fileHits) {
      const ext = extension(path);
      if (ext && extensions.has(ext)) notInReport.push(path);
      continue;
    }
    const measured = lines.filter((l) => fileHits.has(l));
    if (!measured.length) continue;
    files.push({
      path,
      measured: toRanges(measured).slice(0, COVERAGE_LIMITS.ranges),
      untested: toRanges(measured.filter((l) => (fileHits.get(l) ?? 0) === 0)).slice(0, COVERAGE_LIMITS.ranges),
    });
  }
  return { files: files.slice(0, COVERAGE_LIMITS.files), notInReport: notInReport.slice(0, COVERAGE_LIMITS.paths) };
}

/** A traced line, as RV-17 gives it (only what the split by turn needs). */
export interface TurnOrigin {
  line: number;
  side: 'new' | 'old';
  turnIndex: number | null;
  kind: 'agent' | 'user' | 'unreported' | 'unknown';
}

/**
 * Lines that never ran, by the turn whose checkpoint first shows them. Unreported lines belong to their turn; lines
 * the user edited read You; a line the trace does not place reads Turn unknown. Turns in order, then You, then unknown.
 */
export function turnSplit(files: readonly CoverageFileResult[], origins: ReadonlyMap<string, readonly TurnOrigin[]>): CoverageTurnRow[] {
  const byTurn = new Map<number, number>();
  let user = 0;
  let unknown = 0;
  for (const f of files) {
    const index = new Map((origins.get(f.path) ?? []).filter((o) => o.side === 'new').map((o) => [o.line, o]));
    for (const line of fromRanges(f.untested)) {
      const o = index.get(line);
      if (!o || o.kind === 'unknown' || (o.kind !== 'user' && o.turnIndex === null)) unknown++;
      else if (o.kind === 'user') user++;
      else byTurn.set(o.turnIndex!, (byTurn.get(o.turnIndex!) ?? 0) + 1);
    }
  }
  const rows: CoverageTurnRow[] = [...byTurn].sort(([a], [b]) => a - b).map(([turnIndex, untested]) => ({ kind: 'agent', turnIndex, untested }));
  if (user) rows.push({ kind: 'user', turnIndex: null, untested: user });
  if (unknown) rows.push({ kind: 'unknown', turnIndex: null, untested: unknown });
  return rows.slice(0, COVERAGE_LIMITS.turns);
}

// ------------------------------------------------------------------------------------------------ old tests

/**
 * What the old-tests run puts back: test files the session changed get their base version, test files it added are
 * removed. A deleted test file is put back too (the old tests include it).
 */
export function oldTestPlan(changes: readonly { path: string; status: string; oldPath?: string | null }[]): { restore: string[]; remove: string[] } {
  const restore: string[] = [];
  const remove: string[] = [];
  for (const c of changes) {
    if (c.status === 'renamed' && c.oldPath) {
      if (isTestPath(c.oldPath)) restore.push(c.oldPath);
      if (isTestPath(c.path)) remove.push(c.path);
      continue;
    }
    if (!isTestPath(c.path)) continue;
    if (c.status === 'added') remove.push(c.path);
    else restore.push(c.path);
  }
  return { restore: [...new Set(restore)].sort(), remove: [...new Set(remove)].sort() };
}

/**
 * Lines that ran in the coverage run and never ran with the base test files: run only by tests this session wrote.
 * A file the old-tests report does not mention ran under none of the old tests, so all of its run lines count.
 */
export function onlyNewTests(
  coverage: readonly CoverageFileResult[],
  old: { files: readonly CoverageFileResult[]; notInReport: readonly string[] },
): { path: string; lines: LineRange[]; count: number }[] {
  const oldByPath = new Map(old.files.map((f) => [f.path, f]));
  const absent = new Set(old.notInReport);
  const out: { path: string; lines: LineRange[]; count: number }[] = [];
  for (const f of coverage) {
    const untested = new Set(fromRanges(f.untested));
    const ran = fromRanges(f.measured).filter((l) => !untested.has(l));
    const o = oldByPath.get(f.path);
    let only: number[] = [];
    if (o) {
      const oldUntested = new Set(fromRanges(o.untested));
      only = ran.filter((l) => oldUntested.has(l));
    } else if (absent.has(f.path)) only = ran;
    if (only.length) out.push({ path: f.path, lines: toRanges(only), count: only.length });
  }
  return out;
}
