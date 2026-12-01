import type { Session } from '@ade/contracts';
import { distinctNames } from '@ade/session-core';
import type { Repositories } from './repositories.ts';

/**
 * PL-11: the name a session shows everywhere (the user's own name, the work item, the first prompt or the branch,
 * numbered when two live sessions would share it), for notifications and other text the host writes.
 */
export function sessionName(repos: Pick<Repositories, 'sessions'>, session: Session): string {
  return distinctNames(repos.sessions.list(session.workspaceId)).get(session.id) ?? session.title;
}
