import { toErrorReport, type AppErrorReport, type AppErrorSource } from '@ade/contracts';

interface Options {
  source: AppErrorSource;
  report: (report: AppErrorReport) => void;
  /** Called instead of going on while the process has not started: half started, it would only look alive. */
  starting?: (error: unknown) => void;
}

/**
 * HI-20: an error nothing caught, in the main, host or terminal process, is reported and the process goes on. Without
 * this Node ends the process (and Electron shows a bare dialog). Native crashes and running out of memory still end a
 * process; the supervisor restarts it and reports that.
 */
export function guardProcess({ source, report, starting }: Options): void {
  // Writing to a closed console fails with EPIPE. Reporting that would write to the console, and so on without end.
  for (const stream of [process.stdout, process.stderr]) stream?.on?.('error', () => undefined);
  const caught = (error: unknown, where: string) => {
    try {
      console.error(`[${source}] ${where}`, error);
    } catch {
      // nothing to write to
    }
    try {
      report(toErrorReport(error, { source, where }));
      starting?.(error);
    } catch {
      // Reporting must never be the next error.
    }
  };
  process.on('uncaughtException', (error) => caught(error, 'An error nothing caught'));
  process.on('unhandledRejection', (reason) => caught(reason, 'A background task failed'));
}
