import type { GitForecast } from '@ade/contracts';
import { Button, Waiting } from '@ade/ui';
import { FolderOpen } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { host, main } from '../../lib/bridge.ts';
import { joinPath } from '../../lib/format.ts';
import { plural, useGitPage } from '../../lib/git-page.ts';
import { attempt } from '../../lib/store.ts';
import { Field, inputClass, Modal } from '../Modal.tsx';
import type { FormField, FormSpec, FormValues } from './forms.ts';

export const checkClass = 'size-4 shrink-0 accent-[var(--accent)]';

/** Draws any `FormSpec`. It closes when the action starts; what came of it shows on the page. */
export function GitFormDialog({ spec, onClose }: { spec: FormSpec; onClose(): void }) {
  const [values, setValues] = useState<FormValues>(() => Object.fromEntries(spec.fields.map((f) => [f.name, f.value ?? ''])));
  const run = useGitPage((s) => s.run);
  const running = useGitPage((s) => s.running);
  const set = (name: string, value: string | boolean) => setValues((v) => ({ ...v, [name]: value }));
  const missing = spec.fields.some((f) => (f.type === 'text' || f.type === 'area' || f.type === 'folder') && !f.optional && !String(values[f.name]).trim());
  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    if (missing || running) return;
    onClose();
    void run(spec.build(values), spec.title.replace(/\?$/, ''));
  };
  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      title={spec.title}
      {...(spec.description ? { description: spec.description } : {})}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant={spec.danger ? 'danger' : 'primary'} disabled={missing || !!running} onClick={() => submit()}>
            {spec.confirm}
          </Button>
        </>
      }
    >
      <form onSubmit={submit} className="flex flex-col gap-4">
        {spec.forecast ? <Forecast {...spec.forecast} /> : null}
        {spec.fields.map((f, i) => (
          <FormControl key={f.name} field={f} value={values[f.name] ?? ''} autoFocus={i === 0} onChange={(v) => set(f.name, v)} />
        ))}
        {!spec.fields.length && !spec.forecast ? <p className="m-0 text-ink-muted">{spec.danger ? 'Nothing happens until you confirm.' : 'Ready when you are.'}</p> : null}
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Modal>
  );
}

function FormControl({ field: f, value, onChange, autoFocus }: { field: FormField; value: string | boolean; onChange(v: string | boolean): void; autoFocus: boolean }) {
  const id = `git-form-${f.name}`;
  if (f.type === 'check')
    return (
      <label className="flex items-start gap-2">
        <input type="checkbox" checked={!!value} onChange={(e) => onChange(e.target.checked)} className={`${checkClass} mt-0.5`} />
        <span>
          {f.label}
          {f.hint ? <span className="block text-[12px] text-ink-muted">{f.hint}</span> : null}
        </span>
      </label>
    );
  if (f.type === 'choice')
    return (
      <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
        <legend className="mb-2 p-0 text-[12px] font-semibold text-ink-muted">{f.label}</legend>
        {f.options.map((o) => (
          <label key={o.value} className="flex items-start gap-2">
            <input type="radio" name={id} value={o.value} checked={value === o.value} onChange={() => onChange(o.value)} className={`${checkClass} mt-0.5`} />
            <span className="min-w-0 break-words">
              {o.label}
              {o.hint ? <span className="block text-[12px] text-ink-muted">{o.hint}</span> : null}
            </span>
          </label>
        ))}
      </fieldset>
    );
  if (f.type === 'pick')
    return (
      <Field label={f.label} htmlFor={id}>
        <select id={id} value={String(value)} onChange={(e) => onChange(e.target.value)} className={inputClass}>
          {f.options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </Field>
    );
  const browse = async () => {
    const picked = await attempt(() => main('main.pickDirectory', { title: f.label }));
    if (picked?.path) onChange(joinPath(picked.path, String(value).split(/[\\/]/).at(-1) || 'worktree'));
  };
  return (
    <Field label={f.optional ? `${f.label} (optional)` : f.label} htmlFor={id} {...(f.hint ? { hint: f.hint } : {})}>
      {f.type === 'area' ? (
        <textarea id={id} rows={f.name === 'patch' ? 12 : 4} value={String(value)} placeholder={f.placeholder} onChange={(e) => onChange(e.target.value)} className={`${inputClass} py-2 ${f.name === 'patch' ? 'font-mono !text-[12px]' : ''}`} />
      ) : (
        <span className="flex gap-2">
          <input id={id} type="text" spellCheck={false} autoComplete="off" autoFocus={autoFocus} value={String(value)} placeholder={f.placeholder} onFocus={(e) => e.target.select()} onChange={(e) => onChange(e.target.value)} className={`${inputClass} min-w-0 flex-1`} />
          {f.type === 'folder' ? (
            <Button icon={<FolderOpen className="size-4" aria-hidden="true" />} onClick={() => void browse()}>
              Browse
            </Button>
          ) : null}
        </span>
      )}
    </Field>
  );
}

const WORDS = { merge: 'brings in', rebase: 'moves', 'cherry-pick': 'copies', revert: 'takes back' } as const;

/** What the action would do, from `git merge-tree`: no file is touched to find out. */
function Forecast({ action, rev }: { action: keyof typeof WORDS; rev: string }) {
  const [forecast, setForecast] = useState<GitForecast | null>(null);
  useEffect(() => {
    let live = true;
    const { workspaceId, worktree } = useGitPage.getState();
    if (!workspaceId) return;
    host.call('git.forecast', { workspaceId, worktree, action, rev }).then(
      (f) => live && setForecast(f),
      (err: Error) => live && setForecast({ commits: 0, fastForward: false, upToDate: false, conflicts: [], unknown: err.message }),
    );
    return () => {
      live = false;
    };
  }, [action, rev]);
  return (
    <section aria-label="What will happen" className="rounded-[var(--radius)] border border-line bg-surface-sunken p-3 text-[12px]">
      {!forecast ? (
        <Waiting>Working out what will happen…</Waiting>
      ) : forecast.unknown ? (
        <p className="m-0 text-ink-muted">{forecast.unknown}</p>
      ) : forecast.upToDate ? (
        <p className="m-0">Nothing to do: everything in it is here already.</p>
      ) : (
        <>
          <p className="m-0">
            This {WORDS[action]} {plural(forecast.commits, 'commit')}.{' '}
            {forecast.conflicts.length ? (
              <strong>
                {plural(forecast.conflicts.length, 'file')} will conflict{action === 'rebase' ? ' or may need attention' : ''}:
              </strong>
            ) : forecast.fastForward ? (
              'No merge is needed.'
            ) : (
              'No conflicts expected.'
            )}
          </p>
          {forecast.conflicts.length ? (
            <ul className="m-0 mt-2 max-h-32 list-none overflow-auto p-0 font-mono">
              {forecast.conflicts.map((c) => (
                <li key={c}>{c}</li>
              ))}
            </ul>
          ) : null}
        </>
      )}
    </section>
  );
}
