import {
  AGENT_LABELS,
  PRODUCT_AGENTS,
  USAGE_REPORTING,
  type AgentId,
  type AgentQuota,
  type CliLimits,
  type CliUsage,
  type LimitWindow,
  type SessionEvent,
  type TurnTokens,
  type UsageDay,
  type UsageLimitHit,
  type UsageLiveSession,
  type UsageTotals,
} from '@ade/contracts';
import { clockText } from './quota.ts';

/**
 * ST-08 Usage per CLI, pure. Folds stored session events into what each coding CLI used today, in its current limit
 * window and over the last 7 days. Only what the agents reported counts: token counts from each turn's prompt
 * response (`turn.ended.tokens`), cost from the cumulative cost on usage reports (`turn.ended.usage.costUsd`, turned
 * into a per-turn amount within each agent conversation), limit windows (`usage.window`) and limits a turn stopped on
 * (`quota.reached`). A number nobody reported is null ("Not reported"), never 0.
 */

/** The stored events the fold reads. `agent.features` marks every agent (re)start, where the cumulative cost restarts (see `costOfConversation`). */
export const USAGE_EVENTS = ['agent.features', 'turn.ended', 'quota.reached', 'usage.window', 'aside.answered'] as const satisfies readonly SessionEvent['type'][];

export interface UsageSessionInput {
  id: string;
  agentId: AgentId;
  /** Events of `USAGE_EVENTS` types, in order. */
  events: readonly SessionEvent[];
}

/** One finished turn, as the agent reported it. */
export interface UsageTurn {
  sessionId: string;
  agentId: AgentId;
  /** When the turn ended (ms). */
  at: number;
  /** Uncached input tokens; null when the turn reported no token counts. */
  input: number | null;
  output: number | null;
  /** Cache reads plus cache writes. */
  cached: number | null;
  /** US dollars this turn added; null when the agent reported no cost. */
  cost: number | null;
  /** SR-12: an aside (a separate read-only run of the agent) rather than a turn of the session. */
  aside?: boolean;
}

const num = (v: number | null | undefined): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);

/** Uncached input, output and cached tokens of one prompt response; all null when it reported no counts. */
function tokenCounts(t: TurnTokens | null, cachedInInput: boolean): { input: number | null; output: number | null; cached: number | null } {
  if (!t || (num(t.input) === null && num(t.output) === null && num(t.total) === null)) return { input: null, output: null, cached: null };
  const read = num(t.cachedRead) ?? 0;
  const write = num(t.cachedWrite) ?? 0;
  const rawInput = num(t.input) ?? 0;
  // Agents leave a zero cache count out (OpenCode), so a turn with token counts has 0 cached when none is given.
  return { input: cachedInInput ? Math.max(0, rawInput - read) : rawInput, output: num(t.output) ?? 0, cached: read + write };
}

/** The turns of one session with their tokens and their share of the cumulative cost. */
export function usageTurns(session: UsageSessionInput): UsageTurn[] {
  const reporting = USAGE_REPORTING[session.agentId];
  const turns: UsageTurn[] = [];
  // The cost on usage reports is cumulative per agent conversation; each start begins a new one at 0.
  let costBase = 0;
  for (const e of session.events) {
    if (e.type === 'agent.features') {
      if (!reporting.costOfConversation || e.conversation === 'new') costBase = 0;
      continue;
    }
    // SR-12: an aside is its own agent conversation, so its reported cost is its own and the session's count goes on.
    if (e.type === 'aside.answered') {
      turns.push({ sessionId: session.id, agentId: session.agentId, at: Date.parse(e.ts), ...tokenCounts(e.tokens, reporting.cachedInInput), cost: num(e.costUsd), aside: true });
      continue;
    }
    if (e.type !== 'turn.ended') continue;
    const { input, output, cached } = tokenCounts(e.tokens ?? null, reporting.cachedInInput);
    const total = num(e.usage?.costUsd);
    let cost: number | null = null;
    if (total !== null) {
      // A fall means the agent restarted its count without ADE seeing a start; the new total is this turn's.
      cost = total >= costBase ? total - costBase : total;
      costBase = total;
    }
    turns.push({ sessionId: session.id, agentId: session.agentId, at: Date.parse(e.ts), input, output, cached, cost });
  }
  return turns;
}

const sumOrNull = (values: (number | null)[], turns: number): { value: number | null; partial: boolean } => {
  const known = values.filter((v): v is number => v !== null);
  if (!turns) return { value: 0, partial: false };
  if (!known.length) return { value: null, partial: false };
  return { value: known.reduce((a, b) => a + b, 0), partial: known.length < values.length };
};

/** Totals over some turns. With no turns every number is a true 0; with turns but no reports it is null. */
export function usageTotals(turns: readonly UsageTurn[]): UsageTotals {
  const n = turns.length;
  const input = sumOrNull(turns.map((t) => t.input), n);
  const output = sumOrNull(turns.map((t) => t.output), n);
  const cached = sumOrNull(turns.map((t) => t.cached), n);
  const cost = sumOrNull(turns.map((t) => t.cost), n);
  const asides = turns.filter((t) => t.aside).length;
  return {
    turns: n - asides,
    asides,
    sessions: new Set(turns.map((t) => t.sessionId)).size,
    input: input.value,
    output: output.value,
    cached: cached.value,
    cost: cost.value,
    partialTokens: input.partial,
    partialCost: cost.partial,
  };
}

/** `YYYY-MM-DD` in the machine's time. */
export function localDayKey(at: Date | number): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** The 7 local days ending with `now`'s, oldest first. */
export function lastSevenDays(now: Date): string[] {
  return Array.from({ length: 7 }, (_, i) => localDayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - (6 - i), 12)));
}

/** Midnight at the start of the oldest of the 7 days, in the machine's time: everything older is left out. */
export function usageSince(now: Date): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6);
}

export interface UsageBuildInput {
  sessions: readonly UsageSessionInput[];
  /** The CLIs to show a card for (installed ones); CLIs with usage in the 7 days are added. */
  agents: readonly AgentId[];
  /** Limits a turn stopped on that still hold, per agent (SR-11's `quota.agents`). */
  limits: readonly AgentQuota[];
  /** Sessions whose agent runs now, with their context fill. */
  live: readonly (UsageLiveSession & { agentId: AgentId })[];
  now: Date;
}

const AGENT_ORDER: readonly AgentId[] = [...PRODUCT_AGENTS, 'fake'];

/** One card per CLI: today, the current limit window, the limits, live sessions and 7 days. */
export function buildUsage(input: UsageBuildInput): CliUsage[] {
  const today = localDayKey(input.now);
  const days = lastSevenDays(input.now);
  const nowMs = input.now.getTime();
  const turnsByAgent = new Map<AgentId, UsageTurn[]>();
  const windowByAgent = new Map<AgentId, { limit: LimitWindow; at: string }>();
  const lastLimitByAgent = new Map<AgentId, UsageLimitHit>();
  for (const s of input.sessions) {
    const list = turnsByAgent.get(s.agentId) ?? [];
    list.push(...usageTurns(s));
    turnsByAgent.set(s.agentId, list);
    for (const e of s.events) {
      if (e.type === 'usage.window') {
        const prev = windowByAgent.get(s.agentId);
        if (!prev || prev.at <= e.ts) windowByAgent.set(s.agentId, { limit: e.limit, at: e.ts });
      } else if (e.type === 'quota.reached' && localDayKey(Date.parse(e.ts)) === today) {
        const prev = lastLimitByAgent.get(s.agentId);
        if (!prev || prev.reportedAt <= e.ts) lastLimitByAgent.set(s.agentId, { kind: e.kind, resetAt: e.resetAt, reportedAt: e.ts });
      }
    }
  }
  const ids = new Set<AgentId>([...input.agents, ...turnsByAgent.keys(), ...input.live.map((l) => l.agentId)]);
  return AGENT_ORDER.filter((id) => ids.has(id)).map((agentId): CliUsage => {
    const turns = turnsByAgent.get(agentId) ?? [];
    const todayTurns = turns.filter((t) => localDayKey(t.at) === today);
    const reported = windowByAgent.get(agentId);
    // A window whose reset has passed is over; what comes next is unknown until the agent reports again.
    const current = reported && !(reported.limit.resetsAt && Date.parse(reported.limit.resetsAt) <= nowMs) ? reported : null;
    const start = current?.limit.resetsAt && current.limit.minutes ? Date.parse(current.limit.resetsAt) - current.limit.minutes * 60_000 : null;
    const quota = input.limits.find((l) => l.agentId === agentId) ?? null;
    const history: UsageDay[] = days.map((day) => {
      const t = usageTotals(turns.filter((x) => localDayKey(x.at) === day));
      const tokens = t.input === null && t.output === null ? null : (t.input ?? 0) + (t.output ?? 0) + (t.cached ?? 0);
      return { day, turns: t.turns, tokens, cost: t.cost };
    });
    return {
      agentId,
      today: usageTotals(todayTurns),
      window: current
        ? { ...current.limit, reportedAt: current.at, totals: start === null ? null : usageTotals(turns.filter((t) => t.at >= start)) }
        : null,
      limit: quota ? { kind: quota.kind, resetAt: quota.resetAt, reportedAt: quota.reportedAt } : null,
      lastLimitToday: lastLimitByAgent.get(agentId) ?? null,
      live: input.live.filter((l) => l.agentId === agentId).map(({ agentId: _a, ...rest }) => rest),
      history,
    };
  });
}

// ------------------------------------------------------------------------------------------------ words

/** "1,234", "45.6k", "1.2M": a token count in a short form. */
export function tokensShort(n: number): string {
  if (n < 10_000) return Math.round(n).toLocaleString('en-GB');
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 100_000 ? 1 : 0)}k`;
  return `${(n / 1_000_000).toFixed(n < 10_000_000 ? 2 : 1)}M`;
}

/** "$1.23" or "$0.004"; the agents report US dollars. */
export function costText(usd: number): string {
  return usd > 0 && usd < 0.01 ? `$${usd.toFixed(3)}` : `$${usd.toFixed(2)}`;
}

export const NOT_REPORTED = 'Not reported';

/** A token number in words: "Not reported", or "at least 45.6k" when some turns did not report. */
export function tokenFigure(value: number | null, partial: boolean): string {
  if (value === null) return NOT_REPORTED;
  return partial ? `at least ${tokensShort(value)}` : tokensShort(value);
}

export function costFigure(t: Pick<UsageTotals, 'cost' | 'partialCost'>): string {
  if (t.cost === null) return NOT_REPORTED;
  return t.partialCost ? `at least ${costText(t.cost)}` : costText(t.cost);
}

const WINDOW_NAMES: Record<string, string> = {
  five_hour: '5-hour',
  seven_day: 'weekly',
  seven_day_opus: 'weekly Opus',
  seven_day_sonnet: 'weekly Sonnet',
  seven_day_overage_included: 'weekly',
  overage: 'extra usage',
};

/** "5-hour", "weekly"; an unknown id in words. */
export const windowName = (id: string) => WINDOW_NAMES[id] ?? id.replace(/[_-]+/g, ' ');

function resetWhen(at: string, now: Date, timeZone?: string): string {
  if (Date.parse(at) - now.getTime() < 20 * 3_600_000) return clockText(at, timeZone);
  const day = new Date(at).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', ...(timeZone ? { timeZone } : {}) });
  return `${day} ${clockText(at, timeZone)}`;
}

export interface LimitWords {
  /** The status line: "Rate limited until 14:20", "No limit reached today". */
  line: string;
  /** A limit holds now: shown on the attention tint. */
  limited: boolean;
  /** What the agent does not report, or null: "Limit windows not reported by Codex". */
  note: string | null;
}

/**
 * ST-09: the tightest window the CLI reported for its plan, in words ("5-hour limit: 38% left · resets 14:30"), or
 * null when it reported no window with a share used.
 */
export function planWindowWords(plan: CliLimits, now: Date, timeZone?: string): LimitWords | null {
  let w: CliLimits['windows'][number] | null = null;
  for (const x of plan.windows) if (x.usedPercent !== null && (w === null || x.usedPercent > (w.usedPercent ?? -1))) w = x;
  if (!w || w.usedPercent === null) return null;
  const resets = w.resetsAt && Date.parse(w.resetsAt) > now.getTime() ? resetWhen(w.resetsAt, now, timeZone) : null;
  if (w.usedPercent >= 100) return { line: `${w.label} reached${resets ? ` until ${resets}` : ''}`, limited: true, note: 'According to the CLI' };
  const left = `${w.label}: ${Math.round(100 - w.usedPercent)}% left`;
  return { line: resets ? `${left} · resets ${resets}` : left, limited: false, note: 'According to the CLI' };
}

/** ST-08: a CLI's limit status in words, as the agent reported it. */
export function limitWords(u: Pick<CliUsage, 'agentId' | 'limit' | 'window' | 'lastLimitToday'>, now: Date, timeZone?: string, plan?: CliLimits | null): LimitWords {
  const label = AGENT_LABELS[u.agentId];
  // ST-09: what the CLI itself says (its /usage or /status) wins over what ADE pieced together from its sessions.
  const asked = plan && plan.state === 'ok' ? planWindowWords(plan, now, timeZone) : null;
  const reportsWindows = USAGE_REPORTING[u.agentId].limitWindows || !!asked;
  const note = reportsWindows ? null : `Limit windows not reported by ${label}; ADE learns of a limit only when a turn stops on one`;
  if (u.limit) {
    const until = u.limit.resetAt ? ` until ${resetWhen(u.limit.resetAt, now, timeZone)}` : '';
    const line = {
      usage: u.limit.resetAt ? `Usage limit reached${until}` : 'Usage limit reached, no reset time given',
      rate: `Rate limited${until}`,
      busy: `Service overloaded${until}`,
      credit: 'Out of credit',
    }[u.limit.kind];
    return { line, limited: true, note };
  }
  if (asked) return asked;
  const w = u.window;
  if (w) {
    const name = windowName(w.window);
    const used = w.utilization !== null ? `${Math.round(w.utilization * 100)}% used` : null;
    const resets = w.resetsAt ? `resets ${resetWhen(w.resetsAt, now, timeZone)}` : null;
    if (w.status === 'rejected') return { line: `${name[0]!.toUpperCase()}${name.slice(1)} limit reached${w.resetsAt ? ` until ${resetWhen(w.resetsAt, now, timeZone)}` : ''}`, limited: true, note };
    if (w.status === 'warning') return { line: [`Nearing the ${name} limit`, used, resets].filter(Boolean).join(' · '), limited: false, note };
    return { line: [`Within the ${name} limit`, used, resets].filter(Boolean).join(' · '), limited: false, note };
  }
  if (u.lastLimitToday) {
    const what = { usage: 'Usage limit', rate: 'Rate limit', busy: 'Overloaded service', credit: 'No credit' }[u.lastLimitToday.kind];
    return { line: `${what} reported today at ${clockText(u.lastLimitToday.reportedAt, timeZone)}; it has passed`, limited: false, note };
  }
  return { line: 'No limit reached today', limited: false, note: note ?? 'No limit window reported yet' };
}

/** "Context 62%" for a live session, or "Context not reported". */
export function liveContextText(s: Pick<UsageLiveSession, 'contextUsed' | 'contextSize'>): string {
  if (s.contextUsed === null || s.contextSize === null) return 'Context not reported';
  return `Context ${Math.min(100, Math.round((s.contextUsed / s.contextSize) * 100))}%`;
}

/** The one-line readout near the context chip: "Claude Code today: 182k tokens · $1.20". */
export function usageReadout(u: Pick<CliUsage, 'agentId' | 'today'>): string {
  const t = u.today;
  const tokens = t.input === null && t.output === null ? `tokens ${NOT_REPORTED.toLowerCase()}` : `${tokenFigure((t.input ?? 0) + (t.output ?? 0) + (t.cached ?? 0), t.partialTokens)} tokens`;
  const parts = [tokens];
  // Cost only for an agent that reports it: an agent that never does would otherwise read "$0.00" on a quiet day.
  if (USAGE_REPORTING[u.agentId].cost && t.cost !== null) parts.push(costFigure(t));
  return `${AGENT_LABELS[u.agentId]} today: ${parts.join(' · ')}`;
}
