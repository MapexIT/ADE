import type { LoopRun } from '@ade/contracts';
import { Tooltip } from '../Tooltip.tsx';
import { useBox } from './LoopStage.tsx';

const H = 96;
const PAD = 14;
const nice = (n: number) => String(Math.round(n * 1000) / 1000);

/**
 * PL-22: the measured number over the rounds. Kept rounds are joined by a line; one taken back is a hollow mark off it.
 * The target is a dashed line. Every value is also in the ledger.
 */
export function LoopTrend({ run }: { run: LoopRun }) {
  const [ref, box] = useBox<HTMLElement>();
  const W = Math.max(320, box.w);
  const step = run.recipe.steps.find((s) => s.kind === 'check' && s.metric);
  if (step?.kind !== 'check' || !step.metric) return null;
  const at = (steps: LoopRun['rounds'][number]['steps'] | null) => steps?.find((s) => s.stepId === step.id)?.value ?? null;
  const points = [{ n: 0, value: at(run.baseline), kept: true }, ...run.rounds.map((r) => ({ n: r.n, value: at(r.steps), kept: r.outcome !== 'reverted' && r.outcome !== 'interrupted' }))].filter((p): p is { n: number; value: number; kept: boolean } => p.value !== null);
  if (points.length < 2) return null;
  const { target } = step.metric;
  const values = [...points.map((p) => p.value), ...(target !== null ? [target] : [])];
  const [lo, hi] = [Math.min(...values), Math.max(...values)];
  const y = (v: number) => (hi === lo ? H / 2 : H - PAD - ((v - lo) / (hi - lo)) * (H - PAD * 2));
  const last = points.at(-1)!.n;
  const x = (n: number) => PAD + (n / Math.max(1, last)) * (W - PAD * 2);
  const kept = points.filter((p) => p.kept);
  return (
    <figure ref={ref} className="m-0 flex w-full shrink-0 flex-col gap-1">
      <figcaption className="text-[12px] text-ink-muted">
        {step.name}: from {nice(points[0]!.value)} to {run.best !== null ? nice(run.best) : nice(kept.at(-1)!.value)}, {step.metric.better} is better{target !== null ? `, target ${nice(target)}` : ''}
      </figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-24 w-full" role="img" aria-label={points.map((p) => `${p.n ? `round ${p.n}` : 'before'}: ${nice(p.value)}${p.kept ? '' : ', taken back'}`).join('; ')}>
        {target !== null ? <line x1={PAD} x2={W - PAD} y1={y(target)} y2={y(target)} stroke="var(--line-control)" strokeDasharray="4 4" /> : null}
        <polyline points={kept.map((p) => `${x(p.n)},${y(p.value)}`).join(' ')} fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinejoin="round" />
        {points.map((p) => (
          <Tooltip key={p.n} label={`${p.n ? `Round ${p.n}` : 'Before the first round'}: ${nice(p.value)}${p.kept ? '' : ', taken back'}`}>
            <g>
              <circle cx={x(p.n)} cy={y(p.value)} r="11" fill="transparent" />
              <circle cx={x(p.n)} cy={y(p.value)} r="4" fill={p.kept ? 'var(--accent-soft)' : 'var(--bg)'} stroke={p.kept ? 'var(--bg)' : 'var(--danger-line)'} strokeWidth="1.5" />
            </g>
          </Tooltip>
        ))}
      </svg>
    </figure>
  );
}
