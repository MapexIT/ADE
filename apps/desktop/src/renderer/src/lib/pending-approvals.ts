import type { TimelineItem } from '@ade/session-core';

export type ApprovalItem = Extract<TimelineItem, { kind: 'permission' }>;

/** AP-02: the permission requests nobody has answered yet, oldest first, as the agent asked them. */
export function pendingApprovals(items: readonly TimelineItem[]): ApprovalItem[] {
  return items.filter((i): i is ApprovalItem => i.kind === 'permission' && i.decision === null);
}

const counted = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n.toLocaleString('en-GB')} ${many}`);

/**
 * The pinned bar's words: the count, said in full, so it never relies on the badge alone. A request of the `think`
 * kind is the agent's question, so it is counted as a question, not an approval.
 */
export function pendingApprovalsText(items: readonly ApprovalItem[]): string {
  const questions = items.filter((i) => i.toolKind === 'think').length;
  const approvals = items.length - questions;
  const parts = [approvals ? counted(approvals, 'approval', 'approvals') : null, questions ? counted(questions, 'question', 'questions') : null].filter(Boolean);
  return `${parts.length ? parts.join(' and ') : counted(0, 'approval', 'approvals')} waiting for you`;
}
