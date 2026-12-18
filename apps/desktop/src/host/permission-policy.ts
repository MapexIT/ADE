import type { PermissionDecision, PermissionProfile } from '@ade/contracts';
import type { PermissionRequestInfo } from '@ade/acp-client';
import { isPlanRequest } from '@ade/session-core';

export interface AutoAnswer {
  decision: PermissionDecision;
  decidedBy: string;
}

/**
 * Strategy that answers permission requests a profile settles without asking (AP-01). Returns null when the
 * user must decide. Every automatic answer is recorded with the profile as `decidedBy`.
 */
export interface PermissionPolicy {
  autoAnswer(profile: PermissionProfile, request: PermissionRequestInfo, context?: PolicyContext): AutoAnswer | null;
}

export interface PolicyContext {
  /** The request names a file outside the session's worktree (rule 3: never the user's checkout). */
  outsideWorktree?: boolean;
}

const WRITE_KINDS = new Set(['edit', 'delete', 'move', 'execute']);

/**
 * AP-01: in a Read-only session an "allow" rule counts only for requests that cannot change anything. Deny rules
 * always count. A request whose kind the agent does not name (an MCP tool) is left to the user.
 */
const READ_KINDS = new Set(['read', 'search', 'fetch', 'think']);
export const ruleMayAllow = (profile: PermissionProfile, kind: string | null): boolean => profile !== 'read-only' || (kind !== null && READ_KINDS.has(kind));

const pick = (request: PermissionRequestInfo, kinds: string[]) => request.options.find((o) => kinds.includes(o.kind));

export const profilePolicy: PermissionPolicy = {
  autoAnswer(profile, request, context = {}) {
    // AP-13: a plan review is always the user's to decide; approving one also picks the agent's next mode.
    if (isPlanRequest(request)) return null;
    switch (profile) {
      case 'read-only': {
        if (!request.kind || !WRITE_KINDS.has(request.kind)) return null;
        const reject = pick(request, ['reject_once', 'reject_always']);
        return reject
          ? { decision: { outcome: 'selected', optionId: reject.optionId }, decidedBy: 'profile:read-only' }
          : { decision: { outcome: 'cancelled' }, decidedBy: 'profile:read-only' };
      }
      case 'auto-edit': {
        // Auto-edit covers the worktree; an edit of a file anywhere else is the user's to decide.
        if (request.kind !== 'edit' || context.outsideWorktree) return null;
        const allow = pick(request, ['allow_once']);
        return allow ? { decision: { outcome: 'selected', optionId: allow.optionId }, decidedBy: 'profile:auto-edit' } : null;
      }
      case 'autonomous': {
        // Sandboxed sessions, or (CN-12) full access the user confirmed for an agent that offers it.
        const allow = pick(request, ['allow_once']);
        return allow ? { decision: { outcome: 'selected', optionId: allow.optionId }, decidedBy: 'profile:autonomous' } : null;
      }
      case 'ask':
        return null;
    }
  },
};
