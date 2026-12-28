import type { LoopRound, LoopRun, LoopStepResult } from '@ade/contracts';
import { OUTCOME_WORDS } from '@ade/session-core';
import { Badge, Button, Card, cx } from '@ade/ui';
import { ChevronRight, MessagesSquare, Undo2 } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useState } from 'react';
import { agentLabel, liveDuration } from '../../lib/format.ts';
import { layoutTransition, listItem } from '../../lib/motion.ts';
import { openSession as showSession } from '../../lib/open-session.ts';
import { useStore } from '../../lib/store.ts';
import { StepStateIcon, STEP_WORDS } from './LoopRing.tsx';

const TONE: Record<LoopRound['outcome'], 'neutral' | 'accent' | 'ok' | 'danger'> = { running: 'accent', passed: 'ok', 'not-yet': 'neutral', reverted: 'danger', interrupted: 'neutral' };

export const openSession = (sessionId: string, tab: 'sessions' | 'review' = 'sessions') => void showSession(sessionId, null, tab);

function StepRow({ step, now }: { step: LoopStepResult; now: number }) {
  const sessions = useStore((s) => s.sessions);
  // What it learned is in the notes, and the state next to the name already says "Passed".
  const summary = step.summary.replace(/^.*LEARNED\s*[*_`]*\s*:.*$/gim, '').trim().replace(/^Passed\.$/, '');
  const took = (step.endedAt ? Date.parse(step.endedAt) : now) - Date.parse(step.startedAt);
  return (
    <li className="flex flex-col gap-1 border-t border-line py-2 first:border-t-0">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px]">
        <StepStateIcon status={step.status} />
        <span className="font-semibold text-ink">{step.name}</span>
        <span className="text-ink-muted">
          {STEP_WORDS[step.status]}
          {step.agent ? ` · ${agentLabel(step.agent.agentId)}${step.agent.modelId ? ` · ${step.agent.modelId}` : ''}` : ''}
          {step.status !== 'skipped' ? ` · ${liveDuration(Math.max(0, took))}` : ''}
        </span>
        {step.sessionId && sessions[step.sessionId] ? (
          <Button size="dense" variant="ghost" className="ml-auto" icon={<MessagesSquare className="size-4" aria-hidden="true" />} onClick={() => openSession(step.sessionId!)}>
            Open session
          </Button>
        ) : null}
      </div>
      {summary ? <p className="m-0 line-clamp-6 pl-5.5 text-[13px] break-words whitespace-pre-wrap text-ink-muted">{summary}</p> : null}
      {step.output && (step.status === 'failed' || step.value !== null) ? (
        <pre tabIndex={0} aria-label={`The end of the output of ${step.name}`} className="m-0 ml-5.5 max-h-48 overflow-auto rounded-[var(--radius)] border border-line bg-surface-sunken p-3 font-mono text-[12px] whitespace-pre-wrap text-ink-muted">
          {step.output}
        </pre>
      ) : null}
    </li>
  );
}

function RoundCard({ run, round, open, onToggle, onGoBack, now }: { run: LoopRun; round: LoopRound; open: boolean; onToggle: () => void; onGoBack: (n: number) => void; now: number }) {
  const bodyId = `loop-round-${run.id}-${round.n}`;
  const running = round.outcome === 'running';
  const here = !!round.commit && round.commit === run.headCommit;
  return (
    <Card className={cx('overflow-hidden', running && 'border-accent/60')}>
      <button type="button" aria-expanded={open} aria-controls={bodyId} onClick={onToggle} className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5 text-left transition-colors duration-[var(--motion-fast)] hover:bg-surface-raised/60">
        <ChevronRight className={cx('size-4 shrink-0 text-ink-muted transition-transform duration-[var(--motion)] ease-[var(--ease)]', open && 'rotate-90')} aria-hidden="true" />
        <span className="w-18 shrink-0 font-semibold text-ink tabular-nums">Round {round.n}</span>
        <Badge tone={TONE[round.outcome]} className="shrink-0">
          {OUTCOME_WORDS[round.outcome]}
        </Badge>
        <span className="min-w-0 flex-1 truncate text-[13px] text-ink-muted max-[1240px]:order-last max-[1240px]:basis-full max-[1240px]:pl-7">{running ? (round.steps.find((s) => s.status === 'running')?.name ?? 'Getting ready') : round.why}</span>
        {here && round.outcome !== 'reverted' ? <Badge tone="accent" className="shrink-0">Current files</Badge> : null}
        {round.dropped && !here ? <Badge className="shrink-0">Left behind</Badge> : null}
        <span className="shrink-0 text-[12px] text-ink-muted tabular-nums">{running ? '' : `${round.files} ${round.files === 1 ? 'file' : 'files'}, +${round.added} −${round.removed}`}</span>
      </button>
      {open ? (
        <div id={bodyId} className="ade-item-in flex flex-col gap-2 border-t border-line px-4 py-2">
          {!running && round.why.length > 60 ? <p className="m-0 pt-1 text-[13px] text-ink">{round.why}</p> : null}
          {round.steer ? <p className="m-0 text-[13px] text-ink-muted">You told this round: {round.steer}</p> : null}
          {round.restored.length ? <p className="m-0 text-[13px] text-ink">Protected files an agent changed, put back before the checks: {round.restored.join(', ')}</p> : null}
          {round.checkFiles.length ? <p className="m-0 text-[13px] text-ink">Files that decide how checks run were changed, so look at them: {round.checkFiles.join(', ')}</p> : null}
          <ul className="m-0 flex list-none flex-col p-0">
            {round.steps.map((s) => (
              <StepRow key={s.stepId} step={s} now={now} />
            ))}
          </ul>
          {run.status === 'paused' && round.commit && !here ? (
            <Button size="dense" className="self-start" icon={<Undo2 className="size-4" aria-hidden="true" />} onClick={() => onGoBack(round.n)}>
              Go on from these files
            </Button>
          ) : null}
        </div>
      ) : null}
    </Card>
  );
}

/** PL-22: every round with what it did, how it was judged and why. The newest is first and open. */
export function LoopLedger({ run, now, onGoBack }: { run: LoopRun; now: number; onGoBack: (n: number) => void }) {
  const [toggled, setToggled] = useState<Record<number, boolean>>({});
  const newest = run.rounds.at(-1)?.n;
  return (
    <ol className="m-0 flex list-none flex-col gap-2 p-0" aria-label="Rounds" data-testid="loop-ledger">
      <AnimatePresence initial={false}>
        {run.rounds.toReversed().map((r) => (
          <motion.li key={r.n} layout="position" variants={listItem} initial="initial" animate="animate" exit="exit" transition={{ layout: layoutTransition }}>
            <RoundCard run={run} round={r} now={now} open={toggled[r.n] ?? r.n === newest} onToggle={() => setToggled((t) => ({ ...t, [r.n]: !(t[r.n] ?? r.n === newest) }))} onGoBack={onGoBack} />
          </motion.li>
        ))}
      </AnimatePresence>
      {run.baseline ? (
        <li className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-[var(--radius-card)] border border-dashed border-line px-3 py-2 text-[13px] text-ink-muted">
          <span className="font-semibold text-ink">Before the first round</span>
          {run.baseline.map((b) => (
            <span key={b.stepId} className="flex items-center gap-1.5">
              <StepStateIcon status={b.status} />
              {b.name}: {b.summary}
              {b.output && b.value !== null ? <code className="max-w-80 truncate font-mono text-[12px]">{b.output.trimEnd().split('\n').at(-1)}</code> : null}
            </span>
          ))}
          {run.status === 'paused' && run.headCommit !== run.baseCommit ? (
            <Button size="dense" variant="ghost" className="ml-auto" icon={<Undo2 className="size-4" aria-hidden="true" />} onClick={() => onGoBack(0)}>
              Go on from here
            </Button>
          ) : null}
        </li>
      ) : null}
    </ol>
  );
}
