import { Button, cx, EmptyState } from '@ade/ui';
import { AGENT_LABELS, type StreamKind } from '@ade/contracts';
import { collapse, matches, STREAM_CHIPS, type StreamChip, type StreamFilter, type StreamRow } from '@ade/session-core';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Check, ChevronDown, ChevronRight, CircleAlert, Copy, FileClock, FilePen, FileText, Gauge, Network, ScrollText, Search, ShieldAlert, type LucideIcon } from 'lucide-react';
import * as Menu from '@radix-ui/react-dropdown-menu';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { host } from '../../lib/bridge.ts';
import { transition } from '../../lib/motion.ts';
import { peekTarget } from '../../lib/peek.ts';
import { useStore } from '../../lib/store.ts';
import {
  CHIP_LABELS,
  clockOf,
  countLine,
  liveFilter,
  loadStream,
  newLines,
  readStreamFilter,
  setPaused,
  unseenCount,
  useStream,
  writeStreamFilter,
  type LiveEntry,
} from '../../lib/stream.ts';
import { openPeek } from '../peek/controller.ts';
import { SessionMarkOf } from '../SessionMark.tsx';
import { sessionNameNow } from '../../lib/session-identity.ts';
import { FEED_ICONS } from './visuals.tsx';
import { Tooltip } from '../Tooltip.tsx';
import { OpenRepositoryButton } from '../OpenRepositoryButton.tsx';

/**
 * WA-16 Activity stream: one live list of what every agent in the workspace did, in time order across sessions,
 * in the column the Stream button opens beside every Observe view (docs/UI.md, "Activity stream (WA-16)").
 * `ObserveScreen` hosts it and owns the open state; the lines come from `lib/stream.ts`.
 */

const ROW = 28;
/** Scrolled up further than this from the newest line, the list holds still. */
const PAUSE_PX = 80;
const TEXT_DEBOUNCE_MS = 150;
const COUNTER_MS = 1000;
const ANNOUNCE_MS = 5000;

const KIND_ICONS: Record<StreamKind, LucideIcon> = {
  prompt: FEED_ICONS.you,
  message: FEED_ICONS.message,
  edit: FilePen,
  read: FileText,
  search: Search,
  tool: FEED_ICONS.tool,
  'tool-failed': FEED_ICONS['tool-failed'],
  subagent: Network,
  command: FEED_ICONS.command,
  'command-ended': FEED_ICONS.command,
  'approval-asked': FEED_ICONS.approval,
  'approval-decided': FEED_ICONS.approval,
  plan: FEED_ICONS.plan,
  turn: FEED_ICONS.turn,
  loop: FEED_ICONS.loop,
  stale: FileClock,
  fence: ShieldAlert,
  context: Gauge,
  quota: FEED_ICONS.notice,
  state: FEED_ICONS.state,
  error: FEED_ICONS.notice,
  drift: Copy,
};

type Flat = { type: 'row'; row: StreamRow<LiveEntry>; expanded: boolean } | { type: 'child'; entry: LiveEntry };

/** The chip, sessions and switch, kept per workspace; the text is not kept. */
function useStoredFilter(workspaceId: string) {
  const [picked, setPicked] = useState<Record<string, Omit<StreamFilter, 'text'>>>({});
  const value = picked[workspaceId] ?? readStreamFilter(workspaceId);
  const update = (patch: Partial<Omit<StreamFilter, 'text'>>) => {
    const next = { ...value, ...patch };
    writeStreamFilter(workspaceId, next);
    setPicked((p) => ({ ...p, [workspaceId]: next }));
  };
  return [value, update] as const;
}

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export function ActivityStream() {
  const workspaceId = useStore((s) => s.workspaceId);
  if (!workspaceId) {
    return <EmptyState icon={<ScrollText className="size-5" />} title="No workspace open" body="Open a repository to see what its agents do." action={<OpenRepositoryButton />} />;
  }
  return <StreamColumn key={workspaceId} workspaceId={workspaceId} />;
}

function StreamColumn({ workspaceId }: { workspaceId: string }) {
  const sessions = useStore((s) => s.sessions);
  const entries = useStream((s) => s.entries);
  const status = useStream((s) => s.status);
  const error = useStream((s) => s.error);
  const trimmed = useStream((s) => s.trimmed);
  const paused = useStream((s) => s.paused);
  const pausedAfter = useStream((s) => s.pausedAfter);
  const reduced = useReducedMotion();

  // Opening the column (and switching workspace, which remounts it) loads the backfill.
  useEffect(() => {
    void loadStream(workspaceId, (id) => host.call('observe.recent', { workspaceId: id }));
    return () => setPaused(false);
  }, [workspaceId]);

  const [stored, setStored] = useStoredFilter(workspaceId);
  const [text, setText] = useState('');
  const query = useDebounced(text, TEXT_DEBOUNCE_MS);
  const filter: StreamFilter = useMemo(() => liveFilter({ ...stored, text: query }, (id) => !!sessions[id]), [stored, query, sessions]);

  // While paused the list does not re-render for new lines: it shows what it held when it paused.
  const frozen = useRef<LiveEntry[]>(entries);
  if (!paused) frozen.current = entries;
  const source = paused ? frozen.current : entries;

  const visible = useMemo(() => source.filter((e) => sessions[e.sessionId]), [source, sessions]);
  const total = useMemo(() => visible.filter((e) => filter.reads || (e.kind !== 'read' && e.kind !== 'search')).length, [visible, filter.reads]);
  const shown = useMemo(() => visible.filter((e) => matches(e, filter)), [visible, filter]);
  const rows = useMemo(() => collapse(shown), [shown]);
  const [expanded, setExpanded] = useState<ReadonlySet<number>>(new Set());
  const flat = useMemo<Flat[]>(() => {
    const out: Flat[] = [];
    for (const row of rows) {
      const open = row.entries.length > 1 && expanded.has(row.first.id);
      out.push({ type: 'row', row, expanded: open });
      if (open) for (const entry of row.entries) out.push({ type: 'child', entry });
    }
    return out;
  }, [rows, expanded]);

  const parentRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: flat.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => ROW,
    overscan: 12,
    getItemKey: (i) => {
      const f = flat[i]!;
      return f.type === 'row' ? `r${f.row.first.id}` : `c${f.entry.id}`;
    },
  });

  // Follow the newest line while not paused.
  useEffect(() => {
    if (!paused && flat.length) virtualizer.scrollToIndex(flat.length - 1, { align: 'end' });
  }, [flat.length, paused, virtualizer]);

  // Rows new since the last render fade in once, only while following.
  const seenUpTo = useRef<number | null>(null);
  const newest = entries.at(-1)?.id ?? 0;
  const animateAfter = seenUpTo.current;
  useEffect(() => {
    if (status === 'ready') seenUpTo.current = newest;
  }, [newest, status]);

  // "12 new lines": counted at most every second while paused.
  const [unseen, setUnseen] = useState(0);
  useEffect(() => {
    if (!paused) {
      setUnseen(0);
      return;
    }
    const count = () => {
      const s = useStream.getState();
      const known = useStore.getState().sessions;
      setUnseen(unseenCount(s.entries, s.pausedAfter, filter, (id) => !!known[id]));
    };
    count();
    const t = setInterval(count, COUNTER_MS);
    return () => clearInterval(t);
  }, [paused, pausedAfter, filter]);

  const announcement = useAnnouncement(paused, unseen);

  const resume = () => {
    setPaused(false);
    requestAnimationFrame(() => {
      const n = virtualizer.options.count;
      if (n) virtualizer.scrollToIndex(n - 1, { align: 'end' });
    });
  };

  const toggle = (id: number) =>
    setExpanded((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const sessionList = useMemo(
    () => Object.values(sessions).map((x) => ({ ...x, title: sessionNameNow(x.id, x.title) })).sort((a, b) => a.title.localeCompare(b.title)),
    [sessions],
  );
  const filtering = filter.chip !== 'all' || filter.sessions.length > 0 || filter.text.trim() !== '';

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex shrink-0 flex-col gap-2 border-b border-line px-3 pt-3 pb-2">
        <div className="flex items-baseline justify-between gap-2">
          <h2 className="text-[13px] font-semibold text-ink">Stream</h2>
          <span className="text-[12px] tabular-nums text-ink-muted" aria-live="off">
            {countLine(shown.length, total)}
          </span>
        </div>
        <div role="group" aria-label="Show" className="flex flex-wrap gap-1">
          {STREAM_CHIPS.map((chip) => (
            <ChipButton key={chip} chip={chip} on={filter.chip === chip} onClick={() => setStored({ chip })} />
          ))}
        </div>
        <div className="flex items-center gap-2">
          <SessionMenu sessions={sessionList} picked={filter.sessions} onChange={(ids) => setStored({ sessions: ids })} />
          <label htmlFor="stream-text" className="sr-only">
            Filter text
          </label>
          <input
            id="stream-text"
            type="search"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Filter text"
            className="min-h-8 min-w-0 flex-1 rounded-[var(--radius)] border border-line bg-surface-sunken px-2 text-[12px] text-ink placeholder:text-ink-muted focus-visible:border-accent focus-visible:outline-none"
          />
        </div>
        <div className="flex items-center gap-2 text-[12px] text-ink-muted">
          <button
            type="button"
            role="switch"
            aria-checked={filter.reads}
            aria-labelledby="stream-reads"
            onClick={() => setStored({ reads: !filter.reads })}
            className={cx('relative h-5 w-9 shrink-0 rounded-full border transition-colors duration-150', filter.reads ? 'border-accent bg-accent' : 'border-line-strong bg-surface-sunken')}
          >
            <span aria-hidden="true" className={cx('absolute top-0.5 size-3.5 rounded-full bg-ink transition-[left] duration-150 motion-reduce:transition-none', filter.reads ? 'left-[18px]' : 'left-0.5')} />
          </button>
          <span id="stream-reads">Reads and searches</span>
          <span className="ml-auto">{filter.reads ? 'Shown' : 'Hidden'}</span>
        </div>
      </header>

      <div className="relative flex min-h-0 flex-1 flex-col">
        {status === 'error' ? (
          <p role="alert" className="m-3 rounded-[var(--radius)] border border-danger-line bg-danger-tint px-3 py-2 text-[12px] text-danger">
            Could not load earlier activity: {error}
          </p>
        ) : null}
        {!flat.length ? (
          <div className="flex-1 overflow-auto">
            {status === 'loading' || status === 'idle' ? (
              <p className="m-3 text-[12px] text-ink-muted" role="status">
                Loading what the agents did…
              </p>
            ) : (
              <EmptyState
                icon={<ScrollText className="size-5" />}
                title={filtering || visible.length ? 'No lines match' : 'Nothing has happened yet'}
                body={filtering || visible.length ? 'Change the filters to see more.' : 'What every agent does appears here as it happens.'}
              />
            )}
          </div>
        ) : (
          <div
            ref={parentRef}
            className="min-h-0 flex-1 overflow-auto"
            onScroll={(e) => {
              const el = e.currentTarget;
              const away = el.scrollHeight - el.scrollTop - el.clientHeight;
              if (away > PAUSE_PX) setPaused(true);
              else if (away < 4) setPaused(false);
            }}
          >
            {trimmed ? <p className="px-3 pt-2 text-[12px] text-ink-muted">Earlier activity is in each session.</p> : null}
            <div role="list" aria-label="What every agent did" style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
              {virtualizer.getVirtualItems().map((v) => {
                const f = flat[v.index]!;
                const fresh = !paused && animateAfter !== null && (f.type === 'row' ? f.row.first.id : f.entry.id) > animateAfter;
                return (
                  <div
                    key={v.key}
                    role="listitem"
                    aria-setsize={flat.length}
                    aria-posinset={v.index + 1}
                    className={cx('absolute left-0 w-full', fresh && !reduced && 'ade-item-in')}
                    style={{ height: ROW, transform: `translateY(${v.start}px)` }}
                  >
                    {f.type === 'row' ? (
                      <StreamLine row={f.row} expanded={f.expanded} onToggle={toggle} title={sessionNameNow(f.row.first.sessionId, sessions[f.row.first.sessionId]?.title ?? 'Session')} agent={AGENT_LABELS[sessions[f.row.first.sessionId]?.agentId ?? 'fake']} />
                    ) : (
                      <ChildLine entry={f.entry} />
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
        <AnimatePresence>
          {paused ? (
            <motion.div
              key="resume"
              className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center"
              initial={reduced ? false : { opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={reduced ? { opacity: 1 } : { opacity: 0 }}
              transition={reduced ? { duration: 0 } : transition.fast}
            >
              <Button size="dense" variant="secondary" className="pointer-events-auto shadow-[var(--shadow-pop)]" onClick={resume}>
                {unseen ? `${newLines(unseen)} · Resume` : 'Resume following'}
              </Button>
            </motion.div>
          ) : null}
        </AnimatePresence>
        <span className="sr-only" aria-live="polite" aria-atomic="true">
          {announcement}
        </span>
      </div>
    </div>
  );
}

/**
 * What the polite live region says, at most every 5 s: while paused, how many lines are new; while following,
 * the newest line that needs the user. The list itself is not live, so screen readers are never flooded.
 */
function useAnnouncement(paused: boolean, unseen: number): string {
  const [said, setSaid] = useState('');
  const lastNeed = useRef(useStream.getState().entries.at(-1)?.id ?? 0);
  const latest = useRef({ paused, unseen });
  latest.current = { paused, unseen };
  useEffect(() => {
    const t = setInterval(() => {
      const { paused: p, unseen: n } = latest.current;
      if (p) {
        setSaid(n ? newLines(n) : '');
        return;
      }
      const s = useStream.getState();
      const sessions = useStore.getState().sessions;
      let need: LiveEntry | null = null;
      for (let i = s.entries.length - 1; i >= 0 && s.entries[i]!.id > lastNeed.current; i--) {
        const e = s.entries[i]!;
        if (e.needsYou && sessions[e.sessionId]) {
          need = e;
          break;
        }
      }
      lastNeed.current = s.entries.at(-1)?.id ?? lastNeed.current;
      if (need) setSaid(`${sessionNameNow(need.sessionId, sessions[need.sessionId]?.title ?? 'A session')}: ${need.text}`);
    }, ANNOUNCE_MS);
    return () => clearInterval(t);
  }, []);
  return said;
}

function ChipButton({ chip, on, onClick }: { chip: StreamChip; on: boolean; onClick(): void }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={cx(
        'min-h-7 rounded-[var(--radius-small)] border px-2 text-[12px] transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent',
        on ? 'border-accent bg-accent-tint text-ink' : 'border-line text-ink-muted hover:border-line-strong hover:text-ink',
      )}
    >
      {CHIP_LABELS[chip]}
    </button>
  );
}

const menuItem = 'flex min-h-8 cursor-pointer items-center gap-2 rounded-[var(--radius-small)] px-2 text-[12px] outline-none data-[highlighted]:bg-accent-tint';

function SessionMenu({ sessions, picked, onChange }: { sessions: { id: string; title: string; agentId: keyof typeof AGENT_LABELS }[]; picked: readonly string[]; onChange(ids: string[]): void }) {
  const known = picked.filter((id) => sessions.some((s) => s.id === id));
  const label = known.length === 0 ? 'Sessions: all' : known.length === 1 ? `Sessions: ${sessions.find((s) => s.id === known[0])?.title ?? '1'}` : `Sessions: ${known.length}`;
  return (
    <Menu.Root>
      <Menu.Trigger asChild>
        <button
          type="button"
          className="inline-flex min-h-8 max-w-[150px] shrink-0 items-center gap-1 rounded-[var(--radius)] border border-line px-2 text-[12px] text-ink-muted hover:border-line-strong hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
        >
          <span className="truncate">{label}</span>
          <ChevronDown className="size-3.5 shrink-0" aria-hidden="true" />
        </button>
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content sideOffset={6} align="start" className="z-50 max-h-80 min-w-56 overflow-auto rounded-[var(--radius)] ade-pop border border-line bg-[var(--surface-glass)] p-1 shadow-[var(--shadow-pop)] backdrop-blur-xl">
          <Menu.CheckboxItem className={menuItem} checked={known.length === 0} onCheckedChange={() => onChange([])}>
            <span aria-hidden="true" className="flex size-4 items-center justify-center text-accent">
              {known.length === 0 ? <Check className="size-4" /> : null}
            </span>
            All sessions
          </Menu.CheckboxItem>
          <Menu.Separator className="my-1 h-px bg-line" />
          {sessions.map((s) => {
            const on = known.includes(s.id);
            return (
              <Menu.CheckboxItem
                key={s.id}
                className={menuItem}
                checked={on}
                onSelect={(e) => e.preventDefault()}
                onCheckedChange={(v) => onChange(v ? [...known, s.id] : known.filter((id) => id !== s.id))}
              >
                <span aria-hidden="true" className="flex size-4 items-center justify-center text-accent">
                  {on ? <Check className="size-4" /> : null}
                </span>
                <span className="truncate">{s.title}</span>
                <span className="ml-auto text-ink-muted">{AGENT_LABELS[s.agentId]}</span>
              </Menu.CheckboxItem>
            );
          })}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}

/** Selects the session, switches to Sessions and scrolls its timeline to the line's item (or opens it at its end). */
async function openAt(entry: LiveEntry) {
  const s = useStore.getState();
  s.selectSession(entry.sessionId);
  await s.loadSession(entry.sessionId).catch(() => undefined);
  useStore.getState().set({ tab: 'sessions', timelineFocus: entry.itemKey ? { sessionId: entry.sessionId, key: entry.itemKey, seq: Date.now() } : null });
}


const StreamLine = memo(function StreamLine({
  row,
  expanded,
  onToggle,
  title,
  agent,
}: {
  row: StreamRow<LiveEntry>;
  expanded: boolean;
  onToggle(id: number): void;
  title: string;
  agent: string;
}) {
  const e = row.first;
  const Icon = row.failed ? CircleAlert : KIND_ICONS[e.kind];
  const group = row.entries.length > 1;
  const full = `${row.text}${row.needsYou && !row.text.includes('Needs you') ? ' · Needs you' : ''}`;
  return (
    <div className={cx('flex h-full items-center gap-1.5 border-l-2 pr-2 pl-2 text-[12px]', row.needsYou ? 'border-attention-line bg-attention-tint/40' : 'border-transparent')}>
      <time dateTime={e.at} className="w-[52px] shrink-0 tabular-nums text-ink-muted">
        {clockOf(e.at)}
      </time>
      <Tooltip label={`${title} · ${agent}`}><button
        type="button"
        {...peekTarget(e.sessionId)}
        onClick={(ev) => openPeek(e.sessionId, ev.currentTarget)}
        aria-label={`Peek at ${title}, ${agent}`}
        className="inline-flex max-w-[112px] shrink-0 items-center gap-1 rounded-[var(--radius-small)] px-0.5 text-left text-[11px] leading-5 text-ink-muted hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
      >
        {/* PL-11: the session's mark (shape and monogram), then its name. */}
        <SessionMarkOf sessionId={e.sessionId} />
        <span className="min-w-0 truncate">{title}</span>
      </button></Tooltip>
      {group ? (
        <button
          type="button"
          aria-expanded={expanded}
          aria-label={expanded ? `Hide the ${row.entries.length} lines` : `Show the ${row.entries.length} lines`}
          onClick={() => onToggle(e.id)}
          className="flex size-5 shrink-0 items-center justify-center rounded-[var(--radius-small)] text-ink-muted hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
        >
          {expanded ? <ChevronDown className="size-3.5" aria-hidden="true" /> : <ChevronRight className="size-3.5" aria-hidden="true" />}
        </button>
      ) : null}
      <Tooltip label={full}><button
        type="button"
        onClick={() => void openAt(e)}
        className={cx(
          'flex min-w-0 flex-1 items-center gap-1.5 rounded-[var(--radius-small)] px-1 text-left leading-6 hover:bg-surface-raised focus-visible:outline-2 focus-visible:outline-accent',
          row.failed ? 'font-medium text-ink' : row.needsYou ? 'text-attention' : 'text-ink-muted',
        )}
      >
        <Icon className="size-3.5 shrink-0" aria-hidden="true" />
        <span className="truncate">{full}</span>
      </button></Tooltip>
    </div>
  );
});

const ChildLine = memo(function ChildLine({ entry }: { entry: LiveEntry }) {
  const Icon = entry.failed ? CircleAlert : KIND_ICONS[entry.kind];
  return (
    <div className="flex h-full items-center gap-1.5 pr-2 pl-[70px] text-[12px]">
      <time dateTime={entry.at} className="w-[52px] shrink-0 tabular-nums text-ink-muted">
        {clockOf(entry.at)}
      </time>
      <Tooltip label={entry.path ?? entry.text}><button
        type="button"
        onClick={() => void openAt(entry)}
        className="flex min-w-0 flex-1 items-center gap-1.5 rounded-[var(--radius-small)] px-1 text-left leading-6 text-ink-muted hover:bg-surface-raised focus-visible:outline-2 focus-visible:outline-accent"
      >
        <Icon className="size-3.5 shrink-0" aria-hidden="true" />
        <span className="truncate">{entry.text}</span>
      </button></Tooltip>
    </div>
  );
});
