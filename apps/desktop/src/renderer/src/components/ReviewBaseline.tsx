import { ChevronRight, CircleAlert, CircleHelp, History, Repeat, RotateCcw, ScanSearch, SendHorizontal, X } from 'lucide-react';
import { Button, cx } from '@ade/ui';
import type { BaselineCheck, BaselineRow, BaselineSettings, BaselineView, Session } from '@ade/contracts';
import { baselineLine, claimResultLine, isLive, rowNote } from '@ade/session-core';
import { useEffect, useState } from 'react';
import { host } from '../lib/bridge.ts';
import { fillComposer, progressLine, reloadBaseline, reuseLine, useBaseline, useBaselineStore } from '../lib/baseline.ts';
import { joinPath } from '../lib/format.ts';
import { attempt, useStore } from '../lib/store.ts';

/** RV-20 Baseline: did a failing check fail before the session? The words carry every state; violet only marks. */

const ICON = 'size-4 shrink-0 text-accent-soft';

function VerdictIcon({ verdict }: { verdict: BaselineCheck['verdict'] }) {
  if (verdict === 'new' || verdict === 'mixed') return <CircleAlert className={ICON} aria-hidden="true" />;
  if (verdict === 'before' || verdict === 'same-exit') return <History className={ICON} aria-hidden="true" />;
  return <CircleHelp className={ICON} aria-hidden="true" />;
}

const GROUPS = [
  { key: 'added', title: 'New in this session' },
  { key: 'before', title: 'Failed before' },
  { key: 'fixed', title: 'Fixed by this session' },
] as const;

function ProblemRows({ session, check }: { session: Session; check: BaselineCheck }) {
  const openEditor = useStore((s) => s.openEditor);
  const open = (row: BaselineRow) => {
    if (row.path && session.worktreePath) openEditor(joinPath(session.worktreePath, row.path), session.id, row.line ?? undefined);
  };
  return (
    <div className="flex flex-col gap-1.5 pl-6">
      {GROUPS.map(({ key, title }) => {
        const rows = check.fresh[key];
        if (!rows.length) return null;
        return (
          <div key={key} className="flex flex-col gap-0.5">
            <span className="text-[12px] font-semibold text-ink">
              {title} ({rows.length})
            </span>
            <ul className="m-0 flex list-none flex-col gap-0.5 p-0" aria-label={title}>
              {rows.map((row, i) => {
                const note = rowNote(row, key);
                const where = `${row.path ?? '(no file)'}${row.line ? `:${row.line}` : ''}`;
                return (
                  <li key={`${row.fingerprint}-${i}`} className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                    {row.path && session.worktreePath && key !== 'fixed' ? (
                      <button type="button" onClick={() => open(row)} className="font-mono text-[12px] break-all text-accent-soft underline-offset-2 hover:underline">
                        {where}
                      </button>
                    ) : (
                      <span className="font-mono text-[12px] break-all text-ink-muted">{where}</span>
                    )}
                    <span className="min-w-0 break-words text-ink">{row.text}</span>
                    {note ? <span className="text-[12px] text-ink-muted">({note})</span> : null}
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
    </div>
  );
}

/** Under one failed check in Review's Checks section: the question, the progress or the verdict. */
export function BaselineUnderCheck({ session, view, check }: { session: Session; view: BaselineView; check: BaselineCheck }) {
  const [working, setWorking] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const locked = view.readOnly || !view.baseCommit;
  const busyTurn = isLive(session.state);
  const act = async (label: string, work: () => Promise<unknown>) => {
    setWorking(label);
    await attempt(work);
    setWorking(null);
    void reloadBaseline(session.id);
  };
  const runBase = (force: boolean) => act(force ? 'again' : 'base', () => host.call('baseline.run', { sessionId: session.id, configIds: [check.configId], force }));

  if (check.state !== 'idle') {
    return (
      <div className="flex flex-wrap items-center gap-2 pl-1" role="status">
        <ScanSearch className={ICON} aria-hidden="true" />
        <span className="text-ink">{progressLine(check, view.waiting)}</span>
        <Button size="dense" variant="ghost" icon={<X className="size-4" aria-hidden="true" />} onClick={() => void act('cancel', () => host.call('baseline.cancel', { sessionId: session.id }))}>
          Cancel
        </Button>
      </div>
    );
  }

  if (!check.base) {
    return (
      <div className="flex flex-wrap items-center gap-2 pl-1">
        <History className={ICON} aria-hidden="true" />
        <span className="text-ink">Did it fail before the session?</span>
        <Button size="dense" icon={<ScanSearch className="size-4" aria-hidden="true" />} busy={working === 'base'} disabled={locked || !!working} onClick={() => void runBase(false)}>
          Check the base
        </Button>
        <span className="text-[12px] text-ink-muted">Runs it at the session&apos;s base commit. Keeps a copy of the base for 30 minutes.</span>
      </div>
    );
  }

  const line = baselineLine(check, view.baseCommit);
  const counted = check.fresh.added.length + check.fresh.before.length + check.fresh.fixed.length;
  return (
    <div className="flex flex-col gap-1.5 pl-1">
      <div className="flex flex-wrap items-center gap-2">
        <VerdictIcon verdict={check.verdict} />
        <span className="font-semibold text-ink">{line || 'Checked on the base'}</span>
      </div>
      <div className="flex flex-wrap items-center gap-2 pl-6 text-[12px] text-ink-muted">
        <span>{reuseLine(check.base)}</span>
        <Button size="dense" variant="ghost" icon={<RotateCcw className="size-4" aria-hidden="true" />} busy={working === 'again'} disabled={locked || !!working} onClick={() => void runBase(true)}>
          Run the base again
        </Button>
        <Button
          size="dense"
          variant="ghost"
          icon={<Repeat className="size-4" aria-hidden="true" />}
          busy={working === 'here'}
          disabled={locked || busyTurn || !!working}
          onClick={() => void act('here', () => host.call('baseline.rerunHere', { sessionId: session.id, configId: check.configId }))}
        >
          {working === 'here' ? 'Running here…' : 'Run again here'}
        </Button>
        {counted ? (
          <button type="button" aria-expanded={expanded} onClick={() => setExpanded((e) => !e)} className="flex items-center gap-1 text-accent-soft underline-offset-2 hover:underline">
            <ChevronRight className={cx('size-4 transition-transform duration-150 ease-out motion-reduce:transition-none', expanded && 'rotate-90')} aria-hidden="true" />
            {expanded ? 'Hide the problems' : `Show the problems (${counted})`}
          </button>
        ) : null}
      </div>
      {check.verdict === 'unknown' && check.base.detail ? (
        <pre className="m-0 ml-6 max-h-40 overflow-auto rounded-[var(--radius)] bg-surface-sunken p-2 font-mono text-[11.5px] whitespace-pre-wrap">{check.base.detail}</pre>
      ) : null}
      {expanded ? <ProblemRows session={session} check={check} /> : null}
    </div>
  );
}

/** In the Checks section header: one button for every failing check that has no base result yet. */
export function BaselineAllButton({ session, view, failing }: { session: Session; view: BaselineView; failing: string[] }) {
  const [working, setWorking] = useState(false);
  const todo = view.checks.filter((c) => failing.includes(c.configId) && !c.base && c.state === 'idle');
  if (failing.length < 2 || todo.length < 2) return null;
  return (
    <Button
      size="dense"
      icon={<ScanSearch className="size-4" aria-hidden="true" />}
      busy={working}
      disabled={view.readOnly || working}
      onClick={() => {
        setWorking(true);
        void attempt(() => host.call('baseline.run', { sessionId: session.id, configIds: todo.map((c) => c.configId), force: false })).then((v) => {
          setWorking(false);
          if (v) useBaselineStore.getState().put(session.id, v);
        });
      }}
    >
      Check the base for all ({todo.length})
    </Button>
  );
}

/** Beside "Send failures to the agent": only the new problems, into the message box for the user to edit. */
export function SendNewFailuresButton({ session, view }: { session: Session; view: BaselineView }) {
  const toast = useStore((s) => s.toast);
  const any = view.checks.some((c) => (c.verdict === 'new' || c.verdict === 'mixed') && (c.fresh.added.length || c.verdict === 'new'));
  if (!any) return null;
  return (
    <Button
      size="dense"
      icon={<SendHorizontal className="size-4" aria-hidden="true" />}
      onClick={() =>
        void attempt(() => host.call('baseline.prompt', { sessionId: session.id })).then((r) => {
          if (!r) return;
          if (r.text) fillComposer(session.id, r.text);
          else toast('No check has new failures.');
        })
      }
    >
      Send only the new failures
    </Button>
  );
}

/** Per workspace, in the Choose checks list. Off by default: every failing check then costs a base run. */
export function BaselineAutoSetting({ workspaceId }: { workspaceId: string }) {
  const [settings, setSettings] = useState<BaselineSettings>({ auto: false });
  useEffect(() => {
    let live = true;
    void host
      .call('baseline.settings.get', { workspaceId })
      .then((s) => live && setSettings(s))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [workspaceId]);
  return (
    <label className="flex min-h-9 items-center gap-2">
      <input
        type="checkbox"
        checked={settings.auto}
        onChange={(e) => {
          const next = { auto: e.target.checked };
          setSettings(next);
          void attempt(() => host.call('baseline.settings.set', { workspaceId, settings: next }));
        }}
        className="size-4 accent-[var(--accent)]"
      />
      Check the base whenever a check fails
      <span className="text-[12px] text-ink-muted">(uses CPU; keeps a copy of the base for 30 minutes)</span>
    </label>
  );
}

/**
 * RV-16 receipt, RV-20: one line when the turn's closing message says a failure was there before the session, with
 * Check it. After the base run it reads "Confirmed for lint: fails on the base too" or "Not confirmed for ...".
 */
export function BaselineClaimLine({ sessionId, turnIndex }: { sessionId: string; turnIndex: number }) {
  const view = useBaseline(sessionId);
  const session = useStore((s) => s.sessions[sessionId] ?? null);
  const [message, setMessage] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const claim = view?.claims.find((c) => c.turnIndex === turnIndex);
  if (!view || !claim || !session) return null;
  const running = view.checks.some((c) => c.state !== 'idle');

  const checkIt = async () => {
    setWorking(true);
    setMessage(null);
    try {
      const settings = await host.call('checks.settings', { workspaceId: session.workspaceId });
      if (!settings.configIds.length) {
        setMessage('Choose checks first (Review, Checks).');
        return;
      }
      if (!view.checks.length) {
        const results = await attempt(() => host.call('checks.run', { sessionId }));
        if (!results) return;
        if (results.every((r) => r.exitCode === 0)) {
          setMessage('Every check passes here, so there is nothing to compare.');
          void reloadBaseline(sessionId);
          return;
        }
      }
      const v = await attempt(() => host.call('baseline.run', { sessionId, configIds: [], force: false }));
      if (v) useBaselineStore.getState().put(sessionId, v);
    } finally {
      setWorking(false);
    }
  };

  return (
    <div className="flex flex-col gap-1 border-t border-line pt-2">
      <q className="min-w-0 break-words text-[12px] text-ink-muted">{claim.quote}</q>
      <div className="flex flex-wrap items-center gap-2">
        <History className={ICON} aria-hidden="true" />
        <span className="text-ink">The agent says a failure was there before the session</span>
        {claim.results.length === 0 || claim.results.some((r) => r.confirmed === null) ? (
          <Button size="dense" icon={<ScanSearch className="size-4" aria-hidden="true" />} busy={working || running} disabled={working || running || view.readOnly} onClick={() => void checkIt()}>
            {running ? 'Checking the base…' : 'Check it'}
          </Button>
        ) : null}
      </div>
      {claim.results.length ? (
        <ul className="m-0 flex list-none flex-col gap-0.5 p-0 pl-6">
          {claim.results.map((r) => (
            <li key={r.name} className={cx(r.confirmed === false ? 'font-semibold text-ink' : 'text-ink-muted')}>
              {claimResultLine(r)}
            </li>
          ))}
        </ul>
      ) : null}
      {message ? (
        <span className="pl-6 text-ink-muted" role="status">
          {message}
        </span>
      ) : null}
    </div>
  );
}
