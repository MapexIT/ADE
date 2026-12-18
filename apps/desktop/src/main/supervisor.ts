import { MessageChannelMain, utilityProcess, type UtilityProcess, type WebContents } from 'electron';

export type ProcessName = 'host' | 'pty';
export type ProcessStatus = 'up' | 'restarting' | 'down';

interface Options {
  name: ProcessName;
  entry: string;
  env: Record<string, string>;
  /**
   * `reason`: why the process could not start, as it said before exiting (kept until it starts). `damaged`: because its
   * database file is broken, so trying again cannot help.
   */
  onStatus: (status: ProcessStatus, reason?: string, damaged?: boolean) => void;
  onMessage?: (message: unknown) => void;
  onReady?: () => void;
  /** HI-20: the process ended by itself: how, and the last it wrote to its error stream. */
  onCrash?: (code: number, output: string) => void;
}

/** How much of a process's last error output is kept for a crash report. */
const OUTPUT_TAIL = 4000;

/**
 * Supervises one utility process (M1-T02). When it dies, it is restarted with backoff and every attached
 * renderer gets a fresh MessagePort, so the UI reconnects without a reload.
 */
export class ProcessSupervisor {
  private child: UtilityProcess | null = null;
  private readonly renderers = new Set<WebContents>();
  private restarts: number[] = [];
  private stopping = false;
  /** What the process said when it could not start; cleared once it is ready. */
  private failure: string | undefined;
  private damagedFile = false;
  private restartTimer: NodeJS.Timeout | null = null;
  /** The process was killed on purpose (`restart`): its end is not a crash. */
  private killed = false;
  /** `restart` is stopping the process gracefully to start it again: its end shows as restarting, not down. */
  private restarting = false;
  /** `stop` was called (ADE quits): a restart under way does not start the process again. */
  private stopRequested = false;

  constructor(private readonly opts: Options) {}

  get pid(): number | undefined {
    return this.child?.pid;
  }

  start(): void {
    this.stopping = false;
    this.stopRequested = false;
    this.failure = undefined;
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = null;
    this.killed = false;
    let output = '';
    const child = utilityProcess.fork(this.opts.entry, [], {
      serviceName: `ADE ${this.opts.name}`,
      env: { ...process.env, ...this.opts.env } as Record<string, string>,
      // Piped, not inherited: on Windows an inherited stream from a GUI process is often lost, which hid start-up crashes.
      stdio: 'pipe',
    });
    this.child = child;
    child.stdout?.on('data', (d: Buffer) => process.stdout.write(d));
    child.stderr?.on('data', (d: Buffer) => {
      output = (output + d.toString('utf8')).slice(-OUTPUT_TAIL);
      process.stderr.write(d);
    });
    child.on('message', (msg: unknown) => {
      const m = msg as { type?: string; reason?: unknown; damaged?: unknown } | null;
      if (m?.type === 'start-failed') {
        this.failure = typeof m.reason === 'string' ? m.reason : 'The process could not start.';
        this.damagedFile = m.damaged === true;
      } else if (m?.type === 'ready') {
        // Kept through the retries, so an answer given while one is starting still counts.
        this.damagedFile = false;
        this.opts.onReady?.();
        this.opts.onStatus('up');
        for (const wc of this.renderers) this.connect(wc);
      } else this.opts.onMessage?.(msg);
    });
    child.on('exit', (code) => {
      if (this.child !== child) return;
      this.child = null;
      if (this.stopping) {
        this.opts.onStatus(this.restarting ? 'restarting' : 'down');
        return;
      }
      console.error(`[main] ${this.opts.name} process exited with code ${code}; restarting`);
      // A start that failed has said why itself.
      if (!this.killed && !this.failure) this.opts.onCrash?.(code, output);
      this.opts.onStatus('restarting', this.failure, this.damagedFile);
      const now = Date.now();
      this.restarts = [...this.restarts.filter((t) => now - t < 60_000), now];
      const delay = Math.min(10_000, 200 * 2 ** (this.restarts.length - 1));
      this.restartTimer = setTimeout(() => this.start(), delay);
    });
  }

  /** Whether the last start failed because the process's database file is broken. */
  get damaged(): boolean {
    return this.damagedFile;
  }

  /** Ends the process, does `work` while nothing has its files open, and starts it again whatever came of it. */
  async whileStopped<T>(work: () => T): Promise<T> {
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = null;
    await this.stop();
    this.restarts = [];
    try {
      return work();
    } finally {
      // What was said of the files before is old now (a damaged database was set aside): the next start says it again.
      // Not cleared by every start, so an answer given while a retry starts still counts.
      this.damagedFile = false;
      this.start();
    }
  }

  /** Gives `wc` a direct port to the process. Called on attach and again after every restart. */
  private connect(wc: WebContents): void {
    if (!this.child || wc.isDestroyed()) return;
    const { port1, port2 } = new MessageChannelMain();
    this.child.postMessage({ type: 'renderer-port' }, [port1]);
    wc.postMessage('ade:port', { name: this.opts.name }, [port2]);
  }

  attach(wc: WebContents): void {
    this.renderers.add(wc);
    wc.once('destroyed', () => this.renderers.delete(wc));
    this.connect(wc);
  }

  /** Sends a message to the process over its parent port (main-only data such as decrypted tokens). */
  post(message: unknown): void {
    this.child?.postMessage(message);
  }

  /**
   * "Restart the process": the same graceful shutdown as quitting (the host ends every agent with its process tree,
   * killed only after the timeout), then a fresh start. A plain kill would leave the agents' trees running (hunt 7).
   */
  async restart(): Promise<void> {
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = null;
    this.killed = true;
    this.restarting = true;
    try {
      await this.stopChild();
    } finally {
      this.restarting = false;
    }
    if (this.stopRequested) return;
    this.restarts = [];
    this.start();
  }

  async stop(): Promise<void> {
    this.stopRequested = true;
    await this.stopChild();
  }

  private async stopChild(): Promise<void> {
    this.stopping = true;
    const child = this.child;
    if (!child) return;
    await new Promise<void>((resolve) => {
      // Long enough for the host to end every agent with its process tree; killed sooner, it would leave them running.
      const timer = setTimeout(() => {
        child.kill();
        resolve();
      }, 12_000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      child.postMessage({ type: 'shutdown' });
    });
  }
}
