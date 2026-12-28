import { releaseCli } from '../../lib/handover.ts';
import { showsSession } from '../../lib/session-tabs.ts';
import type { FileChange, Session } from '@ade/contracts';
import { contextChipText, isLive, STATE_LABELS, type TimelineItem } from '@ade/session-core';
import { Button, cx, EmptyState, SectionLabel, Spinner } from '@ade/ui';
import * as Menu from '@radix-ui/react-dropdown-menu';
import { Check, ChevronDown, CircleStop, GitCompareArrows, ListPlus, MessageCircleQuestion, MessagesSquare, Pin, PinOff, Plus, SendHorizontal, X } from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { host } from '../../lib/bridge.ts';
import { useCatchUp } from '../../lib/catch-up.ts';
import { useContextView } from '../../lib/context.ts';
import { agentLabel, SANDBOX_LABELS, textPrompt } from '../../lib/format.ts';
import { sendChecked } from '../../lib/guards.ts';
import { changesLine, outcomeText, peek, peekOrder, sinceText, tail, usePeek } from '../../lib/peek.ts';
import { shortcut } from '../../lib/shortcuts.ts';
import { reasoningLine, runOfSession, useRuns, useTick } from '../../lib/teams.ts';
import { runLine } from '../../lib/run-progress.ts';
import { attempt, EMPTY, useStore } from '../../lib/store.ts';
import { ApprovalCard, TimelineRow } from '../session/TimelineItems.tsx';
import { QuestionCard } from '../session/QuestionCard.tsx';
import { SessionLabel } from '../SessionMark.tsx';
import { useSessionIdentities } from '../../lib/session-identity.ts';
import { usageLine } from '../session/SessionView.tsx';
import { Tooltip } from '../Tooltip.tsx';
import { closePeek, openPeek } from './controller.ts';
import { peekMotion } from './motion.ts';
import { NowLine } from '../session/NowStrip.tsx';
import { useAsideStore } from '../../lib/aside.ts'; // SR-12

/** Sessions loaded by a peek in this app run: the first peek of each always loads its whole history. */
const loadedThisRun = new Set<string>();

const STICK_PX = 80;

/** PL-09: the panel's content. Everything comes from `Session`, `SessionView` and `Activity`; no path names an agent. */
export function PeekPanel({ sessionId, pinned, canPin }: { sessionId: string | null; pinned: boolean; canPin: boolean }) {
  const session = useStore((s) => (sessionId ? s.sessions[sessionId] : undefined));
  const onScreen = useStore((s) => showsSession(s) && !!sessionId && s.selectedSessionId === sessionId);
  const reduce = !!useReducedMotion();

  // Switching repository, or a host that started again, drops what was loaded.
  const missing = useStore((s) => !!sessionId && !!s.sessions[sessionId] && !s.views[sessionId]);

  useEffect(() => {
    if (!sessionId || (loadedThisRun.has(sessionId) && !missing)) return;
    loadedThisRun.add(sessionId);
    void useStore
      .getState()
      .loadSession(sessionId)
      .catch(() => loadedThisRun.delete(sessionId));
  }, [sessionId, missing]);

  if (!session) return <NoSession />;
  return (
    <>
      <Header session={session} pinned={pinned} canPin={canPin} />
      {pinned && onScreen ? (
        <div className="flex flex-1 flex-col items-start gap-3 p-4">
          <p className="m-0 text-ink">This session is open on this page.</p>
          <Button size="dense" onClick={() => peek({ type: 'unpin' })} icon={<PinOff className="size-4" aria-hidden="true" />}>
            Unpin
          </Button>
        </div>
      ) : (
        // Keyed by session: moving to another session fades the body in, with no movement.
        <motion.div key={session.id} className="flex min-h-0 flex-1 flex-col" {...peekMotion(reduce).body}>
          <Body session={session} />
        </motion.div>
      )}
      <p className="m-0 border-t border-line px-4 py-2 text-[12px] text-ink-muted">
        {shortcut('peek.toggle').label} moves between the page and the peek · Esc {pinned ? 'returns to the page' : 'closes'}
      </p>
    </>
  );
}

function NoSession() {
  return (
    <>
      <div className="flex items-center justify-end border-b border-line px-3 py-2">
        <CloseButton />
      </div>
      <div className="flex flex-1 items-center">
        <EmptyState
          icon={<MessagesSquare className="size-5" />}
          title="No sessions yet"
          body="Start one to give an agent a task in its own worktree."
          action={
            <Button variant="primary" onClick={() => (closePeek(), useStore.getState().set({ newSession: {} }))} icon={<Plus className="size-4" aria-hidden="true" />}>
              New session
            </Button>
          }
        />
      </div>
    </>
  );
}

function CloseButton() {
  return (
    <Button size="dense" variant="ghost" onClick={closePeek} aria-label="Close the peek" icon={<X className="size-4" aria-hidden="true" />}>
      Close
    </Button>
  );
}

function open(sessionId: string, tab: 'sessions' | 'review') {
  const s = useStore.getState();
  s.selectSession(sessionId);
  s.setTab(tab);
}

function Header({ session, pinned, canPin }: { session: Session; pinned: boolean; canPin: boolean }) {
  const sessions = useStore((s) => s.sessions);
  const inbox = useStore((s) => s.inbox);
  const groups = useMemo(() => peekOrder(Object.values(sessions), inbox), [sessions, inbox]);
  const names = useSessionIdentities();
  const notSandboxed = session.sandboxState === 'not-sandboxed';
  const pinReason = 'The window is too narrow to pin';
  return (
    <div className="flex flex-col gap-2 border-b border-line px-4 py-3">
      <div className="flex items-start gap-2">
        <Menu.Root>
          <Menu.Trigger asChild>
            <button
              type="button"
              aria-label={`${names.get(session.id)?.name ?? session.title}. Peek at another session`}
              className="flex min-h-9 min-w-0 flex-1 items-center gap-1.5 rounded-[var(--radius)] px-1 text-left text-[16px] font-semibold text-ink hover:bg-surface-raised focus-visible:outline-2 focus-visible:outline-accent"
            >
              <SessionLabel session={session} size="md" />
              <ChevronDown className="size-4 shrink-0 text-ink-muted" aria-hidden="true" />
            </button>
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Content
              align="start"
              sideOffset={4}
              collisionPadding={8}
              className="ade-pop z-50 max-h-[60vh] min-w-64 overflow-auto rounded-[var(--radius)] border border-line bg-[var(--surface-glass)] p-1 shadow-[var(--shadow-pop)] backdrop-blur-xl"
            >
              {groups.length === 0 ? <p className="m-0 px-3 py-2 text-ink-muted">No other sessions are open.</p> : null}
              {groups.map((g, i) => (
                <Menu.Group key={g.label}>
                  {i > 0 ? <Menu.Separator className="my-1 h-px bg-line" /> : null}
                  <Menu.Label className="px-3 pt-1.5 pb-1 text-[11px] font-semibold tracking-[0.06em] text-ink-muted uppercase">{g.label}</Menu.Label>
                  {g.sessions.map((s) => (
                    <Menu.Item
                      key={s.id}
                      onSelect={() => openPeek(s.id, null)}
                      className="flex min-h-9 cursor-pointer items-center justify-between gap-3 rounded-[var(--radius-small)] px-3 outline-none data-[highlighted]:bg-accent-tint"
                    >
                      <SessionLabel sessionId={s.id} fallback={s.title} nameClassName={cx(s.id === session.id && 'font-semibold')} />
                      <span className="shrink-0 text-[12px] text-ink-muted">{s.state}</span>
                    </Menu.Item>
                  ))}
                </Menu.Group>
              ))}
            </Menu.Content>
          </Menu.Portal>
        </Menu.Root>
        <CloseButton />
      </div>
      <p className="m-0 px-1 text-[12px] text-ink-muted">
        {agentLabel(session.agentId)}
        {session.branch ? (
          <>
            {' · '}
            <span className="font-mono">{session.branch}</span>
          </>
        ) : null}
        {' · '}
        {STATE_LABELS[session.state]}
        {' · '}
        <span className={cx('whitespace-nowrap', notSandboxed && 'font-semibold text-ink')}>{SANDBOX_LABELS[session.sandboxState]}</span>
      </p>
      <div className="flex flex-wrap gap-1.5">
        <Tooltip label={pinned ? 'Unpin' : 'Pin'} description={canPin ? 'Keep the peek beside the page across pages and restarts' : pinReason}>
          <Button
            size="dense"
            variant={pinned ? 'secondary' : 'ghost'}
            aria-pressed={pinned}
            aria-disabled={!canPin && !pinned ? true : undefined}
            aria-description={!canPin && !pinned ? pinReason : undefined}
            className={cx(!canPin && !pinned && 'opacity-45')}
            onClick={() => {
              if (pinned) peek({ type: 'unpin' });
              else if (canPin) peek({ type: 'pin' });
            }}
            icon={pinned ? <PinOff className="size-4" aria-hidden="true" /> : <Pin className="size-4" aria-hidden="true" />}
          >
            {pinned ? 'Pinned' : 'Pin'}
          </Button>
        </Tooltip>
        <Button size="dense" variant="ghost" onClick={() => open(session.id, 'sessions')} icon={<MessagesSquare className="size-4" aria-hidden="true" />}>
          Open session
        </Button>
        <Button size="dense" variant="ghost" onClick={() => open(session.id, 'review')} icon={<GitCompareArrows className="size-4" aria-hidden="true" />}>
          Open in Review
        </Button>
        {/* SR-12: opens the session with its ask box; the agent keeps working and does not see the question. */}
        <Tooltip label="Ask aside: the agent keeps working and does not see this"><Button
          size="dense"
          variant="ghost"
          onClick={() => {
            open(session.id, 'sessions');
            useAsideStore.getState().openBox(session.id);
          }}
          icon={<MessageCircleQuestion className="size-4" aria-hidden="true" />}
        >
          Ask aside
        </Button></Tooltip>
      </div>
    </div>
  );
}

function Body({ session }: { session: Session }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-col gap-3 px-4 pt-3">
        <SinceLastLooked sessionId={session.id} />
        <Now session={session} />
        <NeedsYou session={session} />
      </div>
      <Latest sessionId={session.id} />
      <Changes session={session} />
      <MessageBox session={session} />
    </div>
  );
}

/** Catch up's lines for this session, with Mark as seen. Peeking never marks a session as seen by itself. */
function SinceLastLooked({ sessionId }: { sessionId: string }) {
  const item = useCatchUp((c) => c.items.find((i) => i.sessionId === sessionId));
  if (!item) return null;
  return (
    <section aria-label="Since you last looked" className="flex flex-col gap-1.5 rounded-[var(--radius)] border border-l-[3px] border-line border-l-accent bg-surface-raised/40 p-3">
      <SectionLabel>Since you last looked</SectionLabel>
      <ul className="m-0 flex list-disc flex-col gap-0.5 pl-5">
        {item.lines.map((line, i) => (
          <li key={i}>{line}</li>
        ))}
        {item.more ? <li className="text-ink-muted">and {item.more} more</li> : null}
      </ul>
      <div>
        <Button size="dense" variant="ghost" onClick={() => void useCatchUp.getState().seen(sessionId, item.lastSeq)} icon={<Check className="size-4" aria-hidden="true" />}>
          Mark as seen
        </Button>
      </div>
    </section>
  );
}

function Now({ session }: { session: Session }) {
  const activity = useStore((s) => s.activity[session.id]);
  const view = useStore((s) => s.views[session.id]);
  const context = useContextView(session.id);
  const live = isLive(session.state);
  const now = useTick(live ? 1000 : 60_000);
  const turn = Math.max(view?.turnCount ?? 0, activity?.turns ?? 0);
  const runs = useRuns((r) => r.runs);
  if (live) {
    const since = activity?.turnStartedAt ?? activity?.startedAt ?? null;
    const extra = [
      `Turn ${Math.max(1, turn)}${since ? ` · ${sinceText(since, now)}` : ''}`,
      activity && activity.plan.total ? `Plan: ${activity.plan.done} of ${activity.plan.total} done` : null,
      context.reported ? contextChipText(context) : null,
    ].filter(Boolean);
    // GN-03 / WF-19: where the session's reasoning run, or the workflow run it is a step of, is now.
    const reasoning = reasoningLine(view);
    const run = runOfSession(runs, session.id);
    return (
      <section aria-label="Now" className="flex flex-col gap-1">
        <p className="m-0 flex items-center gap-2 text-ink">
          <Spinner className="text-accent" />
          {/* WA-14: the Now strip's first line, compact. */}
          <span className="min-w-0 flex-1 truncate">
            <NowLine session={session} compact />
          </span>
        </p>
        <p className="m-0 text-[12px] text-ink-muted">{extra.join(' · ')}</p>
        {reasoning ? <p className="m-0 text-[12px] text-accent-soft">Reasoning: {reasoning}</p> : null}
        {run ? (
          <p className="m-0 text-[12px] text-accent-soft">
            Workflow {run.workflowName}: {runLine(run, now)}
          </p>
        ) : null}
      </section>
    );
  }
  const ended = session.state === 'landed' || session.state === 'discarded';
  const outcome = session.state === 'interrupted' ? { text: 'Interrupted', strong: true } : outcomeText(turn, activity?.outcome?.stopReason ?? null);
  return (
    <section aria-label="Now" className="flex flex-col gap-1">
      <p className={cx('m-0', outcome.strong ? 'font-semibold text-ink' : 'text-ink')}>
        {ended ? `${STATE_LABELS[session.state]} · ` : ''}
        {outcome.text}
      </p>
      <p className="m-0 text-[12px] text-ink-muted">{usageLine(view?.usage ?? null)}</p>
    </section>
  );
}

type PermissionItem = Extract<TimelineItem, { kind: 'permission' }>;
type QuestionItem = Extract<TimelineItem, { kind: 'question' }>;

/** Pending approvals and questions with exactly the agent's options; other Needs-you items by title. */
function NeedsYou({ session }: { session: Session }) {
  const pending = useStore(useShallow((s) => (s.views[session.id]?.items ?? EMPTY).filter((i): i is PermissionItem => i.kind === 'permission' && i.decision === null)));
  // AP-10: questions asked in a form, answered here with the same card as in the timeline.
  const questions = useStore(useShallow((s) => (s.views[session.id]?.items ?? EMPTY).filter((i): i is QuestionItem => i.kind === 'question' && i.outcome === null)));
  const others = useStore(useShallow((s) => s.inbox.filter((i) => i.sessionId === session.id && i.kind !== 'permission' && i.kind !== 'question')));
  const reduce = !!useReducedMotion();
  const m = peekMotion(reduce).card;
  if (!pending.length && !questions.length && !others.length) return null;
  return (
    <section aria-label="Needs you" className="flex flex-col gap-2">
      <AnimatePresence initial={false}>
        {pending.map((item) => (
          <motion.div key={item.key} {...m}>
            <ApprovalCard item={item} sessionId={session.id} />
          </motion.div>
        ))}
        {questions.map((item) => (
          <motion.div key={item.key} {...m}>
            <QuestionCard item={item} sessionId={session.id} />
          </motion.div>
        ))}
        {others.map((item) => (
          <motion.div key={item.id} {...m} className="flex flex-wrap items-center gap-2 rounded-[var(--radius)] border border-attention-line bg-attention-tint px-3 py-2">
            <span className="min-w-0 flex-1 font-semibold text-attention">{item.title}</span>
            <Button size="dense" variant="ghost" onClick={() => open(session.id, 'sessions')}>
              Open session
            </Button>
          </motion.div>
        ))}
      </AnimatePresence>
    </section>
  );
}

/** The last 40 timeline items, live, not virtualised; stays at the bottom unless scrolled up more than 80 px. */
function Latest({ sessionId }: { sessionId: string }) {
  const items = useStore((s) => s.views[sessionId]?.items ?? EMPTY);
  const loaded = useStore((s) => !!s.views[sessionId]);
  // Pending approvals are shown above, once. Streaming changes only the last item, so only its row re-renders.
  const shown = useMemo(() => tail(items.filter((i) => !(i.kind === 'permission' && i.decision === null))), [items]);
  const ref = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [shown]);
  return (
    <section aria-label="Latest" className="flex min-h-24 flex-1 flex-col pt-3">
      <div className="border-b border-line px-4 pb-1.5">
        <SectionLabel>Latest</SectionLabel>
      </div>
      <div
        ref={ref}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_PX;
        }}
        className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-4 pt-2 [&_pre]:max-w-full [&_pre]:overflow-x-auto"
      >
        {shown.earlier ? (
          <p className="m-0 flex flex-wrap items-center gap-2 py-1.5 text-[12px] text-ink-muted">
            Earlier activity is in the session.
            <Button size="dense" variant="ghost" onClick={() => open(sessionId, 'sessions')}>
              Open session
            </Button>
          </p>
        ) : null}
        {!loaded ? <p className="m-0 py-2 text-ink-muted">Loading the session…</p> : null}
        {loaded && !shown.items.length ? <p className="m-0 py-2 text-ink-muted">Nothing has happened yet.</p> : null}
        {shown.items.map((item) => (
          <div key={item.key} className="min-w-0 py-1.5">
            <TimelineRow item={item} sessionId={sessionId} />
          </div>
        ))}
      </div>
    </section>
  );
}

/** "4 files changed · +120 −14" and the five busiest files, fetched on open and after each turn. */
function Changes({ session }: { session: Session }) {
  const [files, setFiles] = useState<FileChange[] | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () =>
      void host.call('sessions.changes', { sessionId: session.id, turnIndex: null }).then(
        (f) => alive && setFiles(f),
        () => alive && setFiles([]),
      );
    setFiles(null);
    load();
    const off = host.on('session.event', (e) => {
      if (e.sessionId === session.id && e.type === 'turn.ended') load();
    });
    return () => {
      alive = false;
      off();
    };
  }, [session.id]);
  const summary = files ? changesLine(files) : null;
  return (
    <section aria-label="Changes" className="flex shrink-0 flex-col gap-1.5 border-t border-line px-4 py-2.5">
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 text-ink">{summary ? summary.line : 'Reading the changes…'}</span>
        <Button size="dense" variant="ghost" onClick={() => open(session.id, 'review')} icon={<GitCompareArrows className="size-4" aria-hidden="true" />}>
          Open in Review
        </Button>
      </div>
      {summary?.top.length ? (
        <ul className="m-0 flex list-none flex-col gap-0.5 p-0 font-mono text-[12px] text-ink-muted">
          {summary.top.map((f) => (
            <li key={f.path} className="flex gap-2">
              <Tooltip label={f.path}><span className="min-w-0 flex-1 truncate">
                {f.path}
              </span></Tooltip>
              <span className="shrink-0">{f.status === 'binary' ? 'binary' : `+${f.additions} −${f.deletions}`}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

/** Send while Ready, Queue message while it works; nothing is sent without a press. */
function MessageBox({ session }: { session: Session }) {
  const draft = usePeek((p) => p.drafts[session.id] ?? '');
  const [sending, setSending] = useState(false);
  const busy = isLive(session.state) || session.state === 'queued';
  const ended = session.state === 'landed' || session.state === 'discarded';
  const agent = agentLabel(session.agentId);
  const id = `peek-message-${session.id}`;
  const targetName = useSessionIdentities().get(session.id)?.name ?? session.title;

  if (ended) return <p className="m-0 border-t border-line px-4 py-3 text-ink-muted">This session has ended.</p>;

  const send = () => {
    const content = textPrompt(draft);
    if (!content.length || sending) return;
    sendChecked(draft, async () => {
      setSending(true);
      const input = { sessionId: session.id, content, origin: 'composer' as const };
      let ok = false;
      try {
        if (!busy) await releaseCli(session.id);
        if (busy) await host.call('sessions.queue', input);
        else await host.call('sessions.prompt', input);
        ok = true;
      } catch (err) {
        // The session may have started working between the render and the press: queue it instead, once. Any other
        // failure is shown, and the draft stays.
        if (!busy && (err as { code?: string }).code === 'busy') ok = (await attempt(() => host.call('sessions.queue', input))) !== undefined;
        else useStore.getState().toast((err as Error).message, 'danger');
      }
      setSending(false);
      if (ok) peek({ type: 'sent', sessionId: session.id });
    });
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send();
    }
  };

  return (
    <div className="flex shrink-0 flex-col gap-2 border-t border-line px-4 py-3">
      {/* PL-11: the target, as in the composer. */}
      <span className="flex min-w-0 items-center gap-2" data-testid="peek-target">
        <span className="text-[11px] font-semibold tracking-[0.06em] text-ink-muted uppercase">To</span>
        <SessionLabel session={session} nameClassName="font-semibold" />
      </span>
      <label htmlFor={id} className="text-[11px] font-semibold tracking-[0.06em] text-ink-muted uppercase">
        Message {agent}
      </label>
      <textarea
        id={id}
        rows={2}
        value={draft}
        onChange={(e) => peek({ type: 'draft', sessionId: session.id, text: e.target.value })}
        onKeyDown={onKey}
        placeholder={busy ? 'Type a follow-up. It is queued until the turn ends.' : 'Ask for a change.'}
        className="w-full resize-none rounded-[var(--radius)] border border-line-control bg-bg p-2.5 text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none"
      />
      <div className="flex justify-end gap-2">
        {busy ? (
          <Button size="dense" variant="ghost" onClick={() => void attempt(() => host.call('sessions.cancel', { sessionId: session.id }))} icon={<CircleStop className="size-4" aria-hidden="true" />}>
            Cancel turn
          </Button>
        ) : null}
        <Button
          size="dense"
          variant="primary"
          disabled={!draft.trim()}
          busy={sending}
          onClick={send}
          aria-label={`${busy ? 'Queue message for' : 'Send to'} ${targetName}`}
          icon={busy ? <ListPlus className="size-4" aria-hidden="true" /> : <SendHorizontal className="size-4" aria-hidden="true" />}
        >
          {busy ? 'Queue message' : 'Send'}
        </Button>
      </div>
    </div>
  );
}
