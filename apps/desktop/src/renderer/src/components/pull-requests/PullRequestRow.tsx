import {
  ArrowDownToLine,
  CircleDashed,
  CircleX,
  Clock,
  Copy,
  Download,
  ExternalLink,
  Eye,
  GitCompare,
  GitMerge,
  GitPullRequestClosed,
  GitPullRequestDraft,
  Layers,
  MessageSquare,
  MessagesSquare,
  SendHorizontal,
  TriangleAlert,
  Upload,
  Archive,
  type LucideIcon,
} from 'lucide-react';
import type { PrNextKind, PrRow } from '@ade/contracts';
import { checkSummary, reviewWords } from '@ade/session-core';
import { Badge, Button, cx, Spinner } from '@ade/ui';
import { forwardRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { host, main } from '../../lib/bridge.ts';
import { copyText } from '../../lib/clipboard.ts';
import { agentLabel } from '../../lib/format.ts';
import { attribution, STATE_WORD } from '../../lib/pull-requests.ts';
import { attempt, useStore } from '../../lib/store.ts';
import { peekTarget } from '../../lib/peek.ts';
import { useOnSentinel } from '../../lib/sentinel.ts'; // CO-17
import { MergeOnGitHub } from '../sentinel/MergeOnGitHub.tsx'; // CO-17
import { askAgentToMerge } from './BringInDialog.tsx';

const NEXT_ICON: Record<PrNextKind, LucideIcon | null> = {
  merged: GitMerge,
  closed: GitPullRequestClosed,
  'unseen-commits': Download,
  diverged: GitCompare,
  'agent-working': null,
  unpushed: Upload,
  conflicts: TriangleAlert,
  'checks-fail': CircleX,
  'checks-fail-base': CircleX,
  'new-comments': MessageSquare,
  draft: GitPullRequestDraft,
  'checks-running': null,
  behind: ArrowDownToLine,
  'ready-to-merge': GitMerge,
  waiting: Clock,
  'session-ended': Archive,
  'not-checked': CircleDashed,
};

export interface RowActions {
  sendChecks: (row: PrRow) => void;
  sendComments: (row: PrRow) => void;
  bringIn: (row: PrRow) => void;
  merge: (row: PrRow) => void;
}

const openIn = (row: PrRow, tab: 'sessions' | 'review') => {
  const s = useStore.getState();
  s.selectSession(row.sessionId);
  s.setTab(tab);
};
const openOnGitHub = (url: string) => void attempt(() => main('main.openExternal', { url }));

/**
 * RV-19: one pull request. Title and number (a button: Enter opens the session in Review), the session and agent,
 * `branch -> base`, its state, checks and review in words, and the one next step with its button.
 */
export const PullRequestRow = forwardRef<HTMLButtonElement, { row: PrRow; depth: 0 | 1; now: number; actions: RowActions; onKeyDown: (e: KeyboardEvent<HTMLButtonElement>) => void }>(function PullRequestRow(
  { row, depth, now, actions, onKeyDown },
  ref,
) {
  const toast = useStore((s) => s.toast);
  const [readying, setReadying] = useState(false);
  // CO-17: what the Sentinel watches or worked on is merged on GitHub only.
  const watched = useOnSentinel(row.url);
  const onSentinel = useStore((s) => s.sessions[row.sessionId]?.startedBy === 'sentinel') || watched;
  const Icon = NEXT_ICON[row.next.kind];
  const failing = row.checks.filter((c) => c.bucket === 'fail');
  const open = row.state === 'open' || row.state === 'draft';
  const live = row.sessionState !== 'landed' && row.sessionState !== 'discarded';

  const markReady = async () => {
    setReadying(true);
    const ok = await attempt(() => host.call('pullRequests.markReady', { sessionId: row.sessionId }));
    setReadying(false);
    if (ok) toast('Marked ready for review on GitHub.');
  };

  const primary = (): ReactNode => {
    switch (row.next.kind) {
      case 'closed':
      case 'session-ended':
        return (
          <Button size="dense" variant="primary" icon={<ExternalLink className="size-4" aria-hidden="true" />} onClick={() => openOnGitHub(row.url)}>
            Open on GitHub
          </Button>
        );
      case 'unseen-commits':
        return (
          <Button size="dense" variant="primary" icon={<Download className="size-4" aria-hidden="true" />} onClick={() => actions.bringIn(row)}>
            Bring into the worktree
          </Button>
        );
      case 'diverged':
        return (
          <>
            <Button size="dense" variant="primary" icon={<GitCompare className="size-4" aria-hidden="true" />} onClick={() => actions.bringIn(row)}>
              Show both
            </Button>
            <Button size="dense" icon={<MessagesSquare className="size-4" aria-hidden="true" />} onClick={() => askAgentToMerge(row)}>
              Ask the agent to merge
            </Button>
          </>
        );
      case 'unpushed':
        return (
          <Button size="dense" variant="primary" icon={<Upload className="size-4" aria-hidden="true" />} onClick={() => openIn(row, 'review')}>
            Review and push
          </Button>
        );
      case 'conflicts':
      case 'behind':
        return (
          <Button size="dense" variant="primary" icon={<GitMerge className="size-4" aria-hidden="true" />} onClick={() => openIn(row, 'review')}>
            Open Rebase and conflicts
          </Button>
        );
      case 'checks-fail':
      case 'checks-fail-base':
        return (
          <Button size="dense" variant="primary" icon={<SendHorizontal className="size-4" aria-hidden="true" />} onClick={() => actions.sendChecks(row)}>
            {row.next.kind === 'checks-fail' ? 'Send to the agent' : 'Send anyway'}
          </Button>
        );
      case 'new-comments':
        return (
          <Button size="dense" variant="primary" icon={<SendHorizontal className="size-4" aria-hidden="true" />} onClick={() => actions.sendComments(row)}>
            Send to the agent
          </Button>
        );
      case 'draft':
        return (
          <Button size="dense" variant="primary" icon={<Eye className="size-4" aria-hidden="true" />} busy={readying} onClick={() => void markReady()}>
            Mark ready for review
          </Button>
        );
      case 'ready-to-merge':
        return onSentinel ? (
          <MergeOnGitHub url={row.url} label={row.title} />
        ) : (
          <Button size="dense" variant="primary" icon={<GitMerge className="size-4" aria-hidden="true" />} onClick={() => actions.merge(row)}>
            Merge…
          </Button>
        );
      case 'waiting':
        return (
          <Button size="dense" icon={<Copy className="size-4" aria-hidden="true" />} onClick={() => void copyText(row.url, 'Copied the link to the pull request.')}>
            Copy link
          </Button>
        );
      default:
        return null;
    }
  };

  // Comments and checks that wait behind a higher step can still be sent from here.
  const extra: ReactNode[] = [];
  if (live && open && row.newComments > 0 && row.next.kind !== 'new-comments')
    extra.push(
      <Button key="comments" size="dense" variant="ghost" icon={<MessageSquare className="size-4" aria-hidden="true" />} onClick={() => actions.sendComments(row)}>
        Send review comments ({row.newComments})
      </Button>,
    );
  if (live && open && failing.some((c) => c.sentInTurn === null) && row.next.kind !== 'checks-fail' && row.next.kind !== 'checks-fail-base')
    extra.push(
      <Button key="checks" size="dense" variant="ghost" icon={<SendHorizontal className="size-4" aria-hidden="true" />} onClick={() => actions.sendChecks(row)}>
        Send failing checks
      </Button>,
    );

  return (
    <li className={cx('flex flex-col gap-1.5 rounded-[var(--radius-card)] border border-line bg-surface p-3', depth === 1 && 'ml-8 border-l-2 border-l-accent')} data-pr-row={row.sessionId} {...(row.sessionId ? peekTarget(row.sessionId) : {})}>
      <div className="flex flex-wrap items-center gap-2">
        <button
          ref={ref}
          type="button"
          data-pr-title
          onKeyDown={onKeyDown}
          onClick={() => openIn(row, 'review')}
          className="rounded-[var(--radius-small)] text-left font-semibold text-ink hover:underline"
          aria-label={`#${row.number ?? ''} ${row.title}. ${row.next.text}. Open in Review`}
        >
          {row.number ? <span className="text-ink-muted">#{row.number} </span> : null}
          {row.title}
        </button>
        <Badge tone={open ? 'accent' : 'neutral'}>{STATE_WORD[row.state]}</Badge>
        {row.stackedOn ? (
          <Badge>
            <Layers className="size-3.5" aria-hidden="true" />
            Stacked on #{row.stackedOn}
          </Badge>
        ) : null}
        {row.note ? <span className="text-[12px] text-ink-muted">{row.note}</span> : null}
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-ink-muted">
        <span>
          {row.sessionTitle} · {agentLabel(row.agentId)}
        </span>
        <span className="font-mono text-[12px]">
          {row.branch} -&gt; {row.base || '?'}
        </span>
        <span>Checks: {checkSummary(row.checks)}</span>
        <span>{reviewWords(row.review, now)}</span>
      </div>
      {failing.length && open ? (
        <ul aria-label="Failing checks" className="m-0 flex list-none flex-wrap gap-1.5 p-0 text-[12px]">
          {failing.map((c) => (
            <li key={`${c.workflow}::${c.name}`}>
              <Badge>
                <CircleX className="size-3.5" aria-hidden="true" />
                {c.name}: {attribution(c, row.base)}
              </Badge>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <span className={cx('flex items-center gap-1.5', row.next.yours ? 'font-semibold text-ink' : 'text-ink-muted')} data-next-step>
          {Icon ? <Icon className="size-4 text-accent-soft" aria-hidden="true" /> : row.next.kind === 'agent-working' || row.next.kind === 'checks-running' ? <Spinner className="text-accent-soft" /> : null}
          <span>Next: {row.next.text}</span>
        </span>
        <div className="ml-auto flex flex-wrap gap-2">
          {primary()}
          {extra}
          <Button size="dense" variant="ghost" icon={<MessagesSquare className="size-4" aria-hidden="true" />} onClick={() => openIn(row, 'sessions')}>
            Open session
          </Button>
          <Button size="dense" variant="ghost" icon={<Eye className="size-4" aria-hidden="true" />} onClick={() => openIn(row, 'review')}>
            Open in Review
          </Button>
          {row.next.kind !== 'closed' && row.next.kind !== 'session-ended' ? (
            <Button size="dense" variant="ghost" icon={<ExternalLink className="size-4" aria-hidden="true" />} onClick={() => openOnGitHub(row.url)}>
              Open on GitHub
            </Button>
          ) : null}
        </div>
      </div>
    </li>
  );
});
