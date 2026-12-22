import { Activity, Hourglass } from 'lucide-react';
import { useEffect, useState } from 'react';
import { AGENT_LABELS, USAGE_REPORTING, type CliLimits, type CliUsage, type UsageDay, type UsageTotals } from '@ade/contracts';
import {
  costFigure,
  limitWords,
  liveContextText,
  STATE_LABELS,
  tokenFigure,
  tokensShort,
  costText,
  windowName,
  NOT_REPORTED,
  clockText,
  usageReadout,
} from '@ade/session-core';
import { Button, cx } from '@ade/ui';
import { Modal } from './Modal.tsx';
import { SessionLabel } from './SessionMark.tsx';
import { FillBar } from './session/ContextChip.tsx';
import { useNow } from '../lib/quota.ts';
import { openUsage, useCliUsage, useUsage, useUsageView } from '../lib/usage.ts';
import { useStore } from '../lib/store.ts';
import { host } from '../lib/bridge.ts';
import { Tooltip } from './Tooltip.tsx';

/**
 * ST-08: the Usage panel. One card per installed CLI with today, the current limit window, the limit status in words,
 * the live sessions with their context fill and the last 7 days, as each agent reported them. Updated live from the
 * host's `usage.changed` push. Opened from the CLIs popover, the readout beside the context chip and the palette.
 */
export function UsagePanel() {
  const open = useUsage((s) => s.open);
  const setOpen = useUsage((s) => s.setOpen);
  const view = useUsageView();
  const now = useNow(15_000);
  // ST-09: what each CLI itself says about its plan, so the limit line matches its /usage or /status.
  const [plans, setPlans] = useState<CliLimits[] | null>(null);
  useEffect(() => {
    if (!open) return;
    let live = true;
    void host
      .call('clis.limits', { maxAgeSeconds: 60 })
      .then((l) => live && setPlans(l))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [open]);
  return (
    <Modal
      open={open}
      onOpenChange={setOpen}
      wide
      title="Usage by CLI"
      description="What each coding CLI reported to ADE on this machine, today, in its current limit window and over 7 days. Nothing here leaves the machine."
      icon={<Activity className="size-5 text-accent-soft" aria-hidden="true" />}
    >
      {!view ? (
        <p className="m-0 text-ink-muted">Reading usage…</p>
      ) : !view.agents.length ? (
        <p className="m-0 text-ink-muted">No coding CLI is installed.</p>
      ) : (
        <div className="grid gap-3 lg:grid-cols-2" data-testid="usage-cards" aria-live="polite" aria-relevant="text">
          {view.agents.map((u) => (
            <UsageCard key={u.agentId} usage={u} now={now} plan={plans?.find((p) => p.agent === u.agentId) ?? null} />
          ))}
        </div>
      )}
      <p className="m-0 mt-4 text-[12px] text-ink-muted">
        Counted from sessions run in ADE, as each agent reported them; work done in a CLI outside ADE is not included. Times are
        according to the agent. &quot;Not reported&quot; means the agent sent no number, never zero.
      </p>
    </Modal>
  );
}

export function UsageCard({ usage: u, now, plan = null }: { usage: CliUsage; now: Date; plan?: CliLimits | null }) {
  const label = AGENT_LABELS[u.agentId];
  const words = limitWords(u, now, undefined, plan);
  const w = u.window;
  const windowStart = w?.resetsAt && w.minutes ? new Date(Date.parse(w.resetsAt) - w.minutes * 60_000) : null;
  return (
    <section className="flex flex-col gap-3 rounded-[var(--radius-card)] border border-line bg-surface-raised/40 p-4" aria-label={`${label} usage`} data-testid={`usage-${u.agentId}`}>
      <header className="flex items-baseline gap-2">
        <h3 className="m-0 text-[13px] font-semibold">{label}</h3>
        <span className="text-[12px] text-ink-muted" data-testid={`usage-live-count-${u.agentId}`}>
          {u.live.length ? `${u.live.length} live ${u.live.length === 1 ? 'session' : 'sessions'} now` : 'No live sessions'}
        </span>
      </header>
      <div
        className={cx('flex flex-col gap-0.5 rounded-[var(--radius-small)] px-2.5 py-1.5 text-[12px]', words.limited ? 'border border-attention-line bg-attention-tint text-attention' : 'bg-surface-sunken/60')}
        data-testid={`usage-limit-${u.agentId}`}
      >
        <span className={cx('flex items-center gap-1.5', words.limited && 'font-semibold')}>
          <Hourglass className="size-3.5 shrink-0" aria-hidden="true" />
          {words.line}
        </span>
        {words.note ? <span className="text-ink-muted">{words.note}</span> : null}
      </div>
      <table className="w-full border-collapse text-[12px]">
        <caption className="sr-only">{label}: today and the current limit window</caption>
        <thead>
          <tr className="text-left text-ink-muted">
            <th scope="col" className="py-1 font-normal">
              <span className="sr-only">Measure</span>
            </th>
            <th scope="col" className="py-1 font-semibold text-ink">
              Today
            </th>
            <th scope="col" className="py-1 font-semibold text-ink">
              {w ? `${capital(windowName(w.window))} window${windowStart ? ` since ${clockText(windowStart)}` : ''}` : 'Limit window'}
            </th>
          </tr>
        </thead>
        <tbody>
          <Row name="Tokens in" today={tokenFigure(u.today.input, u.today.partialTokens)} win={windowCell(u, (t) => tokenFigure(t.input, t.partialTokens))} testId={`usage-in-${u.agentId}`} />
          <Row name="Tokens out" today={tokenFigure(u.today.output, u.today.partialTokens)} win={windowCell(u, (t) => tokenFigure(t.output, t.partialTokens))} testId={`usage-out-${u.agentId}`} />
          <Row name="Cached" today={tokenFigure(u.today.cached, u.today.partialTokens)} win={windowCell(u, (t) => tokenFigure(t.cached, t.partialTokens))} />
          <Row name="Cost" today={costCell(u, u.today)} win={windowCell(u, (t) => costCell(u, t))} testId={`usage-cost-${u.agentId}`} />
          <Row name="Turns" today={String(u.today.turns)} win={windowCell(u, (t) => String(t.turns))} testId={`usage-turns-${u.agentId}`} />
          <Row name="Sessions" today={String(u.today.sessions)} win={windowCell(u, (t) => String(t.sessions))} />
        </tbody>
      </table>
      <LiveSessions usage={u} />
      <History usage={u} />
    </section>
  );
}

const capital = (s: string) => `${s.charAt(0).toUpperCase()}${s.slice(1)}`;

/** Cost only when the agent reports it: otherwise "Not reported" even with no turns. */
function costCell(u: CliUsage, t: UsageTotals): string {
  if (!USAGE_REPORTING[u.agentId].cost && t.cost === 0) return NOT_REPORTED;
  return costFigure(t);
}

function windowCell(u: CliUsage, pick: (t: UsageTotals) => string): string {
  if (!u.window) return USAGE_REPORTING[u.agentId].limitWindows ? 'None reported yet' : NOT_REPORTED;
  return u.window.totals ? pick(u.window.totals) : NOT_REPORTED;
}

function Row({ name, today, win, testId }: { name: string; today: string; win: string; testId?: string }) {
  const muted = (v: string) => v === NOT_REPORTED || v === 'None reported yet';
  return (
    <tr className="border-t border-line">
      <th scope="row" className="py-1 pr-2 text-left font-normal text-ink-muted">
        {name}
      </th>
      <td className={cx('py-1 pr-2 tabular-nums', muted(today) && 'text-ink-muted')} data-testid={testId}>
        {today}
      </td>
      <td className={cx('py-1 tabular-nums', muted(win) && 'text-ink-muted')}>{win}</td>
    </tr>
  );
}

function LiveSessions({ usage: u }: { usage: CliUsage }) {
  const selectSession = useStore((s) => s.selectSession);
  const setTab = useStore((s) => s.setTab);
  const workspaceId = useStore((s) => s.workspaceId);
  const setOpen = useUsage((s) => s.setOpen);
  if (!u.live.length) return null;
  return (
    <div className="flex flex-col gap-1">
      <h4 className="m-0 text-[12px] font-semibold">Live now</h4>
      <ul className="m-0 flex list-none flex-col gap-1 p-0">
        {u.live.map((s) => {
          const fill = s.contextUsed !== null && s.contextSize ? Math.min(100, Math.round((s.contextUsed / s.contextSize) * 100)) : null;
          const here = s.workspaceId === workspaceId;
          return (
            <li key={s.sessionId} className="flex items-center gap-2 text-[12px]" data-testid={`usage-live-${s.sessionId}`}>
              {here ? (
                <button
                  type="button"
                  aria-label={`Open ${s.title} in Sessions`}
                  className="min-w-0 flex-1 truncate rounded-[var(--radius-small)] text-left hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                  onClick={() => {
                    setOpen(false);
                    selectSession(s.sessionId);
                    setTab('sessions');
                  }}
                >
                  <SessionLabel sessionId={s.sessionId} fallback={s.title} />
                </button>
              ) : (
                <Tooltip label="In another workspace"><span className="min-w-0 flex-1 truncate">
                  <SessionLabel sessionId={s.sessionId} fallback={s.title} />
                </span></Tooltip>
              )}
              <span className="text-ink-muted">{STATE_LABELS[s.state]}</span>
              <span className="tabular-nums text-ink-muted" data-testid={`usage-context-${s.sessionId}`}>
                {liveContextText(s)}
              </span>
              {fill !== null ? <FillBar percent={fill} className="w-12" /> : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

const dayName = (day: string, today: string) => (day === today ? 'Today' : new Date(`${day}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'short' }));
const dayLong = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });

/** Seven bars of tokens per day in violet shades (today the strongest), with the numbers in words and a table view. */
function History({ usage: u }: { usage: CliUsage }) {
  const [asTable, setAsTable] = useState(false);
  const label = AGENT_LABELS[u.agentId];
  const today = u.history.at(-1)?.day ?? '';
  const max = Math.max(1, ...u.history.map((d) => d.tokens ?? 0));
  const summary = u.history.map((d) => `${dayLong(d.day)}: ${dayFigure(d)}`).join('; ');
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between">
        <h4 className="m-0 text-[12px] font-semibold">Last 7 days, tokens</h4>
        <Button size="dense" variant="ghost" aria-pressed={asTable} onClick={() => setAsTable((v) => !v)}>
          {asTable ? 'Show as a chart' : 'Show as a table'}
        </Button>
      </div>
      {asTable ? (
        <table className="w-full border-collapse text-[12px]" data-testid={`usage-history-table-${u.agentId}`}>
          <caption className="sr-only">{label}: the last 7 days</caption>
          <thead>
            <tr className="text-left text-ink-muted">
              <th scope="col" className="py-1 font-normal">Day</th>
              <th scope="col" className="py-1 font-normal">Tokens</th>
              <th scope="col" className="py-1 font-normal">Cost</th>
              <th scope="col" className="py-1 font-normal">Turns</th>
            </tr>
          </thead>
          <tbody>
            {u.history.map((d) => (
              <tr key={d.day} className="border-t border-line">
                <th scope="row" className="py-1 text-left font-normal">
                  {dayLong(d.day)}
                </th>
                <td className="py-1 tabular-nums">{d.tokens === null ? NOT_REPORTED : tokensShort(d.tokens)}</td>
                <td className="py-1 tabular-nums">{d.cost === null || (!USAGE_REPORTING[u.agentId].cost && d.cost === 0) ? NOT_REPORTED : costText(d.cost)}</td>
                <td className="py-1 tabular-nums">{d.turns}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <figure className="m-0" role="img" aria-label={`${label}, tokens over the last 7 days. ${summary}`} data-testid={`usage-history-${u.agentId}`}>
          <div className="flex h-24 items-end gap-1.5" aria-hidden="true">
            {u.history.map((d) => {
              const h = d.tokens ? Math.max(4, Math.round((d.tokens / max) * 72)) : 0;
              const isToday = d.day === today;
              return (
                <div key={d.day} className="flex min-w-0 flex-1 flex-col items-center gap-1">
                  <span className="truncate text-[11px] tabular-nums text-ink-muted">{d.tokens === null ? '–' : d.tokens ? tokensShort(d.tokens) : ''}</span>
                  <span
                    className={cx(
                      'w-full rounded-t-[3px] transition-[height] duration-[var(--motion)] ease-[var(--ease)] motion-reduce:transition-none',
                      d.tokens === null ? 'h-1 border border-dashed border-line' : isToday ? 'bg-accent' : 'bg-accent/45',
                    )}
                    style={d.tokens === null ? undefined : { height: `${h}px` }}
                  />
                  <span className={cx('text-[11px]', isToday ? 'font-semibold text-ink' : 'text-ink-muted')}>{dayName(d.day, today)}</span>
                </div>
              );
            })}
          </div>
        </figure>
      )}
    </div>
  );
}

function dayFigure(d: UsageDay): string {
  if (d.tokens === null) return `${d.turns} ${d.turns === 1 ? 'turn' : 'turns'}, tokens not reported`;
  return `${tokensShort(d.tokens)} tokens in ${d.turns} ${d.turns === 1 ? 'turn' : 'turns'}`;
}

/**
 * ST-08: the one-line readout beside the context chip for the active session's CLI ("Claude Code today: 182k tokens
 * · $1.20"); it opens the Usage panel.
 */
export function UsageReadout({ agentId }: { agentId: CliUsage['agentId'] }) {
  const u = useCliUsage(agentId);
  if (!u) return null;
  const text = usageReadout(u);
  return (
    <Tooltip label="Usage" description="What this CLI reported today across ADE. Opens the usage of every CLI.">
      <button
        type="button"
        onClick={openUsage}
        aria-label={`${text}. Show usage by CLI`}
        data-testid="usage-readout"
        className="inline-flex min-h-7 items-center gap-1.5 rounded-[var(--radius-small)] border border-line bg-surface-raised/50 px-2 text-[12px] text-ink-muted transition-[border-color,color] duration-[var(--motion)] ease-[var(--ease)] hover:border-line-strong hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      >
        <Activity className="size-3.5" aria-hidden="true" />
        <span>{text}</span>
      </button>
    </Tooltip>
  );
}
