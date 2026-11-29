import { AGENT_LABELS, type AgentId, type Scorecard, type ScoreOutcome, type ScorePeriod, type ScoreRate, type ScoreRow, type ScoreSession } from '@ade/contracts';

/** HI-14: formatting and evidence for the Scorecard page. Pure, so it is unit tested. */

/** An agent's name; an id ADE does not know is shown as it is. */
export const scoreAgent = (id: string) => AGENT_LABELS[id as AgentId] ?? id;

export const PERIODS: { value: ScorePeriod; label: string; phrase: string }[] = [
  { value: 30, label: 'Last 30 days', phrase: 'in the last 30 days' },
  { value: 90, label: 'Last 90 days', phrase: 'in the last 90 days' },
  { value: null, label: 'All history', phrase: 'in all history' },
];
export const periodPhrase = (days: ScorePeriod) => PERIODS.find((p) => p.value === days)?.phrase ?? 'in all history';
export const periodKey = (workspaceId: string) => `scorecard.period.${workspaceId}`;
/** A stored period, or 30 days when nothing (or something unexpected) is stored. */
export const readPeriod = (value: unknown): ScorePeriod => (value === 90 ? 90 : value === 'all' ? null : 30);
export const writePeriod = (days: ScorePeriod) => days ?? 'all';

export const OUTCOME_WORD: Record<ScoreOutcome, string> = { landed: 'Landed', discarded: 'Discarded', open: 'Still open' };

export const percent = (r: ScoreRate) => (r.of ? Math.round((r.n / r.of) * 100) : 0);
/** "3 of 4 (75%)": the count always comes first, so a small sample reads as one. */
export function rateText(r: ScoreRate, empty = '–'): string {
  if (!r.of) return empty;
  return `${r.n} of ${r.of} (${percent(r)}%)`;
}

/** One decimal at most, without a trailing ".0". */
export function decimal(x: number): string {
  const rounded = Math.round(x * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

export function durationText(ms: number): string {
  const min = Math.round(ms / 60_000);
  if (ms > 0 && min < 1) return 'under 1 min';
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  return min % 60 ? `${h} h ${min % 60} min` : `${h} h`;
}

export const money = (usd: number) => (usd >= 10 ? `$${usd.toFixed(0)}` : `$${usd.toFixed(2)}`);

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function dateText(iso: string, now = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const opts: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) };
  return d.toLocaleDateString('en-GB', opts);
}

/** The table's columns: what each shows, how it is counted, and the sessions behind it. */
export type ScoreColumn = 'sessions' | 'landed' | 'turns' | 'corrections' | 'undone' | 'asked' | 'unsupported' | 'loops' | 'working' | 'cost';

export interface ColumnSpec {
  id: ScoreColumn;
  title: string;
  definition: string;
  value(row: ScoreRow): string;
  /** The sessions this number is made of. */
  keep(s: ScoreSession): boolean;
  /** The session's own share, shown next to it in the evidence list. */
  metric(s: ScoreSession): string;
  /** Says what the evidence list holds. */
  evidence: string;
}

export const COLUMNS: ColumnSpec[] = [
  {
    id: 'sessions',
    title: 'Sessions',
    definition: 'Sessions started in the period, in any state, including sessions run in place.',
    value: (r) => String(r.sessions),
    keep: () => true,
    metric: (s) => OUTCOME_WORD[s.outcome],
    evidence: 'Every session started in the period.',
  },
  {
    id: 'landed',
    title: 'Landed',
    definition: 'Landed out of ended (landed or discarded). Sessions still open count in neither.',
    value: (r) => rateText(r.landed, 'None ended'),
    keep: (s) => s.outcome !== 'open',
    metric: (s) => OUTCOME_WORD[s.outcome],
    evidence: 'Ended sessions: landed or discarded by you.',
  },
  {
    id: 'turns',
    title: 'Turns to land',
    definition: 'Median number of turns in landed sessions, undone turns included.',
    value: (r) => (r.turnsMedian == null ? '–' : decimal(r.turnsMedian)),
    keep: (s) => s.outcome === 'landed',
    metric: (s) => plural(s.turns, 'turn'),
    evidence: 'Landed sessions and their turns.',
  },
  {
    id: 'corrections',
    title: 'Corrections',
    definition: 'Corrections per session (ED-05): notes sent when declining a request, Interrupt and send, review comments sent to the agent, loop redirects and the first prompt after an undo.',
    value: (r) => (r.corrections == null ? '–' : `${decimal(r.corrections)} each`),
    keep: (s) => s.corrections > 0,
    metric: (s) => plural(s.corrections, 'correction'),
    evidence: 'Sessions where you corrected the agent.',
  },
  {
    id: 'undone',
    title: 'Undone turns',
    definition: 'Turns you undid (Undo in the Inspector), in all sessions together.',
    value: (r) => String(r.undone),
    keep: (s) => s.undone > 0,
    metric: (s) => plural(s.undone, 'undone turn'),
    evidence: 'Sessions with a turn you undid.',
  },
  {
    id: 'asked',
    title: 'Asked you',
    definition: 'Permission requests you had to answer, per turn. Requests a permission profile or a workspace rule answered are not counted.',
    value: (r) => (r.askedPerTurn == null ? '–' : `${decimal(r.askedPerTurn)} a turn`),
    keep: (s) => s.asked > 0,
    metric: (s) => `${plural(s.asked, 'request')} in ${plural(s.turns, 'turn')}`,
    evidence: 'Sessions that asked you to approve something.',
  },
  {
    id: 'unsupported',
    title: 'Claims without proof',
    definition: 'Claims in turn receipts (RV-16), such as "tests pass", that nothing ADE saw supports: no such run, a run before the last change, a failing run or a failing check.',
    value: (r) => rateText(r.unsupported, 'No claims'),
    keep: (s) => s.claims > 0,
    metric: (s) => `${s.unsupported} of ${plural(s.claims, 'claim')} without proof`,
    evidence: 'Sessions whose agent claimed it had tested, built or checked something.',
  },
  {
    id: 'loops',
    title: 'Loop warnings',
    definition: 'Times loop watch (WA-10) saw the agent repeat itself. A warning that became severe counts once.',
    value: (r) => String(r.loops),
    keep: (s) => s.loops > 0,
    metric: (s) => plural(s.loops, 'loop warning'),
    evidence: 'Sessions where the agent seemed to repeat itself.',
  },
  {
    id: 'working',
    title: 'Time working',
    definition: 'Median time the agent spent in turns, per ended session. Time waiting for you between turns is not counted.',
    value: (r) => (r.workingMsMedian == null ? '–' : durationText(r.workingMsMedian)),
    keep: (s) => s.outcome !== 'open' && s.turns > 0,
    metric: (s) => durationText(s.workingMs),
    evidence: 'Ended sessions and the time the agent worked in them.',
  },
  {
    id: 'cost',
    title: 'Cost',
    definition: 'Mean cost per session, over the sessions whose agent reported a cost. "Not reported" when none did.',
    value: (r) => (r.costUsdMean == null ? 'not reported' : `${money(r.costUsdMean)} each`),
    keep: (s) => s.costUsd != null,
    metric: (s) => (s.costUsd == null ? 'not reported' : money(s.costUsd)),
    evidence: 'Sessions whose agent reported a cost.',
  },
];

export const column = (id: ScoreColumn) => COLUMNS.find((c) => c.id === id)!;

/** The accessible name of a table cell: who, what, the number, and that it opens the sessions. */
export const cellLabel = (agentId: string, spec: ColumnSpec, row: ScoreRow) => `${scoreAgent(agentId)}, ${spec.title.toLowerCase()} ${spec.value(row)}, show sessions`;

export interface Evidence {
  /** Stable id of what is shown, so the same cell toggles. */
  key: string;
  title: string;
  note: string;
  items: { session: ScoreSession; metric: string }[];
}

const order = (a: ScoreSession, b: ScoreSession) => b.createdAt.localeCompare(a.createdAt);

export function columnEvidence(card: Scorecard, agentId: string, id: ScoreColumn): Evidence {
  const spec = column(id);
  const items = card.sessions
    .filter((s) => s.agentId === agentId && spec.keep(s))
    .sort(order)
    .map((session) => ({ session, metric: spec.metric(session) }));
  return { key: `col:${agentId}:${id}`, title: `${scoreAgent(agentId)} · ${spec.title}: ${plural(items.length, 'session')}`, note: spec.evidence, items };
}

export function cellEvidence(card: Scorecard, agentId: string, area: string): Evidence {
  const cell = card.cells.find((c) => c.agentId === agentId && c.area === area);
  const ids = new Set(cell?.sessionIds ?? []);
  const items = card.sessions
    .filter((s) => ids.has(s.id))
    .sort(order)
    .map((session) => ({ session, metric: OUTCOME_WORD[session.outcome] }));
  return {
    key: `area:${agentId}:${area}`,
    title: `${scoreAgent(agentId)} in ${area}: ${plural(items.length, 'session')}`,
    note: 'Landed sessions count by the files you landed; the others by the files the agent changed.',
    items,
  };
}

export function compareEvidence(card: Scorecard): Evidence {
  const byId = new Map(card.sessions.map((s) => [s.id, s]));
  const items = card.compare.flatMap((run, i) =>
    run.sessionIds.flatMap((id) => {
      const session = byId.get(id);
      return session ? [{ session, metric: `Run ${card.compare.length - i} · ${OUTCOME_WORD[session.outcome]}` }] : [];
    }),
  );
  return { key: 'compare', title: `Compare runs: ${plural(card.compare.length, 'run')}`, note: 'Sessions started together from one prompt (PL-03), newest run first.', items };
}

export interface CompareSummary {
  runs: number;
  wins: { agentId: string; n: number }[];
  none: number;
  open: number;
}

export function compareSummary(card: Pick<Scorecard, 'compare'>): CompareSummary {
  const wins = new Map<string, number>();
  let none = 0;
  let open = 0;
  for (const run of card.compare) {
    if (run.open) open++;
    else if (!run.landedBy.length) none++;
    for (const a of run.landedBy) wins.set(a, (wins.get(a) ?? 0) + 1);
  }
  return { runs: card.compare.length, wins: [...wins.entries()].map(([agentId, n]) => ({ agentId, n })), none, open };
}

/** "6 runs. Landed: Codex 3, Claude Code 2, none 1. Still open: 1." */
export function compareText(s: CompareSummary): string {
  if (!s.runs) return 'No compare runs in this period.';
  const parts = [...s.wins.map((w) => `${scoreAgent(w.agentId)} ${w.n}`), ...(s.none ? [`none ${s.none}`] : [])];
  return [`${plural(s.runs, 'run')}.`, parts.length ? `Landed: ${parts.join(', ')}.` : '', s.open ? `Still open: ${s.open}.` : ''].filter(Boolean).join(' ');
}

export function steeringText(s: Pick<ScoreSession, 'corrections' | 'undone'>): string {
  return [s.corrections ? plural(s.corrections, 'correction') : '', s.undone ? plural(s.undone, 'undone turn') : ''].filter(Boolean).join(', ');
}

/** The headline line above the tables. */
export function summaryText(card: Pick<Scorecard, 'sessions'>): string {
  const ended = card.sessions.filter((s) => s.outcome !== 'open');
  const landed = ended.filter((s) => s.outcome === 'landed').length;
  const agents = new Set(card.sessions.map((s) => s.agentId)).size;
  return `${plural(card.sessions.length, 'session')} by ${plural(agents, 'agent')}. ${ended.length} ended, ${landed} landed.`;
}

const cellText = (t: string) => t.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');

function table(head: string[], rows: string[][]): string {
  return [`| ${head.map(cellText).join(' | ')} |`, `| ${head.map(() => '---').join(' | ')} |`, ...rows.map((r) => `| ${r.map(cellText).join(' | ')} |`)].join('\n');
}

/** The three tables and the steering list, for "Copy as Markdown". The only export, and it stays local. */
export function scorecardMarkdown(card: Scorecard, workspaceName: string): string {
  const out: string[] = [`## Scorecard: ${workspaceName} (${PERIODS.find((p) => p.value === card.days)?.label.toLowerCase() ?? 'all history'})`, '', `Built from ADE's own history on this machine. ${summaryText(card)}`];
  if (card.truncated) out.push('', 'Only the newest 500 sessions are counted.');
  out.push('', '### Agents', '', table(['Agent', ...COLUMNS.map((c) => c.title)], card.rows.map((r) => [`${scoreAgent(r.agentId)}${r.few ? ' (few sessions)' : ''}`, ...COLUMNS.map((c) => c.value(r))])));
  if (card.areas.length) {
    const rows = card.rows.map((r) => [scoreAgent(r.agentId), ...card.areas.map((a) => {
      const cell = card.cells.find((c) => c.agentId === r.agentId && c.area === a);
      return cell ? rateText(cell.landed, `${plural(cell.sessionIds.length, 'session')} open`) : '–';
    })]);
    out.push('', '### By area (landed out of ended)', '', table(['Agent', ...card.areas], rows));
  }
  out.push('', '### Compare runs', '', compareText(compareSummary(card)));
  const byId = new Map(card.sessions.map((s) => [s.id, s]));
  const steering = card.steering.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
  if (steering.length) {
    out.push('', '### Needed the most steering', '');
    steering.forEach((s, i) => out.push(`${i + 1}. "${cellText(s.title)}" - ${scoreAgent(s.agentId)} - ${steeringText(s)}`));
  }
  return `${out.join('\n')}\n`;
}

/** Shade of a matrix cell: the violet token at 20, 40, 60 or 80 per cent. None for a small sample. */
export function shade(r: ScoreRate, few: number): 0 | 20 | 40 | 60 | 80 {
  if (r.of < few) return 0;
  const p = r.n / r.of;
  return p > 0.75 ? 80 : p > 0.5 ? 60 : p > 0.25 ? 40 : 20;
}
