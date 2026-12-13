import { parseDestination } from './ssh.ts';

/**
 * HI-17: the host aliases in the user's `~/.ssh/config`, offered in the Add remote workspace dialog. Only `Host`
 * lines are read: never a key, an identity file or any other value. Patterns (`*`, `?`, `!negated`) are left out,
 * because they are not a host one can connect to by name, and so is any name `parseDestination` refuses (a space
 * or a shell character), so the dialog never offers a host it then turns down. `Include` files are not followed
 * (docs/DECISIONS.md).
 * Keywords are case-insensitive and may be followed by spaces or `=` (ssh_config(5)). Pure.
 */
export function parseSshConfigHosts(text: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^host(?:\s*=\s*|\s+)(.*)$/i.exec(line);
    if (!m) continue;
    for (const name of splitArgs(m[1]!.replace(/\s+#.*$/, ''))) {
      if (!name || /[*?!]/.test(name) || name.startsWith('-') || parseDestination(name) === null) continue;
      if (seen.has(name)) continue;
      seen.add(name);
      out.push(name);
    }
  }
  return out;
}

/** ssh_config(5) arguments are separated by spaces and may be in double quotes. */
function splitArgs(text: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|(\S+)/g;
  for (let m = re.exec(text); m; m = re.exec(text)) out.push(m[1] ?? m[2] ?? '');
  return out;
}
