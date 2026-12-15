import type { Session } from '@ade/contracts';
import { runInTerminal } from './guards.ts';
import { attempt } from './store.ts';
import { scrollback, subscribeData, useTerminals } from './terminals.ts';

/** WA-19: the command in a message that starts with `!`, as in the CLIs. Null for anything else. Pure. */
export function shellCommand(text: string): string | null {
  const m = /^!\s*(\S[\s\S]*)$/.exec(text.trim());
  return m ? m[1]!.trim() : null;
}

/** A new shell drops what is typed before its first prompt, so the command waits for its first output. */
function ready(id: string, timeoutMs = 4000): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      stop();
      setTimeout(resolve, 250);
    };
    const timer = setTimeout(done, timeoutMs);
    const stop = subscribeData(id, done);
    if (scrollback(id)) done();
  });
}

/**
 * Runs a command in the session's own smart terminal: an idle one it already has, or a new one. The agent does not see
 * it. Destructive commands and pastes ask first, as everywhere (SM-14).
 */
export async function runInSession(session: Pick<Session, 'id' | 'worktreePath'>, command: string): Promise<boolean> {
  if (!session.worktreePath) return false;
  const { terminals, blocks, create, setActive } = useTerminals.getState();
  const idle = Object.values(terminals).find((t) => t.kind === 'smart' && t.sessionId === session.id && !t.exited && !(blocks[t.id] ?? []).some((b) => b.endedAt === null));
  if (idle) {
    setActive(idle.id);
    runInTerminal(idle.id, command);
    return true;
  }
  const made = await attempt(() => create({ kind: 'smart', cwd: session.worktreePath!, sessionId: session.id }));
  if (!made) return false;
  await ready(made.id);
  runInTerminal(made.id, command);
  return true;
}
