import { FenceGlob, type TerritoryClaim, type TerritoryLayer, type TerritoryOwner, type TerritoryView } from '@ade/contracts';
import { bytesText, childFolders, contestLabel, contestOf, splitPatterns, type Contest, type ForecastHit } from '@ade/session-core';
import { create } from 'zustand';
import { host } from './bridge.ts';

/**
 * PL-15 Territory: the page's view per workspace and its wording. The helpers are pure and unit tested; the map and
 * the table both draw from `cellsAt`, so they always show the same cells with the same words.
 */

interface TerritoryStore {
  views: Record<string, TerritoryView>;
  /** When each workspace's view last loaded, for the at most once in 10 s focus refresh. */
  loadedAt: Record<string, number>;
  load(workspaceId: string): Promise<void>;
}

export const useTerritory = create<TerritoryStore>((set) => ({
  views: {},
  loadedAt: {},
  async load(workspaceId) {
    const view = await host.call('territory.view', { workspaceId });
    set((s) => ({ views: { ...s.views, [workspaceId]: view }, loadedAt: { ...s.loadedAt, [workspaceId]: Date.now() } }));
  },
}));

/** A turn ended, a session changed state, a fence was set or something landed: reload a view that is open. */
export function followTerritory(): () => void {
  return host.on('territory.changed', ({ workspaceId }) => {
    const s = useTerritory.getState();
    if (s.views[workspaceId]) void s.load(workspaceId).catch(() => undefined);
  });
}

export const FOCUS_REFRESH_MS = 10_000;
export const dueForRefresh = (loadedAt: number | undefined, now: number) => !loadedAt || now - loadedAt >= FOCUS_REFRESH_MS;

// ------------------------------------------------------------------ layers

export const LAYERS: readonly { id: TerritoryLayer; label: string; description: string }[] = [
  { id: 'changed', label: 'Changed', description: 'Files each live session changed, with its mark and line counts' },
  { id: 'read', label: 'Read', description: 'Files each agent read, where the agent reports reads' },
  { id: 'fenced', label: 'Fences', description: 'Outlines where a session is fenced (CN-10)' },
  { id: 'planned', label: 'Planned', description: 'Paths of plan tasks not started yet (PL-08)' },
  { id: 'landed', label: 'Landed', description: 'Landings in your checkout not committed yet (RV-22)' },
];
export const DEFAULT_LAYERS: ReadonlySet<TerritoryLayer> = new Set<TerritoryLayer>(['changed', 'fenced', 'planned']);

/** Toggles kept in `localStorage` as a list; anything unreadable falls back to the defaults. */
export const LAYERS_KEY = 'ade.territory.layers';
export function parseLayers(raw: string | null | undefined): Set<TerritoryLayer> {
  try {
    const list = JSON.parse(raw ?? 'null') as unknown;
    if (Array.isArray(list)) return new Set(list.filter((x): x is TerritoryLayer => LAYERS.some((l) => l.id === x)));
  } catch {
    // fall through
  }
  return new Set(DEFAULT_LAYERS);
}

// ------------------------------------------------------------------ cells

export interface Cell {
  /** The folder path, or `<folder>/` for the files directly in a folder. */
  key: string;
  /** The folder to open, or null for the files-here cell. */
  folder: string | null;
  name: string;
  bytes: number;
  files: number;
  /** Claims among the layers shown. */
  claims: TerritoryClaim[];
  /** The cell has folders under it to open. */
  drillable: boolean;
}

export const FILES_HERE = 'Files here';
const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1) || 'Repository';

export function visibleClaims(claims: readonly TerritoryClaim[], layers: ReadonlySet<TerritoryLayer>): TerritoryClaim[] {
  return claims.filter((c) => layers.has(c.kind));
}

/** The cells of one folder: its subfolders, largest first, then the files directly in it when it has any. */
export function cellsAt(view: Pick<TerritoryView, 'folders'>, folder: string, layers: ReadonlySet<TerritoryLayer>): Cell[] {
  const kids = childFolders(view.folders, folder);
  const hasKids = new Set(view.folders.map((f) => f.path.slice(0, Math.max(0, f.path.lastIndexOf('/')))));
  const cells: Cell[] = kids.map((f) => ({ key: f.path, folder: f.path, name: nameOf(f.path), bytes: f.bytes, files: f.files, claims: visibleClaims(f.claims, layers), drillable: hasKids.has(f.path) }));
  const here = view.folders.find((f) => f.path === folder);
  if (here && (here.ownFiles > 0 || here.ownClaims.length)) {
    cells.push({ key: `${folder}/`, folder: null, name: FILES_HERE, bytes: here.ownBytes, files: here.ownFiles, claims: visibleClaims(here.ownClaims, layers), drillable: false });
  }
  return cells;
}

/** A leaf folder's own entry, for the side panel after drilling. */
export function folderCell(view: Pick<TerritoryView, 'folders'>, path: string, layers: ReadonlySet<TerritoryLayer>): Cell | null {
  const f = view.folders.find((x) => x.path === path);
  if (!f) return null;
  return { key: f.path, folder: f.path, name: nameOf(f.path), bytes: f.bytes, files: f.files, claims: visibleClaims(f.claims, layers), drillable: false };
}

/** Repository › src › a */
export function breadcrumb(folder: string): { name: string; path: string }[] {
  const out = [{ name: 'Repository', path: '' }];
  if (!folder) return out;
  const parts = folder.split('/');
  parts.forEach((p, i) => out.push({ name: p, path: parts.slice(0, i + 1).join('/') }));
  return out;
}

export const parentOf = (folder: string) => (folder.includes('/') ? folder.slice(0, folder.lastIndexOf('/')) : '');

export function ownerTypes(view: Pick<TerritoryView, 'owners'>): (id: string) => TerritoryOwner['type'] | undefined {
  const m = new Map(view.owners.map((o) => [o.id, o.type]));
  return (id) => m.get(id);
}

export function cellContest(cell: Pick<Cell, 'claims'>, view: Pick<TerritoryView, 'owners'>, layers: ReadonlySet<TerritoryLayer>): Contest {
  return contestOf(cell.claims, ownerTypes(view), layers);
}

/** How much goes on in a cell: changed lines, plus one for each other claimed file. */
export function weightOf(claims: readonly TerritoryClaim[]): number {
  return claims.reduce((n, c) => n + (c.kind === 'changed' || c.kind === 'landed' ? Math.max(1, c.added + c.removed) : Math.max(1, c.files)), 0);
}

export const INTENSITY_WORDS = ['No activity', 'Light activity', 'Some activity', 'Busy', 'Busiest'] as const;

/** 0 (nothing) to 4 (the busiest at this level), relative to the busiest cell shown. */
export function intensity(weight: number, maxWeight: number): 0 | 1 | 2 | 3 | 4 {
  if (weight <= 0 || maxWeight <= 0) return 0;
  const share = weight / maxWeight;
  return share > 0.75 ? 4 : share > 0.4 ? 3 : share > 0.15 ? 2 : 1;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Distinct owners of a kind in a cell. */
const ownersOf = (claims: readonly TerritoryClaim[], kind: TerritoryLayer) => claims.filter((c) => c.kind === kind);

/** The cell's state in words, one phrase per layer that has something: "Changed by 2 sessions (+12 −3)". */
export function cellPhrases(claims: readonly TerritoryClaim[]): string[] {
  const out: string[] = [];
  const changed = ownersOf(claims, 'changed');
  if (changed.length) {
    const added = changed.reduce((n, c) => n + c.added, 0);
    const removed = changed.reduce((n, c) => n + c.removed, 0);
    out.push(`Changed by ${plural(changed.length, 'session')} (+${added} −${removed})`);
  }
  const read = ownersOf(claims, 'read');
  if (read.length) out.push(`Read by ${plural(read.length, 'session')}`);
  const fenced = ownersOf(claims, 'fenced');
  if (fenced.length) out.push(`Fenced by ${plural(fenced.length, 'session')}`);
  const planned = ownersOf(claims, 'planned');
  if (planned.length) out.push(`Planned in ${plural(planned.length, 'task')}`);
  const landed = ownersOf(claims, 'landed');
  if (landed.length) out.push(`Landed, not committed: ${plural(landed.reduce((n, c) => n + c.files, 0), 'file')}`);
  return out;
}

/** Everything a cell says, for its accessible name and tooltip: name, size, contest, phrases, activity. */
export function cellSummary(cell: Cell, contest: Contest, level: number): string {
  const parts = [cell.name, `${bytesText(cell.bytes)} in ${plural(cell.files, 'file')}`];
  const label = contestLabel(contest);
  if (label) parts.push(label);
  const phrases = cellPhrases(cell.claims);
  parts.push(...(phrases.length ? phrases : ['No sessions here']));
  parts.push(INTENSITY_WORDS[level]!);
  return parts.join('. ');
}

/** "+12 −3" for one session's changes in a cell. */
export const linesText = (c: Pick<TerritoryClaim, 'added' | 'removed'>) => `+${c.added} −${c.removed}`;

export interface OwnerRow {
  owner: TerritoryOwner;
  /** One phrase per thing the owner does in the cell. */
  doing: string[];
  /** Up to 20 files or patterns. */
  paths: string[];
}

/** What each owner does in a cell, in words, sessions first, then plan tasks, then landings. */
export function ownerRows(claims: readonly TerritoryClaim[], owners: readonly TerritoryOwner[]): OwnerRow[] {
  const byOwner = new Map<string, TerritoryClaim[]>();
  for (const c of claims) byOwner.set(c.ownerId, [...(byOwner.get(c.ownerId) ?? []), c]);
  const order: Record<TerritoryOwner['type'], number> = { session: 0, 'plan-task': 1, landing: 2 };
  const rows: OwnerRow[] = [];
  for (const [id, list] of byOwner) {
    const owner = owners.find((o) => o.id === id);
    if (!owner) continue;
    const doing: string[] = [];
    const paths: string[] = [];
    for (const c of list) {
      if (c.kind === 'changed') doing.push(`Changing ${plural(c.files, 'file')} (${linesText(c)})`);
      if (c.kind === 'read') doing.push(`Reading ${plural(c.files, 'file')}`);
      if (c.kind === 'fenced') doing.push(`Fenced here: ${owner.globs.join(', ')}`);
      if (c.kind === 'planned') doing.push(`Planned${owner.plan ? ` in ${owner.plan.title}` : ''}: ${owner.globs.join(', ')}`);
      if (c.kind === 'landed') doing.push(`Landed, not committed: ${plural(c.files, 'file')} (${linesText(c)})`);
      for (const p of c.paths) if (!paths.includes(p)) paths.push(p);
    }
    rows.push({ owner, doing, paths: paths.slice(0, 20) });
  }
  return rows.sort((a, b) => order[a.owner.type] - order[b.owner.type] || a.owner.title.localeCompare(b.owner.title));
}

export const FORECAST_WORDS: Record<ForecastHit['kinds'][number], string> = {
  changing: 'changing files there',
  fenced: 'fenced there',
  planned: 'planned there',
  landed: 'landed there, not committed',
};

/** "Changing files there and fenced there: src/b, src/b/y.ts". */
export function forecastLine(hit: ForecastHit): string {
  const words = hit.kinds.map((k) => FORECAST_WORDS[k]);
  const head = words.join(' and ');
  return `${head.charAt(0).toUpperCase()}${head.slice(1)}${hit.with.length ? `: ${hit.with.join(', ')}` : ''}`;
}

/** The header line: "5 files · 1.2 MB · 3 live sessions". */
export function headerLine(view: Pick<TerritoryView, 'totalFiles' | 'totalBytes' | 'liveSessions' | 'truncated'>): string {
  const parts = [plural(view.totalFiles, 'tracked file'), bytesText(view.totalBytes), view.liveSessions ? plural(view.liveSessions, 'live session') : 'No agents at work'];
  if (view.truncated) parts.push('Only the first 200,000 files are drawn');
  return parts.join(' · ');
}

/** The patterns typed, each checked as a fence pattern (CN-10); the first problem in words. */
export function parsePatterns(text: string): { globs: string[]; error: string | null } {
  const globs: string[] = [];
  for (const p of splitPatterns(text)) {
    const parsed = FenceGlob.safeParse(p);
    if (!parsed.success) return { globs: [], error: `${p}: ${parsed.error.issues[0]?.message ?? 'not a pattern'}` };
    globs.push(parsed.data);
  }
  if (globs.length > 20) return { globs: [], error: 'Use at most 20 patterns.' };
  return { globs, error: null };
}
