import { backEdges, incoming, outgoing, roundLimit, startNodes, type Workflow, type WorkflowNode } from './schema.ts';

/** WF-05: what one node hands the next: summary, diff, check output and work item fields. */
export interface HandOff {
  summary: string;
  diff: string;
  checkOutput: string;
  workItem: Record<string, string>;
}

export const emptyHandOff = (workItem: Record<string, string> = {}): HandOff => ({ summary: '', diff: '', checkOutput: '', workItem });

/** `stopped`: the run ended (cancelled, a gate rejected, failed) while the step was at work or waiting at a gate. */
export type NodeStatus = 'pending' | 'running' | 'passed' | 'failed' | 'waiting' | 'skipped' | 'stopped';

export interface NodeRun {
  status: NodeStatus;
  attempts: number;
  sessionId: string | null;
  output: HandOff | null;
  /** What the node received the last time it started (kept for retries). */
  input?: HandOff | null;
  startedAt: number | null;
  endedAt: number | null;
  /**
   * Counts every time the engine asked for this node to run. A `node.finished` that names an older launch comes from an
   * executor the run no longer waits for (a retry started the node again), so it is ignored. Older saved runs lack it.
   */
  launch?: number;
}

export type RunStatus = 'running' | 'waiting-gate' | 'paused' | 'succeeded' | 'failed' | 'cancelled';

/** A result travelling along one edge; `null` marks an edge that was not taken (dead-path elimination). */
export interface Token {
  packet: HandOff;
  outcome: 'pass' | 'fail';
}

export interface RunState {
  status: RunStatus;
  /** The first active node, for views that show one current step. */
  current: string | null;
  /** WF-16: every node running or waiting at a gate right now (parallel branches). */
  active: string[];
  nodes: Record<string, NodeRun>;
  loops: Record<string, number>;
  /** WF-17: how many times each back edge (by index) has sent the run round its cycle. */
  rounds: Record<string, number>;
  used: { turns: number; minutes: number; loops: number; costUsd: number };
  /** The cost limit the user raised when resuming; left out, the workflow's own limit holds. */
  costLimitUsd?: number;
  packet: HandOff;
  pauseReason: string | null;
  log: string[];
  /** Tokens waiting at a node with several inputs, keyed by the edge's index. */
  inbox: Record<string, Record<string, Token | null>>;
  /** Nodes held back by a pause; resuming starts them. */
  blocked: { nodeId: string; token: Token }[];
  /** A branch failed with nowhere to go: the run ends as failed once every branch has stopped. */
  failedBranch: boolean;
  /** The steps that failed so. One that runs again, or comes after one that does, is judged anew. Older saved runs lack it. */
  deadEnds?: string[];
}

export type RunEvent =
  | { type: 'start'; workItem?: Record<string, string>; packet?: Partial<HandOff>; at: number }
  | { type: 'node.started'; nodeId: string; sessionId?: string; at: number }
  | { type: 'node.session'; nodeId: string; sessionId: string; launch?: number }
  | { type: 'node.finished'; nodeId: string; outcome: 'pass' | 'fail'; packet: Partial<HandOff>; turns?: number; costUsd?: number; launch?: number; at: number }
  /**
   * WF-07: what a step cost when its result is not taken (the run was cancelled, failed or closed, or the step was
   * retried while it worked). Money spent always counts, whatever the run's state.
   */
  | { type: 'node.cost'; nodeId: string; costUsd: number }
  /** `packet`: what changed in the work while the gate waited. */
  | { type: 'gate.decided'; nodeId: string; approved: boolean; packet?: Partial<HandOff>; at: number }
  | { type: 'tick'; minutes: number }
  /** `costLimitUsd`: a higher cost limit for the rest of this run. Spent money is never forgotten, so a run over its limit needs one. */
  | { type: 'resume'; costLimitUsd?: number; at: number }
  | { type: 'retry-from'; nodeId: string; at: number }
  /**
   * WF-07: the steps that were running have lost their executors (ADE closed). The run pauses and each of those steps
   * is held back with the input it started with, so resuming starts it again.
   */
  | { type: 'interrupt'; reason: string; at: number }
  | { type: 'cancel'; at: number };

/** What the runner must do next. The reducer never performs side effects itself. */
export type Effect = { type: 'run-node'; nodeId: string; packet: HandOff; launch: number } | { type: 'await-gate'; nodeId: string } | { type: 'paused'; reason: string } | { type: 'finished'; status: RunStatus };

export class RunError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RunError';
  }
}

const blankNode = (): NodeRun => ({ status: 'pending', attempts: 0, sessionId: null, output: null, input: null, startedAt: null, endedAt: null });

export function initialState(wf: Workflow): RunState {
  return {
    status: 'running',
    current: null,
    active: [],
    nodes: Object.fromEntries(wf.nodes.map((n) => [n.id, blankNode()])),
    loops: {},
    rounds: {},
    used: { turns: 0, minutes: 0, loops: 0, costUsd: 0 },
    packet: emptyHandOff(),
    pauseReason: null,
    log: [],
    inbox: {},
    blocked: [],
    failedBranch: false,
  };
}

/** Older saved runs lack the fields parallel branches added; fill them in. */
export function upgradeState(wf: Workflow, s: RunState): RunState {
  const nodes = { ...s.nodes };
  for (const n of wf.nodes) nodes[n.id] ??= blankNode();
  return { ...s, nodes, active: s.active ?? (s.current ? [s.current] : []), rounds: s.rounds ?? {}, inbox: s.inbox ?? {}, blocked: s.blocked ?? [], failedBranch: s.failedBranch ?? false };
}

/** What the run may cost: the limit raised on a resume, else the workflow's. */
export const costLimit = (wf: Workflow, s: RunState): number | undefined => s.costLimitUsd ?? wf.budgets.costUsd;

function overBudget(wf: Workflow, s: RunState): string | null {
  const b = wf.budgets;
  if (b.turns !== undefined && s.used.turns >= b.turns) return `The run used its ${b.turns} turns.`;
  if (b.minutes !== undefined && s.used.minutes >= b.minutes) return `The run used its ${b.minutes} minutes.`;
  if (b.loops !== undefined && s.used.loops > b.loops) return `The run looped more than ${b.loops} times.`;
  const cost = costLimit(wf, s);
  if (cost !== undefined && s.used.costUsd >= cost) return `The run reached its cost limit of $${cost}.`;
  return null;
}

const node = (wf: Workflow, id: string): WorkflowNode => {
  const n = wf.nodes.find((x) => x.id === id);
  if (!n) throw new RunError(`Unknown node ${id}`);
  return n;
};

/** Merges what several inputs hand over: each text once, in input order. */
export function mergePackets(packets: HandOff[], workItem: Record<string, string>): HandOff {
  const join = (key: 'summary' | 'diff' | 'checkOutput', sep: string) => [...new Set(packets.map((p) => p[key]).filter((v) => v.trim()))].join(sep);
  return { summary: join('summary', '\n\n'), diff: join('diff', '\n'), checkOutput: join('checkOutput', '\n\n'), workItem };
}

type Step = { state: RunState; effects: Effect[] };

const ended = (s: RunState) => s.status === 'cancelled' || s.status === 'succeeded' || s.status === 'failed';
/** True when an event names a launch other than the node's latest one. Events without a launch are always current. */
const stale = (nr: NodeRun, launch: number | undefined) => launch !== undefined && launch !== (nr.launch ?? 0);

const withActive = (s: RunState, active: string[]): RunState => ({ ...s, active, current: active[0] ?? null });

/** Adds money spent (WF-07): it counts even when the result that reported it does not. */
const spent = (s: RunState, usd: number | undefined): RunState => (usd ? { ...s, used: { ...s.used, costUsd: s.used.costUsd + usd } } : s);

/**
 * The run ends as `status` with steps still at work or waiting at a gate: they stop where they are, nothing held back
 * starts, and a pause reason no longer holds.
 */
export function endRun(s: RunState, status: 'cancelled' | 'failed', at: number): RunState {
  const nodes = { ...s.nodes };
  for (const id of s.active) {
    const nr = nodes[id];
    if (nr && (nr.status === 'running' || nr.status === 'waiting')) nodes[id] = { ...nr, status: 'stopped', endedAt: at };
  }
  return { ...withActive({ ...s, nodes }, []), status, blocked: [], pauseReason: null };
}

/** Ends the run when no branch is running, waiting or held back. */
function settle(step: Step): Step {
  const s = step.state;
  if (ended(s)) return step;
  if (s.active.length || s.blocked.length) {
    // Waiting at gates only, nothing running: the run waits for a decision.
    if (s.status !== 'paused') {
      const running = s.active.some((id) => s.nodes[id]?.status === 'running');
      return { ...step, state: { ...s, status: running ? 'running' : 'waiting-gate' } };
    }
    return step;
  }
  const status: RunStatus = s.failedBranch ? 'failed' : 'succeeded';
  return { state: { ...s, status, current: null, pauseReason: null }, effects: [...step.effects, { type: 'finished', status }] };
}

function pause(s: RunState, nodeId: string, token: Token, reason: string): Step {
  const already = s.status === 'paused';
  return {
    state: { ...s, status: 'paused', current: s.active[0] ?? s.blocked[0]?.nodeId ?? nodeId, pauseReason: already ? s.pauseReason : reason, blocked: [...s.blocked, { nodeId, token }], log: already ? s.log : [...s.log, `paused: ${reason}`] },
    effects: already ? [] : [{ type: 'paused', reason }],
  };
}

/**
 * `nodeId` starts (again): what it and the steps after it handed on in an earlier round no longer counts, so a join
 * waits for their new results, and a failure of an earlier round does not decide how the run ends.
 */
function forgetAfter(wf: Workflow, s: RunState, nodeId: string): RunState {
  const again = reachable(wf, nodeId);
  const inbox = Object.fromEntries(Object.entries(s.inbox).map(([id, box]) => [id, Object.fromEntries(Object.entries(box).filter(([k]) => !again.has(wf.edges[Number(k)]!.from)))]));
  if (!s.deadEnds?.length) return { ...s, inbox };
  const deadEnds = s.deadEnds.filter((id) => !again.has(id));
  return { ...s, inbox, deadEnds, failedBranch: deadEnds.length > 0 };
}

/** Starts `nodeId` with what it received, resolving control nodes (loop, branch) inline. */
function enter(wf: Workflow, before: RunState, nodeId: string, token: Token, at: number): Step {
  if (before.status === 'paused') return pause(before, nodeId, token, before.pauseReason ?? 'Paused');
  const n = node(wf, nodeId);
  const budget = overBudget(wf, before);
  if (budget) return pause(before, nodeId, token, budget);
  const s = forgetAfter(wf, before, nodeId);

  if (n.type === 'loop') {
    const count = (s.loops[n.id] ?? 0) + 1;
    const after = { ...s, loops: { ...s.loops, [n.id]: count } };
    if (count > n.max) return pause(after, nodeId, token, `${n.id} looped ${n.max} times without passing.`);
    // A loop node lets the run through: it continues as a pass along its next edge.
    return finish(wf, { ...after, log: [...after.log, `${n.id}: attempt ${count} of ${n.max}`] }, n.id, 'pass', token.packet, at);
  }
  if (n.type === 'branch') {
    const outcome = token.outcome === n.condition ? 'pass' : 'fail';
    return finish(wf, s, n.id, outcome, token.packet, at, { quiet: true });
  }
  const prev = s.nodes[n.id]!;
  const launch = n.type === 'gate' ? (prev.launch ?? 0) : (prev.launch ?? 0) + 1;
  const nodes = { ...s.nodes, [n.id]: { ...prev, status: n.type === 'gate' ? ('waiting' as const) : ('running' as const), startedAt: at, input: token.packet, launch } };
  const next = withActive({ ...s, nodes, packet: token.packet }, [...s.active.filter((x) => x !== n.id), n.id]);
  if (n.type === 'gate') return { state: next, effects: [{ type: 'await-gate', nodeId: n.id }] };
  return { state: { ...next, status: 'running' }, effects: [{ type: 'run-node', nodeId: n.id, packet: token.packet, launch }] };
}

/** `from` and every step after it, back edges left out. */
function reachable(wf: Workflow, from: string): Set<string> {
  const back = backEdges(wf);
  const seen = new Set([from]);
  const queue = [from];
  for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
    for (const e of outgoing(wf, id)) {
      if (back.has(e.index) || seen.has(e.to)) continue;
      seen.add(e.to);
      queue.push(e.to);
    }
  }
  return seen;
}

/** The nodes a back edge sends round again: on a forward path from its target to its source. */
export function cycleRegion(wf: Workflow, edgeIndex: number): string[] {
  const edge = wf.edges[edgeIndex]!;
  const back = backEdges(wf);
  const forward = wf.edges.map((e, i) => ({ e, i })).filter(({ i }) => !back.has(i));
  const reach = (from: string, dir: 'out' | 'in') => {
    const seen = new Set<string>([from]);
    const queue = [from];
    while (queue.length) {
      const id = queue.shift()!;
      for (const { e } of forward) {
        const [a, b] = dir === 'out' ? [e.from, e.to] : [e.to, e.from];
        if (a === id && !seen.has(b)) {
          seen.add(b);
          queue.push(b);
        }
      }
    }
    return seen;
  };
  const fromTarget = reach(edge.to, 'out');
  const toSource = reach(edge.from, 'in');
  return wf.nodes.map((n) => n.id).filter((id) => fromTarget.has(id) && toSource.has(id));
}

/** Delivers a token (or a skip) along edge `i`, starting the target when every input it waits for has arrived. */
function deliver(wf: Workflow, s: RunState, i: number, token: Token | null, at: number): Step {
  const edge = wf.edges[i]!;
  const back = backEdges(wf);
  if (back.has(i)) {
    if (!token) return { state: s, effects: [] };
    // WF-17: a back edge sends the run round its cycle, at most `maxRounds` times (default 1).
    const max = roundLimit(wf, i, cycleRegion(wf, i));
    const used = s.rounds[String(i)] ?? 0;
    if (used >= max) return pause(s, edge.to, token, `The cycle back to ${edge.to} reached its limit of ${max} round${max === 1 ? '' : 's'}.`);
    const region = new Set(cycleRegion(wf, i));
    const nodes = { ...s.nodes };
    const inbox = { ...s.inbox };
    for (const id of region) {
      if (!s.active.includes(id)) nodes[id] = { ...blankNode(), attempts: s.nodes[id]?.attempts ?? 0, sessionId: s.nodes[id]?.sessionId ?? null, launch: s.nodes[id]?.launch ?? 0 };
      // Inputs from outside the cycle arrived once and stay; inputs from inside must arrive again.
      const box = inbox[id];
      if (box) inbox[id] = Object.fromEntries(Object.entries(box).filter(([k]) => !region.has(wf.edges[Number(k)]!.from)));
    }
    // The run-wide `loops` budget counts each time the run goes round (WF-07): the first pass is not a repeat, so a
    // loop step the run reaches before its cycle does not use one up.
    const after = { ...s, nodes, inbox, rounds: { ...s.rounds, [String(i)]: used + 1 }, used: { ...s.used, loops: s.used.loops + 1 }, log: [...s.log, `round ${used + 1} of ${max}: back to ${edge.to}`] };
    return enter(wf, after, edge.to, token, at);
  }
  const target = edge.to;
  const waitsFor = incoming(wf, target).filter((x) => !back.has(x.index));
  const box = { ...(s.inbox[target] ?? {}), [String(i)]: token };
  if (waitsFor.some((x) => !(String(x.index) in box))) return { state: { ...s, inbox: { ...s.inbox, [target]: box } }, effects: [] };
  // Every input has arrived: clear the inbox, then run with the merged inputs, or skip when none was taken.
  const inbox = { ...s.inbox };
  delete inbox[target];
  const live = waitsFor.map((x) => box[String(x.index)]).filter((t): t is Token => !!t);
  if (!live.length) {
    const skipped = { ...s, inbox, nodes: { ...s.nodes, [target]: { ...s.nodes[target]!, status: 'skipped' as const } } };
    return propagate(wf, skipped, target, null, at);
  }
  const merged: Token = live.length === 1 ? live[0]! : { packet: mergePackets(live.map((t) => t.packet), s.packet.workItem), outcome: live.some((t) => t.outcome === 'fail') ? 'fail' : 'pass' };
  return enter(wf, { ...s, inbox }, target, merged, at);
}

/** Sends a node's result down every edge it takes, and a skip down every forward edge it does not. */
function propagate(wf: Workflow, s: RunState, nodeId: string, result: Token | null, at: number): Step {
  let state = s;
  const effects: Effect[] = [];
  const out = outgoing(wf, nodeId);
  const taken = (e: (typeof out)[number]) => !!result && (e.when ? e.when === result.outcome : result.outcome === 'pass');
  if (result && result.outcome === 'fail' && !out.some(taken)) state = { ...state, failedBranch: true, deadEnds: [...(state.deadEnds ?? []), nodeId], log: [...state.log, `${nodeId}: failed with no next step`] };
  // Going back round a cycle means this step will send again after the next round, so the edges it did not take
  // are not ruled out yet: a join after it keeps waiting instead of running without it.
  const back = backEdges(wf);
  const cycling = out.some((e) => taken(e) && back.has(e.index));
  for (const e of out) {
    if (cycling && !taken(e)) continue;
    const step = deliver(wf, state, e.index, taken(e) ? result : null, at);
    state = step.state;
    effects.push(...step.effects);
    if (state.status === 'cancelled') break;
  }
  return { state, effects };
}

function finish(wf: Workflow, s: RunState, nodeId: string, outcome: 'pass' | 'fail', packet: HandOff, at: number, opts: { quiet?: boolean } = {}): Step {
  const nodes = { ...s.nodes, [nodeId]: { ...s.nodes[nodeId]!, status: outcome === 'pass' ? ('passed' as const) : ('failed' as const), output: packet, endedAt: at } };
  const after = withActive({ ...s, nodes, packet, log: opts.quiet ? s.log : [...s.log, `${nodeId}: ${outcome}`] }, s.active.filter((x) => x !== nodeId));
  return propagate(wf, after, nodeId, { packet, outcome }, at);
}

/**
 * Going on after a pause grants the run its turns, minutes, loops and cycle rounds again from here: the user chose to.
 * Spent money is never forgotten: a run over its cost limit needs a higher one (WF-07).
 */
const granted = (s: RunState): RunState => ({ ...s, used: { turns: 0, minutes: 0, loops: 0, costUsd: s.used.costUsd }, loops: {}, rounds: {} });

/**
 * The run state machine (M6-T01, WF-16, WF-17, WF-18): a pure reducer from events to state plus effects. Every step
 * nothing leads into (apart from back edges) starts when the run starts. Results travel as tokens along edges: a node may send to several next steps at once (they run in parallel), a node with several
 * inputs waits for each of them (an input not taken arrives as a skip), and a back edge sends the run round its
 * cycle at most `maxRounds` times. The runner persists every state, so a run survives a restart (WF-08).
 */
export function reduce(wf: Workflow, s0: RunState, e: RunEvent): Step {
  const s = upgradeState(wf, s0);
  switch (e.type) {
    case 'start': {
      const starts = startNodes(wf);
      if (!starts.length) throw new RunError('The workflow has no steps yet.');
      const packet = { ...emptyHandOff(), ...e.packet, workItem: e.workItem ?? {} };
      // WF-18: every start begins with the same packet; joins after them wait for each, as for parallel branches.
      let step: Step = { state: { ...initialState(wf), packet }, effects: [] };
      for (const n of starts) {
        const next = enter(wf, step.state, n.id, { packet, outcome: 'pass' }, e.at);
        step = { state: next.state, effects: [...step.effects, ...next.effects] };
      }
      return settle(step);
    }
    case 'node.started': {
      const nr = s.nodes[e.nodeId];
      if (!nr) throw new RunError(`Unknown node ${e.nodeId}`);
      return { state: { ...s, nodes: { ...s.nodes, [e.nodeId]: { ...nr, sessionId: e.sessionId ?? nr.sessionId, attempts: nr.attempts + 1 } } }, effects: [] };
    }
    case 'node.session': {
      const nr = s.nodes[e.nodeId];
      if (!nr) throw new RunError(`Unknown node ${e.nodeId}`);
      if (stale(nr, e.launch)) return { state: s, effects: [] };
      return { state: { ...s, nodes: { ...s.nodes, [e.nodeId]: { ...nr, sessionId: e.sessionId } } }, effects: [] };
    }
    case 'node.finished': {
      // A branch still running when the run was cancelled or another branch failed it: nothing to do.
      // What it cost still counts.
      if (ended(s)) return { state: spent(s, e.costUsd), effects: [] };
      // An executor the run stopped waiting for (the step was retried or interrupted since): its result is dropped.
      const nr = s.nodes[e.nodeId];
      if (nr && stale(nr, e.launch)) return { state: spent(s, e.costUsd), effects: [] };
      if (!s.active.includes(e.nodeId) || s.nodes[e.nodeId]?.status !== 'running') throw new RunError(`${e.nodeId} is not running.`);
      const base = s.nodes[e.nodeId]!.input ?? s.packet;
      const packet: HandOff = { ...base, ...e.packet, workItem: s.packet.workItem };
      const used = { ...s.used, turns: s.used.turns + (e.turns ?? 0), costUsd: s.used.costUsd + (e.costUsd ?? 0) };
      return settle(finish(wf, { ...s, used }, e.nodeId, e.outcome, packet, e.at));
    }
    case 'node.cost':
      return { state: spent(s, e.costUsd), effects: [] };
    case 'gate.decided': {
      if (!s.active.includes(e.nodeId) || s.nodes[e.nodeId]?.status !== 'waiting') throw new RunError(`${e.nodeId} is not waiting for a decision.`);
      const packet = { ...(s.nodes[e.nodeId]!.input ?? s.packet), ...e.packet };
      const outcome = e.approved ? 'pass' : 'fail';
      const rejectedEnd = !e.approved && !outgoing(wf, e.nodeId).some((x) => x.when === 'fail');
      const nodes = { ...s.nodes, [e.nodeId]: { ...s.nodes[e.nodeId]!, status: e.approved ? ('passed' as const) : ('failed' as const), output: packet, endedAt: e.at } };
      const logged = { ...s, nodes, log: [...s.log, `${e.nodeId}: ${e.approved ? 'approved' : 'rejected'}`] };
      // Rejecting a gate that has nowhere to go stops the whole run.
      if (rejectedEnd) return { state: endRun(logged, 'cancelled', e.at), effects: [{ type: 'finished', status: 'cancelled' }] };
      // A run another branch paused stays paused: the gate's next steps are held back with the rest until resume.
      const status: RunStatus = s.status === 'paused' ? 'paused' : 'running';
      return settle(propagate(wf, withActive({ ...logged, status }, s.active.filter((x) => x !== e.nodeId)), e.nodeId, { packet, outcome }, e.at));
    }
    case 'tick': {
      const used = { ...s.used, minutes: s.used.minutes + e.minutes };
      const reason = s.status === 'running' ? overBudget(wf, { ...s, used }) : null;
      if (reason) return { state: { ...s, used, status: 'paused', pauseReason: reason, log: [...s.log, `paused: ${reason}`] }, effects: [{ type: 'paused', reason }] };
      return { state: { ...s, used }, effects: [] };
    }
    case 'resume': {
      if (s.status !== 'paused') throw new RunError('Only a paused run can resume.');
      const cost = e.costLimitUsd ?? costLimit(wf, s);
      if (cost !== undefined && s.used.costUsd >= cost) throw new RunError(`The run has cost $${s.used.costUsd.toFixed(2)}. Raise its cost limit above that to resume.`);
      // Resuming grants the run its budget, loops and cycle rounds again from here (the user chose to continue).
      let step: Step = { state: { ...granted(s), ...(e.costLimitUsd !== undefined ? { costLimitUsd: e.costLimitUsd } : {}), status: 'running', pauseReason: null, blocked: [] }, effects: [] };
      for (const b of s.blocked) {
        const next = enter(wf, step.state, b.nodeId, b.token, e.at);
        step = { state: next.state, effects: [...step.effects, ...next.effects] };
      }
      return settle(step);
    }
    case 'retry-from': {
      // WF-07: spent money is never forgotten, so a run over its cost limit is resumed with a higher one first.
      const limit = costLimit(wf, s);
      if (s.status === 'paused' && limit !== undefined && s.used.costUsd >= limit) throw new RunError(`The run has cost $${s.used.costUsd.toFixed(2)}. Raise its cost limit above that and resume, then retry.`);
      const target = node(wf, e.nodeId);
      const nodes = { ...s.nodes };
      const reset = new Set(downstream(wf, target.id));
      // Every node after the retried one starts over; their pending inputs are dropped.
      // The launch count carries on, so a result from an executor started before the retry is recognised as stale.
      // A step still running counts as launched again, so its executor's late result is dropped too.
      for (const id of reset) {
        const was = s.nodes[id];
        nodes[id] = { ...blankNode(), input: was?.input ?? null, launch: (was?.launch ?? 0) + (was?.status === 'running' && id !== target.id ? 1 : 0) };
      }
      const inbox = Object.fromEntries(Object.entries(s.inbox).filter(([id]) => !reset.has(id)));
      // A join after the retried step keeps what its other inputs already sent: steps outside the retried part do
      // not run again, so their results (or skips) are filled back in from what they finished with.
      const back = backEdges(wf);
      for (const id of reset) {
        if (id === target.id) continue;
        for (const x of incoming(wf, id)) {
          const from = s.nodes[x.from];
          if (back.has(x.index) || reset.has(x.from) || !from) continue;
          if (from.status === 'skipped') inbox[id] = { ...inbox[id], [String(x.index)]: null };
          if ((from.status === 'passed' || from.status === 'failed') && from.output) {
            const outcome = from.status === 'passed' ? 'pass' : 'fail';
            const taken = x.when ? x.when === outcome : outcome === 'pass';
            inbox[id] = { ...inbox[id], [String(x.index)]: taken ? { packet: from.output, outcome } : null };
          }
        }
      }
      const packet = s.nodes[target.id]?.input ?? s.packet;
      // A branch outside the retried part that failed for good has still failed.
      const deadEnds = (s.deadEnds ?? []).filter((id) => !reset.has(id));
      const fresh = withActive({ ...(s.status === 'paused' ? granted(s) : s), nodes, inbox, status: 'running', pauseReason: null, blocked: [], failedBranch: deadEnds.length > 0, deadEnds, log: [...s.log, `retry from ${target.id}`] }, s.active.filter((x) => !reset.has(x)));
      // Steps a pause held back outside the retried part start too: the run is no longer paused, and nothing else
      // would ever start them. Those inside it run again when the retried step reaches them.
      let step = enter(wf, fresh, target.id, { packet, outcome: 'pass' }, e.at);
      for (const b of s.blocked) {
        if (reset.has(b.nodeId)) continue;
        const next = enter(wf, step.state, b.nodeId, b.token, e.at);
        step = { state: next.state, effects: [...step.effects, ...next.effects] };
      }
      return settle(step);
    }
    case 'interrupt': {
      if (ended(s)) return { state: s, effects: [] };
      const lost = s.active.filter((id) => s.nodes[id]?.status === 'running');
      if (!lost.length && s.status !== 'running') return { state: s, effects: [] };
      const nodes = { ...s.nodes };
      // Back to pending, with the launch counted, so a late result from the lost executor is never taken.
      for (const id of lost) nodes[id] = { ...nodes[id]!, status: 'pending', launch: (nodes[id]!.launch ?? 0) + 1 };
      const held = lost.map((id) => ({ nodeId: id, token: { packet: s.nodes[id]!.input ?? s.packet, outcome: 'pass' as const } }));
      const already = s.status === 'paused';
      const reason = already ? (s.pauseReason ?? e.reason) : e.reason;
      const state = withActive({ ...s, nodes, status: 'paused', pauseReason: reason, blocked: [...s.blocked, ...held], log: already ? s.log : [...s.log, `paused: ${reason}`] }, s.active.filter((id) => !lost.includes(id)));
      return { state: { ...state, current: state.active[0] ?? state.blocked[0]?.nodeId ?? null }, effects: already ? [] : [{ type: 'paused', reason }] };
    }
    case 'cancel':
      // Cancelling a run that has already ended changes nothing.
      if (ended(s)) return { state: s, effects: [] };
      return { state: endRun(s, 'cancelled', e.at), effects: [{ type: 'finished', status: 'cancelled' }] };
  }
}

export function downstream(wf: Workflow, fromId: string): string[] {
  const seen = new Set<string>([fromId]);
  const queue = [fromId];
  while (queue.length) {
    const id = queue.shift()!;
    for (const e of outgoing(wf, id)) {
      if (seen.has(e.to)) continue;
      seen.add(e.to);
      queue.push(e.to);
    }
  }
  return [...seen];
}
