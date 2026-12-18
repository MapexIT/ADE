import { Check, MessagesSquare, Play, RotateCcw, X } from 'lucide-react';
import { Background, Controls, Panel, ReactFlow } from '@xyflow/react';
import { Badge, Button, palette, SectionLabel } from '@ade/ui';
import type { WorkflowRunView } from '@ade/contracts';
import { useMemo, useState } from 'react';
import { host } from '../../lib/bridge.ts';
import { duration } from '../../lib/format.ts';
import { runProgress, stepWord } from '../../lib/run-progress.ts';
import { attempt, useStore } from '../../lib/store.ts';
import { EDGE_TYPES, NODE_KINDS, buildGraph, fitOptions, hasLoops, useCanvasState } from './graph.tsx';
import { FollowActive, RunStrip, useRunClock } from './RunProgress.tsx';
import { PageEmblem } from '../ambient/PageEmblem.tsx';
import { inputClass } from '../Modal.tsx';

export const RUN_STATUS: Record<
  WorkflowRunView['status'],
  { label: string; tone: 'accent' | 'attention' | 'danger' | 'neutral' | 'ok' }
> = {
  running: { label: 'Running', tone: 'accent' },
  'waiting-gate': { label: 'Waiting for you', tone: 'attention' },
  paused: { label: 'Paused', tone: 'attention' },
  succeeded: { label: 'Succeeded', tone: 'ok' },
  failed: { label: 'Failed', tone: 'danger' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
};

const live = (s: WorkflowRunView['status']) => s === 'running' || s === 'waiting-gate' || s === 'paused';

function budgetLine(run: WorkflowRunView): string {
  const parts: string[] = [];
  const b = run.budgets;
  parts.push(`${run.used.turns}${b.turns ? ` of ${b.turns}` : ''} turns`);
  parts.push(`${Math.round(run.used.minutes)}${b.minutes ? ` of ${b.minutes}` : ''} min`);
  if (b.loops) parts.push(`${run.used.loops} of ${b.loops} loops`);
  if (run.used.costUsd || b.costUsd)
    parts.push(`$${run.used.costUsd.toFixed(2)}${b.costUsd ? ` of $${b.costUsd}` : ''}`);
  return parts.join(' · ');
}

const overCost = (run: WorkflowRunView) => run.budgets.costUsd !== undefined && run.used.costUsd >= run.budgets.costUsd;

/** A run that stopped at its cost limit resumes only with a higher one: what it has cost is never forgotten. */
function RaiseCostLimit({ run }: { run: WorkflowRunView }) {
  const spent = run.used.costUsd;
  const [limit, setLimit] = useState(() => String(Math.ceil((spent + (run.budgets.costUsd ?? 0)) * 100) / 100));
  const value = Number(limit);
  const enough = Number.isFinite(value) && value > spent && value <= 100_000;
  return (
    <form
      className="flex w-full flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (enough) void attempt(() => host.call('workflows.resume', { runId: run.id, costLimitUsd: value }));
      }}
    >
      <label className="flex flex-col gap-1 text-[12px] font-semibold text-ink-muted">
        New cost limit for this run (USD)
        <input type="number" min={0} step="0.01" value={limit} onChange={(e) => setLimit(e.target.value)} className={inputClass} />
      </label>
      {enough ? null : <span className="text-[12px] text-ink-muted">Enter more than the ${spent.toFixed(2)} it has cost so far.</span>}
      <Button type="submit" variant="attention" size="dense" disabled={!enough} className="self-start" icon={<Play className="size-4" aria-hidden="true" />}>
        Raise the limit and resume
      </Button>
    </form>
  );
}

/** WF-06: node status, the session behind each node, time per node, and the decisions the run waits for. */
export function RunView({ run }: { run: WorkflowRunView }) {
  const [selected, setSelected] = useState<string | null>(null);
  // WF-19: the canvas follows the step the run is at, until the user pans it or turns Follow off.
  const [follow, setFollow] = useState(true);
  const { sizes, onNodesChange } = useCanvasState();
  const progress = useMemo(() => runProgress(run), [run]);
  const now = useRunClock(live(run.status));
  const selectSession = useStore((s) => s.selectSession);
  const set = useStore((s) => s.set);
  const graph = useMemo(
    () =>
      buildGraph(
        run.nodes,
        // WF-17: cycle edges show the rounds this run has used.
        run.edges.map((e, i) => (e.cycle ? { ...e, rounds: run.rounds?.[String(i)] ?? 0 } : e)),
        { selected: selected ?? run.current, sizes, run: { status: run.status, liveEdges: progress.liveEdges, travelled: progress.travelled, now } },
      ),
    [run, selected, sizes, progress, now],
  );
  const node = run.nodes.find((n) => n.id === (selected ?? run.current)) ?? null;
  // WF-16: several branches can wait at gates at once; each gets its own decision.
  const gates = run.status === 'cancelled' || run.status === 'succeeded' || run.status === 'failed' ? [] : run.nodes.filter((n) => n.type === 'gate' && n.status === 'waiting');
  const running = run.nodes.filter((n) => n.status === 'running');
  const status = RUN_STATUS[run.status];
  // The session of the step that most recently finished: what a gate asks you to review.
  const latestSession =
    [...run.nodes]
      .filter((n) => n.sessionId && n.endedAt)
      .sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0))[0]?.sessionId ?? null;

  const openSession = (id: string) => {
    selectSession(id);
    set({ tab: 'sessions' });
  };

  return (
    <div className="flex min-h-0 flex-1">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <RunStrip run={run} progress={progress} now={now} follow={follow} onFollow={setFollow} onSelect={setSelected} />
      <div className="min-h-0 flex-1 bg-surface-sunken" aria-label="Run graph">
        <ReactFlow
          key={run.id}
          nodes={graph.nodes}
          edges={graph.edges}
          fitView
          fitViewOptions={fitOptions(hasLoops(graph.edges))}
          edgeTypes={EDGE_TYPES}
          nodeTypes={NODE_KINDS}
          onNodesChange={onNodesChange}
          nodesConnectable={false}
          nodesDraggable={false}
          onNodeClick={(_, n) => setSelected(n.id)}
          // Panning or zooming by hand stops following; the Follow button turns it back on.
          onMoveStart={(event) => {
            if (event) setFollow(false);
          }}
          proOptions={{ hideAttribution: true }}
        >
          <Background color={palette.lineStrong} gap={22} size={1.2} />
          <Controls showInteractive={false} />
          <Panel position="bottom-right" className="pointer-events-none">
            <PageEmblem tab="workflows" />
          </Panel>
          <FollowActive nodeId={follow && live(run.status) ? (progress.current?.id ?? null) : null} />
        </ReactFlow>
      </div>
      </div>
      <aside
        aria-label="Run details"
        className="flex w-(--rail) flex-col gap-4 overflow-auto border-l border-line bg-surface p-4"
      >
        <section className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="m-0 text-[16px] font-semibold">{run.workflowName}</h2>
            <Badge tone={status.tone}>{status.label}</Badge>
          </div>
          <span className="text-[12px] text-ink-muted">{budgetLine(run)}</span>
          {running.length > 1 ? <span className="text-[12px] text-accent-soft">{running.length} steps running in parallel: {running.map((n) => n.title).join(', ')}</span> : null}
          {run.pauseReason && run.status === 'paused' ? (
            <p className="m-0 rounded-[var(--radius)] border border-attention-line bg-attention-tint px-3 py-2 text-attention">
              {run.pauseReason}
            </p>
          ) : null}
        </section>

        {gates.map((gate) => (
          <section key={gate.id}
            aria-label={`Decision: ${gate.title}`}
            className="flex flex-col gap-2 rounded-[var(--radius-card)] border border-attention-line bg-attention-tint p-3"
          >
            <SectionLabel>Your decision{gates.length > 1 ? ` · ${gate.title}` : ''}</SectionLabel>
            <p className="m-0 font-semibold text-ink">{gate.detail}</p>
            <p className="m-0 text-[12px] text-ink-muted">
              {latestSession
                ? 'Review the latest session before you decide.'
                : 'No step has made changes yet.'}
            </p>
            <div className="flex flex-wrap gap-2">
              {latestSession ? (
                <Button icon={<MessagesSquare className="size-4" aria-hidden="true" />} size="dense" onClick={() => openSession(latestSession)}>
                  Open latest session
                </Button>
              ) : null}
              <Button icon={<Check className="size-4" aria-hidden="true" />}
                variant="primary"
                size="dense"
                onClick={() =>
                  void attempt(() =>
                    host.call('workflows.decideGate', { runId: run.id, nodeId: gate.id, approved: true }),
                  )
                }
              >
                Approve and continue
              </Button>
              <Button icon={<X className="size-4" aria-hidden="true" />}
                variant="danger"
                size="dense"
                onClick={() =>
                  void attempt(() =>
                    host.call('workflows.decideGate', { runId: run.id, nodeId: gate.id, approved: false }),
                  )
                }
              >
                Reject
              </Button>
            </div>
          </section>
        ))}

        <div className="flex flex-wrap gap-2">
          {run.status === 'paused' && overCost(run) ? (
            <RaiseCostLimit key={run.budgets.costUsd} run={run} />
          ) : run.status === 'paused' ? (
            <Button icon={<Play className="size-4" aria-hidden="true" />}
              variant="attention"
              size="dense"
              onClick={() => void attempt(() => host.call('workflows.resume', { runId: run.id }))}
            >
              Resume
            </Button>
          ) : null}
          {live(run.status) ? (
            <Button
              variant="danger"
              size="dense"
              onClick={() => void attempt(() => host.call('workflows.cancel', { runId: run.id }))}
            >
              Cancel run
            </Button>
          ) : null}
        </div>

        {node ? (
          <section aria-label="Step details" className="flex flex-col gap-2">
            <SectionLabel>Step: {node.title}</SectionLabel>
            <div className="flex flex-wrap items-center gap-2">
              <Badge
                tone={
                  node.status === 'failed'
                    ? 'danger'
                    : node.status === 'waiting'
                      ? 'attention'
                      : node.status === 'running'
                        ? 'accent'
                        : 'neutral'
                }
              >
                {stepWord(node.status, node.type, run.status)}
              </Badge>
              {node.attempts > 1 ? <Badge>{node.attempts} attempts</Badge> : null}
              {node.startedAt ? (
                <span className="text-[12px] text-ink-muted">
                  {duration((node.endedAt ?? Date.now()) - node.startedAt)}
                </span>
              ) : null}
            </div>
            <span className="text-[12px] text-ink-muted">{node.detail}</span>
            {node.summary ? (
              <p className="m-0 max-h-60 overflow-auto rounded-[var(--radius)] border border-line bg-surface-sunken px-3 py-2 whitespace-pre-wrap">
                {node.summary}
              </p>
            ) : null}
            <div className="flex flex-wrap gap-2">
              {node.sessionId ? (
                <Button icon={<MessagesSquare className="size-4" aria-hidden="true" />} size="dense" onClick={() => openSession(node.sessionId!)}>
                  Open session
                </Button>
              ) : null}
              {run.status !== 'running' && live(run.status) ? (
                <Button icon={<RotateCcw className="size-4" aria-hidden="true" />}
                  size="dense"
                  variant="ghost"
                  disabled={overCost(run)}
                  aria-describedby={overCost(run) ? `retry-cost-${run.id}` : undefined}
                  onClick={() =>
                    void attempt(() => host.call('workflows.retryFrom', { runId: run.id, nodeId: node.id }))
                  }
                >
                  Retry from here
                </Button>
              ) : null}
              {run.status !== 'running' && live(run.status) && overCost(run) ? (
                <span id={`retry-cost-${run.id}`} className="self-center text-[12px] text-ink-muted">
                  The run has reached its cost limit. Raise the limit above ${run.used.costUsd.toFixed(2)} first, then retry.
                </span>
              ) : null}
            </div>
          </section>
        ) : null}

        {run.log.length ? (
          <section aria-label="Run log" className="flex flex-col gap-1">
            <SectionLabel>Log</SectionLabel>
            <ol className="m-0 flex list-none flex-col gap-0.5 p-0 font-mono text-[12px] text-ink-muted">
              {run.log.map((l, i) => (
                <li key={i}>{l}</li>
              ))}
            </ol>
          </section>
        ) : null}
      </aside>
    </div>
  );
}
