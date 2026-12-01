import type { AgentId } from '@ade/contracts';

/** The agent every agent picker starts on when it is one of the choices. */
export const DEFAULT_AGENT: AgentId = 'claude-code';

/**
 * The default choice among `items`: Claude Code when it is offered, else the first real agent, else the first item
 * (the fake agent in development and tests). The caller filters first (ready, not at a usage limit, not the
 * session's own agent), so the default is always a choice the user could make.
 */
export function preferredAgent<T>(items: readonly T[], idOf: (item: T) => AgentId): T | undefined {
  return items.find((i) => idOf(i) === DEFAULT_AGENT) ?? items.find((i) => idOf(i) !== 'fake') ?? items[0];
}

/** `preferredAgent` for lists of `{ id }`, returning the id ('' when the list is empty, as the pickers expect). */
export function preferredAgentId(items: readonly { id: AgentId }[]): AgentId | '' {
  return preferredAgent(items, (a) => a.id)?.id ?? '';
}
