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

/**
 * The settings the host reads and trusts, with the shape each must have. `settings.set` checks a value against its
 * key's schema; keys not listed here are free-form renderer state.
 */
export const SETTING_SCHEMAS: Readonly<Record<string, z.ZodType>> = {
  limits: Limits,
  concurrencyCap: z.number().int().min(1).max(10),
  loops: LoopSettings,
  receipts: ReceiptSettings,
  context: ContextSettings,
  ruleAdvice: RuleAdviceSettings,
  lessonAdvice: LessonAdviceSettings,
  'app.keepRunningInBackground': z.boolean(),
  'sandbox.byDefault': z.boolean(),
  'sessions.runInPlace': z.boolean(),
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
