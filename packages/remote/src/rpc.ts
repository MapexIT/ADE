/**
 * HI-17: framing between ADE and the remote helper. One JSON object per line over the `ssh` byte stream (JSON
 * escapes newlines inside strings, so a line is always one message). Bytes travel as base64 strings.
 *
 * Requests: `{ id, m, p }`; replies `{ id, r }` or `{ id, e: { message, code } }`; events (no id): `{ ev, ... }`.
 */
export interface RpcRequest {
  id: number;
  m: string;
  p: unknown;
}
export interface RpcReply {
  id: number;
  r?: unknown;
  e?: { message: string; code?: string };
}
export interface RpcEvent {
  ev: string;
  [key: string]: unknown;
}
export type RpcMessage = RpcRequest | RpcReply | RpcEvent;

export const encodeMessage = (msg: unknown): string => `${JSON.stringify(msg)}\n`;

/**
 * Splits a byte stream into messages. Partial lines wait for the rest; multi-byte characters split across chunks
 * are kept whole because lines are cut on the newline byte before decoding. A line that is not JSON is handed to
 * `onNoise` (an `ssh` banner or a shell's greeting), never thrown. Pure apart from the callbacks.
 */
export class LineDecoder {
  private pending: Buffer[] = [];
  private pendingBytes = 0;

  private readonly onMessage: (msg: Record<string, unknown>) => void;
  private readonly onNoise: (line: string) => void;
  private readonly maxLineBytes: number;

  constructor(onMessage: (msg: Record<string, unknown>) => void, onNoise: (line: string) => void = () => undefined, maxLineBytes = 768 * 1024 * 1024) {
    this.onMessage = onMessage;
    this.onNoise = onNoise;
    this.maxLineBytes = maxLineBytes;
  }

  push(chunk: Buffer): void {
    let start = 0;
    for (let nl = chunk.indexOf(10, start); nl !== -1; nl = chunk.indexOf(10, start)) {
      const part = chunk.subarray(start, nl);
      const line = this.pending.length ? Buffer.concat([...this.pending, part]).toString('utf8') : part.toString('utf8');
      this.pending = [];
      this.pendingBytes = 0;
      start = nl + 1;
      this.line(line);
    }
    if (start < chunk.length) {
      this.pending.push(chunk.subarray(start));
      this.pendingBytes += chunk.length - start;
      if (this.pendingBytes > this.maxLineBytes) {
        this.pending = [];
        this.pendingBytes = 0;
        this.onNoise('[a message larger than the limit was dropped]');
      }
    }
  }

  private line(text: string) {
    const trimmed = text.replace(/\r$/, '');
    if (!trimmed) return;
    if (trimmed.startsWith('{')) {
      try {
        const msg = JSON.parse(trimmed) as unknown;
        if (msg && typeof msg === 'object' && !Array.isArray(msg)) {
          this.onMessage(msg as Record<string, unknown>);
          return;
        }
      } catch {
        // not a message
      }
    }
    this.onNoise(trimmed);
  }
}
