import type { TimelineItem } from '@ade/session-core';

/** WA-19: what the user sent in this session, newest first, as the CLIs' Up arrow recalls it. Repeats count once. Pure. */
export function sentPrompts(items: readonly TimelineItem[]): string[] {
  const out: string[] = [];
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!;
    if (item.kind !== 'user' || item.noteFrom) continue;
    const text = item.content
      .flatMap((b) => (b.type === 'text' ? [b.text] : []))
      .join('\n')
      .trim();
    if (text && !out.includes(text)) out.push(text);
  }
  return out;
}

/**
 * One step through the sent prompts. `at` is -1 while the box holds the user's own text. Up goes back, but only from an
 * empty box or a recalled prompt that was not edited, so a draft is never replaced. Null means the key is not ours. Pure.
 */
export function recall(prompts: readonly string[], at: number, text: string, key: 'ArrowUp' | 'ArrowDown'): { at: number; text: string } | null {
  const untouched = at >= 0 && prompts[at] === text;
  if (!untouched && text !== '') return null;
  const from = untouched ? at : -1;
  const next = key === 'ArrowUp' ? from + 1 : from - 1;
  if (next < -1 || next >= prompts.length) return null;
  return next === -1 ? { at: -1, text: '' } : { at: next, text: prompts[next]! };
}
