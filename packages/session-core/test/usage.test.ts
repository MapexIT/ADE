import type { AgentId, SessionEvent, TurnTokens } from '@ade/contracts';
import { describe, expect, it } from 'vitest';
import {
  buildUsage,
  costFigure,
  lastSevenDays,
  limitWords,
  liveContextText,
  localDayKey,
  tokenFigure,
  tokensShort,
  usageReadout,
  usageTotals,
  usageTurns,
  type UsageSessionInput,
} from '../src/usage.ts';

// Local times, so day boundaries hold in any time zone the tests run in.
const NOW = new Date(2026, 11, 1, 15, 0);
const at = (dayOffset: number, hour: number, minute = 0) => new Date(2026, 11, 1 + dayOffset, hour, minute).toISOString();

let seq = 0;
const base = (sessionId: string, ts: string) => ({ sessionId, seq: seq++, ts });
const features = (sid: string, ts: string): SessionEvent => ({ ...base(sid, ts), type: 'agent.features', subagents: false });
const tokens = (input: number, output: number, extra: Partial<TurnTokens> = {}): TurnTokens => ({
  input,
  output,
  cachedRead: null,
  cachedWrite: null,
  thought: null,
  total: input + output,
  ...extra,
});
const ended = (sid: string, ts: string, t: TurnTokens | null, costUsd: number | null = null): SessionEvent => ({
  ...base(sid, ts),
  type: 'turn.ended',
  turnId: `t${seq}`,
  stopReason: 'end_turn',
  usage: { inputTokens: null, outputTokens: null, costUsd, contextUsed: null, contextSize: null },
  tokens: t,
});
const session = (id: string, agentId: AgentId, events: SessionEvent[]): UsageSessionInput => ({ id, agentId, events });
const input = (sessions: UsageSessionInput[], extra: Partial<Parameters<typeof buildUsage>[0]> = {}) => ({
  sessions,
  agents: [] as AgentId[],
  limits: [],
  live: [],
  now: NOW,
  ...extra,
});

describe('usageTurns', () => {
  it('turns the cumulative cost into what each turn added, restarting at each agent start', () => {
    const turns = usageTurns(
      session('s1', 'claude-code', [
        features('s1', at(0, 9)),
        ended('s1', at(0, 9, 5), tokens(100, 50), 0.1),
        ended('s1', at(0, 9, 10), tokens(100, 50), 0.25),
        features('s1', at(0, 10)),
        ended('s1', at(0, 10, 5), tokens(10, 5), 0.05),
        // A fall without a start: the agent restarted its count, so the new total is this turn's.
        ended('s1', at(0, 10, 10), tokens(10, 5), 0.02),
      ]),
    );
    expect(turns.map((t) => Number(t.cost?.toFixed(4)))).toEqual([0.1, 0.15, 0.05, 0.02]);
  });

  it('keeps tokens null for a turn without counts and treats a missing cache count as 0', () => {
    const [none, some] = usageTurns(session('s1', 'opencode', [ended('s1', at(0, 9), null), ended('s1', at(0, 10), tokens(200, 20))]));
    expect(none).toMatchObject({ input: null, output: null, cached: null, cost: null });
    expect(some).toMatchObject({ input: 200, output: 20, cached: 0 });
  });

  it('subtracts cached tokens from the input of an agent that counts them inside it (Gemini CLI)', () => {
    const [g] = usageTurns(session('s1', 'gemini', [ended('s1', at(0, 9), tokens(1000, 10, { cachedRead: 600 }))]));
    expect(g).toMatchObject({ input: 400, cached: 600 });
    const [c] = usageTurns(session('s2', 'claude-code', [ended('s2', at(0, 9), tokens(1000, 10, { cachedRead: 600, cachedWrite: 50 }))]));
    expect(c).toMatchObject({ input: 1000, cached: 650 });
  });
});

describe('usageTotals', () => {
  it('says 0 with no turns and null ("Not reported") with turns that reported nothing', () => {
    expect(usageTotals([])).toMatchObject({ turns: 0, input: 0, output: 0, cost: 0 });
    const t = usageTotals(usageTurns(session('s1', 'codex', [ended('s1', at(0, 9), null)])));
    expect(t).toMatchObject({ turns: 1, sessions: 1, input: null, output: null, cached: null, cost: null });
    expect(tokenFigure(t.input, t.partialTokens)).toBe('Not reported');
    expect(costFigure(t)).toBe('Not reported');
  });

  it('marks totals as partial when only some turns reported', () => {
    const t = usageTotals(usageTurns(session('s1', 'codex', [ended('s1', at(0, 9), null), ended('s1', at(0, 10), tokens(12_000, 345))])));
    expect(t).toMatchObject({ input: 12_000, output: 345, partialTokens: true });
    expect(tokenFigure(t.input, t.partialTokens)).toBe('at least 12.0k');
  });
});

describe('buildUsage', () => {
  it('splits today from the last 7 days and leaves older turns out of the history', () => {
    const [cli] = buildUsage(
      input([
        session('a', 'codex', [ended('a', at(0, 9), tokens(1000, 100)), ended('a', at(0, 14), tokens(500, 50))]),
        session('b', 'codex', [ended('b', at(-1, 23, 30), tokens(2000, 200))]),
        session('c', 'codex', [ended('c', at(-8, 12), tokens(9999, 999))]),
      ]),
    );
    expect(cli!.agentId).toBe('codex');
    expect(cli!.today).toMatchObject({ turns: 2, sessions: 1, input: 1500, output: 150, cost: null });
    expect(cli!.history.map((d) => d.day)).toEqual(lastSevenDays(NOW));
    expect(cli!.history.at(-1)).toMatchObject({ day: localDayKey(NOW), turns: 2, tokens: 1650 });
    expect(cli!.history.at(-2)).toMatchObject({ turns: 1, tokens: 2200 });
    expect(cli!.history.slice(0, 5).every((d) => d.turns === 0 && d.tokens === 0)).toBe(true);
  });

  it('shows a card for every installed CLI in a fixed order, also without usage', () => {
    const cards = buildUsage(input([], { agents: ['gemini', 'claude-code', 'codex'] }));
    expect(cards.map((c) => c.agentId)).toEqual(['codex', 'claude-code', 'gemini']);
    expect(cards[0]!.today).toMatchObject({ turns: 0, input: 0 });
  });

  it('reads the newest limit window and totals the turns since it started', () => {
    const resetsAt = new Date(2026, 11, 1, 17, 0).toISOString(); // a 5-hour window from 12:00
    const window = (ts: string, utilization: number): SessionEvent => ({
      ...base('a', ts),
      type: 'usage.window',
      turnId: null,
      limit: { window: 'five_hour', minutes: 300, status: 'allowed', utilization, resetsAt },
    });
    const [cli] = buildUsage(
      input([session('a', 'claude-code', [ended('a', at(0, 11), tokens(100, 10), 0.5), window(at(0, 13), 0.2), ended('a', at(0, 13, 30), tokens(300, 30), 0.8), window(at(0, 14), 0.34)])]),
    );
    expect(cli!.window).toMatchObject({ window: 'five_hour', utilization: 0.34 });
    expect(cli!.window!.totals).toMatchObject({ turns: 1, input: 300 });
    expect(Number(cli!.window!.totals!.cost!.toFixed(2))).toBe(0.3);
    expect(limitWords(cli!, NOW).line).toMatch(/^Within the 5-hour limit · 34% used · resets \d\d:\d\d$/);
  });

  it('drops a window whose reset has passed', () => {
    const e: SessionEvent = {
      ...base('a', at(0, 8)),
      type: 'usage.window',
      turnId: null,
      limit: { window: 'five_hour', minutes: 300, status: 'rejected', utilization: 1, resetsAt: at(0, 12) },
    };
    const [cli] = buildUsage(input([session('a', 'claude-code', [e])], { agents: ['claude-code'] }));
    expect(cli!.window).toBeNull();
    expect(limitWords(cli!, NOW)).toEqual({ line: 'No limit reached today', limited: false, note: 'No limit window reported yet' });
  });

  it('uses what the CLI itself reported for its plan over the windows ADE pieced together (ST-09)', () => {
    const e: SessionEvent = {
      ...base('a', at(0, 13)),
      type: 'usage.window',
      turnId: null,
      limit: { window: 'seven_day', minutes: 10_080, status: 'allowed', utilization: 0.05, resetsAt: new Date(NOW.getTime() + 3 * 86_400_000).toISOString() },
    };
    const [cli] = buildUsage(input([session('a', 'claude-code', [e])], { agents: ['claude-code'] }));
    const soon = new Date(NOW.getTime() + 2 * 3_600_000).toISOString();
    const plan = (used: number) => ({ agent: 'claude-code' as const, state: 'ok' as const, reason: null, plan: 'max', extra: null, at: NOW.toISOString(), windows: [
      { label: '5-hour limit', usedPercent: used, resetsAt: soon },
      { label: 'Weekly limit', usedPercent: 20, resetsAt: null },
    ] });
    const words = limitWords(cli!, NOW, 'UTC', plan(62));
    expect(words).toEqual({ line: `5-hour limit: 38% left · resets ${soon.slice(11, 16)}`, limited: false, note: 'According to the CLI' });
    expect(limitWords(cli!, NOW, 'UTC', plan(100))).toEqual({ line: `5-hour limit reached until ${soon.slice(11, 16)}`, limited: true, note: 'According to the CLI' });
    // Without an answer from the CLI, the session-based window stays.
    expect(limitWords(cli!, NOW, 'UTC', null).line).toMatch(/^Within the weekly limit · 5% used/);
    expect(limitWords(cli!, NOW, 'UTC', { ...plan(10), state: 'failed', windows: [] }).line).toMatch(/^Within the weekly limit/);
  });

  it('drops the "not reported" note for a CLI that answered for its plan', () => {
    const [cli] = buildUsage(input([session('a', 'codex', [])], { agents: ['codex'] }));
    const plan = { agent: 'codex' as const, state: 'ok' as const, reason: null, plan: 'plus', extra: null, at: NOW.toISOString(), windows: [{ label: '5h limit', usedPercent: 10, resetsAt: null }] };
    expect(limitWords(cli!, NOW, 'UTC', plan)).toEqual({ line: '5h limit: 90% left', limited: false, note: 'According to the CLI' });
  });

  it('rebuilds the same view from stored events after a restart', () => {
    const events = [features('r', at(0, 9)), ended('r', at(0, 9, 30), tokens(100, 10), 0.2), ended('r', at(0, 10), tokens(100, 10), 0.3)];
    const first = buildUsage(input([session('r', 'opencode', events)]));
    // A restart reads the same rows again, parsed from JSON.
    const again = buildUsage(input([session('r', 'opencode', JSON.parse(JSON.stringify(events)) as SessionEvent[])]));
    expect(again).toEqual(first);
    expect(Number(first[0]!.today.cost!.toFixed(2))).toBe(0.3);
  });

  it('says what holds now: a limit a turn stopped on wins over the window', () => {
    const [cli] = buildUsage(
      input([session('q', 'codex', [])], {
        agents: ['codex'],
        limits: [{ agentId: 'codex', kind: 'rate', resetAt: new Date(2026, 11, 1, 15, 20).toISOString(), reportedAt: at(0, 14, 50), sessions: ['q'] }],
      }),
    );
    const words = limitWords(cli!, NOW);
    expect(words.line).toMatch(/^Rate limited until \d\d:\d\d$/);
    expect(words.limited).toBe(true);
    expect(words.note).toBe('Limit windows not reported by Codex; ADE learns of a limit only when a turn stops on one');
  });

  it('remembers a limit reported earlier today once it has passed', () => {
    const reached: SessionEvent = { ...base('q', at(0, 10, 12)), type: 'quota.reached', turnId: null, agentId: 'codex', kind: 'usage', resetAt: at(0, 11), localAssumed: false, quote: 'x', confidence: 'error' };
    const [cli] = buildUsage(input([session('q', 'codex', [reached])]));
    expect(limitWords(cli!, NOW, 'UTC').line).toBe(`Usage limit reported today at ${new Date(at(0, 10, 12)).toISOString().slice(11, 16)}; it has passed`);
  });

  it('lists live sessions with their context fill under their CLI', () => {
    const cards = buildUsage(
      input([], {
        agents: ['codex'],
        live: [{ agentId: 'codex', sessionId: 'l', workspaceId: 'w', title: 'Fix it', state: 'working', contextUsed: 62_000, contextSize: 100_000 }],
      }),
    );
    expect(cards[0]!.live).toEqual([{ sessionId: 'l', workspaceId: 'w', title: 'Fix it', state: 'working', contextUsed: 62_000, contextSize: 100_000 }]);
    expect(liveContextText(cards[0]!.live[0]!)).toBe('Context 62%');
    expect(liveContextText({ contextUsed: null, contextSize: null })).toBe('Context not reported');
  });
});

describe('words', () => {
  it('shortens token counts', () => {
    expect(tokensShort(950)).toBe('950');
    expect(tokensShort(45_600)).toBe('45.6k');
    expect(tokensShort(182_000)).toBe('182k');
    expect(tokensShort(1_234_567)).toBe('1.23M');
  });

  it('builds the one-line readout without a cost the agent does not report', () => {
    expect(usageReadout({ agentId: 'claude-code', today: usageTotals(usageTurns(session('s', 'claude-code', [ended('s', at(0, 9), tokens(150_000, 32_000), 1.2)]))) })).toBe(
      'Claude Code today: 182k tokens · $1.20',
    );
    expect(usageReadout({ agentId: 'codex', today: usageTotals(usageTurns(session('s', 'codex', [ended('s', at(0, 9), null)]))) })).toBe('Codex today: tokens not reported');
  });
});
