import { ChevronRight, FlaskConical, History, MessageSquarePlus, Play, Square, TestTubeDiagonal } from 'lucide-react';
import { Badge, Button, cx } from '@ade/ui';
import { COVERAGE_FORMAT_LABEL, type CoverageView, type LineRange, type Session } from '@ade/contracts';
import { fileCountLabel, oldTestsSentence, restoredSentence, summarySentence, turnSentence } from '@ade/session-core';
import { useState } from 'react';
import { host } from '../lib/bridge.ts';
import { askForTests, progressWords, runCoverage } from '../lib/coverage.ts';
import { duration, elapsed } from '../lib/format.ts';
import { attempt } from '../lib/store.ts';
import { Tooltip } from './Tooltip.tsx';

const firstLine = (ranges: readonly LineRange[]) => ranges[0]?.[0] ?? 1;

/** A file row: its path as a link button that opens the diff at the first line, and a count in words. */
function FileRow({ path, count, label, line, onOpen }: { path: string; count: number; label: string; line: number; onOpen: (path: string, line: number) => void }) {
  return (
    <li className="flex min-h-8 flex-wrap items-center gap-2 text-[13px]">
      <button type="button" onClick={() => onOpen(path, line)} className="min-w-0 flex-1 text-left font-mono text-[12px] break-all hover:underline focus-visible:outline-2 focus-visible:outline-accent">
        {path}
      </button>
      <span className="inline-flex items-center gap-1.5 rounded-[var(--radius-small)] border border-dashed border-accent px-2 py-0.5 text-[12px] leading-5 text-accent-soft" aria-label={`${count} lines ${label.toLowerCase()} in ${path}`}>
        {label === 'Not run by tests' ? fileCountLabel(count) : `${count} ${label.toLowerCase()}`}
      </span>
    </li>
  );
}

/**
 * RV-25: the Untested changes section above the changed files. Says how many added lines the tests ran, splits the
 * ones that never ran by turn, lists the files, and offers Run coverage, Check against old tests and Ask for tests.
 * Never shows a percentage, and every state is said in words.
 */
export function ReviewCoverage({ session, view, onView, onOpen }: { session: Session; view: CoverageView | null; onView: (v: CoverageView) => void; onOpen: (path: string, line: number) => void }) {
  const [open, setOpen] = useState(true);
  const r = view?.coverage ?? null;
  const old = view?.oldTests ?? null;
  const busy = !!view && view.state !== 'idle';
  const live = !!view && !view.readOnly;
  const headline = busy ? progressWords(view.state, view.running, view.plan?.name ?? null) : r ? summarySentence(r, !view?.plan?.report) : view?.plan ? 'Not measured yet' : 'No test run to measure';
  const run = async (mode: 'coverage' | 'old-tests') => {
    const v = await runCoverage(session.id, mode);
    if (v) onView(v);
  };
  const cancel = async () => {
    const v = await attempt(() => host.call('coverage.cancel', { sessionId: session.id }));
    if (v) onView(v);
  };
  const untestedFiles = r?.status === 'measured' ? r.files.filter((f) => f.untestedCount > 0) : [];
  const canAsk = untestedFiles.length > 0 || (old?.status === 'measured' && old.total > 0);
  return (
    <section aria-label="Untested changes" className="flex flex-col gap-2 rounded-[var(--radius)] border border-line bg-surface-raised/40 p-2.5">
      <button
        type="button"
        aria-expanded={open}
        aria-controls="coverage-body"
        onClick={() => setOpen((v) => !v)}
        className="flex min-h-9 items-center gap-1.5 rounded-[var(--radius-small)] text-left font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      >
        <ChevronRight aria-hidden="true" className={cx('size-4 shrink-0 transition-transform duration-150 ease-out motion-reduce:transition-none', open && 'rotate-90')} />
        <span className="min-w-0">Untested changes</span>
        {r?.outOfDate && !busy ? (
          <Badge className="ml-auto font-semibold text-ink">
            <History aria-hidden="true" className="size-3.5" />
            Out of date
          </Badge>
        ) : null}
      </button>
      {open ? (
        <div id="coverage-body" className="ade-repeats-in flex flex-col gap-2">
          <p role="status" aria-live="polite" className="m-0 text-[13px] font-semibold break-words text-ink" data-testid="coverage-summary">
            {headline}
          </p>
          {r && !busy ? (
            <p className="m-0 text-[12px] text-ink-muted tabular-nums">
              {[
                r.outOfDate ? 'Out of date: a newer checkpoint exists' : null,
                `${r.name}${r.format ? ` · ${COVERAGE_FORMAT_LABEL[r.format]}` : ''}${r.report && r.status === 'measured' ? ` · ${r.report}` : ''}`,
                `${elapsed(r.measuredAt)} ago`,
                r.durationMs ? `took ${duration(r.durationMs)}` : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
          ) : null}
          {r?.status === 'not-found' && r.reason ? <p className="m-0 text-[12px] text-ink-muted">{r.reason}.</p> : null}
          {view?.planNote && !view.plan ? <p className="m-0 text-[12px] break-words text-ink-muted">{view.planNote}</p> : null}
          {r?.status === 'measured' && r.turns.length ? (
            <ul aria-label="Never ran, by turn" className="m-0 flex list-none flex-col gap-0.5 p-0 text-[13px]">
              {r.turns.map((t) => (
                <li key={`${t.kind}-${t.turnIndex ?? ''}`}>{turnSentence(t)}</li>
              ))}
            </ul>
          ) : null}
          {untestedFiles.length ? (
            <ul aria-label="Files with lines not run by tests" className="m-0 flex list-none flex-col gap-0.5 p-0">
              {untestedFiles.map((f) => (
                <FileRow key={f.path} path={f.path} count={f.untestedCount} label="Not run by tests" line={firstLine(f.untested)} onOpen={onOpen} />
              ))}
            </ul>
          ) : null}
          {r?.status === 'measured' && r.notInReport.length ? (
            <p className="m-0 text-[12px] break-words text-ink-muted">
              Not in the report, so not counted: <span className="font-mono">{r.notInReport.join(', ')}</span>
            </p>
          ) : null}
          {old ? (
            <div className="flex flex-col gap-1 border-t border-line pt-2">
              <p className="m-0 text-[13px] font-semibold break-words text-ink" data-testid="coverage-old-tests">
                {oldTestsSentence(old)}
                {old.outOfDate ? ' (out of date)' : ''}
              </p>
              <p className="m-0 text-[12px] text-ink-muted">{restoredSentence(old)}</p>
              {old.onlyNew.length ? (
                <ul aria-label="Files with lines run only by tests this session wrote" className="m-0 flex list-none flex-col gap-0.5 p-0">
                  {old.onlyNew.map((f) => (
                    <FileRow key={f.path} path={f.path} count={f.count} label="Run only by new tests" line={firstLine(f.lines)} onOpen={onOpen} />
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
          {live ? (
            <div className="flex flex-col gap-2 [&_button]:w-full">
              {busy ? (
                <Button size="dense" icon={<Square className="size-4" aria-hidden="true" />} onClick={() => void cancel()}>
                  Cancel
                </Button>
              ) : (
                <>
                  <Tooltip label={view.plan ? `Runs ${view.plan.name} in a temporary copy of the newest checkpoint` : (view.planNote ?? undefined)}><Button size="dense" variant={r && !r.outOfDate ? 'secondary' : 'primary'} icon={<Play className="size-4" aria-hidden="true" />} disabled={!view.plan} onClick={() => void run('coverage')}>
                    {r ? 'Run coverage again' : 'Run coverage'}
                  </Button></Tooltip>
                  <Tooltip label={view.sessionTests.length ? `Runs again with the base versions of ${view.sessionTests.length} test file(s) this session added or changed` : 'This session added or changed no test file'}><Button
                    size="dense"
                    icon={<TestTubeDiagonal className="size-4" aria-hidden="true" />}
                    disabled={!view.plan || !view.sessionTests.length}
                    onClick={() => void run('old-tests')}
                  >
                    Check against old tests
                  </Button></Tooltip>
                  <Tooltip label="Puts the files and line ranges in the message box. Nothing is sent."><Button size="dense" icon={<MessageSquarePlus className="size-4" aria-hidden="true" />} disabled={!canAsk} onClick={() => void askForTests(session.id)}>
                    Ask for tests
                  </Button></Tooltip>
                </>
              )}
            </div>
          ) : null}
          <p className="m-0 flex items-start gap-1.5 text-[12px] text-ink-muted">
            <FlaskConical aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
            Runs your coverage command in a temporary copy of the newest checkpoint, with the workspace setup and this session&apos;s sandbox. The agent keeps working; landing is never blocked.
          </p>
        </div>
      ) : null}
    </section>
  );
}
