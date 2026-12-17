import {
  QUOTA_LIMITS,
  redactSecrets,
  type AgentId,
  type AgentQuota,
  type QuotaConfidence,
  type QuotaFinding,
  type QuotaKind,
  type QuotaSessionView,
  type SessionEvent,
} from '@ade/contracts';

/**
 * SR-11 Usage limit: wait or switch. Pure and agent-neutral: a limit is recognised only from the text an agent sent
 * over ACP (the turn's error, or a short closing message), against wording kept as data in `QUOTA_PATTERNS`, so an
 * agent ADE has never seen works when its words match. The reset time is read from the same text. Nothing here asks a
 * usage service or reads a credential.
 */

/**
 * The wording that marks each kind, checked in this order (no credit before usage, because "insufficient_quota" and
 * "billing" also say quota). Patterns are case-insensitive. Per-adapter samples are in docs/DECISIONS.md (SR-11).
 */
export const QUOTA_PATTERNS: readonly { kind: QuotaKind; pattern: RegExp }[] = [
  { kind: 'credit', pattern: /\bout of (?:usage |extra usage )?credits?\b|\bout of usage\b|\bno available credits?\b|\binsufficient[_ ]quota\b|\bcredit balance is too low\b|\bno credits? (?:left|remaining)\b|\bbilling\b|\bpayment required\b|\b402\b/i },
  {
    kind: 'usage',
    pattern:
      /\busage limit\b|(?<!rate )\blimit (?:has been |was )?reached\b|\breached (?:your|its|the) (?:\w+ ){0,2}limit\b|\bhit (?:your|the) (?:\w+ ){0,2}limit\b|\bquota\b|\bresets? (?:at|in|on)\b|\b(?:5-hour|five-hour|weekly|daily|session) limit\b/i,
  },
  { kind: 'rate', pattern: /\brate[ -]?limit(?:ed)?\b|\b429\b|\btoo many requests\b|\btry again in \d/i },
  { kind: 'busy', pattern: /\boverloaded\b|\b529\b|\b503\b|\bservice (?:is )?(?:temporarily )?unavailable\b|\bserver is busy\b|\bat capacity\b/i },
];

/** How long a kind's wait lasts when the text gives no time: rate limits shortly, a busy service in 5 minutes. */
export const QUOTA_DEFAULT_WAIT_MS: Record<QuotaKind, number | null> = { usage: null, rate: 60_000, busy: 5 * 60_000, credit: null };

/** A limit with no reset time counts for the agent this long after it was reported. */
export const QUOTA_UNTIMED_MS = 60 * 60_000;

export interface DetectOptions {
  now: Date;
  /** The user's extra wording from Settings, as regular expression sources; any match is a usage limit. */
  extraPatterns?: readonly string[];
  /** `error` for the turn's error text, `message` for the agent's whole closing reply. */
  source?: Exclude<QuotaConfidence, 'manual'>;
  /** IANA time zone for clock times with no zone; the machine's own by default. */
  timeZone?: string;
}

/** Compiles extra patterns, leaving out any that are not valid regular expressions. */
export function compilePatterns(sources: readonly string[] = []): RegExp[] {
  return sources.flatMap((s) => {
    try {
      return [new RegExp(s, 'i')];
    } catch {
      return [];
    }
  });
}

/** Whether a pattern source is a valid regular expression (Settings checks this when saving). */
export function validPattern(source: string): boolean {
  return compilePatterns([source]).length === 1;
}

/** The kind the text reports, or null. */
export function quotaKindOf(text: string, extraPatterns: readonly string[] = []): QuotaKind | null {
  for (const { kind, pattern } of QUOTA_PATTERNS) if (pattern.test(text)) return kind;
  return compilePatterns(extraPatterns).some((p) => p.test(text)) ? 'usage' : null;
}

/**
 * A finding from the text an agent sent, or null. A closing message counts only when it is short (a long reply
 * that discusses rate limits is the agent's answer, not a limit).
 */
export function detectQuota(text: string, opts: DetectOptions): QuotaFinding | null {
  const source = opts.source ?? 'error';
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (source === 'message' && trimmed.length >= QUOTA_LIMITS.messageChars) return null;
  const kind = quotaKindOf(trimmed, opts.extraPatterns);
  if (!kind) return null;
  const reset = kind === 'credit' ? { resetAt: null, localAssumed: false } : parseReset(trimmed, opts.now, opts.timeZone);
  return { kind, resetAt: reset.resetAt ? reset.resetAt.toISOString() : null, localAssumed: reset.localAssumed, quote: maskQuote(trimmed), confidence: source };
}

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

/** The agent's sentence as stored: secrets and email addresses masked, one line, at most 300 characters. */
export function maskQuote(text: string): string {
  const masked = redactSecrets(text).replace(EMAIL, '[email]').replace(/\s+/g, ' ').trim();
  return masked.length > QUOTA_LIMITS.quote ? `${masked.slice(0, QUOTA_LIMITS.quote - 1)}…` : masked;
}

// ------------------------------------------------------------------------------------------------ reset time

export interface ResetTime {
  resetAt: Date | null;
  /** A clock time or ISO time named no zone and was read in local time. */
  localAssumed: boolean;
}

/** The machine's own IANA time zone. */
export const localTimeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

const validZone = (zone: string) => {
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
};

/** Wall-clock fields of an instant in a zone. */
function wallParts(t: number, zone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(t));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return { y: get('year'), mo: get('month'), d: get('day'), h: get('hour') % 24, mi: get('minute'), s: get('second') };
}

/** Minutes the zone is ahead of UTC at instant `t`. */
function zoneOffsetMs(t: number, zone: string): number {
  const p = wallParts(t, zone);
  return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - Math.floor(t / 1000) * 1000;
}

/** The instant a wall-clock time in a zone stands for (the later one across a DST change). */
function wallToInstant(y: number, mo: number, d: number, h: number, mi: number, zone: string): number {
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  let t = guess - zoneOffsetMs(guess, zone);
  t = guess - zoneOffsetMs(t, zone);
  return t;
}

const FIXED_ZONES: Record<string, number> = { UTC: 0, GMT: 0, Z: 0 };

/** A zone named in the text: an IANA name, UTC or GMT with an optional offset, or a bare offset. */
function zoneOf(token: string | undefined): { kind: 'iana'; zone: string } | { kind: 'offset'; ms: number } | null {
  if (!token) return null;
  const t = token.trim();
  const offset = /^(?:UTC|GMT)?\s*([+-])(\d{1,2})(?::?(\d{2}))?$/i.exec(t);
  if (offset) return { kind: 'offset', ms: (offset[1] === '-' ? -1 : 1) * (Number(offset[2]) * 60 + Number(offset[3] ?? 0)) * 60_000 };
  if (t.toUpperCase() in FIXED_ZONES) return { kind: 'offset', ms: 0 };
  if (t.includes('/') && validZone(t)) return { kind: 'iana', zone: t };
  return null;
}

const ZONE_TOKEN = String.raw`\(?\s*((?:UTC|GMT)\s*[+-]\d{1,2}(?::?\d{2})?|UTC|GMT|Z|[+-]\d{2}:?\d{2}|[A-Za-z]+\/[A-Za-z_]+(?:\/[A-Za-z_]+)?)?\s*\)?`;

const UNIT_MS: Record<string, number> = { d: 86_400_000, h: 3_600_000, m: 60_000, s: 1_000 };
const unitOf = (u: string): keyof typeof UNIT_MS | null => {
  const l = u.toLowerCase();
  if (/^(d|days?)$/.test(l)) return 'd';
  if (/^(h|hrs?|hours?)$/.test(l)) return 'h';
  if (/^(m|mins?|minutes?)$/.test(l)) return 'm';
  if (/^(s|secs?|seconds?)$/.test(l)) return 's';
  return null;
};

/**
 * The reset time a text gives, tried in this order: epoch seconds (`|1764590400` or a bare 10-digit number), an ISO
 * time, a clock time ("3pm", "15:00", read as the next such time, in the zone the text names or else local time), and
 * a duration ("in 2h 13m", "37 seconds"). Null when none is found.
 */
export function parseReset(text: string, now: Date, timeZone: string = localTimeZone()): ResetTime {
  const nowMs = now.getTime();
  const none: ResetTime = { resetAt: null, localAssumed: false };

  // Epoch seconds or milliseconds; only plausible ones (not before yesterday, not beyond a year).
  for (const m of text.matchAll(/(?:^|[|\s:=("])(\d{10}|\d{13})(?=$|[\s|).,;}"])/g)) {
    const n = Number(m[1]);
    const ms = m[1]!.length === 13 ? n : n * 1000;
    if (ms > nowMs - 86_400_000 && ms < nowMs + 366 * 86_400_000) return { resetAt: new Date(ms), localAssumed: false };
  }

  // ISO time, with or without a zone.
  const iso = /(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})?/i.exec(text);
  if (iso) {
    const [, y, mo, d, h, mi, s, z] = iso;
    if (z) {
      const offset = zoneOf(z);
      const utc = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s ?? 0));
      if (offset?.kind === 'offset') return { resetAt: new Date(utc - offset.ms), localAssumed: false };
    }
    const local = wallToInstant(Number(y), Number(mo), Number(d), Number(h), Number(mi), timeZone) + Number(s ?? 0) * 1000;
    return { resetAt: new Date(local), localAssumed: true };
  }

  // Clock time: "3pm", "3:30 pm", "15:00", optionally followed by a zone.
  const ampm = new RegExp(String.raw`(?<![\d:])(\d{1,2})(?::([0-5]\d))?\s*([ap])\.?m\.?(?![a-z])\s*${ZONE_TOKEN}`, 'i').exec(text);
  const h24 = ampm ? null : new RegExp(String.raw`(?<![\d:.])([01]?\d|2[0-3]):([0-5]\d)(?![\d:])\s*${ZONE_TOKEN}`, 'i').exec(text);
  if (ampm || h24) {
    let hour: number;
    let minute: number;
    let zoneToken: string | undefined;
    if (ampm) {
      hour = Number(ampm[1]) % 12 + (ampm[3]!.toLowerCase() === 'p' ? 12 : 0);
      minute = Number(ampm[2] ?? 0);
      zoneToken = ampm[4];
      if (Number(ampm[1]) > 12) return none;
    } else {
      hour = Number(h24![1]);
      minute = Number(h24![2]);
      zoneToken = h24![3];
    }
    const zone = zoneOf(zoneToken);
    const day = dateIn(text, (ampm ?? h24)!.index);
    if (day === 'unclear') return none;
    if (day) {
      const at = (y: number) => (zone?.kind === 'offset' ? Date.UTC(y, day.mo - 1, day.d, hour, minute) - zone.ms : wallToInstant(y, day.mo, day.d, hour, minute, zone?.kind === 'iana' ? zone.zone : timeZone));
      const year = day.y ?? new Date(nowMs).getUTCFullYear();
      // Without a year, January read in December is next year's.
      const t = day.y === null && at(year) < nowMs - 86_400_000 ? at(year + 1) : at(year);
      return { resetAt: new Date(t), localAssumed: zone === null };
    }
    return { resetAt: new Date(nextClock(nowMs, hour, minute, zone, timeZone)), localAssumed: zone === null };
  }

  // Duration: consecutive "<number> <unit>" parts.
  const dur = /(\d+(?:\.\d+)?)\s*(days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b((?:\s*(?:,|and)?\s*\d+(?:\.\d+)?\s*(?:days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b)*)/i.exec(text);
  if (dur) {
    let total = 0;
    for (const part of dur[0].matchAll(/(\d+(?:\.\d+)?)\s*([a-z]+)/gi)) {
      const unit = unitOf(part[2]!);
      if (unit) total += Number(part[1]) * UNIT_MS[unit]!;
    }
    if (total > 0) return { resetAt: new Date(nowMs + total), localAssumed: false };
  }
  return none;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH = String.raw`(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?`;
const DAY = String.raw`(\d{1,2})(?:st|nd|rd|th)?`;

/**
 * The date written just before a clock time: "Dec 3, 3pm", "3 December 2026 at 15:00". 'unclear' for one that is there but
 * cannot be told ("Monday 3pm", "12/3 3pm"): a limit of a week must not read as one that ends today. Null without one. Pure.
 */
function dateIn(text: string, clockAt: number): { y: number | null; mo: number; d: number } | 'unclear' | null {
  const before = text.slice(Math.max(0, clockAt - 40), clockAt);
  const end = String.raw`(?:,?\s*(\d{4}))?\s*(?:,|at|@|·|-)?\s*(?:at\s*)?$`;
  const us = new RegExp(String.raw`\b${MONTH}\s+${DAY}${end}`, 'i').exec(before);
  const eu = us ? null : new RegExp(String.raw`\b${DAY}\s+${MONTH}${end}`, 'i').exec(before);
  const [month, day, year] = us ? [us[1], us[2], us[3]] : eu ? [eu[2], eu[1], eu[3]] : [];
  if (month && day) {
    const d = Number(day);
    return d >= 1 && d <= 31 ? { y: year ? Number(year) : null, mo: MONTHS.indexOf(month.toLowerCase()) + 1, d } : 'unclear';
  }
  return /(?:\b(?:mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?|sun)(?:day)?|\b\d{1,2}[/.]\d{1,2}(?:[/.]\d{2,4})?)\s*(?:,|at)?\s*(?:at\s*)?$/i.test(before) ? 'unclear' : null;
}

/** The next instant after `nowMs` at which the clock in the zone reads hour:minute. */
function nextClock(nowMs: number, hour: number, minute: number, zone: ReturnType<typeof zoneOf>, localZone: string): number {
  if (zone?.kind === 'offset') {
    const shifted = new Date(nowMs + zone.ms);
    let t = Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate(), hour, minute) - zone.ms;
    if (t <= nowMs) t += 86_400_000;
    return t;
  }
  const name = zone?.kind === 'iana' ? zone.zone : localZone;
  const today = wallParts(nowMs, name);
  let t = wallToInstant(today.y, today.mo, today.d, hour, minute, name);
  if (t <= nowMs) {
    const tomorrow = new Date(Date.UTC(today.y, today.mo - 1, today.d + 1));
    t = wallToInstant(tomorrow.getUTCFullYear(), tomorrow.getUTCMonth() + 1, tomorrow.getUTCDate(), hour, minute, name);
  }
  return t;
}

/** When to suggest the resume: the reset plus the margin, or the kind's default wait, or one hour ahead. */
export function suggestedResume(finding: { kind: QuotaKind; resetAt: string | null }, now: Date, marginMinutes: number): Date {
  if (finding.resetAt) return new Date(Math.max(new Date(finding.resetAt).getTime(), now.getTime()) + marginMinutes * 60_000);
  const wait = QUOTA_DEFAULT_WAIT_MS[finding.kind];
  return new Date(now.getTime() + (wait ?? 60 * 60_000));
}

// ------------------------------------------------------------------------------------------------ per session

/** The events the session fold reads (the host reads only these from the log). */
export const QUOTA_EVENTS = ['turn.ended', 'quota.reached', 'quota.resume_armed', 'quota.resume_cancelled', 'quota.resumed'] as const satisfies readonly SessionEvent['type'][];

export const emptyQuota = (): QuotaSessionView => ({ reached: null, armed: null, missed: false, attempts: 0 });

/**
 * One event folded into a session's limit state. A limit stays until a later turn ends (the host records
 * `quota.reached` after its turn's `turn.ended`, so any later `turn.ended` is a later turn), it is handed off or the
 * user says it is not a limit.
 */
export function applyQuotaEvent(prev: QuotaSessionView, e: SessionEvent): QuotaSessionView {
  switch (e.type) {
    case 'turn.ended':
      return prev.reached && e.seq > prev.reached.seq ? emptyQuota() : prev;
    case 'quota.reached': {
      const { seq, ts, turnId, agentId, kind, resetAt, localAssumed, quote, confidence } = e;
      return { reached: { seq, ts, turnId, agentId, kind, resetAt, localAssumed, quote, confidence }, armed: null, missed: false, attempts: prev.reached ? prev.attempts : 0 };
    }
    case 'quota.resume_armed':
      if (!prev.reached || prev.reached.seq !== e.reachedSeq) return prev;
      return { ...prev, armed: { reachedSeq: e.reachedSeq, at: e.at, message: e.message, retriesLeft: e.retries }, missed: false };
    case 'quota.resume_cancelled':
      if (!prev.reached || prev.reached.seq !== e.reachedSeq) return prev;
      if (e.reason === 'handed-off' || e.reason === 'not-a-limit' || e.reason === 'ended' || e.reason === 'continued') return emptyQuota();
      return { ...prev, armed: null, missed: e.reason === 'missed' };
    case 'quota.resumed':
      if (!prev.reached || prev.reached.seq !== e.reachedSeq) return prev;
      return { ...prev, armed: null, missed: false, attempts: e.attempt };
    default:
      return prev;
  }
}

export const foldQuota = (events: readonly SessionEvent[]): QuotaSessionView => events.reduce(applyQuotaEvent, emptyQuota());

/** Stopped on a limit and nothing armed: the session is in Needs you. */
export const quotaNeedsYou = (v: QuotaSessionView): boolean => v.reached !== null && v.armed === null;

// ------------------------------------------------------------------------------------------------ across sessions

export interface SessionQuota {
  sessionId: string;
  agentId: AgentId;
  kind: QuotaKind;
  resetAt: string | null;
  reportedAt: string;
}

/** Whether a limit still holds at `now`: its reset lies ahead, or it gave none and is less than an hour old. */
export function quotaHolds(f: Pick<SessionQuota, 'resetAt' | 'reportedAt'>, now: Date): boolean {
  if (f.resetAt) return new Date(f.resetAt).getTime() > now.getTime();
  return new Date(f.reportedAt).getTime() + QUOTA_UNTIMED_MS > now.getTime();
}

/**
 * A limit belongs to the account: per agent, the newest limit that still holds, with every session it stopped
 * (sessions that are still stopped on a limit of that agent which holds). Agents in order of their newest report.
 */
export function agentQuota(findings: readonly SessionQuota[], now: Date): AgentQuota[] {
  const holding = findings.filter((f) => quotaHolds(f, now));
  const byAgent = new Map<AgentId, SessionQuota[]>();
  for (const f of holding) byAgent.set(f.agentId, [...(byAgent.get(f.agentId) ?? []), f]);
  return [...byAgent.entries()]
    .map(([agentId, list]) => {
      const newest = list.reduce((a, b) => (b.reportedAt > a.reportedAt ? b : a));
      return { agentId, kind: newest.kind, resetAt: newest.resetAt, reportedAt: newest.reportedAt, sessions: [...new Set(list.map((f) => f.sessionId))] };
    })
    .sort((a, b) => b.reportedAt.localeCompare(a.reportedAt));
}

// ------------------------------------------------------------------------------------------------ words

const KIND_PHRASES: Record<QuotaKind, string> = {
  usage: 'reached its usage limit',
  rate: 'hit a rate limit',
  busy: 'reported that its service is overloaded',
  credit: 'reported that it is out of credit',
};

export const QUOTA_KIND_WORDS: Record<QuotaKind, string> = { usage: 'Usage limit', rate: 'Rate limit', busy: 'Service overloaded', credit: 'Out of credit' };

/** "Claude Code reached its usage limit." */
export const quotaTitle = (agentLabel: string, kind: QuotaKind) => `${agentLabel} ${KIND_PHRASES[kind]}`;

/** Waiting helps for every kind but no credit left. */
export const canWait = (kind: QuotaKind) => kind !== 'credit';

/** "15:00" in the machine's time (or the given zone). */
export function clockText(at: Date | string, timeZone?: string): string {
  return new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', ...(timeZone ? { timeZone } : {}) });
}

/** "2 h 13 min", "40 s", "3 days 2 h": how long until `at`. */
export function untilText(at: Date | string, now: Date): string {
  const ms = Math.max(0, new Date(at).getTime() - now.getTime());
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const min = Math.round(s / 60);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return min % 60 ? `${h} h ${min % 60} min` : `${h} h`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d} ${d === 1 ? 'day' : 'days'} ${h % 24} h` : `${d} ${d === 1 ? 'day' : 'days'}`;
}

/** A reset more than a day away also names the day ("Tue 15:00"). */
function whenText(at: Date | string, now: Date, timeZone?: string): string {
  const ms = new Date(at).getTime() - now.getTime();
  if (ms < 20 * 3_600_000) return clockText(at, timeZone);
  const day = new Date(at).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', ...(timeZone ? { timeZone } : {}) });
  return `${day} ${clockText(at, timeZone)}`;
}

/**
 * The card's sentence: "Claude Code reached its usage limit. It says the limit resets at 15:00 (in 2 h 13 min)."
 * Every time is "according to the agent".
 */
export function quotaSentence(agentLabel: string, f: { kind: QuotaKind; resetAt: string | null; localAssumed: boolean }, now: Date, timeZone?: string): string {
  const head = `${quotaTitle(agentLabel, f.kind)}.`;
  if (f.kind === 'credit') return `${head} Waiting will not help; continue with another agent or add credit in the agent's own account.`;
  if (!f.resetAt) return `${head} It did not say when the limit resets.`;
  const passed = new Date(f.resetAt).getTime() <= now.getTime();
  const zone = f.localAssumed ? ', local time assumed' : '';
  if (passed) return `${head} It said the limit resets at ${whenText(f.resetAt, now, timeZone)}${zone}; that time has passed.`;
  return `${head} It says the limit resets at ${whenText(f.resetAt, now, timeZone)} (in ${untilText(f.resetAt, now)}${zone}).`;
}

/** The chip and the Sessions list: "Resumes at 15:02". */
export const resumesText = (at: string, now: Date, timeZone?: string) => `Resumes at ${whenText(at, now, timeZone)}`;

/** "Usage limit reported · resets 15:00" (the CLIs popover). */
export function agentQuotaText(q: Pick<AgentQuota, 'kind' | 'resetAt'>, now: Date, timeZone?: string): string {
  const head = `${QUOTA_KIND_WORDS[q.kind]} reported`;
  return q.resetAt ? `${head} · resets ${whenText(q.resetAt, now, timeZone)}` : head;
}

/** "20 minutes ago". */
function reportedAgo(at: string, now: Date): string {
  const min = Math.max(0, Math.round((now.getTime() - new Date(at).getTime()) / 60_000));
  if (min < 1) return 'just now';
  if (min < 60) return `${min} ${min === 1 ? 'minute' : 'minutes'} ago`;
  const h = Math.round(min / 60);
  return `${h} ${h === 1 ? 'hour' : 'hours'} ago`;
}

/** "Claude Code reported a usage limit 20 minutes ago (resets 15:00)." Under the agent picker. */
export function pickerQuotaText(agentLabel: string, q: Pick<AgentQuota, 'kind' | 'resetAt' | 'reportedAt'>, now: Date, timeZone?: string): string {
  const what = { usage: 'a usage limit', rate: 'a rate limit', busy: 'an overloaded service', credit: 'no credit left' }[q.kind];
  return `${agentLabel} reported ${what} ${reportedAgo(q.reportedAt, now)}${q.resetAt ? ` (resets ${whenText(q.resetAt, now, timeZone)})` : ''}.`;
}

// ------------------------------------------------------------------------------------------------ the switch brief

const LIMIT_NOUN: Record<QuotaKind, string> = { usage: 'a usage limit', rate: 'a rate limit', busy: 'an overloaded service', credit: 'the agent running out of credit' };

/**
 * The extra section "Continue with another agent" ticks by default: the cut-off turn and the files it changed. The
 * list is capped; the caller trims it further to keep the hand-off note under its limit.
 */
export function cutOffSection(changedFiles: readonly string[], kind: QuotaKind = 'usage', max = 50): string {
  const head = `The last turn was cut off by ${LIMIT_NOUN[kind]}.`;
  if (!changedFiles.length) return `${head} It changed no files. Check the state of the work before continuing.`;
  const shown = changedFiles.slice(0, max);
  const more = changedFiles.length - shown.length;
  return `${head} These files changed in it:\n${shown.map((f) => `- ${f}`).join('\n')}${more > 0 ? `\n- and ${more} more` : ''}\nCheck their state before continuing.`;
}
