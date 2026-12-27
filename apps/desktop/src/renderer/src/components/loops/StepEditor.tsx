import { LOOP_LIMITS, type LoopAgent, type LoopChoices, type LoopMetric, type LoopStep } from '@ade/contracts';
import { isAgentStep } from '@ade/session-core';
import { Button } from '@ade/ui';
import { ArrowDown, ArrowUp, Plus, Trash2, X } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { agentLabel } from '../../lib/format.ts';
import { commandLine, commandWords } from '../../lib/loop-recipes.ts';
import { inputClass } from '../Modal.tsx';
import { Tooltip } from '../Tooltip.tsx';
import { KIND_ICONS } from './LoopTrack.tsx';

const field = `${inputClass} min-h-9`;
const label = 'flex min-w-0 flex-col gap-1 text-[12px] text-ink-muted';
const KIND_WORDS: Record<LoopStep['kind'], string> = { work: 'Works and changes files', review: 'Reads only, ends with a verdict', check: 'ADE runs a command', backlog: 'Done when every box is ticked' };

function AgentRow({ value, index, choices, onChange, onRemove }: { value: LoopAgent; index: number; choices: LoopChoices; onChange: (a: LoopAgent) => void; onRemove: (() => void) | null }) {
  const agent = choices.agents.find((a) => a.agentId === value.agentId);
  const models = agent?.models ?? [];
  const known = !value.modelId || models.some((m) => m.id === value.modelId);
  return (
    <div role="group" aria-label={`CLI ${index + 1}`} className="flex flex-wrap items-end gap-2">
      <label className={`${label} w-48`}>
        CLI
        <select aria-label="CLI" className={field} value={value.agentId} onChange={(e) => onChange({ agentId: e.target.value as LoopAgent['agentId'], modelId: null })}>
          {choices.agents.map((a) => (
            <option key={a.agentId} value={a.agentId} disabled={!!a.reason && a.agentId !== value.agentId}>
              {a.label}
              {a.reason ? ` (${a.reason})` : ''}
            </option>
          ))}
        </select>
      </label>
      <label className={`${label} w-72`}>
        Model
        <select aria-label="Model" className={field} value={value.modelId ?? ''} disabled={!models.length && known} onChange={(e) => onChange({ ...value, modelId: e.target.value || null })}>
          <option value="">{models.length ? 'Its default' : 'Its default (start it once to choose)'}</option>
          {!known ? <option value={value.modelId!}>{value.modelId} (no longer offered)</option> : null}
          {models.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </select>
      </label>
      {onRemove ? (
        <Tooltip label="Remove this CLI">
          <Button size="icon" variant="ghost" aria-label={`Remove ${agentLabel(value.agentId)} from the step`} icon={<X className="size-4" aria-hidden="true" />} onClick={onRemove} />
        </Tooltip>
      ) : null}
    </div>
  );
}

function CommandField({ value, onChange, suggestions }: { value: string[]; onChange: (argv: string[]) => void; suggestions: LoopChoices['checks'] }) {
  const [text, setText] = useState(() => commandLine(value));
  const id = useId();
  useEffect(() => setText((t) => (commandLine(commandWords(t)) === commandLine(value) ? t : commandLine(value))), [value]);
  return (
    <label className={`${label} min-w-60 flex-1`}>
      Command
      <input
        className={`${field} font-mono`}
        list={id}
        placeholder="npm test"
        spellCheck={false}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          onChange(commandWords(e.target.value));
        }}
      />
      <datalist id={id}>
        {suggestions.map((c) => (
          <option key={c.id} value={commandLine(c.command)}>
            {c.name}
          </option>
        ))}
      </datalist>
    </label>
  );
}

function MetricFields({ value, onChange }: { value: LoopMetric; onChange: (m: LoopMetric) => void }) {
  return (
    <div className="flex flex-wrap items-end gap-2">
      <label className={`${label} w-36`}>
        Better is
        <select aria-label="Better is" className={field} value={value.better} onChange={(e) => onChange({ ...value, better: e.target.value as LoopMetric['better'] })}>
          <option value="lower">Lower</option>
          <option value="higher">Higher</option>
        </select>
      </label>
      <label className={`${label} w-36`}>
        Target (optional)
        <input type="number" step="any" className={field} placeholder="As good as it gets" value={value.target ?? ''} onChange={(e) => onChange({ ...value, target: e.target.value === '' ? null : Number(e.target.value) })} />
      </label>
      <label className={`${label} w-36`}>
        Smallest gain
        <input type="number" step="any" min={0} className={field} value={value.minChange} onChange={(e) => onChange({ ...value, minChange: Math.max(0, Number(e.target.value) || 0) })} />
      </label>
      <label className={`${label} min-w-48 flex-1`}>
        Where the number is (optional)
        <input className={`${field} font-mono`} spellCheck={false} placeholder="Empty: the last number printed" value={value.pattern} onChange={(e) => onChange({ ...value, pattern: e.target.value })} />
      </label>
    </div>
  );
}

/** PL-22: one step of a recipe: who or what it is, and what it is told. */
export function StepEditor({ step, index, count, choices, onChange, onMove, onRemove }: { step: LoopStep; index: number; count: number; choices: LoopChoices; onChange: (s: LoopStep) => void; onMove: (by: -1 | 1) => void; onRemove: () => void }) {
  const Icon = KIND_ICONS[step.kind];
  return (
    <li className="ade-item-in flex flex-col gap-3 rounded-[var(--radius-card)] border border-line bg-surface-sunken/50 p-3" data-testid="loop-step">
      <div className="flex flex-wrap items-center gap-2">
        <Icon className="size-4 shrink-0 text-accent-soft" aria-hidden="true" />
        <input aria-label={`Name of step ${index + 1}`} className={`${field} w-48 font-semibold`} maxLength={60} value={step.name} onChange={(e) => onChange({ ...step, name: e.target.value })} />
        <span className="min-w-0 flex-1 text-[12px] text-ink-muted">{KIND_WORDS[step.kind]}</span>
        <Tooltip label="Move up">
          <Button size="icon" variant="ghost" aria-label={`Move ${step.name} up`} disabled={index === 0} icon={<ArrowUp className="size-4" aria-hidden="true" />} onClick={() => onMove(-1)} />
        </Tooltip>
        <Tooltip label="Move down">
          <Button size="icon" variant="ghost" aria-label={`Move ${step.name} down`} disabled={index === count - 1} icon={<ArrowDown className="size-4" aria-hidden="true" />} onClick={() => onMove(1)} />
        </Tooltip>
        <Tooltip label="Remove the step">
          <Button size="icon" variant="ghost" aria-label={`Remove ${step.name}`} disabled={count === 1} icon={<Trash2 className="size-4" aria-hidden="true" />} onClick={onRemove} />
        </Tooltip>
      </div>
      {isAgentStep(step) ? (
        <>
          <div className="flex flex-col gap-2">
            {step.agents.map((a, i) => (
              <AgentRow key={i} value={a} index={i} choices={choices} onChange={(next) => onChange({ ...step, agents: step.agents.map((x, j) => (j === i ? next : x)) })} onRemove={step.agents.length > 1 ? () => onChange({ ...step, agents: step.agents.filter((_, j) => j !== i) }) : null} />
            ))}
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <Button
              size="dense"
              icon={<Plus className="size-4" aria-hidden="true" />}
              disabled={step.agents.length >= LOOP_LIMITS.agents}
              onClick={() => {
                const next = choices.agents.find((a) => !a.reason && !step.agents.some((x) => x.agentId === a.agentId)) ?? choices.agents.find((a) => !a.reason) ?? choices.agents[0];
                if (next) onChange({ ...step, agents: [...step.agents, { agentId: next.agentId, modelId: null }] });
              }}
            >
              Add a CLI that takes turns
            </Button>
            {step.agents.length > 1 ? (
              <label className={`${label} w-64`}>
                They take turns
                <select aria-label="They take turns" className={field} value={step.turns} onChange={(e) => onChange({ ...step, turns: e.target.value as typeof step.turns })}>
                  <option value="round">Every round</option>
                  <option value="stuck">After a round without progress</option>
                </select>
              </label>
            ) : null}
            <label className={`${label} w-64`}>
              Memory
              <select aria-label="Memory" className={field} value={step.memory} onChange={(e) => onChange({ ...step, memory: e.target.value as typeof step.memory })}>
                <option value="fresh">Clean every round</option>
                <option value="continue">Goes on with its conversation</option>
              </select>
            </label>
          </div>
          <label className={label}>
            {step.kind === 'work' ? 'Instructions besides the goal (optional)' : 'What to look at (optional)'}
            <textarea rows={2} maxLength={4000} className={inputClass} value={step.instructions} onChange={(e) => onChange({ ...step, instructions: e.target.value })} />
          </label>
        </>
      ) : step.kind === 'check' ? (
        <>
          <div className="flex flex-wrap items-end gap-2">
            <CommandField value={step.command} suggestions={choices.checks} onChange={(command) => onChange({ ...step, command })} />
            <label className={`${label} w-32`}>
              Folder
              <input className={`${field} font-mono`} spellCheck={false} value={step.cwd} onChange={(e) => onChange({ ...step, cwd: e.target.value })} />
            </label>
            <label className={`${label} w-28`}>
              Minutes at most
              <input type="number" min={1} max={120} className={field} value={step.minutes} onChange={(e) => onChange({ ...step, minutes: Math.min(120, Math.max(1, Math.round(Number(e.target.value) || 1))) })} />
            </label>
          </div>
          <label className="flex min-h-6 items-center gap-2 text-[13px]">
            <input type="checkbox" className="size-4 accent-[var(--accent)]" checked={!!step.metric} onChange={(e) => onChange({ ...step, metric: e.target.checked ? { pattern: '', better: 'lower', target: null, minChange: 0 } : null })} />
            It measures a number
          </label>
          {step.metric ? <MetricFields value={step.metric} onChange={(metric) => onChange({ ...step, metric })} /> : null}
        </>
      ) : (
        <label className={`${label} max-w-md`}>
          Markdown file with a list of boxes (- [ ] item)
          <input className={`${field} font-mono`} spellCheck={false} value={step.path} onChange={(e) => onChange({ ...step, path: e.target.value })} />
        </label>
      )}
    </li>
  );
}
