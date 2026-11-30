import type { SensitiveCategory, SensitiveWeight } from '@ade/contracts';
import { matchLines, toLines } from '../trace.ts';

/**
 * RV-18 Sensitive changes: the shapes every detector shares. Pure: the host reads Git and hands in each changed file;
 * nothing here touches Git, the disk, the network or a model.
 */

/** One changed file between the base commit and the worktree now. */
export interface SensitiveFile {
  /** Relative to the repository, `/` between folders. */
  path: string;
  oldPath: string | null;
  status: 'added' | 'modified' | 'deleted' | 'renamed' | 'typechange';
  /** Git's octal modes, `000000` when that side has no file. */
  oldMode: string;
  newMode: string;
  oldSha: string;
  newSha: string;
  /** Text of each side; null when absent, binary, too big or a lockfile (never read). */
  oldText: string | null;
  newText: string | null;
  binary: boolean;
  /** Bytes on the new side; null when unknown or deleted. */
  size: number | null;
}

/** What the host learnt from the base commit before the detectors run. */
export interface DetectorContext {
  files: readonly SensitiveFile[];
  /** `ecosystem:name` to the folders of the base manifests that already use it ('' is the repository root). */
  usedInBase: ReadonlyMap<string, readonly string[]>;
  /** True when more manifests existed than were read. */
  usedCut: boolean;
  /** Candidate host names (lower case) that already appear somewhere in the base commit. */
  hostsInBase: ReadonlySet<string>;
  /** Lockfile paths that exist in the base commit or now. */
  lockfiles: readonly string[];
  /** False where Git does not track executable bits (`core.filemode=false`); the files detector then skips them. */
  fileModeTracked: boolean;
}

/** A finding before the session's events say who asked for it and how it got there. */
export interface RawFinding {
  category: SensitiveCategory;
  kind: string;
  weight: SensitiveWeight;
  path: string;
  /** New-side line, or null for a whole-file finding. */
  line: number | null;
  /** Old-side line of a removal, to find the turn that removed it. */
  oldLine?: number | null;
  title: string;
  detail: string | null;
  /** What the finding is about inside its file (a package name, a host, a marker): part of the id's stable slot. */
  subject: string;
  /** The normalised text it was found in: the id's content part. Never a secret value. */
  content: string;
  /** Words that count as the user mentioning it in a prompt (package name, file name, host). */
  terms: string[];
  /** Set on dependency findings, so the route looks for an install command naming the package. */
  install?: { ecosystem: string; name: string };
  /** npm package name for the registry look-up. */
  lookup?: string | null;
}

/** One detector per category, all behind the same interface. */
export interface Detector {
  readonly category: SensitiveCategory;
  detect(ctx: DetectorContext): RawFinding[];
}

// ------------------------------------------------------------------------------------------------ helpers

export const basename = (path: string) => path.slice(path.lastIndexOf('/') + 1);
export const dirname = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');

/** Where a manifest lives, in words: its folder, or "the repository root". */
export const folderLabel = (dir: string) => dir || 'the repository root';

export interface DiffLine {
  /** 1-based line number on its side. */
  line: number;
  text: string;
}

const diffCache = new WeakMap<SensitiveFile, { added: DiffLine[]; removed: DiffLine[] }>();

/** Lines added on the new side and removed from the old side, with the same minimal diff Trace uses. */
export function lineChanges(file: SensitiveFile): { added: DiffLine[]; removed: DiffLine[] } {
  const hit = diffCache.get(file);
  if (hit) return hit;
  const a = toLines(file.oldText).lines;
  const b = toLines(file.newText).lines;
  const match = matchLines(a, b);
  const added: DiffLine[] = [];
  const kept = new Uint8Array(a.length);
  for (let i = 0; i < b.length; i++) {
    const m = match[i]!;
    if (m === -1) added.push({ line: i + 1, text: stripCr(b[i]!) });
    else kept[m] = 1;
  }
  const removed: DiffLine[] = [];
  for (let i = 0; i < a.length; i++) if (!kept[i]) removed.push({ line: i + 1, text: stripCr(a[i]!) });
  const out = { added, removed };
  diffCache.set(file, out);
  return out;
}

const stripCr = (s: string) => (s.endsWith('\r') ? s.slice(0, -1) : s);

/** A line as an id sees it: trimmed, inner whitespace collapsed. Moving or re-indenting it keeps the id. */
export const normalise = (text: string) => text.trim().replace(/\s+/g, ' ');

/** The first new-side line (1-based) whose text matches, or null. */
export function findLine(text: string | null, test: (line: string) => boolean): number | null {
  if (!text) return null;
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) if (test(stripCr(lines[i]!))) return i + 1;
  return null;
}

/** A 53-bit string hash (cyrb53) in base 36: short, stable across runs and platforms. Not cryptographic. */
export function shortHash(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/** Regex-safe text. */
export const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Matches `term` as a whole word: letters, digits, `_` and `-` never touch it, nor a `.` followed by more name. */
export function wordRe(term: string, flags = 'i'): RegExp {
  return new RegExp(`(?<![A-Za-z0-9_@/.-])${escapeRe(term)}(?![A-Za-z0-9_-])(?!\\.[A-Za-z0-9])`, flags);
}

/** Paths that are lockfiles: compared by presence and line counts only, never read. */
const LOCKFILES: Record<string, string> = {
  'package-lock.json': 'npm',
  'npm-shrinkwrap.json': 'npm',
  'pnpm-lock.yaml': 'npm',
  'yarn.lock': 'npm',
  'bun.lockb': 'npm',
  'bun.lock': 'npm',
  'poetry.lock': 'python',
  'uv.lock': 'python',
  'Pipfile.lock': 'python',
  'pdm.lock': 'python',
  'Cargo.lock': 'cargo',
  'go.sum': 'go',
  'packages.lock.json': 'dotnet',
};

export function lockfileEcosystem(path: string): string | null {
  return LOCKFILES[basename(path)] ?? null;
}

export const isLockfile = (path: string) => lockfileEcosystem(path) !== null;

/** Files whose words are prose, where markers and commands are usually examples. */
export const isProse = (path: string) => /\.(?:md|mdx|markdown|txt|rst|adoc)$/i.test(path);
