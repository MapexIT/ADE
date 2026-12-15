import { BENCH_NO_LAND, type BenchAttempt, type BenchCompare, type BenchRun } from '@ade/contracts';
import { attemptOutcome, configLabel, outcomeCounts } from '@ade/session-core';
import { Button } from '@ade/ui';
import { Columns2, GitFork, GitPullRequest, MessagesSquare, Upload, X } from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';
import { useId, useState } from 'react';
import { evidenceLines } from '../../lib/bench.ts';
import { host } from '../../lib/bridge.ts';
import { attempt as tryIt, useStore } from '../../lib/store.ts';
import { inputClass, Modal } from '../Modal.tsx';
import type { CellKey } from './BenchMatrix.tsx';
import { Tooltip } from '../Tooltip.tsx';

/** HI-16: the evidence behind one cell: how often each outcome happened, then every attempt with its numbers in words. */
export function BenchEvidence({ run, cell, onClose }: { run: BenchRun; cell: CellKey; onClose: () => void }) {
  const reduce = useReducedMotion();
  const task = run.tasks.find((t) => t.sessionId === cell.taskId);
  const config = run.configs.find((c) => c.key === cell.configKey);
  const attempts = run.attempts.filter((a) => a.taskId === cell.taskId && a.configKey === cell.configKey);
  const counts = outcomeCounts(attempts);
  const headingId = useId();
  if (!task || !config) return null;
  return (
    <motion.aside
      aria-labelledby={headingId}
      data-testid="bench-evidence"
      initial={reduce ? false : { opacity: 0, x: 16 }}
      animate={{ opacity: 1, x: 0 }}
      exit={reduce ? { opacity: 0 } : { opacity: 0, x: 16 }}
      transition={{ duration: reduce ? 0 : 0.16, ease: 'easeOut' }}
      className="flex w-(--rail) shrink-0 flex-col border-l border-line bg-surface"
    >
      <div className="flex items-start gap-2 border-b border-line px-4 py-3">
        <div className="min-w-0 flex-1">
          <h2 id={headingId} className="m-0 text-[13px] font-semibold">
            {task.title}
          </h2>
          <p className="m-0 text-[12px] text-ink-muted">{configLabel(config)}</p>
        </div>
        <Tooltip label="Close evidence">
          <Button size="icon" variant="ghost" aria-label="Close evidence" icon={<X className="size-4" aria-hidden="true" />} onClick={onClose} />
        </Tooltip>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-3">
        {attempts.length > 1 ? (
          <ul className="m-0 flex list-none flex-col gap-0.5 p-0 text-[13px]" aria-label="How often each outcome happened">
            {counts.map(([o, n]) => (
              <li key={o}>
                {o}: {n} of {attempts.length} runs
              </li>
            ))}
          </ul>
        ) : null}
        {run.options.followUps && task.followUps ? <p className="m-0 text-[12px] text-ink-muted">Follow-ups replayed, not reactive.</p> : null}
        {attempts.map((a) => (
          <AttemptCard key={a.id} run={run} attempt={a} many={attempts.length > 1} />
        ))}
      </div>
    </motion.aside>
  );
}

function AttemptCard({ run, attempt, many }: { run: BenchRun; attempt: BenchAttempt; many: boolean }) {
  const set = useStore((s) => s.set);
  const selectSession = useStore((s) => s.selectSession);
  const [compare, setCompare] = useState<BenchCompare | null>(null);
  const [forking, setForking] = useState(false);
  const [prompt, setPrompt] = useState('Carry on from where the bench attempt stopped.');
  const promptId = useId();
  const noLandId = useId();
  const open = () => {
    if (!attempt.sessionId) return;
    selectSession(attempt.sessionId);
    set({ tab: 'sessions' });
  };
  return (
    <section className="flex flex-col gap-2 rounded-[var(--radius)] border border-line px-3 py-2" aria-label={many ? `Run ${attempt.repeat}` : 'Attempt'}>
      <h3 className="m-0 text-[13px] font-semibold">
        {many ? `Run ${attempt.repeat}: ` : ''}
        {attemptOutcome(attempt)}
      </h3>
      <dl className="m-0 grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-x-3 gap-y-1 text-[12px]">
        {evidenceLines(attempt).map((l) => (
          <div key={l.label} className="contents">
            <dt className="text-ink-muted">{l.label}</dt>
            <dd className="m-0 break-words text-ink">{l.value}</dd>
          </div>
        ))}
      </dl>
      <div className="flex flex-wrap gap-2">
        <Button size="dense" icon={<MessagesSquare className="size-4" aria-hidden="true" />} disabled={!attempt.sessionId} onClick={open}>
          Open
        </Button>
        <Button
          size="dense"
          icon={<Columns2 className="size-4" aria-hidden="true" />}
          disabled={!attempt.score}
          onClick={() => void tryIt(async () => setCompare(await host.call('bench.compare', { runId: run.id, attemptId: attempt.id })))}
        >
          Compare with landed
        </Button>
        <Button size="dense" icon={<GitFork className="size-4" aria-hidden="true" />} disabled={!attempt.score} aria-expanded={forking} onClick={() => setForking((f) => !f)}>
          Fork as a session
        </Button>
      </div>
      {forking ? (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={promptId} className="text-[12px] font-semibold text-ink-muted">
            First prompt for the new session
          </label>
          <textarea id={promptId} rows={3} className={`${inputClass} py-2`} value={prompt} onChange={(e) => setPrompt(e.target.value)} />
          <div>
            <Button
              size="dense"
              variant="primary"
              disabled={!prompt.trim()}
              onClick={() =>
                void tryIt(async () => {
                  const s = await host.call('bench.fork', { runId: run.id, attemptId: attempt.id, prompt });
                  setForking(false);
                  selectSession(s.id);
                  set({ tab: 'sessions' });
                })
              }
            >
              Start the session
            </Button>
          </div>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="dense" variant="ghost" disabled aria-describedby={noLandId} icon={<Upload className="size-4" aria-hidden="true" />}>
          Land
        </Button>
        <Button size="dense" variant="ghost" disabled aria-describedby={noLandId} icon={<GitPullRequest className="size-4" aria-hidden="true" />}>
          Pull request
        </Button>
        <span id={noLandId} className="text-[12px] text-ink-muted">
          {BENCH_NO_LAND}
        </span>
      </div>
      <Modal open={!!compare} onOpenChange={(o) => !o && setCompare(null)} wide title="Compare with landed" description="This attempt’s changes and the patch that landed, both against the task’s base.">
        {compare ? (
          <div className="grid min-h-0 grid-cols-1 gap-3 lg:grid-cols-2">
            <PatchView title="This attempt" text={compare.attempt} />
            <PatchView title="What landed" text={compare.landed} />
            {compare.truncated ? <p className="m-0 text-[12px] text-ink-muted lg:col-span-2">A patch was too long and is cut short.</p> : null}
          </div>
        ) : null}
      </Modal>
    </section>
  );
}

function PatchView({ title, text }: { title: string; text: string }) {
  return (
    <section className="flex min-w-0 flex-col gap-1" aria-label={title}>
      <h3 className="m-0 text-[13px] font-semibold">{title}</h3>
      <pre className="m-0 max-h-[55vh] overflow-auto rounded-[var(--radius)] border border-line bg-surface-sunken p-2 font-mono text-[12px] whitespace-pre text-ink">
        {text || 'No changes.'}
      </pre>
    </section>
  );
}
