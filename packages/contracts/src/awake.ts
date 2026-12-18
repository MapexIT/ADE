import { z } from 'zod';
import { SessionState } from './entities.ts';
import { defineApi, method } from './rpc.ts';

/**
 * PL-16: Stay awake. ADE asks the OS not to suspend while agents work, and records on every live session when the
 * computer slept anyway, so elapsed time, quiet agents, limits and Catch up do not blame a silent agent.
 */

/** The setting key (generic `settings.get` / `settings.set`; the host validates the value with `StayAwakeSettings`). */
export const STAY_AWAKE_SETTING = 'power.stayAwake';

/** Off; while a session is starting, working or queued (default); or also while one waits for the user. */
export const StayAwakeMode = z.enum(['off', 'working', 'working-or-waiting']);
export type StayAwakeMode = z.infer<typeof StayAwakeMode>;

export const StayAwakeSettings = z.object({
  mode: StayAwakeMode.default('working'),
  /** Release the hold while the computer runs on battery. Electron reports only on battery or not, no percentage. */
  notOnBattery: z.boolean().default(false),
});
export type StayAwakeSettings = z.infer<typeof StayAwakeSettings>;

/** Why there is no hold. `refused`: ADE asked, but the OS did not start the blocker. */
export const AwakeReason = z.enum(['holding', 'off', 'idle', 'battery', 'refused']);
export type AwakeReason = z.infer<typeof AwakeReason>;

/** What main reports about the hold: whether the OS really holds it, how many sessions asked for it, and why not. */
export const AwakeStatus = z.object({
  /** True only when Electron's blocker is started (`powerSaveBlocker.isStarted`). */
  holding: z.boolean(),
  reason: AwakeReason,
  /** Sessions that count towards the hold under the current setting. */
  sessions: z.number().int().nonnegative(),
  onBattery: z.boolean(),
  since: z.string().nullable(),
});
export type AwakeStatus = z.infer<typeof AwakeStatus>;

/** Event fields, spread into the `system.suspended` and `system.resumed` session events. */
export const AwakeEventFields = {
  suspended: { at: z.string().max(40) },
  resumed: { at: z.string().max(40), sleptMs: z.number().int().nonnegative() },
} as const;

/** Host to main, with the PL-05 background report: the states of sessions not at rest and the saved setting. */
export const AwakeInput = z.object({ states: z.array(SessionState).max(10_000), settings: StayAwakeSettings });
export type AwakeInput = z.infer<typeof AwakeInput>;

/** Main to host: the computer is suspending, or woke after `sleptMs`. */
export const PowerEventMessage = z.object({
  type: z.literal('power'),
  event: z.enum(['suspend', 'resume']),
  at: z.string().max(40),
  sleptMs: z.number().int().nonnegative().default(0),
});
export type PowerEventMessage = z.infer<typeof PowerEventMessage>;

/** CN-14 main to host: whether the computer runs on battery (spares are refilled only on mains power). */
export const BatteryMessage = z.object({ type: z.literal('battery'), onBattery: z.boolean() });
export type BatteryMessage = z.infer<typeof BatteryMessage>;

/** Main to host: the hold started or ended; the host writes it to the local audit log. */
export const AwakeAuditMessage = z.object({
  type: z.literal('awake-audit'),
  action: z.enum(['awake.hold_started', 'awake.hold_ended']),
  sessions: z.number().int().nonnegative(),
  reason: AwakeReason,
});
export type AwakeAuditMessage = z.infer<typeof AwakeAuditMessage>;

/** Main request for PL-16; spread into `mainApi`. */
export const awakeMainApi = defineApi({
  'main.awake.status': method(z.object({}), AwakeStatus),
});
