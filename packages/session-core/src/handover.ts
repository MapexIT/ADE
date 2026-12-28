import type { AgentId, SessionEvent } from '@ade/contracts';

/** SM-23: moving a conversation between a session in ADE and the agent's own CLI in a terminal. Pure. */

/** How each CLI is told which conversation to open. `-s` is a sandbox in some of them, so each has only its own. */
const OPENS: Record<AgentId, string> = { 'claude-code': '--resume|-r', gemini: '--resume|-r', codex: 'resume', opencode: '--session|-s', fake: '--resume' };

/** The conversation a CLI was told to open: `claude --resume <id>`, `codex resume <id>`, `opencode --session <id>`. */
export function resumedConversation(command: string, agentId: AgentId): string | null {
  return new RegExp(`(?:^|\\s)(?:${OPENS[agentId]})[=\\s]+["']?(\\w[\\w-]{5,199})["']?(?=\\s|$)`).exec(command)?.[1] ?? null;
}

export interface ListedConversation {
  sessionId: string;
  title: string | null;
  updatedAt: string | null;
}

/**
 * Which of a folder's conversations the CLI in a terminal was holding: the one it was told to open when that one moved
 * on, else the one that moved on last while the CLI ran, else the one it was told to open, else the newest.
 */
export function heldConversation(listed: readonly ListedConversation[], command: string, agentId: AgentId, startedAt: number | null): ListedConversation | null {
  const when = (c: ListedConversation) => (c.updatedAt ? Date.parse(c.updatedAt) || 0 : 0);
  const newest = [...listed].sort((a, b) => when(b) - when(a));
  const asked = resumedConversation(command, agentId);
  // Two seconds of slack: some agents store whole seconds.
  const moved = startedAt === null ? [] : newest.filter((c) => when(c) >= startedAt - 2000);
  return moved.find((c) => c.sessionId === asked) ?? moved[0] ?? newest.find((c) => c.sessionId === asked) ?? newest[0] ?? null;
}

type Said = Pick<Extract<SessionEvent, { type: 'user.message' }>, 'type' | 'content'>;
const flat = (text: string) => text.replace(/\s+/g, ' ').trim();
const wordsOf = (e: Said) => flat(e.content.map((c) => (c.type === 'text' ? c.text : '')).join(' '));

/**
 * What a replayed conversation holds that the session does not have yet: everything from the first user message after
 * the last one the session knows. A message sent twice is matched by how often it was sent. Null when the last known
 * message is not in the replay (the agent compacted it away), so nothing is shown twice.
 */
export function sinceLastKnown<T extends { type: string }>(replayed: readonly T[], known: readonly Said[]): T[] | null {
  const said = (e: T) => (e.type === 'user.message' ? wordsOf(e as unknown as Said) : null);
  const last = known.at(-1);
  if (!last) return [...replayed];
  const text = wordsOf(last);
  // The agent may add to a message (an attached file) or ADE may have (standing notes).
  const same = (a: string, b: string) => a === b || (Math.min(a.length, b.length) >= 12 && (a.includes(b) || b.includes(a)));
  let times = known.filter((k) => same(wordsOf(k), text)).length;
  let at = -1;
  for (const [i, e] of replayed.entries()) {
    const words = said(e);
    if (words === null || !same(words, text)) continue;
    at = i;
    if (--times === 0) break;
  }
  if (at === -1) return null;
  const next = replayed.findIndex((e, i) => i > at && e.type === 'user.message');
  return next === -1 ? [] : replayed.slice(next);
}
