import { Check, Copy, FileSearch, MessageSquareShare } from 'lucide-react';
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Badge, Button, cx, SectionLabel } from '@ade/ui';
import type { DriftFinding, DriftView } from '@ade/contracts';
import { driftCountText, driftSentence, DRIFT_WORDS } from '@ade/session-core';
import { groupDrift, markIntended, noDriftText, tellAgent, useDrift } from '../../lib/drift.ts';
import { peekTarget } from '../../lib/peek.ts';
import { useSessionIdentities } from '../../lib/session-identity.ts';
import { SessionLabel } from '../SessionMark.tsx';
import { DriftCompare } from './DriftCompare.tsx';

const TOKEN = '\u0001';

/** The row's sentence with each session written as its mark and name (Peek works on it). */
function DriftText({ finding }: { finding: DriftFinding }) {
  const sentence = driftSentence(finding, (id) => (id ? `${TOKEN}${id}${TOKEN}` : 'the repository'));
  const parts = sentence.split(TOKEN);
  return (
    <span className="min-w-0">
      {parts.map((part, i): ReactNode =>
        i % 2 === 1 ? (
          <span key={i} {...peekTarget(part)} className="inline-flex align-middle">
            <SessionLabel sessionId={part} nameClassName="font-semibold text-ink" />
          </span>
        ) : (
          <Fragment key={i}>{part}</Fragment>
        ),
      )}
    </span>
  );
}

const STATE_TONE: Record<DriftFinding['state'], 'accent' | undefined> = { new: 'accent', 'changed-since': 'accent', intended: undefined };

/**
 * One finding: kind, both sessions, the measure and the places, its state in words, and the actions. Compare (or
 * "Open existing code"), one Tell button per session (drafts only) and Intended.
 */
export function DriftRow({ finding, view, compact = false, onCompare }: { finding: DriftFinding; view: DriftView | null; compact?: boolean; onCompare: (f: DriftFinding) => void }) {
  const names = useSessionIdentities();
  const [busy, setBusy] = useState<string | null>(null);
  const sessions = [finding.a.sessionId, finding.b.sessionId].filter((x): x is string => !!x);
  const working = sessions.filter((id) => view?.sessions.find((s) => s.id === id)?.stillWorking);
  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    await fn();
    setBusy(null);
  };
  return (
    <li
      className={cx('ade-item-in flex min-h-[52px] flex-wrap items-center gap-x-3 gap-y-1.5 rounded-[var(--radius)] border px-3 py-2', finding.state === 'intended' ? 'border-line bg-surface' : 'border-line bg-surface-sunken')}
      data-drift-finding={finding.id}
    >
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[13px] text-ink">
          <span className="font-semibold">{DRIFT_WORDS.kinds[finding.kind]}</span>
          <span aria-hidden="true">·</span>
          <DriftText finding={finding} />
        </span>
        <span className="flex flex-wrap items-center gap-2 text-[12px] text-ink-muted">
          <Badge tone={STATE_TONE[finding.state]}>{DRIFT_WORDS.states[finding.state]}</Badge>
          {working.length ? <span>{working.map((id) => `${names.get(id)?.name ?? 'Session'}: ${DRIFT_WORDS.stillWorking}`).join(' · ')}</span> : null}
          {finding.kind === 'removed-used' && finding.places.length ? <span className="font-mono">{finding.places.map((p) => `${p.path}:${p.line}`).join(', ')}</span> : null}
        </span>
      </div>
      <div className={cx('flex flex-wrap items-center gap-1.5', compact ? 'w-full' : '')}>
        <Button size="dense" icon={finding.b.sessionId === null ? <FileSearch className="size-4" aria-hidden="true" /> : <Copy className="size-4" aria-hidden="true" />} onClick={() => onCompare(finding)}>
          {finding.b.sessionId === null ? 'Open existing code' : 'Compare'}
        </Button>
        {sessions.map((id) => {
          const name = names.get(id)?.name ?? 'session';
          return (
            <Button
              key={id}
              size="dense"
              busy={busy === id}
              icon={<MessageSquareShare className="size-4" aria-hidden="true" />}
              aria-label={`Tell ${name}: draft a message in its message box. Nothing is sent.`}
              onClick={() => void run(id, () => tellAgent(finding.id, id))}
            >
              Tell {name}
            </Button>
          );
        })}
        {finding.state !== 'intended' ? (
          <Button size="dense" variant="ghost" busy={busy === 'intended'} icon={<Check className="size-4" aria-hidden="true" />} onClick={() => void run('intended', () => markIntended(finding.id, sessions[0]!))}>
            Intended
          </Button>
        ) : null}
      </div>
    </li>
  );
}

/**
 * PL-12: the Drift section on Integrate, above the fit matrix. Hidden with fewer than two candidates. Findings most
 * lines first; the ones marked Intended under a fold. The count is announced once per pass.
 */
export function DriftSection({ workspaceId }: { workspaceId: string }) {
  const view = useDrift(workspaceId);
  const names = useSessionIdentities();
  const [comparing, setComparing] = useState<DriftFinding | null>(null);
  const { open, intended } = useMemo(() => groupDrift(view?.findings ?? []), [view]);
  const [announce, setAnnounce] = useState('');
  const lastAt = useRef<string | null>(null);
  useEffect(() => {
    if (!view?.at || view.at === lastAt.current) return;
    lastAt.current = view.at;
    setAnnounce(driftCountText(open.length));
  }, [view?.at, open.length]);
  if (!view || view.sessions.length < 2) return null;
  return (
    <section aria-label={DRIFT_WORDS.section} className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <SectionLabel>{DRIFT_WORDS.section}</SectionLabel>
        <span className="text-[12px] font-semibold text-ink" data-testid="drift-count">
          {open.length}
        </span>
      </div>
      <p role="status" aria-live="polite" className="sr-only">
        {announce}
      </p>
      {open.length ? (
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0" aria-label="Drift findings">
          {open.map((f) => (
            <DriftRow key={f.id} finding={f} view={view} onCompare={setComparing} />
          ))}
        </ul>
      ) : (
        <p className="m-0 text-[13px] text-ink">{noDriftText(view.sessions.length)}</p>
      )}
      {intended.length ? (
        <details className="text-[13px]">
          <summary className="cursor-pointer text-ink-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
            {DRIFT_WORDS.states.intended} ({intended.length})
          </summary>
          <ul className="ade-fade-in m-0 mt-1.5 flex list-none flex-col gap-1.5 p-0">
            {intended.map((f) => (
              <DriftRow key={f.id} finding={f} view={view} onCompare={setComparing} />
            ))}
          </ul>
        </details>
      ) : null}
      {view.skipped.length ? (
        <p className="m-0 text-[12px] text-ink-muted">{view.skipped.map((s) => `${names.get(s.sessionId)?.name ?? 'Session'}: ${DRIFT_WORDS.skipped[s.reason]}`).join(' · ')}</p>
      ) : null}
      <p className="m-0 text-[12px] text-ink-muted">
        {DRIFT_WORDS.honest} {DRIFT_WORDS.languages}
      </p>
      <DriftCompare finding={comparing} onClose={() => setComparing(null)} />
    </section>
  );
}
