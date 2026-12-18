import { COMMON } from './common.ts';
import { POWERSHELL, UNIX } from './shells.ts';

/**
 * SM-24: what ADE knows about commands. Written as plain text so it is easy to read and add to:
 *
 *   name <needed> [optional] | What it does        a command, at the left edge
 *     -s --long <value> | What it does             an option, two spaces further in than its command
 *     > name,alias <needed> | What it does         a subcommand, with its own options below it
 *   =other names                                   more names for the command above
 *
 * Pure: no shell and no file is touched.
 */

export interface OptionSpec {
  names: string[];
  args: string;
  text: string;
}
export interface CommandSpec {
  /** The first is the usual one. */
  names: string[];
  args: string;
  text: string;
  options: OptionSpec[];
  subcommands: CommandSpec[];
}
/** Commands by each of their names, in lower case. */
export type Catalogue = ReadonlyMap<string, CommandSpec>;

/** Splits `name,alias <arg> | text`. Options list their names with spaces, commands with commas. */
function head(line: string): { names: string[]; args: string; text: string } {
  const bar = line.indexOf(' | ');
  const left = (bar === -1 ? line : line.slice(0, bar)).trim();
  const text = bar === -1 ? '' : line.slice(bar + 3).trim();
  const option = /^[-+]/.test(left);
  const names: string[] = [];
  let rest = left;
  for (let m = /^(\S+)\s*/.exec(rest); m && !/^[<[]/.test(m[1]!) && (names.length === 0 || (option && /^[-+]/.test(m[1]!))); m = /^(\S+)\s*/.exec(rest)) {
    names.push(...(option ? [m[1]!] : m[1]!.split(',')));
    rest = rest.slice(m[0].length);
  }
  return { names, args: rest.trim(), text };
}

export function parseCatalogue(source: string): Map<string, CommandSpec> {
  const found = new Map<string, CommandSpec>();
  /** The command at each depth; its options are one step further in. */
  const at: CommandSpec[] = [];
  for (const raw of source.split('\n')) {
    if (!raw.trim()) continue;
    const depth = (raw.length - raw.trimStart().length) / 2;
    const line = raw.trim();
    if (depth === 0 && line.startsWith('=')) {
      for (const name of line.slice(1).split(/\s+/)) {
        at[0]!.names.push(name);
        found.set(name.toLowerCase(), at[0]!);
      }
      continue;
    }
    const sub = line.startsWith('> ');
    const parts = head(sub ? line.slice(2) : line);
    if (depth === 0 || sub) {
      const spec: CommandSpec = { ...parts, options: [], subcommands: [] };
      if (depth === 0) for (const name of spec.names) found.set(name.toLowerCase(), spec);
      else at[depth - 1]!.subcommands.push(spec);
      at.length = depth;
      at[depth] = spec;
    } else {
      at[depth - 1]!.options.push(parts);
    }
  }
  return found;
}

const made = new Map<'powershell' | 'unix', Catalogue>();

/** The commands of a shell (`ShellKind`). Where a shell has its own command of a name (PowerShell's `ls`), that one counts. */
export function catalogueFor(shell: string): Catalogue {
  const key = shell === 'powershell' || shell === 'pwsh' ? 'powershell' : 'unix';
  const known = made.get(key);
  if (known) return known;
  const all = new Map([...parseCatalogue(COMMON), ...parseCatalogue(key === 'powershell' ? POWERSHELL : UNIX)]);
  made.set(key, all);
  return all;
}
