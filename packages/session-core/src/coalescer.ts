export interface CoalescedMessage {
  kind: 'message' | 'thought';
  messageId: string;
  text: string;
  /** WA-12: the sub-agent that wrote it; null for the main agent. */
  parentToolCallId: string | null;
  /** WA-14: when its first chunk arrived (the `at` given to `push`); null when none was given. */
  startedAt: string | null;
}

interface Buffer {
  kind: 'message' | 'thought';
  messageId: string;
  text: string;
  parentToolCallId: string | null;
  startedAt: string | null;
}

/**
 * Collects streamed message chunks per message id so only the completed text is persisted
 * (docs/ARCHITECTURE.md: "raw chunks are coalesced into the completed message before storage").
 *
 * Thoughts and messages are kept apart even when they share a message id: Claude Code stamps the API message id
 * on both the thinking and the text of one reply, and the timeline shows them as two items.
 */
export class ChunkCoalescer {
  private readonly buffers = new Map<string, Buffer>();
  private order: string[] = [];
  /** WA-01: how much of each message has streamed, flushed parts included. */
  private readonly totals = new Map<string, number>();

  /**
   * `at` (WA-14) is when this chunk arrived; the first one per message is kept as its start. Returns where the chunk
   * starts in its message's text (WA-01).
   */
  push(kind: 'message' | 'thought', messageId: string, text: string, parentToolCallId: string | null = null, at?: string): number {
    const key = `${kind}\u0000${messageId}`;
    const offset = this.totals.get(key) ?? 0;
    this.totals.set(key, offset + text.length);
    const existing = this.buffers.get(key);
    if (existing) {
      existing.text += text;
      existing.startedAt ??= at ?? null;
    } else {
      this.buffers.set(key, { kind, messageId, text, parentToolCallId, startedAt: at ?? null });
      this.order.push(key);
    }
    return offset;
  }

  /** WA-01: what is buffered and not yet stored, without taking it, with where each part starts in its message. */
  peek(): (CoalescedMessage & { offset: number })[] {
    return this.order.map((key) => {
      const { kind, messageId, text, parentToolCallId, startedAt } = this.buffers.get(key)!;
      return { kind, messageId, text, parentToolCallId, startedAt, offset: (this.totals.get(key) ?? text.length) - text.length };
    });
  }

  /** Returns and clears every buffered message, in the order they started. */
  flush(): CoalescedMessage[] {
    return this.take(() => true);
  }

  /** Flushes every message except `keepId` (used when another message or a tool call starts). */
  flushExcept(keepId: string | null): CoalescedMessage[] {
    return this.take((key) => this.buffers.get(key)!.messageId !== keepId);
  }

  /**
   * WA-12: flushes only the messages of one stream (the main agent for null, or one sub-agent), so an update from a
   * sub-agent running alongside does not cut another stream's message in two.
   */
  flushStream(parentToolCallId: string | null): CoalescedMessage[] {
    return this.take((key) => this.buffers.get(key)!.parentToolCallId === parentToolCallId);
  }

  private take(pick: (id: string) => boolean): CoalescedMessage[] {
    const out: CoalescedMessage[] = [];
    const keep: string[] = [];
    for (const key of this.order) {
      if (!pick(key)) {
        keep.push(key);
        continue;
      }
      const { kind, messageId, text, parentToolCallId, startedAt } = this.buffers.get(key)!;
      out.push({ kind, messageId, text, parentToolCallId, startedAt });
      this.buffers.delete(key);
    }
    this.order = keep;
    return out;
  }

  get size(): number {
    return this.buffers.size;
  }
}
