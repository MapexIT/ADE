import { describe, expect, it } from 'vitest';
import type { TimelineItem } from '@ade/session-core';
import { pendingApprovals, pendingApprovalsText } from '../src/renderer/src/lib/pending-approvals.ts';

const ask = (id: string, decided: boolean, toolKind: 'execute' | 'think' = 'execute'): Extract<TimelineItem, { kind: 'permission' }> => ({
  kind: 'permission',
  key: `permission:${id}`,
  requestId: id,
  title: `Run ${id}`,
  detail: null,
  toolKind,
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

  it('says the count in words, questions apart from approvals', () => {
    expect(pendingApprovalsText([ask('a', false)])).toBe('1 approval waiting for you');
    expect(pendingApprovalsText([ask('a', false), ask('b', false), ask('c', false)])).toBe('3 approvals waiting for you');
    expect(pendingApprovalsText([ask('q', false, 'think')])).toBe('1 question waiting for you');
    expect(pendingApprovalsText([ask('a', false), ask('q', false, 'think')])).toBe('1 approval and 1 question waiting for you');
    expect(pendingApprovalsText([ask('a', false), ask('b', false), ask('q', false, 'think'), ask('r', false, 'think')])).toBe('2 approvals and 2 questions waiting for you');
  });
});
