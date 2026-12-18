import type { PermissionOption } from '@ade/contracts';
import { grantsFullAccess, type TimelineItem } from '@ade/session-core';
import { agentLabel } from './format.ts';
import { useStore } from './store.ts';

/**
 * CN-12: asks before an answer that puts the agent in full access (a plan approved with "bypass permissions"), as New
 * session does. Runs `send` at once for any other answer; `send(true)` carries the confirmation to the host.
 */
export function confirmFullAccess(sessionId: string, item: Extract<TimelineItem, { kind: 'permission' }>, option: PermissionOption, send: (fullAccess: boolean) => void): void {
  const session = useStore.getState().sessions[sessionId];
  if (!session || session.permissionProfile === 'autonomous' || !grantsFullAccess({ kind: item.toolKind }, option)) return send(false);
  useStore.getState().ask({
    title: 'Give the agent full access?',
    body: `${agentLabel(session.agentId)} will act without asking you for the rest of this session.${session.sandboxState === 'sandboxed' ? '' : ' It does not run inside the sandbox, so it can change files anywhere on this computer.'}`,
    confirmLabel: 'Give full access',
    cancelLabel: 'Go back',
    danger: true,
    sessionId,
    onConfirm: () => send(true),
  });
}
