import { QuotaSettings, type DistributiveOmit, type NewSessionEvent, type SessionEvent } from '@ade/contracts';
import { describe, expect, it } from 'vitest';
import {
  agentQuota,
  agentQuotaText,
  applyEvent,
  canWait,
  cutOffSection,
  detectQuota,
  emptyView,
  foldQuota,
  maskQuote,
  parseReset,
  pickerQuotaText,
  quotaHolds,
  type quotaKindOf,
  quotaNeedsYou,
  quotaSentence,
  suggestedResume,
  untilText,
  validPattern,
} from '../src/index.ts';

// 2026-11-30 13:47:00 in Copenhagen (UTC+1 in winter) is 12:47 UTC.
const NOW = new Date('2026-11-30T12:47:00Z');
const CPH = 'Europe/Copenhagen';

describe('detectQuota: kinds', () => {
  const kinds: [string, string, ReturnType<typeof quotaKindOf>][] = [
    // Samples from the installed adapters (docs/DECISIONS.md, SR-11).
    ['Claude Code session limit', "Internal error: You've hit your session limit · resets 3pm", 'usage'],
    ['Claude Code weekly limit', "Internal error: You've hit your weekly limit · resets Dec 3, 3pm", 'usage'],
    ['Claude Code spend limit', "Internal error: You've hit your monthly spend limit.", 'usage'],
    ['Claude Code no quota title', 'The Claude account has no available quota.', 'usage'],
    ['Codex usage limit (curly apostrophe)', 'You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro) or try again at 3:05 PM.', 'usage'],
    ['fake agent e2e wording', 'Usage limit reached. Try again in 3 seconds.', 'usage'],
    ['Claude rate limit', 'Claude is temporarily rate limited.', 'rate'],
    ['HTTP 429', 'API Error: 429 Too Many Requests', 'rate'],
    ['OpenAI rate limit reached', 'Rate limit reached for gpt-5 in organization org-x on tokens per min. Please try again in 40s.', 'rate'],
    // Gemini CLI's ACP prompt handler turns every HTTP 429 (rate and daily quota alike) into this error, code 429.
    ['Gemini CLI 429', 'Rate limit exceeded. Try again later.', 'rate'],
    ['overloaded', 'Claude is temporarily overloaded.', 'busy'],
    ['529', 'HTTP 529 (overloaded). Next attempt in 8s.', 'busy'],
    ['service unavailable', 'Service temporarily unavailable', 'busy'],
    ['out of credits', 'You are out of credits.', 'credit'],
    ['Claude out of usage credits', "You're out of usage credits", 'credit'],
    ['insufficient_quota', '{"error":{"type":"insufficient_quota","message":"You exceeded your current quota"}}', 'credit'],
    ['Codex quota exceeded', 'Quota exceeded. Check your plan and billing details.', 'credit'],
  ];
  it.each(kinds)('%s', (_name, text, kind) => {
    expect(detectQuota(text, { now: NOW, timeZone: CPH })?.kind).toBe(kind);
  });

  it('ignores errors that are not limits', () => {
    expect(detectQuota('The fake agent failed on purpose.', { now: NOW })).toBeNull();
    expect(detectQuota('Internal error: ENOENT: no such file', { now: NOW })).toBeNull();
    expect(detectQuota('   ', { now: NOW })).toBeNull();
  });

  it('reads a closing message only when it is short', () => {
    const short = 'Usage limit reached. Try again in 2 minutes.';
    expect(detectQuota(short, { now: NOW, source: 'message' })).toMatchObject({ kind: 'usage', confidence: 'message' });
    const long = `I added retry logic. ${'When the API returns 429 (rate limit), we back off exponentially. '.repeat(10)}`;
    expect(long.length).toBeGreaterThan(400);
    expect(detectQuota(long, { now: NOW, source: 'message' })).toBeNull();
    // The same long text as an error is still a finding.
    expect(detectQuota(long, { now: NOW, source: 'error' })?.kind).toBe('rate');
  });

  it('extra patterns mark a usage limit; invalid ones are left out and rejected by Settings', () => {
    expect(detectQuota('Allowance exhausted for today', { now: NOW })).toBeNull();
    expect(detectQuota('Allowance exhausted for today', { now: NOW, extraPatterns: ['allowance\\s+exhausted'] })?.kind).toBe('usage');
    expect(detectQuota('Allowance exhausted', { now: NOW, extraPatterns: ['(unclosed', 'allowance'] })?.kind).toBe('usage');
    expect(validPattern('(unclosed')).toBe(false);
    expect(validPattern('allowance')).toBe(true);
    expect(QuotaSettings.safeParse({ patterns: ['(unclosed'] }).success).toBe(false);
    expect(QuotaSettings.safeParse({ patterns: ['ok'] }).success).toBe(true);
    expect(QuotaSettings.safeParse({ patterns: Array.from({ length: 11 }, (_, i) => `p${i}`) }).success).toBe(false);
    expect(QuotaSettings.parse({})).toEqual({ marginMinutes: 2, patterns: [], notify: true });
  });

  it('out of credit has no reset and offers no waiting', () => {
    const f = detectQuota('You are out of credits. Resets at 15:00.', { now: NOW, timeZone: CPH })!;
    expect(f.kind).toBe('credit');
    expect(f.resetAt).toBeNull();
    expect(canWait('credit')).toBe(false);
    expect(canWait('usage')).toBe(true);
  });

  it('masks secrets and email addresses in the quote and caps it', () => {
    const q = maskQuote('Usage limit reached for jane.doe@example.com (token sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789)');
    expect(q).not.toContain('jane.doe@example.com');
    expect(q).toContain('[email]');
    expect(q).not.toContain('abcdefghijklmnopqrstuvwxyz0123456789');
    expect(maskQuote('x'.repeat(500)).length).toBe(300);
    expect(maskQuote('line one\n\nline two')).toBe('line one line two');
  });
});

describe('parseReset', () => {
  it('a clock time later today, in local time', () => {
    const r = parseReset('resets 3pm', NOW, CPH);
    expect(r.resetAt?.toISOString()).toBe('2026-11-30T14:00:00.000Z');
    expect(r.localAssumed).toBe(true);
  });

  it('a clock time already passed today is tomorrow', () => {
    expect(parseReset('Try again at 9:30 AM', NOW, CPH).resetAt?.toISOString()).toBe('2026-12-01T08:30:00.000Z');
    expect(parseReset('resets at 13:47', NOW, CPH).resetAt?.toISOString()).toBe('2026-12-01T12:47:00.000Z');
  });

  it('a date before the clock time counts: a weekly limit does not end today', () => {
    const at = (t: string, now = NOW) => parseReset(t, now, CPH).resetAt?.toISOString() ?? null;
    expect(at("You've hit your weekly limit · resets Dec 3, 3pm")).toBe('2026-12-03T14:00:00.000Z');
    expect(at('try again at Dec 20th, 2026 3:05 PM.')).toBe('2026-12-20T14:05:00.000Z');
    expect(at('resets 3 December at 15:00 UTC')).toBe('2026-12-03T15:00:00.000Z');
    expect(at('resets Dec 3 at 3pm (America/Los_Angeles)')).toBe('2026-12-03T23:00:00.000Z');
    // January, read in December, is next year's.
    expect(at('resets Jan 2, 9am', new Date('2026-12-30T12:00:00Z'))).toBe('2027-01-02T08:00:00.000Z');
  });

  it('a day that cannot be told gives no time rather than today', () => {
    expect(parseReset('resets Monday 3pm', NOW, CPH).resetAt).toBeNull();
    expect(parseReset('resets 12/3 at 3pm', NOW, CPH).resetAt).toBeNull();
    // A word that only looks like a month or a day is not one.
    expect(parseReset('You may resume at 3pm', NOW, CPH).resetAt?.toISOString()).toBe('2026-11-30T14:00:00.000Z');
  });

  it('a 24-hour clock time', () => {
    expect(parseReset('The limit resets at 15:00.', NOW, CPH).resetAt?.toISOString()).toBe('2026-11-30T14:00:00.000Z');
  });

  it('reads the same words in other local time zones', () => {
    // 12:47 UTC is 07:47 in New York, 18:17 in Kolkata and 01:47 the next day in Auckland.
    expect(parseReset('resets 3pm', NOW, 'America/New_York').resetAt?.toISOString()).toBe('2026-11-30T20:00:00.000Z');
    expect(parseReset('resets 3pm', NOW, 'Asia/Kolkata').resetAt?.toISOString()).toBe('2026-12-01T09:30:00.000Z');
    expect(parseReset('resets 3pm', NOW, 'Pacific/Auckland').resetAt?.toISOString()).toBe('2026-12-01T02:00:00.000Z');
    expect(parseReset('resets 3pm', NOW, 'UTC').resetAt?.toISOString()).toBe('2026-11-30T15:00:00.000Z');
  });

  it('honours a time zone named in the text', () => {
    const named = parseReset('resets 3pm (America/Los_Angeles)', NOW, CPH);
    expect(named.resetAt?.toISOString()).toBe('2026-11-30T23:00:00.000Z');
    expect(named.localAssumed).toBe(false);
    expect(parseReset('resets 15:00 UTC', NOW, CPH).resetAt?.toISOString()).toBe('2026-11-30T15:00:00.000Z');
    expect(parseReset('resets 15:00 GMT+2', NOW, CPH).resetAt?.toISOString()).toBe('2026-11-30T13:00:00.000Z');
    expect(parseReset('resets 10:00 -05:00', NOW, CPH).resetAt?.toISOString()).toBe('2026-11-30T15:00:00.000Z');
  });

  it('an unknown zone name falls back to local time', () => {
    const r = parseReset('resets 3pm (Mars/Olympus)', NOW, CPH);
    expect(r.resetAt?.toISOString()).toBe('2026-11-30T14:00:00.000Z');
    expect(r.localAssumed).toBe(true);
  });

  it('crosses a daylight saving change in the local zone', () => {
    // 28 March 2026, 22:00 UTC: Copenhagen moves to summer time overnight, so 3am the next day is 01:00 UTC.
    const before = new Date('2026-03-28T22:00:00Z');
    expect(parseReset('resets 3am', before, CPH).resetAt?.toISOString()).toBe('2026-03-29T01:00:00.000Z');
  });

  it('durations', () => {
    const at = (t: string) => (parseReset(t, NOW, CPH).resetAt!.getTime() - NOW.getTime()) / 1000;
    expect(at('resets in 2h 13m')).toBe(2 * 3600 + 13 * 60);
    expect(at('Try again in 37 seconds')).toBe(37);
    expect(at('try again in 40s')).toBe(40);
    expect(at('in 1 hour and 5 minutes')).toBe(3900);
    expect(at('wait 2 days')).toBe(2 * 86400);
    expect(parseReset('in 2 h 13 min', NOW, CPH).localAssumed).toBe(false);
  });

  it('ISO times, with and without a zone', () => {
    expect(parseReset('resets_at=2026-11-30T16:00:00Z', NOW, CPH).resetAt?.toISOString()).toBe('2026-11-30T16:00:00.000Z');
    expect(parseReset('until 2026-11-30T16:00:00+05:30', NOW, CPH).resetAt?.toISOString()).toBe('2026-11-30T10:30:00.000Z');
    const local = parseReset('until 2026-11-30 16:00', NOW, CPH);
    expect(local.resetAt?.toISOString()).toBe('2026-11-30T15:00:00.000Z');
    expect(local.localAssumed).toBe(true);
  });

  it('epoch seconds and milliseconds, only plausible ones', () => {
    const epoch = Math.floor(new Date('2026-11-30T15:00:00Z').getTime() / 1000);
    expect(parseReset(`Claude AI usage limit reached|${epoch}`, NOW, CPH).resetAt?.toISOString()).toBe('2026-11-30T15:00:00.000Z');
    // The adapter's JSON-RPC error data, kept in the message by the host.
    expect(parseReset(`Internal error\nDetails: {"errorKind":"rate_limit","rateLimit":{"status":"rejected","resetsAt":${epoch}}}`, NOW, CPH).resetAt?.toISOString()).toBe(
      '2026-11-30T15:00:00.000Z',
    );
    expect(parseReset(`reset ${epoch * 1000}`, NOW, CPH).resetAt?.toISOString()).toBe('2026-11-30T15:00:00.000Z');
    expect(parseReset('request id 1000000000', NOW, CPH).resetAt).toBeNull();
  });

  it('none', () => {
    expect(parseReset('Usage limit reached.', NOW, CPH)).toEqual({ resetAt: null, localAssumed: false });
    expect(parseReset('HTTP 429', NOW, CPH).resetAt).toBeNull();
  });
});

describe('suggestedResume', () => {
  it('adds the margin to the reset', () => {
    expect(suggestedResume({ kind: 'usage', resetAt: '2026-11-30T14:00:00.000Z' }, NOW, 2).toISOString()).toBe('2026-11-30T14:02:00.000Z');
  });
  it('a past reset resumes from now', () => {
    expect(suggestedResume({ kind: 'usage', resetAt: '2026-11-30T10:00:00.000Z' }, NOW, 0).toISOString()).toBe(NOW.toISOString());
  });
  it('without a time: one hour, a busy service five minutes', () => {
    expect(suggestedResume({ kind: 'usage', resetAt: null }, NOW, 2).getTime() - NOW.getTime()).toBe(3_600_000);
    expect(suggestedResume({ kind: 'busy', resetAt: null }, NOW, 2).getTime() - NOW.getTime()).toBe(300_000);
  });
});

// ------------------------------------------------------------------------------------------------ folds

let seq = 0;
const ev = (e: DistributiveOmit<NewSessionEvent, 'sessionId'>): SessionEvent => ({ ...e, sessionId: 's1', seq: seq++, ts: new Date(NOW.getTime() + seq * 1000).toISOString() }) as SessionEvent;
const reached = (resetAt: string | null = '2026-11-30T14:00:00.000Z') =>
  ev({ type: 'quota.reached', turnId: 't1', agentId: 'claude-code', kind: 'usage', resetAt, localAssumed: false, quote: 'Usage limit reached', confidence: 'error' });

describe('foldQuota', () => {
  it('reached, armed, resumed, then a turn ends without a limit', () => {
    seq = 0;
    const r = reached();
    const events = [ev({ type: 'turn.ended', turnId: 't1', stopReason: 'error', usage: null }), r];
    let v = foldQuota(events);
    expect(v.reached?.seq).toBe(r.seq);
    expect(quotaNeedsYou(v)).toBe(true);
    events.push(ev({ type: 'quota.resume_armed', reachedSeq: r.seq, at: '2026-11-30T14:02:00.000Z', message: 'Continue where you stopped.', retries: 2 }));
    v = foldQuota(events);
    expect(v.armed).toEqual({ reachedSeq: r.seq, at: '2026-11-30T14:02:00.000Z', message: 'Continue where you stopped.', retriesLeft: 2 });
    expect(quotaNeedsYou(v)).toBe(false);
    events.push(ev({ type: 'quota.resumed', reachedSeq: r.seq, attempt: 1 }));
    v = foldQuota(events);
    expect(v.armed).toBeNull();
    expect(v.attempts).toBe(1);
    expect(v.reached).not.toBeNull();
    events.push(ev({ type: 'turn.ended', turnId: 't2', stopReason: 'end_turn', usage: null }));
    expect(foldQuota(events)).toEqual({ reached: null, armed: null, missed: false, attempts: 0 });
  });

  it('a second limit after a resume keeps the attempt count', () => {
    seq = 0;
    const r1 = reached();
    const r2Events = [r1, ev({ type: 'quota.resumed', reachedSeq: r1.seq, attempt: 1 }), ev({ type: 'turn.ended', turnId: 't2', stopReason: 'error', usage: null })];
    const r2 = reached();
    const v = foldQuota([...r2Events, r2]);
    expect(v.reached?.seq).toBe(r2.seq);
    // The turn end cleared the first limit, so the count starts again: the host carries tries over in the armed event.
    expect(v.attempts).toBe(0);
  });

  it('cancelled by the user, missed, not a limit and handed off', () => {
    seq = 0;
    const r = reached();
    const armed = ev({ type: 'quota.resume_armed', reachedSeq: r.seq, at: '2026-11-30T14:02:00.000Z', message: 'Go on.', retries: 0 });
    expect(foldQuota([r, armed, ev({ type: 'quota.resume_cancelled', reachedSeq: r.seq, reason: 'user' })])).toMatchObject({ armed: null, missed: false, reached: { seq: r.seq } });
    expect(foldQuota([r, armed, ev({ type: 'quota.resume_cancelled', reachedSeq: r.seq, reason: 'missed' })])).toMatchObject({ armed: null, missed: true });
    expect(foldQuota([r, ev({ type: 'quota.resume_cancelled', reachedSeq: r.seq, reason: 'not-a-limit' })]).reached).toBeNull();
    expect(foldQuota([r, armed, ev({ type: 'quota.resume_cancelled', reachedSeq: r.seq, reason: 'handed-off' })]).reached).toBeNull();
    expect(foldQuota([r, armed, ev({ type: 'quota.resume_cancelled', reachedSeq: r.seq, reason: 'continued' })]).reached).toBeNull();
    // Events about an older limit change nothing.
    expect(foldQuota([r, ev({ type: 'quota.resume_cancelled', reachedSeq: 999, reason: 'not-a-limit' })]).reached?.seq).toBe(r.seq);
  });
});

describe('projection', () => {
  it('the card takes the place of the turn error notice; Not a limit gives it back', () => {
    seq = 0;
    const events: SessionEvent[] = [
      ev({ type: 'turn.started', turnId: 't1', index: 0 }),
      ev({ type: 'notice', level: 'error', text: 'Usage limit reached. Try again in 3 seconds.' }),
      ev({ type: 'turn.ended', turnId: 't1', stopReason: 'error', usage: null }),
    ];
    const r = reached();
    let v = [...events, r].reduce(applyEvent, emptyView());
    expect(v.items.some((i) => i.kind === 'notice')).toBe(false);
    const card = v.items.find((i) => i.kind === 'quota');
    expect(card).toMatchObject({ kind: 'quota', seq: r.seq, quotaKind: 'usage', errorText: 'Usage limit reached. Try again in 3 seconds.', outcome: 'open' });
    expect(v.quota.reached?.seq).toBe(r.seq);
    v = applyEvent(v, ev({ type: 'quota.resume_cancelled', reachedSeq: r.seq, reason: 'not-a-limit' }));
    expect(v.items.find((i) => i.kind === 'quota')).toMatchObject({ outcome: 'not-a-limit' });
    expect(v.quota.reached).toBeNull();
  });
});

describe('agentQuota', () => {
  const at = (min: number) => new Date(NOW.getTime() + min * 60_000).toISOString();
  it('takes the newest limit that still holds, with every session it stopped', () => {
    const list = agentQuota(
      [
        { sessionId: 'a', agentId: 'claude-code', kind: 'usage', resetAt: at(60), reportedAt: at(-30) },
        { sessionId: 'b', agentId: 'claude-code', kind: 'usage', resetAt: at(130), reportedAt: at(-5) },
        { sessionId: 'c', agentId: 'claude-code', kind: 'usage', resetAt: at(-1), reportedAt: at(-300) },
        { sessionId: 'd', agentId: 'codex', kind: 'rate', resetAt: null, reportedAt: at(-10) },
        { sessionId: 'e', agentId: 'codex', kind: 'rate', resetAt: null, reportedAt: at(-90) },
      ],
      NOW,
    );
    expect(list).toEqual([
      { agentId: 'claude-code', kind: 'usage', resetAt: at(130), reportedAt: at(-5), sessions: ['a', 'b'] },
      { agentId: 'codex', kind: 'rate', resetAt: null, reportedAt: at(-10), sessions: ['d'] },
    ]);
  });
  it('a limit without a time holds for an hour', () => {
    expect(quotaHolds({ resetAt: null, reportedAt: at(-59) }, NOW)).toBe(true);
    expect(quotaHolds({ resetAt: null, reportedAt: at(-61) }, NOW)).toBe(false);
  });
});

describe('words', () => {
  it('the card sentence says the reset according to the agent', () => {
    expect(quotaSentence('Claude Code', { kind: 'usage', resetAt: '2026-11-30T15:00:00.000Z', localAssumed: false }, NOW, 'UTC')).toBe(
      'Claude Code reached its usage limit. It says the limit resets at 15:00 (in 2 h 13 min).',
    );
    expect(quotaSentence('Codex', { kind: 'usage', resetAt: '2026-11-30T15:00:00.000Z', localAssumed: true }, NOW, 'UTC')).toContain('local time assumed');
    expect(quotaSentence('Codex', { kind: 'rate', resetAt: null, localAssumed: false }, NOW)).toBe('Codex hit a rate limit. It did not say when the limit resets.');
    expect(quotaSentence('Codex', { kind: 'credit', resetAt: null, localAssumed: false }, NOW)).toContain('Waiting will not help');
    expect(quotaSentence('Codex', { kind: 'usage', resetAt: '2026-11-30T10:00:00.000Z', localAssumed: false }, NOW, 'UTC')).toContain('that time has passed');
  });
  it('durations and agent-wide lines', () => {
    expect(untilText(new Date(NOW.getTime() + 40_000), NOW)).toBe('40 s');
    expect(untilText(new Date(NOW.getTime() + 2 * 3_600_000), NOW)).toBe('2 h');
    expect(untilText(new Date(NOW.getTime() + 26 * 3_600_000), NOW)).toBe('1 day 2 h');
    expect(agentQuotaText({ kind: 'usage', resetAt: '2026-11-30T15:00:00.000Z' }, NOW, 'UTC')).toBe('Usage limit reported · resets 15:00');
    expect(pickerQuotaText('Claude Code', { kind: 'usage', resetAt: '2026-11-30T15:00:00.000Z', reportedAt: '2026-11-30T12:27:00.000Z' }, NOW, 'UTC')).toBe(
      'Claude Code reported a usage limit 20 minutes ago (resets 15:00).',
    );
  });
  it('the cut-off section lists the files changed in the turn', () => {
    expect(cutOffSection(['src/a.ts', 'src/b.ts'])).toBe(
      'The last turn was cut off by a usage limit. These files changed in it:\n- src/a.ts\n- src/b.ts\nCheck their state before continuing.',
    );
    expect(cutOffSection([])).toContain('It changed no files');
    expect(cutOffSection(['a', 'b', 'c'], 'usage', 2)).toContain('- and 1 more');
  });
});
