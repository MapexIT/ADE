import type { PromptBlock } from '@ade/contracts';

/**
 * SR-03: a queued message after its text was edited. The first text block takes the new text (trimmed) and every
 * other block (attachments, further text) is kept in place; a message without text gets the text in front. Blank
 * text gives null: the message is not saved empty (Remove takes it away). Pure.
 */
export function editedQueuedContent(content: readonly PromptBlock[], text: string): PromptBlock[] | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const at = content.findIndex((b) => b.type === 'text');
  if (at === -1) return [{ type: 'text', text: trimmed }, ...content];
  return content.map((b, i) => (i === at ? { type: 'text', text: trimmed } : b));
}
