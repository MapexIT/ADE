import * as Popover from '@radix-ui/react-popover';
import { Fence, Sparkles } from 'lucide-react';
import { useEffect, useId, useState, type KeyboardEvent } from 'react';
import { Button, cx } from '@ade/ui';
import type { FenceView, Session } from '@ade/contracts';
import { FENCE_NOTE, fenceLabel, isTerminal } from '@ade/session-core';
import { host } from '../../lib/bridge.ts';
import { matchLine, parseFence, useFenceView, useFences } from '../../lib/fence.ts';
import { attempt } from '../../lib/store.ts';
import { shortcut } from '../../lib/shortcuts.ts';
import { inputClass } from '../Modal.tsx';
import { Tooltip } from '../Tooltip.tsx';

/**
 * CN-10: the fence chip in the session header and its popover. A fence is the paths this session may change; it is
 * never a sandbox and stops nothing, so the copy says so and the sandbox badge beside it is unchanged.
 */
export function FenceChip({ session }: { session: Session }) {
  const view = useFenceView(session.id);
  const [open, setOpen] = useState(false);
  const globs = view?.globs.length ?? 0;
  const outsideCount = globs ? (view?.outside.length ?? 0) : 0;
  const ended = isTerminal(session.state);
  if (ended && !globs) return null;
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Tooltip label="Fence" description="The paths this session may change. ADE reports anything outside.">
        <Popover.Trigger asChild>
          <button
            type="button"
            disabled={ended}
            className={cx(
              'inline-flex min-h-7 items-center gap-1.5 rounded-[var(--radius-small)] border px-2 text-[12px] transition-[border-color,background-color] duration-[var(--motion)] ease-[var(--ease)]',
              'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-60',
              outsideCount ? 'border-attention-line bg-attention-tint font-semibold text-attention' : 'border-line bg-surface-raised/50 text-ink-muted hover:border-line-strong hover:text-ink',
            )}
          >
            <Fence className="size-3.5" aria-hidden="true" />
            {fenceLabel(globs, outsideCount)}
          </button>
        </Popover.Trigger>
      </Tooltip>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={6}
          collisionPadding={12}
          aria-label="Fence"
          className="ade-pop z-50 flex w-[26rem] max-w-[calc(100vw-24px)] flex-col gap-3 rounded-[var(--radius)] border border-line bg-[var(--surface-glass)] p-4 shadow-[var(--shadow-pop)] backdrop-blur-xl"
        >
          {open ? <FenceForm session={session} view={view} onDone={() => setOpen(false)} /> : null}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function FenceForm({ session, view, onDone }: { session: Session; view: FenceView | null; onDone: () => void }) {
  const id = useId();
  const [text, setText] = useState(() => (view?.globs ?? []).join('\n'));
  const [tellAgent, setTellAgent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<FenceView | null>(view);
  const { globs, errors } = parseFence(text);
  const draftKey = errors.length ? null : globs.join('\n');

  // The match and overlap lines follow what is typed, before it is saved.
  useEffect(() => {
    if (draftKey === null) return;
    let live = true;
    const t = setTimeout(() => {
      void host
        .call('fence.get', { sessionId: session.id, draft: draftKey ? draftKey.split('\n') : [] })
        .then((v) => live && setPreview(v))
        .catch(() => undefined);
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [draftKey, session.id]);

  const save = async (next: string[]) => {
    setBusy(true);
    const saved = await attempt(() => host.call('fence.set', { sessionId: session.id, globs: next, tellAgent: tellAgent && next.length > 0 }));
    setBusy(false);
    if (saved) {
      useFences.getState().put(session.id, saved);
      onDone();
    }
  };

  const suggest = async () => {
    const out = await attempt(() => host.call('fence.suggest', { sessionId: session.id }));
    if (out) setText(out.globs.join('\n'));
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !errors.length && !busy) {
      e.preventDefault();
      void save(globs);
    }
  };

  const shown = preview ?? { changed: 0, outside: [], overlaps: [] };
  return (
    <div className="flex flex-col gap-3" onKeyDown={onKeyDown}>
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold text-ink">Fence</span>
        <Button size="dense" variant="ghost" onClick={() => void suggest()} icon={<Sparkles className="size-4" aria-hidden="true" />}>
          Suggest
        </Button>
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${id}-globs`} className="text-[12px] font-semibold text-ink-muted">
          May change
        </label>
        <textarea
          id={`${id}-globs`}
          rows={5}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={'packages/git/**\ndocs/*.md'}
          spellCheck={false}
          aria-describedby={`${id}-hint ${id}-status`}
          aria-invalid={errors.length > 0 || undefined}
          className={cx(inputClass, 'w-full py-2 font-mono text-[12px]')}
        />
        <span id={`${id}-hint`} className="text-[12px] text-ink-muted">
          One pattern per line, relative to the repository. * and ? stay within a folder, ** crosses folders, / between folders.
        </span>
      </div>
      <div id={`${id}-status`} aria-live="polite" className="flex flex-col gap-1 text-[12px]">
        {errors.length ? (
          errors.map((e) => (
            <span key={e} className="font-semibold text-attention">
              {e}
            </span>
          ))
        ) : (
          <>
            <span className={cx(globs.length && shown.outside.length ? 'font-semibold text-attention' : 'text-ink-muted')}>{matchLine(shown, globs.length)}</span>
            {globs.length
              ? shown.overlaps.map((o) => (
                  <span key={o.sessionId} className="text-ink">
                    Overlaps {o.title}: <span className="font-mono">{o.with.join(', ')}</span>
                  </span>
                ))
              : null}
          </>
        )}
      </div>
      <label className="flex items-center gap-2 text-[13px] text-ink">
        <input type="checkbox" checked={tellAgent} onChange={(e) => setTellAgent(e.target.checked)} className="size-4 accent-[var(--accent)]" />
        Tell the agent about the fence
      </label>
      <div className="flex flex-wrap justify-end gap-2">
        <Tooltip label="Cancel" shortcut="Esc">
          <Button size="dense" variant="ghost" onClick={onDone}>
            Cancel
          </Button>
        </Tooltip>
        {view?.globs.length ? (
          <Button size="dense" onClick={() => void save([])} disabled={busy}>
            Remove fence
          </Button>
        ) : null}
        <Tooltip label="Save fence" shortcut={shortcut('fence.save').label}>
          <Button size="dense" variant="primary" aria-keyshortcuts={shortcut('fence.save').aria} onClick={() => void save(globs)} disabled={busy || errors.length > 0 || !globs.length} busy={busy}>
            Save fence
          </Button>
        </Tooltip>
      </div>
      <p className="m-0 text-[12px] text-ink-muted">{FENCE_NOTE}</p>
    </div>
  );
}
