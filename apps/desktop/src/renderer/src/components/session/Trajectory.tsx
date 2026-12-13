import { Ban, BadgeCheck, Check, ChevronLeft, ChevronRight, Pause, Play, Scissors, X } from 'lucide-react';
import { Button, cx, Spinner } from '@ade/ui';
import { buildTrajectory, stepsAsOf, trajectoryMoments, type ReasoningStepView, type TrajectoryNode, type TrajectoryOutcome, type TrajectoryState } from '@ade/session-core';
import { useEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { liveDuration } from '../../lib/format.ts';
import { Tooltip } from '../Tooltip.tsx';

/** Node size and gaps of the trajectory graph, in px. Fixed, so a node never moves once it is placed. */
const W = 150;
const H = 66;
const COL_GAP = 36;
const ROW_GAP = 10;
/** How long each moment shows during a replay. Pacing only; every transition inside stays at 160 ms. */
const REPLAY_STEP_MS = 650;

const PHASE_WORDS: Record<string, string> = {
  sample: 'Path',
  generate: 'Thought',
  score: 'Score',
  aggregate: 'Merge',
  refine: 'Refine',
  resample: 'Resample',
  mutate: 'Improve',
  select: 'Final answer',
};

const STATE_WORDS: Record<TrajectoryState, string> = {
  running: 'Now',
  done: 'Done',
  failed: 'Failed',
  pruned: 'Pruned',
  chosen: 'Chosen',
  stopped: 'Stopped',
};

const STATE_CLASSES: Record<TrajectoryState, string> = {
  running: 'ade-live-edge border-accent bg-accent-tint',
  done: 'border-line-strong bg-surface-raised',
  failed: 'border-danger-line bg-danger-tint',
  // Dimmed by colour, not opacity, so its words keep 4.5:1 contrast.
  pruned: 'border-dashed border-line bg-transparent',
  chosen: 'border-accent-soft bg-accent-tint ring-1 ring-accent-soft',
  stopped: 'border-dashed border-line-strong bg-surface',
};

/** Re-renders every `ms` while `on`, so live clocks tick; holds still otherwise. */
function useNowWhile(on: boolean, ms = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [on, ms]);
  return now;
}

/**
 * True for elements that mount after the graph's first paint, so only nodes that arrive while it is on screen grow
 * in (an opened record does not replay its entrance). Read once per element, at mount.
 */
function useArrived(after: RefObject<boolean>): boolean {
  const [arrived] = useState(() => after.current);
  return arrived;
}

function StateIcon({ state, evaluating }: { state: TrajectoryState; evaluating: boolean }) {
  const cls = 'size-3.5 shrink-0';
  switch (state) {
    case 'running':
      return <Spinner className={cx(cls, 'text-accent-soft')} label={evaluating ? 'Evaluating' : 'Running'} />;
    case 'done':
      return <Check className={cx(cls, 'text-ink-muted')} aria-hidden="true" />;
    case 'chosen':
      return <BadgeCheck className={cx(cls, 'text-accent-soft')} aria-hidden="true" />;
    case 'pruned':
      return <Scissors className={cx(cls, 'text-ink-muted')} aria-hidden="true" />;
    case 'failed':
      return <X className={cx(cls, 'text-danger')} aria-hidden="true" />;
    case 'stopped':
      return <Ban className={cx(cls, 'text-ink-muted')} aria-hidden="true" />;
  }
}

function nodeWords(n: TrajectoryNode): string {
  const score = n.score !== null ? `${n.score}/10` : '';
  if (n.state === 'running') return n.evaluating ? 'Evaluating' : 'Now';
  if (n.state === 'chosen') return ['Chosen', score].filter(Boolean).join(' · ');
  if (n.state === 'done') return n.final ? ['Final answer', score].filter(Boolean).join(' · ') : score || 'Done';
  if (n.state === 'pruned') return ['Pruned', score].filter(Boolean).join(' · ');
  return STATE_WORDS[n.state];
}

function GraphNode({ node, now, after }: { node: TrajectoryNode; now: number; after: RefObject<boolean> }) {
  const arrived = useArrived(after);
  const words = nodeWords(node);
  const clock = node.state === 'running' && node.activeSince !== null ? liveDuration(now - node.activeSince) : null;
  return (
    <li
      aria-label={`${node.label}: ${words}`}
      aria-current={node.state === 'running' ? 'step' : undefined}
      className={cx(
        'absolute flex flex-col justify-between gap-0.5 rounded-[var(--radius)] border px-2 py-1.5 text-left transition-[border-color,background-color,opacity] duration-[var(--motion)] ease-[var(--ease)]',
        STATE_CLASSES[node.state],
        arrived && 'ade-node-in',
      )}
      style={{ left: node.column * (W + COL_GAP), top: node.row * (H + ROW_GAP), width: W, height: H }}
      data-state={node.state}
    >
      <span className="flex items-center gap-1 text-[11px] leading-4 font-semibold tracking-[0.06em] text-ink-muted uppercase" aria-hidden="true">
        {PHASE_WORDS[node.phase] ?? node.phase}
      </span>
      <Tooltip label={node.label}><span className={cx('truncate text-[12px] leading-4 font-semibold', node.state === 'failed' ? 'text-danger' : node.state === 'pruned' ? 'text-ink-muted' : 'text-ink')} aria-hidden="true">
        {node.label}
      </span></Tooltip>
      <span className={cx('flex items-center gap-1 text-[11px] leading-4', node.state === 'running' || node.state === 'chosen' ? 'text-accent-soft' : 'text-ink-muted', node.state === 'failed' && 'font-semibold text-danger')} aria-hidden="true">
        <StateIcon state={node.state} evaluating={node.evaluating} />
        <span className="truncate">{words}</span>
        {clock ? <span className="ml-auto font-mono tabular-nums">{clock}</span> : null}
      </span>
    </li>
  );
}

function GraphEdge({ d, live, onPath, dim, after }: { d: string; live: boolean; onPath: boolean; dim: boolean; after: RefObject<boolean> }) {
  const arrived = useArrived(after);
  return (
    <path
      d={d}
      fill="none"
      className={cx(live && 'ade-flow', arrived && 'ade-edge-in')}
      style={live ? ({ '--flow': '1.1s' } as CSSProperties) : undefined}
      stroke={live ? 'var(--accent)' : onPath ? 'var(--accent-soft)' : 'var(--line-strong)'}
      strokeWidth={live || onPath ? 2 : 1.25}
      strokeOpacity={dim ? 0.4 : 1}
    />
  );
}

/**
 * GN-03: the reasoning trajectory, live. The graph of thoughts grows as steps arrive; the step working now has a
 * turning violet edge and an edge flowing into it, finished thoughts settle with their score, pruned ones dim and say
 * so. A finished run stays as a record that can be replayed or stepped through moment by moment.
 */
export function Trajectory({ steps, plannedCalls, outcome }: { steps: ReasoningStepView[]; plannedCalls: number; outcome: TrajectoryOutcome }) {
  const moments = useMemo(() => trajectoryMoments(steps), [steps]);
  const finished = outcome !== null;
  // Replay: an index into `moments`, or null for the run as it stands.
  const [cursor, setCursor] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const live = !finished && cursor === null;
  const now = useNowWhile(live);
  const after = useRef(false);
  useEffect(() => {
    after.current = true;
  }, []);

  useEffect(() => {
    if (!playing) return;
    const t = setTimeout(() => {
      const next = (cursor ?? -1) + 1;
      if (next >= moments.length - 1) {
        setPlaying(false);
        setCursor(null);
      } else setCursor(next);
    }, REPLAY_STEP_MS);
    return () => clearTimeout(t);
  }, [playing, cursor, moments.length]);
  // A run that starts again (or new steps while replaying a live run) ends the replay.
  useEffect(() => {
    if (!finished) {
      setCursor(null);
      setPlaying(false);
    }
  }, [finished]);

  const shownSteps = useMemo(() => (cursor === null ? steps : stepsAsOf(steps, moments[cursor]!)), [steps, moments, cursor]);
  const shownOutcome = cursor === null ? outcome : null;
  const traj = useMemo(() => buildTrajectory(shownSteps, plannedCalls, shownOutcome), [shownSteps, plannedCalls, shownOutcome]);
  const full = useMemo(() => buildTrajectory(steps, plannedCalls, outcome), [steps, plannedCalls, outcome]);
  const clockNow = cursor === null ? now : moments[cursor]!;
  if (!steps.length && finished) return null;

  // A replay keeps the finished graph's size, so the card never changes height (and the timeline never jumps) while it plays.
  const cols = Math.max(traj.columns, cursor === null ? 0 : full.columns);
  const rows = Math.max(traj.rows, cursor === null ? 0 : full.rows);
  const width = Math.max(W, cols * W + Math.max(0, cols - 1) * COL_GAP);
  const height = Math.max(H, rows * H + Math.max(0, rows - 1) * ROW_GAP);
  const pos = new Map(traj.nodes.map((n) => [n.id, { x: n.column * (W + COL_GAP), y: n.row * (H + ROW_GAP) }]));
  const pruned = new Set(traj.nodes.filter((n) => n.state === 'pruned').map((n) => n.id));
  const oldest = traj.active.reduce<number | null>((m, n) => (n.activeSince !== null && (m === null || n.activeSince < m) ? n.activeSince : m), null);
  const canReplay = finished && moments.length > 1;
  const replaying = cursor !== null;

  return (
    <div className="flex flex-col gap-2" data-testid="trajectory">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px]">
        {live && traj.active.length ? <span className="size-1.5 shrink-0 rounded-full bg-accent ade-pulse" aria-hidden="true" /> : null}
        <p className={cx('m-0 min-w-0', live ? 'font-semibold text-ink' : 'text-ink-muted')} role="status" aria-live="polite" aria-label="Reasoning progress now">
          {replaying ? `Replay, moment ${cursor + 1} of ${moments.length} · ` : ''}
          {traj.line}
        </p>
        {oldest !== null && (live || replaying) ? <span className="font-mono text-ink-muted tabular-nums">· {liveDuration(clockNow - oldest)}</span> : null}
      </div>
      {traj.nodes.length ? (
        <div className="overflow-x-auto rounded-[var(--radius-small)] bg-bg p-3">
          <div className="relative" style={{ width, height }}>
            <svg className="pointer-events-none absolute inset-0" width={width} height={height} aria-hidden="true">
              {traj.edges.map((e) => {
                const a = pos.get(e.from);
                const b = pos.get(e.to);
                if (!a || !b) return null;
                const x1 = a.x + W;
                const y1 = a.y + H / 2;
                const x2 = b.x;
                const y2 = b.y + H / 2;
                const mid = (x1 + x2) / 2;
                return <GraphEdge key={`${e.from}-${e.to}`} d={`M ${x1} ${y1} C ${mid} ${y1}, ${mid} ${y2}, ${x2} ${y2}`} live={e.live} onPath={e.onPath} dim={pruned.has(e.from) || pruned.has(e.to)} after={after} />;
              })}
            </svg>
            <ol className="m-0 list-none p-0" aria-label="Reasoning graph">
              {traj.nodes.map((n) => (
                <GraphNode key={n.id} node={n} now={clockNow} after={after} />
              ))}
            </ol>
          </div>
        </div>
      ) : null}
      {canReplay ? (
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Replay the reasoning">
          <Button
            size="dense"
            variant="ghost"
            icon={playing ? <Pause className="size-3.5" aria-hidden="true" /> : <Play className="size-3.5" aria-hidden="true" />}
            onClick={() => {
              if (playing) return setPlaying(false);
              if (cursor === null || cursor >= moments.length - 1) setCursor(0);
              setPlaying(true);
            }}
          >
            {playing ? 'Pause' : 'Replay'}
          </Button>
          <Button size="dense" variant="ghost" icon={<ChevronLeft className="size-3.5" aria-hidden="true" />} disabled={cursor === 0} onClick={() => (setPlaying(false), setCursor((c) => Math.max(0, (c ?? moments.length - 1) - 1)))}>
            Previous moment
          </Button>
          <Button
            size="dense"
            variant="ghost"
            icon={<ChevronRight className="size-3.5" aria-hidden="true" />}
            disabled={cursor === null}
            onClick={() => (setPlaying(false), setCursor((c) => (c === null || c + 1 >= moments.length - 1 ? null : c + 1)))}
          >
            Next moment
          </Button>
          <label className="flex min-w-40 flex-1 items-center gap-2 text-[12px] text-ink-muted">
            <span className="shrink-0">Moment</span>
            <input
              type="range"
              min={0}
              max={moments.length - 1}
              value={cursor ?? moments.length - 1}
              onChange={(e) => {
                setPlaying(false);
                const v = Number(e.target.value);
                setCursor(v >= moments.length - 1 ? null : v);
              }}
              className="flex-1 accent-[var(--accent)]"
              aria-valuetext={`Moment ${(cursor ?? moments.length - 1) + 1} of ${moments.length}`}
            />
          </label>
          {replaying ? (
            <Button size="dense" variant="ghost" onClick={() => (setPlaying(false), setCursor(null))}>
              Show the result
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
