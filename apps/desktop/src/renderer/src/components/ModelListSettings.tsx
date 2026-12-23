import { AGENT_LABELS, MAX_OWN_MODELS, OWN_MODEL_AGENTS, type AgentId, type ModelListEdit, type ModelLists } from '@ade/contracts';
import { Button, SectionLabel } from '@ade/ui';
import { Plus, Trash2 } from 'lucide-react';
import { inputClass } from './Modal.tsx';
import { Tooltip } from './Tooltip.tsx';

/** What each CLI reported when ADE last started it, by agent id. */
export type ReportedModels = Partial<Record<string, { models?: { id: string; name: string }[] }>>;

const HINTS: Record<string, { id: string; note: string }> = {
  'claude-code': { id: 'claude-opus-5-6', note: 'Claude Code checks the model when you choose it.' },
  codex: { id: 'gpt-5-codex', note: 'Codex takes a model outside its list only as it starts, so choosing one starts it again in the same conversation.' },
  opencode: { id: 'provider/model', note: 'Written as provider/model. OpenCode reads added models as it starts, so choosing a new one starts it again in the same conversation.' },
};

const EMPTY_EDIT: ModelListEdit = { added: [], hidden: [] };

/** ST-09: Settings > CLIs, the models each CLI offers. Saved with the dialog's Save button. */
export function ModelListSettings({ value, reported, onChange }: { value: ModelLists; reported: ReportedModels; onChange: (next: ModelLists) => void }) {
  // The fake agent is there only in tests, where it has reported a list.
  const agents: AgentId[] = [...OWN_MODEL_AGENTS, ...(reported.fake ? (['fake'] as const) : [])];
  return (
    <section aria-label="Model lists" className="flex flex-col gap-4">
      <SectionLabel>Models</SectionLabel>
      <p className="m-0 text-[12px] text-ink-muted">
        Each CLI reports its own models, and ADE shows those. Add one here when a CLI does not list it yet, or untick one you do not want to see. Whether an
        added model runs is up to the CLI and your account.
      </p>
      {agents.map((a) => (
        <AgentModels key={a} agent={a} edit={value[a] ?? EMPTY_EDIT} reported={reported[a]?.models ?? []} onChange={(edit) => onChange({ ...value, [a]: edit })} />
      ))}
    </section>
  );
}

function AgentModels({ agent, edit, reported, onChange }: { agent: AgentId; edit: ModelListEdit; reported: { id: string; name: string }[]; onChange: (next: ModelListEdit) => void }) {
  const label = AGENT_LABELS[agent];
  const hint = HINTS[agent];
  const setRow = (i: number, patch: Partial<{ id: string; name: string }>) => onChange({ ...edit, added: edit.added.map((m, x) => (x === i ? { ...m, ...patch } : m)) });
  return (
    <section aria-label={`${label} models`} className="flex flex-col gap-3 rounded-[var(--radius)] border border-line p-3">
      <h3 className="m-0 text-[13px] font-semibold text-ink">{label}</h3>
      {reported.length ? (
        <fieldset className="m-0 flex max-h-56 flex-col overflow-auto border-0 p-0">
          <legend className="mb-1 p-0 text-[12px] text-ink-muted">Reported by the CLI when ADE last started it</legend>
          {reported.map((m) => (
            <label key={m.id} className="flex min-h-9 items-center gap-2">
              <input
                type="checkbox"
                checked={!edit.hidden.includes(m.id)}
                onChange={(e) => onChange({ ...edit, hidden: e.target.checked ? edit.hidden.filter((h) => h !== m.id) : [...edit.hidden, m.id] })}
                className="size-5 shrink-0 accent-[var(--accent)]"
              />
              <span className="min-w-0 truncate">{m.name}</span>
              {m.name === m.id ? null : <span className="min-w-0 truncate font-mono text-[12px] text-ink-muted">{m.id}</span>}
            </label>
          ))}
        </fieldset>
      ) : (
        <p className="m-0 text-[12px] text-ink-muted">No list yet. It shows here once a session has started with {label}.</p>
      )}
      {edit.added.length ? (
        <ul className="m-0 flex list-none flex-col gap-2 p-0" aria-label={`Models you added to ${label}`}>
          {edit.added.map((m, i) => (
            <li key={i} className="flex items-center gap-2">
              <input
                aria-label={`${label} model ${i + 1} id`}
                placeholder={hint?.id ?? 'Model id'}
                value={m.id}
                spellCheck={false}
                onChange={(e) => setRow(i, { id: e.target.value })}
                className={`${inputClass} min-w-0 flex-1 font-mono`}
              />
              <input
                aria-label={`${label} model ${i + 1} name`}
                placeholder="Name (optional)"
                value={m.name}
                onChange={(e) => setRow(i, { name: e.target.value })}
                className={`${inputClass} min-w-0 flex-1`}
              />
              <Tooltip label="Remove model">
                <button
                  type="button"
                  aria-label={`Remove ${label} model ${i + 1}`}
                  onClick={() => onChange({ ...edit, added: edit.added.filter((_, x) => x !== i) })}
                  className="grid size-9 shrink-0 place-items-center rounded-[var(--radius)] text-ink-muted hover:bg-surface-raised hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
                >
                  <Trash2 className="size-4" aria-hidden="true" />
                </button>
              </Tooltip>
            </li>
          ))}
        </ul>
      ) : null}
      {hint ? <p className="m-0 text-[12px] text-ink-muted">{hint.note}</p> : null}
      <div>
        <Button icon={<Plus className="size-4" aria-hidden="true" />} disabled={edit.added.length >= MAX_OWN_MODELS} onClick={() => onChange({ ...edit, added: [...edit.added, { id: '', name: '' }] })} aria-label={`Add a ${label} model`}>
          Add a model
        </Button>
      </div>
    </section>
  );
}
