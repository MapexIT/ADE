import type { TimelineItem } from '@ade/session-core';

/**
 * WA-01: how far the newest timeline item has grown. The timeline follows the newest item while it is scrolled to
 * the end; a reply, a thought, a command's output or a tool call's content growing in place must keep it there, not
 * only a new item. Pure, so it is unit-tested.
 */
export function tailGrowth(item: TimelineItem | undefined): number {
  if (!item) return 0;
  switch (item.kind) {
    case 'agent-message':
    case 'agent-thought':
      return item.text.length;
    case 'command':
      return item.output.length + (item.running ? 0 : 1);
    case 'tool-call':
      return item.content.reduce((n, c) => n + 1 + (c.type === 'text' ? c.text.length : c.type === 'diff' ? c.newText.length + (c.oldText?.length ?? 0) : 0), item.locations.length);
    case 'reasoning':
      return item.steps.reduce((n, s) => n + 2 + (s.status === 'running' ? 0 : 1) + (s.detail?.length ?? 0), item.outcome ? 1 : 0);
    default:
      return 0;
  }
}
