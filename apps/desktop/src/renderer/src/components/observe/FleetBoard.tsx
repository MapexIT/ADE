import { Button, cx, EmptyState } from '@ade/ui';
import type { AgentId, Session } from '@ade/contracts';
import {
  buildLane,
  fleetSummary,
  laneSessions,
  lastHeardText,
  sharedFiles,
  sortLanes,
  STATE_LABELS,
  touchWords,
  type ActivityPhase,
  type Lane,
} from '@ade/session-core';
import { useVirtualizer } from '@tanstack/react-virtual';
import { ChartGantt, Plus } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { agentLabel } from '../../lib/format.ts';
import {
  axisTicks,
  FLEET_WINDOWS,
  fleetTableKey,
  fleetWindowKey,
  holdGroups,
  MARK_WORDS,
  parseFleetTable,
  parseFleetWindow,
  serialiseFleetTable,
  stateWords,
  windowMs as msOf,
  type FleetWindow,
  type HeldGroup,
} from '../../lib/fleet.ts';
import { observeStorage } from '../../lib/observe-view.ts';
import { peek, peekTarget } from '../../lib/peek.ts';
import { reasoningLine, useTick } from '../../lib/teams.ts';
import { useStore } from '../../lib/store.ts';
import { LABEL_WIDTH, LANE_HEIGHT, LaneButton, LaneRow, MARK_ICON, type LaneActions } from './Lane.tsx';
import { PHASE_STYLE } from './visuals.tsx';

/**
 * WA-15 Fleet board: Observe's default view. One lane per agent session on one shared time axis, the state of each
 * in words, who waits for you first, a summary line, the files more than one agent touched, and a table with the
 * same lanes as text. Reads `sessions`, `activity`, `views` and `inbox` from the store like the rest of Observe;
 * adds no host code and no per-event work: lanes are rebuilt on a 1 s tick, and at once when a lane's phase, state or
 * open requests change (a short signature string, so streamed chunks do not re-render the board).
 */

const ROW = LANE_HEIGHT + 6;
const SHARED_SHOWN = 5;
const LEGEND_PHASES: ActivityPhase[] = ['starting', 'working', 'thinking', 'writing', 'tool', 'command', 'waiting'];

/** The window and the table toggle, kept per workspace; a choice made in this window wins over storage. */
function useBoardChoices(ws: string) {
  const [picked, setPicked] = useState<Record<string, { win?: FleetWindow; table?: boolean }>>({});
  const win = picked[ws]?.win ?? parseFleetWindow(observeStorage.read(fleetWindowKey(ws)));
  const table = picked[ws]?.table ?? parseFleetTable(observeStorage.read(fleetTableKey(ws)));
  return {
    win,
    table,
    setWin: (w: FleetWindow) => {
      observeStorage.write(fleetWindowKey(ws), w);
      setPicked((p) => ({ ...p, [ws]: { ...p[ws], win: w } }));
    },
    setTable: (t: boolean) => {
      observeStorage.write(fleetTableKey(ws), serialiseFleetTable(t));
      setPicked((p) => ({ ...p, [ws]: { ...p[ws], table: t } }));
    },
  };
}

/** A value that changes at most every `ms` (the latest one shows once the wait is over). */
function useThrottled<T>(value: T, ms: number): T {
  const [shown, setShown] = useState(value);
  const last = useRef(0);
  useEffect(() => {
    if (Object.is(value, shown)) return;
    const wait = last.current + ms - Date.now();
    const apply = () => {
      last.current = Date.now();
      setShown(value);
    };
    if (wait <= 0) return apply();
    const t = setTimeout(apply, wait);
    return () => clearTimeout(t);
  }, [value, shown, ms]);
  return shown;
}

/** Changes only when something a lane's group or status depends on changes, not with every streamed chunk. */
function useSignature(workspaceId: string | null): string {
  return useStore((s) => {
    let sig = '';
    for (const x of Object.values(s.sessions)) {
      if (x.workspaceId !== workspaceId) continue;
      const a = s.activity[x.id];
      const v = s.views[x.id];
      sig += `${x.id}:${x.state}:${a?.phase ?? '-'}:${a?.now ?? ''}:${a?.loop ? 1 : 0}:${v?.pendingPermissions.length ?? 0}:${v?.quota.reached ? 1 : 0}:${a?.marks.length ?? 0}|`;
    }
    return sig;
  });
}

export function FleetBoard() {
  const workspaceId = useStore((s) => s.workspaceId);
  const ws = workspaceId ?? '';
  const sessions = useStore((s) => s.sessions);
  const inbox = useStore((s) => s.inbox);
  const signature = useSignature(workspaceId);
  const tick = useTick(1000);
  const { win, table, setWin, setTable } = useBoardChoices(ws);
  const span = msOf(win);
  const held = useRef<Record<string, HeldGroup>>({});
  const shownOrder = useRef<string[]>([]);
  const [openFile, setOpenFile] = useState<string | null>(null);

  // HI-16: bench attempts are not counted on the Fleet board.
  const mine = useMemo(() => Object.values(sessions).filter((s) => s.workspaceId === workspaceId && !s.benchRunId), [sessions, workspaceId]);

  // Lanes, rebuilt on the tick or when a signature field changes. `now` is the tick, so every lane shares one axis.
  const board = useMemo(() => {
    const st = useStore.getState();
    const now = Date.now();
    const { shown, total } = laneSessions(mine, (id) => st.activity[id]?.lastEventAt, now, span);
    const lanes = shown.map((session) =>
      buildLane({ session, activity: st.activity[session.id], view: st.views[session.id], inbox, now, windowMs: span, reasoning: reasoningLine(st.views[session.id]) }),
    );
    held.current = holdGroups(held.current, lanes, now);
    // Sort from the order on screen, so lanes that compare equal (busy right now) keep their places.
    const place = new Map(shownOrder.current.map((id, i) => [id, i]));
    const byId = new Map(lanes.map((l) => [l.sessionId, l]));
    const keys = lanes
      .map((l) => ({ id: l.sessionId, group: held.current[l.sessionId]!.group, since: l.since, lastHeardAt: l.lastHeardAt }))
      .sort((x, y) => (place.get(x.id) ?? Number.MAX_SAFE_INTEGER) - (place.get(y.id) ?? Number.MAX_SAFE_INTEGER));
    const order = sortLanes(keys).map((x) => byId.get(x.id)!);
    shownOrder.current = order.map((l) => l.sessionId);
    return { now, lanes: order, total };
    // `signature` is a trigger: it changes when a lane's phase, state or requests change between ticks.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick, signature, mine, inbox, span]);

  // Load the events of lanes not opened yet (Observe loads its own 24; the board may show others heard from lately).
  const requested = useRef(new Set<string>());
  useEffect(() => {
    const st = useStore.getState();
    for (const s of mine) {
      if (st.views[s.id] || requested.current.has(s.id)) continue;
      requested.current.add(s.id);
      void st.loadSession(s.id);
    }
  }, [mine]);

  const shareTick = Math.floor(board.now / 5000);
  const shared = useMemo(() => {
    const st = useStore.getState();
    return sharedFiles(mine.map((session) => ({ session, activity: st.activity[session.id] })));
    // Recomputed on a 5 s tick over the live sessions only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shareTick, mine]);

  const summary = useThrottled(fleetSummary(board.lanes, span, board.now), 5000);
  const titles = useMemo(() => new Map(mine.map((s) => [s.id, s.title])), [mine]);

  const actions = useMemo<LaneActions>(
    () => ({
      onPeek: (sessionId) => peek({ type: 'open', sessionId }),
      onOpen: (sessionId) => {
        useStore.getState().selectSession(sessionId);
        useStore.getState().set({ tab: 'sessions' });
      },
    }),
    [],
  );

  if (!mine.length) {
    return (
      <EmptyState
        icon={<ChartGantt className="size-5" />}
        title="No agents to observe yet"
        body="Start a session and watch it here: one lane per agent on a shared time axis, and who waits for you."
        action={
          <Button icon={<Plus className="size-4" aria-hidden="true" />} variant="primary" onClick={() => useStore.getState().set({ newSession: {} })}>
            New session
          </Button>
        }
      />
    );
  }

  const from = board.now - span;
  const file = shared.find((f) => f.path === openFile) ?? null;

  return (
    <section aria-label="Fleet board" className="flex min-h-0 flex-1 flex-col gap-2 pt-2">
      <p className="m-0 shrink-0 text-[13px] text-ink" aria-live="polite">
        {summary}
      </p>
      {board.total > board.lanes.length ? (
        <p className="m-0 shrink-0 text-[12px] text-ink-muted">
          Showing {board.lanes.length} of {board.total} sessions
        </p>
      ) : null}
      {shared.length ? (
        <div className="flex shrink-0 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-x-1 gap-y-1 text-[12px]">
            <span className="text-ink-muted">Touched by more than one agent:</span>
            {shared.slice(0, SHARED_SHOWN).map((f, i) => (
              <span key={f.path} className="flex items-center gap-1">
                {i ? <span aria-hidden="true" className="text-ink-muted">·</span> : null}
                <button
                  type="button"
                  aria-expanded={openFile === f.path}
                  onClick={() => setOpenFile(openFile === f.path ? null : f.path)}
                  className={cx('rounded-[var(--radius-small)] px-1 font-mono text-[12px] hover:bg-surface-raised', openFile === f.path ? 'bg-accent-tint text-ink' : 'text-ink')}
                  title={f.path}
                >
                  {f.path.split('/').pop()} ({f.sessions.length})
                </button>
              </span>
            ))}
          </div>
          {file ? (
            <ul aria-label={`Sessions that touched ${file.path}`} className="m-0 flex list-none flex-col gap-0.5 rounded-[var(--radius)] border border-line bg-surface-sunken p-2 text-[12px]">
              {file.sessions.map((x) => (
                <li key={x.id} className="flex gap-2">
                  <button type="button" {...peekTarget(x.id)} onClick={() => actions.onPeek(x.id)} className="min-w-0 truncate font-semibold text-ink hover:underline">
                    {titles.get(x.id) ?? x.id}
                  </button>
                  <span className="text-ink-muted">{touchWords(x)}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <div role="group" aria-label="Time window" className="flex gap-1">
          {FLEET_WINDOWS.map((w) => (
            <button
              key={w.value}
              type="button"
              aria-pressed={win === w.value}
              onClick={() => setWin(w.value)}
              className={cx(
                'h-7 rounded-[var(--radius-small)] border px-2.5 text-[12px] transition-colors duration-[var(--motion)] ease-[var(--ease)]',
                win === w.value ? 'border-accent bg-accent-tint font-semibold text-ink' : 'border-line text-ink-muted hover:border-line-strong hover:text-ink',
              )}
            >
              {w.label}
            </button>
          ))}
        </div>
        <span className="flex-1" />
        <button
          type="button"
          onClick={() => setTable(!table)}
          className="h-7 rounded-[var(--radius-small)] border border-line px-2.5 text-[12px] text-ink transition-colors duration-[var(--motion)] ease-[var(--ease)] hover:border-line-strong hover:bg-surface-raised"
        >
          {table ? 'Show as board' : 'Show as table'}
        </button>
      </div>

      {board.lanes.length ? (
        table ? (
          <LaneTable lanes={board.lanes} now={board.now} actions={actions} />
        ) : (
          <>
            <Axis now={board.now} span={span} />
            <LaneList lanes={board.lanes} from={from} span={span} now={board.now} actions={actions} />
            <Legend />
          </>
        )
      ) : (
        <EmptyState
          icon={<ChartGantt className="size-5" />}
          title={`No agent was active in the ${FLEET_WINDOWS.find((w) => w.value === win)!.label.toLowerCase()}`}
          body="Sessions appear here while they work, wait or queue, and for as long as their last step falls inside the window. Choose a longer window to see older ones."
        />
      )}
    </section>
  );
}

/** The shared row of time labels, lined up with the tracks, and "now" at the right edge. */
function Axis({ now, span }: { now: number; span: number }) {
  const ticks = axisTicks(now, span);
  return (
    <div aria-label="Time axis" role="group" className="flex h-4 shrink-0 items-end gap-2 px-2 text-[11px] text-ink-muted tabular-nums">
      <span className="shrink-0" style={{ width: LABEL_WIDTH - 8 }} />
      <div className="relative h-4 min-w-0 flex-1">
        {ticks.map((t) => (
          <span key={t.at} className="absolute top-0 -translate-x-1/2" style={{ left: `${t.x * 100}%` }}>
            {t.label}
          </span>
        ))}
        <span className="absolute top-0 right-0 font-semibold text-accent-soft">now</span>
      </div>
    </div>
  );
}

/** The lanes, virtualised; rows keep their element when the order changes, so they glide to their new place. */
function LaneList({ lanes, from, span, now, actions }: { lanes: Lane[]; from: number; span: number; now: number; actions: LaneActions }) {
  const scroller = useRef<HTMLDivElement>(null);
  const getKey = useCallback((i: number) => lanes[i]?.sessionId ?? i, [lanes]);
  const virtual = useVirtualizer({ count: lanes.length, getScrollElement: () => scroller.current, estimateSize: () => ROW, overscan: 4, getItemKey: getKey });
  return (
    <div ref={scroller} className="min-h-0 flex-1 overflow-auto pt-2">
      <div role="list" aria-label="Agents" className="relative w-full" style={{ height: virtual.getTotalSize() }}>
        {virtual.getVirtualItems().map((v) => {
          const lane = lanes[v.index]!;
          return (
            <div key={v.key} role="listitem" className="ade-lane-row absolute inset-x-0 top-0" style={{ transform: `translateY(${v.start}px)`, height: LANE_HEIGHT }}>
              <LaneRow lane={lane} from={from} windowMs={span} now={now} actions={actions} />
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** What the shades and marks mean, in words (the same markup as the Agents view's "Time per phase"). */
function Legend() {
  return (
    <ul aria-label="Legend" className="m-0 flex shrink-0 list-none flex-wrap gap-x-4 gap-y-1 p-0 pt-1 text-[12px] text-ink-muted">
      {LEGEND_PHASES.map((p) => {
        const style = PHASE_STYLE[p];
        return (
          <li key={p} className="flex items-center gap-1.5">
            <span className={cx('inline-block size-2.5 rounded-[2px]', style.striped && 'ade-stripes')} style={{ backgroundColor: style.color }} aria-hidden="true" />
            {style.label}
          </li>
        );
      })}
      {(Object.keys(MARK_WORDS) as (keyof typeof MARK_WORDS)[]).map((k) => {
        const Icon = MARK_ICON[k];
        return (
          <li key={k} className="flex items-center gap-1.5">
            <span className="ade-lane-mark flex size-3 items-center justify-center rounded-full" aria-hidden="true">
              <Icon className="size-2" strokeWidth={3} />
            </span>
            {MARK_WORDS[k]}
          </li>
        );
      })}
    </ul>
  );
}

/** WA-15 criterion 9: the same lanes as text. */
function LaneTable({ lanes, now, actions }: { lanes: Lane[]; now: number; actions: LaneActions }) {
  const stateLabel = (s: Session['state']) => STATE_LABELS[s];
  return (
    <div className="min-h-0 flex-1 overflow-auto rounded-[var(--radius-card)] border border-line">
      <table className="w-full border-collapse text-left text-[12px]">
        <caption className="sr-only">Agents on the board, in board order</caption>
        <thead className="sticky top-0 bg-surface text-ink-muted">
          <tr>
            {['Session', 'Agent', 'State', 'Doing now', 'For', 'Turn', 'Plan', 'Context', 'Last heard from', 'Actions'].map((h) => (
              <th key={h} scope="col" className="border-b border-line px-2 py-1.5 font-semibold whitespace-nowrap">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {lanes.map((l) => (
            <tr key={l.sessionId} className={cx('border-b border-line', l.group === 'waiting' && 'bg-attention-tint')}>
              <th scope="row" className="max-w-56 truncate px-2 py-1.5 font-semibold text-ink" {...peekTarget(l.sessionId)}>
                {l.title}
              </th>
              <td className="px-2 py-1.5 whitespace-nowrap">{agentLabel(l.agentId as AgentId) ?? l.agentId}</td>
              <td className={cx('px-2 py-1.5 whitespace-nowrap', l.group === 'waiting' && 'font-semibold')}>{stateWords(l, stateLabel)}</td>
              <td className="max-w-72 truncate px-2 py-1.5" title={l.doing}>
                {l.doing}
              </td>
              <td className="px-2 py-1.5 whitespace-nowrap tabular-nums">{l.when ?? ''}</td>
              <td className="px-2 py-1.5 whitespace-nowrap">{l.turn}</td>
              <td className="px-2 py-1.5 whitespace-nowrap">{l.plan}</td>
              <td className="px-2 py-1.5 whitespace-nowrap">{l.context}</td>
              <td className="px-2 py-1.5 whitespace-nowrap">{lastHeardText(l, now)}</td>
              <td className="px-2 py-1.5">
                <span className="flex gap-1">
                  {l.group === 'waiting' ? (
                    <LaneButton strong onClick={() => actions.onPeek(l.sessionId)} label={`Answer ${l.title}`}>
                      Answer
                    </LaneButton>
                  ) : null}
                  <LaneButton onClick={() => actions.onPeek(l.sessionId)} label={`Peek at ${l.title}`}>
                    Peek
                  </LaneButton>
                  <LaneButton onClick={() => actions.onOpen(l.sessionId)} label={`Open ${l.title}`}>
                    Open
                  </LaneButton>
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
