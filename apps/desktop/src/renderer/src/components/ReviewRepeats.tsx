import { ArrowLeft, Check, ChevronRight, Copy, Minus, MoveRight, Pilcrow, Plus, Replace, Undo2 } from 'lucide-react';
import { Badge, Button, cx } from '@ade/ui';
import type { LeftBehind, RepeatGroup, RepeatKind, RepeatPlace, RepeatsView, ReviewProgress, Session } from '@ade/contracts';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { host } from '../lib/bridge.ts';
import { languageOf } from '../lib/format.ts';
import { EDITOR_OPTIONS } from '../lib/monaco.ts';
import { displayLine, groupParts, groupSentence, headerSentence, limitNotes, markLabel, placeTarget, restLabel, segments, stateWord, type Part } from '../lib/repeats.ts';
import { shortcut } from '../lib/shortcuts.ts';
import { attempt, useStore } from '../lib/store.ts';
import { SafeDiffEditor as DiffEditor } from './SafeDiffEditor.tsx';
import { Tooltip } from './Tooltip.tsx';

const ROW = 60;

/**
 * RV-23: the session's repeated changes (all turns). Reloads whenever `refreshKey` changes (pass the changes list, so
 * it follows that list's debounce) and only while `enabled` (the all-turns view). A response is dropped when a newer
 * request or a `setView` call came after it.
 */
export function useRepeats(sessionId: string | null, refreshKey: unknown, enabled: boolean) {
  const [loaded, setLoaded] = useState<{ sessionId: string; view: RepeatsView } | null>(null);
  const generation = useRef(0);
  const setView = useCallback(
    (v: RepeatsView) => {
      generation.current++;
      if (sessionId) setLoaded({ sessionId, view: v });
    },
    [sessionId],
  );
  const state = useStore((s) => (sessionId ? s.sessions[sessionId]?.state : undefined));
  const ended = state === 'landed' || state === 'discarded';
  useEffect(() => {
    const mine = ++generation.current;
    if (!sessionId || ended || !enabled) return;
    const keep = (v: RepeatsView | null) => mine === generation.current && setLoaded(v ? { sessionId, view: v } : null);
    void host.call('repeats.get', { sessionId }).then(keep, () => keep(null));
  }, [sessionId, ended, enabled, refreshKey]);
  return { view: !ended && enabled && loaded?.sessionId === sessionId ? loaded.view : null, setView };
}

const KIND_ICON: Record<RepeatKind, typeof Replace> = {
  replacement: Replace,
  'same-edit': Copy,
  'line-added': Plus,
  'line-removed': Minus,
  formatting: Pilcrow,
  moved: MoveRight,
};

function Sentence({ parts }: { parts: Part[] }) {
  return (
    <>
      {parts.map((p, i) =>
        p.code ? (
          <code key={i} className="rounded-[var(--radius-small)] bg-surface-sunken px-1 font-mono text-[12px] break-all text-ink">
            {p.text}
          </code>
        ) : (
          <span key={i}>{p.text}</span>
        ),
      )}
    </>
  );
}

/** RV-23: the section above the file list. Hidden when there is no group. */
export function RepeatsSection({ view, openGroup, onOpenGroup }: { view: RepeatsView | null; openGroup: string | null; onOpenGroup: (id: string) => void }) {
  const [open, setOpen] = useState(true);
  const header = view ? headerSentence(view) : null;
  if (!view || !header) return null;
  return (
    <section aria-label="Repeated changes" className="flex flex-col gap-2 rounded-[var(--radius)] border border-line bg-surface-raised/40 p-2.5">
      <button type="button" aria-expanded={open} aria-controls="repeats-list" onClick={() => setOpen((v) => !v)} className="flex min-h-9 items-center gap-1.5 text-left font-semibold">
        <ChevronRight aria-hidden="true" className={cx('size-4 shrink-0 transition-transform duration-150 ease-out motion-reduce:transition-none', open && 'rotate-90')} />
        <span className="min-w-0">{header}</span>
      </button>
      {open ? (
        <div id="repeats-list" className="ade-repeats-in flex flex-col gap-1.5">
          <p className="m-0 text-[12px] text-ink-muted">Worked out from Git&apos;s diff. No model reads your code; every place stays in the normal diff.</p>
          {limitNotes(view).map((note) => (
            <p key={note} className="m-0 text-[12px] text-ink-muted">
              {note}
            </p>
          ))}
          <ul className="m-0 flex list-none flex-col gap-1 p-0">
            {view.groups.map((g) => {
              const Icon = KIND_ICON[g.kind];
              return (
                <li
                  key={g.id}
                  aria-label={groupSentence(g)}
                  className={cx('flex min-h-10 items-center gap-2 rounded-[var(--radius-small)] border px-2 py-1 text-[12.5px]', openGroup === g.id ? 'border-accent bg-accent-tint' : 'border-line')}
                >
                  <Icon aria-hidden="true" className="size-4 shrink-0 text-accent-soft" />
                  <span className="min-w-0 flex-1 break-words">
                    <Sentence parts={groupParts(g)} />
                  </span>
                  {g.state === 'reviewed' ? (
                    <Badge tone="ok">
                      <Check aria-hidden="true" className="size-3.5" />
                      Reviewed
                    </Badge>
                  ) : null}
                  <Button size="dense" variant={g.state === 'reviewed' ? 'ghost' : 'secondary'} aria-label={`Review: ${groupSentence(g)}`} onClick={() => onOpenGroup(g.id)}>
                    {g.state === 'reviewed' ? 'Open' : 'Review'}
                  </Button>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

/** RV-23: "3 other changes" or "All in groups" beside a file's review badge; the count lists the lines to jump to. */
export function RestBadge({ path, lines, onJump }: { path: string; lines: number[]; onJump: (path: string, line: number) => void }) {
  const [open, setOpen] = useState(false);
  if (!lines.length) {
    return <span className="inline-flex items-center rounded-[var(--radius-small)] border border-line px-2 py-0.5 text-[12px] leading-5 text-ink-muted">All in groups</span>;
  }
  return (
    <span className="relative inline-flex">
      <button
        type="button"
        aria-expanded={open}
        aria-label={`${restLabel(lines)} in ${path}, outside every group`}
        onClick={() => setOpen((v) => !v)}
        className="inline-flex items-center rounded-[var(--radius-small)] border border-line px-2 py-0.5 text-[12px] leading-5 text-ink-muted hover:border-accent hover:text-ink"
      >
        {restLabel(lines)}
      </button>
      {open ? (
        <span role="group" aria-label={`Changes outside every group in ${path}`} className="ade-repeats-in absolute top-full left-0 z-10 mt-1 flex max-h-48 min-w-32 flex-col gap-0.5 overflow-auto rounded-[var(--radius)] border border-line bg-surface-raised p-1 shadow-[var(--shadow-soft)]">
          {lines.map((l) => (
            <button
              key={l}
              type="button"
              onClick={() => {
                setOpen(false);
                onJump(path, l);
              }}
              className="rounded-[var(--radius-small)] px-2 py-1 text-left font-mono text-[12px] text-ink hover:bg-accent-tint"
            >
              Line {l}
            </button>
          ))}
        </span>
      ) : null}
    </span>
  );
}

function Side({ sign, text, marks }: { sign: '-' | '+'; text: string; marks: readonly (readonly [number, number])[] }) {
  const line = displayLine(text, marks);
  if (!text) return <span className="block truncate text-ink-muted">{sign === '-' ? 'No line before' : 'No line after'}</span>;
  return (
    <span className="block truncate whitespace-pre">
      <span aria-hidden="true" className="mr-1 text-ink-muted">
        {sign}
      </span>
      {segments(line.text, line.marks).map((s, i) =>
        !s.marked ? (
          <span key={i}>{s.text}</span>
        ) : sign === '-' ? (
          <del key={i} className="text-ink-muted line-through">
            {s.text}
          </del>
        ) : (
          <ins key={i} className="rounded-[2px] bg-accent-tint text-ink no-underline">
            {s.text}
          </ins>
        ),
      )}
      {line.more ? <span className="text-ink-muted"> …</span> : null}
    </span>
  );
}

function PairRows({ label, rows, onOpen }: { label: string; rows: { key: string; path: string; line: number; side: 'new' | 'old'; oldText: string; newText: string; marks: RepeatPlace['marks']; note?: string; reviewed?: boolean }[]; onOpen: (path: string, line: number, side: 'new' | 'old') => void }) {
  const scroller = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({ count: rows.length, getScrollElement: () => scroller.current, estimateSize: () => ROW, overscan: 8 });
  return (
    <div ref={scroller} role="list" aria-label={label} className="max-h-80 overflow-auto rounded-[var(--radius)] border border-line bg-surface-sunken">
      <div style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
        {virtualizer.getVirtualItems().map((v) => {
          const r = rows[v.index]!;
          return (
            <div
              key={r.key}
              role="listitem"
              aria-label={`${r.path} line ${r.line}`}
              style={{ position: 'absolute', top: 0, left: 0, right: 0, height: ROW, transform: `translateY(${v.start}px)` }}
              className="flex items-center gap-2 border-b border-line px-2"
            >
              <div className="min-w-0 flex-1 font-mono text-[12px] leading-[18px]">
                <Side sign="-" text={r.oldText} marks={r.marks.old} />
                <Side sign="+" text={r.newText} marks={r.marks.new} />
                {r.note ? <span className="block truncate font-sans text-[12px] text-accent-soft">{r.note}</span> : null}
              </div>
              {r.reviewed ? <span className="text-[12px] text-ink-muted">Reviewed</span> : null}
              <Tooltip label={`Open ${r.path} at line ${r.line}`}><button type="button" onClick={() => onOpen(r.path, r.line, r.side)} className="max-w-[45%] shrink-0 truncate text-right font-mono text-[12px] text-accent-soft underline-offset-2 hover:underline">
                {r.path}:{r.line}
              </button></Tooltip>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** RV-23: one group, replacing the diff pane while open. G marks it as reviewed; Esc goes back to the files. */
export function RepeatsGroupView({
  session,
  group,
  onBack,
  onOpen,
  onView,
  onProgress,
}: {
  session: Session;
  group: RepeatGroup;
  onBack: () => void;
  onOpen: (path: string, line: number, side: 'new' | 'old') => void;
  onView: (v: RepeatsView) => void;
  onProgress: (p: ReviewProgress) => void;
}) {
  const [behind, setBehind] = useState<LeftBehind | null>(null);
  const [busy, setBusy] = useState(false);
  const root = useRef<HTMLElement>(null);
  const lookBehind = group.canLookBehind;
  useEffect(() => {
    setBehind(null);
    if (!lookBehind) return;
    let live = true;
    void host.call('repeats.leftBehind', { sessionId: session.id, groupId: group.id }).then(
      (b) => live && setBehind(b),
      () => live && setBehind(null),
    );
    return () => {
      live = false;
    };
  }, [session.id, group.id, lookBehind]);
  useEffect(() => root.current?.focus(), [group.id]);

  const mark = async (on: boolean) => {
    if (busy) return;
    setBusy(true);
    const v = await attempt(() => host.call('repeats.mark', { sessionId: session.id, groupId: group.id, placeIds: group.places.map((p) => p.id).slice(0, 4000), on }));
    if (v) {
      onView(v);
      const p = await attempt(() => host.call('sessions.reviewProgress', { sessionId: session.id }));
      if (p) onProgress(p);
    }
    setBusy(false);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const t = e.target as HTMLElement;
    if (t.closest('.monaco-editor') || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      onBack();
    } else if ((e.key === 'g' || e.key === 'G') && !e.ctrlKey && !e.metaKey && !e.altKey && group.state !== 'reviewed') {
      e.preventDefault();
      void mark(true);
    }
  };

  const sample = group.places[0];
  const sentence = groupSentence(group);
  const placeRows = group.places.map((p) => ({ key: p.id, path: p.path, ...placeTarget(p), oldText: p.oldText, newText: p.newText, marks: p.marks, reviewed: p.reviewed }));
  const oddRows = group.odd.map((o, i) => ({ key: `${o.path}:${o.newLine}:${i}`, path: o.path, line: o.newLine, side: 'new' as const, oldText: o.oldText, newText: o.newText, marks: { old: [], new: [] }, note: o.extra }));
  const g = shortcut('review.group-reviewed');
  return (
    <section ref={root} tabIndex={-1} aria-label={`Repeated change: ${sentence}`} onKeyDown={onKeyDown} className="ade-repeats-in flex min-h-0 flex-1 flex-col gap-3 overflow-auto focus:outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent">
      <div className="flex flex-wrap items-center gap-2">
        <Tooltip label="Back to the changed files (Esc)"><Button size="dense" variant="ghost" icon={<ArrowLeft aria-hidden="true" className="size-4" />} onClick={onBack}>
          Back to files
        </Button></Tooltip>
        <h2 className="m-0 min-w-0 flex-1 text-[13px] font-semibold break-words">
          <Sentence parts={groupParts(group)} />
        </h2>
        <span key={group.state + group.changed} role="status" className="ade-state-in text-[12.5px] text-ink-muted">
          {stateWord(group)}
        </span>
      </div>
      <Block title="Pattern">
        {sample ? (
          <div className="h-40 overflow-hidden rounded-[var(--radius)] border border-line">
            <DiffEditor
              theme="ade-dark"
              original={sample.oldText}
              modified={sample.newText}
              language={languageOf(sample.path)}
              options={{ ...EDITOR_OPTIONS, readOnly: true, originalEditable: false, renderSideBySide: false, minimap: { enabled: false }, scrollBeyondLastLine: false, lineNumbers: 'off', renderOverviewRuler: false }}
            />
          </div>
        ) : null}
      </Block>
      <Block title={`Places (${group.places.length.toLocaleString('en-GB')})`}>
        <PairRows label="Places" rows={placeRows} onOpen={onOpen} />
      </Block>
      {group.odd.length ? (
        <Block title={`Not quite the same (${(group.odd.length + group.oddCut).toLocaleString('en-GB')})`}>
          <p className="m-0 text-[12px] text-ink-muted">These make the same edit and something more. They are not part of the group and are not marked with it. Look at these.</p>
          <PairRows label="Not quite the same" rows={oddRows} onOpen={onOpen} />
          {group.oddCut ? <p className="m-0 text-[12px] text-ink-muted">{group.oddCut.toLocaleString('en-GB')} more are not listed.</p> : null}
        </Block>
      ) : null}
      {lookBehind ? (
        behind ? (
          behind.places.length || behind.cut ? (
            <Block
              title={
                <>
                  Still says <code className="font-mono">{behind.name}</code> ({behind.places.length}
                  {behind.cut ? '+' : ''} place{behind.places.length === 1 ? '' : 's'}). This may be right.
                </>
              }
            >
              {behind.places.length === 0 ? <p className="m-0 text-[12px] text-ink-muted">The search stopped at its time limit before it found anything.</p> : null}
              <ul className="m-0 flex list-none flex-col gap-1 p-0">
                {behind.places.map((p) => (
                  <li key={`${p.path}:${p.line}`} className="flex flex-wrap items-center gap-2 text-[12px]">
                    <Tooltip label={p.inChangedFile ? `Open ${p.path} at line ${p.line}` : 'Not in this session’s diff'}><button type="button" onClick={() => onOpen(p.path, p.line, 'new')} disabled={!p.inChangedFile} className="font-mono text-accent-soft underline-offset-2 enabled:hover:underline disabled:text-ink-muted">
                      {p.path}:{p.line}
                    </button></Tooltip>
                    <span className="text-ink-muted">{p.inChangedFile ? 'In a file this session changed' : 'In a file it did not touch'}</span>
                    <code className="min-w-0 flex-1 truncate font-mono text-ink">{p.text}</code>
                  </li>
                ))}
              </ul>
              {behind.cut && behind.places.length ? <p className="m-0 text-[12px] text-ink-muted">Showing the first {behind.places.length}.</p> : null}
            </Block>
          ) : (
            <p className="m-0 text-[12px] text-ink-muted">
              Nothing in the session&apos;s files still says <code className="font-mono">{behind.name}</code>.
            </p>
          )
        ) : (
          <p className="m-0 text-[12px] text-ink-muted">Looking for places that still use the old name…</p>
        )
      ) : null}
      <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
        {group.state === 'reviewed' ? (
          <Button size="dense" busy={busy} icon={<Undo2 aria-hidden="true" className="size-4" />} onClick={() => void mark(false)}>
            Unmark
          </Button>
        ) : (
          <Tooltip label={`Marks every place of this group, and the files with nothing else, as reviewed (${g.label})`}><Button variant="primary" busy={busy} icon={<Check aria-hidden="true" className="size-4" />} aria-keyshortcuts={g.aria} onClick={() => void mark(true)}>
            {markLabel(group)}
          </Button></Tooltip>
        )}
        {group.state === 'changed-since' ? (
          <Button size="dense" variant="ghost" busy={busy} icon={<Undo2 aria-hidden="true" className="size-4" />} onClick={() => void mark(false)}>
            Unmark
          </Button>
        ) : null}
        <span className="text-[12px] text-ink-muted">Nothing lands from here. Marks feed review progress only.</span>
      </div>
    </section>
  );
}

function Block({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <h3 className="m-0 text-[12.5px] font-semibold text-ink">{title}</h3>
      {children}
    </div>
  );
}
