import { Ban, Check, Circle, CircleDashed, CircleStop, Crosshair, Hand, X } from 'lucide-react';
import { useNodesInitialized, useReactFlow } from '@xyflow/react';
import { useReducedMotion } from 'motion/react';
import { Button, cx, Spinner } from '@ade/ui';
import type { WorkflowRunView } from '@ade/contracts';
import { useEffect, useState } from 'react';
import { liveDuration } from '../../lib/format.ts';
import { isLiveRun, type RunProgress, type RunStep } from '../../lib/run-progress.ts';
import { DURATION } from '../../lib/motion.ts';
import { Tooltip } from '../Tooltip.tsx';

/** Re-renders every second while a run is live, so the clock of the step at work ticks. */
export function useRunClock(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [on]);
  return now;
}

/**
 * WF-19: keeps the step the run is at in view. Pans (at the current zoom) whenever the run moves to another step; the
 * pan takes 200 ms, and none under reduced motion. Renders nothing; lives inside `ReactFlow`.
 */
export function FollowActive({ nodeId }: { nodeId: string | null }) {
  const flow = useReactFlow();
  const ready = useNodesInitialized();
  const reduce = useReducedMotion();
  useEffect(() => {
    if (!nodeId || !ready) return;
    const n = flow.getInternalNode(nodeId);
    if (!n) return;
    const { x, y } = n.internals.positionAbsolute;
    const w = n.measured.width ?? 210;
    const h = n.measured.height ?? 80;
    void flow.setCenter(x + w / 2, y + h / 2, { zoom: flow.getZoom(), duration: reduce ? 0 : DURATION.slow * 1000 });
  }, [nodeId, ready, flow, reduce]);
  return null;
}

function StepIcon({ step }: { step: RunStep }) {
  const cls = 'size-3.5 shrink-0';
  switch (step.status) {
    case 'running':
      return <Spinner className={cx(cls, 'text-accent-soft')} />;
    case 'passed':
      return <Check className={cx(cls, 'text-accent-soft')} aria-hidden="true" />;
    case 'failed':
      return <X className={cx(cls, 'text-danger')} aria-hidden="true" />;
    case 'waiting':
      return <Hand className={cx(cls, 'text-attention')} aria-hidden="true" />;
    case 'skipped':
      return <Ban className={cx(cls, 'text-ink-muted')} aria-hidden="true" />;
    case 'stopped':
      return <CircleStop className={cx(cls, 'text-ink-muted')} aria-hidden="true" />;
    case 'pending':
      return step.word === 'Not reached' ? <Circle className={cx(cls, 'text-ink-muted')} aria-hidden="true" /> : <CircleDashed className={cx(cls, 'text-ink-muted')} aria-hidden="true" />;
  }
}

const CHIP: Record<RunStep['status'], string> = {
  running: 'border-accent bg-accent-tint text-ink',
  waiting: 'border-attention-line bg-attention-tint text-attention font-semibold',
  passed: 'border-line bg-surface text-ink',
  failed: 'border-danger-line bg-danger-tint text-danger font-semibold',
  skipped: 'border-dashed border-line bg-surface text-ink-muted',
  stopped: 'border-line bg-surface text-ink-muted',
  pending: 'border-dashed border-line bg-surface text-ink-muted',
};

/**
 * WF-19: the progress strip above the run graph: "Step 3 of 7: Review · 1 m 12 s", Follow, and one chip per step in
 * reading order with its state in words. The step at work breathes a violet glow; the line is a polite live region.
 */
export function RunStrip({
  run,
  progress,
  now,
  follow,
  onFollow,
  onSelect,
}: {
  run: WorkflowRunView;
  progress: RunProgress;
  now: number;
  follow: boolean;
  onFollow: (on: boolean) => void;
  onSelect: (id: string) => void;
}) {
  const live = isLiveRun(run.status);
  // Only steps that count (loop and branch steps pass straight through).
  const steps = progress.steps.filter((s) => s.index !== null);
  return (
    <section aria-label="Run progress" className="flex flex-col gap-2 border-b border-line bg-surface px-4 py-2">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {live && progress.current?.status === 'running' ? <span className="size-1.5 shrink-0 rounded-full bg-accent ade-pulse" aria-hidden="true" /> : null}
        <p className={cx('m-0 min-w-0 text-[13px]', live ? 'font-semibold text-ink' : 'text-ink-muted')} role="status" aria-live="polite">
          {progress.line}
        </p>
        {progress.since !== null ? <span className="font-mono text-[12px] text-ink-muted tabular-nums">· {liveDuration(now - progress.since)}</span> : null}
        {live ? (
          <Tooltip label={follow ? 'The canvas keeps the step at work in view' : 'Keep the step at work in view'}><Button
            size="dense"
            variant="ghost"
            className="ml-auto"
            aria-pressed={follow}
            icon={<Crosshair className="size-3.5" aria-hidden="true" />}
            onClick={() => onFollow(!follow)}
          >
            {follow ? 'Following' : 'Follow'}
          </Button></Tooltip>
        ) : null}
      </div>
      <ol className="m-0 flex list-none gap-1.5 overflow-x-auto p-0 pb-0.5" aria-label="Steps of the run">
        {steps.map((s) => (
          <li key={s.id} className="shrink-0">
            <button
              type="button"
              onClick={() => onSelect(s.id)}
              aria-current={s.active ? 'step' : undefined}
              aria-label={`Step ${s.index} of ${progress.total}: ${s.title}, ${s.word}${s.attempts > 1 ? `, attempt ${s.attempts}` : ''}`}
              className={cx(
                'flex items-center gap-1.5 rounded-[var(--radius-small)] border px-2 py-1 text-[12px] transition-[border-color,background-color,color] duration-[var(--motion)] ease-[var(--ease)] hover:border-line-strong',
                CHIP[s.status],
                s.active && s.status === 'running' && 'ade-strip-now',
              )}
            >
              <StepIcon step={s} />
              <span className="font-mono text-[11px] text-ink-muted">{s.index}</span>
              <span className="max-w-40 truncate">{s.title}</span>
              <span className={cx('text-[11px]', s.status === 'running' ? 'text-accent-soft' : s.status === 'failed' || s.status === 'waiting' ? 'font-semibold' : 'text-ink-muted')}>
                {s.word}
                {s.attempts > 1 ? ` · Attempt ${s.attempts}` : ''}
              </span>
            </button>
          </li>
        ))}
      </ol>
    </section>
  );
}
