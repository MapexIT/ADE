import type { LoopRound, LoopRun, LoopStep, LoopStepResult } from '@ade/contracts';
import { agentFor, isAgentStep } from '@ade/session-core';
import { cx, Spinner } from '@ade/ui';
import { Check, Circle, CircleStop, Eye, Hammer, ListChecks, SkipForward, TerminalSquare, X, type LucideIcon } from 'lucide-react';
import { agentLabel } from '../../lib/format.ts';

export const KIND_ICONS: Record<LoopStep['kind'], LucideIcon> = { work: Hammer, review: Eye, check: TerminalSquare, backlog: ListChecks };

export const STEP_WORDS: Record<LoopStepResult['status'], string> = { running: 'At work', done: 'Done', passed: 'Passed', failed: 'Not passed', skipped: 'Skipped', stopped: 'Stopped' };

export function StepStateIcon({ status }: { status: LoopStepResult['status'] | null }) {
  const cls = 'size-3.5 shrink-0';
  if (status === 'running') return <Spinner className={cx(cls, 'text-accent-soft')} />;
  if (status === 'passed' || status === 'done') return <Check className={cx(cls, 'text-accent-soft')} aria-hidden="true" />;
  if (status === 'failed') return <X className={cx(cls, 'text-danger')} aria-hidden="true" />;
  if (status === 'skipped') return <SkipForward className={cx(cls, 'text-ink-muted')} aria-hidden="true" />;
  if (status === 'stopped') return <CircleStop className={cx(cls, 'text-ink-muted')} aria-hidden="true" />;
  return <Circle className={cx(cls, 'text-ink-muted')} aria-hidden="true" />;
}

const modelWords = (m: string | null) => (m ? ` · ${m}` : '');

/**
 * PL-22: one round of the loop as a row of steps with a line back to the start. The step at work breathes; while the
 * loop runs a light goes round the return line. Says the same in words: every step has its state next to it.
 */
export function LoopTrack({ run, round, waiting = false }: { run: LoopRun; round: LoopRound | null; /** The agent at work asked the user something. */ waiting?: boolean }) {
  const live = run.status === 'running' && round?.outcome === 'running';
  return (
    <div className="flex w-fit max-w-full flex-col" data-testid="loop-track">
      <ol className="m-0 flex list-none flex-wrap items-stretch gap-y-2 p-0" aria-label="Steps of a round">
        {run.recipe.steps.map((s, i) => {
          const r = round?.steps.find((x) => x.stepId === s.id) ?? null;
          const Icon = KIND_ICONS[s.kind];
          const agent = isAgentStep(s) ? (r?.agent ?? agentFor(s, round?.n ?? 1, run.handovers)) : null;
          const others = isAgentStep(s) ? s.agents.length - 1 : 0;
          return (
            <li key={s.id} className="flex min-w-0 items-center">
              {i ? <span aria-hidden="true" className={cx('h-px w-5 shrink-0', r ? 'bg-accent/70' : 'bg-line-strong')} /> : null}
              <div
                className={cx(
                  'flex min-w-36 flex-col gap-0.5 rounded-[var(--radius)] border px-3 py-2 transition-[border-color,background-color] duration-[var(--motion)] ease-[var(--ease)]',
                  r?.status === 'running' ? (waiting ? 'border-attention-line bg-attention-tint' : 'ade-step-running border-accent bg-accent-tint') : r?.status === 'failed' ? 'border-danger-line bg-danger-tint' : 'border-line bg-surface',
                  s.kind === 'review' && 'border-dashed',
                )}
              >
                <span className="flex items-center gap-2 text-[13px] font-semibold text-ink">
                  <Icon className="size-3.5 shrink-0 text-accent-soft" aria-hidden="true" />
                  <span className="max-w-44 truncate">{s.name}</span>
                </span>
                <span className="max-w-52 truncate text-[12px] text-ink-muted">
                  {agent ? `${agentLabel(agent.agentId)}${modelWords(agent.modelId)}${others ? `, 1 of ${others + 1}` : ''}` : s.kind === 'check' ? s.command.join(' ') : s.kind === 'backlog' ? s.path : ''}
                </span>
                <span className="flex items-center gap-1.5 text-[12px] text-ink-muted">
                  <StepStateIcon status={r?.status ?? null} />
                  {r?.status === 'running' && waiting ? 'Waits for you' : r ? STEP_WORDS[r.status] : live ? 'Waits' : 'Not run'}
                </span>
              </div>
            </li>
          );
        })}
      </ol>
      <div aria-hidden="true" className={cx('ade-loop-return', live && 'ade-loop-return-live')} />
    </div>
  );
}
