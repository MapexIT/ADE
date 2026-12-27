import type { LoopRun } from '@ade/contracts';
import { Button, Card } from '@ade/ui';
import { CirclePause, GitPullRequestArrow, Play, Send, Square } from 'lucide-react';
import { useEffect, useState } from 'react';
import { host } from '../../lib/bridge.ts';
import { attempt, useStore } from '../../lib/store.ts';
import { inputClass } from '../Modal.tsx';
import { openSession } from './LoopLedger.tsx';

/** Stops the loop for good after a question that says what is lost. */
export function askToStop(run: LoopRun) {
  useStore.getState().set({
    confirm: {
      title: `Stop "${run.recipe.name}"?`,
      body: 'Its sessions and their worktrees are discarded, each with a patch kept for 30 days. The rounds stay on this page until you delete the loop.',
      confirmLabel: 'Stop and discard the work',
      cancelLabel: 'Keep it',
      danger: true,
      onConfirm: () => void attempt(() => host.call('loops.stop', { runId: run.id })),
    },
  });
}

/** PL-22: pausing a running loop. After the round by default, because a round cut off is paid for and not kept. */
export function RunningControls({ run }: { run: LoopRun }) {
  const [busy, setBusy] = useState(false);
  const pause = (now: boolean) => {
    setBusy(true);
    void attempt(() => host.call('loops.pause', { runId: run.id, now })).finally(() => setBusy(false));
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button size="dense" aria-pressed={run.pauseAfter} icon={<CirclePause className="size-4" aria-hidden="true" />} onClick={() => pause(false)}>
        {run.nextAt ? 'Pause' : run.pauseAfter ? 'Go on after this round' : 'Pause after this round'}
      </Button>
      {!run.nextAt ? (
        <Button size="dense" variant="ghost" busy={busy} icon={<Square className="size-4" aria-hidden="true" />} onClick={() => pause(true)}>
          Pause now, drop this round
        </Button>
      ) : null}
      {run.pauseAfter ? <span className="text-[13px] text-ink-muted">Pauses when this round is over.</span> : null}
    </div>
  );
}

const LIMITS = { rounds: 'rounds', minutes: 'minutes', cost: 'costUsd', tokens: 'tokens' } as const;

/** PL-22: what to do with a paused loop: more of what ran out, a word for the next round, or take the work as it is. */
export function PausedPanel({ run }: { run: LoopRun }) {
  const kind = run.reason?.kind;
  const limit = kind && kind in LIMITS ? LIMITS[kind as keyof typeof LIMITS] : null;
  const { stop } = run.recipe;
  const suggested = limit === 'rounds' ? Math.min(stop.rounds, 5) : limit === 'minutes' ? 60 : limit === 'costUsd' ? (stop.costUsd ?? 1) : (stop.tokens ?? 100_000);
  const [amount, setAmount] = useState(suggested);
  const [fresh, setFresh] = useState(kind === 'stuck' || kind === 'repeating');
  const [steer, setSteer] = useState(run.steer ?? '');
  const [busy, setBusy] = useState<'resume' | 'finish' | null>(null);
  const continues = run.recipe.steps.some((s) => (s.kind === 'work' || s.kind === 'review') && s.memory === 'continue');
  const act = (what: 'resume' | 'finish') => {
    setBusy(what);
    void attempt(() =>
      what === 'finish'
        ? host.call('loops.finish', { runId: run.id })
        : host.call('loops.resume', { runId: run.id, rounds: 0, minutes: 0, costUsd: 0, tokens: 0, ...(limit ? { [limit]: amount } : {}), fresh: continues && fresh, steer: steer.trim() || null }),
    ).finally(() => setBusy(null));
  };
  const something = run.headCommit !== run.baseCommit && !!run.keptSessionId;
  return (
    <Card className="flex flex-col gap-3 border-attention-line p-4" data-testid="loop-paused">
      <label className="flex flex-col gap-1 text-[12px] text-ink-muted">
        {kind === 'stuck' || kind === 'repeating' ? 'What is it missing? The next round is told this.' : 'Tell the next round (optional)'}
        <textarea rows={2} maxLength={2000} className={inputClass} value={steer} onChange={(e) => setSteer(e.target.value)} />
      </label>
      <div className="flex flex-wrap items-end gap-3">
        {limit ? (
          <label className="flex w-40 flex-col gap-1 text-[12px] text-ink-muted">
            {limit === 'costUsd' ? 'More US dollars' : `More ${limit}`}
            <input type="number" min={limit === 'costUsd' ? 0.01 : 1} step={limit === 'costUsd' ? 'any' : 1} className={`${inputClass} min-h-9`} value={amount} onChange={(e) => setAmount(limit === 'costUsd' ? Math.max(0, Number(e.target.value)) : Math.max(1, Math.round(Number(e.target.value) || 1)))} />
          </label>
        ) : null}
        {continues ? (
          <label className="flex min-h-9 items-center gap-2 text-[13px]">
            <input type="checkbox" className="size-4 accent-[var(--accent)]" checked={fresh} onChange={(e) => setFresh(e.target.checked)} />
            Begin new conversations
          </label>
        ) : null}
        <Button variant="primary" size="dense" busy={busy === 'resume'} disabled={busy !== null} icon={<Play className="size-4" aria-hidden="true" />} onClick={() => act('resume')}>
          Resume
        </Button>
        {something ? (
          <>
            <Button size="dense" icon={<GitPullRequestArrow className="size-4" aria-hidden="true" />} onClick={() => openSession(run.keptSessionId!, 'review')}>
              See the work so far
            </Button>
            <Button size="dense" busy={busy === 'finish'} disabled={busy !== null} onClick={() => act('finish')}>
              Finish with this work
            </Button>
          </>
        ) : null}
        <Button size="dense" variant="ghost" onClick={() => askToStop(run)}>
          Stop
        </Button>
      </div>
      {something ? <p className="m-0 text-[12px] text-ink-muted">You can also change files in the session’s worktree. Resume goes on from them.</p> : null}
    </Card>
  );
}

/** PL-22: a word for the next round while the loop runs; it does not disturb the agent at work. */
export function SteerField({ run }: { run: LoopRun }) {
  const [text, setText] = useState(run.steer ?? '');
  useEffect(() => setText(run.steer ?? ''), [run.steer]);
  const send = () => void attempt(() => host.call('loops.steer', { runId: run.id, text: text.trim() || null }));
  const saved = !!run.steer && run.steer === text.trim();
  return (
    <form
      className="flex max-w-3xl items-end gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      <label className="flex min-w-0 flex-1 flex-col gap-1 text-[12px] text-ink-muted">
        {saved ? 'The next round is told' : 'Tell the next round'}
        <input className={`${inputClass} min-h-9`} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} />
      </label>
      <Button type="submit" size="dense" disabled={text.trim() === (run.steer ?? '')} icon={<Send className="size-4" aria-hidden="true" />}>
        {run.steer && !text.trim() ? 'Take back' : 'Save'}
      </Button>
    </form>
  );
}
