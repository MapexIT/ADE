import { TERRITORY_LIMITS, type TerritoryClaim, type TerritoryFolder, type TerritoryLayer, type TerritoryOwner } from '@ade/contracts';
import { fencePath, fencesOverlap, globToRegExp, inFence } from './fence.ts';

/**
 * PL-15 Territory: pure folding of who works where. `buildFolders` turns the tracked files of the checkout's HEAD and
 * the owners' claims (changed, read, fenced, planned, landed) into one entry per folder; `contestOf` says which
 * cells two or more owners change, fence or plan; `forecast` lists what a path pattern would meet. Paths are
 * repository-relative with `/`; `caseInsensitive` comes from the caller (true on Windows), as for fences (CN-10).
 */

export interface TrackedFile {
  path: string;
  bytes: number;
}

/** The kinds that make a cell contested when two or more owners hold them there. */
export const CONTEST_KINDS: readonly TerritoryLayer[] = ['changed', 'fenced', 'planned'];

/** The folder of a repository path ('' for a file at the top). */
export const folderOf = (path: string): string => {
  const at = path.lastIndexOf('/');
  return at === -1 ? '' : path.slice(0, at);
};

/** The folder and every folder above it, nearest first, ending with '' (the repository). */
export function ancestors(folder: string): string[] {
  const out: string[] = [];
  let f = folder;
  for (;;) {
    out.push(f);
    if (f === '') return out;
    f = folderOf(f);
  }
}

interface Item {
  ownerId: string;
  kind: TerritoryLayer;
  /** The folder the item is attributed to. */
  folder: string;
  /** Tracked files it counts for (0 for a pattern that names no tracked file yet). */
  files: number;
  added: number;
  removed: number;
  /** What the side panel names: the file, or the pattern. */
  label: string;
}

class FolderIndex {
  readonly folders = new Map<string, TerritoryFolder>();
  /** Folder paths and file paths as they are compared (lower case when case is ignored). */
  private readonly folderKeys = new Map<string, string>();
  private readonly fileKeys = new Map<string, string>();
  /** Every tracked file with its compare key, for pattern matching. */
  readonly files: { path: string; key: string }[] = [];
  private readonly ci: boolean;

  constructor(tracked: readonly TrackedFile[], ci: boolean) {
    this.ci = ci;
    this.ensure('');
    for (const f of tracked) {
      const path = fencePath(f.path);
      if (!path) continue;
      const bytes = Math.max(0, f.bytes);
      const dir = folderOf(path);
      for (const a of ancestors(dir)) {
        const folder = this.ensure(a);
        folder.bytes += bytes;
        folder.files += 1;
      }
      const own = this.folders.get(dir)!;
      own.ownBytes += bytes;
      own.ownFiles += 1;
      const key = this.key(path);
      this.fileKeys.set(key, path);
      this.files.push({ path, key });
    }
  }

  key(path: string): string {
    return this.ci ? path.toLowerCase() : path;
  }

  private ensure(path: string): TerritoryFolder {
    let f = this.folders.get(path);
    if (!f) {
      f = { path, bytes: 0, files: 0, ownBytes: 0, ownFiles: 0, claims: [], ownClaims: [] };
      this.folders.set(path, f);
      this.folderKeys.set(this.key(path), path);
    }
    return f;
  }

  /** The tracked file as Git names it, or null. */
  file(path: string): string | null {
    return this.fileKeys.get(this.key(fencePath(path))) ?? null;
  }

  /** The deepest folder that exists at HEAD at or above `folder` (always at least ''). */
  nearest(folder: string): string {
    for (const a of ancestors(fencePath(folder))) {
      const hit = this.folderKeys.get(this.key(a));
      if (hit !== undefined) return hit;
    }
    return '';
  }
}

/** The literal folders of a pattern before its first wildcard (`src/b/**` gives `src/b`; `**\/*.ts` gives ''). */
export function literalPrefix(glob: string): string {
  const parts = fencePath(glob).split('/');
  const out: string[] = [];
  for (const p of parts) {
    if (/[*?]/.test(p)) break;
    out.push(p);
  }
  return out.join('/');
}

/** Tracked files a set of patterns names, using each pattern's literal prefix to skip what cannot match. */
function matchFiles(index: FolderIndex, globs: readonly string[], ci: boolean): string[] {
  const out = new Set<string>();
  for (const glob of globs) {
    const re = globToRegExp(glob, ci);
    const prefix = index.key(literalPrefix(glob));
    for (const f of index.files) {
      if (prefix && f.key !== prefix && !f.key.startsWith(`${prefix}/`)) continue;
      if (re.test(f.path)) out.add(f.path);
    }
  }
  return [...out];
}

function itemsOf(owner: TerritoryOwner, index: FolderIndex, ci: boolean): Item[] {
  const items: Item[] = [];
  const place = (kind: TerritoryLayer, raw: string, added = 0, removed = 0) => {
    const tracked = index.file(raw);
    const path = tracked ?? fencePath(raw);
    if (!path) return;
    items.push({ ownerId: owner.id, kind, folder: tracked ? folderOf(tracked) : index.nearest(folderOf(path)), files: 1, added, removed, label: path });
  };
  const changeKind: TerritoryLayer = owner.type === 'landing' ? 'landed' : 'changed';
  for (const c of owner.changed) place(changeKind, c.path, c.added, c.removed);
  for (const r of owner.read) place('read', r);
  if (owner.globs.length && owner.type !== 'landing') {
    const kind: TerritoryLayer = owner.type === 'plan-task' ? 'planned' : 'fenced';
    const matched = matchFiles(index, owner.globs, ci);
    for (const path of matched) items.push({ ownerId: owner.id, kind, folder: folderOf(path), files: 1, added: 0, removed: 0, label: path });
    // A pattern that names no tracked file yet (a folder still to be made) still claims the folder it would sit in.
    for (const glob of owner.globs) {
      const re = globToRegExp(glob, ci);
      if (matched.some((p) => re.test(p))) continue;
      items.push({ ownerId: owner.id, kind, folder: index.nearest(literalPrefix(glob)), files: 0, added: 0, removed: 0, label: fencePath(glob) });
    }
  }
  return items;
}

function addClaim(list: Map<string, TerritoryClaim>, item: Item) {
  const key = `${item.kind}\0${item.ownerId}`;
  let claim = list.get(key);
  if (!claim) {
    claim = { ownerId: item.ownerId, kind: item.kind, files: 0, added: 0, removed: 0, paths: [] };
    list.set(key, claim);
  }
  claim.files += item.files;
  claim.added += item.added;
  claim.removed += item.removed;
  if (claim.paths.length < TERRITORY_LIMITS.claimPaths && !claim.paths.includes(item.label)) claim.paths.push(item.label);
}

/**
 * One entry per folder of the tracked files, parents before children, each with its tracked bytes and files and
 * the claims on it and on everything under it. A changed or read path that HEAD does not track (a new file) counts
 * on the deepest folder of it that exists; so does a pattern that names no tracked file yet.
 */
export function buildFolders(files: readonly TrackedFile[], owners: readonly TerritoryOwner[], caseInsensitive: boolean): TerritoryFolder[] {
  const index = new FolderIndex(files, caseInsensitive);
  const claims = new Map<string, Map<string, TerritoryClaim>>();
  const own = new Map<string, Map<string, TerritoryClaim>>();
  const bucket = (m: Map<string, Map<string, TerritoryClaim>>, folder: string) => {
    let b = m.get(folder);
    if (!b) m.set(folder, (b = new Map()));
    return b;
  };
  for (const owner of owners) {
    for (const item of itemsOf(owner, index, caseInsensitive)) {
      addClaim(bucket(own, item.folder), item);
      for (const a of ancestors(item.folder)) addClaim(bucket(claims, a), item);
    }
  }
  const out = [...index.folders.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  for (const f of out) {
    f.claims = [...(claims.get(f.path)?.values() ?? [])];
    f.ownClaims = [...(own.get(f.path)?.values() ?? [])];
  }
  return out;
}

/** The direct child folders of a folder, largest first (ties by name). */
export function childFolders(folders: readonly TerritoryFolder[], parent: string): TerritoryFolder[] {
  return folders
    .filter((f) => f.path !== parent && f.path !== '' && folderOf(f.path) === parent)
    .sort((a, b) => b.bytes - a.bytes || (a.path < b.path ? -1 : 1));
}

export interface Contest {
  /** Distinct owners holding a contest kind here. */
  owners: string[];
  sessions: number;
  planTasks: number;
}

/**
 * Which owners change, fence or plan within a cell, among the layers shown. Two or more make the cell contested.
 * `typeOf` tells sessions from plan tasks for the wording.
 */
export function contestOf(claims: readonly TerritoryClaim[], typeOf: (ownerId: string) => TerritoryOwner['type'] | undefined, layers: ReadonlySet<TerritoryLayer> = new Set(CONTEST_KINDS)): Contest {
  const owners: string[] = [];
  for (const c of claims) {
    if (!CONTEST_KINDS.includes(c.kind) || !layers.has(c.kind)) continue;
    const type = typeOf(c.ownerId);
    if (type !== 'session' && type !== 'plan-task') continue;
    if (!owners.includes(c.ownerId)) owners.push(c.ownerId);
  }
  const planTasks = owners.filter((o) => typeOf(o) === 'plan-task').length;
  return { owners, sessions: owners.length - planTasks, planTasks };
}

export const isContested = (c: Contest) => c.owners.length >= 2;

/** "Contested: 2 sessions", "Contested: 1 session and 1 plan task". Empty when the cell is not contested. */
export function contestLabel(c: Contest): string {
  if (!isContested(c)) return '';
  const s = `${c.sessions} ${c.sessions === 1 ? 'session' : 'sessions'}`;
  const p = `${c.planTasks} ${c.planTasks === 1 ? 'plan task' : 'plan tasks'}`;
  if (!c.planTasks) return `Contested: ${s}`;
  if (!c.sessions) return `Contested: ${p}`;
  return `Contested: ${s} and ${p}`;
}

export type ForecastKind = 'changing' | 'fenced' | 'planned' | 'landed';

export interface ForecastHit {
  ownerId: string;
  type: TerritoryOwner['type'];
  kinds: ForecastKind[];
  /** The owner's files and patterns that meet the pattern, at most 5. */
  with: string[];
}

/**
 * What a session fenced to `globs` would meet: live sessions that changed files there or whose fence may name the
 * same files, plan tasks not yet started whose paths may, and landings not yet committed there. Empty is free ground.
 */
export function forecast(globs: readonly string[], owners: readonly TerritoryOwner[], caseInsensitive: boolean): ForecastHit[] {
  const wanted = globs.map((g) => fencePath(g.trim())).filter(Boolean);
  if (!wanted.length) return [];
  const out: ForecastHit[] = [];
  for (const o of owners) {
    const kinds: ForecastKind[] = [];
    const changed = o.changed.map((c) => c.path).filter((p) => inFence(p, wanted, caseInsensitive));
    const meet = fencesOverlap(wanted, o.globs, [], caseInsensitive);
    if (changed.length) kinds.push(o.type === 'landing' ? 'landed' : 'changing');
    if (meet.length && o.type === 'session') kinds.push('fenced');
    if (meet.length && o.type === 'plan-task') kinds.push('planned');
    if (kinds.length) out.push({ ownerId: o.id, type: o.type, kinds, with: [...meet, ...changed].filter((x, i, all) => all.indexOf(x) === i).slice(0, 5) });
  }
  return out;
}

/** Splits what the user typed in the forecast box into patterns: commas, semicolons and line breaks separate them. */
export const splitPatterns = (text: string): string[] =>
  text
    .split(/[,;\r\n]+/)
    .map((p) => fencePath(p.trim()))
    .filter((p, i, all) => p && all.indexOf(p) === i);
