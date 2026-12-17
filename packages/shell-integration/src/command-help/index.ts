import type { Catalogue, CommandSpec, OptionSpec } from './catalogue.ts';

/** SM-24: reads a command line while it is typed. Pure. */
export { catalogueFor, parseCatalogue, type Catalogue, type CommandSpec, type OptionSpec } from './catalogue.ts';

interface Word {
  text: string;
  /** A space follows, so the word is finished. */
  done: boolean;
}

/** The words of the command being typed: after the last pipe, `;`, `&&` or `||` that is not inside quotes. */
export function wordsOf(line: string): Word[] {
  let words: Word[] = [];
  let text: string | null = null;
  let quote = '';
  const end = () => {
    if (text !== null) words.push({ text, done: true });
    text = null;
  };
  for (const c of line) {
    if (quote) {
      if (c === quote) quote = '';
      text = (text ?? '') + c;
    } else if (c === '"' || c === "'") {
      quote = c;
      text = (text ?? '') + c;
    } else if (/\s/.test(c)) end();
    else if (c === '|' || c === ';' || (c === '&' && text !== null ? text.endsWith('&') : c === '&' && words.at(-1)?.text === '&')) {
      words = [];
      text = null;
    } else text = (text ?? '') + c;
  }
  if (text !== null) words.push({ text, done: false });
  // PowerShell's call operator, variables set for one command, and programs that run another.
  while (words.length && (words[0]!.text === '&' || /^\w+=/.test(words[0]!.text) || (/^(?:sudo|time|nohup|exec)$/.test(words[0]!.text) && words.length > 1 && !words[1]!.text.startsWith('-')))) words = words.slice(1);
  return words;
}

const bare = (word: string) =>
  word
    .replace(/^["']|["']$/g, '')
    .split(/[\\/]/)
    .at(-1)!
    .replace(/\.(?:exe|cmd|bat|ps1)$/i, '')
    .toLowerCase();

const takesValue = (o: OptionSpec) => o.args.startsWith('<');

export interface Part {
  text: string;
  meaning: string;
  kind: 'command' | 'option' | 'value';
}

interface Reading {
  /** The command, then the subcommands that were typed. */
  path: CommandSpec[];
  parts: Part[];
  /** The option whose value comes next. */
  waiting: OptionSpec | null;
  /** The word being typed, '' right after a space. */
  current: string;
}

/** Options of a command count for its subcommands too (`git -C`, `docker compose -f`), the nearest first. */
const optionsOf = (path: readonly CommandSpec[]) => [...path].reverse().flatMap((c) => c.options);

function findOption(path: readonly CommandSpec[], word: string): OptionSpec | null {
  const all = optionsOf(path);
  return all.find((o) => o.names.includes(word)) ?? all.find((o) => o.names.some((n) => n.length > 2 && n.toLowerCase() === word.toLowerCase())) ?? null;
}

function read(line: string, catalogue: Catalogue): Reading | null {
  const words = wordsOf(line);
  const first = words[0];
  const spec = first && catalogue.get(bare(first.text));
  if (!first || !spec) return null;
  const out: Reading = { path: [spec], parts: [{ text: first.text, meaning: spec.text, kind: 'command' }], waiting: null, current: words.at(-1)!.done ? '' : words.at(-1)!.text };
  let values = 0;
  for (const { text } of words.slice(1)) {
    if (out.waiting) {
      out.parts.push({ text, meaning: out.waiting.args.replace(/[<>[\]]/g, ''), kind: 'value' });
      out.waiting = null;
      continue;
    }
    if (/^[-+]/.test(text)) {
      const eq = text.indexOf('=');
      const option = findOption(out.path, text) ?? (eq > 0 ? findOption(out.path, text.slice(0, eq)) : null);
      if (option) {
        out.parts.push({ text, meaning: option.text, kind: 'option' });
        if (takesValue(option) && !(eq > 0 && !option.names.includes(text))) out.waiting = option;
        continue;
      }
      // Several letters behind one dash: -xzf is -x -z -f.
      const letters = /^-[A-Za-z]{2,}$/.test(text) ? [...text.slice(1)].map((c) => findOption(out.path, `-${c}`)) : [];
      if (letters.length && letters.every((o) => o !== null)) {
        out.parts.push(...letters.map((o, i) => ({ text: `-${text[i + 1]}`, meaning: o.text, kind: 'option' as const })));
        const last = letters.at(-1)!;
        if (takesValue(last)) out.waiting = last;
      } else out.parts.push({ text, meaning: '', kind: 'option' });
      continue;
    }
    const sub = values === 0 ? out.path.at(-1)!.subcommands.find((s) => s.names.includes(text)) : undefined;
    if (sub) {
      out.path.push(sub);
      out.parts.push({ text, meaning: sub.text, kind: 'command' });
      continue;
    }
    const names = out.path.at(-1)!.args.match(/[<[][^\]>]*[\]>]/g) ?? [];
    const name = names[values] ?? (names.at(-1)?.includes('…') ? names.at(-1) : undefined);
    values++;
    out.parts.push({ text, meaning: name?.replace(/[<>[\]…]/g, '') ?? '', kind: 'value' });
  }
  return out;
}

export interface Suggestion {
  /** What the word becomes. */
  text: string;
  meaning: string;
  kind: 'command' | 'option';
  /** How much of the typed word it replaces. */
  typed: string;
  /** More names, shown beside it. */
  also: string[];
}

const MOST = 50;

/** What the word being typed could become. Nothing for a finished word, a value or a file name: the shell knows those. */
export function suggestions(line: string, catalogue: Catalogue): Suggestion[] {
  const words = wordsOf(line);
  if (!words.length) return [];
  const typing = words.at(-1)!.done ? '' : words.at(-1)!.text;
  if (words.length === 1 && typing) {
    if (/[\\/"'$.]/.test(typing)) return [];
    const low = typing.toLowerCase();
    const found = [...catalogue].flatMap(([key, spec]) => {
      const name = spec.names.find((n) => n.toLowerCase() === key)!;
      return key.startsWith(low) && name !== typing ? [{ text: name, meaning: spec.text, kind: 'command' as const, typed: typing, also: [] }] : [];
    });
    return found.sort((a, b) => a.text.length - b.text.length || a.text.localeCompare(b.text)).slice(0, MOST);
  }
  const before = typing ? line.slice(0, -typing.length) : line;
  const now = read(before, catalogue);
  if (!now || now.waiting) return [];
  const here = now.path.at(-1)!;
  if (/^[-+]/.test(typing)) {
    const low = typing.toLowerCase();
    const used = new Set(now.parts.map((p) => p.text));
    return optionsOf(now.path)
      .filter((o) => !o.names.some((n) => used.has(n)))
      .flatMap((o) => {
        const fits = o.names.filter((n) => n.startsWith(typing));
        const name = fits.find((n) => n.length > 2) ?? fits[0] ?? o.names.find((n) => n.length > 2 && n.toLowerCase().startsWith(low));
        return name && name !== typing ? [{ text: name, meaning: o.text, kind: 'option' as const, typed: typing, also: o.names.filter((n) => n !== name) }] : [];
      })
      .slice(0, MOST);
  }
  // A subcommand can only follow its command (and options); after a value there is none.
  if (now.parts.some((p, i) => p.kind === 'value' && now.parts[i - 1]?.kind !== 'option')) return [];
  // Right after a space only where something has to follow: `ls ` is complete as it is.
  if (!typing && !(here.subcommands.length && (here.args.startsWith('<') || !here.args))) return [];
  return here.subcommands
    .flatMap((s) => {
      const name = s.names.find((n) => n.startsWith(typing));
      return name && !s.names.includes(typing) ? [{ text: name, meaning: s.text, kind: 'command' as const, typed: typing, also: s.names.filter((n) => n !== name) }] : [];
    })
    .slice(0, MOST);
}

/** What to type to add `text` to the line: the rest of it when its first letters are there already. */
export function toAdd(line: string, text: string): string {
  const words = wordsOf(line);
  const last = words.at(-1);
  if (!last || last.done) return text;
  return words.length > 1 && text.startsWith(last.text) ? text.slice(last.text.length) : ` ${text}`;
}

export interface CommandHelp {
  /** `git commit`. */
  title: string;
  text: string;
  usage: string;
  /** More names of the command, such as PowerShell's short ones. */
  also: string[];
  /** What each word typed so far means. */
  parts: Part[];
  options: OptionSpec[];
  subcommands: CommandSpec[];
}

/** How the typed command works, once its name is complete. Null while it is not, or when ADE does not know it. */
export function helpFor(line: string, catalogue: Catalogue): CommandHelp | null {
  const now = read(line, catalogue);
  if (!now) return null;
  const here = now.path.at(-1)!;
  const title = now.path.map((c) => c.names[0]).join(' ');
  return {
    title,
    text: here.text,
    usage: [title, here.options.length ? '[options]' : '', here.args].filter(Boolean).join(' '),
    also: here.names.slice(1),
    // A subcommand that is still being typed means nothing yet.
    parts: now.current && now.parts.at(-1)!.kind === 'value' && here.subcommands.some((s) => s.names.some((n) => n.startsWith(now.current))) ? now.parts.slice(0, -1) : now.parts,
    options: here.options,
    subcommands: here.subcommands,
  };
}
