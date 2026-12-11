import { useId, useMemo, useState } from 'react';
import { Button } from '@ade/ui';
import type { TerritoryView } from '@ade/contracts';
import { forecast } from '@ade/session-core';
import { Play } from 'lucide-react';
import { useStore } from '../../lib/store.ts';
import { forecastLine, parsePatterns } from '../../lib/territory.ts';
import { inputClass } from '../Modal.tsx';
import { SessionLabel } from '../SessionMark.tsx';

/**
 * PL-15: forecast a session's ground before starting it. The pattern uses fence syntax; the answer lists live
 * sessions changing files there or fenced there, plan tasks not yet started and landings not yet committed, or says
 * "Free ground". "Start session here" opens New session with the patterns as the session's fence.
 */
export function ForecastBox({ view }: { view: TerritoryView }) {
  const id = useId();
  const [text, setText] = useState('');
  const { globs, error } = useMemo(() => parsePatterns(text), [text]);
  const hits = useMemo(() => forecast(globs, view.owners, view.caseInsensitive), [globs, view]);
  const ownerOf = (ownerId: string) => view.owners.find((o) => o.id === ownerId);
  return (
    <section aria-labelledby={`${id}-title`} className="flex flex-col gap-2 border-b border-line pb-4" data-testid="territory-forecast">
      <h2 id={`${id}-title`} className="m-0 text-[13px] font-semibold">
        Forecast
      </h2>
      <label htmlFor={`${id}-input`} className="text-[12px] text-ink-muted">
        Where would the next session work? Fence patterns, separated by commas.
      </label>
      <input
        id={`${id}-input`}
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="src/payments/**"
        spellCheck={false}
        autoComplete="off"
        className={`${inputClass} font-mono`}
        aria-describedby={`${id}-result`}
        aria-invalid={!!error || undefined}
      />
      <div id={`${id}-result`} role="status" aria-live="polite" className="text-[12px]">
        {error ? (
          <p className="m-0 font-semibold text-ink">{error}</p>
        ) : !globs.length ? null : hits.length ? (
          <ul className="m-0 flex list-none flex-col gap-1.5 p-0" aria-label="What this ground meets">
            {hits.map((h) => {
              const o = ownerOf(h.ownerId);
              return (
                <li key={h.ownerId} className="flex flex-col gap-0.5">
                  {o?.sessionId && o.type === 'session' ? <SessionLabel sessionId={o.sessionId} fallback={o.title} className="font-semibold" /> : <span className="font-semibold">{o?.title ?? h.ownerId}</span>}
                  <span className="text-ink-muted">{forecastLine(h)}</span>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="m-0 font-semibold text-accent-soft">Free ground</p>
        )}
      </div>
      <Button size="dense" variant="primary" className="self-start" icon={<Play className="size-4" aria-hidden="true" />} disabled={!globs.length || !!error} onClick={() => useStore.getState().set({ newSession: { fence: globs } })}>
        Start session here
      </Button>
    </section>
  );
}
