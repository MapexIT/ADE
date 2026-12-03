import type { BenchRun } from '@ade/contracts';
import { attemptOutcome, cellSentence, closenessText, configLabel, durationText, heldOutShare, heldOutText } from '@ade/session-core';
import { cx } from '@ade/ui';
import { useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { costWords } from '../../lib/bench.ts';

export interface CellKey {
  taskId: string;
  configKey: string;
}
export const cellId = (c: CellKey) => `${c.taskId}:${c.configKey}`;

/** Roving focus over the matrix (grid pattern): one tab stop, arrows move by cell, Home and End go to the row's ends. */
function useGrid(rows: number, cols: number) {
  const [active, setActive] = useState<[number, number]>([0, 0]);
  const tabIndex = (r: number, c: number) => (active[0] === r && active[1] === c ? 0 : -1);
  const onKeyDown = (e: ReactKeyboardEvent<HTMLElement>) => {
    const target = e.target as HTMLElement;
    if (!target.dataset.r) return;
    let r = Number(target.dataset.r);
    let c = Number(target.dataset.c);
    if (e.key === 'ArrowRight') c = Math.min(cols - 1, c + 1);
    else if (e.key === 'ArrowLeft') c = Math.max(0, c - 1);
    else if (e.key === 'ArrowDown') r = Math.min(rows - 1, r + 1);
    else if (e.key === 'ArrowUp') r = Math.max(0, r - 1);
    else if (e.key === 'Home') c = 0;
    else if (e.key === 'End') c = cols - 1;
    else return;
    e.preventDefault();
    setActive([r, c]);
    e.currentTarget.querySelector<HTMLButtonElement>(`button[data-r="${r}"][data-c="${c}"]`)?.focus();
  };
  return { tabIndex, onKeyDown, setActive };
}

/** HI-16: tasks × configurations, each cell a real button whose words say the outcome. Configurations are never ranked. */
export function BenchMatrix({ run, open, onOpen }: { run: BenchRun; open: string | null; onOpen: (c: CellKey) => void }) {
  const grid = useGrid(run.tasks.length, run.configs.length);
  return (
    <div className="overflow-x-auto rounded-[var(--radius-card)] border border-line bg-surface-sunken/40">
      <table role="grid" aria-label="Bench results: tasks by configuration" className="w-full border-collapse text-[13px]" onKeyDown={grid.onKeyDown}>
        <thead>
          <tr role="row" className="border-b border-line text-left">
            <th role="columnheader" scope="col" className="px-3 py-2 font-semibold text-ink-muted">
              Task
            </th>
            {run.configs.map((c) => (
              <th key={c.key} role="columnheader" scope="col" className="min-w-48 px-2 py-2 font-semibold text-ink-muted">
                {configLabel(c)}
                {c.repeats > 1 ? <span className="block font-normal">{c.repeats} runs each</span> : null}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {run.tasks.map((t, r) => (
            <tr key={t.sessionId} role="row" className="border-b border-line/60 last:border-b-0">
              <th role="rowheader" scope="row" className="max-w-64 px-3 py-1.5 text-left align-middle font-semibold">
                <span className="line-clamp-2">{t.title}</span>
              </th>
              {run.configs.map((c, ci) => {
                const key = { taskId: t.sessionId, configKey: c.key };
                const attempts = run.attempts.filter((a) => a.taskId === t.sessionId && a.configKey === c.key);
                const sentence = cellSentence(attempts);
                const share = heldOutShare(attempts);
                const isOpen = open === cellId(key);
                return (
                  <td key={c.key} role="gridcell" className="px-1 py-1 align-middle">
                    <button
                      type="button"
                      data-r={r}
                      data-c={ci}
                      data-testid="bench-cell"
                      tabIndex={grid.tabIndex(r, ci)}
                      onFocus={() => grid.setActive([r, ci])}
                      aria-expanded={isOpen}
                      aria-label={`${t.title}, ${configLabel(c)}: ${sentence}`}
                      onClick={() => onOpen(key)}
                      className={cx(
                        'flex min-h-11 w-full flex-col items-start justify-center gap-1 rounded-[var(--radius-small)] px-2 py-1 text-left transition-colors duration-[var(--motion-fast)] ease-[var(--ease)] hover:bg-surface-raised focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent motion-reduce:transition-none',
                        isOpen && 'bg-accent-tint shadow-[inset_0_0_0_1px_rgb(139_92_246/0.55)]',
                      )}
                    >
                      <span>{sentence}</span>
                      {share !== null ? (
                        <span aria-hidden="true" className="block h-1 w-24 overflow-hidden rounded-full bg-line">
                          <span className="block h-full rounded-full bg-accent" style={{ width: `${Math.round(share * 100)}%` }} />
                        </span>
                      ) : null}
                    </button>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The same results, one row per attempt. */
export function BenchTable({ run, onOpen }: { run: BenchRun; onOpen: (c: CellKey) => void }) {
  return (
    <div className="overflow-x-auto rounded-[var(--radius-card)] border border-line bg-surface-sunken/40">
      <table className="w-full border-collapse text-[13px]">
        <caption className="sr-only">Every attempt of this bench</caption>
        <thead>
          <tr className="border-b border-line text-left text-ink-muted">
            {['Task', 'Configuration', 'Run', 'Outcome', 'Held-out tests', 'Closeness', 'Turns', 'Time', 'Cost'].map((h) => (
              <th key={h} scope="col" className="px-2 py-2 font-semibold whitespace-nowrap">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {run.attempts.map((a) => {
            const task = run.tasks.find((t) => t.sessionId === a.taskId);
            const config = run.configs.find((c) => c.key === a.configKey);
            return (
              <tr key={a.id} className="border-b border-line/60 last:border-b-0">
                <td className="max-w-56 px-2 py-1.5">
                  <button type="button" className="truncate text-left text-ink underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-accent" onClick={() => onOpen({ taskId: a.taskId, configKey: a.configKey })}>
                    {task?.title ?? 'Task'}
                  </button>
                </td>
                <td className="px-2 py-1.5">{config ? configLabel(config) : a.configKey}</td>
                <td className="px-2 py-1.5 tabular-nums">{a.repeat}</td>
                <td className="px-2 py-1.5">{attemptOutcome(a)}</td>
                <td className="px-2 py-1.5">{a.score ? heldOutText(a.score.heldOut).replace(/^Held-out tests: /, '') : '–'}</td>
                <td className="px-2 py-1.5">{a.score ? closenessText(a.score.closeness) : '–'}</td>
                <td className="px-2 py-1.5 tabular-nums">{a.score ? a.score.steering.turns : '–'}</td>
                <td className="px-2 py-1.5 tabular-nums">{a.score ? durationText(a.score.durationMs) : '–'}</td>
                <td className="px-2 py-1.5">{a.score ? costWords(a.score) : '–'}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
