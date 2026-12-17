import { ExternalLink, GitPullRequest, RefreshCw, SendHorizontal } from 'lucide-react';
import type { PrRow } from '@ade/contracts';
import { Badge, Button, EmptyState, PageHeader, SectionLabel, Waiting } from '@ade/ui';
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { main } from '../lib/bridge.ts';
import { batchCandidates, checkedLine, POLL_MS, sections, usePullRequests } from '../lib/pull-requests.ts';
import { attempt, currentWorkspace, useStore } from '../lib/store.ts';
import { ConnectionGuide } from './ConnectionGuide.tsx';
import { REVIEW_OUTCOMES, ReviewedActions } from './Dialogs.tsx';
import { BringInDialog } from './pull-requests/BringInDialog.tsx';
import { MergeDialog } from './pull-requests/MergeDialog.tsx';
import { PullRequestRow, type RowActions } from './pull-requests/PullRequestRow.tsx';
import { SendDialog, type SendRequest } from './pull-requests/SendDialog.tsx';
import { OpenRepositoryButton } from './OpenRepositoryButton.tsx';
import { PageEmblem } from './ambient/PageEmblem.tsx';

/**
 * RV-19 Pull requests: every pull request opened from a session in this workspace, each with its one next step in
 * words, read through the user's own `gh`. The page checks GitHub when it opens, on Check now and every three minutes
 * while it is visible and the window has focus. Nothing is sent, pushed or merged without a press.
 */
export function PullRequestsScreen() {
  const workspace = useStore(currentWorkspace);
  const workspaceId = workspace?.id ?? null;
  const board = usePullRequests((p) => (workspaceId ? p.boards[workspaceId] : undefined));
  const checking = usePullRequests((p) => (workspaceId ? !!p.checking[workspaceId] : false));
  const inbox = useStore((s) => s.inbox);
  const setTab = useStore((s) => s.setTab);
  const [now, setNow] = useState(() => Date.now());
  const [send, setSend] = useState<SendRequest | null>(null);
  const [bringIn, setBringIn] = useState<PrRow | null>(null);
  const [merge, setMerge] = useState<PrRow | null>(null);
  const titles = useRef<(HTMLButtonElement | null)[]>([]);

  const check = useCallback(() => {
    if (!workspaceId) return;
    void attempt(() => usePullRequests.getState().load(workspaceId, true));
  }, [workspaceId]);

  // On opening, then every three minutes while visible and focused. A double mount (StrictMode) asks twice; the host
  // runs one refresh per workspace at a time, so the second waits for the first.
  useEffect(() => {
    if (!workspaceId) return;
    void usePullRequests
      .getState()
      .load(workspaceId, true)
      .catch(() => undefined);
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible' && document.hasFocus()) void usePullRequests.getState().load(workspaceId, true).catch(() => undefined);
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [workspaceId]);

  // "Checked 2 minutes ago" keeps up with the clock.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => setNow(Date.now()), [board?.checkedAt]);

  const { active, finished } = useMemo(() => sections(board?.rows ?? [], now), [board, now]);
  const batch = useMemo(() => batchCandidates(active.map((a) => a.row)), [active]);
  const requested = inbox.filter((i) => i.kind === 'review' && i.url);
  const reviewed = inbox.filter((i) => i.kind === 'reviewed' && i.url);

  const actions: RowActions = {
    sendChecks: (row) => setSend({ kind: 'checks', rows: [row] }),
    sendComments: (row) => setSend({ kind: 'comments', row }),
    bringIn: (row) => setBringIn(row),
    merge: (row) => setMerge(row),
  };

  // Arrow keys, Home and End move between the rows' title buttons (standard list navigation); Enter presses the button.
  const move = (e: KeyboardEvent<HTMLButtonElement>) => {
    const list = titles.current.filter((b): b is HTMLButtonElement => !!b && b.isConnected);
    const at = list.indexOf(e.currentTarget);
    const to = e.key === 'ArrowDown' ? at + 1 : e.key === 'ArrowUp' ? at - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? list.length - 1 : null;
    if (to === null) return;
    e.preventDefault();
    list[Math.max(0, Math.min(list.length - 1, to))]?.focus();
  };

  if (!workspace)
    return (
      <main aria-label="Pull requests" className="h-full bg-bg">
        <EmptyState title="No workspace open" body="Open a repository to see the pull requests from its sessions." icon={<GitPullRequest className="size-5" />} action={<OpenRepositoryButton />} />
      </main>
    );

  const guide = board?.problem && board.problem !== 'offline';
  let index = 0;
  const rowsOf = (placed: { row: PrRow; depth: 0 | 1 }[]) =>
    placed.map(({ row, depth }) => {
      const i = index++;
      return (
        <PullRequestRow
          key={row.sessionId}
          ref={(el) => {
            titles.current[i] = el;
          }}
          row={row}
          depth={depth}
          now={now}
          actions={actions}
          onKeyDown={move}
        />
      );
    });

  return (
    <main aria-label="Pull requests" className="flex h-full min-h-0 flex-col bg-bg">
      <PageHeader
        title="Pull requests"
        icon={<GitPullRequest className="size-5" />}
        meta={
          <>
            <span className="text-ink-muted" role="status">
              {board ? checkedLine(board, now) : 'Not checked yet'}
            </span>
            <PageEmblem tab="pull-requests" />
          </>
        }
        actions={
          <>
            {batch.length > 1 ? (
              <Button size="dense" icon={<SendHorizontal className="size-4" aria-hidden="true" />} onClick={() => setSend({ kind: 'checks', rows: batch })}>
                Send failing checks to their sessions ({batch.length})
              </Button>
            ) : null}
            <Button size="dense" variant="secondary" busy={checking} icon={<RefreshCw className="size-4" aria-hidden="true" />} onClick={check}>
              Check now
            </Button>
          </>
        }
      />
      <div className="min-h-0 flex-1 overflow-auto px-4 py-4">
        <div className="flex min-h-full flex-col gap-5">
          {guide ? (
            <section aria-label="Connect to GitHub" className="m-auto flex w-full max-w-2xl flex-col gap-3">
              <p className="m-0 text-center text-ink">{board.problemText}</p>
              <ConnectionGuide source="github" purpose="pull-requests" onChecked={check} />
            </section>
          ) : null}
          {!board ? <Waiting>Reading your pull requests</Waiting> : null}
          {board && !board.rows.length && !guide ? (
            <div className="flex flex-1 flex-col *:flex-1"><EmptyState
              title="No pull requests yet. Open one from Review."
              body="When a session opens a pull request, it is listed here with its checks, its review and the one next step."
              icon={<GitPullRequest className="size-5" />}
              action={
                <Button variant="primary" onClick={() => setTab('review')}>
                  Go to Review
                </Button>
              }
            /></div>
          ) : null}
          {active.length ? (
            <section aria-labelledby="pr-from-sessions" className="flex flex-col gap-2">
              <SectionLabel id="pr-from-sessions">From your sessions</SectionLabel>
              <ul className="m-0 flex list-none flex-col gap-2 p-0">{rowsOf(active)}</ul>
            </section>
          ) : null}
          {finished.length ? (
            <details className="flex flex-col gap-2">
              <summary className="cursor-pointer rounded-[var(--radius-small)] text-[13px] font-semibold text-ink-muted">Finished ({finished.length})</summary>
              <ul className="m-0 mt-2 flex list-none flex-col gap-2 p-0">{rowsOf(finished.map((row) => ({ row, depth: 0 as const })))}</ul>
            </details>
          ) : null}
          {requested.length ? (
            <section aria-labelledby="pr-requested" className="flex flex-col gap-2">
              <SectionLabel id="pr-requested">Waiting for your review</SectionLabel>
              <ul className="m-0 flex list-none flex-col gap-2 p-0">
                {requested.map((i) => (
                  <li key={i.id} className="flex flex-wrap items-center gap-2 rounded-[var(--radius-card)] border border-line bg-surface p-3">
                    <span className="font-semibold">{i.title}</span>
                    <span className="text-[13px] text-ink-muted">{i.sessionTitle}</span>
                    <Button size="dense" variant="ghost" className="ml-auto" icon={<ExternalLink className="size-4" aria-hidden="true" />} onClick={() => void attempt(() => main('main.openExternal', { url: i.url! }))}>
                      Open on GitHub
                    </Button>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          {reviewed.length ? (
            <section aria-labelledby="pr-reviewed" className="flex flex-col gap-2">
              <SectionLabel id="pr-reviewed">Your pull requests with a review</SectionLabel>
              <ul className="m-0 flex list-none flex-col gap-2 p-0">
                {reviewed.map((i) => (
                  <li key={i.id} className="flex flex-col rounded-[var(--radius-card)] border border-line bg-surface p-3">
                    <span className="flex items-center gap-2">
                      <span className="min-w-0 flex-1 font-semibold">{i.title}</span>
                      {i.outcome ? <Badge tone="accent" className="shrink-0">{REVIEW_OUTCOMES[i.outcome].label}</Badge> : null}
                    </span>
                    <span className="text-[13px] text-ink-muted">{i.sessionTitle}</span>
                    <ReviewedActions url={i.url!} title={i.title} />
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
      </div>
      <SendDialog key={send ? `${send.kind}:${send.kind === 'comments' ? send.row.sessionId : send.rows.map((r) => r.sessionId).join(',')}` : 'none'} request={send} onClose={() => setSend(null)} />
      {bringIn ? <BringInDialog key={bringIn.sessionId} row={bringIn} onClose={() => setBringIn(null)} /> : null}
      {merge ? <MergeDialog key={merge.sessionId} row={merge} onClose={() => setMerge(null)} /> : null}
    </main>
  );
}
