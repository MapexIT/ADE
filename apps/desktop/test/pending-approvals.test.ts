import { describe, expect, it } from 'vitest';
import type { TimelineItem } from '@ade/session-core';
import { pendingApprovals, pendingApprovalsText } from '../src/renderer/src/lib/pending-approvals.ts';

const ask = (id: string, decided: boolean): TimelineItem => ({
  kind: 'permission',
  key: `permission:${id}`,
  requestId: id,
  title: `Run ${id}`,
  detail: null,
  toolKind: 'execute',
  options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }],
  decision: decided ? { outcome: 'selected', optionId: 'allow' } : null,
  decidedBy: decided ? 'user' : null,
  note: null,
});

describe('AP-02: pinned approvals waiting for an answer', () => {
  it('keeps only undecided permission requests, oldest first', () => {
    const items: TimelineItem[] = [ask('a', false), { kind: 'turn', key: 't', index: 0, stopReason: null } as TimelineItem, ask('b', true), ask('c', false)];
    expect(pendingApprovals(items).map((i) => i.requestId)).toEqual(['a', 'c']);
  });

  it('is empty when every request was answered', () => {
    expect(pendingApprovals([ask('a', true)])).toEqual([]);
  });

  it('says the count in words', () => {
    expect(pendingApprovalsText(1)).toBe('1 approval waiting for you');
    expect(pendingApprovalsText(3)).toBe('3 approvals waiting for you');
  });
});
