import { ClearHistoryButton, DeleteEntryButton } from './ClearHistoryButton.tsx';
import { CatchUpButton, NewsDot, useNewsIds } from './CatchUp.tsx';
import { Columns2, BellRing, ChevronRight, History, MessagesSquare, Plus, Search } from 'lucide-react';
import { useSessionList } from '../lib/session-lists.ts';
import { otherTabSessions, useSessionTabs } from '../lib/session-tabs.ts';
import { useShallow } from 'zustand/react/shallow';
import { Button, cx, EmptyState, SectionLabel } from '@ade/ui';
import type { Session } from '@ade/contracts';
import { groupOf, isTerminal, resumesText, STATE_LABELS, type SessionGroup } from '@ade/session-core';
import { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { layoutTransition, listItem } from '../lib/motion.ts';
import { host } from '../lib/bridge.ts';
import { agentLabel } from '../lib/format.ts';
import { shortcut } from '../lib/shortcuts.ts';
import { peekTarget } from '../lib/peek.ts';
import { attempt, useStore } from '../lib/store.ts';
import { Tooltip } from './Tooltip.tsx';
import { SessionLabel } from './SessionMark.tsx';
import { RenameButton, RenameField } from './session/RenameField.tsx';
import { useSessionRemote } from './remote/RemoteMarker.tsx';
import { useRename } from '../lib/rename-session.ts';
import { CloseSessionButton } from './session/CloseSessionButton.tsx';
import { useSessionIdentities } from '../lib/session-identity.ts';
import { useTerminals } from '../lib/terminals.ts';
import { useNearlyFull } from '../lib/context.ts';
import { useArmedResumes, useNow } from '../lib/quota.ts';
import { BulkRunCards, useBulkProgress } from './BulkStart.tsx';
import { useBulk } from '../lib/bulk.ts';
import { SessionMinds, useMindsShown } from './ambient/SessionMinds.tsx';
import type { BulkRun } from '@ade/contracts';
import { ReviewBudgetCard } from './ReviewBudget.tsx'; // PL-21
import { useBudgetStore } from '../lib/review-budget.ts'; // PL-21

/** HI-16: bench attempts are left out of the normal groups and sit under Bench. */
type ListGroup = SessionGroup | 'loops' | 'bench'; // PL-22: the sessions of a loop that has not ended sit under Loops
const GROUPS: { id: ListGroup; label: string }[] = [
  { id: 'needs-you', label: 'Needs you' },
  { id: 'working', label: 'Working' },
  { id: 'ready', label: 'Ready for review' },
  { id: 'done', label: 'Done' },
  { id: 'loops', label: 'Loops' },
  { id: 'bench', label: 'Bench' },
];

/** PL-01: every session grouped by what it needs from the user; updates live. */
export function SessionsList() {
  const sessions = useStore((s) => s.sessions);
  // PL-14: with several lists open, each marks its own session; choosing makes this one current.
  const list = useSessionList();
  // PL-14: what the session tabs other than the current one show.
  const shownIn = useStore((s) => s.workspaceId);
  const otherTabs = useSessionTabs(useShallow((t) => otherTabSessions(t, shownIn)));
  const inbox = useStore((s) => s.inbox);
  const set = useStore((s) => s.set);
  const waitingTerminals = useTerminals(
    useShallow((t) => Object.values(t.terminals).filter((x) => x.agentState === 'waiting' || t.attention[x.id])),
  );
  const attention = useTerminals((t) => t.attention);
  const [showDone, setShowDone] = useState(false);
  const [showBench, setShowBench] = useState(false);
  const [showLoops, setShowLoops] = useState(false);
  const workspaceId = useStore((s) => s.workspaceId);
  // WA-13: sessions whose agent context is nearly full.
  const nearlyFull = useNearlyFull(workspaceId);
  // SR-11: sessions waiting for a usage limit with a resume armed.
  const armed = useArmedResumes();
  const now = useNow();
  // PL-07: sessions that moved since the user last had them on screen.
  const news = useNewsIds();
  const names = useSessionIdentities();
  const renaming = useRename((r) => (r.at?.place === 'list' && (r.at.list ?? list.id) === list.id ? r.at.sessionId : null));
  /** HI-13: deletes ended sessions (one, or every one shown under Done: a filtered list or Bench hides others) with their stored history. */
  const deleteEnded = async (sessionIds: string[], all = false) => {
    if (!workspaceId) return;
    let deleted = 0;
    // The host takes 500 at a time.
    for (let i = 0; i < sessionIds.length; i += 500) {
      const res = await attempt(() => host.call('sessions.deleteEnded', { workspaceId, sessionIds: sessionIds.slice(i, i + 500) }));
      if (!res) break;
      useStore.getState().removeSessions(res.deleted);
      deleted += res.deleted.length;
    }
    if (all) useStore.getState().toast(deleted === 1 ? 'Deleted 1 session.' : `Deleted ${deleted} sessions.`);
  };
  // PL-04: refreshed whenever a session's state changes (overlaps are computed after each turn).
  const [overlaps, setOverlaps] = useState<{ sessionId: string; otherSessionId: string; files: string[] }[]>(
    [],
  );
  const stateKey = Object.values(sessions)
    .map((s) => `${s.id}:${s.state}`)
    .join('|');
  useEffect(() => {
    if (!workspaceId) return;
    void host
      .call('sessions.overlaps', { workspaceId })
      .then(setOverlaps)
      .catch(() => undefined);
  }, [workspaceId, stateKey]);
  const overlapOf = (id: string) => {
    const hits = overlaps.filter((o) => o.sessionId === id || o.otherSessionId === id);
    return hits.length ? [...new Set(hits.flatMap((o) => o.files))] : null;
  };

  // CO-15: "Only these sessions" on a bulk start card narrows the list to that run's sessions.
  const bulkFilter = useStore((s) => s.bulkFilter[list.id] ?? null);
  const setFilter = (runId: string | null) => {
    const { [list.id]: _before, ...others } = useStore.getState().bulkFilter;
    set({ bulkFilter: runId ? { ...others, [list.id]: runId } : others });
  };
  const filterRun = useBulk((b) => (bulkFilter ? (b.runs[bulkFilter] ?? null) : null));
  const [onlyIds, setOnlyIds] = useState<Set<string> | null>(null);

  const grouped = useMemo(() => {
    const out: Record<ListGroup, Session[]> = { 'needs-you': [], working: [], ready: [], done: [], loops: [], bench: [] };
    for (const s of Object.values(sessions).sort((a, b) => b.createdAt.localeCompare(a.createdAt))) {
      if (onlyIds && !onlyIds.has(s.id)) continue;
      if (s.benchRunId) {
        out.bench.push(s);
        continue;
      }
      // One that waits for an answer stays under Needs you.
      if (s.loopRunId && !['done', 'needs-you'].includes(groupOf(s.state))) {
        out.loops.push(s);
        continue;
      }
      const terminalWaiting = waitingTerminals.some((t) => t.sessionId === s.id);
      // SR-11: a session stopped on a usage limit needs the user until a resume is armed; with one armed it waits
      // under Working, not Ready for review.
      const stopped = !isTerminal(s.state) && inbox.some((i) => i.kind === 'quota' && i.sessionId === s.id);
      const waiting = !isTerminal(s.state) && armed.has(s.id);
      out[(terminalWaiting || stopped) && groupOf(s.state) !== 'done' ? 'needs-you' : waiting ? 'working' : groupOf(s.state)].push(s);
    }
    return out;
  }, [sessions, waitingTerminals, inbox, armed, onlyIds]);

  const mindsShown = useMindsShown();
  // PL-21: sessions the review budget holds say so instead of "Queued".
  const budgetHeld = useBudgetStore((b) => (workspaceId ? b.views[workspaceId]?.held : undefined));
  const detail = (s: Session) => {
    // WA-10: a loop warning is shown only when nothing else needs the user; the session stays under Working.
    const pending = inbox
      .filter((i) => i.sessionId === s.id)
      .sort((a, b) => Number(a.kind === 'loop') - Number(b.kind === 'loop'));
    if (pending[0]?.kind === 'loop') return { text: 'May be looping', attention: true };
    if (pending[0])
      return {
        text:
          pending[0].kind === 'question'
            ? 'Has a question'
            : pending[0].kind === 'permission'
              ? 'Asks for approval'
              : pending[0].title,
        attention: true,
      };
    // SM-19: a fired watch reads as its reason ("Failed · exit 1").
    const watched = waitingTerminals.find((t) => t.sessionId === s.id && attention[t.id]);
    if (watched) return { text: `Terminal: ${attention[watched.id]!.text}`, attention: true };
    if (waitingTerminals.some((t) => t.sessionId === s.id))
      return { text: 'Agent terminal is waiting', attention: true };
    if (s.state === 'queued' && budgetHeld?.includes(s.id)) return { text: 'Held · review budget', attention: false };
    // SR-11: the armed resume's time.
    const resumeAt = armed.get(s.id);
    if (resumeAt && !isTerminal(s.state)) return { text: `Waiting for a usage limit · ${resumesText(resumeAt, now).toLowerCase()}`, attention: true };
    // WA-13: the same words as the context chip; the session stays in its group and no inbox entry is made.
    const fill = nearlyFull.get(s.id);
    if (fill !== undefined) return { text: `Context ${fill}% · nearly full`, attention: true };
    return { text: STATE_LABELS[s.state], attention: false };
  };

  return (
    <div className="flex h-full flex-col">
    <motion.aside layoutScroll aria-label="Sessions" className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto bg-surface p-3">
      <Tooltip label="New session" description="An agent at work in its own worktree" shortcut={shortcut('session.new').label}>
        <Button
          variant="primary"
          onClick={() => (list.use(), set({ newSession: {} }))}
          aria-keyshortcuts={shortcut('session.new').aria}
          icon={<Plus className="size-4" aria-hidden="true" />}
        >
          New session
        </Button>
      </Tooltip>
      <Button
        variant="ghost"
        className="justify-start!"
        onClick={() => (list.use(), set({ sessionSearchOpen: true }))}
        icon={<Search className="size-4" aria-hidden="true" />}
      >
        Search sessions
      </Button>
      <Button
        variant="ghost"
        className="justify-start!"
        onClick={() => (list.use(), set({ cliSessionsOpen: true }))}
        icon={<History className="size-4" aria-hidden="true" />}
      >
        Continue from a CLI
      </Button>
      <BulkRunCards filter={bulkFilter} onFilter={setFilter} onOpen={list.choose} />
      {filterRun ? <BulkFilterIds run={filterRun} onIds={setOnlyIds} /> : null}
      {bulkFilter && onlyIds ? (
        <p className="m-0 flex flex-wrap items-center gap-2 text-[12px] text-ink-muted" role="status">
          Showing the {onlyIds.size} session(s) of one bulk start.
          <Button size="dense" variant="ghost" onClick={() => (setFilter(null), setOnlyIds(null))}>
            Show all
          </Button>
        </p>
      ) : null}
      {/* PL-07: shown whenever there are sessions to catch up on later, with or without news. */}
      {Object.keys(sessions).length ? <CatchUpButton onOpen={list.use} /> : null}
      {/* PL-21: how much review is waiting against the budget, and what to review next. */}
      {Object.keys(sessions).length ? <ReviewBudgetCard onOpen={list.use} /> : null}
      {Object.keys(sessions).length === 0 ? (
        // Bottom padding equals the three buttons above (3 × 44 px + 2 × 12 px gaps) plus the gap below them, so the empty state
        // sits at the same height as the Inspector's on the other side. The animation below the list takes 112 px of that.
        <div
          className={cx('flex min-h-0 flex-1 [&>*]:w-full [&>*]:px-2 [&_p]:max-w-none', mindsShown ? 'pb-14' : 'pb-[168px]')}
          data-testid="sessions-empty"
        >
          <EmptyState
            icon={<MessagesSquare className="size-5" />}
            title="No sessions yet"
            body="Start one to give an agent a task in its own worktree."
          />
        </div>
      ) : null}
      {GROUPS.map((g) => {
        const group = grouped[g.id];
        if (!group.length) return null;
        if (g.id === 'done' && !showDone) {
          return (
            <Button
              key={g.id}
              className="justify-start border-dashed text-ink-muted"
              onClick={() => setShowDone(true)}
            >
              Done · show {group.length}
            </Button>
          );
        }
        if (g.id === 'loops' && !showLoops) {
          return (
            <Button key={g.id} className="justify-start border-dashed text-ink-muted" onClick={() => setShowLoops(true)}>
              Loops · show {group.length}
            </Button>
          );
        }
        if (g.id === 'bench' && !showBench) {
          return (
            <Button key={g.id} className="justify-start border-dashed text-ink-muted" onClick={() => setShowBench(true)}>
              Bench · show {group.length}
            </Button>
          );
        }
        return (
          <section key={g.id} className="flex flex-col gap-2" aria-label={g.label}>
            <div className="flex items-center gap-2">
              <SectionLabel className={cx(g.id === 'needs-you' && 'text-attention')}>
                {g.label} · {group.length}
              </SectionLabel>
              {g.id === 'done' ? <ClearHistoryButton className="ml-auto" label="Delete all" confirmLabel={onlyIds ? 'Delete the ended sessions shown' : 'Delete all ended sessions'} onConfirm={() => deleteEnded(group.map((s) => s.id), true)} /> : null}
            </div>
            <ul className="m-0 flex list-none flex-col gap-2 p-0">
              <AnimatePresence initial={false}>
              {group.map((s) => {
                const d = detail(s);
                const isSel = s.id === list.marked;
                return (
                  <motion.li key={s.id} className="group/card relative" layout="position" variants={listItem} initial="initial" animate="animate" exit="exit" transition={{ layout: layoutTransition }}>
                    <button
                      type="button"
                      {...peekTarget(s.id)}
                      onClick={() => list.choose(s.id)}
                      onDoubleClick={() => useRename.getState().start(s.id, 'list', list.id)}
                      onKeyDown={(e) => {
                        if (e.key !== 'F2') return;
                        e.preventDefault();
                        useRename.getState().start(s.id, 'list', list.id);
                      }}
                      aria-keyshortcuts={shortcut('session.rename').aria}
                      aria-current={isSel ? 'true' : undefined}
                      className={cx(
                        // UI-R3: cards are neutral; violet edge and tint mean "selected", the attention tint with a bell
                        // and the state word means "Needs you", so each pops out instead of everything being violet.
                        'flex min-h-11 w-full flex-col gap-1 rounded-[var(--radius)] border border-l-[3px] px-3 py-2.5 text-left transition-[background-color,border-color,box-shadow] duration-[var(--motion-fast)]',
                        d.attention
                          ? 'border-attention-line border-l-attention'
                          : isSel
                            ? 'border-accent border-l-accent'
                            : 'border-line border-l-line-strong',
                        isSel
                          ? d.attention
                            ? 'bg-attention-tint'
                            : 'bg-accent-tint shadow-[0_6px_18px_-8px_var(--accent-glow)]'
                          : d.attention
                            ? 'bg-attention-tint/60 hover:bg-attention-tint'
                            : 'bg-surface-raised/40 hover:border-line-strong hover:bg-surface-raised',
                      )}
                    >
                      <span className={cx('flex min-w-0 items-center font-semibold', isSel ? 'pr-[4.25rem]' : 'pr-8 group-focus-within/card:pr-[4.25rem] group-hover/card:pr-[4.25rem]')}>
                        {news.has(s.id) ? <NewsDot /> : null}
                        {/* PL-11: mark, then name; agent and branch below. */}
                        <SessionLabel session={s} />
                      </span>
                      {isSel && list.current ? (
                        // Points at the Session panel, which shows this session.
                        <ChevronRight className={cx('absolute bottom-3 right-2 size-5', d.attention ? 'text-attention' : 'text-accent-soft')} aria-hidden="true" />
                      ) : null}
                      <span className="truncate text-ink-muted">
                        {agentLabel(s.agentId)}
                        {s.startedBy === 'sentinel' ? ' · Sentinel' : ''}
                        <RemoteWords session={s} />
                        {s.workItemRef ? ` · ${s.workItemRef}` : s.branch && !s.inPlace ? ` · ${s.branch}` : ''}
                      </span>
                      {otherTabs.includes(s.id) ? (
                        <span className="flex items-center gap-1.5 text-[12px] text-ink-muted">
                          <Columns2 className="size-3.5 shrink-0" aria-hidden="true" />
                          In another tab
                        </span>
                      ) : null}
                      <span className={d.attention ? 'flex items-center gap-1.5 font-semibold text-attention' : 'text-ink-muted'}>
                        {d.attention ? <BellRing className="size-3.5 shrink-0" aria-hidden="true" /> : null}
                        {d.text}
                      </span>
                      {overlapOf(s.id) ? (
                        <Tooltip label={overlapOf(s.id)!.join(', ')}><span className="text-attention">
                          Overlaps another session · {overlapOf(s.id)!.length} file(s)
                        </span></Tooltip>
                      ) : null}
                    </button>
                    {/* PL-13: every session that has not ended can be closed from its card; ended ones are deleted. */}
                    {renaming === s.id ? <RenameField session={s} className="absolute inset-x-2 top-1.5 z-10 rounded-[var(--radius-small)] bg-surface" /> : null}
                    <div className={cx('absolute right-2 top-2 flex items-center', renaming === s.id && 'hidden')}>
                      <RenameButton
                        sessionId={s.id}
                        place="list"
                        list={list.id}
                        name={names.get(s.id)?.name ?? s.title}
                        className={isSel ? undefined : 'opacity-0 focus-visible:opacity-100 group-focus-within/card:opacity-100 group-hover/card:opacity-100'}
                      />
                      {isTerminal(s.state) ? (
                        <DeleteEntryButton label={`Delete session ${names.get(s.id)?.name ?? s.title}`} onDelete={() => void deleteEnded([s.id])} />
                      ) : (
                        <CloseSessionButton sessionId={s.id} name={names.get(s.id)?.name ?? s.title} />
                      )}
                    </div>
                  </motion.li>
                );
              })}
              </AnimatePresence>
            </ul>
          </section>
        );
      })}
    </motion.aside>
    {mindsShown ? <SessionMinds /> : null}
    </div>
  );
}

/** CO-15: reports the session ids of the filtered bulk run (its sessions, or its workflow runs' step sessions). */
function BulkFilterIds({ run, onIds }: { run: BulkRun; onIds: (ids: Set<string> | null) => void }) {
  const progress = useBulkProgress(run);
  const key = progress.flatMap((p) => p.sessionIds).join(',');
  useEffect(() => {
    onIds(new Set(key ? key.split(',') : []));
    return () => onIds(null);
  }, [key, onIds]);
  return null;
}

/** HI-17: a remote workspace's session says where it runs and whether that machine is connected. */
function RemoteWords({ session }: { session: Session }) {
  const side = useSessionRemote(session);
  return side ? <> · {side.short}</> : null;
}
