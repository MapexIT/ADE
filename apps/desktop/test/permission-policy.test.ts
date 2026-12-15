import { join, resolve } from 'node:path';
import type { PermissionRequestInfo } from '@ade/acp-client';
import { describe, expect, it } from 'vitest';
import { profilePolicy } from '../src/host/permission-policy.ts';
import { namesOutside } from '../src/host/session-service.ts';

const worktree = resolve('/ade-test/worktrees/demo');
const edit = (locations?: string[]): PermissionRequestInfo => ({
  requestId: 'r',
  toolCallId: 't',
  title: 'Edit',
  kind: 'edit',
  detail: null,
  ...(locations ? { locations } : {}),
  options: [
    { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
    { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
  ],
});

describe('AP-01 Auto-edit stays in the worktree', () => {
  it('allows an edit inside the worktree, or one that names no file', () => {
    for (const req of [edit([join(worktree, 'src', 'a.ts')]), edit(['src/a.ts']), edit([]), edit()]) {
      expect(profilePolicy.autoAnswer('auto-edit', req, { outsideWorktree: namesOutside(worktree, req.locations) })).toMatchObject({ decision: { optionId: 'allow' } });
    }
  });

  it("asks for an edit of a file outside the worktree, such as the user's checkout", () => {
    for (const where of [resolve('/ade-test/repo/src/a.ts'), join(worktree, '..', 'other', 'a.ts'), '../escape.txt']) {
      const req = edit([join(worktree, 'src', 'a.ts'), where]);
      expect(namesOutside(worktree, req.locations), where).toBe(true);
      expect(profilePolicy.autoAnswer('auto-edit', req, { outsideWorktree: true })).toBeNull();
    }
  });

  it('leaves the other profiles as they were', () => {
    expect(profilePolicy.autoAnswer('read-only', edit(), { outsideWorktree: true })).toMatchObject({ decision: { optionId: 'reject' } });
    expect(profilePolicy.autoAnswer('ask', edit(), { outsideWorktree: false })).toBeNull();
  });
});
