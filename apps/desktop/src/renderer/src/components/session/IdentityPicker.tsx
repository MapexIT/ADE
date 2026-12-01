import * as Popover from '@radix-ui/react-popover';
import { Shapes } from 'lucide-react';
import { useId, useState, type FormEvent } from 'react';
import { Button, cx } from '@ade/ui';
import { MARK_FILL_LABELS, MARK_SHAPE_LABELS, SESSION_NAME_MAX, type MarkFill, type MarkShape, type Session } from '@ade/contracts';
import { baseSessionName, MARK_FILLS, MARK_SHAPES, monogram } from '@ade/session-core';
import { host } from '../../lib/bridge.ts';
import { attempt, useStore } from '../../lib/store.ts';
import { useSessionIdentities, useSessionIdentity } from '../../lib/session-identity.ts';
import { inputClass } from '../Modal.tsx';
import { MarkGlyph, SessionMark } from '../SessionMark.tsx';
import { Tooltip } from '../Tooltip.tsx';

/**
 * PL-11: Rename and Change mark, from the session header. A small popover with the name and a grid of the 24
 * marks; marks other live sessions hold say so, but can still be chosen.
 */
export function IdentityPicker({ session }: { session: Session }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Tooltip label="Rename or change mark" description="The name and mark this session shows everywhere">
        <Popover.Trigger asChild>
          <Button size="dense" variant="ghost" icon={<Shapes className="size-4" aria-hidden="true" />}>
            Rename
          </Button>
        </Popover.Trigger>
      </Tooltip>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={6}
          collisionPadding={12}
          aria-label="Rename or change mark"
          className="ade-pop z-50 flex w-[24rem] max-w-[calc(100vw-24px)] flex-col gap-3 rounded-[var(--radius)] border border-line bg-[var(--surface-glass)] p-4 shadow-[var(--shadow-pop)] backdrop-blur-xl"
        >
          {open ? <IdentityForm session={session} onDone={() => setOpen(false)} /> : null}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function IdentityForm({ session, onDone }: { session: Session; onDone: () => void }) {
  const id = useId();
  const current = useSessionIdentity(session.id);
  const all = useSessionIdentities();
  const sessions = useStore((s) => s.sessions);
  const [name, setName] = useState(session.identity?.name ?? '');
  const [shape, setShape] = useState<MarkShape>(current?.shape ?? 'circle');
  const [fill, setFill] = useState<MarkFill>(current?.fill ?? 'solid');
  const derived = baseSessionName({ ...session, identity: undefined });
  const preview = name.trim() || derived;
  // Marks other live sessions of this workspace hold, by "shape/fill".
  const heldBy = new Map<string, string>();
  for (const s of Object.values(sessions)) {
    if (s.id === session.id || s.state === 'landed' || s.state === 'discarded') continue;
    const other = all.get(s.id);
    if (other) heldBy.set(`${other.shape}/${other.fill}`, other.name);
  }
  const save = async (e?: FormEvent) => {
    e?.preventDefault();
    const ok = await attempt(() => host.call('sessions.setIdentity', { sessionId: session.id, shape, fill, name: name.trim() || null }));
    if (ok) {
      useStore.getState().upsertSession(ok);
      onDone();
    }
  };
  return (
    <form onSubmit={(e) => void save(e)} className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <SessionMark shape={shape} fill={fill} monogram={monogram(preview)} size="md" />
        <span className="min-w-0 truncate font-semibold">{preview}</span>
      </div>
      <label htmlFor={`${id}-name`} className="text-[12px] font-semibold text-ink-muted">
        Name
      </label>
      <input
        id={`${id}-name`}
        value={name}
        maxLength={SESSION_NAME_MAX}
        onChange={(e) => setName(e.target.value)}
        placeholder={derived}
        className={inputClass}
        autoFocus
      />
      <p className="m-0 text-[12px] text-ink-muted">Leave it empty to use the work item, the first prompt or the branch.</p>
      <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
        <legend className="mb-1 text-[12px] font-semibold text-ink-muted">Mark</legend>
        <div role="radiogroup" aria-label="Fill" className="flex gap-1">
          {MARK_FILLS.map((f) => (
            <button
              key={f}
              type="button"
              role="radio"
              aria-checked={fill === f}
              onClick={() => setFill(f)}
              className={cx(
                'flex min-h-8 flex-1 items-center justify-center gap-1.5 rounded-[var(--radius-small)] border text-[12px] transition-[border-color,background-color] duration-[var(--motion)] ease-[var(--ease)]',
                'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
                fill === f ? 'border-accent bg-accent-tint font-semibold text-ink' : 'border-line text-ink-muted hover:border-line-strong hover:text-ink',
              )}
            >
              <MarkGlyph shape="circle" fill={f} size={12} />
              {MARK_FILL_LABELS[f]}
            </button>
          ))}
        </div>
        <div role="radiogroup" aria-label="Shape" className="grid grid-cols-4 gap-1">
          {MARK_SHAPES.map((s) => {
            const taken = heldBy.get(`${s}/${fill}`);
            return (
              <button
                key={s}
                type="button"
                role="radio"
                aria-checked={shape === s}
                aria-label={`${MARK_SHAPE_LABELS[s]}${taken ? `, also used by ${taken}` : ''}`}
                title={taken ? `Also used by ${taken}` : MARK_SHAPE_LABELS[s]}
                onClick={() => setShape(s)}
                className={cx(
                  'flex min-h-11 flex-col items-center justify-center gap-0.5 rounded-[var(--radius-small)] border text-[11px] transition-[border-color,background-color] duration-[var(--motion)] ease-[var(--ease)]',
                  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
                  shape === s ? 'border-accent bg-accent-tint text-ink' : 'border-line text-ink-muted hover:border-line-strong hover:text-ink',
                )}
              >
                <MarkGlyph shape={s} fill={fill} size={16} />
                <span>{taken ? 'In use' : MARK_SHAPE_LABELS[s]}</span>
              </button>
            );
          })}
        </div>
      </fieldset>
      <div className="flex justify-end gap-2">
        <Button size="dense" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button size="dense" variant="primary" type="submit">
          Save
        </Button>
      </div>
    </form>
  );
}
