import { z } from 'zod';
import { ContextSettings } from './context.ts';
import { LoopSettings, ReceiptSettings, RuleAdviceSettings } from './ipc.ts';
import { LessonAdviceSettings } from './lessons.ts';
import { RemoteMaxBackoffSeconds } from './remote.ts';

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

export function readLimits(raw: unknown): Limits {
  const parsed = Limits.safeParse(raw);
  return parsed.success ? parsed.data : DEFAULT_LIMITS;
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
  [START_TIMEOUT_SETTING]: StartTimeoutSeconds,
  'agents.claudeNoConsoleWindows': z.boolean(),
  'connectors.shareWithAgents': z.boolean(),
  'workflows.autoTriggers': z.boolean(),
  // HI-17: remote connections: the longest wait between reconnect attempts (seconds), and whether ADE retries at all.
  'remote.maxBackoffSeconds': RemoteMaxBackoffSeconds,
  'remote.autoReconnect': z.boolean(),
};

/** The value to store for a setting: parsed by its schema when the key has one. */
export function parseSetting(key: string, value: unknown): { ok: true; value: unknown } | { ok: false; message: string } {
  const schema = Object.hasOwn(SETTING_SCHEMAS, key) ? SETTING_SCHEMAS[key] : undefined;
  if (!schema) return { ok: true, value };
  const parsed = schema.safeParse(value);
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false, message: parsed.error.issues[0]?.message ?? 'This value does not fit the setting.' };
}
