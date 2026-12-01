export interface CoalescedMessage {
  kind: 'message' | 'thought';
  messageId: string;
  text: string;
  /** WA-12: the sub-agent that wrote it; null for the main agent. */
  parentToolCallId: string | null;
  /** WA-14: when its first chunk arrived (the `at` given to `push`); null when none was given. */
  startedAt: string | null;
}

/**
 * Collects streamed message chunks per message id so only the completed text is persisted
 * (docs/ARCHITECTURE.md: "raw chunks are coalesced into the completed message before storage").
 */
export class ChunkCoalescer {
  private readonly buffers = new Map<string, { kind: 'message' | 'thought'; text: string; parentToolCallId: string | null; startedAt: string | null }>();
  private order: string[] = [];

  /** `at` (WA-14) is when this chunk arrived; the first one per message is kept as its start. */
  push(kind: 'message' | 'thought', messageId: string, text: string, parentToolCallId: string | null = null, at?: string): void {
    const existing = this.buffers.get(messageId);
    if (existing) {
      existing.text += text;
      existing.startedAt ??= at ?? null;
    } else {
      this.buffers.set(messageId, { kind, text, parentToolCallId, startedAt: at ?? null });
      this.order.push(messageId);
    }
  }

  /** Returns and clears every buffered message, in the order they started. */
  flush(): CoalescedMessage[] {
    return this.take(() => true);
  }

  /** Flushes every message except `keepId` (used when another message or a tool call starts). */
  flushExcept(keepId: string | null): CoalescedMessage[] {
    return this.take((id) => id !== keepId);
  }

  /**
   * WA-12: flushes only the messages of one stream (the main agent for null, or one sub-agent), so an update from a
   * sub-agent running alongside does not cut another stream's message in two.
   */
  flushStream(parentToolCallId: string | null): CoalescedMessage[] {
    return this.take((id) => this.buffers.get(id)!.parentToolCallId === parentToolCallId);
  }

  private take(pick: (id: string) => boolean): CoalescedMessage[] {
    const out: CoalescedMessage[] = [];
    const keep: string[] = [];
    for (const id of this.order) {
      if (!pick(id)) {
        keep.push(id);
        continue;
      }
      out.push({ messageId: id, ...this.buffers.get(id)! });
      this.buffers.delete(id);
    }
    this.order = keep;
    return out;
  }

  get size(): number {
    return this.buffers.size;
  }
}
