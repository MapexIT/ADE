import { randomUUID } from 'node:crypto';
import { currentBranch, git, keepBlobs, workingBlobs, type BlobId } from '@ade/git';

/**
 * RV-22: what a landing keeps so it can be followed and taken back later. Before an `apply` lands, the blob of every
 * landed file in the checkout is stored; after, the new blobs are stored too, and three refs keep everything:
 * `refs/ade/landings/<id>/to` (the landed snapshot), `/from` (what it was compared with) and `/blobs` (a parentless
 * commit holding the before and after blobs). The refs are children of `<id>/` so `before-take-back` snapshots can
 * sit beside them (a ref cannot be both a file and a folder). Every step is wrapped by the caller so it can never
 * fail a landing.
 */

export const landingRefPrefix = (id: string) => `refs/ade/landings/${id}/`;
export const landingRef = (id: string, part: 'to' | 'from' | 'blobs' | 'before-take-back' | 'before-land-again') => `${landingRefPrefix(id)}${part}`;

export interface LandingBefore {
  id: string;
  root: string;
  files: string[];
  before: Map<string, BlobId>;
  checkoutHead: string | null;
  checkoutBranch: string | null;
}

/** Before applying: the checkout's HEAD, branch and the stored blob of each file about to land. */
export async function landingBefore(root: string, files: readonly string[]): Promise<LandingBefore> {
  const before = await workingBlobs(root, files, true);
  const checkoutHead = (await git(['rev-parse', '--verify', '--quiet', 'HEAD'], { cwd: root, okCodes: [1] })).trim() || null;
  const checkoutBranch = checkoutHead ? await currentBranch(root).catch(() => null) : null;
  return { id: randomUUID(), root, files: [...files], before, checkoutHead, checkoutBranch };
}

/** Lines added and removed per landed file between two commits (`diff --numstat`, renames as add and delete). */
async function stats(root: string, from: string, to: string, files: readonly string[]): Promise<Record<string, [number, number]>> {
  const wanted = new Set(files);
  const out: Record<string, [number, number]> = {};
  const res = await git(['diff', '--numstat', '--no-renames', '-z', from, to], { cwd: root });
  for (const entry of res.split('\0')) {
    const [add, del, ...rest] = entry.split('\t');
    const path = rest.join('\t');
    if (!path || !wanted.has(path)) continue;
    out[path] = [add === '-' ? 0 : Number(add) || 0, del === '-' ? 0 : Number(del) || 0];
  }
  return out;
}

/** After applying: stores the new blobs, sets the refs and returns the audit detail fields of the landing. */
export async function landingAfter(b: LandingBefore, from: string, to: string): Promise<Record<string, unknown>> {
  const after = await workingBlobs(b.root, b.files, true);
  const blobs: Record<string, [BlobId, BlobId]> = {};
  const kept: { path: string; sha: string }[] = [];
  for (const f of b.files) {
    const pair: [BlobId, BlobId] = [b.before.get(f) ?? null, after.get(f) ?? null];
    blobs[f] = pair;
    if (pair[0]) kept.push({ path: `before/${f}`, sha: pair[0] });
    if (pair[1]) kept.push({ path: `after/${f}`, sha: pair[1] });
  }
  const keep = await keepBlobs(b.root, kept, `ADE landing ${b.id}`);
  await git(['update-ref', landingRef(b.id, 'to'), to], { cwd: b.root });
  await git(['update-ref', landingRef(b.id, 'from'), from], { cwd: b.root });
  await git(['update-ref', landingRef(b.id, 'blobs'), keep], { cwd: b.root });
  return {
    landingId: b.id,
    from,
    to,
    checkoutHead: b.checkoutHead,
    checkoutBranch: b.checkoutBranch,
    blobs,
    stats: await stats(b.root, from, to, b.files).catch(() => ({})),
  };
}

/** A `commit` landing: its refs and stats, so Open diff and Copy patch work for it too. */
export async function landingCommit(root: string, from: string, commit: string, files: readonly string[]): Promise<Record<string, unknown>> {
  const id = randomUUID();
  await git(['update-ref', landingRef(id, 'to'), commit], { cwd: root });
  await git(['update-ref', landingRef(id, 'from'), from], { cwd: root });
  return { landingId: id, from, to: commit, stats: await stats(root, from, commit, files).catch(() => ({})) };
}

