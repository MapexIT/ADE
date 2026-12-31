import { KEEP_COMMAND_OUTPUT_SETTING } from './command-search.ts';
import { MODEL_LISTS_SETTING, ModelLists } from './model-lists.ts';
import { z } from 'zod';
import { ALWAYS_ON_SETTING, SENTINEL_SETTING, SentinelSettings } from './sentinel.ts';
import { ContextSettings } from './context.ts';
import { LoopSettings, ReceiptSettings, RuleAdviceSettings } from './ipc.ts';
import { LessonAdviceSettings } from './lessons.ts';
import { RemoteMaxBackoffSeconds } from './remote.ts';
import { REVIEW_BUDGET_SETTING, ReviewBudgetSettings } from './review-budget.ts'; // PL-21

/** HI-04: the most a turn may run, in minutes. Beyond about 24 days `setTimeout` would fire at once. */
export const MAX_TURN_MINUTES = 35_000;
/** HI-04: the most turns a session limit can be set to. */
export const MAX_TURNS = 10_000;

/**
 * HI-04: session limits, stored under the settings key `limits`. Turns are a positive whole number and minutes a
 * positive number (Settings rounds what is typed to whole minutes), or null for no limit. Read with `readLimits`, which falls back to the defaults for anything stored that does not fit.
 */
export const Limits = z.object({
  maxTurns: z.number().int().min(1).max(MAX_TURNS).nullable(),
  maxTurnMinutes: z.number().positive().max(MAX_TURN_MINUTES).nullable(),
});
export type Limits = z.infer<typeof Limits>;
export const DEFAULT_LIMITS: Limits = { maxTurns: 50, maxTurnMinutes: 60 };

/**
 * The stored limits, field by field: one that does not fit (a 0 or a huge value written before limits were checked)
 * falls back to its default without throwing away the other, which still holds what the user chose.
 */
export function readLimits(raw: unknown): Limits {
  const parsed = Limits.safeParse(raw);
  if (parsed.success) return parsed.data;
  const stored = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const field = <K extends keyof Limits>(key: K): Limits[K] => {
    const one = Limits.shape[key].safeParse(stored[key]);
    return one.success ? (one.data as Limits[K]) : DEFAULT_LIMITS[key];
  };
  return { maxTurns: field('maxTurns'), maxTurnMinutes: field('maxTurnMinutes') };
}

/** PL-02: the most sessions the user may let run at once (normal method). Stored values from the old maximum of 10 still fit. */
export const MAX_CONCURRENCY_CAP = 20;
export const DEFAULT_CONCURRENCY_CAP = 3;
/** GN-01: the most background helper agents all reasoning runs together may use at once. */
export const MAX_REASONING_AGENTS = 20;
export const DEFAULT_REASONING_AGENTS = 3;
export const REASONING_AGENTS_SETTING = 'reasoning.maxConcurrentAgents';

/** A stored agent limit, or `fallback` when what is stored does not fit `1..max`. */
export function readAgentLimit(raw: unknown, max: number, fallback: number): number {
  return typeof raw === 'number' && Number.isInteger(raw) && raw >= 1 && raw <= max ? raw : fallback;
}

/**
 * How long an agent may take to answer ACP `initialize` and `session/new` before ADE stops it (whole seconds), or 0
 * for no limit. First runs of an agent can be slow because its adapter installs, so the range starts at 30 seconds.
 */
export const START_TIMEOUT_SETTING = 'sessions.startTimeoutSeconds';
export const MIN_START_TIMEOUT_SECONDS = 30;
export const MAX_START_TIMEOUT_SECONDS = 1800;
export const DEFAULT_START_TIMEOUT_SECONDS = 180;
export const StartTimeoutSeconds = z
  .number({ message: 'Type a whole number of seconds.' })
  .int('Type a whole number of seconds.')
  .refine((n) => n === 0 || (n >= MIN_START_TIMEOUT_SECONDS && n <= MAX_START_TIMEOUT_SECONDS), {
    message: `Use 0 for no limit, or from ${MIN_START_TIMEOUT_SECONDS} to ${MAX_START_TIMEOUT_SECONDS} seconds.`,
  });

/** The stored start timeout in seconds (0 = off), or the default when what is stored does not fit. */
export function readStartTimeout(raw: unknown): number {
  const parsed = StartTimeoutSeconds.safeParse(raw);
  return parsed.success ? parsed.data : DEFAULT_START_TIMEOUT_SECONDS;
}

/**
 * AP-16: how often ADE checks GitHub for pull requests that need the user and for changes to the user's own ones
 * (review requests, reviews, checks, merged or closed), in whole minutes. Settings, General.
 */
export const GITHUB_CHECK_SETTING = 'github.checkMinutes';
export const GITHUB_CHECK_CHOICES = [1, 2, 3, 5, 10, 15, 30, 60] as const;
export const DEFAULT_GITHUB_CHECK_MINUTES = 3;
export const GitHubCheckMinutes = z.number({ message: 'Choose how many minutes.' }).int().min(1).max(60);

/**
 * AP-17: attention windows. Off (0) by default; otherwise notifications that do not block an agent are held and
 * delivered together every this many minutes, on boundaries aligned to the clock. Settings, General.
 */
export const ATTENTION_WINDOW_SETTING = 'notifications.attentionWindowMinutes';
export const ATTENTION_WINDOW_CHOICES = [0, 15, 30, 60, 120] as const;
export const AttentionWindowMinutes = z.union([z.literal(0), z.literal(15), z.literal(30), z.literal(60), z.literal(120)], { message: 'Choose off or 15, 30, 60 or 120 minutes.' });

/** The stored attention window in minutes, or 0 (off) when what is stored does not fit. */
export function readAttentionWindow(raw: unknown): number {
  const parsed = AttentionWindowMinutes.safeParse(raw);
  return parsed.success ? parsed.data : 0;
}

/** The stored check period in minutes, or the default when what is stored does not fit. */
export function readGitHubCheckMinutes(raw: unknown): number {
  const parsed = GitHubCheckMinutes.safeParse(raw);
  return parsed.success ? parsed.data : DEFAULT_GITHUB_CHECK_MINUTES;
}

/** ST-09: how often the CLIs page refreshes usage while it is open and ADE has focus, in seconds. Settings, General. */
export const CLI_STATUS_REFRESH_SETTING = 'cliStatus.refreshSeconds';
export const CLI_STATUS_REFRESH_CHOICES = [10, 15, 30, 60, 120] as const;
export const DEFAULT_CLI_STATUS_REFRESH_SECONDS = 30;
export const CliStatusRefreshSeconds = z.number({ message: 'Choose how many seconds.' }).int().min(10).max(120);
export const readCliStatusRefresh = (raw: unknown): number => {
  const parsed = CliStatusRefreshSeconds.safeParse(raw);
  return parsed.success ? parsed.data : DEFAULT_CLI_STATUS_REFRESH_SECONDS;
};

/** ST-03: `@` and Attach file list only the files Git tracks. Off by default; `@!` lists every file either way. */
export const ATTACH_GIT_ONLY_SETTING = 'sessions.attachGitOnly';

/**
 * PL-20: the page ADE opens at start-up: one of ADE's pages by its tab name, or one of the user's own pages by its id.
 * Unset, or naming a page that is gone, it is Sessions.
 */
export const HOME_PAGE_SETTING = 'app.homePage';
export const HomePage = z.string().regex(/^(?:[a-z][a-z-]{1,30}|p[a-z0-9]{1,40})$/, 'Choose a page.');

/** PL-19: the user's own pages, in the order of the top bar. Their names differ, whatever the case or the spaces. */
export const OWN_PAGES_SETTING = 'pages.own';
export const OWN_PAGE_NAME_MAX = 40;
export const ownPageKey = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase();
/** PL-24: how many windows high or wide a page is at least; 1 is as large as its panels need. */
export const PAGE_SCREENS = [1, 1.5, 2, 3] as const;
const Screens = z.literal([...PAGE_SCREENS]);
export const OwnPageScroll = z.object({ height: Screens, width: Screens });
export type OwnPageScroll = z.infer<typeof OwnPageScroll>;
export const OwnPage = z.object({
  id: z.string().regex(/^p[a-z0-9]{1,40}$/),
  name: z.string().trim().min(1).max(OWN_PAGE_NAME_MAX),
  /** PL-24: the page scrolls when its panels do not fit. Without it, they share the window. */
  scroll: OwnPageScroll.optional(),
});
export type OwnPage = z.infer<typeof OwnPage>;
export const OwnPages = z
  .array(OwnPage)
  .refine((pages) => new Set(pages.map((p) => ownPageKey(p.name))).size === pages.length, { message: 'Two pages cannot have the same name.' })
  .refine((pages) => new Set(pages.map((p) => p.id)).size === pages.length, { message: 'Two pages cannot have the same id.' });

/**
 * The settings the host reads and trusts, with the shape each must have. `settings.set` checks a value against its
 * key's schema; keys not listed here are free-form renderer state.
 */
export const SETTING_SCHEMAS: Readonly<Record<string, z.ZodType>> = {
  limits: Limits,
  concurrencyCap: z.number().int().min(1).max(MAX_CONCURRENCY_CAP),
  [REASONING_AGENTS_SETTING]: z.number().int().min(1).max(MAX_REASONING_AGENTS),
  loops: LoopSettings,
  receipts: ReceiptSettings,
  context: ContextSettings,
  ruleAdvice: RuleAdviceSettings,
  lessonAdvice: LessonAdviceSettings,
  'app.keepRunningInBackground': z.boolean(),
  'sandbox.byDefault': z.boolean(),
  'sessions.runInPlace': z.boolean(),
  [ATTACH_GIT_ONLY_SETTING]: z.boolean(), // ST-03
  [START_TIMEOUT_SETTING]: StartTimeoutSeconds,
  'agents.claudeNoConsoleWindows': z.boolean(),
  'connectors.shareWithAgents': z.boolean(),
  'workflows.autoTriggers': z.boolean(),
  // HI-17: remote connections: the longest wait between reconnect attempts (seconds), and whether ADE retries at all.
  'remote.maxBackoffSeconds': RemoteMaxBackoffSeconds,
  'remote.autoReconnect': z.boolean(),
  [SENTINEL_SETTING]: SentinelSettings, // CO-17
  [ALWAYS_ON_SETTING]: z.boolean(), // PL-18
  [OWN_PAGES_SETTING]: OwnPages, // PL-19
  [GITHUB_CHECK_SETTING]: GitHubCheckMinutes, // AP-16
  [ATTENTION_WINDOW_SETTING]: AttentionWindowMinutes, // AP-17
  [HOME_PAGE_SETTING]: HomePage, // PL-20
  [KEEP_COMMAND_OUTPUT_SETTING]: z.boolean(), // SM-11
  [CLI_STATUS_REFRESH_SETTING]: CliStatusRefreshSeconds, // ST-09
  [REVIEW_BUDGET_SETTING]: ReviewBudgetSettings, // PL-21
  [MODEL_LISTS_SETTING]: ModelLists, // ST-09
};

/**
 * A trusted setting as the host should use it: the stored value when it fits the key's schema, else `fallback`.
 * Settings files from before values were checked can hold anything (a cap of 2.5, a toggle stored as null or "yes"),
 * and the host must act on the same value the Settings dialog shows.
 */
export function readSetting<T>(key: string, raw: unknown, fallback: T): T {
  const schema = Object.hasOwn(SETTING_SCHEMAS, key) ? SETTING_SCHEMAS[key] : undefined;
  if (!schema) return raw === null || raw === undefined ? fallback : (raw as T);
  const parsed = schema.safeParse(raw);
  return parsed.success ? (parsed.data as T) : fallback;
}

/** The value to store for a setting: parsed by its schema when the key has one. */
export function parseSetting(key: string, value: unknown): { ok: true; value: unknown } | { ok: false; message: string } {
  const schema = Object.hasOwn(SETTING_SCHEMAS, key) ? SETTING_SCHEMAS[key] : undefined;
  if (!schema) return { ok: true, value };
  const parsed = schema.safeParse(value);
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false, message: parsed.error.issues[0]?.message ?? 'This value does not fit the setting.' };
}
