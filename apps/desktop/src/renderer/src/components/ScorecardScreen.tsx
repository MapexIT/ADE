import { ArrowUpRight, ChevronRight, ClipboardCopy, Gauge, MessagesSquare, X } from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { Badge, Button, cx, EmptyState, PageHeader, SectionLabel, Waiting } from '@ade/ui';
import { SCORE_FEW, type Scorecard, type ScorePeriod, type ScoreRow } from '@ade/contracts';
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { host } from '../lib/bridge.ts';
import { copyText } from '../lib/clipboard.ts';
import {
  cellEvidence,
  cellLabel,
  COLUMNS,
  column,
  columnEvidence,
  compareEvidence,
  compareSummary,
  compareText,
  dateText,
  OUTCOME_WORD,
  percent,
  periodKey,
  periodPhrase,
  PERIODS,
  rateText,
  readPeriod,
  scoreAgent,
  scorecardMarkdown,
  shade,
  steeringText,
  summaryText,
  writePeriod,
  type Evidence,
  type ScoreColumn,
} from '../lib/scorecard.ts';
import { attempt, currentWorkspace, useStore } from '../lib/store.ts';
import { Tooltip } from './Tooltip.tsx';
import { OpenRepositoryButton } from './OpenRepositoryButton.tsx';
import { PageEmblem } from './ambient/PageEmblem.tsx';

const SHADE: Record<0 | 20 | 40 | 60 | 80, string> = {
  0: '',
  20: 'bg-accent/20',
  40: 'bg-accent/40',
  60: 'bg-accent/60',
  80: 'bg-accent/80',
};

/**
 * Roving focus over a table of buttons (`data-r`, `data-c`): one tab stop, arrow keys move between cells (skipping
 * empty ones), Home and End go to the ends of the row.
 */
function useGrid() {
  const [active, setActive] = useState<[number, number]>([0, 0]);
  const tabIndex = (r: number, c: number) => (active[0] === r && active[1] === c ? 0 : -1);
  const onFocus = (r: number, c: number) => () => setActive([r, c]);
  const onKeyDown = (e: ReactKeyboardEvent<HTMLElement>) => {
    const target = e.target as HTMLElement;
    if (!target.dataset.r) return;
    const r = Number(target.dataset.r);
    const c = Number(target.dataset.c);
    const cells = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('button[data-r]')].map((b) => ({ b, r: Number(b.dataset.r), c: Number(b.dataset.c) }));
    const pick = (list: typeof cells, score: (x: (typeof cells)[number]) => number) => list.sort((a, b) => score(a) - score(b))[0];
    let next: (typeof cells)[number] | undefined;
    if (e.key === 'ArrowRight') next = pick(cells.filter((x) => x.r === r && x.c > c), (x) => x.c);
    else if (e.key === 'ArrowLeft') next = pick(cells.filter((x) => x.r === r && x.c < c), (x) => -x.c);
    else if (e.key === 'ArrowDown') next = pick(cells.filter((x) => x.r > r), (x) => (x.r - r) * 1000 + Math.abs(x.c - c));
    else if (e.key === 'ArrowUp') next = pick(cells.filter((x) => x.r < r), (x) => (r - x.r) * 1000 + Math.abs(x.c - c));
    else if (e.key === 'Home') next = pick(cells.filter((x) => x.r === r), (x) => x.c);
    else if (e.key === 'End') next = pick(cells.filter((x) => x.r === r), (x) => -x.c);
    else return;
    e.preventDefault();
    if (next) {
      setActive([next.r, next.c]);
      next.b.focus();
    }
  };
  return { tabIndex, onFocus, onKeyDown };
}

type EvidenceTarget = { kind: 'col'; agentId: string; column: ScoreColumn } | { kind: 'area'; agentId: string; area: string } | { kind: 'compare' };

function evidenceFor(card: Scorecard, t: EvidenceTarget): Evidence {
  if (t.kind === 'col') return columnEvidence(card, t.agentId, t.column);
  if (t.kind === 'area') return cellEvidence(card, t.agentId, t.area);
  return compareEvidence(card);
}
const targetKey = (t: EvidenceTarget) => (t.kind === 'col' ? `col:${t.agentId}:${t.column}` : t.kind === 'area' ? `area:${t.agentId}:${t.area}` : 'compare');

/**
 * HI-14 Scorecard: how each agent has done in this repository, from ADE's own stored events. Read-only. Every
 * number opens the sessions behind it; small samples say so and draw nothing.
 */
export function ScorecardScreen() {
  const workspace = useStore(currentWorkspace);
  const set = useStore((s) => s.set);
  const selectSession = useStore((s) => s.selectSession);
  const workspaceId = workspace?.id ?? null;
  const sessionsKey = useStore((s) =>
    Object.values(s.sessions)
      .filter((x) => x.workspaceId === s.workspaceId)
      .map((x) => `${x.id}:${x.state}`)
      .sort()
      .join('|'),
  );
  const [period, setPeriod] = useState<ScorePeriod | undefined>(undefined);
  const [card, setCard] = useState<Scorecard | null>(null);
  const [failed, setFailed] = useState(false);
  const [target, setTarget] = useState<EvidenceTarget | null>(null);
  // Built from the latest card, so an open list follows a reload (a new period, a session that landed).
  const evidence = useMemo(() => (card && target ? evidenceFor(card, target) : null), [card, target]);
  const opener = useRef<HTMLElement | null>(null);
  const loadSeq = useRef(0);

  // The period is remembered per workspace.
  useEffect(() => {
    setPeriod(undefined);
    setCard(null);
    setTarget(null);
    if (!workspaceId) return;
    let live = true;
    void host
      .call('settings.get', { key: periodKey(workspaceId) })
      .then((v) => live && setPeriod(readPeriod(v.value)))
      .catch(() => live && setPeriod(30));
    return () => {
      live = false;
    };
  }, [workspaceId]);

  const load = useCallback(async () => {
    if (!workspaceId || period === undefined) return;
    const seq = ++loadSeq.current;
    const res = await host.call('scorecard.get', { workspaceId, days: period }).catch(() => null);
    if (seq !== loadSeq.current) return;
    setFailed(!res);
    if (res) setCard(res);
  }, [workspaceId, period]);

  // Sessions that change state (one lands, a new one starts) change the numbers; reload shortly after.
  useEffect(() => {
    const t = setTimeout(() => void load(), card ? 250 : 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load, sessionsKey]);

  const choosePeriod = (days: ScorePeriod) => {
    if (!workspaceId || days === period) return;
    setPeriod(days);
    setTarget(null);
    void attempt(() => host.call('settings.set', { key: periodKey(workspaceId), value: writePeriod(days) }));
  };

  const open = (t: EvidenceTarget) => {
    if (target && targetKey(target) === targetKey(t)) return closeEvidence();
    opener.current = document.activeElement as HTMLElement | null;
    setTarget(t);
  };
  const closeEvidence = () => {
    setTarget(null);
    const back = opener.current;
    opener.current = null;
    if (back?.isConnected) requestAnimationFrame(() => back.focus());
  };
  const openSession = (id: string) => {
    selectSession(id);
    set({ tab: 'sessions' });
  };

  if (!workspace) {
    return (
      <main aria-label="Scorecard" className="flex h-full flex-col bg-surface">
        <PageHeader title="Scorecard" icon={<Gauge className="size-5" />} description={SCORECARD_NOTE} />
        <EmptyState icon={<Gauge className="size-5" />} title="Open a repository to see its scorecard" body="The scorecard shows how each agent has done in one repository, from your own history." action={<OpenRepositoryButton />} />
      </main>
    );
  }
  if (!card) {
    return (
      <main aria-label="Scorecard" className="flex h-full flex-col bg-surface">
        <PageHeader title={`Scorecard · ${workspace.name}`} icon={<Gauge className="size-5" />} description={SCORECARD_NOTE} />
        <div className="flex min-h-0 flex-1 items-center justify-center">
          {failed ? <p className="m-0 text-ink-muted">The scorecard could not be read. It tries again when a session changes.</p> : <Waiting className="text-[13px]">Reading your history…</Waiting>}
        </div>
      </main>
    );
  }

  return (
    <main
      aria-label="Scorecard"
      className="flex h-full min-h-0 flex-col bg-surface"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && evidence) {
          e.preventDefault();
          closeEvidence();
        }
      }}
    >
      <PageHeader
        title={`Scorecard · ${workspace.name}`}
        icon={<Gauge className="size-5" />}
        description={SCORECARD_NOTE}
        actions={
          <HeaderActions
            period={card.days}
            onPeriod={choosePeriod}
            onCopy={() => void copyText(scorecardMarkdown(card, workspace.name), 'Copied the scorecard as Markdown.')}
            canCopy={card.sessions.length > 0}
          />
        }
      />
      <div className="relative flex min-h-0 flex-1">
        <div className="min-h-0 min-w-0 flex-1 overflow-auto">
          <div className="flex min-h-full flex-col gap-5 p-4">
            {card.sessions.length === 0 ? (
              <div className="flex flex-1 flex-col *:flex-1"><EmptyState
                icon={<Gauge className="size-5" />}
                title={card.days == null ? 'No finished sessions yet' : `No sessions ${periodPhrase(card.days)}`}
                body={card.days == null ? 'Land or discard a session and it appears here.' : 'Sessions started earlier are in All history.'}
                action={
                  card.days == null ? (
                    <Button icon={<MessagesSquare className="size-4" aria-hidden="true" />} onClick={() => set({ tab: 'sessions' })}>
                      Open sessions
                    </Button>
                  ) : (
                    <Button onClick={() => choosePeriod(null)}>Show all history</Button>
                  )
                }
              /></div>
            ) : (
              <>
                <p className="m-0 text-[13px] text-ink-muted" aria-live="polite">
                  {summaryText(card)}
                  {card.truncated ? ' Only the newest 500 sessions are counted.' : ''}
                </p>
                <AgentsTable card={card} onOpen={open} openKey={evidence?.key ?? null} />
                <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,3fr)_minmax(280px,2fr)]">
                  <AreaMatrix card={card} onOpen={open} openKey={evidence?.key ?? null} />
                  <div className="flex min-w-0 flex-col gap-5">
                    <CompareRuns card={card} onOpen={open} open={evidence?.key === 'compare'} />
                    <Steering card={card} onOpenSession={openSession} />
                  </div>
                </div>
                <Definitions />
              </>
            )}
            {/* The bars stand at the foot of the page, on its right. */}
            <PageEmblem tab="scorecard" large className="mt-auto self-end" />
          </div>
        </div>
        <AnimatePresence>{evidence ? <EvidencePanel key="evidence" evidence={evidence} onClose={closeEvidence} onOpenSession={openSession} /> : null}</AnimatePresence>
      </div>
    </main>
  );
}

const SCORECARD_NOTE = 'Built from the history ADE still has on this machine. Nothing is sent anywhere. Deleted sessions are not counted.';

function HeaderActions({ period, onPeriod, onCopy, canCopy }: { period: ScorePeriod; onPeriod: (p: ScorePeriod) => void; onCopy: () => void; canCopy: boolean }) {
  return (
    <>
      <div role="group" aria-label="Period" className="flex gap-1 rounded-[var(--radius)] border border-line bg-surface-sunken/70 p-1">
        {PERIODS.map((p) => (
          <button
            key={p.label}
            type="button"
            aria-pressed={period === p.value}
            onClick={() => onPeriod(p.value)}
            className={cx(
              'min-h-7 rounded-[var(--radius-small)] px-2.5 text-[12px] transition-colors duration-[var(--motion-fast)] ease-[var(--ease)]',
              period === p.value ? 'bg-accent-tint font-semibold text-ink shadow-[inset_0_0_0_1px_rgb(139_92_246/0.55)]' : 'text-ink-muted hover:bg-surface-raised hover:text-ink',
            )}
          >
            {p.label}
          </button>
        ))}
      </div>
      <Button size="dense" icon={<ClipboardCopy className="size-4" aria-hidden="true" />} onClick={onCopy} disabled={!canCopy}>
        Copy as Markdown
      </Button>
    </>
  );
}

function Section({ title, hint, children, className }: { title: string; hint?: ReactNode; children: ReactNode; className?: string }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className={cx('flex min-w-0 flex-col gap-2', className)}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id={id} className="m-0 text-[13px] font-semibold">
          {title}
        </h2>
        {hint ? <span className="text-[12px] text-ink-muted">{hint}</span> : null}
      </div>
      {children}
    </section>
  );
}

const cellButton =
  'group flex w-full min-h-9 flex-col items-start justify-center gap-1 rounded-[var(--radius-small)] px-2 py-1 text-left tabular-nums transition-colors duration-[var(--motion-fast)] ease-[var(--ease)] hover:bg-surface-raised focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent';

function AgentsTable({ card, onOpen, openKey }: { card: Scorecard; onOpen: (t: EvidenceTarget) => void; openKey: string | null }) {
  const grid = useGrid();
  return (
    <Section title="Agents" hint="Select a number to see the sessions behind it.">
      <div className="overflow-x-auto rounded-[var(--radius-card)] border border-line bg-surface-sunken/40">
        <table className="w-full border-collapse text-[13px]" onKeyDown={grid.onKeyDown}>
          <thead>
            <tr className="border-b border-line text-left">
              <th scope="col" className="px-3 py-2 font-semibold text-ink-muted">
                Agent
              </th>
              {COLUMNS.map((c) => (
                <Tooltip key={c.id} label={c.definition}><th scope="col" className="px-2 py-2 font-semibold whitespace-nowrap text-ink-muted">
                  {c.title}
                </th></Tooltip>
              ))}
            </tr>
          </thead>
          <tbody>
            {card.rows.map((row, r) => (
              <tr key={row.agentId} className="border-b border-line/60 last:border-b-0">
                <th scope="row" className="px-3 py-1.5 text-left align-middle font-semibold whitespace-nowrap">
                  <span className="flex items-center gap-2">
                    {scoreAgent(row.agentId)}
                    {row.few ? <Tooltip label={`Fewer than ${SCORE_FEW} ended sessions: read these numbers as anecdotes.`}><Badge>Few sessions</Badge></Tooltip> : null}
                  </span>
                </th>
                {COLUMNS.map((spec, c) => (
                  <td key={spec.id} className="px-1 py-1 align-middle whitespace-nowrap">
                    <button
                      type="button"
                      data-r={r}
                      data-c={c}
                      tabIndex={grid.tabIndex(r, c)}
                      onFocus={grid.onFocus(r, c)}
                      aria-label={cellLabel(row.agentId, spec, row)}
                      aria-expanded={openKey === `col:${row.agentId}:${spec.id}`}
                      onClick={() => onOpen({ kind: 'col', agentId: row.agentId, column: spec.id })}
                      className={cx(cellButton, openKey === `col:${row.agentId}:${spec.id}` && 'bg-accent-tint shadow-[inset_0_0_0_1px_rgb(139_92_246/0.55)]')}
                    >
                      <CellValue row={row} id={spec.id} />
                    </button>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Section>
  );
}

function CellValue({ row, id }: { row: ScoreRow; id: ScoreColumn }) {
  const text = column(id).value(row);
  const muted = text === '–' || text === 'not reported' || text === 'None ended' || text === 'No claims';
  if (id !== 'landed') return <span className={cx(muted && 'text-ink-muted')}>{text}</span>;
  return (
    <>
      <span className={cx(muted && 'text-ink-muted')}>{text}</span>
      {/* No bar for a small sample: the fraction says enough. */}
      {!row.few && row.landed.of ? (
        <span aria-hidden="true" className="block h-1 w-24 overflow-hidden rounded-full bg-line">
          <span className="block h-full rounded-full bg-accent" style={{ width: `${percent(row.landed)}%` }} />
        </span>
      ) : null}
    </>
  );
}

function AreaMatrix({ card, onOpen, openKey }: { card: Scorecard; onOpen: (t: EvidenceTarget) => void; openKey: string | null }) {
  const grid = useGrid();
  if (!card.areas.length) {
    return (
      <Section title="By area">
        <p className="m-0 rounded-[var(--radius-card)] border border-line px-3 py-3 text-ink-muted">No session in this period changed a file ADE could place in the repository.</p>
      </Section>
    );
  }
  return (
    <Section title="By area" hint="Landed out of ended, per part of the repository.">
      <div className="overflow-x-auto rounded-[var(--radius-card)] border border-line bg-surface-sunken/40">
        <table className="w-full border-collapse text-[13px]" onKeyDown={grid.onKeyDown}>
          <thead>
            <tr className="border-b border-line text-left">
              <th scope="col" className="px-3 py-2 font-semibold text-ink-muted">
                Agent
              </th>
              {card.areas.map((a) => (
                <Tooltip key={a} label={a}><th scope="col" className="max-w-40 truncate px-2 py-2 font-mono text-[12px] font-normal text-ink-muted">
                  {a}
                </th></Tooltip>
              ))}
            </tr>
          </thead>
          <tbody>
            {card.rows.map((row, r) => (
              <tr key={row.agentId} className="border-b border-line/60 last:border-b-0">
                <th scope="row" className="px-3 py-1.5 text-left font-semibold whitespace-nowrap">
                  {scoreAgent(row.agentId)}
                </th>
                {card.areas.map((area, c) => {
                  const cell = card.cells.find((x) => x.agentId === row.agentId && x.area === area);
                  if (!cell) {
                    return (
                      <td key={area} className="px-3 py-1.5 text-ink-muted">
                        <span aria-hidden="true">–</span>
                        <span className="sr-only">No sessions</span>
                      </td>
                    );
                  }
                  const key = `area:${row.agentId}:${area}`;
                  const text = rateText(cell.landed, `${cell.sessionIds.length} open`);
                  const tone = shade(cell.landed, SCORE_FEW);
                  return (
                    <td key={area} className="px-1 py-1 whitespace-nowrap">
                      <button
                        type="button"
                        data-r={r}
                        data-c={c}
                        tabIndex={grid.tabIndex(r, c)}
                        onFocus={grid.onFocus(r, c)}
                        aria-label={`${scoreAgent(row.agentId)} in ${area}, ${cell.landed.of ? `landed ${text}` : `${cell.sessionIds.length} still open`}, show sessions`}
                        aria-expanded={openKey === key}
                        onClick={() => onOpen({ kind: 'area', agentId: row.agentId, area })}
                        className={cx(cellButton, SHADE[tone], tone >= 60 && 'text-accent-ink hover:bg-accent/70', openKey === key && 'shadow-[inset_0_0_0_1px_rgb(196_181_253/0.9)]', !cell.landed.of && 'text-ink-muted')}
                      >
                        {text}
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="m-0 text-[12px] text-ink-muted">Shading starts at {SCORE_FEW} ended sessions in a cell; the words always carry the number.</p>
    </Section>
  );
}

function CompareRuns({ card, onOpen, open }: { card: Scorecard; onOpen: (t: EvidenceTarget) => void; open: boolean }) {
  const summary = compareSummary(card);
  return (
    <Section title="Compare runs" hint="Same prompt, several agents (PL-03).">
      <div className="flex flex-col gap-2 rounded-[var(--radius-card)] border border-line bg-surface-sunken/40 px-3 py-3">
        <p className="m-0">{compareText(summary)}</p>
        {summary.runs ? (
          <Button size="dense" variant="secondary" className="self-start" aria-expanded={open} onClick={() => onOpen({ kind: 'compare' })}>
            Show the runs
          </Button>
        ) : (
          <p className="m-0 text-[12px] text-ink-muted">Start one with Compare agents in the New session dialog to see whose result you keep.</p>
        )}
      </div>
    </Section>
  );
}

function Steering({ card, onOpenSession }: { card: Scorecard; onOpenSession: (id: string) => void }) {
  const byId = useMemo(() => new Map(card.sessions.map((s) => [s.id, s])), [card]);
  const list = card.steering.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
  return (
    <Section title="Needed the most steering" hint="Corrections and undone turns.">
      {list.length ? (
        <ol className="m-0 flex list-none flex-col gap-1.5 p-0">
          {list.map((s, i) => (
            <li key={s.id} className="flex items-center gap-2 rounded-[var(--radius)] border border-line bg-surface-sunken/40 px-2 py-1.5">
              <span aria-hidden="true" className="w-5 shrink-0 text-center font-mono text-[12px] text-ink-muted">
                {i + 1}
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <Tooltip label={s.title}><span className="truncate">
                  {s.title}
                </span></Tooltip>
                <span className="text-[12px] text-ink-muted">
                  {scoreAgent(s.agentId)} · {steeringText(s)} · {OUTCOME_WORD[s.outcome]}
                </span>
              </span>
              <Button size="dense" variant="ghost" aria-label={`Open ${s.title}`} icon={<ArrowUpRight className="size-4" aria-hidden="true" />} onClick={() => onOpenSession(s.id)}>
                Open
              </Button>
            </li>
          ))}
        </ol>
      ) : (
        <p className="m-0 rounded-[var(--radius-card)] border border-line px-3 py-3 text-ink-muted">No session needed a correction or an undo in this period.</p>
      )}
    </Section>
  );
}

function Definitions() {
  return (
    <details className="group rounded-[var(--radius-card)] border border-line bg-surface-sunken/40">
      <summary className="flex min-h-10 cursor-pointer list-none items-center gap-2 px-3 font-semibold focus-visible:outline-2 focus-visible:outline-accent [&::-webkit-details-marker]:hidden">
        <ChevronRight className="size-4 text-ink-muted transition-transform duration-[var(--motion)] ease-[var(--ease)] group-open:rotate-90 motion-reduce:transition-none" aria-hidden="true" />
        How this is counted
      </summary>
      <dl className="m-0 grid grid-cols-1 gap-x-6 gap-y-2 border-t border-line px-3 py-3 text-[13px] md:grid-cols-[max-content_1fr]">
        {COLUMNS.map((c) => (
          <div key={c.id} className="contents">
            <dt className="font-semibold">{c.title}</dt>
            <dd className="m-0 text-ink-muted">{c.definition}</dd>
          </div>
        ))}
        <dt className="font-semibold">By area</dt>
        <dd className="m-0 text-ink-muted">
          The top folder of each changed file, or two levels under apps/ and packages/. Landed sessions count by the files you landed, others by the files the agent edited, deleted or moved. The eight busiest areas are named; the rest are Other.
        </dd>
        <dt className="font-semibold">Few sessions</dt>
        <dd className="m-0 text-ink-muted">Fewer than {SCORE_FEW} ended sessions. No bar or shading is drawn, and nothing is ranked.</dd>
      </dl>
    </details>
  );
}

function EvidencePanel({ evidence, onClose, onOpenSession }: { evidence: Evidence; onClose: () => void; onOpenSession: (id: string) => void }) {
  const heading = useRef<HTMLHeadingElement>(null);
  const reduce = useReducedMotion();
  const id = useId();
  useEffect(() => {
    heading.current?.focus();
  }, [evidence.key]);
  return (
    <motion.aside
      aria-labelledby={id}
      className="flex h-full w-(--rail) max-w-[50%] shrink-0 flex-col border-l border-line bg-surface-raised/40 shadow-[var(--shadow-pop)]"
      initial={reduce ? false : { x: 24, opacity: 0 }}
      animate={{ x: 0, opacity: 1 }}
      exit={reduce ? { opacity: 0, transition: { duration: 0 } } : { x: 24, opacity: 0 }}
      transition={{ duration: reduce ? 0 : 0.16, ease: 'easeOut' }}
    >
      <div className="flex items-start gap-2 border-b border-line px-4 py-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <SectionLabel>Evidence</SectionLabel>
          <h2 id={id} ref={heading} tabIndex={-1} className="m-0 text-[13px] font-semibold outline-none focus-visible:underline">
            {evidence.title}
          </h2>
          <p className="m-0 text-[12px] text-ink-muted">{evidence.note}</p>
        </div>
        <Tooltip label="Close the evidence" shortcut="Esc">
          <Button size="icon" variant="ghost" aria-label="Close the evidence" onClick={onClose}>
            <X className="size-4" aria-hidden="true" />
          </Button>
        </Tooltip>
      </div>
      {evidence.items.length ? (
        <ul aria-label="Sessions" className="m-0 flex min-h-0 flex-1 list-none flex-col gap-1.5 overflow-auto p-3">
          {evidence.items.map(({ session, metric }) => (
            <li key={session.id} className="flex items-center gap-2 rounded-[var(--radius)] border border-line bg-surface-sunken/60 px-2.5 py-2">
              <span className="flex min-w-0 flex-1 flex-col">
                <Tooltip label={session.title}><span className="truncate font-semibold">
                  {session.title}
                </span></Tooltip>
                <span className="text-[12px] text-ink-muted">
                  {dateText(session.createdAt)} · {metric}
                  {metric !== OUTCOME_WORD[session.outcome] && !metric.endsWith(OUTCOME_WORD[session.outcome]) ? ` · ${OUTCOME_WORD[session.outcome]}` : ''}
                </span>
                {session.areas.length ? <span className="truncate font-mono text-[11px] text-ink-muted">{session.areas.join(', ')}</span> : null}
              </span>
              <Button size="dense" variant="secondary" aria-label={`Open ${session.title}`} onClick={() => onOpenSession(session.id)}>
                Open
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="m-0 p-4 text-ink-muted">No sessions.</p>
      )}
    </motion.aside>
  );
}
