import { Copy } from 'lucide-react';
import { Button } from '@ade/ui';
import { memo, useMemo, type ReactNode } from 'react';
import { main } from '../lib/bridge.ts';
import { copyText } from '../lib/clipboard.ts';
import { looksLikeMarkdown, parseMarkdown, type Align, type Block, type Inline } from '../lib/markdown.ts';
import { attempt } from '../lib/store.ts';
import { Tooltip } from './Tooltip.tsx';

const openLink = (href: string) => void attempt(() => main('main.openExternal', { url: href }));

function Inlines({ nodes }: { nodes: Inline[] }): ReactNode {
  return nodes.map((n, i) => {
    switch (n.type) {
      case 'text':
        return n.text;
      case 'break':
        return <br key={i} />;
      case 'code':
        return (
          <code key={i} className="rounded-[var(--radius-small)] bg-surface-sunken px-1 py-px font-mono text-[0.92em] text-accent-soft">
            {n.text}
          </code>
        );
      case 'strong':
        return (
          <strong key={i} className="font-semibold text-ink">
            <Inlines nodes={n.children} />
          </strong>
        );
      case 'em':
        return (
          <em key={i}>
            <Inlines nodes={n.children} />
          </em>
        );
      case 'del':
        return (
          <del key={i}>
            <Inlines nodes={n.children} />
          </del>
        );
      case 'link':
        // Opened in the user's browser by the main process; the address shows on hover.
        return (
          <a
            key={i}
            href={n.href}
            title={n.href}
            className="text-accent-soft underline underline-offset-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
            onClick={(e) => {
              e.preventDefault();
              openLink(n.href);
            }}
          >
            <Inlines nodes={n.children} />
          </a>
        );
    }
  });
}

const alignClass = (a: Align) => (a === 'center' ? 'text-center' : a === 'right' ? 'text-right' : 'text-left');

const HEADING_CLASS = ['', 'text-[16px] font-semibold', 'text-[13px] font-semibold', 'text-[13px] font-semibold text-ink-muted', 'font-semibold', 'font-semibold', 'font-semibold text-ink-muted'];

function CodeBlock({ lang, text }: { lang: string; text: string }) {
  return (
    <div className="group relative">
      <pre className="m-0 max-h-[32rem] overflow-auto rounded-[var(--radius-small)] border border-line bg-surface-sunken p-2.5 font-mono text-[12px] leading-relaxed whitespace-pre text-ink" aria-label={lang ? `Code, ${lang}` : 'Code'}>
        <code>{text}</code>
      </pre>
      <div className="absolute top-1 right-1 flex items-center gap-1">
        {lang ? <span className="text-[11px] text-ink-muted">{lang}</span> : null}
        <Tooltip label="Copy code">
          <Button size="icon" variant="ghost" aria-label={lang ? `Copy ${lang} code` : 'Copy code'} onClick={() => void copyText(text, 'Code copied.')}>
            <Copy className="size-4" aria-hidden="true" />
          </Button>
        </Tooltip>
      </div>
    </div>
  );
}

function Blocks({ blocks }: { blocks: Block[] }): ReactNode {
  return blocks.map((b, i) => {
    switch (b.type) {
      case 'heading': {
        const Tag = `h${Math.min(b.level + 2, 6)}` as 'h3';
        return (
          <Tag key={i} className={`m-0 mt-1 text-ink ${HEADING_CLASS[b.level]}`}>
            <Inlines nodes={b.children} />
          </Tag>
        );
      }
      case 'paragraph':
        return (
          <p key={i} className="m-0">
            <Inlines nodes={b.children} />
          </p>
        );
      case 'code':
        return <CodeBlock key={i} lang={b.lang} text={b.text} />;
      case 'quote':
        return (
          <blockquote key={i} className="m-0 flex flex-col gap-2 border-l-2 border-line pl-3 text-ink-muted">
            <Blocks blocks={b.blocks} />
          </blockquote>
        );
      case 'rule':
        return <hr key={i} className="my-1 border-0 border-t border-line" />;
      case 'list': {
        const tasks = b.items.some((it) => it.checked !== null);
        const content = b.items.map((it, j) => (
          <li key={j} className={tasks && it.checked !== null ? 'flex list-none gap-2' : 'pl-0.5'}>
            {it.checked !== null ? (
              <span className="shrink-0 font-mono text-ink-muted" aria-label={it.checked ? 'Done' : 'Not done'}>
                {it.checked ? '[x]' : '[ ]'}
              </span>
            ) : null}
            <div className="flex min-w-0 flex-col gap-1.5">
              <Blocks blocks={it.blocks} />
            </div>
          </li>
        ));
        return b.ordered ? (
          <ol key={i} start={b.start} className="m-0 flex list-decimal flex-col gap-1 pl-6 marker:text-ink-muted">
            {content}
          </ol>
        ) : (
          <ul key={i} className={`m-0 flex flex-col gap-1 ${tasks ? 'pl-1' : 'list-disc pl-5'} marker:text-ink-muted`}>
            {content}
          </ul>
        );
      }
      case 'table':
        return (
          <div key={i} className="max-w-full overflow-x-auto">
            <table className="border-collapse text-[12.5px]">
              <thead>
                <tr>
                  {b.head.map((cell, c) => (
                    <th key={c} scope="col" className={`border border-line bg-surface-sunken px-2 py-1 font-semibold text-ink ${alignClass(b.align[c] ?? null)}`}>
                      <Inlines nodes={cell} />
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {b.rows.map((row, r) => (
                  <tr key={r}>
                    {row.map((cell, c) => (
                      <td key={c} className={`border border-line px-2 py-1 align-top ${alignClass(b.align[c] ?? null)}`}>
                        <Inlines nodes={cell} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
    }
  });
}

/**
 * WA-18: agent text rendered as Markdown. Elements only, never HTML from the agent. Text with no Markdown in it keeps its
 * exact line breaks, as before.
 */
export const Markdown = memo(function Markdown({ source, className = '' }: { source: string; className?: string }) {
  const blocks = useMemo(() => (looksLikeMarkdown(source) ? parseMarkdown(source) : null), [source]);
  if (!blocks) return <div className={`whitespace-pre-wrap select-text ${className}`}>{source}</div>;
  return (
    <div data-markdown="" className={`flex min-w-0 flex-col gap-2 leading-relaxed break-words select-text ${className}`}>
      <Blocks blocks={blocks} />
    </div>
  );
});
