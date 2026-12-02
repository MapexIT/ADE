import { AGENT_LABELS, type AgentId, type Landing, type LandingCarried, type LandingFile, type LandingFileState, type LandingsView, type TryRun } from '@ade/contracts';
import { UNCOMMITTED_STATES } from '@ade/session-core';
import { create } from 'zustand';
import { host } from './bridge.ts';

/**
 * RV-22 Landings: the page's view per workspace, the latest Try without run, and the page's wording and grouping.
 * The helpers are pure and unit tested.
 */

interface LandingsStore {
  views: Record<string, LandingsView>;
  runs: Record<string, TryRun | null>;
  /** When each workspace's view last loaded, for the at most once in 10 s focus refresh. */
  loadedAt: Record<string, number>;
  load(workspaceId: string): Promise<void>;
}

export const useLandings = create<LandingsStore>((set) => ({
  views: {},
  runs: {},
  loadedAt: {},
  async load(workspaceId) {
    const view = await host.call('landings.view', { workspaceId });
    set((s) => ({
      views: { ...s.views, [workspaceId]: view },
      runs: { ...s.runs, [workspaceId]: s.runs[workspaceId]?.id === view.run?.id && s.runs[workspaceId] ? s.runs[workspaceId] : view.run },
      loadedAt: { ...s.loadedAt, [workspaceId]: Date.now() },
    }));
  },
}));

/** Something landed or was taken back: reload a view that is open. A Try without step: keep the run. */
export function followLandings(): () => void {
  return host.on('landings.changed', ({ workspaceId, run }) => {
    const s = useLandings.getState();
    if (run) useLandings.setState({ runs: { ...s.runs, [workspaceId]: run } });
    else if (s.views[workspaceId]) void s.load(workspaceId).catch(() => undefined);
  });
}

/** The focus refresh: at most once in 10 s. */
export const FOCUS_REFRESH_MS = 10_000;
export const dueForRefresh = (loadedAt: number | undefined, now: number) => !loadedAt || now - loadedAt >= FOCUS_REFRESH_MS;

// ------------------------------------------------------------------ wording

export const displayName = (l: Pick<Landing, 'identity' | 'title'>) => l.identity?.name ?? l.title;
export const agentName = (id: string | null) => (id ? (AGENT_LABELS[id as AgentId] ?? id) : 'Unknown agent');
const short = (sha: string) => sha.slice(0, 7);

export const FILE_STATE_WORDS: Record<LandingFileState, string> = {
  'as-landed': 'As landed',
  'changed-since': 'Changed since',
  committed: 'Committed',
  'taken-back': 'Taken back',
  gone: 'Gone',
};

/** A file's state in words, naming the later landing or the commit when there is one. */
export function fileStateText(f: LandingFile, nameOf: (landingId: string) => string | null): string {
  if (!f.state) return 'No state kept';
  if (f.state === 'changed-since' && f.laterLandingId) {
    const name = nameOf(f.laterLandingId);
    return name ? `Changed since, by a later landing (${name})` : 'Changed since, by a later landing';
  }
  if (f.state === 'committed' && f.commit) return `Committed in ${short(f.commit)}`;
  return FILE_STATE_WORDS[f.state];
}

export function statLine(files: readonly Pick<LandingFile, 'added' | 'removed'>[]): string {
  const added = files.reduce((n, f) => n + f.added, 0);
  const removed = files.reduce((n, f) => n + f.removed, 0);
  return `${files.length} ${files.length === 1 ? 'file' : 'files'} · +${added} −${removed}`;
}

/** "Landed 14:02 from Kestrel (Codex) · Applied cleanly". */
export function landedLine(l: Landing, timeText: string): string {
  const how = l.how === 'clean' ? ' · Applied cleanly' : l.how === 'three-way' ? ' · Applied with a three-way merge' : '';
  return `Landed ${timeText} from ${displayName(l)} (${agentName(l.agentId)})${how}`;
}

export function carriedLines(c: LandingCarried): string[] {
  const n = (k: number, one: string, many: string) => (k ? [`${k} ${k === 1 ? one : many}`] : []);
  return [
    ...n(c.unreviewed, 'file not reviewed', 'files not reviewed'),
    ...n(c.receipts, 'claim without proof', 'claims without proof'),
    ...n(c.sensitive, 'sensitive change not seen', 'sensitive changes not seen'),
    ...n(c.staleReads, 'stale read', 'stale reads'),
  ];
}

export const relativeTime = (iso: string, now = Date.now()): string => {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 60) return 'just now';
  const units: [number, string][] = [
    [604_800, 'week'],
    [86_400, 'day'],
    [3600, 'hour'],
    [60, 'minute'],
  ];
  for (const [size, name] of units) {
    const k = Math.floor(s / size);
    if (k >= 1) return `${k} ${name}${k === 1 ? '' : 's'} ago`;
  }
  return 'just now';
};

export const clockTime = (iso: string) => {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

export const isUncommitted = (l: Pick<Landing, 'state' | 'kind' | 'patchKept'>) => l.kind === 'apply' && l.patchKept && UNCOMMITTED_STATES.includes(l.state);

// ------------------------------------------------------------------ the ledger

export type LedgerItem = { type: 'heading'; key: string; label: string } | { type: 'row'; landing: Landing };

/**
 * The ledger in groups: Not committed, Committed (one group per commit), Taken back, On their own branches, and Read
 * only for landings kept in place or from before Landings. Newest first inside each group; empty groups are left out.
 */
export function ledgerItems(landings: readonly Landing[]): LedgerItem[] {
  const notCommitted: Landing[] = [];
  const committed = new Map<string, Landing[]>();
  const takenBack: Landing[] = [];
  const branches: Landing[] = [];
  const readOnly: Landing[] = [];
  for (const l of landings) {
    if (l.kind === 'keep' || l.kind === 'legacy') readOnly.push(l);
    else if (l.kind === 'commit' || l.kind === 'merged') branches.push(l);
    else if (l.state === 'taken-back') takenBack.push(l);
    else if (l.state === 'committed') committed.set(l.commit ?? '', [...(committed.get(l.commit ?? '') ?? []), l]);
    else notCommitted.push(l);
  }
  const out: LedgerItem[] = [];
  const group = (key: string, label: string, list: Landing[]) => {
    if (!list.length) return;
    out.push({ type: 'heading', key, label: `${label} (${list.length})` });
    for (const landing of list) out.push({ type: 'row', landing });
  };
  group('not-committed', 'Not committed', notCommitted);
  for (const [commit, list] of committed) {
    const subject = list[0]!.commitSubject;
    group(`committed-${commit}`, commit ? `Committed in ${short(commit)}${subject ? ` · ${subject}` : ''}` : 'Committed', list);
  }
  group('taken-back', 'Taken back', takenBack);
  group('branches', 'On their own branches', branches);
  group('read-only', 'Read only', readOnly);
  return out;
}

/** Why "Which landing broke it?" is off, or null when it is on. */
export function culpritBlocked(view: Pick<LandingsView, 'landings' | 'checks'>): string | null {
  if (!view.landings.some(isUncommitted)) return 'No uncommitted landings';
  if (!view.checks.length) return 'No checks are set up; add one on the Run page';
  return null;
}

/** Copy summary: Markdown with the title, agent, files and what the landing carried. */
export function summaryMarkdown(l: Landing): string {
  const lines = [`## ${l.title}`, '', `- Session: ${displayName(l)} (${agentName(l.agentId)})`, `- Landed: ${l.ts}`, `- State: ${l.sentence}`, '', '### Files', ''];
  for (const f of l.files) lines.push(`- \`${f.path}\` +${f.added} −${f.removed}${f.state ? ` (${FILE_STATE_WORDS[f.state]})` : ''}`);
  const carried = carriedLines(l.carried);
  if (carried.length) lines.push('', '### Carried', '', ...carried.map((c) => `- ${c}`));
  return `${lines.join('\n')}\n`;
}

/** Elapsed time of a running step, as "0:42". */
export function elapsedText(fromIso: string, now: number): string {
  const s = Math.max(0, Math.floor((now - Date.parse(fromIso)) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
