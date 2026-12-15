import { Button, cx, EmptyState } from '@ade/ui';
import { FilePenLine, GitFork } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { followGit, plural, useGitPage } from '../lib/git-page.ts';
import { currentWorkspace, selectedSession, useStore } from '../lib/store.ts';
import { BranchGraph } from './BranchGraph.tsx';
import { commitEntries } from './git/actions.ts';
import { ChangesPane } from './git/ChangesPane.tsx';
import { CommitPane } from './git/CommitPane.tsx';
import { GitMenuHost, openMenu } from './git/GitMenu.tsx';
import { GitSidebar } from './git/GitSidebar.tsx';
import { GitBanners, GitToolbar } from './git/GitToolbar.tsx';
import { GitTools } from './git/GitTools.tsx';
import { OpenRepositoryButton } from './OpenRepositoryButton.tsx';

/** Below this the lists start closed, so the graph and the commit beside it keep a useful width. */
const WIDE = 1200;

/**
 * HI-12, HI-18: the Git page. The branch graph in the middle; the selected commit in full, or the uncommitted changes,
 * right beside it; every branch, remote, stash, worktree and tag on the left. Each has a menu with what Git can do to
 * it, and every action can be undone unless it left this computer.
 */
export function GitScreen() {
  const workspace = useStore(currentWorkspace);
  const session = useStore(selectedSession);
  const { state, view, selected } = useGitPage();
  const { open, show, showChanges, setGraph } = useGitPage.getState();
  const [sidebar, setSidebar] = useState(() => window.innerWidth >= WIDE);
  /** The commit to bring into view; `n` lets the same one be asked for again. */
  const [target, setTarget] = useState<{ hash: string; n: number } | null>(null);
  const workspaceId = workspace?.id ?? null;
  useEffect(() => open(workspaceId), [workspaceId, open]);
  useEffect(() => followGit(), []);
  const jump = useCallback(
    (hash: string) => {
      show(hash);
      setTarget((t) => ({ hash, n: (t?.n ?? 0) + 1 }));
    },
    [show],
  );

  if (!workspace) {
    return <EmptyState icon={<GitFork className="size-5" />} title="Open a repository to see its branches" body="Every branch and commit, with the sessions that own them." action={<OpenRepositoryButton />} />;
  }
  const changed = state?.files.length ?? 0;
  const conflicts = state?.files.filter((f) => f.conflict).length ?? 0;
  return (
    <main aria-label="Git" className="flex h-full min-h-0 flex-col gap-3 bg-surface p-4">
      <GitToolbar sidebar={sidebar} onSidebar={setSidebar} />
      <GitBanners />
      <div className={cx('grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)] gap-3 xl:gap-4', sidebar ? 'grid-cols-[210px_minmax(0,1.3fr)_minmax(0,1fr)] xl:grid-cols-[240px_minmax(0,1.5fr)_minmax(0,1fr)]' : 'grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]')}>
        {sidebar ? <GitSidebar jump={jump} /> : null}
        <section aria-label="Branch graph" className="flex min-h-0 min-w-0 flex-col gap-2">
          <Button
            size="dense"
            aria-pressed={view === 'changes'}
            onClick={showChanges}
            className={cx('w-full shrink-0 !justify-start', view === 'changes' && '!border-accent !bg-accent-tint')}
            icon={<FilePenLine className="size-4 shrink-0 text-accent-soft" aria-hidden="true" />}
          >
            <span>Uncommitted changes</span>
            <span className={cx('ml-auto truncate font-normal', conflicts ? 'text-attention' : 'text-ink-muted')}>{!state ? '' : conflicts ? plural(conflicts, 'conflict') : changed ? plural(changed, 'file') : 'none'}</span>
          </Button>
          <BranchGraph
            workspaceId={workspace.id}
            highlight={session?.workspaceId === workspace.id ? session.branch : null}
            main
            details={false}
            branchList={false}
            expandable={false}
            remotesAtFirst
            quiet={view === 'changes'}
            selected={view === 'commit' ? selected : null}
            onSelect={show}
            onGraph={setGraph}
            target={target}
            onMenu={(e, c) => openMenu(e, `Actions for ${c.hash.slice(0, 7)}`, commitEntries(c))}
          />
        </section>
        <div className="min-h-0 min-w-0">{view === 'changes' ? <ChangesPane /> : <CommitPane workspaceId={workspace.id} onSelect={jump} />}</div>
      </div>
      <GitTools jump={jump} />
      <GitMenuHost />
    </main>
  );
}
