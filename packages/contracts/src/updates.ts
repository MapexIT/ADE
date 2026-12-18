import { z } from 'zod';
import { defineApi, method } from './rpc.ts';

/** PK-03: what is known about a newer ADE. Nothing is asked, downloaded or installed unless the user said so. */
export const UpdateState = z.object({
  status: z.enum([
    'off', // this build cannot look for updates (development, or an unpacked copy)
    'idle',
    'checking',
    'current',
    'available',
    'downloading',
    'ready', // downloaded; installed when ADE restarts
    'failed',
  ]),
  /** The version that runs now. */
  current: z.string(),
  /** The newer version, once one was found. */
  version: z.string().nullable(),
  /** 0 to 100 while downloading. */
  percent: z.number().nullable(),
  /** Whether ADE can install it itself. A .deb belongs to the package manager, so it only gets the notice. */
  canInstall: z.boolean(),
  message: z.string().nullable(),
});
export type UpdateState = z.infer<typeof UpdateState>;

/** Host setting: look for a new version once a day. Off unless the user turns it on. */
export const UPDATE_CHECK_SETTING = 'updates.checkDaily';

export const updatesMainApi = defineApi({
  'main.updates.state': method(z.object({}), UpdateState),
  'main.updates.check': method(z.object({}), UpdateState),
  'main.updates.download': method(z.object({}), UpdateState),
  /** Quits (asking about unsaved work first), installs the downloaded version and starts it. */
  'main.updates.install': method(z.object({}), z.object({ ok: z.literal(true) })),
});
