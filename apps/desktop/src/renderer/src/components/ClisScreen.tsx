import { useCallback, useEffect, useRef, useState } from 'react';
import { Gauge, RefreshCw, SquareChevronRight } from 'lucide-react';
import { Button, PageHeader, cx } from '@ade/ui';
import { AGENT_LABELS, CLI_LIMITS_ASKABLE, CLI_STATUS_REFRESH_SETTING, DEFAULT_CLI_STATUS_REFRESH_SECONDS, readCliStatusRefresh, type AgentId, type CliLimits, type CliLimitWindow } from '@ade/contracts';
import { host } from '../lib/bridge.ts';
import { useStore } from '../lib/store.ts';
import { PAGES } from '../lib/pages.ts';
import { useUsage, useUsageView } from '../lib/usage.ts';
import { useQuota, useNow } from '../lib/quota.ts';
import { followInstalls, useInstalls } from '../lib/agent-install.ts';
import { followGitHubStatus, useGitHubStatus } from '../lib/github-status.ts';
import { agoText, leftText, limitsNote, pageActive, refreshLine, resetText, tightest } from '../lib/cli-page.ts';
import { CliRow, GitHubCliRow } from './CliStatus.tsx';
import { UsageCard } from './UsagePanel.tsx';
import { RemoteClis } from './remote/RemoteClis.tsx';
import { PageEmblem } from './ambient/PageEmblem.tsx';

/**
 * ST-09: the CLIs page. Every coding CLI ADE knows: ready or not, its version and path, its plan limits as the CLI
 * itself reports them (Codex `/status`, Claude Code `/usage`), and ADE's own count of what it used. While the page is
 * open and ADE has focus it refreshes every N seconds (Settings, General); in the background it asks nothing.
 */
export function ClisScreen() {
  const agents = useStore((s) => s.agents);
  const refreshAgents = useStore((s) => s.refreshAgents);
  const view = useUsageView();
  const now = useNow(1000);
  const [seconds, setSeconds] = useState(DEFAULT_CLI_STATUS_REFRESH_SECONDS);
  const [limits, setLimits] = useState<CliLimits[] | null>(null);
  const [lastAt, setLastAt] = useState<number | null>(null);
  const [active, setActive] = useState(() => pageActive(document));
  const [checking, setChecking] = useState(false);
  const mounted = useRef(true);

  useEffect(() => followInstalls(), []);
  useEffect(() => followGitHubStatus(), []);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // Only while ADE is shown and has focus: a page left open in the background asks no CLI anything.
  useEffect(() => {
    const look = () => setActive(pageActive(document));
    window.addEventListener('focus', look);
    window.addEventListener('blur', look);
    document.addEventListener('visibilitychange', look);
    return () => {
      window.removeEventListener('focus', look);
      window.removeEventListener('blur', look);
      document.removeEventListener('visibilitychange', look);
    };
  }, []);

  /** One refresh: the period (it may have changed in Settings), ADE's usage and limits, and each CLI's own limits. */
  const refresh = useCallback(async (maxAgeSeconds: number) => {
    const stored = await host.call('settings.get', { key: CLI_STATUS_REFRESH_SETTING }).catch(() => null);
    const period = readCliStatusRefresh(stored?.value);
    await Promise.all([
      useUsage.getState().reload(),
      useQuota.getState().reload(),
      host
        .call('clis.limits', { maxAgeSeconds })
        .then((l) => mounted.current && setLimits(l))
        .catch(() => undefined),
    ]);
    if (!mounted.current) return;
    setLastAt(Date.now());
    setSeconds(period);
  }, []);

  const loadedOnce = useRef(false);
  useEffect(() => {
    if (!active) {
      // Opened while ADE is in the background (a shortcut from another window): show it once, then wait for focus.
      if (!loadedOnce.current) {
        loadedOnce.current = true;
        void refresh(seconds);
      }
      return;
    }
    loadedOnce.current = true;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      await refresh(seconds);
      if (!stopped) timer = setTimeout(() => void tick(), seconds * 1000);
    };
    void tick();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [active, seconds, refresh]);

  const checkAgain = async () => {
    setChecking(true);
    await refreshAgents(true).catch(() => undefined);
    await Promise.all([useInstalls.getState().loadPlans(), useGitHubStatus.getState().load(true), refresh(0)]);
    if (mounted.current) setChecking(false);
  };

  const real = agents.filter((a) => a.id !== 'fake');
  // The CLIs that can say what is left of their plan first, then the ready ones, then the rest.
  const rank = (a: (typeof agents)[number]) => (CLI_LIMITS_ASKABLE.includes(a.id) ? 0 : a.health === 'not-installed' ? 2 : 1);
  const shown = (real.length ? real : agents).slice().sort((a, b) => rank(a) - rank(b));
  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader
        title="CLIs"
        icon={<SquareChevronRight className="size-5" />}
        description={PAGES.find((p) => p.tab === 'clis')?.description}
        actions={
          <div className="flex items-center gap-3">
            <PageEmblem tab="clis" />
            <span className={cx('text-[12px]', active ? 'text-ink-muted' : 'font-semibold text-ink')} role="status" data-testid="clis-refresh">
              {refreshLine(lastAt, now.getTime(), seconds, active)}
            </span>
            <Button size="dense" busy={checking} onClick={() => void checkAgain()} icon={<RefreshCw className="size-4" aria-hidden="true" />}>
              Check again
            </Button>
          </div>
        }
      />
      <div className="min-h-0 flex-1 overflow-auto p-4">
        <RemoteClis active={active} wide />
        <ul className="m-0 grid list-none grid-cols-1 items-start gap-4 p-0 xl:grid-cols-2" aria-label="Coding CLIs">
          {shown.map((a) => {
            const usage = view?.agents.find((u) => u.agentId === a.id) ?? null;
            const own = limits?.find((l) => l.agent === a.id) ?? null;
            return (
              <li key={a.id} className="flex flex-col gap-3 rounded-[var(--radius-card)] border border-line bg-surface-raised/30 p-3" data-testid={`clis-${a.id}`}>
                <ul className="m-0 list-none p-0">
                  <CliRow agent={a} />
                </ul>
                {a.path ? (
                  <p className="m-0 truncate font-mono text-[11px] text-ink-muted" data-testid={`clis-path-${a.id}`}>
                    {a.path}
                  </p>
                ) : null}
                {CLI_LIMITS_ASKABLE.includes(a.id) ? <LimitsCard agent={a.id} limits={limits ? own : null} now={now} /> : null}
                {!CLI_LIMITS_ASKABLE.includes(a.id) && a.health !== 'not-installed' ? (
                  <p className="m-0 text-[12px] text-ink-muted">{a.label} has no command ADE can ask for its plan limits; ADE learns of a limit only when a turn stops on one.</p>
                ) : null}
                {usage && a.health !== 'not-installed' ? <UsageCard usage={usage} now={now} plan={own} /> : null}
              </li>
            );
          })}
        </ul>
        <ul className="m-0 mt-4 list-none p-0">
          <GitHubCliRow />
        </ul>
      </div>
    </div>
  );
}

/** What the CLI itself says is left of its plan, window by window. */
function LimitsCard({ agent, limits, now }: { agent: AgentId; limits: CliLimits | null; now: Date }) {
  const note = limitsNote(limits);
  const low = tightest(limits);
  const label = AGENT_LABELS[agent];
  return (
    <section className="flex flex-col gap-2 rounded-[var(--radius-small)] border border-line bg-surface/60 px-3 py-2" aria-label={`${label} plan limits`} data-testid={`clis-limits-${agent}`}>
      <header className="flex items-center gap-2">
        <Gauge className="size-4 shrink-0 text-accent-soft" aria-hidden="true" />
        <h3 className="m-0 text-[13px] font-semibold">Plan limits</h3>
        {limits?.plan ? <span className="text-[12px] text-ink-muted">{limits.plan} plan</span> : null}
        {low ? (
          <span className="ml-auto text-[12px] font-semibold text-accent-soft" data-testid={`clis-tightest-${agent}`}>
            {leftText(low)} at most
          </span>
        ) : null}
      </header>
      {limits?.state === 'ok' && limits.windows.length ? (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {limits.windows.map((w) => (
            <WindowRow key={w.label} w={w} now={now} />
          ))}
        </ul>
      ) : null}
      {note ? <p className="m-0 text-[12px] text-ink-muted">{note}</p> : null}
      {limits?.extra ? <p className="m-0 text-[12px] text-ink-muted">{limits.extra}</p> : null}
      {limits ? (
        <p className="m-0 text-[11px] text-ink-muted" data-testid={`clis-limits-at-${agent}`}>
          According to the CLI, asked {agoText(limits.at, now.getTime())}
        </p>
      ) : null}
    </section>
  );
}

function WindowRow({ w, now }: { w: CliLimitWindow; now: Date }) {
  const used = w.usedPercent;
  const reset = resetText(w.resetsAt, now);
  return (
    <li className="flex flex-col gap-1">
      <div className="flex items-baseline gap-2 text-[12px]">
        <span className="font-semibold">{w.label}</span>
        <span className="text-ink" data-testid="clis-left">
          {leftText(w)}
        </span>
        {reset ? <span className="ml-auto text-ink-muted">{reset}</span> : null}
      </div>
      {used !== null ? (
        <div
          role="meter"
          aria-label={`${w.label}: ${leftText(w)}`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(100 - used)}
          className="h-1.5 overflow-hidden rounded-full bg-surface-sunken"
        >
          <div className="h-full rounded-full bg-accent transition-[width] duration-200 ease-out motion-reduce:transition-none" style={{ width: `${Math.max(0, 100 - used)}%` }} />
        </div>
      ) : null}
    </li>
  );
}
