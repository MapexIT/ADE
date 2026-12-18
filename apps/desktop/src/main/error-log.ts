import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { APP_ERROR_LIMITS, AppErrorEntry, AppErrorReport, errorKey, redactSecrets } from '@ade/contracts';

interface Options {
  file: string;
  onChange: (entries: AppErrorEntry[]) => void;
  now?: () => Date;
  /** How long changes are gathered before they are saved and published. */
  delayMs?: number;
}

/**
 * HI-20: the errors ADE caught in itself, newest first, kept in a file in ADE's data folder. A file and not the
 * database, because the database and the host may be what failed. No method throws: a problem here must never become
 * the next one.
 */
export class ErrorLog {
  private entries: AppErrorEntry[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private seq = 0;
  /** Only a change is saved: a second ADE that ends at once must not write over the first one's list. */
  private dirty = false;

  constructor(private readonly opts: Options) {
    try {
      const data: unknown = JSON.parse(readFileSync(opts.file, 'utf8'));
      // Entry by entry: one an older or newer ADE wrote differently does not cost the others.
      this.entries = (Array.isArray(data) ? data : []).flatMap((e) => AppErrorEntry.safeParse(e).data ?? []).slice(0, APP_ERROR_LIMITS.entries);
    } catch {
      // No file yet, or not readable: start empty.
    }
  }

  list(): AppErrorEntry[] {
    return this.entries;
  }

  add(input: unknown): void {
    const parsed = AppErrorReport.safeParse(input);
    if (!parsed.success) return;
    const report = { ...parsed.data, message: redactSecrets(parsed.data.message), detail: parsed.data.detail === null ? null : redactSecrets(parsed.data.detail) };
    const at = (this.opts.now?.() ?? new Date()).toISOString();
    const key = errorKey(report);
    const same = this.entries.find((e) => errorKey(e) === key);
    const entry: AppErrorEntry = same
      ? { ...same, ...report, times: Math.min(same.times + report.times, 1_000_000), quiet: same.quiet && report.quiet, lastAt: at, seen: false }
      : { ...report, id: `${Date.parse(at).toString(36)}-${(this.seq++).toString(36)}`, firstAt: at, lastAt: at, seen: false };
    this.entries = [entry, ...this.entries.filter((e) => e !== same)].slice(0, APP_ERROR_LIMITS.entries);
    this.changed();
  }

  markSeen(): void {
    if (this.entries.every((e) => e.seen)) return;
    this.entries = this.entries.map((e) => ({ ...e, seen: true }));
    this.changed();
  }

  clear(): void {
    this.entries = [];
    this.changed();
  }

  private changed(): void {
    this.dirty = true;
    this.timer ??= setTimeout(() => this.flush(), this.opts.delayMs ?? 150);
  }

  /** Saves and publishes now (also called when ADE is about to end). */
  flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.dirty) return;
    this.dirty = false;
    try {
      mkdirSync(dirname(this.opts.file), { recursive: true });
      const temp = `${this.opts.file}.tmp`;
      writeFileSync(temp, JSON.stringify(this.entries, null, 2), 'utf8');
      renameSync(temp, this.opts.file);
    } catch {
      // A full or read-only disk: the list still shows until ADE ends.
    }
    try {
      this.opts.onChange(this.entries);
    } catch {
      // The window is going away.
    }
  }
}
