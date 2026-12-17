import {
  Bot,
  Brain,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FilePen,
  FileText,
  Globe,
  Hand,
  ListOrdered,
  MessageSquareText,
  MoveRight,
  Pause,
  Play,
  Search,
  SquareTerminal,
  Trash2,
  Wrench,
  X,
  type LucideIcon,
} from 'lucide-react';
import { Button, cx } from '@ade/ui';
import type { Session, ToolContent } from '@ade/contracts';
import { isElided, STEP_STATE_LABELS, stepLine, type Step, type StepKind, type StepTurn, type TimelineItem } from '@ade/session-core';
import { useVirtualizer } from '@tanstack/react-virtual';
import { memo, useEffect, useMemo, useReducer, useRef, useState, type KeyboardEvent } from 'react';
import { EMPTY, useStore } from '../../lib/store.ts';
import {
  diffStat,
  matchesFilter,
  REPLAY_STEP_MS,
  replayIdle,
  replayReducer,
  shownCount,
  STEP_FILTERS,
  stepDurationWords,
  turnHeading,
  useSecond,
  useStepsUi,
  type ReplayAction,
  type StepFilter,
} from '../../lib/steps.ts';
import { SessionSubagents } from './SubagentPanel.tsx';

const KIND_ICON: Record<StepKind, LucideIcon> = {
  thinking: Brain,
  writing: MessageSquareText,
  read: FileText,
  edit: FilePen,
  delete: Trash2,
  move: MoveRight,
  search: Search,
  fetch: Globe,
  tool: Wrench,
  command: SquareTerminal,
  subagent: Bot,
  approval: Hand,
};

const KIND_WORDS: Record<StepKind, string> = {
  thinking: 'Thinking',
  writing: 'Reply',
  read: 'Read',
  edit: 'Edit',
  delete: 'Delete',
  move: 'Move',
  search: 'Search',
  fetch: 'Fetch',
  tool: 'Tool',
  command: 'Command',
  subagent: 'Sub-agent',
  approval: 'Approval',
};

const TURN_ROW = 40;
const STEP_ROW = 28;

type Row = { type: 'turn'; turn: StepTurn; open: boolean; shown: number } | { type: 'step'; step: Step; longest: number } | { type: 'note'; text: string };

const rowId = (sessionId: string, stepId: string) => `step-${sessionId}-${stepId.replace(/[^a-zA-Z0-9_-]/g, '_')}`;

/** One step: number, kind icon, title, state in words, result, duration, and a bar of its share of the turn. */
const StepRow = memo(function StepRow({
  step,
  longest,
  now,
  selected,
  sessionId,
  content,
  onSelect,
}: {
  step: Step;
  longest: number;
  now: number;
  selected: boolean;
  sessionId: string;
  content: readonly ToolContent[] | null;
  onSelect: (id: string) => void;
}) {
  const Icon = KIND_ICON[step.kind];
  const took = (step.endedAt ?? now) - step.startedAt;
  const share = longest > 0 && step.startKnown ? Math.max(0.02, Math.min(1, took / longest)) : 0;
  const waited = took > 0 ? Math.min(1, step.waitedMs / Math.max(took, 1)) : 0;
  const set = useStore((s) => s.set);
  const stat = step.kind === 'edit' && content ? diffStat(step.toolCallId ?? step.id, content) : null;
  const result = [step.result, stat].filter(Boolean).join(' · ');
  const title = step.kind === 'subagent' ? `${stepLine(step)} · ${step.childSteps} step${step.childSteps === 1 ? '' : 's'}` : stepLine(step);
  const waitWords = step.waitedMs >= 1000 ? `waited ${stepDurationWords({ ...step, startedAt: 0, endedAt: step.waitedMs, startKnown: true }, now)}` : null;
  return (
    <div
      id={rowId(sessionId, step.id)}
      role="option"
      aria-selected={selected}
      aria-label={`Step ${step.n}: ${title}, ${STEP_STATE_LABELS[step.state]}${result ? `, ${result}` : ''}, ${stepDurationWords(step, now)}`}
      data-state={step.state}
      onClick={() => onSelect(step.id)}
      className={cx(
        'ade-item-in group flex h-7 cursor-pointer items-center gap-2 rounded-[var(--radius-small)] px-2 text-[12px]',
        selected ? 'bg-accent-tint text-ink ring-1 ring-accent' : 'hover:bg-surface-raised',
      )}
    >
      <span className="w-6 shrink-0 text-right font-mono tabular-nums text-ink-muted">{step.n}</span>
      <Icon className="size-3.5 shrink-0 text-accent-soft" aria-hidden="true" />
      <span className="sr-only">{KIND_WORDS[step.kind]}</span>
      <span className="flex min-w-0 flex-1 flex-col justify-center">
        <span className="flex min-w-0 items-baseline gap-1.5">
          <span className="min-w-0 truncate text-ink">{title}</span>
          <span className={cx('shrink-0', step.state === 'running' || step.state === 'waiting' ? 'font-semibold text-accent-soft' : step.state === 'failed' ? 'font-semibold text-ink' : 'text-ink-muted')}>
            {STEP_STATE_LABELS[step.state]}
          </span>
          {result ? <span className="min-w-0 shrink truncate text-ink-muted">· {result}</span> : null}
          {waitWords ? <span className="shrink-0 text-ink-muted">· {waitWords}</span> : null}
        </span>
        <span className="relative mt-0.5 block h-0.5 w-full overflow-hidden rounded-full" aria-hidden="true">
          <span
            className={cx(
              'ade-step-bar absolute inset-y-0 left-0 block rounded-full',
              step.state === 'running' || step.state === 'waiting' ? 'bg-accent' : step.state === 'cut-off' ? 'bg-ink-muted/50' : 'bg-ink/60',
            )}
            style={{ width: `${share * 100}%` }}
          >
            {waited > 0 ? <span className="ade-stripes absolute inset-y-0 right-0 block bg-accent-soft/60" style={{ width: `${waited * 100}%` }} /> : null}
          </span>
        </span>
      </span>
      {step.kind === 'subagent' && step.toolCallId ? (
        <button
          type="button"
          className="shrink-0 rounded-[var(--radius-small)] px-1.5 text-[12px] text-accent-soft underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
          onClick={(e) => {
            e.stopPropagation();
            set({ subagents: { sessionId, source: 'session', cwd: null, selected: step.toolCallId } });
          }}
        >
          Show sub-agent
        </button>
      ) : null}
      <span className="w-20 shrink-0 text-right font-mono tabular-nums text-ink-muted">{stepDurationWords(step, now)}</span>
    </div>
  );
});

/**
 * WA-14: the Steps pane beside the timeline: every step of every turn, grouped by turn, filtered, selectable (the
 * timeline scrolls to the step), with Replay for a finished turn.
 */
export function StepsPane({ session }: { session: Session }) {
  const open = useStepsUi((u) => u.paneOpen === session.id);
  if (!open) return null;
  return <Pane session={session} />;
}

function Pane({ session }: { session: Session }) {
  const sessionId = session.id;
  const fold = useStore((s) => s.steps[sessionId]);
  const items = useStore((s) => s.views[sessionId]?.items ?? (EMPTY as TimelineItem[]));
  const set = useStore((s) => s.set);
  const togglePane = useStepsUi((u) => u.togglePane);
  const follow = useStepsUi((u) => u.follow);
  const now = useSecond();
  const [filter, setFilter] = useState<StepFilter>('all');
  const [expanded, setExpanded] = useState<Record<number, boolean>>({});
  const [selected, setSelected] = useState<string | null>(null);
  const steps = fold?.steps ?? (EMPTY as Step[]);
  const turns = fold?.turns ?? (EMPTY as StepTurn[]);
  const newest = turns.at(-1)?.index ?? -1;

  // Tool call content by item key, for edit line counts (only rows on screen read it).
  const contentByKey = useMemo(() => {
    const m = new Map<string, readonly ToolContent[]>();
    for (const i of items) if (i.kind === 'tool-call' && i.toolKind === 'edit') m.set(i.key, i.content);
    return m;
  }, [items]);

  const main = useMemo(() => steps.filter((s) => s.n > 0), [steps]);
  const shown = useMemo(() => main.filter((s) => matchesFilter(s, filter)), [main, filter]);
  const rows = useMemo(() => {
    const byTurn = new Map<number, Step[]>();
    for (const s of shown) {
      const list = byTurn.get(s.turnIndex);
      if (list) list.push(s);
      else byTurn.set(s.turnIndex, [s]);
    }
    const out: Row[] = [];
    for (const turn of turns) {
      const list = byTurn.get(turn.index) ?? [];
      const isOpen = expanded[turn.index] ?? turn.index === newest;
      out.push({ type: 'turn', turn, open: isOpen, shown: list.length });
      if (!isOpen) continue;
      if (turn.cut) out.push({ type: 'note', text: 'Earlier steps are in the timeline.' });
      const longest = list.reduce((m, s) => Math.max(m, (s.endedAt ?? now) - s.startedAt), 0);
      for (const step of list) out.push({ type: 'step', step, longest });
    }
    return out;
  }, [shown, turns, expanded, newest, now]);

  const parentRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => parentRef.current,
    estimateSize: (i) => (rows[i]?.type === 'turn' ? TURN_ROW : STEP_ROW),
    overscan: 10,
    getItemKey: (i) => {
      const r = rows[i];
      return !r ? i : r.type === 'turn' ? `t${r.turn.index}` : r.type === 'note' ? `n${i}` : r.step.id;
    },
  });

  // WA-01: an edit's line count needs its content, which an older item may have left out.
  const onScreen = virtualizer.getVirtualItems();
  const firstRow = onScreen[0]?.index ?? 0;
  const lastRow = onScreen.at(-1)?.index ?? -1;
  useEffect(() => {
    const keys = rows.slice(firstRow, lastRow + 1).flatMap((r) => (r.type === 'step' && r.step.kind === 'edit' && r.step.itemKey ? [r.step.itemKey] : []));
    const elided = new Set(items.flatMap((i) => (isElided(i) ? [i.key] : [])));
    const wanted = keys.filter((k) => elided.has(k));
    if (wanted.length) void useStore.getState().fillItems(sessionId, wanted);
  }, [rows, firstRow, lastRow, items, sessionId]);

  const stepRows = useMemo(() => rows.flatMap((r, i) => (r.type === 'step' ? [{ i, step: r.step }] : [])), [rows]);

  const select = (id: string, scrollPane = true) => {
    setSelected(id);
    const step = steps.find((s) => s.id === id);
    if (!step) return;
    if (step.itemKey) set({ timelineFocus: { sessionId, key: step.itemKey, seq: Date.now() + Math.random() } });
    if (scrollPane) {
      const at = rows.findIndex((r) => r.type === 'step' && r.step.id === id);
      if (at >= 0) virtualizer.scrollToIndex(at, { align: 'auto' });
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!stepRows.length) return;
    const at = stepRows.findIndex((r) => r.step.id === selected);
    let next: number | null = null;
    if (e.key === 'ArrowDown') next = at < 0 ? 0 : Math.min(stepRows.length - 1, at + 1);
    else if (e.key === 'ArrowUp') next = at < 0 ? stepRows.length - 1 : Math.max(0, at - 1);
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = stepRows.length - 1;
    else if (e.key === 'Enter' && at >= 0) next = at;
    if (next === null) return;
    e.preventDefault();
    select(stepRows[next]!.step.id);
  };

  // Replay walks the steps of one finished turn: the selected step's turn, else the newest finished turn.
  const selectedTurn = steps.find((s) => s.id === selected)?.turnIndex;
  const replayTurn = turns.find((t) => t.index === selectedTurn && t.endedAt !== null) ?? [...turns].reverse().find((t) => t.endedAt !== null) ?? null;
  const replaySteps = useMemo(() => (replayTurn ? main.filter((s) => s.turnIndex === replayTurn.index) : []), [main, replayTurn]);
  const [replay, dispatch] = useReducer((s: ReturnType<typeof replayIdle>, a: ReplayAction) => replayReducer(s, a, replaySteps.length), undefined, replayIdle);
  const lastCursor = useRef<number | null>(null);
  useEffect(() => {
    if (replay.cursor === null || replay.cursor === lastCursor.current) {
      lastCursor.current = replay.cursor;
      return;
    }
    lastCursor.current = replay.cursor;
    const step = replaySteps[replay.cursor];
    if (step) {
      if (replayTurn && !(expanded[replayTurn.index] ?? replayTurn.index === newest)) setExpanded((x) => ({ ...x, [replayTurn.index]: true }));
      select(step.id);
    }
    // Only a new cursor selects a step.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [replay.cursor]);
  useEffect(() => {
    if (!replay.playing) return;
    const t = setTimeout(() => dispatch({ type: 'tick' }), REPLAY_STEP_MS);
    return () => clearTimeout(t);
  }, [replay.playing, replay.cursor]);

  const total = main.length;
  return (
    <section aria-label="Steps" className="ade-pane-in flex min-h-0 w-[360px] shrink-0 flex-1 flex-col border-l border-line bg-surface-sunken">
      <div className="flex flex-col gap-2 border-b border-line px-3 py-2">
        <div className="flex items-center gap-2">
          <ListOrdered className="size-4 text-accent" aria-hidden="true" />
          <h2 className="m-0 text-[13px] font-semibold">Steps</h2>
          <span className="text-[12px] text-ink-muted" data-testid="steps-count">
            {shownCount(shown.length, total)}
          </span>
          <Button size="dense" variant="ghost" className="ml-auto" onClick={() => togglePane(sessionId)} icon={<X className="size-4" aria-hidden="true" />}>
            Close
          </Button>
        </div>
        <div role="radiogroup" aria-label="Show" className="flex flex-wrap gap-1">
          {STEP_FILTERS.map((f) => (
            <button
              key={f.value}
              type="button"
              role="radio"
              aria-checked={filter === f.value}
              onClick={() => setFilter(f.value)}
              className={cx(
                'min-h-7 rounded-[var(--radius-small)] border px-2 text-[12px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent',
                filter === f.value ? 'border-accent bg-accent-tint font-semibold text-ink' : 'border-line text-ink-muted hover:text-ink',
              )}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>
      {!main.length ? (
        <p className="m-0 p-3 text-[12px] text-ink-muted">No steps yet. They appear as the agent works.</p>
      ) : (
        <div
          ref={parentRef}
          role="listbox"
          aria-label="Steps of every turn"
          tabIndex={0}
          aria-activedescendant={selected ? rowId(sessionId, selected) : undefined}
          onKeyDown={onKeyDown}
          className="min-h-40 flex-1 overflow-auto px-1 py-1 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
        >
          <div style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
            {virtualizer.getVirtualItems().map((v) => {
              const r = rows[v.index]!;
              return (
                <div key={v.key} className="absolute left-0 w-full" style={{ transform: `translateY(${v.start}px)`, height: v.size }}>
                  {r.type === 'turn' ? (
                    <button
                      type="button"
                      aria-expanded={r.open}
                      onClick={() => setExpanded((x) => ({ ...x, [r.turn.index]: !r.open }))}
                      className="flex h-10 w-full items-center gap-1.5 rounded-[var(--radius-small)] px-1 text-left text-[12px] font-semibold text-ink hover:bg-surface-raised focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
                    >
                      {r.open ? <ChevronDown className="size-3.5 shrink-0" aria-hidden="true" /> : <ChevronRight className="size-3.5 shrink-0" aria-hidden="true" />}
                      <span className="min-w-0 truncate">{turnHeading(r.turn, now)}</span>
                      {filter !== 'all' ? <span className="shrink-0 font-normal text-ink-muted">· {r.shown} shown</span> : null}
                    </button>
                  ) : r.type === 'note' ? (
                    <p className="m-0 flex h-7 items-center px-2 text-[12px] text-ink-muted">{r.text}</p>
                  ) : (
                    <StepRow
                      step={r.step}
                      longest={r.longest}
                      now={r.step.endedAt === null ? now : 0}
                      selected={selected === r.step.id}
                      sessionId={sessionId}
                      content={r.step.itemKey ? (contentByKey.get(r.step.itemKey) ?? null) : null}
                      onSelect={select}
                    />
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
      {replayTurn && replaySteps.length > 1 ? (
        <div role="group" aria-label={`Replay turn ${replayTurn.index + 1}`} className="flex flex-wrap items-center gap-1.5 border-t border-line px-3 py-2">
          <Button
            size="dense"
            variant="ghost"
            icon={replay.playing ? <Pause className="size-4" aria-hidden="true" /> : <Play className="size-4" aria-hidden="true" />}
            onClick={() => dispatch({ type: replay.playing ? 'stop' : 'play' })}
          >
            {replay.playing ? 'Stop' : 'Replay'}
          </Button>
          <Button size="dense" variant="ghost" aria-label="Previous step" icon={<ChevronLeft className="size-4" aria-hidden="true" />} disabled={replay.cursor === 0} onClick={() => dispatch({ type: 'previous' })}>
            Previous
          </Button>
          <Button
            size="dense"
            variant="ghost"
            aria-label="Next step"
            icon={<ChevronRight className="size-4" aria-hidden="true" />}
            disabled={replay.cursor !== null && replay.cursor >= replaySteps.length - 1}
            onClick={() => dispatch({ type: 'next' })}
          >
            Next
          </Button>
          <label className="flex min-w-36 flex-1 items-center gap-2 text-[12px] text-ink-muted">
            <span className="shrink-0 tabular-nums" data-testid="replay-position">
              Step {(replay.cursor ?? replaySteps.length - 1) + 1} of {replaySteps.length}
            </span>
            <input
              type="range"
              min={0}
              max={replaySteps.length - 1}
              value={replay.cursor ?? replaySteps.length - 1}
              onChange={(e) => dispatch({ type: 'seek', index: Number(e.target.value) })}
              className="min-w-0 flex-1 accent-[var(--accent)]"
              aria-valuetext={`Step ${(replay.cursor ?? replaySteps.length - 1) + 1} of ${replaySteps.length}`}
            />
          </label>
          <Button
            size="dense"
            variant="ghost"
            onClick={() => {
              dispatch({ type: 'latest' });
              setSelected(null);
              follow(sessionId);
            }}
          >
            Show the latest
          </Button>
        </div>
      ) : null}
    </section>
  );
}

/**
 * WA-14: the column beside the timeline. The Steps pane and the Background work pane (WA-12) share it as two
 * stacked, separately scrolling sections when both are open.
 */
export function SessionSidePanes({ session }: { session: Session }) {
  const steps = useStepsUi((u) => u.paneOpen === session.id);
  const background = useStore((s) => s.subagents?.sessionId === session.id);
  if (steps && background) {
    return (
      <div className="flex w-[44%] max-w-[640px] min-w-[360px] shrink-0 flex-col [&>aside]:h-1/2 [&>aside]:w-full [&>aside]:max-w-none [&>aside]:min-w-0 [&>section]:h-1/2 [&>section]:w-full">
        <StepsPane session={session} />
        <SessionSubagents session={session} />
      </div>
    );
  }
  return (
    <>
      <StepsPane session={session} />
      <SessionSubagents session={session} />
    </>
  );
}
