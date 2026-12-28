import { ErrorRelay, RpcError, toErrorReport, type AppErrorReport } from '@ade/contracts';

/**
 * HI-20: sends an error caught in the window to the main process, which keeps it. Loaded before everything else and
 * free of the store and the bridge, so it still works when those are what failed.
 */
const relay = new ErrorRelay((report: AppErrorReport) => {
  // Nothing more can be done here when main does not answer, and a rejection would be reported again.
  void Promise.resolve(window.ade?.main('main.errors.report', report)).catch(() => undefined);
});

/** Monaco 0.57 updates the menu in the margin of a diff a moment late, also when the diff was closed in between. Nothing is lost. */
const LATE_MENU = 'AbstractContextKeyService has been disposed';

/** Not problems: cancelled work (Monaco, fetch), a call whose connection was replaced, a late menu, and a browser layout notice. */
export function isNoise(error: unknown): boolean {
  if (error instanceof RpcError && error.code === 'disconnected') return true;
  const { name, message } = (typeof error === 'object' && error !== null ? error : { message: error }) as { name?: unknown; message?: unknown };
  return name === 'Canceled' || name === 'AbortError' || (typeof message === 'string' && (message.startsWith('ResizeObserver loop') || message.startsWith(LATE_MENU)));
}

export function reportError(error: unknown, where: string, opts: { extra?: string | null; quiet?: boolean } = {}): void {
  if (isNoise(error)) return;
  relay.push(toErrorReport(error, { source: 'window', where, ...opts }));
}

/** A refusal that nothing showed (it has a code): listed, without a notice. */
const isRefusal = (error: unknown) => typeof (error as { code?: unknown } | null)?.code === 'string';

/** Catches what no code caught: errors in event handlers and timers, and promises nobody waited for. */
export function catchWindowErrors(target: Pick<Window, 'addEventListener'> = window): void {
  target.addEventListener('error', (e) => {
    // A picture or script that did not load has no error; a script's own error always has a message.
    if (e.error ?? e.message) reportError(e.error ?? e.message, 'Using the window', { extra: e.error ? null : `${e.filename}:${e.lineno}:${e.colno}` });
  });
  target.addEventListener('unhandledrejection', (e) => {
    reportError(e.reason, 'A background task in the window failed', { quiet: isRefusal(e.reason) });
  });
}
