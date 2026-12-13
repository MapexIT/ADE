import { Expand, Fence, MessageSquareShare, Undo2 } from 'lucide-react';
import { useState } from 'react';
import { Button, cx } from '@ade/ui';
import { fenceMessage, inFence, nameList, type TimelineItem } from '@ade/session-core';
import { host } from '../../lib/bridge.ts';
import { plural, useFenceView, useFences } from '../../lib/fence.ts';
import { attempt, useStore } from '../../lib/store.ts';
import { Tooltip } from '../Tooltip.tsx';

type Item = Extract<TimelineItem, { kind: 'fence' }>;

const SOURCE_WORDS = { reported: 'Seen in a reported edit', git: 'Seen in Git after the turn' } as const;

/**
 * CN-10: files a turn changed outside the session's fence. Every answer is one press: Put back (after a
 * confirmation, in the session's worktree only), Widen fence, or Tell the agent. Nothing happens on its own.
 */
export function FenceItem({ item, sessionId }: { item: Item; sessionId: string }) {
  const view = useFenceView(sessionId);
  const session = useStore((s) => s.sessions[sessionId]);
  const working = useStore((s) => s.views[sessionId]?.activeTurnId != null);
  const ask = useStore((s) => s.ask);
  const [told, setTold] = useState(false);
  const [busy, setBusy] = useState(false);

  const stillOutside = new Set((view?.outside ?? []).map((o) => o.path.toLowerCase()));
  const restored = new Set(item.restored);
  const open = item.paths.map((p) => p.path).filter((p) => !restored.has(p) && (!view || stillOutside.has(p.toLowerCase())));
  // Case is ignored here: the host decides the real rule, and this only picks the words for the result.
  const covered = view && view.globs.length ? item.paths.filter((p) => !restored.has(p.path) && inFence(p.path, view.globs, true)) : [];
  const names = item.paths.map((p) => p.path);
  const bySource = (['reported', 'git'] as const).map((source) => ({ source, paths: item.paths.filter((p) => p.source === source).map((p) => p.path) })).filter((s) => s.paths.length);

  const putBackReason = session?.inPlace ? 'This session works in your checkout, so ADE does not put files back for it.' : working || session?.state === 'working' ? 'Wait until the turn ends' : undefined;

  const putBack = () =>
    ask({
      title: `Put back ${plural(open.length, 'file')}?`,
      body: `Put back ${plural(open.length, 'file')} to how they were when turn ${item.turnIndex + 1} started? This changes the session's worktree, not your checkout.`,
      confirmLabel: 'Put back',
      onConfirm: async () => {
        setBusy(true);
        const next = await attempt(() => host.call('fence.restore', { sessionId, turnId: item.turnId, paths: open.slice(0, 50) }));
        setBusy(false);
        if (next) useFences.getState().put(sessionId, next);
      },
    });

  const widen = async () => {
    const globs = [...(view?.globs ?? [])];
    for (const p of open) if (!globs.includes(p)) globs.push(p);
    if (globs.length > 20) {
      useStore.getState().toast('A fence holds at most 20 patterns. Open the fence and use a folder pattern instead.', 'danger');
      return;
    }
    setBusy(true);
    const next = await attempt(() => host.call('fence.set', { sessionId, globs, tellAgent: false }));
    setBusy(false);
    if (next) useFences.getState().put(sessionId, next);
  };

  const tell = async () => {
    setBusy(true);
    const sent = await attempt(() => host.call('sessions.queue', { sessionId, content: [{ type: 'text', text: fenceMessage(view?.globs ?? [], open) }], origin: 'fence' }));
    setBusy(false);
    if (sent) setTold(true);
  };

  const results = [item.restored.length ? `Put back ${plural(item.restored.length, 'file')}` : null, covered.length ? 'Fence widened' : null, told ? 'Message queued' : null].filter(Boolean);

  return (
    <section
      role="region"
      aria-label="Outside the fence"
      className={cx('ade-fence flex flex-col gap-2 rounded-[var(--radius)] border p-3', open.length ? 'border-attention-line bg-attention-tint' : 'border-line bg-surface')}
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Fence className={cx('size-4 shrink-0', open.length ? 'text-attention' : 'text-accent-soft')} aria-hidden="true" />
        <span className="font-semibold">Outside the fence:</span>
        <span className="min-w-0 font-mono text-[12px] break-all">{nameList(names, 3, item.more)}</span>
      </div>
      <ul className="m-0 flex list-none flex-col gap-0.5 p-0 text-[12px] text-ink-muted">
        {bySource.map((s) => (
          <li key={s.source}>
            {SOURCE_WORDS[s.source]}: <span className="font-mono break-all">{nameList(s.paths, 5)}</span>
          </li>
        ))}
      </ul>
      {results.length ? <div className="font-semibold text-ink">{results.join(' · ')}</div> : null}
      {open.length ? (
        <div className="flex flex-wrap gap-2">
          <Tooltip label={putBackReason}><Button size="dense" onClick={putBack} disabled={busy || !!putBackReason} icon={<Undo2 className="size-4" aria-hidden="true" />}>
            Put back
          </Button></Tooltip>
          <Button size="dense" onClick={() => void widen()} disabled={busy} icon={<Expand className="size-4" aria-hidden="true" />}>
            Widen fence
          </Button>
          <Button size="dense" onClick={() => void tell()} disabled={busy || told} icon={<MessageSquareShare className="size-4" aria-hidden="true" />}>
            Tell the agent
          </Button>
          {putBackReason ? <span className="self-center text-[12px] text-ink-muted">Put back: {putBackReason.replace(/\.$/, '')}.</span> : null}
        </div>
      ) : null}
    </section>
  );
}
