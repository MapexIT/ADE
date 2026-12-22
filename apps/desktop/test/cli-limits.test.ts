import { describe, expect, it } from 'vitest';
import { CLI_STATUS_REFRESH_SETTING, CliLimits, parseSetting, readCliStatusRefresh, type AgentId } from '@ade/contracts';
import { CliLimitsService, FileCliLimitsReader, codexWindowLabel, fromClaudeUsage, fromCodexRateLimits, moneyFormat, type CliLimitsReader } from '../src/host/cli-limits.ts';
import { agoText, everyText, leftText, limitsNote, pageActive, refreshLine, resetText, tightest } from '../src/renderer/src/lib/cli-page.ts';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

describe('ST-09: CLI limits from Codex (account/rateLimits/read)', () => {
  it("names windows as Codex's /status does", () => {
    expect(codexWindowLabel(300)).toBe('5h limit');
    expect(codexWindowLabel(10080)).toBe('Weekly limit');
    expect(codexWindowLabel(30)).toBe('30m limit');
    expect(codexWindowLabel(2880)).toBe('2d limit');
    expect(codexWindowLabel(null)).toBe('Limit');
  });

  it('reads the single snapshot: used percent, reset in seconds, credits and plan', () => {
    const r = fromCodexRateLimits({
      rateLimits: {
        limitId: 'codex',
        primary: { usedPercent: 38, windowDurationMins: 300, resetsAt: 1_800_000_000 },
        secondary: { usedPercent: 120, windowDurationMins: 10080, resetsAt: null },
        credits: { unlimited: false, balance: '42' },
        planType: 'plus',
      },
    });
    expect(r?.windows).toEqual([
      { label: '5h limit', usedPercent: 38, resetsAt: new Date(1_800_000_000_000).toISOString() },
      // Clamped: never more than all of it.
      { label: 'Weekly limit', usedPercent: 100, resetsAt: null },
    ]);
    expect(r?.extra).toBe('Credits: 42');
    expect(r?.plan).toBe('plus');
  });

  it('prefers one snapshot per limit, other limits named in front', () => {
    const r = fromCodexRateLimits({
      rateLimits: { primary: { usedPercent: 1, windowDurationMins: 300, resetsAt: null } },
      rateLimitsByLimitId: {
        codex: { limitId: 'codex', primary: { usedPercent: 10, windowDurationMins: 300, resetsAt: null } },
        other: { limitId: 'other', limitName: 'GPT-5 Pro', secondary: { usedPercent: 50, windowDurationMins: 10080, resetsAt: null } },
      },
    });
    expect(r?.windows.map((w) => `${w.label} ${w.usedPercent}`)).toEqual(['5h limit 10', 'GPT-5 Pro Weekly limit 50']);
  });

  it('refuses an answer of another shape instead of guessing', () => {
    expect(fromCodexRateLimits(null)).toBeNull();
    expect(fromCodexRateLimits({ something: 1 })).toBeNull();
  });
});

describe('ST-09: CLI limits from Claude Code (get_usage)', () => {
  it('reads the 5-hour, weekly and per-model windows and extra usage', () => {
    const l = fromClaudeUsage('claude-code', {
      subscription_type: 'max',
      rate_limits_available: true,
      rate_limits: {
        five_hour: { utilization: 25, resets_at: '2026-12-18T15:00:00Z' },
        seven_day: { utilization: 60.4, resets_at: null },
        seven_day_opus: null,
        model_scoped: [{ display_name: 'Fable', utilization: 10, resets_at: null }],
        extra_usage: { is_enabled: true, monthly_limit: 5000, used_credits: 1234, utilization: 24, currency: 'USD' },
      },
    });
    expect(l?.state).toBe('ok');
    expect(l?.plan).toBe('max');
    expect(l?.windows).toEqual([
      { label: '5-hour limit', usedPercent: 25, resetsAt: '2026-12-18T15:00:00.000Z' },
      { label: 'Weekly limit', usedPercent: 60.4, resetsAt: null },
      { label: 'Weekly limit (Fable)', usedPercent: 10, resetsAt: null },
    ]);
    // The CLI gives amounts in minor units (cents for USD).
    expect(l?.extra).toBe('Extra usage: $12.34 of $50.00 used this month');
    expect(CliLimits.safeParse(l).success).toBe(true);
  });

  it('reads extra usage in the currency given, and without a monthly cap', () => {
    const base = { subscription_type: 'max', rate_limits_available: true };
    const eur = fromClaudeUsage('claude-code', { ...base, rate_limits: { extra_usage: { is_enabled: true, monthly_limit: null, used_credits: 250, utilization: null, currency: 'EUR' } } });
    expect(eur?.extra).toBe('Extra usage: €2.50 used this month');
    const none = fromClaudeUsage('claude-code', { ...base, rate_limits: { extra_usage: { is_enabled: true, monthly_limit: 1000, used_credits: 0, utilization: 0, currency: null } } });
    expect(none?.extra).toBe('Extra usage: $0.00 of $10.00 used this month');
    expect(moneyFormat('JPY')(500)).toBe('¥500');
    expect(moneyFormat('nonsense')(199)).toBe('$1.99');
  });

  it('says when plan limits do not apply, and refuses another shape', () => {
    expect(fromClaudeUsage('claude-code', { rate_limits_available: false, rate_limits: null, subscription_type: null })?.state).toBe('no-plan');
    expect(fromClaudeUsage('claude-code', { usage: 1 })).toBeNull();
  });
});

describe('ST-09: asking the CLIs', () => {
  const answer = (agent: AgentId, used: number): CliLimits => ({ agent, state: 'ok', reason: null, plan: null, windows: [{ label: 'x', usedPercent: used, resetsAt: null }], extra: null, at: new Date().toISOString() });

  it('reuses a young answer, asks again when it is older than the page period, and asks once at a time', async () => {
    let asked = 0;
    let t = 1_000_000;
    const reader: CliLimitsReader = { read: async (agent) => answer(agent, ++asked) };
    const service = new CliLimitsService(reader, () => t);
    const [first] = await service.get(['codex'], 30);
    expect(first?.windows[0]?.usedPercent).toBe(1);
    t += 10_000;
    expect((await service.get(['codex'], 30))[0]?.windows[0]?.usedPercent).toBe(1);
    t += 20_000;
    expect((await service.get(['codex'], 30))[0]?.windows[0]?.usedPercent).toBe(2);
    // Two asks at once start one CLI.
    t += 60_000;
    const both = await Promise.all([service.get(['codex'], 30), service.get(['codex'], 30)]);
    expect(both.map((b) => b[0]?.windows[0]?.usedPercent)).toEqual([3, 3]);
    expect(asked).toBe(3);
  });

  it('never asks a CLI that has no command for it, and turns a throw into "failed"', async () => {
    const service = new CliLimitsService({ read: () => Promise.reject(new Error('boom')) });
    const [gemini, codex] = await service.get(['gemini', 'codex'], 0);
    expect(gemini?.state).toBe('not-supported');
    expect(codex).toMatchObject({ state: 'failed', reason: 'boom' });
  });

  it('end-to-end runs read the answers from a file, every time', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ade-cli-limits-'));
    const file = join(dir, 'limits.json');
    writeFileSync(file, JSON.stringify([{ agent: 'codex', windows: [{ label: '5h limit', usedPercent: 40, resetsAt: null }] }]));
    const reader = new FileCliLimitsReader(file);
    expect((await reader.read('codex')).windows[0]?.usedPercent).toBe(40);
    expect((await reader.read('claude-code')).state).toBe('not-supported');
    writeFileSync(file, JSON.stringify([{ agent: 'codex', windows: [{ label: '5h limit', usedPercent: 70, resetsAt: null }] }]));
    expect((await reader.read('codex')).windows[0]?.usedPercent).toBe(70);
    expect((await new FileCliLimitsReader(null).read('codex')).state).toBe('not-supported');
  });
});

describe('ST-09: the CLIs page', () => {
  it('keeps the refresh period to the choices, 30 seconds by default', () => {
    expect(readCliStatusRefresh(undefined)).toBe(30);
    expect(readCliStatusRefresh(60)).toBe(60);
    expect(readCliStatusRefresh(3)).toBe(30);
    expect(parseSetting(CLI_STATUS_REFRESH_SETTING, 5).ok).toBe(false);
    expect(parseSetting(CLI_STATUS_REFRESH_SETTING, 120)).toEqual({ ok: true, value: 120 });
  });

  it('words the period, the age and the pause', () => {
    expect(everyText(10)).toBe('Every 10 seconds');
    expect(everyText(60)).toBe('Every minute');
    expect(everyText(120)).toBe('Every 2 minutes');
    expect(agoText(null, 0)).toBe('not yet');
    expect(agoText(1000, 2000)).toBe('just now');
    expect(agoText(0, 45_000)).toBe('45 s ago');
    expect(agoText(0, 180_000)).toBe('3 min ago');
    expect(refreshLine(0, 12_000, 30, true)).toBe('Updated 12 s ago · every 30 seconds');
    expect(refreshLine(0, 12_000, 30, false)).toBe('Paused while ADE is not in focus · updated 12 s ago');
  });

  it('says what is left, when it resets and which window is tightest', () => {
    const now = new Date(2026, 11, 18, 9, 0);
    expect(resetText(new Date(2026, 11, 18, 14, 30).toISOString(), now)).toBe('resets 14:30');
    expect(resetText(new Date(2026, 11, 20, 8, 5).toISOString(), now)).toBe('resets 08:05 on 20 Dec');
    expect(resetText(null, now)).toBeNull();
    expect(leftText({ label: 'x', usedPercent: 37.6, resetsAt: null })).toBe('62% left');
    expect(leftText({ label: 'x', usedPercent: null, resetsAt: null })).toBe('Not reported');
    const l: CliLimits = { agent: 'codex', state: 'ok', reason: null, plan: null, extra: null, at: '', windows: [{ label: 'a', usedPercent: 20, resetsAt: null }, { label: 'b', usedPercent: 70, resetsAt: null }] };
    expect(tightest(l)?.label).toBe('b');
    expect(limitsNote(null)).toBe('Asking the CLI…');
    expect(limitsNote({ ...l, state: 'failed', reason: 'Codex did not answer within 25 seconds.' })).toBe('Could not ask the CLI: Codex did not answer within 25 seconds.');
  });

  it('refreshes only while ADE is shown and has focus', () => {
    expect(pageActive({ visibilityState: 'visible', hasFocus: () => true })).toBe(true);
    expect(pageActive({ visibilityState: 'visible', hasFocus: () => false })).toBe(false);
    expect(pageActive({ visibilityState: 'hidden', hasFocus: () => true })).toBe(false);
  });
});
