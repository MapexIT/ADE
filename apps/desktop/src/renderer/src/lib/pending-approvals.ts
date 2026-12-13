import type { TimelineItem } from '@ade/session-core';

export type ApprovalItem = Extract<TimelineItem, { kind: 'permission' }>;

/** AP-02: the permission requests nobody has answered yet, oldest first, as the agent asked them. */
export function pendingApprovals(items: readonly TimelineItem[]): ApprovalItem[] {
  return items.filter((i): i is ApprovalItem => i.kind === 'permission' && i.decision === null);
}

/** The pinned bar's words: the count, said in full, so it never relies on the badge alone. */
export function pendingApprovalsText(count: number): string {
  return count === 1 ? '1 approval waiting for you' : `${count.toLocaleString('en-GB')} approvals waiting for you`;
}
