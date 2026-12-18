import type { SessionEvent } from '@ade/contracts';
import { applyEvent, emptyView, openedSession, type OpenedSession, type SessionView, type TimelineItem } from '@ade/session-core';

/** How long the last conversation stays at hand after it was asked for; scrolling up asks again and again. */
export const CONVERSATION_KEPT_MS = 60_000;

/**
 * WA-01: serves conversations in parts. Opening one sends its outline with the newest part whole; the timeline asks for
 * older items as it comes near them. One folded conversation is kept for a minute, so scrolling does not read the whole
 * log each time, and nothing is kept for longer.
 */
export class Conversations {
  private kept: { sessionId: string; view: SessionView } | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly events: { list(sessionId: string): SessionEvent[]; listAfter(sessionId: string, seq: number): SessionEvent[] },
    private readonly keptMs = CONVERSATION_KEPT_MS,
  ) {}

  /** `streaming` (WA-01): the text a live agent is writing and that is not stored yet, folded onto what is. */
  open(sessionId: string, streaming: readonly SessionEvent[] = []): OpenedSession {
    const events = this.events.list(sessionId);
    const view = events.reduce(applyEvent, emptyView());
    this.keep(sessionId, view);
    return openedSession(events, streaming.reduce(applyEvent, view));
  }

  items(sessionId: string, keys: readonly string[]): TimelineItem[] {
    const base = this.kept?.sessionId === sessionId ? this.kept.view : emptyView();
    const view = this.events.listAfter(sessionId, base.lastSeq).reduce(applyEvent, base);
    this.keep(sessionId, view);
    const wanted = new Set(keys);
    return view.items.filter((i) => wanted.has(i.key));
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.kept = null;
  }

  private keep(sessionId: string, view: SessionView) {
    this.dispose();
    this.kept = { sessionId, view };
    this.timer = setTimeout(() => this.dispose(), this.keptMs);
    this.timer.unref?.();
  }
}
