import { describe, expect, it } from 'vitest';
import { looksLikeMarkdown, parseInline, parseMarkdown, safeHref } from '../src/renderer/src/lib/markdown.ts';
import { parseReplyFormat } from '../src/renderer/src/lib/reply-format.ts';

const t = (text: string) => ({ type: 'text', text });

describe('WA-18: Markdown in agent replies', () => {
  it('reads inline code, bold, italic, strikethrough and links', () => {
    expect(parseInline('Run `pnpm test` **now**, *please* ~~later~~')).toEqual([
      t('Run '),
      { type: 'code', text: 'pnpm test' },
      t(' '),
      { type: 'strong', children: [t('now')] },
      t(', '),
      { type: 'em', children: [t('please')] },
      t(' '),
      { type: 'del', children: [t('later')] },
    ]);
    expect(parseInline('See [the docs](https://example.com/a_(b)) and https://x.dev/y.')).toEqual([
      t('See '),
      { type: 'link', href: 'https://example.com/a_(b)', children: [t('the docs')] },
      t(' and '),
      { type: 'link', href: 'https://x.dev/y', children: [t('https://x.dev/y')] },
      t('.'),
    ]);
  });

  it('keeps snake_case, lone stars and code contents as written', () => {
    expect(parseInline('use my_var_name and 2 * 3')).toEqual([t('use my_var_name and 2 * 3')]);
    expect(parseInline('`**not bold**`')).toEqual([{ type: 'code', text: '**not bold**' }]);
    expect(parseInline('\\*literal\\*')).toEqual([t('*literal*')]);
  });

  it('never makes a link of anything but web and mail addresses', () => {
    expect(safeHref('javascript:alert(1)')).toBeNull();
    expect(safeHref('file:///etc/passwd')).toBeNull();
    expect(safeHref('https://github.com')).toBe('https://github.com');
    expect(parseInline('[click](javascript:alert(1))')).toEqual([t('click')]);
    expect(parseInline('<b>bold</b>')).toEqual([t('<b>bold</b>')]);
  });

  it('keeps mail links as text, because the main process opens only web links', () => {
    expect(safeHref('mailto:a@example.invalid')).toBeNull();
    expect(parseInline('[mail](mailto:a@example.invalid)')).toEqual([t('mail')]);
    expect(parseInline('<mailto:a@example.invalid>')).toEqual([t('<mailto:a@example.invalid>')]);
  });

  it('survives hostile nesting and long lines of unmatched emphasis', () => {
    // Thousands of nested quotes or list markers used to overflow the stack.
    expect(() => parseMarkdown('> '.repeat(5000) + 'x')).not.toThrow();
    expect(() => parseMarkdown(Array.from({ length: 1000 }, (_, i) => `${' '.repeat(i * 2)}- x`).join('\n'))).not.toThrow();
    expect(() => parseInline('*_'.repeat(5000) + 'x' + '_*'.repeat(5000))).not.toThrow();
    // 60 KB of unmatched openers used to take seconds (quadratic); now it is linear.
    const started = Date.now();
    parseInline('*a '.repeat(20_000));
    parseInline('**a '.repeat(20_000));
    expect(Date.now() - started).toBeLessThan(1500);
    // Unmatched openers stay text and a later pair still reads as emphasis.
    expect(parseInline('_a _a and **b**')).toEqual([t('_a _a and '), { type: 'strong', children: [t('b')] }]);
  });

  it('reads headings, paragraphs, rules and quotes', () => {
    expect(parseMarkdown('# Title\n\nOne line\nnext line\n\n---\n\n> quoted\n> more')).toEqual([
      { type: 'heading', level: 1, children: [t('Title')] },
      { type: 'paragraph', children: [t('One line'), t(' '), t('next line')] },
      { type: 'rule' },
      { type: 'quote', blocks: [{ type: 'paragraph', children: [t('quoted'), t(' '), t('more')] }] },
    ]);
  });

  it('reads fenced code with its language, and an unclosed fence while a reply streams', () => {
    expect(parseMarkdown('```ts\nconst a = 1;\n  indented\n```\nafter')).toEqual([
      { type: 'code', lang: 'ts', text: 'const a = 1;\n  indented' },
      { type: 'paragraph', children: [t('after')] },
    ]);
    expect(parseMarkdown('```\npartial')).toEqual([{ type: 'code', lang: '', text: 'partial' }]);
  });

  it('reads bulleted, numbered, nested and task lists', () => {
    const blocks = parseMarkdown('1. First\n2. Second\n   - nested `x`\n3. Third\n\n- [x] done\n- [ ] open');
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toMatchObject({ type: 'list', ordered: true, start: 1 });
    const ol = blocks[0] as Extract<(typeof blocks)[number], { type: 'list' }>;
    expect(ol.items).toHaveLength(3);
    expect(ol.items[1]!.blocks).toEqual([
      { type: 'paragraph', children: [t('Second')] },
      { type: 'list', ordered: false, start: 1, items: [{ checked: null, blocks: [{ type: 'paragraph', children: [t('nested '), { type: 'code', text: 'x' }] }] }] },
    ]);
    const tasks = blocks[1] as typeof ol;
    expect(tasks.items.map((i) => i.checked)).toEqual([true, false]);
  });

  it('reads a table with alignment and escaped pipes', () => {
    expect(parseMarkdown('| File | Lines |\n|:-----|------:|\n| `a\\|b` | 12 |')).toEqual([
      { type: 'table', align: ['left', 'right'], head: [[t('File')], [t('Lines')]], rows: [[[{ type: 'code', text: 'a|b' }], [t('12')]]] },
    ]);
  });

  it('leaves plain replies as plain text so their line breaks stay', () => {
    expect(looksLikeMarkdown('Done.\nAll tests pass.')).toBe(false);
    expect(looksLikeMarkdown('Changed `a.ts`.')).toBe(true);
    expect(looksLikeMarkdown('## Summary\nok')).toBe(true);
    expect(looksLikeMarkdown('- one\n- two')).toBe(true);
  });

  it('defaults to Markdown and remembers plain text', () => {
    expect(parseReplyFormat(null)).toBe('markdown');
    expect(parseReplyFormat('junk')).toBe('markdown');
    expect(parseReplyFormat('plain')).toBe('plain');
  });
});
