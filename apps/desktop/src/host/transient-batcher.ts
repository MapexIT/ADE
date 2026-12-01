import type { SessionEvent } from '@ade/contracts';

/**
 * OB-T00: merges transient events (agent message and thought chunks, command output) before they cross to the
 * renderer, so eight streaming agents cost a few messages per frame instead of one per chunk.
 *
 * - Chunks merge by session, type, message id and sub-agent; command output by session and terminal. The merged
 *   event keeps the first chunk's `seq` and `ts`, and pending events are published in the order their first chunk
 *   arrived.
 * - Pending events are published every `intervalMs` (50 ms), or at once when a merged text passes `maxChars`.
 * - Order rule: before any stored (non-transient) event of a session is published, that session's pending events
 *   are published first, so the coalesced `agent.message` still follows its chunks and precedes the next
 *   `tool.call`. Stored events are never delayed or merged, and other sessions are not flushed by them.
 *
 * Merging is safe because the renderer's projection appends chunk text to the streaming item: one merged chunk
 * gives the same timeline as its parts. Pure apart from the injected timer functions.
 */

export interface BatcherTimers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface BatcherOptions {
  intervalMs?: number;
  maxChars?: number;
  timers?: BatcherTimers;
}

type Transient = Extract<SessionEvent, { type: 'agent.message.chunk' | 'agent.thought.chunk' | 'command.output' }>;

interface Pending {
  /** Merged events, in the order their first chunk arrived. */
  events: Transient[];
  byKey: Map<string, number>;
}

const isTransient = (e: SessionEvent): e is Transient =>
  e.type === 'agent.message.chunk' || e.type === 'agent.thought.chunk' || e.type === 'command.output';

const keyOf = (e: Transient) =>
  e.type === 'command.output' ? `out\u0000${e.terminalId}` : `${e.type}\u0000${e.messageId}\u0000${e.parentToolCallId ?? ''}`;

const sizeOf = (e: Transient) => (e.type === 'command.output' ? e.chunk.length : e.text.length);

export const BATCH_INTERVAL_MS = 50;
export const BATCH_MAX_CHARS = 16_000;

const realTimers: BatcherTimers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

export class TransientBatcher {
  private readonly pending = new Map<string, Pending>();
  private timer: unknown = null;
  private disposed = false;
  private readonly intervalMs: number;
  private readonly maxChars: number;
  private readonly timers: BatcherTimers;

  constructor(
    private readonly publish: (e: SessionEvent) => void,
    options: BatcherOptions = {},
  ) {
    this.intervalMs = options.intervalMs ?? BATCH_INTERVAL_MS;
    this.maxChars = options.maxChars ?? BATCH_MAX_CHARS;
    this.timers = options.timers ?? realTimers;
  }

  push(e: SessionEvent): void {
    if (this.disposed) return this.publish(e);
    if (!isTransient(e)) {
      this.flush(e.sessionId);
      this.publish(e);
      return;
    }
    let p = this.pending.get(e.sessionId);
    if (!p) this.pending.set(e.sessionId, (p = { events: [], byKey: new Map() }));
    const key = keyOf(e);
    const at = p.byKey.get(key);
    let merged: Transient;
    if (at === undefined) {
      // A copy: every bus subscriber shares the event object, so it is never changed in place.
      merged = { ...e };
      p.byKey.set(key, p.events.length);
      p.events.push(merged);
    } else {
      merged = p.events[at]!;
      if (merged.type === 'command.output' && e.type === 'command.output') merged.chunk += e.chunk;
      else if (merged.type !== 'command.output' && e.type !== 'command.output') merged.text += e.text;
    }
    if (sizeOf(merged) > this.maxChars) this.flush(e.sessionId);
    else if (this.timer === null) this.timer = this.timers.setTimeout(() => this.onTimer(), this.intervalMs);
  }

  /** Publishes the pending events of one session, or of every session. */
  flush(sessionId?: string): void {
    if (sessionId === undefined) {
      for (const id of [...this.pending.keys()]) this.flush(id);
      return;
    }
    const p = this.pending.get(sessionId);
    if (!p) return;
    this.pending.delete(sessionId);
    for (const e of p.events) this.publish(e);
    if (!this.pending.size) this.stopTimer();
  }

  /** Number of sessions with pending events (for tests). */
  get pendingSessions(): number {
    return this.pending.size;
  }

  dispose(): void {
    this.flush();
    this.stopTimer();
    this.disposed = true;
  }

  private onTimer() {
    this.timer = null;
    this.flush();
  }

  private stopTimer() {
    if (this.timer === null) return;
    this.timers.clearTimeout(this.timer);
    this.timer = null;
  }
}
