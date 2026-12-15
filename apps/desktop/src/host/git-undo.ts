import { RpcError, type GitOp, type GitOperation } from '@ade/contracts';
import { checkoutPaths, CHECKPOINT_IDENTITY, currentOperation, git, gitOutput, ignoredByGit, isUnder, listStashes, listWorktrees, onDisk, outputPath, snapshot } from '@ade/git';
import { resolve } from 'node:path';

/**
 * HI-18: undo and redo of the Git page's actions. A `Change` holds only what one action did: where each branch it may
 * move was and is, the stashes it made and took, the paths it changed. Undo touches nothing else, first checks that
 * all of it still is as the action left it, and never writes or deletes a file Git ignores.
 */

const SEP = '\x1f';
export const UNDO_REFS = 'refs/ade/git-undo';

export interface Side {
  head: string | null;
  headRef: string | null;
  /** A commit of the folder's files that Git does not ignore; null when the action leaves files alone. */
  files: string | null;
  /** A tree of what was staged; null while files are in conflict. */
  index: string | null;
}

interface Stash {
  sha: string;
  message: string;
}

/** Everything read before and after an action. */
export interface Snap extends Side {
  refs: Record<string, string>;
  stashes: Stash[];
  ignored: string[];
}

export interface Change {
  /** False when the action left the folder alone (an agent may be at work in it), so undo does too. */
  folder: boolean;
  before: Side;
  after: Side;
  refs: Record<string, { from: string | null; to: string | null }>;
  stashes: { added: Stash[]; removed: Stash[] };
  paths: string[];
  /** Those of `paths` that Git ignored on one side: if they are on disk, they are the user's own. */
  ignored: string[];
  /** A rename goes back with `git branch -m`, which also moves every worktree's HEAD, the settings and the reflog. */
  rename: { from: string; to: string } | null;
  /** `branch.<name>.*` settings of branches the action deleted. */
  config: [string, string][];
}

export async function takeSnap(cwd: string, folder: boolean, withFiles: boolean): Promise<Snap> {
  const ask = (args: string[]) => git(args, { cwd, okCodes: [1, 128] }).then((o) => o.trim() || null, () => null);
  // Repositories inside this one have a history of their own, and Git cannot snapshot one without commits.
  const nested = folder && withFiles ? (await git(['ls-files', '--others', '--exclude-standard', '-z'], { cwd })).split('\0').filter((p) => p.endsWith('/')).map((p) => p.slice(0, -1)) : [];
  const [head, headRef, refs, stashes, index, ignored] = await Promise.all([
    ask(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']),
    ask(['symbolic-ref', '-q', 'HEAD']),
    git(['for-each-ref', `--format=%(refname)${SEP}%(objectname)`, 'refs/heads', 'refs/tags'], { cwd }),
    listStashes(cwd),
    folder ? ask(['write-tree']) : null, // fails while files are in conflict
    folder && withFiles ? ignoredByGit(cwd) : [],
  ]);
  return {
    head,
    headRef,
    index,
    ignored,
    files: folder && withFiles ? await snapshot(cwd, null, 'ADE: before or after a Git action', false, nested) : null,
    refs: Object.fromEntries(refs.split(/\r?\n/).filter(Boolean).map((l) => l.split(SEP) as [string, string])),
    stashes: stashes.map(({ sha, message }) => ({ sha, message })),
  };
}

const side = ({ head, headRef, files, index }: Side): Side => ({ head, headRef, files, index });

/** The branches and tags an action names. Anything else that moved meanwhile was somebody else's doing. */
function named(op: GitOp): string[] {
  const b = (n: string) => `refs/heads/${n}`;
  switch (op.kind) {
    case 'branch-create':
    case 'checkout-remote':
    case 'stash-branch':
      return [b(op.name)];
    case 'branch-rename':
      return [b(op.from), b(op.to)];
    case 'branch-delete':
      return op.branches.map(b);
    case 'fast-forward':
      return [b(op.branch)];
    case 'tag-create':
    case 'tag-delete':
      return [`refs/tags/${op.name}`];
    default:
      return [];
  }
}

/** What one action did. `elsewhere` are the branches checked out in other worktrees, which have owners of their own. */
export async function changeOf(cwd: string, op: GitOp, operation: GitOperation | null, folder: boolean, before: Snap, after: Snap, elsewhere: ReadonlySet<string>, config: [string, string][]): Promise<Change> {
  const own = new Set([...(folder ? [before.headRef, after.headRef] : []), ...named(op)]);
  // A rebase may move other branches of the same commits (`rebase.updateRefs`), never make or delete one.
  const rebasing = op.kind === 'rebase' || op.kind === 'rebase-plan' || (op.kind === 'pull' && op.mode === 'rebase') || ((op.kind === 'continue' || op.kind === 'skip') && operation?.kind === 'rebase');
  const refs: Change['refs'] = {};
  for (const ref of new Set([...Object.keys(before.refs), ...Object.keys(after.refs)])) {
    const [from, to] = [before.refs[ref] ?? null, after.refs[ref] ?? null];
    if (from === to) continue;
    if (own.has(ref) || (!elsewhere.has(ref) && (op.kind === 'command' || (rebasing && from && to)))) refs[ref] = { from, to };
  }
  const minus = (a: Stash[], b: Stash[]) => a.filter((x) => !b.some((y) => y.sha === x.sha));
  const any = op.kind === 'command' || rebasing || op.kind === 'pull' || op.kind === 'merge';
  const took = op.kind === 'stash-apply' || op.kind === 'stash-drop' || op.kind === 'stash-branch' ? op.sha : null;
  const paths = before.files && after.files && before.files !== after.files ? (await git(['diff', '--name-only', '--no-renames', '-z', before.files, after.files], { cwd })).split('\0').filter(Boolean) : [];
  const ignored = [...before.ignored, ...after.ignored];
  return {
    folder,
    before: side(before),
    after: side(after),
    refs,
    stashes: {
      added: any || op.kind === 'stash-push' ? minus(after.stashes, before.stashes) : [],
      removed: minus(before.stashes, after.stashes).filter((x) => any || (took !== null && x.sha.startsWith(took))),
    },
    paths,
    ignored: paths.filter((p) => isUnder(ignored, p)),
    rename: op.kind === 'branch-rename' ? { from: op.from, to: op.to } : null,
    config: config.filter(([k]) => Object.entries(refs).some(([ref, r]) => !r.to && k.startsWith(`branch.${short(ref)}.`))),
  };
}

/** Two steps of one action (a merge that stopped, and its Continue) as one. What happened between them is in neither. Pure. */
export function joinChanges(a: Change, b: Change): Change {
  const refs: Change['refs'] = {};
  for (const ref of new Set([...Object.keys(a.refs), ...Object.keys(b.refs)])) {
    const from = a.refs[ref] ? a.refs[ref].from : b.refs[ref]!.from;
    const to = b.refs[ref] ? b.refs[ref].to : a.refs[ref]!.to;
    if (from !== to) refs[ref] = { from, to };
  }
  const without = (x: Stash[], y: Stash[]) => x.filter((s) => !y.some((t) => t.sha === s.sha));
  return {
    folder: a.folder || b.folder,
    before: a.before,
    after: b.after,
    refs,
    stashes: { added: without([...a.stashes.added, ...b.stashes.added], b.stashes.removed), removed: without([...a.stashes.removed, ...b.stashes.removed], a.stashes.added) },
    paths: [...new Set([...a.paths, ...b.paths])],
    ignored: [...new Set([...a.ignored, ...b.ignored])],
    rename: null,
    config: [...a.config, ...b.config],
  };
}

const movesHead = (c: Change) => c.folder && (c.before.head !== c.after.head || c.before.headRef !== c.after.headRef);
/** More than files, which an editor may have saved meanwhile. */
export const movedSomething = (c: Change) => movesHead(c) || Object.keys(c.refs).length > 0 || c.stashes.added.length + c.stashes.removed.length > 0;
export const changedSomething = (c: Change) => movedSomething(c) || (c.folder && c.before.index !== c.after.index) || c.paths.length > 0;
/** A conflict in the index cannot be put back, so a change that started from one is only undone when it left the index alone. */
export const canGoBack = (c: Change) => !c.folder || c.before.index !== null || c.before.index === c.after.index;
/** Only files: safe also while a merge or rebase is in progress. */
export const onlyFiles = (c: Change) => !movesHead(c) && c.before.index === c.after.index && !Object.keys(c.refs).length;

/** Points ADE's own refs at everything undo needs, so Git never clears it away. */
export async function keepChange(cwd: string, id: string, c: Change): Promise<void> {
  const trees = await Promise.all([c.before.index, c.after.index].map(async (t) => (t ? (await git(['commit-tree', t, '-m', 'ADE: what was staged'], { cwd, env: CHECKPOINT_IDENTITY })).trim() : null)));
  const hashes = [c.before.files, c.after.files, c.before.head, c.after.head, ...trees, ...Object.values(c.refs).flatMap((r) => [r.from, r.to]), ...c.stashes.added.map((s) => s.sha), ...c.stashes.removed.map((s) => s.sha)];
  const lines = [...new Set(hashes.filter((h): h is string => !!h))].map((h, i) => `update ${UNDO_REFS}/${id}/${i} ${h}`);
  if (lines.length) await git(['update-ref', '--stdin'], { cwd, input: `${lines.join('\n')}\n` });
}

const samePath = (a: string, b: string) => (process.platform === 'win32' ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b));

/** Branches checked out in the repository's other worktrees. */
export async function checkedOutElsewhere(cwd: string): Promise<Set<string>> {
  return new Set((await listWorktrees(cwd)).filter((w) => w.branch && !samePath(outputPath(cwd, w.path), cwd)).map((w) => `refs/heads/${w.branch}`));
}

/** The local settings of these branches (what they follow), so deleting one can be undone in full. */
export async function branchConfig(cwd: string, branches: readonly string[]): Promise<[string, string][]> {
  if (!branches.length) return [];
  const out = await git(['config', '--local', '-z', '--get-regexp', '^branch\\.'], { cwd, okCodes: [1] });
  return out
    .split('\0')
    .filter(Boolean)
    .map((e) => [e.slice(0, e.indexOf('\n')), e.slice(e.indexOf('\n') + 1)] as [string, string])
    .filter(([k]) => branches.some((b) => k.startsWith(`branch.${b}.`) && !k.slice(b.length + 8).includes('.')));
}

const short = (ref: string) => ref.replace(/^refs\/(heads|tags)\//, '');
const refuse = (message: string): never => {
  throw new RpcError('refused', message);
};
const some = (list: string[]) => `${list.slice(0, 3).join(', ')}${list.length > 3 ? ` and ${list.length - 3} more` : ''}`;

/** Undo never overwrites what came after the action: it says what changed since, and stops before touching anything. */
async function checkUntouched(cwd: string, c: Change, now: Snap, paths: readonly string[]): Promise<void> {
  const moved = Object.entries(c.refs).find(([ref, r]) => (now.refs[ref] ?? null) !== r.to);
  if (moved) refuse(`${short(moved[0])} has changed since, so this cannot be undone without losing that. Undo the newer change first.`);
  if (!c.rename) {
    const elsewhere = await checkedOutElsewhere(cwd);
    const taken = [...Object.keys(c.refs), ...(movesHead(c) && c.before.headRef ? [c.before.headRef] : [])].find((r) => elsewhere.has(r));
    if (taken) refuse(`${short(taken)} is checked out in another worktree now, so it stays as it is.`);
  }
  if (!c.folder) return;
  if (c.after.headRef !== now.headRef || c.after.head !== now.head) refuse(`This folder has moved on since (it is now on ${now.headRef ? short(now.headRef) : (now.head?.slice(0, 7) ?? 'nothing')}). Undo the newer change first.`);
  if (c.before.index !== c.after.index && c.after.index !== now.index) refuse('What is staged changed since. Commit, stash or unstage that first.');
  if (!c.after.files || !now.files) return;
  const edited = new Set((await git(['diff', '--name-only', '--no-renames', '-z', c.after.files, now.files], { cwd })).split('\0'));
  const lost = paths.filter((p) => edited.has(p));
  if (lost.length) refuse(`${some(lost)} changed since. Undoing would lose those edits; commit or stash them first.`);
}

export interface Undone {
  /** The same change the other way round, for Redo. */
  back: Change;
  commands: string[];
  /** What could not be put back, per file. */
  failed: string[];
  leftAlone: string[];
}

/** Puts back what `c` changed. Throws before anything is touched when that would lose newer work. */
export async function undoChange(cwd: string, c: Change, command: boolean): Promise<Undone> {
  const operation = await currentOperation(cwd);
  if (operation && !onlyFiles(c)) refuse('An operation is in progress. Finish or abort it first.');
  const now = await takeSnap(cwd, c.folder, !!c.after.files);
  const mayBeOwn = c.paths.filter((p) => c.ignored.includes(p) || isUnder(now.ignored, p));
  const leftAlone: string[] = [];
  for (const p of mayBeOwn) if (await onDisk(cwd, p)) leftAlone.push(p);
  const paths = c.paths.filter((p) => !leftAlone.includes(p));
  await checkUntouched(cwd, c, now, paths);

  const commands: string[] = [];
  const gone = Object.entries(c.refs).filter(([ref, r]) => !r.from && ref.startsWith('refs/heads/')).map(([ref]) => short(ref));
  const config = c.rename ? [] : await branchConfig(cwd, gone);
  if (c.rename) {
    await git(['branch', '-m', c.rename.to, c.rename.from], { cwd });
    commands.push(`git branch -m ${c.rename.to} ${c.rename.from}`);
  } else {
    // HEAD moves off a branch before that branch can be deleted; the branches move in one transaction.
    if (movesHead(c) && (c.before.headRef !== c.after.headRef || !c.before.headRef)) {
      if (c.before.headRef) await git(['symbolic-ref', '-m', 'ADE undo', 'HEAD', c.before.headRef], { cwd });
      else if (c.before.head) await git(['update-ref', '--no-deref', '-m', 'ADE undo', 'HEAD', c.before.head], { cwd });
      commands.push(c.before.headRef ? `git symbolic-ref HEAD ${c.before.headRef}` : `git update-ref --no-deref HEAD ${c.before.head?.slice(0, 7)}`);
    }
    const lines = Object.entries(c.refs).map(([ref, { from, to }]) => {
      commands.push(from ? `git update-ref ${ref} ${from.slice(0, 7)}` : `git update-ref -d ${ref}`);
      return from ? `update ${ref} ${from} ${to ?? '0'.repeat(from.length)}` : `delete ${ref} ${to}`;
    });
    try {
      if (lines.length) await git(['update-ref', '-m', 'ADE undo', '--stdin'], { cwd, input: `${lines.join('\n')}\n` });
    } catch (err) {
      // Something moved in that moment: HEAD goes back, so nothing is half done.
      if (movesHead(c) && now.headRef) await git(['symbolic-ref', 'HEAD', now.headRef], { cwd });
      else if (movesHead(c) && now.head) await git(['update-ref', '--no-deref', 'HEAD', now.head], { cwd });
      throw err;
    }
    for (const b of gone) await git(['config', '--local', '--remove-section', `branch.${b}`], { cwd, okCodes: [1, 5, 128] });
    for (const [key, value] of c.config) await git(['config', '--local', '--add', key, value], { cwd });
  }

  let failed: string[] = [];
  if (paths.length && c.before.files) {
    failed = await checkoutPaths(cwd, c.before.files, paths);
    commands.push(`(put back ${paths.length} file${paths.length === 1 ? '' : 's'})`);
  }
  if (c.folder && c.before.index && c.before.index !== c.after.index) {
    await git(['read-tree', c.before.index], { cwd });
    await gitOutput(['update-index', '-q', '--refresh'], { cwd });
    // A fresh index has lost which files a sparse checkout leaves out.
    if ((await git(['config', '--bool', 'core.sparseCheckout'], { cwd, okCodes: [1] })).trim() === 'true') await gitOutput(['sparse-checkout', 'reapply'], { cwd });
    commands.push('git read-tree (what was staged)');
  }
  // A stash made by a typed command may hold files nothing else has (`--all`), so it stays in the list.
  const dropped: Stash[] = [];
  for (const x of command ? [] : c.stashes.added) {
    const n = (await listStashes(cwd)).findIndex((y) => y.sha === x.sha);
    if (n === -1) continue;
    await git(['stash', 'drop', '-q', `stash@{${n}}`], { cwd });
    dropped.push(x);
    commands.push(`git stash drop stash@{${n}}`);
  }
  for (const x of [...c.stashes.removed].reverse()) {
    await git(['stash', 'store', '-q', '-m', x.message, x.sha], { cwd });
    commands.push(`git stash store ${x.sha.slice(0, 7)}`);
  }
  const after = await takeSnap(cwd, c.folder, !!c.after.files);
  return {
    commands,
    failed,
    leftAlone,
    back: {
      folder: c.folder,
      before: side(now),
      after: side(after),
      refs: Object.fromEntries(Object.entries(c.refs).map(([ref, r]) => [ref, { from: r.to, to: r.from }])),
      stashes: { added: c.stashes.removed, removed: dropped },
      paths,
      ignored: c.ignored,
      rename: c.rename && { from: c.rename.to, to: c.rename.from },
      config,
    },
  };
}
