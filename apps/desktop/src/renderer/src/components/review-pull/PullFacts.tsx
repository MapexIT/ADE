import { ExternalLink, FileText, GitBranch, UserRound } from 'lucide-react';
import type { ReviewPull } from '@ade/contracts';
import { Badge, Button } from '@ade/ui';
import { main } from '../../lib/bridge.ts';
import { attempt } from '../../lib/store.ts';

/** AP-14: the pull request's data, the same the agent gets: title, author, branches, size, description and files. */
export function PullFacts({ pull }: { pull: ReviewPull }) {
  const more = pull.changedFiles - pull.files.length;
  return (
    <section aria-label="Pull request" className="flex min-w-0 flex-col gap-3 rounded-[var(--radius)] border border-line bg-surface-raised p-3">
      <div className="flex items-start gap-2">
        <h3 className="m-0 min-w-0 flex-1 text-[14px] font-semibold break-words">
          <span className="text-ink-muted">#{pull.number}</span> {pull.title}
        </h3>
        {pull.draft ? <Badge className="shrink-0">Draft</Badge> : null}
      </div>
      <ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-[12px] text-ink-muted">
        <li className="flex items-center gap-2">
          <UserRound className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 truncate">
            {pull.author || 'Unknown author'} in {pull.repo}
          </span>
        </li>
        <li className="flex items-center gap-2">
          <GitBranch className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-all">
            {pull.head} into {pull.base}
          </span>
        </li>
        <li className="flex items-center gap-2 tabular-nums">
          <FileText className="size-3.5 shrink-0" aria-hidden="true" />
          {pull.changedFiles} {pull.changedFiles === 1 ? 'file' : 'files'}, {pull.additions} added, {pull.deletions} removed
        </li>
      </ul>
      <div className="max-h-36 overflow-auto border-t border-line pt-2 break-words whitespace-pre-wrap" tabIndex={0} role="group" aria-label="Description">
        {pull.body.trim() || <span className="text-ink-muted">No description.</span>}
        {pull.bodyCut ? <span className="text-ink-muted">{'\n'}The rest is on GitHub.</span> : null}
      </div>
      {pull.files.length ? (
        <details className="border-t border-line pt-2">
          <summary className="cursor-pointer text-[12px] font-semibold text-ink-muted">Changed files</summary>
          <ul className="m-0 mt-1.5 max-h-36 list-none overflow-auto p-0 font-mono text-[12px]">
            {pull.files.map((f) => (
              <li key={f} className="truncate">
                {f}
              </li>
            ))}
            {more > 0 ? <li className="text-ink-muted">and {more} more</li> : null}
          </ul>
        </details>
      ) : null}
      <div>
        <Button size="dense" variant="ghost" icon={<ExternalLink className="size-4" aria-hidden="true" />} onClick={() => void attempt(() => main('main.openExternal', { url: pull.url }))}>
          Open on GitHub
        </Button>
      </div>
    </section>
  );
}
