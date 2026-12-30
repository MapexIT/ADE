import { useComposer } from '../lib/composer.ts';
import { Download, Upload } from 'lucide-react';
import { Badge, Button, SectionLabel } from '@ade/ui';
import { ownerLabel, SHARE_KIND_LABELS, ShareKind, type ImportPreview, type ImportResolution, type WorkflowSummary } from '@ade/contracts';
import { useEffect, useState } from 'react';
import { host, main } from '../lib/bridge.ts';
import { attempt, useStore } from '../lib/store.ts';
import { inputClass, Modal } from './Modal.tsx';
import { Tooltip } from './Tooltip.tsx';

/** HI-15: builds an export in the host and asks main where to save it. */
export async function exportToFile(workspaceId: string, kinds: ShareKind[], only: { workflowIds?: string[]; skillIds?: string[] } = {}): Promise<boolean> {
  const out = await attempt(() => host.call('sharing.export', { workspaceId, kinds, ...only }));
  if (!out) return false;
  if (out.count === 0) {
    useStore.getState().toast('There is nothing to export yet.');
    return false;
  }
  const saved = await attempt(() => main('main.saveText', { title: 'Export to a JSON file', defaultName: out.fileName, content: out.content }));
  if (!saved?.path) return false;
  useStore.getState().toast(`Exported ${out.count === 1 ? '1 item' : `${out.count} items`} to ${saved.path}.`);
  return true;
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

const SINGULAR: Record<ShareKind, string> = {
  workflow: 'Workflow',
  runConfig: 'Run configuration',
  command: 'Saved command',
  lesson: 'Lesson',
  rule: 'Workspace rule',
  promptBox: 'Prompt board box',
  skill: 'Skill',
};

const RESOLUTION_LABEL: Record<ImportResolution, string> = { add: 'Add', 'keep-both': 'Keep both', replace: 'Replace', skip: 'Skip' };

/**
 * HI-15: Import button. Picks a `.json` file, shows what it adds and what clashes by name, and changes nothing
 * until the user confirms. Imported workflows and commands are saved, never run.
 */
export function ImportButton({ workspaceId, onImported, label = 'Import' }: { workspaceId: string; onImported?: () => void; label?: string }) {
  const toast = useStore((s) => s.toast);
  const [file, setFile] = useState<{ content: string; preview: ImportPreview } | null>(null);
  const [choice, setChoice] = useState<Record<number, ImportResolution>>({});
  const [busy, setBusy] = useState(false);

  const pick = async () => {
    const opened = await attempt(() => main('main.openText', { title: 'Import from a JSON file' }));
    if (!opened?.content) return;
    const content = opened.content;
    const preview = await attempt(() => host.call('sharing.preview', { workspaceId, content }));
    if (!preview) return;
    if (preview.items.length === 0) return toast('This export is empty.');
    setChoice(Object.fromEntries(preview.items.map((i) => [i.index, i.conflict === null ? 'add' : i.canKeepBoth ? 'keep-both' : 'skip'])));
    setFile({ content, preview });
  };

  const confirm = async () => {
    if (!file) return;
    setBusy(true);
    const decisions = file.preview.items.map((i) => ({ index: i.index, resolution: choice[i.index] ?? 'skip' }));
    const res = await attempt(() => useComposer.getState().aroundBoard(workspaceId, () => host.call('sharing.import', { workspaceId, content: file.content, decisions })));
    setBusy(false);
    if (!res) return;
    setFile(null);
    const parts = [res.added ? `added ${res.added}` : '', res.replaced ? `replaced ${res.replaced}` : '', res.skipped ? `skipped ${res.skipped}` : ''].filter(Boolean);
    toast(`Import finished: ${parts.join(', ') || 'nothing to do'}.`);
    onImported?.();
  };

  const items = file?.preview.items ?? [];
  const taking = items.filter((i) => (choice[i.index] ?? 'skip') !== 'skip').length;
  return (
    <>
      <Tooltip label="Import workflows, skills and settings from a JSON file"><Button icon={<Upload className="size-4" aria-hidden="true" />} size="dense" onClick={() => void pick()}>
        {label}
      </Button></Tooltip>
      <Modal
        open={!!file}
        onOpenChange={(o) => !o && setFile(null)}
        title="Import from a file"
        description="Nothing changes until you import. Workflows and commands are saved, not run. Skills go to the library they came from."
        wide
        footer={
          <>
            <Button onClick={() => setFile(null)}>Cancel</Button>
            <Button variant="primary" busy={busy} disabled={taking === 0} onClick={() => void confirm()}>
              {taking === 0 ? 'Nothing to import' : `Import ${plural(taking, 'item')}`}
            </Button>
          </>
        }
      >
        <ul aria-label="Items in the file" className="m-0 flex list-none flex-col gap-2 p-0">
          {items.map((i) => {
            const options: ImportResolution[] = i.conflict === null ? ['add', 'skip'] : i.canKeepBoth ? ['keep-both', 'replace', 'skip'] : ['replace', 'skip'];
            const id = `import-${i.index}`;
            return (
              <li key={i.index} className="flex flex-wrap items-center gap-3 rounded-[var(--radius)] border border-line px-3 py-2">
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="flex flex-wrap items-center gap-2">
                    <Badge>{SINGULAR[i.kind]}</Badge>
                    <Tooltip label={i.name}><label htmlFor={id} className="min-w-0 truncate font-semibold">
                      {i.name}
                    </label></Tooltip>
                  </span>
                  {i.owner ? <span className="text-[12px] text-ink-muted">Owner: {ownerLabel(i.owner)}</span> : null}
                  {i.settings?.length ? <span className="text-[12px] break-words text-ink-muted">Sets {i.settings.join(' · ')}</span> : null}
                  <span className="text-[12px] text-ink-muted">
                    {i.conflict === null
                      ? 'New'
                      : choice[i.index] === 'keep-both' && i.renamed
                        ? `Same name as an existing item; added as "${i.renamed}"`
                        : `Same as existing "${i.conflict}"`}
                  </span>
                </div>
                <select
                  id={id}
                  value={choice[i.index] ?? 'skip'}
                  onChange={(e) => setChoice({ ...choice, [i.index]: e.target.value as ImportResolution })}
                  className={`${inputClass} min-h-9 w-36`}
                >
                  {options.map((o) => (
                    <option key={o} value={o}>
                      {RESOLUTION_LABEL[o]}
                    </option>
                  ))}
                </select>
              </li>
            );
          })}
        </ul>
      </Modal>
    </>
  );
}

/** One thing an export picker lists. */
export interface PickItem {
  id: string;
  name: string;
  badge: string;
}

/** HI-15: an Export button that asks which items of one kind go into the file. The Workflows and Skills screens use it. */
export function ExportPickerButton({
  workspaceId,
  kind,
  items,
  initial,
  noun,
}: {
  workspaceId: string;
  kind: 'workflow' | 'skill';
  items: PickItem[];
  /** What starts ticked. */
  initial: string[];
  /** Singular, lower case: "workflow". */
  noun: string;
}) {
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    const done = await exportToFile(workspaceId, [kind], kind === 'workflow' ? { workflowIds: chosen } : { skillIds: chosen });
    setBusy(false);
    if (done) setOpen(false);
  };
  const capital = `${noun.charAt(0).toUpperCase()}${noun.slice(1)}`;
  return (
    <>
      <Tooltip label={`Export ${noun}s to a JSON file`}><Button
        icon={<Download className="size-4" aria-hidden="true" />}
        size="dense"
        onClick={() => {
          setChosen(initial);
          setOpen(true);
        }}
        disabled={items.length === 0}
      >
        Export
      </Button></Tooltip>
      <Modal
        open={open}
        onOpenChange={setOpen}
        title={`Export ${noun}s`}
        description={
          kind === 'skill'
            ? 'One JSON file a teammate can import. Each skill carries its owner: your user name and machine name, unless it already has one. Secrets and local paths are left out.'
            : 'One JSON file a teammate can import. Secrets and local paths are left out.'
        }
        footer={
          <>
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button variant="primary" busy={busy} disabled={chosen.length === 0} onClick={() => void run()}>
              {chosen.length === 0 ? `Choose a ${noun}` : `Export ${plural(chosen.length, noun)}`}
            </Button>
          </>
        }
      >
        <fieldset className="m-0 flex flex-col gap-1 border-0 p-0">
          <legend className="sr-only">{`${capital}s to export`}</legend>
          {items.map((w) => (
            <label key={w.id} className="flex min-h-11 items-center gap-2">
              <input
                type="checkbox"
                checked={chosen.includes(w.id)}
                onChange={(e) => setChosen(e.target.checked ? [...chosen, w.id] : chosen.filter((x) => x !== w.id))}
                className="size-5 accent-[var(--accent)]"
              />
              <span className="flex-1">{w.name}</span>
              <Badge>{w.badge}</Badge>
            </label>
          ))}
        </fieldset>
      </Modal>
    </>
  );
}

/** HI-15: the Workflows screen's Export: pick one or several workflows (templates too) for one file. */
export function ExportWorkflowsButton({ workspaceId, workflows, current }: { workspaceId: string; workflows: WorkflowSummary[]; current: string | null }) {
  const own = workflows.filter((w) => w.source === 'repository').map((w) => w.id);
  return (
    <ExportPickerButton
      workspaceId={workspaceId}
      kind="workflow"
      noun="workflow"
      items={workflows.map((w) => ({ id: w.id, name: w.name, badge: w.source === 'template' ? 'Template' : 'Repository' }))}
      initial={current ? [current] : own}
    />
  );
}

/** HI-15: Settings section: export several kinds in one file, and import one. */
export function SharingSettings({ workspaceId, onImported }: { workspaceId: string; onImported?: () => void }) {
  const [counts, setCounts] = useState<Record<ShareKind, number> | null>(null);
  const [kinds, setKinds] = useState<ShareKind[]>([...ShareKind.options]);
  const [busy, setBusy] = useState(false);
  const load = () => void host.call('sharing.counts', { workspaceId }).then(setCounts).catch(() => setCounts(null));
  useEffect(load, [workspaceId]);
  const all = kinds.length === ShareKind.options.length;
  const run = async () => {
    setBusy(true);
    await exportToFile(workspaceId, kinds);
    setBusy(false);
  };
  return (
    <section aria-label="Export and import" className="flex flex-col gap-2">
      <SectionLabel>Export and import</SectionLabel>
      <span className="text-[12px] text-ink-muted">
        Share this repository&apos;s setup as one JSON file. Secrets, connector tokens, sessions and local paths are never included. Lessons for all workspaces stay on this computer.
      </span>
      <fieldset className="m-0 flex flex-col border-0 p-0">
        <legend className="sr-only">What to export</legend>
        {ShareKind.options.map((k) => (
          <label key={k} className="flex min-h-9 items-center gap-2">
            <input
              type="checkbox"
              checked={kinds.includes(k)}
              onChange={(e) => setKinds(e.target.checked ? [...kinds, k] : kinds.filter((x) => x !== k))}
              className="size-5 accent-[var(--accent)]"
            />
            <span className="flex-1">{SHARE_KIND_LABELS[k]}</span>
            <span className="text-[12px] text-ink-muted tabular-nums">{counts ? counts[k] : ''}</span>
          </label>
        ))}
      </fieldset>
      <div className="flex flex-wrap gap-2">
        <Button icon={<Download className="size-4" aria-hidden="true" />} size="dense" busy={busy} disabled={kinds.length === 0} onClick={() => void run()}>
          {all ? 'Export all' : 'Export selected'}
        </Button>
        <ImportButton
          workspaceId={workspaceId}
          onImported={() => {
            load();
            onImported?.();
          }}
        />
      </div>
    </section>
  );
}
