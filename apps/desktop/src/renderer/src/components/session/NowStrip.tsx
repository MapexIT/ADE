import { Eye, EyeOff, ListOrdered, ArrowDownToLine } from 'lucide-react';
import { Button, cx, ToggleButton } from '@ade/ui';
import type { Session } from '@ade/contracts';
import {
  currentStep,
  isLive,
  openTurn,
  previousStep,
  quietFor,
  STEP_STATE_LABELS,
  stepLine,
  type ActivityPhase,
  type Step,
} from '@ade/session-core';
import { useEffect, useState, type ReactNode } from 'react';
import { useStore } from '../../lib/store.ts';
import { reasoningLine } from '../../lib/teams.ts';
import {
  clockText,
  stepDurationWords,
  tailLines,
  tailSource,
  turnEndLine,
  usageWords,
  useSecond,
  useStepsUi,
} from '../../lib/steps.ts';
import { Orb } from '../observe/visuals.tsx';
import { Tooltip } from '../Tooltip.tsx';

/** WA-14: the orb's look for a step. */
function phaseOf(step: Step | null, working: boolean): ActivityPhase {
  if (!step) return working ? 'working' : 'idle';
  if (step.state === 'waiting') return 'waiting';
  if (step.kind === 'thinking') return 'thinking';
  if (step.kind === 'writing') return 'writing';
  if (step.kind === 'command') return 'command';
  return 'tool';
}

/** A clock that ticks with the one shared ticker. */
function Clock({ since }: { since: number }) {
  const now = useSecond();
  return <span className="font-mono tabular-nums">{clockText(now - since)}</span>;
}

/** " · quiet for 4 min" when the agent has been silent past the WA-09 threshold. */
function Quiet({ session }: { session: Session }) {
  const now = useSecond();
  const activity = useStore((s) => s.activity[session.id]);
  const quiet = activity ? quietFor(session, activity, now) : null;
  return quiet ? <span> · quiet for {Math.floor(quiet / 60_000)} min</span> : null;
}

const currentOf = (id: string) => (s: ReturnType<typeof useStore.getState>) => {
  const f = s.steps[id];
  return f ? currentStep(f) : null;
};

/** The words of the step line, without the clock (the live region reads these). */
export function stepHeadline(step: Step): string {
  return step.state === 'waiting' ? `Waiting for you: ${step.title}` : stepLine(step);
}

/**
 * The strip's first line: "Step 14 · Editing app.ts · 0:12", "Working · 0:02", "Turn 3 finished · 27 steps · 4 min".
 * `compact` (Peek) leaves out the orb.
 */
export function NowLine({ session, compact = false }: { session: Session; compact?: boolean }) {
  const step = useStore(currentOf(session.id));
  const turn = useStore((s) => (s.steps[session.id] ? openTurn(s.steps[session.id]!) : null));
  const lastTurn = useStore((s) => s.steps[session.id]?.turns.at(-1) ?? null);
  const prev = useStore((s) => (s.steps[session.id] ? previousStep(s.steps[session.id]!) : null));
  const reasoning = useStore((s) => reasoningLine(s.views[session.id]));
  const connecting = useStore((s) => s.connecting[session.id] ?? null);
  const live = isLive(session.state);
  let body: ReactNode;
  if (reasoning) body = <>Reasoning: {reasoning}</>;
  else if (step) {
    const since = step.state === 'waiting' && step.waitingSince !== null ? step.waitingSince : step.startedAt;
    body = (
      <>
        <span
          key={step.id}
          className={cx('ade-now-fade', step.state === 'running' && !compact && 'ade-shimmer')}
        >
          Step {step.n} · {stepHeadline(step)}
        </span>{' '}
        · <Clock since={since} />
        {live ? <Quiet session={session} /> : null}
      </>
    );
  } else if (turn) {
    body = (
      <>
        Working · <Clock since={prev?.endedAt ?? turn.startedAt} />
        {live ? <Quiet session={session} /> : null}
      </>
    );
  } else if (connecting) {
    body = (
      <>
        <span className={cx(!compact && 'ade-shimmer')}>Connecting to the agent</span> · <Clock since={Date.parse(connecting)} />
      </>
    );
  } else if (session.state === 'starting') body = <>Starting the agent</>;
  else if (lastTurn) body = <>{turnEndLine(lastTurn)}</>;
  else body = <>No steps yet</>;
  return (
    <span className="flex min-w-0 items-center gap-2" data-testid="now-line">
      {compact ? null : <Orb phase={phaseOf(step, !!turn || !!connecting)} size={12} />}
      <span className={cx('min-w-0 truncate', !compact && 'text-[13px] font-semibold text-ink')}>{body}</span>
    </span>
  );
}

/** The polite live region: changes only when the step changes, never with the clock or the tail. */
function Announce({ sessionId }: { sessionId: string }) {
  const step = useStore(currentOf(sessionId));
  const connecting = useStore((s) => !!s.connecting[sessionId]);
  const text = step ? `Step ${step.n}: ${stepHeadline(step)}` : connecting ? 'Connecting to the agent' : '';
  return (
    <span className="sr-only" aria-live="polite">
      {text}
    </span>
  );
}

/** "Before: Read package.json · 2 s · Done". */
function Before({ sessionId }: { sessionId: string }) {
  const prev = useStore((s) => (s.steps[sessionId] ? previousStep(s.steps[sessionId]!) : null));
  const open = useStore((s) => !!s.steps[sessionId] && openTurn(s.steps[sessionId]!) !== null);
  const now = useSecond();
  if (!prev || !open || prev.endedAt === null) return null;
  return (
    <span className="min-w-0 truncate pl-5 text-ink-muted" data-testid="now-before">
      Before: {stepLine(prev)} · {stepDurationWords(prev, now)} · {STEP_STATE_LABELS[prev.state]}
      {prev.result ? ` · ${prev.result}` : ''}
    </span>
  );
}

/** Plan entry in progress and usage, on the right of the first line. */
function PlanAndUsage({ sessionId }: { sessionId: string }) {
  const plan = useStore((s) => {
    const p = s.views[sessionId]?.plan ?? [];
    const i = p.findIndex((e) => e.status === 'in_progress');
    return i < 0 ? null : `Plan ${i + 1} of ${p.length}: ${p[i]!.content}`;
  });
  const usage = useStore((s) => {
    const live = s.liveUsage[sessionId];
    const words = (u: Parameters<typeof usageWords>[0]) => (u && (u.used !== null || u.costUsd !== null) ? usageWords(u) : null);
    if (live) return words(live);
    // Not reported live in this run: what the stored events say (the context fold and the last turn's cost).
    const v = s.views[sessionId];
    return words({
      used: v?.context.used ?? null,
      size: v?.context.size ?? null,
      costUsd: v?.usage?.costUsd ?? null,
    });
  });
  return (
    <span className="flex min-w-0 shrink items-center gap-2 text-ink-muted">
      {plan ? (
        <Tooltip label={plan}><span className="max-w-[320px] truncate">
          {plan}
        </span></Tooltip>
      ) : null}
      {/* Nothing reported takes no room here; the header and Usage say so. */}
      {usage ? (
        <>
          {plan ? <span aria-hidden="true">·</span> : null}
          <Tooltip label="As the agent last reported it."><span className="whitespace-nowrap" data-testid="now-usage">
            {usage}
          </span></Tooltip>
        </>
      ) : null}
    </span>
  );
}

/** The last three lines of what the step produces, sampled four times a second (the timeline card has the same text). */
function Tail({ sessionId }: { sessionId: string }) {
  const [lines, setLines] = useState<string[]>([]);
  useEffect(() => {
    let last = '';
    const read = () => {
      const s = useStore.getState();
      const f = s.steps[sessionId];
      const text = tailSource(f ? currentStep(f) : null, s.views[sessionId]?.items ?? []);
      const next = text ? tailLines(text).join('\n') : '';
      if (next !== last) {
        last = next;
        setLines(next ? next.split('\n') : []);
      }
    };
    read();
    const t = setInterval(read, 250);
    return () => clearInterval(t);
  }, [sessionId]);
  if (!lines.length) return null;
  return (
    <pre
      aria-hidden="true"
      data-testid="now-tail"
      className="m-0 ml-5 overflow-hidden border-l border-line pl-2 font-mono text-[12px] leading-[18px] text-ink-muted"
    >
      {lines.map((l, i) => (
        <span key={i} className="block truncate">
          {l}
        </span>
      ))}
    </pre>
  );
}

/**
 * WA-14: the Now strip between the timeline and the message box: what the agent is doing now, the step before, the
 * live tail, the plan entry in progress and usage. Not rendered for a session that has never run.
 */
export function NowStrip({ session }: { session: Session }) {
  const ran = useStore((s) => (s.steps[session.id]?.turns.length ?? 0) > 0);
  const workspaceId = useStore((s) => s.workspaceId);
  const hide = useStepsUi((u) => u.hideOutputFor(workspaceId));
  const setHide = useStepsUi((u) => u.setHideOutput);
  const paneOpen = useStepsUi((u) => u.paneOpen === session.id);
  const togglePane = useStepsUi((u) => u.togglePane);
  const following = useStepsUi((u) => u.following[session.id] ?? true);
  const follow = useStepsUi((u) => u.follow);
  const connecting = useStore((s) => !!s.connecting[session.id]);
  if (!ran && !connecting && session.state !== 'starting') return null;
  return (
    <section
      aria-label="Now"
      className="relative flex shrink-0 flex-col gap-0.5 border-t border-accent/25 px-4 py-1 text-[12px] first:border-t-0"
    >
      {/* A light runs along the strip's top edge for as long as connecting takes. */}
      {connecting ? <span className="ade-connecting" data-testid="now-connecting" aria-hidden="true" /> : null}
      <Announce sessionId={session.id} />
      <div className="flex min-w-0 items-center gap-3">
        <span className="min-w-0 flex-1">
          <NowLine session={session} />
        </span>
        <PlanAndUsage sessionId={session.id} />
        {/* The strip's actions share the first line, so it takes one row when nothing ran before. */}
        <span className="flex shrink-0 items-center gap-0.5 [&_button]:px-2">
          <Button
            size="dense"
            variant="ghost"
            onClick={() => workspaceId && setHide(workspaceId, !hide)}
            icon={
              hide ? (
                <Eye className="size-4" aria-hidden="true" />
              ) : (
                <EyeOff className="size-4" aria-hidden="true" />
              )
            }
          >
            {hide ? 'Show output' : 'Hide output'}
          </Button>
          <Tooltip label="Every step of every turn, numbered and timed"><ToggleButton
            pressed={paneOpen}
            onClick={() => togglePane(session.id)}
            icon={<ListOrdered className="size-4" aria-hidden="true" />}
          >
            Steps
          </ToggleButton></Tooltip>
          <Tooltip label="Scroll the timeline to the newest item and keep following it"><ToggleButton
            pressed={following}
            onClick={() => follow(session.id)}
            icon={<ArrowDownToLine className="size-4" aria-hidden="true" />}
          >
            Follow
          </ToggleButton></Tooltip>
        </span>
      </div>
      <Before sessionId={session.id} />
      {hide ? null : <Tail sessionId={session.id} />}
    </section>
  );
}
