import { create } from 'zustand';
import { z } from 'zod';
import { AvailableCommand, AgentId } from '@ade/contracts';

/**
 * ST-04: the slash commands an agent advertised over ACP (`available_commands_update`), and what ADE remembers of them.
 *
 * The list here always comes from the agent and is never guessed (rule 6); ADE's own are added beside it, marked as
 * such (`session-tools.ts`, WA-19). A new session
 * has none until the agent sends them, so the last list each agent sent is kept, to offer in New session and in a
 * session's first moments. It is labelled as remembered, because the agent may offer different ones next time.
 */

/** A command as ranked for a query: where the query matched decides the order. */
export interface RankedCommand {
  command: AvailableCommand;
  /** 0: the name starts with the query; 1: the name contains it; 2: only the description does. */
  score: 0 | 1 | 2;
}

/** The query while the text is a bare `/word` being typed: no space yet. Null otherwise. */
export function slashQuery(text: string): string | null {
  const m = /^\/(\S*)$/.exec(text);
  return m ? (m[1] ?? '') : null;
}

/**
 * Commands matching a query, best first: name prefix, then name contains, then description contains. Within a group
 * the recently used come first, then the agent's own order. An empty query lists every command.
 */
export function rankCommands(commands: readonly AvailableCommand[], query: string, recent: readonly string[] = []): RankedCommand[] {
  const q = query.trim().replace(/^\//, '').toLowerCase();
  const recentAt = (name: string) => {
    const i = recent.indexOf(name);
    return i < 0 ? recent.length : i;
  };
  const ranked: (RankedCommand & { at: number })[] = [];
  commands.forEach((command, at) => {
    const name = command.name.toLowerCase();
    const score = !q || name.startsWith(q) ? 0 : name.includes(q) ? 1 : command.description.toLowerCase().includes(q) ? 2 : null;
    if (score !== null) ranked.push({ command, score, at });
  });
  ranked.sort((a, b) => a.score - b.score || recentAt(a.command.name) - recentAt(b.command.name) || a.at - b.at);
  return ranked.map(({ command, score }) => ({ command, score }));
}

/** The command the text starts with, and what follows it. Null when the text is not a known command. */
export function commandInText(text: string, commands: readonly AvailableCommand[]): { command: AvailableCommand; rest: string } | null {
  const m = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(text);
  if (!m) return null;
  const command = commands.find((c) => c.name === m[1]);
  return command ? { command, rest: (m[2] ?? '').trim() } : null;
}

/** The text a picked command leaves in the box: a space after it, ready for its input. */
export function commandText(command: AvailableCommand): string {
  return `/${command.name} `;
}

/**
 * The box's text after picking a command: the command first, then whatever was already written (it becomes the
 * command's input). A command already at the start is replaced, not stacked.
 */
export function withCommand(text: string, command: Pick<AvailableCommand, 'name'>): string {
  const rest = text.replace(/^\/\S*\s*/, '');
  return `/${command.name} ${rest}`;
}

/** Shown under the box while a command that takes input has none yet. */
export function inputHintText(text: string, commands: readonly AvailableCommand[]): string | null {
  const used = commandInText(text, commands);
  return used?.command.hint && !used.rest ? used.command.hint : null;
}

export const KNOWN_COMMANDS_KEY = 'ade.agent.commands';
const RECENT_LIMIT = 6;

const AgentEntry = z.object({ commands: z.array(AvailableCommand), at: z.number(), recent: z.array(z.string()).default([]) });
type AgentEntry = z.infer<typeof AgentEntry>;
export type KnownCommands = Partial<Record<AgentId, AgentEntry>>;

/** Reads what was kept, dropping any agent whose entry is unreadable. */
export function parseKnown(raw: string | null): KnownCommands {
  if (!raw) return {};
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== 'object') return {};
    const out: KnownCommands = {};
    for (const [id, entry] of Object.entries(value)) {
      const agent = AgentId.safeParse(id);
      const parsed = AgentEntry.safeParse(entry);
      if (agent.success && parsed.success) out[agent.data] = parsed.data;
    }
    return out;
  } catch {
    return {};
  }
}

/** The recent list after using a command: it moves to the front, at most six are kept. */
export function withRecent(recent: readonly string[], name: string): string[] {
  return [name, ...recent.filter((n) => n !== name)].slice(0, RECENT_LIMIT);
}

const sameCommands = (a: readonly AvailableCommand[], b: readonly AvailableCommand[]) =>
  a.length === b.length && a.every((c, i) => c.name === b[i]?.name && c.description === b[i]?.description && c.hint === b[i]?.hint);

const read = (): KnownCommands => {
  try {
    return parseKnown(localStorage.getItem(KNOWN_COMMANDS_KEY));
  } catch {
    return {};
  }
};

interface KnownCommandsStore {
  known: KnownCommands;
  /** Keeps the list an agent just advertised. An empty list is not kept: it usually means "not sent yet". */
  remember(agentId: AgentId, commands: readonly AvailableCommand[]): void;
  /** Notes that a command was used, so it is offered first next time. */
  used(agentId: AgentId, name: string): void;
}

export const useKnownCommands = create<KnownCommandsStore>((set, get) => {
  const save = (known: KnownCommands) => {
    try {
      localStorage.setItem(KNOWN_COMMANDS_KEY, JSON.stringify(known));
    } catch {
      // not kept; the list lasts until the app closes
    }
    set({ known });
  };
  return {
    known: read(),
    remember(agentId, commands) {
      const entry = get().known[agentId];
      if (!commands.length || (entry && sameCommands(entry.commands, commands))) return;
      save({ ...get().known, [agentId]: { commands: [...commands], at: Date.now(), recent: entry?.recent ?? [] } });
    },
    used(agentId, name) {
      const entry = get().known[agentId] ?? { commands: [], at: Date.now(), recent: [] };
      save({ ...get().known, [agentId]: { ...entry, recent: withRecent(entry.recent, name) } });
    },
  };
});

/** Where a list of commands came from, said in words next to it. */
export type CommandSource = 'session' | 'remembered' | 'none';

const NO_COMMANDS: AvailableCommand[] = [];
const NO_RECENT: string[] = [];

/** The commands to offer for an agent: the session's own list when it has one, otherwise the remembered list. */
export function useAgentCommands(agentId: AgentId | null | undefined, live?: readonly AvailableCommand[]): {
  commands: readonly AvailableCommand[];
  source: CommandSource;
  recent: readonly string[];
} {
  const entry = useKnownCommands((s) => (agentId ? s.known[agentId] : undefined));
  const recent = entry?.recent ?? NO_RECENT;
  if (live?.length) return { commands: live, source: 'session', recent };
  if (entry?.commands.length) return { commands: entry.commands, source: 'remembered', recent };
  return { commands: NO_COMMANDS, source: 'none', recent };
}
