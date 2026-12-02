import { Copy, GitMerge } from 'lucide-react';
import { useState } from 'react';
import { Button, cx } from '@ade/ui';
import type { DriftFinding } from '@ade/contracts';
import type { TimelineItem } from '@ade/session-core';
import { openIntegrate, useSessionDrift } from '../../lib/drift.ts';
import { DriftCompare } from '../integrate/DriftCompare.tsx';

type Item = Extract<TimelineItem, { kind: 'drift' }>;

/**
 * PL-12: the card the first time drift is found for this session, one per turn. It tells the supervisor, never the
 * agent: Compare opens the read-only diff, Open Integrate shows every finding with Tell and Intended.
 */
export function DriftItem({ item, sessionId }: { item: Item; sessionId: string }) {
  const { findings } = useSessionDrift(sessionId);
  const [comparing, setComparing] = useState<DriftFinding | null>(null);
  const listed = item.findingIds.map((id) => findings.find((f) => f.id === id)).filter((f): f is DriftFinding => !!f);
  const open = listed.filter((f) => f.state !== 'intended');
  const first = listed[0] ?? null;
  const more = item.findingIds.length - 1;
  const state = !listed.length ? 'No longer found' : !open.length ? 'Marked as intended' : null;
  return (
    <section role="region" aria-label="Drift found" className={cx('ade-fence flex flex-col gap-2 rounded-[var(--radius)] border p-3', open.length ? 'border-attention-line bg-attention-tint' : 'border-line bg-surface')}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Copy className={cx('size-4 shrink-0', open.length ? 'text-attention' : 'text-accent-soft')} aria-hidden="true" />
        <span className="font-semibold">Drift found: {item.summary}</span>
      </div>
      {more > 0 ? <span className="text-[12px] text-ink-muted">{more === 1 ? 'And 1 more finding.' : `And ${more} more findings.`}</span> : null}
      {state ? <span className="text-[12px] font-semibold text-ink">{state}</span> : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="dense" disabled={!first} icon={<Copy className="size-4" aria-hidden="true" />} onClick={() => first && setComparing(first)}>
          Compare
        </Button>
        <Button size="dense" icon={<GitMerge className="size-4" aria-hidden="true" />} onClick={() => openIntegrate()}>
          Open Integrate
        </Button>
      </div>
      <DriftCompare finding={comparing} onClose={() => setComparing(null)} />
    </section>
  );
}
