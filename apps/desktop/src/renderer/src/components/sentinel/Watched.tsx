import type { SentinelWatch } from '@ade/contracts';
import { Badge, Button, Card, SectionLabel, Waiting } from '@ade/ui';
import { AlertTriangle, ArrowRight, BookMarked, CircleDot, Columns3, ExternalLink, Eye, GitPullRequest, Hand, RefreshCw, Square, Upload, X, type LucideIcon } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { host, main } from '../../lib/bridge.ts';
import { relativeTime } from '../../lib/landings.ts';
import { openSession } from '../../lib/open-session.ts';
import { CHANGE_WORDS, isOpenPull, KIND_WORDS, pushBlocked, sessionLine, siteOf, useSentinel } from '../../lib/sentinel.ts';
import { attempt, useStore } from '../../lib/store.ts';
import { PageEmblem } from '../ambient/PageEmblem.tsx';
import { inputClass } from '../Modal.tsx';
import { Tooltip } from '../Tooltip.tsx';
import { MergeOnGitHub } from './MergeOnGitHub.tsx';

const KIND_ICONS: Record<SentinelWatch['kind'], LucideIcon> = { issue: CircleDot, pull: GitPullRequest, draft: Columns3, story: BookMarked };

/** Re-renders every 20 seconds, so "1 minute ago" stays true. */
function useTicking() {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 20_000);
    return () => clearInterval(t);
  }, []);
}

/** CO-17: the watched items, pinned on the right, each one click from its page on the web. */
export function Watched() {
  const watches = useSentinel((s) => s.watches);
  const [checking, setChecking] = useState(false);
  useTicking();
  const check = async () => {
    setChecking(true);
    await attempt(() => host.call('sentinel.poll', {}));
    setChecking(false);
  };
  return (
    <aside aria-label="Watched items" className="flex w-[24rem] max-w-[45%] shrink-0 flex-col border-l border-line bg-surface">
      <div className="flex min-h-13 items-center justify-between gap-2 border-b border-line px-4 py-2">
        <SectionLabel>Watched{watches?.length ? ` (${watches.length})` : ''}</SectionLabel>
        <Button size="dense" variant="ghost" busy={checking} disabled={!watches?.length} icon={<RefreshCw className="size-4" aria-hidden="true" />} onClick={() => void check()}>
          Check now
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-4">
        {!watches ? <Waiting>Reading the watched items</Waiting> : null}
        {watches && !watches.length ? (
          <div className="flex flex-col items-center gap-2 py-10 text-center text-ink-muted">
            <Eye className="size-6 text-accent-soft" aria-hidden="true" />
            <p className="m-0">Nothing is watched yet. Choose an item and put the Sentinel on.</p>
          </div>
        ) : null}
        <ul className="m-0 flex list-none flex-col gap-3 p-0">
          {watches?.map((w) => (
            <li key={w.id}>
              <WatchCard w={w} />
            </li>
          ))}
        </ul>
      </div>
      <div className="flex justify-center border-t border-line py-2">
        <PageEmblem tab="sentinel" />
      </div>
    </aside>
  );
}

function WatchCard({ w }: { w: SentinelWatch }) {
  const toast = useStore((s) => s.toast);
  const [busy, setBusy] = useState<string | null>(null);
  const [pushing, setPushing] = useState(false);
  const Icon = KIND_ICONS[w.kind];
  const run = async (name: string, work: () => Promise<unknown>, done?: string) => {
    setBusy(name);
    const ok = await attempt(work);
    setBusy(null);
    if (ok && done) toast(done);
  };
  const stop = async () => {
    setBusy('stop');
    const done = await attempt(() => host.call('sentinel.unwatch', { id: w.id }));
    setBusy(null);
    if (done) toast(done.stopping ? `The Sentinel no longer watches ${w.ref}. Its session is not over yet.` : `The Sentinel no longer watches ${w.ref}.`);
  };
  return (
    <Card role="group" aria-label={`${w.ref} ${w.title}`} className="flex flex-col gap-3 p-4">
      <div className="flex items-start gap-3">
        <Icon className="mt-0.5 size-4 shrink-0 text-accent-soft" role="img" aria-label={KIND_WORDS[w.kind]} />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="line-clamp-2 font-semibold [overflow-wrap:anywhere]">{w.title}</span>
          <span className="truncate text-[12px] text-ink-muted">
            {w.ref}
            {w.project ? ` · ${w.project}` : ''} · {w.workspaceName}
          </span>
        </div>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {w.stopping ? <Badge tone={w.stopping.waits ? 'attention' : 'accent'}>{w.stopping.waits ? 'Stopped' : 'Stopping'}</Badge> : null}
        <Badge>{w.state}</Badge>
        {w.pull && w.pull.ci !== 'none' ? <Badge tone={w.pull.ci === 'failing' ? 'danger' : 'neutral'}>CI {w.pull.ci === 'pending' ? 'running' : w.pull.ci === 'unfinished' ? 'not finished' : w.pull.ci}</Badge> : null}
        {w.pull?.approved ? <Badge tone="accent">Approved</Badge> : null}
        {w.pull?.conflict ? <Badge tone="danger">Merge conflict</Badge> : null}
      </div>
      {w.problem ? (
        <p role="status" className="m-0 flex gap-2 text-[12px] text-attention">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 [overflow-wrap:anywhere]">{w.problem}</span>
        </p>
      ) : null}
      {w.held.length ? (
        <section aria-label={`Waiting for you on ${w.ref}`} className="flex flex-col gap-2 rounded-[var(--radius)] border border-attention-line bg-attention-tint p-3">
          <span className="flex items-center gap-2 font-semibold text-attention">
            <Hand className="size-4" aria-hidden="true" />
            Waits for you
          </span>
          <ul className="m-0 flex list-none flex-col gap-1 p-0 text-[12px]">
            {w.held.map((h, i) => (
              <li key={i} className="[overflow-wrap:anywhere]">
                {h.type === 'comment' || h.type === 'review' ? h.summary : `${CHANGE_WORDS[h.type]}: ${h.summary}`}
              </li>
            ))}
          </ul>
          <div className="flex gap-2">
            <Button size="dense" variant="primary" busy={busy === 'handle'} onClick={() => void run('handle', () => host.call('sentinel.held', { id: w.id, action: 'handle' }))}>
              Let the Sentinel handle it
            </Button>
            <Button size="dense" variant="ghost" onClick={() => void run('dismiss', () => host.call('sentinel.held', { id: w.id, action: 'dismiss' }))}>
              Dismiss
            </Button>
          </div>
        </section>
      ) : null}
      <p className="m-0 text-[12px] text-ink-muted">
        {sessionLine(w)} {w.lastPollAt ? `Checked ${relativeTime(w.lastPollAt)}.` : 'Not checked yet.'}
      </p>
      <div className="flex flex-wrap gap-2">
        {isOpenPull(w) ? (
          <MergeOnGitHub url={w.url} label={w.ref} variant={w.pull?.approved ? 'primary' : 'secondary'} />
        ) : (
          <Button size="dense" aria-label={`Open ${w.ref} on ${siteOf(w)}`} icon={<ExternalLink className="size-4" aria-hidden="true" />} onClick={() => void attempt(() => main('main.openExternal', { url: w.url }))}>
            Open on {siteOf(w)}
          </Button>
        )}
        {w.session ? (
          <Button size="dense" aria-label={`Open the session for ${w.ref}`} icon={<ArrowRight className="size-4" aria-hidden="true" />} onClick={() => void openSession(w.session!.id, w.workspaceId)}>
            Open session
          </Button>
        ) : null}
        {w.kind === 'pull' && w.session?.live ? (
          <Tooltip label={pushBlocked(w) ?? 'Commit the session’s changes and push them to the pull request’s branch'}>
            <Button size="dense" aria-expanded={pushing} disabled={!!pushBlocked(w)} icon={<Upload className="size-4" aria-hidden="true" />} onClick={() => setPushing((p) => !p)}>
              Push to pull request
            </Button>
          </Tooltip>
        ) : null}
        {w.stopping ? (
          <>
            <Button size="dense" busy={busy === 'again'} aria-label={`Watch ${w.ref} again`} icon={<Eye className="size-4" aria-hidden="true" />} onClick={() => void run('again', () => host.call('sentinel.watch', { item: w, workspaceId: w.workspaceId }), `The Sentinel watches ${w.ref}.`)}>
              Watch again
            </Button>
            <EndNow w={w} busy={busy === 'end'} onEnd={() => void run('end', () => host.call('sentinel.unwatch', { id: w.id, now: true }), `The session for ${w.ref} has ended.`)} />
          </>
        ) : (
          <Tooltip label={w.session?.live ? 'Nothing new is picked up. The CLI finishes its task, then the session ends' : 'Nothing new is picked up'}>
            <Button size="dense" busy={busy === 'stop'} aria-label={`Stop watching ${w.ref}`} icon={<Square className="size-4" aria-hidden="true" />} onClick={() => void stop()}>
              Stop watching
            </Button>
          </Tooltip>
        )}
      </div>
      {pushing && !pushBlocked(w) ? <PushForm w={w} onClose={() => setPushing(false)} /> : null}
    </Card>
  );
}

/** Ends the session without waiting. Two presses, as closing a session in the list (PL-13). */
function EndNow({ w, busy, onEnd }: { w: SentinelWatch; busy: boolean; onEnd: () => void }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 4000);
    return () => clearTimeout(t);
  }, [armed]);
  return (
    <>
      <Button size="dense" variant={armed ? 'attention' : 'secondary'} busy={busy} aria-label={`${armed ? 'Confirm ending' : 'End'} the session for ${w.ref}`} icon={<X className="size-4" aria-hidden="true" />} onClick={() => (armed ? (setArmed(false), onEnd()) : setArmed(true))}>
        {armed ? 'Press again to end' : 'End session now'}
      </Button>
      {armed ? (
        <p role="status" className="m-0 w-full text-[12px] text-ink-muted">
          The agent stops and its worktree goes. Changes not landed are kept as a patch for 30 days.
        </p>
      ) : null}
    </>
  );
}

/** Nothing is pushed until the user reads where it goes and presses the button (rule 4). */
function PushForm({ w, onClose }: { w: SentinelWatch; onClose: () => void }) {
  const toast = useStore((s) => s.toast);
  const [message, setMessage] = useState(`Handle news on ${w.ref}`);
  const [busy, setBusy] = useState(false);
  const id = useId();
  const push = async () => {
    setBusy(true);
    const done = await attempt(() => host.call('sentinel.push', { id: w.id, message: message.trim() }));
    setBusy(false);
    if (!done) return;
    toast(`Pushed ${done.sha.slice(0, 8)} to ${w.pull?.headRef ?? 'the pull request'}.`);
    onClose();
  };
  return (
    <form
      className="ade-fade-in flex flex-col gap-2 rounded-[var(--radius)] border border-line bg-surface-sunken p-3"
      onSubmit={(e) => {
        e.preventDefault();
        void push();
      }}
    >
      <label htmlFor={id} className="text-[12px] text-ink-muted">
        Commit message. The changes go to {w.pull?.headRef}.
      </label>
      <input id={id} autoFocus value={message} onChange={(e) => setMessage(e.target.value)} className={inputClass} />
      <div className="flex gap-2">
        <Button size="dense" variant="primary" type="submit" busy={busy} disabled={!message.trim()}>
          Commit and push
        </Button>
        <Button size="dense" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
