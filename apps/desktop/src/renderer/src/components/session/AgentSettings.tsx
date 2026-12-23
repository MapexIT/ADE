import * as Popover from '@radix-ui/react-popover';
import { ChevronDown, SlidersHorizontal } from 'lucide-react';
import { cx } from '@ade/ui';
import type { AgentOption, Session } from '@ade/contracts';
import { DEFAULT_SETTINGS, strategyFor } from '@ade/reasoning';
import { useId, useState } from 'react';
import { host } from '../../lib/bridge.ts';
import { optionSummary } from '../../lib/agent-options.ts';
import { useComposer } from '../../lib/composer.ts';
import { agentLabel } from '../../lib/format.ts';
import { useEditedOptions } from '../../lib/model-lists.ts';
import { useAgentSettingsUi } from '../../lib/session-tools.ts';
import { attempt, useStore, EMPTY } from '../../lib/store.ts';
import { Switch } from '../Switch.tsx';
import { Tooltip } from '../Tooltip.tsx';
import { ReasoningPicker } from './ReasoningPicker.tsx';

/**
 * WA-19: the agent's own settings for this session (model, effort, fast mode...) and how ADE prepares prompts, behind one
 * button that says what is set. Only what the agent offers is shown, and what it answers is what the button says.
 */
export function AgentSettings({ session }: { session: Session }) {
  const options = useEditedOptions(session.agentId, useStore((s) => s.views[session.id]?.options ?? EMPTY)); // ST-09
  const method = useComposer((c) => c.states[session.id]?.reasoning.method ?? DEFAULT_SETTINGS.method);
  const open = useAgentSettingsUi((u) => u.open === session.id);
  const setOpen = useAgentSettingsUi((u) => u.setOpen);
  const agent = agentLabel(session.agentId);
  const summary = [...optionSummary(options), ...(method === 'io' ? [] : [strategyFor(method).label])];
  return (
    <Popover.Root open={open} onOpenChange={(o) => setOpen(o ? session.id : null)}>
      <Tooltip label="Agent settings" description={`Model, effort and the other settings ${agent} offers, and how prompts are prepared.`}>
        <Popover.Trigger asChild>
          <button
            type="button"
            data-testid="agent-settings"
            aria-label={`Agent settings: ${summary.join(', ') || 'none reported'}`}
            className="inline-flex min-h-9 min-w-0 max-w-72 items-center gap-1.5 rounded-[var(--radius)] border border-line bg-surface px-3 text-ink transition-[border-color,background-color] duration-[var(--motion)] ease-[var(--ease)] hover:border-line-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            <SlidersHorizontal className="size-4 shrink-0 text-ink-muted" aria-hidden="true" />
            <span className="truncate">{summary.join(' · ') || 'Agent settings'}</span>
            <ChevronDown className="size-3.5 shrink-0 text-ink-muted" aria-hidden="true" />
          </button>
        </Popover.Trigger>
      </Tooltip>
      <Popover.Portal>
        <Popover.Content
          side="top"
          align="start"
          sideOffset={6}
          collisionPadding={12}
          aria-label="Agent settings"
          className="ade-pop z-50 flex max-h-[var(--radix-popover-content-available-height)] w-[24rem] max-w-[calc(100vw-24px)] flex-col gap-4 overflow-auto rounded-[var(--radius)] border border-line bg-[var(--surface-glass)] p-4 shadow-[var(--shadow-pop)] backdrop-blur-xl"
        >
          <section className="flex flex-col gap-3" aria-label={`${agent} settings`}>
            <span className="font-semibold text-ink">{agent}</span>
            {options.length ? (
              options.map((o) => <OptionRow key={o.id} sessionId={session.id} option={o} />)
            ) : (
              <p className="m-0 text-[12px] text-ink-muted">{agent} has not offered any settings. They show once the agent has started.</p>
            )}
          </section>
          <section className="flex flex-col gap-2 border-t border-line pt-3" aria-label="Prompt preparation">
            <span className="font-semibold text-ink">Prompt preparation</span>
            <p className="m-0 text-[12px] text-ink-muted">IO sends your words as written. The others have agents think first.</p>
            <ReasoningPicker sessionId={session.id} agent={agent} />
          </section>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function OptionRow({ sessionId, option }: { sessionId: string; option: AgentOption }) {
  const id = useId();
  const [busy, setBusy] = useState(false);
  const set = async (value: string | boolean) => {
    setBusy(true);
    await attempt(() => host.call('sessions.setOption', { sessionId, optionId: option.id, value }));
    setBusy(false);
  };
  const model = option.category === 'model';
  const chosen = option.choices.find((c) => c.value === option.value);
  // What the chosen value means says more than what the setting is.
  const hint = chosen?.description ?? option.description;
  const groups = [...new Set(option.choices.map((c) => c.group))];
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between gap-3">
        <label htmlFor={id} className="shrink-0 text-ink">
          {option.name}
        </label>
        {typeof option.value === 'boolean' ? (
          <Switch id={id} checked={option.value} disabled={busy} onCheckedChange={(v) => void set(v)} aria-describedby={hint ? `${id}-hint` : undefined} />
        ) : (
          <select
            id={id}
            value={option.value}
            disabled={busy}
            onChange={(e) => void set(e.target.value)}
            aria-describedby={hint ? `${id}-hint` : undefined}
            className={cx('min-h-9 w-56 min-w-0 rounded-[var(--radius)] border border-line-control bg-surface px-3 text-ink', busy && 'opacity-60')}
          >
            {groups.map((g) => {
              const list = option.choices
                .filter((c) => c.group === g)
                .map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.name}
                  </option>
                ));
              return g ? (
                <optgroup key={g} label={g}>
                  {list}
                </optgroup>
              ) : (
                list
              );
            })}
          </select>
        )}
      </div>
      {hint ? (
        <p id={`${id}-hint`} className="m-0 text-[12px] text-ink-muted">
          {hint}
        </p>
      ) : null}
      {model ? <p className="m-0 text-[12px] text-ink-muted">Is a model missing? Add it in Settings, CLIs.</p> : null}
    </div>
  );
}
