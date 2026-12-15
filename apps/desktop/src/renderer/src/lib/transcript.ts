import type { TimelineItem } from '@ade/session-core';
import { promptPreview } from './format.ts';

/** A fence longer than any run of backticks in the text, so the text cannot end it early. */
function fenced(text: string): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = '`'.repeat(longest + 1);
  return `${fence}\n${text}\n${fence}`;
}

/**
 * WA-19: the conversation as Markdown, like a CLI's export: what was asked, what the agent said, and one line for each
 * tool call and command. Thoughts and command output are left out: the reader wants the conversation. Pure.
 */
export function transcriptMarkdown(title: string, agent: string, items: readonly TimelineItem[]): string {
  const parts = [`# ${title}`];
  for (const item of items) {
    if (item.kind === 'turn') parts.push(`## Turn ${item.index + 1}`);
    else if (item.kind === 'user') parts.push('**You**', item.content.map((b) => (b.type === 'text' ? b.text : promptPreview([b]))).join('\n\n'));
    else if (item.kind === 'agent-message' && item.text.trim()) parts.push(`**${agent}**`, item.text.trim());
    else if (item.kind === 'tool-call') parts.push(`- ${item.title} (${item.status})`);
    else if (item.kind === 'command') parts.push(fenced(`$ ${item.command}`));
  }
  return `${parts.join('\n\n')}\n`;
}

/** The newest reply with words in it, or null. */
export function lastAnswer(items: readonly TimelineItem[]): string | null {
  const last = items.findLast((i) => i.kind === 'agent-message' && i.text.trim() !== '');
  return last?.kind === 'agent-message' ? last.text.trim() : null;
}
