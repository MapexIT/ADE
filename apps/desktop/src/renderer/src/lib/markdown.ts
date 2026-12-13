/**
 * WA-18: a small, safe Markdown parser for agent replies. It turns text into a tree that React renders as elements, so
 * no HTML from an agent is ever injected. It covers what coding agents write: headings, paragraphs, bulleted, numbered
 * and task lists (nested by indent), fenced code, block quotes, tables, rules, and inline code, bold, italic,
 * strikethrough and links. Anything else stays as plain text. Pure, so it is unit-tested.
 */

export type Inline =
  | { type: 'text'; text: string }
  | { type: 'code'; text: string }
  | { type: 'strong'; children: Inline[] }
  | { type: 'em'; children: Inline[] }
  | { type: 'del'; children: Inline[] }
  | { type: 'link'; href: string; children: Inline[] }
  | { type: 'break' };

export interface ListItem {
  /** `true` or `false` for a task list item (`- [x]`), otherwise null. */
  checked: boolean | null;
  blocks: Block[];
}

export type Align = 'left' | 'center' | 'right' | null;

export type Block =
  | { type: 'heading'; level: number; children: Inline[] }
  | { type: 'paragraph'; children: Inline[] }
  | { type: 'code'; lang: string; text: string }
  | { type: 'quote'; blocks: Block[] }
  | { type: 'list'; ordered: boolean; start: number; items: ListItem[] }
  | { type: 'table'; align: Align[]; head: Inline[][]; rows: Inline[][][] }
  | { type: 'rule' };

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)/;
const HEADING = /^ {0,3}(#{1,6})(?:\s+(.*?))?\s*#*\s*$/;
const RULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const QUOTE = /^ {0,3}>\s?/;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

const indentOf = (line: string): number => {
  let n = 0;
  for (const ch of line) {
    if (ch === ' ') n++;
    else if (ch === '\t') n += 4;
    else break;
  }
  return n;
};

/** Removes up to `n` columns of leading indent. */
const dedent = (line: string, n: number): string => {
  let i = 0;
  let cols = 0;
  while (i < line.length && cols < n && (line[i] === ' ' || line[i] === '\t')) {
    cols += line[i] === '\t' ? 4 : 1;
    i++;
  }
  return line.slice(i);
};

const splitRow = (line: string): string[] => {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells: string[] = [];
  let cur = '';
  let inCode = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (ch === '\\' && s[i + 1] === '|') {
      cur += '|';
      i++;
    } else if (ch === '`') {
      inCode = !inCode;
      cur += ch;
    } else if (ch === '|' && !inCode) {
      cells.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  cells.push(cur.trim());
  return cells;
};

const startsBlock = (line: string): boolean => FENCE.test(line) || HEADING.test(line) || RULE.test(line) || QUOTE.test(line) || ITEM.test(line);

/**
 * Only web links are kept as links, because they are all the main process opens (`main.openExternal`); anything else
 * (mailto:, javascript:, file:, relative) stays as text.
 */
export function safeHref(href: string): string | null {
  const h = href.trim();
  return /^https?:\/\//i.test(h) ? h : null;
}

/**
 * How deep quotes, lists and emphasis nest before the rest is kept as plain text. Agents never nest this deep; a reply
 * that does (`> > > …` thousands of times) would otherwise overflow the stack and take the timeline down.
 */
export const MAX_NESTING = 24;

export function parseInline(text: string, depth = 0): Inline[] {
  if (depth >= MAX_NESTING) return text ? [{ type: 'text', text }] : [];
  const out: Inline[] = [];
  // The first position from which each emphasis mark is known to have no closer: a later opener of the same mark
  // cannot find one either, so long lines of unmatched `*` stay linear instead of quadratic.
  const noClose = new Map<string, number>();
  let buf = '';
  const flush = () => {
    if (buf) out.push({ type: 'text', text: buf });
    buf = '';
  };
  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    const rest = text.slice(i);
    if (ch === '\\' && i + 1 < text.length && /[\\`*_~[\]()#|>!-]/.test(text[i + 1]!)) {
      buf += text[i + 1];
      i += 2;
      continue;
    }
    if (ch === '`') {
      const run = /^`+/.exec(rest)![0];
      const end = text.indexOf(run, i + run.length);
      if (end > 0) {
        flush();
        out.push({ type: 'code', text: text.slice(i + run.length, end).replace(/^ (.*) $/, '$1') });
        i = end + run.length;
        continue;
      }
      buf += run;
      i += run.length;
      continue;
    }
    if (ch === '[') {
      const m = /^\[((?:[^\][]|\[[^\]]*\])*)\]\(\s*<?([^\s<>()]+(?:\([^\s()]*\))?[^\s<>()]*)>?(?:\s+"[^"]*")?\s*\)/.exec(rest);
      if (m) {
        const href = safeHref(m[2]!);
        flush();
        if (href) out.push({ type: 'link', href, children: parseInline(m[1]!, depth + 1) });
        else out.push(...parseInline(m[1]!, depth + 1));
        i += m[0].length;
        continue;
      }
    }
    if (ch === '<') {
      const m = /^<(https?:\/\/[^\s<>]+)>/i.exec(rest);
      if (m) {
        flush();
        out.push({ type: 'link', href: m[1]!, children: [{ type: 'text', text: m[1]! }] });
        i += m[0].length;
        continue;
      }
    }
    if (ch === 'h' && (i === 0 || /[\s(]/.test(text[i - 1]!))) {
      const m = /^https?:\/\/[^\s<>]*[^\s<>.,;:!?'")\]]/.exec(rest);
      if (m) {
        flush();
        out.push({ type: 'link', href: m[0], children: [{ type: 'text', text: m[0] }] });
        i += m[0].length;
        continue;
      }
    }
    if (ch === '*' || ch === '_' || ch === '~') {
      const run = /^(\*+|_+|~+)/.exec(rest)![0];
      const mark = run.slice(0, Math.min(run.length, ch === '~' ? 2 : 3));
      // `_` inside a word (snake_case) is not emphasis.
      const wordBefore = i > 0 && /\w/.test(text[i - 1]!);
      if (!(ch === '_' && wordBefore) && !(ch === '~' && mark.length < 2) && i + mark.length < text.length && !/\s/.test(text[i + mark.length]!)) {
        const from = i + mark.length;
        const known = noClose.get(mark);
        const close = known !== undefined && from >= known ? -1 : findClose(text, from, mark);
        if (close < 0 && (known === undefined || from < known)) noClose.set(mark, from);
        if (close > 0) {
          const inner = parseInline(text.slice(from, close), depth + 1);
          flush();
          if (ch === '~') out.push({ type: 'del', children: inner });
          else if (mark.length === 3) out.push({ type: 'strong', children: [{ type: 'em', children: inner }] });
          else if (mark.length === 2) out.push({ type: 'strong', children: inner });
          else out.push({ type: 'em', children: inner });
          i = close + mark.length;
          continue;
        }
      }
      buf += run;
      i += run.length;
      continue;
    }
    buf += ch;
    i++;
  }
  flush();
  return out;
}

/** The index of the closing `mark`, skipping code spans; it must follow a non-space and, for `_`, end a word. */
function findClose(text: string, from: number, mark: string): number {
  for (let j = from; j < text.length; j++) {
    if (text[j] === '\\') {
      j++;
      continue;
    }
    if (text[j] === '`') {
      const run = /^`+/.exec(text.slice(j))![0];
      const end = text.indexOf(run, j + run.length);
      if (end > 0) j = end + run.length - 1;
      continue;
    }
    if (text.startsWith(mark, j) && j > from && !/\s/.test(text[j - 1]!)) {
      const after = text[j + mark.length];
      if (mark[0] === '_' && after !== undefined && /\w/.test(after)) continue;
      // `**a**b` closes at the first run of the exact length.
      if (text[j + mark.length] === mark[0] && mark[0] !== '~') {
        const run = /^(\*+|_+)/.exec(text.slice(j))![0];
        if (run.length > mark.length && mark.length < 3) {
          j += run.length - mark.length - 1;
          continue;
        }
      }
      return j;
    }
  }
  return -1;
}

/** Paragraph lines: a line ending in two spaces or a backslash is a hard break; other line ends become spaces. */
function paragraph(lines: string[]): Inline[] {
  const out: Inline[] = [];
  lines.forEach((raw, k) => {
    const hard = / {2,}$/.test(raw) || /\\$/.test(raw);
    const line = raw.trim().replace(/\\$/, '');
    out.push(...parseInline(line));
    if (k < lines.length - 1) out.push(hard ? { type: 'break' } : { type: 'text', text: ' ' });
  });
  return out;
}

export function parseMarkdown(source: string): Block[] {
  return parseBlocks(source.replace(/\r\n?/g, '\n').split('\n'), 0);
}

function parseBlocks(lines: string[], depth: number): Block[] {
  // Too deep: the rest is one plain paragraph, its markers left as typed.
  if (depth >= MAX_NESTING) return lines.some((l) => l.trim()) ? [{ type: 'paragraph', children: [{ type: 'text', text: lines.filter((l) => l.trim()).join('\n') }] }] : [];
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i++;
      continue;
    }
    const fence = FENCE.exec(line);
    if (fence) {
      const marker = fence[1]!;
      const indent = indentOf(line);
      const code: string[] = [];
      i++;
      // An unclosed fence (a reply still streaming) runs to the end.
      while (i < lines.length && !new RegExp(`^ {0,3}${marker[0] === '`' ? '`' : '~'}{${marker.length},}\\s*$`).test(lines[i]!)) code.push(dedent(lines[i++]!, indent));
      i++;
      blocks.push({ type: 'code', lang: fence[2] ?? '', text: code.join('\n') });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      blocks.push({ type: 'heading', level: heading[1]!.length, children: parseInline(heading[2] ?? '') });
      i++;
      continue;
    }
    if (RULE.test(line)) {
      blocks.push({ type: 'rule' });
      i++;
      continue;
    }
    if (QUOTE.test(line)) {
      const inner: string[] = [];
      while (i < lines.length && lines[i]!.trim() && (QUOTE.test(lines[i]!) || !startsBlock(lines[i]!))) inner.push(lines[i++]!.replace(QUOTE, ''));
      blocks.push({ type: 'quote', blocks: parseBlocks(inner, depth + 1) });
      continue;
    }
    const item = ITEM.exec(line);
    if (item) {
      const [list, next] = parseList(lines, i, depth);
      blocks.push(list);
      i = next;
      continue;
    }
    if (line.includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]!) && lines[i + 1]!.includes('-')) {
      const head = splitRow(line);
      const align: Align[] = splitRow(lines[i + 1]!).map((c) => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : c.startsWith(':') ? 'left' : null));
      i += 2;
      const rows: Inline[][][] = [];
      while (i < lines.length && lines[i]!.trim() && lines[i]!.includes('|')) {
        const cells = splitRow(lines[i++]!);
        rows.push(head.map((_, c) => parseInline(cells[c] ?? '')));
      }
      blocks.push({ type: 'table', align: head.map((_, c) => align[c] ?? null), head: head.map(parseInline), rows });
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i]!.trim() && (para.length === 0 || !startsBlock(lines[i]!))) {
      // A `===` or `---` line under text makes it a heading.
      if (para.length > 0 && /^ {0,3}(=+|-+)\s*$/.test(lines[i]!)) break;
      para.push(lines[i++]!);
    }
    if (i < lines.length && para.length > 0 && /^ {0,3}(=+|-+)\s*$/.test(lines[i]!)) {
      blocks.push({ type: 'heading', level: lines[i]!.trim().startsWith('=') ? 1 : 2, children: paragraph(para) });
      i++;
      continue;
    }
    blocks.push({ type: 'paragraph', children: paragraph(para) });
  }
  return blocks;
}

function parseList(lines: string[], from: number, depth: number): [Block, number] {
  const first = ITEM.exec(lines[from]!)!;
  const baseIndent = indentOf(first[1]!);
  const ordered = /\d/.test(first[2]!);
  const start = ordered ? Number.parseInt(first[2]!, 10) : 1;
  const items: ListItem[] = [];
  let i = from;
  while (i < lines.length) {
    const m = ITEM.exec(lines[i]!);
    if (!m || indentOf(m[1]!) !== baseIndent || /\d/.test(m[2]!) !== ordered) break;
    const contentIndent = baseIndent + m[2]!.length + 1;
    const body: string[] = [m[3]!];
    i++;
    let blank = false;
    while (i < lines.length) {
      const l = lines[i]!;
      if (!l.trim()) {
        blank = true;
        body.push('');
        i++;
        continue;
      }
      const ind = indentOf(l);
      if (ind > baseIndent || (ind >= contentIndent && blank)) {
        body.push(dedent(l, Math.min(ind, contentIndent)));
        blank = false;
        i++;
        continue;
      }
      // A lazy continuation line of the item's paragraph.
      if (!blank && !startsBlock(l)) {
        body.push(l.trim());
        i++;
        continue;
      }
      break;
    }
    while (body.length && !body[body.length - 1]!.trim()) body.pop();
    let checked: boolean | null = null;
    const task = /^\[([ xX])\]\s+/.exec(body[0]!);
    if (task) {
      checked = task[1] !== ' ';
      body[0] = body[0]!.slice(task[0].length);
    }
    items.push({ checked, blocks: parseBlocks(body, depth + 1) });
    // Stop after a blank line not followed by another item of this list.
    if (blank && !(i < lines.length && ITEM.test(lines[i]!))) break;
  }
  return [{ type: 'list', ordered, start, items }, i];
}

/** Whether text looks like it uses Markdown at all, so plain replies keep their exact line breaks. */
export function looksLikeMarkdown(text: string): boolean {
  return /(^|\n) {0,3}(#{1,6}\s|[-*+]\s|\d+[.)]\s|>|```|~~~|\|.*\|)|`[^`\n]+`|\*\*[^*\n]+\*\*|\[[^\]\n]+\]\([^)\n]+\)/.test(text);
}
