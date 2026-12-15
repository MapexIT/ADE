import type { GitWorkingDiff } from '@ade/contracts';
import { parseDiff, type DiffHunk } from '@ade/git/lines';
import { Button, cx } from '@ade/ui';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useMemo, useRef, useState } from 'react';
import { plural } from '../../lib/git-page.ts';

const ROW = 22;
const HEAD = 34;

type Item = { kind: 'hunk'; hunk: DiffHunk; n: number } | { kind: 'line'; line: DiffHunk['lines'][number]; old: number | null; now: number | null };

/**
 * HI-18: a working file's diff whose changed lines can be ticked, to stage, unstage or discard only those. Each hunk
 * has buttons of its own. `pick` is false where Git cannot take parts (new, renamed and binary files).
 */
export function LineDiff({ diff, side, pick, disabled, onLines }: { diff: GitWorkingDiff; side: 'staged' | 'unstaged'; pick: boolean; disabled: boolean; onLines(action: 'stage' | 'unstage' | 'discard', lines: number[]): void }) {
  const [ticked, setTicked] = useState<{ id: string; lines: ReadonlySet<number> }>({ id: diff.id, lines: new Set() });
  // Line numbers belong to one diff; another diff starts with nothing ticked.
  const lines = ticked.id === diff.id ? ticked.lines : new Set<number>();
  const anchor = useRef<number | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const { items, width } = useMemo(() => {
    const out: Item[] = [];
    let longest = 0;
    parseDiff(diff.patch).hunks.forEach((hunk, n) => {
      out.push({ kind: 'hunk', hunk, n });
      let [old, now] = [hunk.oldStart, hunk.newStart];
      for (const line of hunk.lines) {
        longest = Math.max(longest, line.text.length + (line.text.match(/\t/g)?.length ?? 0) * 3);
        out.push({ kind: 'line', line, old: line.mark === ' ' || line.mark === '-' ? old++ : null, now: line.mark === ' ' || line.mark === '+' ? now++ : null });
      }
    });
    return { items: out, width: longest };
  }, [diff.patch]);
  const virtual = useVirtualizer({ count: items.length, getScrollElement: () => box.current, estimateSize: (i) => (items[i]!.kind === 'hunk' ? HEAD : ROW), overscan: 20 });

  const changes = (h: DiffHunk) => h.lines.filter((l) => l.mark === '+' || l.mark === '-').map((l) => l.index);
  const tick = (index: number, on: boolean, range: boolean) => {
    const next = new Set(lines);
    const from = range && anchor.current !== null ? anchor.current : index;
    for (const it of items) if (it.kind === 'line' && (it.line.mark === '+' || it.line.mark === '-') && it.line.index >= Math.min(from, index) && it.line.index <= Math.max(from, index)) next[on ? 'add' : 'delete'](it.line.index);
    anchor.current = index;
    setTicked({ id: diff.id, lines: next });
  };
  const main = side === 'staged' ? 'unstage' : 'stage';
  const word = side === 'staged' ? 'Unstage' : 'Stage';
  const buttons = (what: string, at: number[]) => (
    <span className="flex gap-1">
      <Button size="dense" className="!min-h-7 !px-2 !text-[12px]" disabled={disabled} onClick={() => onLines(main, at)}>
        {word} {what}
      </Button>
      {side === 'unstaged' ? (
        <Button size="dense" variant="ghost" className="!min-h-7 !px-2 !text-[12px]" disabled={disabled} onClick={() => onLines('discard', at)}>
          Discard {what}
        </Button>
      ) : null}
    </span>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[var(--radius)] border border-line bg-bg">
      {pick ? (
        <div className="flex min-h-9 items-center justify-between gap-2 border-b border-line px-2 text-[12px] text-ink-muted" role="status">
          {lines.size ? (
            <>
              <span>{plural(lines.size, 'line')} chosen</span>
              {buttons('chosen lines', [...lines])}
            </>
          ) : (
            <span>Tick lines to {main} only those. Shift ticks a range.</span>
          )}
        </div>
      ) : null}
      <div ref={box} tabIndex={0} role="group" aria-label="Changed lines" className="min-h-0 flex-1 overflow-auto font-mono text-[12px] outline-none focus-visible:shadow-[inset_0_0_0_1px_var(--accent)]">
        <div style={{ height: virtual.getTotalSize(), minWidth: `max(100%, calc(${width}ch + 130px))`, position: 'relative' }}>
          {virtual.getVirtualItems().map((v) => {
            const it = items[v.index]!;
            const at = { height: v.size, transform: `translateY(${v.start}px)` };
            if (it.kind === 'hunk')
              return (
                <div key={v.key} style={at} className="absolute left-0 flex w-full items-center gap-3 border-y border-line bg-surface-raised px-2 text-ink-muted">
                  <span className="truncate">
                    Line {Math.max(1, it.hunk.newStart)} {it.hunk.header}
                  </span>
                  {pick ? buttons('hunk', changes(it.hunk)) : null}
                </div>
              );
            const { line } = it;
            const changed = line.mark === '+' || line.mark === '-';
            return (
              <label key={v.key} style={at} className={cx('absolute left-0 flex w-full items-center whitespace-pre', line.mark === '+' && 'bg-accent-tint', line.mark === '-' && 'bg-surface-raised text-ink-muted', lines.has(line.index) && 'shadow-[inset_3px_0_0_var(--accent)]', pick && changed && 'cursor-pointer')}>
                <span className="flex w-7 shrink-0 justify-center">
                  {pick && changed ? (
                    <input type="checkbox" aria-label={`${line.mark === '+' ? 'Added' : 'Removed'} line ${it.now ?? it.old}: ${line.text.trim().slice(0, 80)}`} checked={lines.has(line.index)} onChange={(e) => tick(line.index, e.target.checked, (e.nativeEvent as MouseEvent).shiftKey)} className="size-3.5 accent-[var(--accent)]" />
                  ) : null}
                </span>
                <span aria-hidden="true" className="w-10 shrink-0 pr-1 text-right text-ink-muted select-none">{it.old ?? ''}</span>
                <span aria-hidden="true" className="w-10 shrink-0 pr-2 text-right text-ink-muted select-none">{it.now ?? ''}</span>
                <span className={cx('w-4 shrink-0 select-none', line.mark === '+' && 'text-accent-soft')}>{line.mark === '\\' ? '' : line.mark}</span>
                <span className="[tab-size:4]">{line.mark === '\\' ? 'No newline at the end of the file' : line.text.replace(/\r$/, '')}</span>
              </label>
            );
          })}
        </div>
      </div>
    </div>
  );
}
