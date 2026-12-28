import type { LoopRun } from '@ade/contracts';
import { activeMs, blindLimits, countedRounds, loopSpent } from '@ade/session-core';
import { cx } from '@ade/ui';
import { motion } from 'motion/react';
import { meter } from '../../lib/motion.ts';

const minutes = (ms: number) => {
  const m = Math.floor(ms / 60_000);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
};
const tokens = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));

function Meter({ label, value, of, share, note, mirrored = false }: { label: string; value: string; of: string | null; share: number | null; note?: string | null; mirrored?: boolean }) {
  const near = share !== null && share >= 0.8;
  return (
    <div className={cx('flex min-w-0 flex-col gap-1', mirrored && 'text-right')}>
      <dt className="text-[12px] text-ink-muted">{label}</dt>
      <dd className="m-0 text-[13px] text-ink tabular-nums">
        <span className="font-semibold">{value}</span>
        {of ? <span className="text-ink-muted"> of {of}</span> : null}
        {note ? <span className="block text-[12px] text-ink-muted">{note}</span> : null}
      </dd>
      {/* Without a limit the place of the bar stays empty, so both sides of the ring line up. */}
      <div aria-hidden="true" className={cx('h-1 overflow-hidden rounded-full', share !== null && 'bg-surface-raised')}>
        {share !== null ? (
          <motion.div className={cx('h-full rounded-full', mirrored ? 'origin-right' : 'origin-left', near ? 'bg-attention' : 'bg-accent')} initial={false} animate={{ scaleX: Math.min(1, share) }} transition={meter} />
        ) : null}
      </div>
    </div>
  );
}

/** PL-22: what the loop has used of each limit, and how close it is to asking. One half on each side of the ring. */
export function LoopMeters({ run, now, half, mirrored = false }: { run: LoopRun; now: number; half: 'pace' | 'use'; /** On the left of the ring: towards it. */ mirrored?: boolean }) {
  const { stop } = run.recipe;
  const rounds = countedRounds(run);
  const ms = activeMs(run, now);
  const spent = loopSpent(run);
  const blind = blindLimits(run);
  const some = spent.partial ? 'Not every CLI reports it' : null;
  const box = 'm-0 flex w-full min-w-0 flex-col gap-5';
  if (half === 'pace')
    return (
      <dl className={box} aria-label="Limits: rounds and time">
        <Meter mirrored={mirrored} label="Rounds" value={String(rounds)} of={String(stop.rounds)} share={rounds / stop.rounds} />
        <Meter mirrored={mirrored} label="Time" value={minutes(ms)} of={minutes(stop.minutes * 60_000)} share={ms / (stop.minutes * 60_000)} />
      </dl>
    );
  return (
    <dl className={box} aria-label="Limits: progress and use">
      <Meter label="Without progress" value={String(run.stuckRounds)} of={String(stop.stuck)} share={run.stuckRounds / stop.stuck} />
      <Meter
        label="Tokens"
        value={spent.tokens === null ? 'Not reported' : tokens(spent.tokens)}
        of={stop.tokens !== null ? tokens(stop.tokens) : null}
        share={stop.tokens !== null ? (spent.tokens ?? 0) / stop.tokens : null}
        note={blind.includes('tokens') ? 'This limit cannot stop the loop' : spent.tokens !== null ? some : null}
      />
      {spent.costUsd !== null || stop.costUsd !== null ? (
        <Meter
          label="Reported cost"
          value={spent.costUsd === null ? 'Not reported' : `$${spent.costUsd.toFixed(2)}`}
          of={stop.costUsd !== null ? `$${stop.costUsd.toFixed(2)}` : null}
          share={stop.costUsd !== null ? (spent.costUsd ?? 0) / stop.costUsd : null}
          note={blind.includes('cost') ? 'This limit cannot stop the loop' : null}
        />
      ) : null}
    </dl>
  );
}
