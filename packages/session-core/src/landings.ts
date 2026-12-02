import type { BaselineProblem, LandingCarried, LandingFileState, LandingKind, LandingState, SessionIdentity, TryCheck, TryRowVerdict, TrySide } from '@ade/contracts';

/**
 * RV-22 Landings: folds the audit log into landings, gives every landed file a state from blob identities, adds the
 * states up to one sentence per landing, attributes the checkout's changed files, and compares a check's failures
 * with and without some landings. Pure and agent-neutral; the host feeds it Git's answers.
 */

/** A blob id, or null when the file does not exist on that side. */
export type Blob = string | null;

export interface LandingAction {
  action: 'taken-back' | 'landed-again';
  ts: string;
  files: { path: string; how: string }[];
}

export interface LandingRecord {
  id: string;
  kind: LandingKind;
  sessionId: string | null;
  ts: string;
  files: string[];
  /** Per file the blob in the checkout before and after it landed; null for landings recorded before RV-22. */
  blobs: Record<string, [Blob, Blob]> | null;
  /** Per file lines added and removed. */
  stats: Record<string, [number, number]>;
  from: string | null;
  to: string | null;
  how: 'clean' | 'three-way' | null;
  checkoutHead: string | null;
  checkoutBranch: string | null;
  title: string | null;
  identity: SessionIdentity | null;
  agentId: string | null;
  carried: LandingCarried;
  /** The commit on the session branch (`commit`). */
  commit: string | null;
  branch: string | null;
  pullRequestUrl: string | null;
  history: LandingAction[];
  /** Files first seen committed, with the commit that held them (`landing.committed` rows). */
  committed: Record<string, string | null>;
  /** When the landing was first seen fully committed or taken back after its last action. */
  settledAt: string | null;
  /** Its refs were removed by the retention rule. */
  expired: boolean;
}

export interface AuditLike {
  id: string;
  ts: string;
  sessionId: string | null;
  action: string;
  detail: Record<string, unknown>;
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const count = (v: unknown) => (Array.isArray(v) ? v.length : 0);

function blobMap(v: unknown): Record<string, [Blob, Blob]> | null {
  if (!v || typeof v !== 'object') return null;
  const out: Record<string, [Blob, Blob]> = {};
  for (const [path, pair] of Object.entries(v as Record<string, unknown>)) {
    if (!Array.isArray(pair) || pair.length !== 2) continue;
    out[path] = [str(pair[0]), str(pair[1])];
  }
  return out;
}

function statMap(v: unknown): Record<string, [number, number]> {
  const out: Record<string, [number, number]> = {};
  if (!v || typeof v !== 'object') return out;
  for (const [path, pair] of Object.entries(v as Record<string, unknown>)) {
    if (Array.isArray(pair) && typeof pair[0] === 'number' && typeof pair[1] === 'number') out[path] = [pair[0], pair[1]];
  }
  return out;
}

function identityOf(v: unknown): SessionIdentity | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  return typeof o.shape === 'string' && typeof o.fill === 'string' ? ({ shape: o.shape, fill: o.fill, name: typeof o.name === 'string' ? o.name : null } as SessionIdentity) : null;
}

const LAND_KINDS: Record<string, LandingKind> = { apply: 'apply', commit: 'commit', keep: 'keep', merged: 'merged' };

/**
 * The landings in the audit entries, newest first. `session.land.<kind>` rows make landings (an `apply` row without
 * blobs is `legacy`); `landing.*` rows attach to theirs by `landingId`. Entries may come in any order.
 */
export function foldLandings(entries: readonly AuditLike[]): LandingRecord[] {
  const sorted = [...entries].sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));
  const byId = new Map<string, LandingRecord>();
  const out: LandingRecord[] = [];
  for (const e of sorted) {
    const d = e.detail;
    if (e.action.startsWith('session.land.')) {
      const raw = LAND_KINDS[e.action.slice('session.land.'.length)];
      if (!raw) continue;
      const blobs = raw === 'apply' ? blobMap(d.blobs) : null;
      const id = str(d.landingId) ?? e.id;
      const record: LandingRecord = {
        id,
        kind: raw === 'apply' && !blobs ? 'legacy' : raw,
        sessionId: e.sessionId,
        ts: e.ts,
        files: strings(d.files),
        blobs,
        stats: statMap(d.stats),
        from: str(d.from),
        to: str(d.to),
        how: d.how === 'clean' || d.how === 'three-way' ? d.how : null,
        checkoutHead: str(d.checkoutHead),
        checkoutBranch: str(d.checkoutBranch),
        title: str(d.title),
        identity: identityOf(d.identity),
        agentId: str(d.agent),
        carried: { unreviewed: count(d.unreviewed), receipts: count(d.receiptWarnings), sensitive: count(d.sensitive), staleReads: count(d.staleReads) },
        commit: str(d.commit),
        branch: str(d.branch),
        pullRequestUrl: str(d.pullRequest),
        history: [],
        committed: {},
        settledAt: null,
        expired: false,
      };
      byId.set(id, record);
      out.push(record);
      continue;
    }
    const record = byId.get(str(d.landingId) ?? '');
    if (!record) continue;
    if (e.action === 'landing.taken-back' || e.action === 'landing.landed-again') {
      const files = Array.isArray(d.files)
        ? d.files.flatMap((f) => (f && typeof f === 'object' && typeof (f as { path?: unknown }).path === 'string' ? [{ path: (f as { path: string }).path, how: String((f as { how?: unknown }).how ?? '') }] : []))
        : [];
      record.history.push({ action: e.action === 'landing.taken-back' ? 'taken-back' : 'landed-again', ts: e.ts, files });
      record.settledAt = null;
    } else if (e.action === 'landing.committed' && d.files && typeof d.files === 'object') {
      for (const [path, commit] of Object.entries(d.files as Record<string, unknown>)) record.committed[path] = str(commit);
    } else if (e.action === 'landing.settled') {
      record.settledAt = e.ts;
    } else if (e.action === 'landing.expired') {
      record.expired = true;
    }
  }
  return out.reverse();
}

export interface FileBlobs {
  /** In the checkout before the landing applied. */
  before: Blob;
  /** In the checkout right after it applied. */
  after: Blob;
  /** In the working tree now. */
  working: Blob;
  /** In `HEAD` now. */
  head: Blob;
}

/**
 * A landed file's state now. HEAD holding the after-blob is Committed; the working file equal to the after-blob is
 * As landed; equal to the before-blob (or absent when the landing created it) is Taken back; absent otherwise is
 * Gone; anything else is Changed since.
 */
export function fileState(b: FileBlobs): LandingFileState {
  if (b.working === b.after && b.head !== b.after) return 'as-landed';
  if (b.head === b.after) return 'committed';
  if (b.working === b.before) return 'taken-back';
  if (b.working === null) return 'gone';
  return 'changed-since';
}

const short = (sha: string | null) => (sha ? sha.slice(0, 7) : null);

/** A landing's own state: the sentence that fits its files. */
export function landingSentence(kind: LandingKind, files: readonly { state: LandingFileState | null; commit: string | null }[], opts: { branch?: string | null; pullRequest?: number | null } = {}): { state: LandingState; sentence: string } {
  if (kind === 'commit') return { state: 'own-branch', sentence: opts.branch ? `On its own branch, ${opts.branch}${opts.pullRequest ? ` (pull request #${opts.pullRequest})` : ''}` : 'On its own branch' };
  if (kind === 'merged') return { state: 'merged', sentence: opts.pullRequest ? `Merged on GitHub (pull request #${opts.pullRequest})` : 'Merged on GitHub' };
  if (kind === 'keep') return { state: 'kept', sentence: 'Kept in place' };
  if (kind === 'legacy') return { state: 'legacy', sentence: 'Landed before Landings existed' };
  const n = files.length;
  const of = (k: number) => `${k} of ${n} ${n === 1 ? 'file' : 'files'}`;
  const by = (s: LandingFileState) => files.filter((f) => f.state === s).length;
  const taken = by('taken-back');
  const committed = by('committed');
  const changed = by('changed-since') + by('gone');
  if (n > 0 && taken === n) return { state: 'taken-back', sentence: 'Taken back' };
  if (taken > 0) return { state: 'partly-taken-back', sentence: `Partly taken back (${of(taken)})` };
  if (n > 0 && committed === n) {
    const commits = [...new Set(files.map((f) => f.commit).filter(Boolean))];
    return { state: 'committed', sentence: commits.length === 1 ? `Committed in ${short(commits[0]!)}` : 'Committed' };
  }
  if (changed > 0) return { state: 'changed-since', sentence: `Changed since it landed (${of(changed)})` };
  if (committed > 0) return { state: 'partly-committed', sentence: `Partly committed (${of(committed)})` };
  return { state: 'in-checkout', sentence: 'In your checkout, not committed' };
}

/** Landings still in the checkout as uncommitted changes (what Take back and Try without work on). */
export const UNCOMMITTED_STATES: readonly LandingState[] = ['in-checkout', 'partly-committed', 'changed-since', 'partly-taken-back'];

export interface AttributionLanding {
  id: string;
  files: readonly { path: string; state: LandingFileState | null }[];
}

/**
 * Where the checkout's changed files come from. A file counts as landed when an uncommitted landing has it As
 * landed, as changed since when one lists it otherwise (not taken back), and from no session when none does. A file
 * in two landings counts once; `alsoIn` names, per landing and file, the other landings that list it.
 */
export function attributeCheckout(changedPaths: readonly string[], landings: readonly AttributionLanding[]): {
  summary: { changed: number; asLanded: number; changedSince: number; fromNoSession: number };
  alsoIn: Map<string, Map<string, string[]>>;
} {
  const byPath = new Map<string, { id: string; state: LandingFileState | null }[]>();
  for (const l of landings) for (const f of l.files) byPath.set(f.path, [...(byPath.get(f.path) ?? []), { id: l.id, state: f.state }]);
  let asLanded = 0;
  let changedSince = 0;
  const unique = [...new Set(changedPaths)];
  for (const p of unique) {
    const ls = byPath.get(p) ?? [];
    if (ls.some((l) => l.state === 'as-landed')) asLanded++;
    else if (ls.some((l) => l.state === 'changed-since' || l.state === 'gone')) changedSince++;
  }
  const alsoIn = new Map<string, Map<string, string[]>>();
  for (const [path, ls] of byPath) {
    if (ls.length < 2) continue;
    for (const l of ls) {
      const m = alsoIn.get(l.id) ?? new Map<string, string[]>();
      m.set(path, ls.filter((o) => o.id !== l.id).map((o) => o.id));
      alsoIn.set(l.id, m);
    }
  }
  return { summary: { changed: unique.length, asLanded, changedSince, fromNoSession: unique.length - asLanded - changedSince }, alsoIn };
}

/** The summary line of the page. */
export function summaryLine(s: { changed: number; asLanded: number; changedSince: number; fromNoSession: number }): string {
  if (!s.changed) return 'Your checkout has no changed files.';
  return `${s.changed} changed ${s.changed === 1 ? 'file' : 'files'} in your checkout: ${s.asLanded} as landed, ${s.changedSince} changed since, ${s.fromNoSession} from no session.`;
}

// ------------------------------------------------------------------------------------------------ Try without

const passes = (code: number | null) => code === 0;

/** Multiset comparison by fingerprint: with-failures absent without are gone, kept ones still there, extra ones new. */
export function compareFailures(withP: readonly BaselineProblem[], withoutP: readonly BaselineProblem[]): { name: string; path: string | null; verdict: TryRowVerdict }[] {
  const left = new Map<string, number>();
  for (const p of withoutP) left.set(p.fingerprint, (left.get(p.fingerprint) ?? 0) + 1);
  const rows: { name: string; path: string | null; verdict: TryRowVerdict }[] = [];
  for (const p of withP) {
    const k = left.get(p.fingerprint) ?? 0;
    if (k > 0) {
      left.set(p.fingerprint, k - 1);
      rows.push({ name: p.text, path: p.path, verdict: 'still' });
    } else rows.push({ name: p.text, path: p.path, verdict: 'gone' });
  }
  for (const p of withoutP) {
    const k = left.get(p.fingerprint) ?? 0;
    if (k > 0) {
      left.set(p.fingerprint, k - 1);
      rows.push({ name: p.text, path: p.path, verdict: 'new' });
    }
  }
  return rows;
}

/**
 * One check with and without the landings taken out. Failures are matched by name (their fingerprints); a check with
 * no recognised problems on either side compares by exit code. `what` names what was taken out ("this landing").
 */
export function tryVerdict(name: string, configId: string, withSide: TrySide, without: TrySide | null, what: string): TryCheck {
  if (!without) return { configId, name, without: null, rows: [], verdict: `${name} did not run without ${what}` };
  const rows = withSide.problems.length || without.problems.length ? compareFailures(withSide.problems, without.problems) : [];
  const w = passes(withSide.exitCode);
  const wo = passes(without.exitCode);
  let verdict: string;
  if (!w && wo) verdict = `${name} fails because of ${what}`;
  else if (w && wo) verdict = `${name} passes with and without ${what}`;
  else if (w && !wo) verdict = `${name} fails only without ${what}`;
  else {
    const gone = rows.filter((r) => r.verdict === 'gone').length;
    const total = rows.filter((r) => r.verdict !== 'new').length;
    verdict = gone && total ? `${gone} of ${total} ${name} failures go away without ${what}` : `${name} fails with and without ${what}`;
  }
  return { configId, name, without, rows, verdict };
}

/** The failures of a check's "with" run as a count (problems, or one for a failing check without recognised ones). */
const failures = (s: TrySide) => (passes(s.exitCode) ? 0 : Math.max(1, s.problems.length));

/** One landing in "Which landing broke it?": Passes without it, Fails without it too, or N of M failures go away. */
export function culpritVerdict(withSides: readonly TrySide[], checks: readonly TryCheck[]): string {
  let total = 0;
  let gone = 0;
  checks.forEach((c, i) => {
    const w = withSides[i];
    if (!w || !c.without) return;
    const m = failures(w);
    if (!m) return;
    total += m;
    if (passes(c.without.exitCode)) gone += m;
    else if (w.problems.length) gone += c.rows.filter((r) => r.verdict === 'gone').length;
  });
  if (!total) return 'Nothing fails with it, so there is nothing to explain';
  if (gone >= total) return 'Passes without it';
  if (!gone) return 'Fails without it too';
  return `${gone} of ${total} failures go away without it`;
}

/** The verdict line of a Try without run over one set of landings. */
export function tryRunVerdict(checks: readonly TryCheck[], landings: number): string {
  if (checks.some((c) => c.verdict.includes(' fails because of '))) return checks.filter((c) => c.verdict.includes(' fails because of ')).map((c) => c.verdict).join('. ');
  const failing = checks.filter((c) => !c.verdict.includes(' passes with and without '));
  if (!failing.length) return 'Every check passes with and without it';
  return landings === 1 ? 'No single landing explains it. Tick two and try again.' : failing.map((c) => c.verdict).join('. ');
}
