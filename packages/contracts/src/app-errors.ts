import { z } from 'zod';
import { method, RpcError } from './rpc.ts';
import { redactSecrets } from './secrets.ts';

/** HI-20: errors ADE caught in itself. They are kept by the main process, which outlives the window and the host. */

export const AppErrorSource = z.enum(['window', 'host', 'terminals', 'main']);
export type AppErrorSource = z.infer<typeof AppErrorSource>;

export const APP_ERROR_LIMITS = { entries: 50, where: 200, message: 4000, detail: 8000 } as const;

export const AppErrorReport = z.object({
  source: AppErrorSource,
  /** What ADE was doing, in words ("Settings", "Reading sessions.create"). */
  where: z.string().max(APP_ERROR_LIMITS.where),
  message: z.string().max(APP_ERROR_LIMITS.message),
  /** The stack, its causes and anything else that helps; null when there is none. */
  detail: z.string().max(APP_ERROR_LIMITS.detail).nullable(),
  /** The user already saw its message (a failed action): listed, without a notice of its own. */
  quiet: z.boolean().default(false),
  /** How often it happened since the last report of it. */
  times: z.number().int().min(1).max(1_000_000).default(1),
});
export type AppErrorReport = z.infer<typeof AppErrorReport>;

export const AppErrorEntry = AppErrorReport.extend({
  id: z.string(),
  firstAt: z.string(),
  lastAt: z.string(),
  seen: z.boolean(),
});
export type AppErrorEntry = z.infer<typeof AppErrorEntry>;
export const AppErrorList = z.array(AppErrorEntry).max(APP_ERROR_LIMITS.entries);

const Ok = z.object({ ok: z.literal(true) });
export const appErrorsMainApi = {
  'main.errors.list': method(z.object({}), AppErrorList),
  'main.errors.report': method(AppErrorReport, Ok),
  /** Everything listed now has been looked at. */
  'main.errors.seen': method(z.object({}), Ok),
  'main.errors.clear': method(z.object({}), Ok),
};

const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** One thrown value in words; anything can be thrown, so reading it may fail too. */
function describe(value: unknown): { message: string; stack: string | null } {
  try {
    if (value instanceof Error || (typeof value === 'object' && value !== null && typeof (value as Error).message === 'string')) {
      const e = value as Error;
      const name = typeof e.name === 'string' && e.name !== 'Error' && e.name ? `${e.name}: ` : '';
      return { message: `${name}${e.message}` || 'An error without a message', stack: typeof e.stack === 'string' ? e.stack : null };
    }
    if (typeof value === 'string') return { message: value || 'An empty text was thrown', stack: null };
    return { message: JSON.stringify(value) ?? String(value), stack: null };
  } catch {
    return { message: 'A value that cannot be read was thrown', stack: null };
  }
}

/**
 * Any thrown value as a report: message, stack, then the errors that caused it. Secrets are removed and long texts cut.
 * Never throws. Pure.
 */
export function toErrorReport(error: unknown, at: { source: AppErrorSource; where: string; extra?: string | null; quiet?: boolean }): AppErrorReport {
  const first = describe(error);
  const parts = [first.stack];
  let cause: unknown = error;
  for (let depth = 0; depth < 5; depth++) {
    try {
      cause = (cause as { cause?: unknown } | null | undefined)?.cause;
    } catch {
      break;
    }
    if (cause === undefined || cause === null) break;
    const c = describe(cause);
    parts.push(`Caused by: ${c.stack ?? c.message}`);
  }
  parts.push(at.extra?.trim() || null);
  const detail = parts.filter(Boolean).join('\n');
  return {
    source: at.source,
    where: cut(at.where, APP_ERROR_LIMITS.where),
    message: cut(redactSecrets(first.message), APP_ERROR_LIMITS.message),
    detail: detail ? cut(redactSecrets(detail), APP_ERROR_LIMITS.detail) : null,
    quiet: at.quiet ?? false,
    times: 1,
  };
}

/** Two reports with the same key are the same problem again: numbers in the message (ids, times) do not count. Pure. */
export function errorKey(r: Pick<AppErrorReport, 'source' | 'where' | 'message' | 'detail'>): string {
  const frame = /^\s*at .+$/m.exec(r.detail ?? '')?.[0].trim() ?? '';
  return [r.source, r.where, r.message.replace(/\d+/g, '#'), frame].join('\n');
}

/**
 * True for an error nobody wrote for the user: a mistake in ADE or a database failure. An `RpcError` or a plain
 * `Error` carries a sentence the user sees as it is. A failed `fetch` is a TypeError too, but means "offline". Pure.
 */
export function isUnexpected(error: unknown): boolean {
  if (error instanceof RpcError || !(error instanceof Error)) return false;
  if (error.message === 'fetch failed' || error.message === 'Failed to fetch') return false;
  return ['TypeError', 'ReferenceError', 'RangeError', 'SyntaxError', 'AssertionError', 'SqliteError', 'ZodError', '$ZodError'].includes(error.name);
}

/** Sends the first report of a problem at once, and repeats within a second as one report that says how many. */
export class ErrorRelay {
  private readonly waiting = new Map<string, { report: AppErrorReport; times: number }>();
  private readonly send: (report: AppErrorReport) => void;
  private readonly everyMs: number;

  constructor(send: (report: AppErrorReport) => void, everyMs = 1000) {
    this.send = send;
    this.everyMs = everyMs;
  }

  push(report: AppErrorReport): void {
    const key = errorKey(report);
    const held = this.waiting.get(key);
    if (held) {
      held.times += report.times;
      return;
    }
    const entry = { report, times: 0 };
    // Too many different problems at once: the ones already held say enough.
    if (this.waiting.size >= APP_ERROR_LIMITS.entries) return;
    this.waiting.set(key, entry);
    const timer = setTimeout(() => {
      this.waiting.delete(key);
      if (entry.times) this.push({ ...entry.report, times: Math.min(entry.times, 1_000_000) });
    }, this.everyMs) as unknown as { unref?: () => void };
    timer.unref?.();
    this.send(report);
  }
}

const SOURCE_WORDS: Record<AppErrorSource, string> = { window: 'Window', host: 'Host process', terminals: 'Terminal process', main: 'Main process' };
export const errorSourceText = (source: AppErrorSource): string => SOURCE_WORDS[source];

/** One problem as plain text to paste into a message or an issue. Pure. */
export function errorText(e: AppErrorEntry | AppErrorReport, app: { version: string; platform: string } | null): string {
  const when = 'lastAt' in e ? (e.times > 1 ? [`Happened: ${e.times} times, first ${e.firstAt}, last ${e.lastAt}`] : [`Happened: ${e.lastAt}`]) : [];
  return [
    `Error: ${e.message}`,
    `Where: ${e.where} (${errorSourceText(e.source)})`,
    ...when,
    ...(app ? [`ADE: ${app.version} on ${app.platform}`] : []),
    ...(e.detail ? ['', e.detail] : []),
  ].join('\n');
}
