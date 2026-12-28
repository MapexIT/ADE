import type { LoopRun, LoopStep, LoopStepResult } from '@ade/contracts';
import { agentFor, countedRounds, isAgentStep, OUTCOME_WORDS } from '@ade/session-core';
import { cx, Spinner } from '@ade/ui';
import { Check, CirclePause, Circle, CircleStop, Eye, Flag, Hammer, ListChecks, MessageCircleQuestion, SkipForward, TerminalSquare, X, type LucideIcon } from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useAnimations } from '../../lib/animations.ts';
import { agentLabel, liveDuration } from '../../lib/format.ts';
import { arcPath, onRing, placeAt, RING, ringScene, stepAngle, stepPoint, type RingMode } from '../../lib/loop-ring.ts';
import { ringSpring, transition } from '../../lib/motion.ts';
import { SceneCanvas } from '../ambient/SceneCanvas.tsx';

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

export interface RingNode {
  id: string;
  kind: LoopStep['kind'];
  name: string;
  /** Who or what it is, under the name. */
  line: string;
  status?: LoopStepResult['status'] | null;
  /** The state in words; null shows none. */
  word?: string | null;
}

const TAU = Math.PI * 2;

/**
 * PL-22: a loop drawn as a loop. The steps sit on a ring in the order they run and glide when that changes; the light on
 * it shows what the loop does. Everything the light says is also in words, and without animations the ring is still.
 */
export function LoopRing({ scale = 1, nodes, mode, active = -1, lit = 0, core, segments, selected, onPick, pickLabel, onReorder, testId }: {
  /** 1 is the size it is drawn for. */
  scale?: number;
  nodes: readonly RingNode[];
  mode: RingMode;
  /** The step at work. */
  active?: number;
  /** How much of the ring is behind it in this round, 0 to 1. */
  lit?: number;
  /** What the middle says. */
  core: ReactNode;
  segments?: ReactNode;
  selected?: string | null;
  onPick?: (id: string) => void;
  pickLabel?: (n: RingNode) => string | null;
  /** A step dragged to another place in the round. */
  onReorder?: (id: string, to: number) => void;
  testId?: string;
}) {
  const on = useAnimations((a) => a.on);
  const still = useReducedMotion();
  const n = nodes.length;
  // The burst of a reached goal plays when it is reached, not when an old loop is opened.
  const before = useRef(mode);
  const since = useRef(-1e6);
  if (before.current !== mode) {
    if (mode === 'done' && before.current !== 'idle') since.current = performance.now() / 1000;
    before.current = mode;
  }
  const scene = useMemo(() => ringScene({ n, mode, active, since: since.current }), [n, mode, active]);
  const stage = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ id: string; angle: number } | null>(null);
  // Steps that were not here before fly out one after the other.
  const seen = useRef(new Set<string>());
  useEffect(() => {
    seen.current = new Set(nodes.map((s) => s.id));
  }, [nodes]);
  const press = useRef<{ id: string; x: number; y: number; moved: boolean } | null>(null);

  const follow = (e: React.PointerEvent, id: string, index: number) => {
    const p = press.current;
    const box = stage.current?.getBoundingClientRect();
    if (!onReorder || !p || p.id !== id || !box) return;
    if (!p.moved && Math.hypot(e.clientX - p.x, e.clientY - p.y) < 6) return;
    p.moved = true;
    const zoom = box.width / RING.w;
    const at = { x: (e.clientX - box.left) / zoom, y: (e.clientY - box.top) / zoom };
    setDrag({ id, angle: Math.atan2(at.y - RING.y, at.x - RING.x) });
    const to = placeAt(at, n);
    if (to !== index) onReorder(id, to);
  };

  return (
    <div ref={stage} data-testid={testId} data-mode={mode} className="relative shrink-0 select-none" style={{ width: RING.w * scale, height: RING.h * scale }}>
      <svg viewBox={`0 0 ${RING.w} ${RING.h}`} className="absolute inset-0 size-full overflow-visible" aria-hidden="true">
        <circle cx={RING.x} cy={RING.y} r={RING.r} fill="none" stroke="var(--line-strong)" strokeWidth="1.5" strokeDasharray={n ? undefined : '3 9'} strokeLinecap="round" />
        <motion.circle
          cx={RING.x}
          cy={RING.y}
          r={RING.r}
          fill="none"
          stroke="var(--accent)"
          strokeWidth="2.5"
          strokeLinecap="round"
          transform={`rotate(-90 ${RING.x} ${RING.y})`}
          initial={false}
          animate={{ pathLength: Math.max(0.0001, lit), opacity: lit > 0 ? 1 : 0 }}
          transition={ringSpring}
        />
        <circle cx={RING.x} cy={RING.y} r={RING.core} fill="var(--surface-sunken)" stroke="var(--line)" />
        {segments}
      </svg>
      {on && !still ? <SceneCanvas scene={scene} testId="page-emblem" width={RING.w} smooth /> : null}
      <div className="absolute top-0 left-0" style={{ width: RING.w, height: RING.h, zoom: scale }}>
        <div className="absolute flex flex-col items-center justify-center text-center" style={{ left: RING.x - RING.core, top: RING.y - RING.core, width: RING.core * 2, height: RING.core * 2 }}>
          {core}
        </div>
        <ol className="m-0 list-none p-0" aria-label="Steps of a round">
          <AnimatePresence>
            {nodes.map((s, i) => {
              const held = drag?.id === s.id;
              const p = held ? onRing(drag.angle) : stepPoint(i, n);
              const label = pickLabel ? pickLabel(s) : null;
              const Icon = KIND_ICONS[s.kind];
              const run = s.status === 'running';
              const waits = run && mode === 'waiting';
              const disc = cx(
                'relative flex size-13 items-center justify-center rounded-full border bg-surface transition-[border-color,background-color,box-shadow,scale] duration-[var(--motion)] ease-[var(--ease)]',
                waits ? 'border-attention bg-attention-tint shadow-[0_0_0_4px_var(--accent-glow)]' : run ? 'border-accent-soft bg-accent-tint shadow-[0_0_24px_var(--accent-glow)]' : s.status === 'failed' ? 'border-danger-line bg-danger-tint' : s.status === 'passed' || s.status === 'done' ? 'border-accent bg-accent-tint' : 'border-line-strong',
                s.kind === 'review' && 'border-dashed',
                selected === s.id && 'border-accent-soft bg-accent-tint shadow-[0_0_0_3px_var(--accent-glow)]',
              );
              const inner = (
                <>
                  <Icon className={cx('size-5', run || selected === s.id ? 'text-ink' : 'text-accent-soft')} aria-hidden="true" />
                  <span aria-hidden="true" className="absolute -top-1 -right-1 flex size-5 items-center justify-center rounded-full border border-line-strong bg-surface-sunken text-[11px] font-semibold text-ink tabular-nums">
                    {s.status && s.status !== 'running' ? <StepStateIcon status={s.status} /> : i + 1}
                  </span>
                </>
              );
              return (
                <motion.li
                  key={s.id}
                  className={cx('absolute top-0 left-0', held ? 'z-20' : 'z-10')}
                  initial={{ x: RING.x, y: RING.y, opacity: 0, scale: 0.3 }}
                  animate={{ x: p.x, y: p.y, opacity: 1, scale: held ? 1.12 : 1 }}
                  exit={{ x: RING.x, y: RING.y, opacity: 0, scale: 0.3, transition: transition.slow }}
                  transition={held ? { duration: 0 } : { ...ringSpring, delay: seen.current.has(s.id) || n - seen.current.size < 2 ? 0 : i * 0.06 }}
                >
                  <div className="flex w-28 -translate-x-1/2 flex-col items-center" style={{ marginTop: -26 }}>
                    {onPick && label ? (
                      <button
                        type="button"
                        aria-label={label}
                        aria-pressed={selected === undefined ? undefined : selected === s.id}
                        className={cx(disc, 'hover:scale-106 hover:border-accent-soft', onReorder && n > 1 && 'cursor-grab touch-none active:cursor-grabbing')}
                        onClick={(e) => {
                          // The click that ends a drag picks nothing; one from the keyboard always does.
                          if (e.detail === 0 || !press.current?.moved) onPick(s.id);
                          press.current = null;
                        }}
                        onPointerDown={(e) => {
                          press.current = { id: s.id, x: e.clientX, y: e.clientY, moved: false };
                          if (onReorder && n > 1) e.currentTarget.setPointerCapture(e.pointerId);
                        }}
                        onPointerMove={(e) => follow(e, s.id, i)}
                        onPointerUp={() => setDrag(null)}
                        onPointerCancel={() => {
                          press.current = null;
                          setDrag(null);
                        }}
                      >
                        {inner}
                      </button>
                    ) : (
                      <span className={disc}>{inner}</span>
                    )}
                    <span className="mt-1 max-w-full truncate rounded-[var(--radius-small)] ade-ring-label px-1 text-[13px] leading-4 font-semibold text-ink">{s.name || 'No name'}</span>
                    <span className="max-w-full truncate ade-ring-label px-1 text-[12px] leading-4 text-ink-muted">{s.line}</span>
                    {s.word ? <span className={cx('ade-ring-label text-[12px] leading-4', run ? 'font-semibold text-accent-soft' : 'text-ink-muted')}>{s.word}</span> : null}
                  </div>
                </motion.li>
              );
            })}
          </AnimatePresence>
        </ol>
      </div>
    </div>
  );
}

/** The steps of a recipe as nodes, without a state. */
export const recipeNodes = (steps: readonly LoopStep[]): RingNode[] =>
  steps.map((s) => {
    const more = isAgentStep(s) ? s.agents.length - 1 : 0;
    return { id: s.id, kind: s.kind, name: s.name, line: isAgentStep(s) ? `${agentLabel(s.agents[0]!.agentId)}${more ? ` +${more}` : ''}` : s.kind === 'check' ? s.command.join(' ') || 'No command yet' : s.path };
  });

/** A number that rolls to the next one. */
export function Rolling({ value }: { value: string | number }) {
  return (
    <span className="relative inline-flex overflow-hidden">
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span key={value} initial={{ y: '70%', opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: '-70%', opacity: 0 }} transition={transition.slow}>
          {value}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}

/** One segment for each allowed round round the core, lit by how it went; a plain arc when there are too many to see. */
function RoundSegments({ run }: { run: LoopRun }) {
  const rounds = run.rounds.filter((r) => r.outcome !== 'interrupted');
  const max = Math.max(run.recipe.stop.rounds, rounds.length);
  const r = RING.core + 7;
  const from = -Math.PI / 2;
  if (max > 40) {
    const share = Math.min(0.999, countedRounds(run) / max);
    return share ? <path d={arcPath(RING.x, RING.y, r, from, from + share * TAU)} fill="none" stroke="var(--accent)" strokeWidth="4" strokeLinecap="round" /> : null;
  }
  const gap = max === 1 ? 0.02 : Math.min(0.09, (TAU / max) * 0.25);
  return Array.from({ length: max }, (_, i) => {
    const x = rounds[i];
    const colour = !x ? 'var(--line)' : x.outcome === 'passed' ? 'var(--ink)' : x.outcome === 'running' ? 'var(--accent-soft)' : x.dropped || x.outcome === 'reverted' ? 'var(--line-control)' : 'var(--accent)';
    return (
      <path key={i} d={arcPath(RING.x, RING.y, r, from + (i / max) * TAU + gap / 2, from + ((i + 1) / max) * TAU - gap / 2)} fill="none" stroke={colour} strokeWidth={x?.outcome === 'reverted' || x?.dropped ? 1.5 : 4} className={cx('transition-[stroke] duration-[var(--motion-slow)]', x?.outcome === 'running' && 'ade-segment-live')}>
        {x ? <title>{`Round ${x.n}: ${OUTCOME_WORDS[x.outcome]}`}</title> : null}
      </path>
    );
  });
}

const modelWords = (m: string | null) => (m ? ` · ${m}` : '');

/** PL-22: the ring of a loop that runs or ran: the step at work, how the round went so far, and the rounds round the core. */
export function LiveRing({ scale, run, waiting, now, onOpen }: { scale: number; run: LoopRun; /** The agent at work asked the user something. */ waiting: boolean; now: number; onOpen: (sessionId: string) => void }) {
  const round = run.rounds.at(-1) ?? null;
  const live = run.status === 'running' && round?.outcome === 'running';
  const results = run.recipe.steps.map((s) => round?.steps.find((x) => x.stepId === s.id) ?? null);
  const active = results.findIndex((r) => r?.status === 'running');
  const n = run.recipe.steps.length;
  const mode: RingMode = run.status === 'done' ? 'done' : run.status !== 'running' ? 'paused' : waiting ? 'waiting' : run.nextAt ? 'resting' : 'running';
  const nodes = run.recipe.steps.map((s, i): RingNode => {
    const r = results[i]!;
    const agent = isAgentStep(s) ? (r?.agent ?? agentFor(s, round?.n ?? 1, run.handovers)) : null;
    return {
      id: s.id,
      kind: s.kind,
      name: s.name,
      line: agent ? `${agentLabel(agent.agentId)}${modelWords(agent.modelId)}` : s.kind === 'check' ? s.command.join(' ') : s.kind === 'backlog' ? s.path : '',
      status: r?.status ?? null,
      word: r?.status === 'running' && waiting ? 'Waits for you' : r ? STEP_WORDS[r.status] : run.status === 'running' ? 'Waits' : 'Not run',
    };
  });
  const step = active >= 0 ? results[active] : null;
  const counted = countedRounds(run);
  const CoreIcon = run.status === 'done' ? Flag : run.status === 'stopped' ? CircleStop : waiting ? MessageCircleQuestion : CirclePause;
  return (
    <LoopRing
      testId="loop-track"
      scale={scale}
      nodes={nodes}
      mode={mode}
      // Before its first step reports, a round begins at the top.
      active={active >= 0 ? active : Math.max(0, results.findLastIndex((r) => r !== null))}
      lit={run.status === 'done' ? 1 : live && active >= 0 ? active / n : live ? 0 : results.filter(Boolean).length / n}
      segments={<RoundSegments run={run} />}
      onPick={(id) => onOpen(results[run.recipe.steps.findIndex((s) => s.id === id)]!.sessionId!)}
      pickLabel={(node) => (results[run.recipe.steps.findIndex((s) => s.id === node.id)]?.sessionId ? `Open the session of ${node.name}` : null)}
      core={
        run.status === 'running' && !waiting ? (
          <>
            <span className="text-[12px] text-ink-muted">Round</span>
            <span className="text-[34px] leading-9 font-semibold text-ink tabular-nums">
              <Rolling value={run.nextAt ? run.rounds.length + 1 : Math.max(1, run.rounds.length)} />
            </span>
            <span className="text-[12px] text-ink-muted tabular-nums">{run.nextAt ? `in ${liveDuration(Math.max(0, Date.parse(run.nextAt) - now))}` : step ? liveDuration(Math.max(0, now - Date.parse(step.startedAt))) : 'Getting ready'}</span>
          </>
        ) : (
          <>
            <CoreIcon className={cx('size-6', run.status === 'done' ? 'text-ink' : 'text-accent-soft')} aria-hidden="true" />
            <span className="mt-1 text-[15px] font-semibold text-ink">{waiting ? 'Your turn' : run.status === 'done' ? 'Done' : run.status === 'stopped' ? 'Stopped' : 'Paused'}</span>
            <span className="text-[12px] text-ink-muted tabular-nums">
              {counted} {counted === 1 ? 'round' : 'rounds'}
            </span>
          </>
        )
      }
    />
  );
}

/** The loop at a glance: a dot for each step, and a turning light while it runs. */
export function MiniRing({ steps, live = false, lit = 0, className }: { steps: number; live?: boolean; /** Share of the ring that is bright. */ lit?: number; className?: string }) {
  const c = 20;
  const r = 15;
  return (
    <svg viewBox="0 0 40 40" aria-hidden="true" className={cx('ade-mini size-10 shrink-0', className)}>
      <circle cx={c} cy={c} r={r} fill="none" stroke="var(--line-strong)" strokeWidth="1.5" strokeDasharray={steps ? undefined : '2 4'} />
      {lit > 0 ? <path d={arcPath(c, c, r, -Math.PI / 2, -Math.PI / 2 + Math.min(0.999, lit) * TAU)} fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" /> : null}
      <path d={arcPath(c, c, r, -Math.PI / 2 - 1.1, -Math.PI / 2)} fill="none" stroke="var(--accent-soft)" strokeWidth="2" strokeLinecap="round" className={cx('ade-mini-light', live && 'ade-mini-live')} />
      {Array.from({ length: steps }, (_, i) => {
        const a = stepAngle(i, steps);
        return <circle key={i} cx={c + Math.cos(a) * r} cy={c + Math.sin(a) * r} r="3.2" fill="var(--accent-tint)" stroke="var(--accent-soft)" strokeWidth="1.2" />;
      })}
    </svg>
  );
}
