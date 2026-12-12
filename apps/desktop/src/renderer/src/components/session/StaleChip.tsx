import * as Popover from '@radix-ui/react-popover';
import { Check, FileClock, GitMerge, MessageSquareShare } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button, cx } from '@ade/ui';
import type { Session, StaleDiff, StaleRead, StaleReadsView } from '@ade/contracts';
import { bothChangedText, countsText, readWhen, sourceDetail, staleChipLabel, STALE_WORDS } from '@ade/session-core';
import { host } from '../../lib/bridge.ts';
import { fillComposer } from '../../lib/baseline.ts';
import { languageOf } from '../../lib/format.ts';
import { EDITOR_OPTIONS } from '../../lib/monaco.ts';
import { peekTarget } from '../../lib/peek.ts';
import { canBringBase, clockTime, groupStale, putStale, staleChip, staleReviewWarning, useStaleReads, useStaleStore } from '../../lib/stale-reads.ts';
import { attempt, useStore } from '../../lib/store.ts';
import { Modal } from '../Modal.tsx';
import { SafeDiffEditor } from '../SafeDiffEditor.tsx';
import { Tooltip } from '../Tooltip.tsx';

// ------------------------------------------------------------------------------------------- shared actions

/** Tell the agent: drafts the message in the composer. Nothing is sent until the user presses Send. */
export async function tellAgent(sessionId: string): Promise<void> {
  const draft = await attempt(() => host.call('staleReads.prompt', { sessionId }));
  if (!draft) return;
  fillComposer(sessionId, draft.text);
  useStore.getState().toast('Drafted in the message box. Nothing is sent until you press Send.');
}

/** Bring the base in: opens the session in Review, where the existing Rebase flow (RV-11) moves it. */
export function bringBase(sessionId: string): void {
  const s = useStore.getState();
  if (s.selectedSessionId !== sessionId) s.selectSession(sessionId);
  s.set({ tab: 'review' });
}

export async function markSeen(sessionId: string, paths: string[]): Promise<void> {
  if (!paths.length) return;
  const view = await attempt(() => host.call('staleReads.seen', { sessionId, paths: paths.slice(0, 100) }));
  if (view) putStale(sessionId, view);
}

/** The footer of the popover and the card: Tell the agent (primary) and Bring the base in, or "Not landed yet". */
export function StaleActions({ sessionId, entries, busy }: { sessionId: string; entries: StaleRead[]; busy?: boolean }) {
  const [drafting, setDrafting] = useState(false);
  const base = canBringBase(entries);
  const liveOnly = entries.length > 0 && entries.every((e) => e.source === 'live');
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        size="dense"
        variant="primary"
        busy={drafting}
        disabled={busy || !entries.length}
        icon={<MessageSquareShare className="size-4" aria-hidden="true" />}
        onClick={async () => {
          setDrafting(true);
          await tellAgent(sessionId);
          setDrafting(false);
        }}
      >
        Tell the agent
      </Button>
      {base ? (
        <Button size="dense" disabled={busy} icon={<GitMerge className="size-4" aria-hidden="true" />} onClick={() => bringBase(sessionId)}>
          Bring the base in
        </Button>
      ) : liveOnly ? (
        <span className="text-[12px] text-ink-muted">{STALE_WORDS.notLanded}</span>
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------------------------------------- the chip

/**
 * PL-10: the stale-reads chip in the session header. "Stale reads: 2" in violet while unseen files changed elsewhere;
 * the quiet "Reads not reported" when the agent never says which files it reads; absent otherwise.
 */
export function StaleChip({ session }: { session: Session }) {
  const view = useStaleReads(session.id);
  const chip = staleChip(view);
  const openFor = useStaleStore((s) => s.openFor);
  const [open, setOpen] = useState(false);
  const [diffPath, setDiffPath] = useState<string | null>(null);
  // Review's "See stale reads" asks for this popover.
  useEffect(() => {
    if (openFor !== session.id || !chip) return;
    useStaleStore.getState().set({ openFor: null });
    setOpen(true);
  }, [openFor, session.id, chip]);
  if (!chip || !view) return null;
  const count = chip.kind === 'count';
  return (
    <>
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Tooltip label={STALE_WORDS.chip} description="Files this agent read that have changed elsewhere since its base.">
          <Popover.Trigger asChild>
            <button
              type="button"
              aria-label={count ? staleChipLabel(chip.count) : `${STALE_WORDS.notReported}. Show why`}
              className={cx(
                'ade-chip-in inline-flex min-h-7 items-center gap-1.5 rounded-[var(--radius-small)] border px-2 text-[12px] transition-[border-color,background-color] duration-[var(--motion)] ease-[var(--ease)]',
                'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
                count ? 'border-attention-line bg-attention-tint font-semibold text-attention' : 'border-line bg-surface-raised/50 text-ink-muted hover:border-line-strong hover:text-ink',
              )}
            >
              <FileClock className="size-3.5" aria-hidden="true" />
              {chip.text}
            </button>
          </Popover.Trigger>
        </Tooltip>
        <Popover.Portal>
          <Popover.Content
            align="start"
            sideOffset={6}
            collisionPadding={12}
            aria-label={STALE_WORDS.chip}
            className="ade-pop z-50 flex max-h-[min(70vh,36rem)] w-[30rem] max-w-[calc(100vw-24px)] flex-col gap-3 overflow-auto rounded-[var(--radius)] border border-line bg-[var(--surface-glass)] p-4 shadow-[var(--shadow-pop)] backdrop-blur-xl"
          >
            {open ? (
              <StalePanel
                session={session}
                view={view}
                onOpenDiff={(path) => {
                  setOpen(false);
                  setDiffPath(path);
                }}
              />
            ) : null}
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      <StaleDiffDialog sessionId={session.id} path={diffPath} entry={view.entries.find((e) => e.path === diffPath) ?? null} onClose={() => setDiffPath(null)} />
    </>
  );
}

function StalePanel({ session, view, onOpenDiff }: { session: Session; view: StaleReadsView; onOpenDiff: (path: string) => void }) {
  const { groups, seen } = groupStale(view);
  const open = groups.flatMap((g) => g.entries);
  if (!view.supported) {
    return (
      <div className="flex flex-col gap-2">
        <span className="font-semibold text-ink">{STALE_WORDS.notReported}</span>
        <p className="m-0 text-[13px] text-ink">{STALE_WORDS.notReportedDetail}</p>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <span className="font-semibold text-ink">{STALE_WORDS.chip}</span>
      {groups.map((g) => (
        <section key={g.source} aria-label={g.title} className="flex flex-col gap-1.5">
          <h3 className="m-0 text-[11px] font-semibold tracking-[0.06em] text-ink-muted uppercase">{g.title}</h3>
          <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
            {g.entries.map((e) => (
              <StaleRow key={e.path} sessionId={session.id} entry={e} onOpenDiff={onOpenDiff} />
            ))}
          </ul>
        </section>
      ))}
      {!open.length ? <p className="m-0 text-[13px] text-ink-muted">Every changed file is marked as seen.</p> : null}
      {view.bothChanged ? <p className="m-0 text-[12px] text-ink-muted">{bothChangedText(view.bothChanged)}</p> : null}
      {seen.length ? (
        <details className="text-[13px]">
          <summary className="cursor-pointer text-ink-muted">
            {STALE_WORDS.seen} ({seen.length})
          </summary>
          <ul className="m-0 mt-1.5 flex list-none flex-col gap-1.5 p-0">
            {seen.map((e) => (
              <StaleRow key={e.path} sessionId={session.id} entry={e} onOpenDiff={onOpenDiff} />
            ))}
          </ul>
        </details>
      ) : null}
      <StaleActions sessionId={session.id} entries={open} />
      <p className="m-0 text-[12px] text-ink-muted">{STALE_WORDS.tracks}</p>
    </div>
  );
}

function StaleRow({ sessionId, entry, onOpenDiff }: { sessionId: string; entry: StaleRead; onOpenDiff: (path: string) => void }) {
  const [busy, setBusy] = useState(false);
  const detail = sourceDetail(entry, clockTime);
  return (
    <li className="flex flex-col gap-0.5 rounded-[var(--radius)] border border-line bg-surface-sunken px-2.5 py-2">
      <div className="flex items-start gap-2">
        <button
          type="button"
          onClick={() => onOpenDiff(entry.path)}
          className="min-w-0 flex-1 cursor-pointer text-left font-mono text-[12px] break-all text-ink underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          aria-label={`Show the difference in ${entry.path}`}
        >
          {entry.path}
        </button>
        {entry.seen ? (
          <span className="inline-flex shrink-0 items-center gap-1 text-[12px] text-ink-muted">
            <Check className="size-3.5" aria-hidden="true" />
            {STALE_WORDS.seen}
          </span>
        ) : (
          <Button
            size="dense"
            variant="ghost"
            busy={busy}
            aria-label={`Mark ${entry.path} as seen`}
            onClick={async () => {
              setBusy(true);
              await markSeen(sessionId, [entry.path]);
              setBusy(false);
            }}
          >
            {STALE_WORDS.seen}
          </Button>
        )}
      </div>
      <span className="text-[12px] text-ink-muted">
        {readWhen(entry)} ·{' '}
        {entry.otherSessionId ? (
          <span {...peekTarget(entry.otherSessionId)} className="text-ink">
            {detail}
          </span>
        ) : (
          detail
        )}{' '}
        · {countsText(entry)}
      </span>
    </li>
  );
}

/** The session's base version of the file against the newer one, read-only. */
function StaleDiffDialog({ sessionId, path, entry, onClose }: { sessionId: string; path: string | null; entry: StaleRead | null; onClose: () => void }) {
  const [diff, setDiff] = useState<StaleDiff | null>(null);
  useEffect(() => {
    setDiff(null);
    if (!path) return;
    let live = true;
    void attempt(() => host.call('staleReads.diff', { sessionId, path })).then((d) => {
      if (live && d) setDiff(d);
    });
    return () => {
      live = false;
    };
  }, [sessionId, path]);
  return (
    <Modal
      open={path !== null}
      onOpenChange={(o) => !o && onClose()}
      wide
      title={path ?? ''}
      description={entry ? `Left: the version the agent read. Right: ${STALE_WORDS[entry.source].toLowerCase()} (${countsText(entry)}).` : undefined}
      footer={
        <Button variant="ghost" onClick={onClose}>
          Close
        </Button>
      }
    >
      <div className="h-[60vh] min-h-64 overflow-hidden rounded-[var(--radius)] border border-line" aria-label="Difference">
        {diff ? (
          diff.binary ? (
            <p className="m-0 p-4 text-ink-muted">This file is binary or too large to show.</p>
          ) : (
            <SafeDiffEditor height="100%" theme="ade-dark" original={diff.oldText} modified={diff.newText} language={languageOf(diff.path)} options={{ ...EDITOR_OPTIONS, readOnly: true, originalEditable: false }} />
          )
        ) : null}
      </div>
    </Modal>
  );
}

/** PL-10 (AC13): above Land in Review, when files the agent read changed since and are not seen. Landing is not blocked. */
export function StaleReviewLine({ session }: { session: Session }) {
  const view = useStaleReads(session.inPlace ? null : session.id);
  const line = staleReviewWarning(view);
  if (!line) return null;
  const sentence = line.replace(/\. See stale reads$/, '.');
  return (
    <p role="status" className="m-0 flex flex-wrap items-center gap-2 rounded-[var(--radius)] border border-attention-line bg-attention-tint px-3 py-2 text-attention">
      <FileClock className="size-4 shrink-0" aria-hidden="true" />
      <span className="font-semibold">{sentence}</span>
      <button
        type="button"
        className="cursor-pointer font-semibold text-ink underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        onClick={() => {
          const s = useStore.getState();
          if (s.selectedSessionId !== session.id) s.selectSession(session.id);
          useStaleStore.getState().set({ openFor: session.id });
          s.set({ tab: 'sessions' });
        }}
      >
        See stale reads
      </button>
    </p>
  );
}
