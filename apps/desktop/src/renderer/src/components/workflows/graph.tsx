import { BaseEdge, Handle, MarkerType, Position, type Edge, type EdgeProps, type FitViewOptions, type Node, type NodeProps, type OnNodesChange } from '@xyflow/react';
import { Bot, GitMerge, Hand, Plug, Repeat, Split, SquareTerminal, type LucideIcon } from 'lucide-react';
import { cx, palette } from '@ade/ui';
import type { WorkflowRunView } from '@ade/contracts';
import { useCallback, useState, type CSSProperties } from 'react';
import { columns, startIds } from '../../lib/workflow-layout.ts';
import { stepWord } from '../../lib/run-progress.ts';
import { liveDuration } from '../../lib/format.ts';

export interface GraphNode {
  id: string;
  type: string;
  title: string;
  detail: string;
  status?: WorkflowRunView['nodes'][number]['status'];
  /** WF-19: from a run, for "Attempt 2" and the live clock of the running step. */
  attempts?: number;
  startedAt?: number | null;
}

export interface GraphEdge {
  from: string;
  to: string;
  when?: 'pass' | 'fail' | null | undefined;
  /** WF-17: this edge closes a cycle; `maxRounds` is its limit and `rounds` how many a run has used. */
  cycle?: boolean | undefined;
  maxRounds?: number | null | undefined;
  rounds?: number | undefined;
}

/** How far below the steps a cycle's way back runs. */
const RETURN_DROP = 90;

/**
 * WF-17: a connection that closes a cycle goes back under the graph instead of across the steps: out of the source,
 * down, back along the bottom, and up into the target. Its label sits on the bottom stretch.
 */
export function CycleEdge({ sourceX, sourceY, targetX, targetY, markerEnd, style, label, labelStyle, labelBgStyle, interactionWidth, data }: EdgeProps) {
  // Below every step (the graph passes its lowest point), so the way back never crosses a step.
  const below = (data as { below?: number } | undefined)?.below ?? 0;
  const bottom = Math.max(Math.max(sourceY, targetY) + RETURN_DROP, below);
  const out = sourceX + 18;
  const back = targetX - 18;
  const r = 10;
  const path = [
    `M ${sourceX} ${sourceY}`,
    `H ${out - r} Q ${out} ${sourceY} ${out} ${sourceY + r}`,
    `V ${bottom - r} Q ${out} ${bottom} ${out - r} ${bottom}`,
    `H ${back + r} Q ${back} ${bottom} ${back} ${bottom - r}`,
    `V ${targetY + r} Q ${back} ${targetY} ${back + r} ${targetY}`,
    `H ${targetX}`,
  ].join(' ');
  return (
    <BaseEdge
      path={path}
      markerEnd={markerEnd}
      style={style}
      label={label}
      labelX={(out + back) / 2}
      labelY={bottom}
      labelStyle={labelStyle}
      labelBgStyle={labelBgStyle}
      labelShowBg
      labelBgPadding={[6, 3]}
      labelBgBorderRadius={4}
      interactionWidth={interactionWidth ?? 20}
    />
  );
}

export const EDGE_TYPES = { cycle: CycleEdge };

/** Labels on the canvas are 12 px at zoom 1; fitting never zooms out past the point where they drop below 11 px. */
const LABEL_PX = 12;
const MIN_READABLE_ZOOM = 11 / LABEL_PX;
/**
 * How the canvas fits the graph: never so small that labels become unreadable (a large workflow scrolls instead),
 * and with room below for the way back of a loop and its label, which hang under the lowest step.
 */
export function fitOptions(loops: boolean): FitViewOptions {
  // React Flow 13 reads a bare padding number as pixels, so the margin round a fitted graph is a percentage.
  return {
    minZoom: MIN_READABLE_ZOOM,
    maxZoom: 1.1,
    padding: loops ? { x: '10%', top: '10%', bottom: `${RETURN_DROP + 60}px` } : '10%',
  };
}

/** True when the graph has a loop, whose way back needs room under the steps. */
export const hasLoops = (edges: readonly { type?: string }[]) => edges.some((e) => e.type === 'cycle');

export const TYPE_LABELS: Record<string, string> = {
  agent: 'Agent',
  command: 'Command',
  gate: 'Gate',
  loop: 'Loop',
  branch: 'Branch',
  connector: 'Connector',
  land: 'Land',
};

/** One icon per step type, shared by the canvas and the toolbar. */
export const STEP_ICONS: Record<string, LucideIcon> = {
  agent: Bot,
  command: SquareTerminal,
  gate: Hand,
  loop: Repeat,
  branch: Split,
  connector: Plug,
  land: GitMerge,
};

type XY = { x: number; y: number };
type Size = { width: number; height: number };

/**
 * The canvas's own state: where steps were dragged and the size React Flow measured for each. Every node passed to
 * React Flow carries its measured size, so rebuilding the nodes (on every drag frame, or when a run changes) never
 * hides them for a re-measure. Without this the whole canvas flashes while a step is dragged.
 */
export function useCanvasState() {
  const [sizes, setSizes] = useState<Record<string, Size>>({});
  const [positions, setPositions] = useState<Record<string, XY>>({});
  const onNodesChange = useCallback<OnNodesChange>((changes) => {
    const size: Record<string, Size> = {};
    const moved: Record<string, XY> = {};
    for (const c of changes) {
      if (c.type === 'dimensions' && c.dimensions) size[c.id] = c.dimensions;
      if (c.type === 'position' && c.position) moved[c.id] = c.position;
    }
    if (Object.keys(size).length) setSizes((o) => ({ ...o, ...size }));
    if (Object.keys(moved).length) setPositions((o) => ({ ...o, ...moved }));
  }, []);
  /** Forgets dragged positions, for when another workflow opens. */
  const reset = useCallback(() => setPositions({}), []);
  return { sizes, positions, onNodesChange, reset };
}

export interface StepData extends Record<string, unknown> {
  type: string;
  title: string;
  detail: string;
  start: boolean;
  fan: string;
  status: string | null;
  line: string;
  base: string;
  dim: boolean;
  running: boolean;
  /** WF-19: "Attempt 2" and the running step's clock, after the status word. */
  extra: string;
}

/**
 * A step on the canvas. Its outline says what kind of step it is (a rounded card for an agent, a terminal for a
 * command, an octagon for a gate, a stadium for a loop, a pointed hexagon for a branch, a parallelogram for a
 * connector, an arrow for land), and each kind has its own texture, all in the three palette hues.
 */
export function StepNode({ data, selected }: NodeProps<Node<StepData, 'step'>>) {
  const Icon = STEP_ICONS[data.type] ?? SquareTerminal;
  const style = {
    '--step-line': selected ? 'var(--accent-soft)' : data.line,
    '--step-base': data.base,
    '--step-edge': selected ? '2.5px' : '1.5px',
  } as CSSProperties;
  return (
    <div className={cx('ade-step', `ade-step-${data.type}`, data.dim && 'opacity-60', data.running && 'ade-step-running')} style={style}>
      <div className="ade-step-shape" aria-hidden="true" />
      <div className="ade-step-fill" aria-hidden="true" />
      <Handle type="target" position={Position.Left} />
      <div className="ade-step-content flex flex-col gap-0.5 text-left">
        <span className="flex items-center gap-1.5 text-[12px] font-semibold tracking-[0.06em] text-ink-muted uppercase">
          <Icon className="size-3.5 shrink-0 text-accent-soft" aria-hidden="true" />
          {TYPE_LABELS[data.type] ?? data.type}
          {data.start ? ' · start' : ''}
        </span>
        <span className={cx('font-semibold text-ink', data.type === 'command' && 'font-mono text-[12px]')}>{data.title}</span>
        <span className="truncate text-[12px] text-ink-muted">{data.detail}</span>
        {data.fan ? <span className="text-[12px] text-accent-soft">{data.fan}</span> : null}
        {data.status ? (
          <span className="text-[12px] font-semibold text-ink">
            {data.status}
            {data.extra ? <span className="font-normal text-ink-muted"> · {data.extra}</span> : null}
          </span>
        ) : null}
      </div>
      <Handle type="source" position={Position.Right} />
    </div>
  );
}

export const NODE_KINDS = { step: StepNode };

/** Every status has a word as well as a colour (UI rule), and only the three palette hues are used. */
export const STATUS: Record<
  NonNullable<GraphNode['status']>,
  { label: string; border: string; background: string }
> = {
  pending: { label: 'Not started', border: 'var(--line)', background: 'var(--surface)' },
  running: { label: 'Running', border: 'var(--accent)', background: 'var(--accent-tint)' },
  passed: { label: 'Passed', border: 'var(--accent-soft)', background: 'var(--surface)' },
  failed: { label: 'Failed', border: 'var(--danger-line)', background: 'var(--danger-tint)' },
  waiting: { label: 'Waiting for you', border: 'var(--attention-line)', background: 'var(--attention-tint)' },
  skipped: { label: 'Skipped', border: 'var(--line)', background: 'var(--surface)' },
  stopped: { label: 'Stopped', border: 'var(--line)', background: 'var(--surface)' },
};

export function buildGraph(
  nodes: GraphNode[],
  edges: GraphEdge[],
  opts: {
    problemNodes?: Set<string>;
    selected?: string | null;
    selectedEdge?: number | null;
    positions?: Record<string, XY>;
    sizes?: Record<string, Size>;
    /** WF-19: a run's state: the words for its steps, the connection flowing into the step at work, and the clock. */
    run?: { status: WorkflowRunView['status']; liveEdges: Set<number>; travelled: Set<number>; now: number };
  } = {},
): { nodes: Node[]; edges: Edge[] } {
  // Cycle edges go backwards; leave them out of the layering so steps stay in reading order.
  const depth = columns(nodes, edges);
  const starts = startIds(nodes, edges);
  const rows = new Map<number, number>();
  const inputs = (id: string) => edges.filter((e) => e.to === id && !e.cycle).length;
  const outputs = (id: string) => edges.filter((e) => e.from === id).length;
  const out: Node[] = nodes.map((n) => {
    const col = depth.get(n.id) ?? 0;
    const row = rows.get(col) ?? 0;
    rows.set(col, row + 1);
    const status = n.status ? STATUS[n.status] : null;
    const line = opts.problemNodes?.has(n.id)
      ? 'var(--danger-line)'
      : (status?.border ?? (n.type === 'gate' ? 'var(--attention-line)' : n.type === 'agent' || n.type === 'land' ? 'var(--accent)' : 'var(--line-strong)'));
    const ins = inputs(n.id);
    const outs = outputs(n.id);
    const size = opts.sizes?.[n.id];
    const data: StepData = {
      type: n.type,
      title: n.title,
      detail: n.detail,
      start: starts.has(n.id),
      fan: [ins > 1 ? `waits for ${ins} inputs` : '', outs > 1 ? `${outs} next steps` : ''].filter(Boolean).join(' · '),
      status: n.status ? (opts.run ? stepWord(n.status, n.type, opts.run.status) : status!.label) : null,
      extra: [
        n.attempts && n.attempts > 1 ? `Attempt ${n.attempts}` : '',
        opts.run && n.status === 'running' && n.startedAt ? liveDuration(opts.run.now - n.startedAt) : '',
      ]
        .filter(Boolean)
        .join(' · '),
      line,
      // A status with its own tint shows under the step's texture; otherwise each kind keeps its own base.
      base: status && status.background !== 'var(--surface)' ? status.background : `var(--step-base-${n.type}, var(--surface))`,
      dim: n.status === 'skipped',
      running: n.status === 'running',
    };
    return {
      id: n.id,
      type: 'step',
      position: opts.positions?.[n.id] ?? { x: col * 264, y: row * 140 },
      ...(size ? { measured: size } : {}),
      selected: opts.selected === n.id,
      ariaLabel: `${TYPE_LABELS[n.type] ?? n.type} step ${n.title}${n.status ? `, ${opts.run ? stepWord(n.status, n.type, opts.run.status) : status!.label}` : ''}${n.attempts && n.attempts > 1 ? `, attempt ${n.attempts}` : ''}`,
      data,
      style: { width: 210 },
    };
  });
  // The lowest step's bottom edge, for routing cycles underneath; each further cycle runs a little lower.
  const lowest = Math.max(0, ...out.map((n) => n.position.y)) + 140;
  let cycleIndex = 0;
  const flowEdges: Edge[] = edges.map((e, i) => {
    const fail = e.when === 'fail';
    const colour = e.cycle ? 'var(--accent-soft)' : fail ? 'var(--danger)' : 'var(--accent)';
    const max = e.maxRounds ?? 1;
    const cycleLabel = e.cycle ? (e.rounds !== undefined ? `round ${e.rounds} of ${max}` : `max ${max} round${max === 1 ? '' : 's'}`) : '';
    const label = [e.when ? `on ${e.when}` : '', cycleLabel].filter(Boolean).join(' · ');
    const selected = opts.selectedEdge === i;
    // WF-19: the connection a result is flowing along into the step at work, and the ones a result has travelled.
    const flowing = !!opts.run?.liveEdges.has(i);
    const travelled = !!opts.run?.travelled.has(i);
    return {
      id: `e${i}`,
      type: e.cycle ? 'cycle' : 'smoothstep',
      ...(e.cycle ? { data: { below: lowest + 26 * cycleIndex++ } } : {}),
      source: e.from,
      target: e.to,
      label: label || undefined,
      ariaLabel: `Connection from ${e.from} to ${e.to}${label ? `, ${label}` : ''}`,
      animated: !flowing && (fail || !!e.cycle),
      selected,
      ...(flowing ? { className: 'ade-edge-live' } : {}),
      markerEnd: { type: MarkerType.ArrowClosed, color: fail ? palette.white : palette.accent },
      style: {
        stroke: flowing ? palette.accentSoft : colour,
        strokeWidth: selected || flowing ? 2.5 : travelled ? 2 : 1.5,
        ...(e.cycle && !flowing ? { strokeDasharray: '6 4' } : {}),
        ...(opts.run && !flowing && !travelled ? { opacity: 0.55 } : {}),
      },
      labelStyle: { fill: palette.ink, fontSize: LABEL_PX },
      labelBgStyle: { fill: palette.surfaceRaised },
    };
  });
  return { nodes: out, edges: flowEdges };
}
