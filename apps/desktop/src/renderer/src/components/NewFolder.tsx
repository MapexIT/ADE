import type { NewFolderCheck } from '@ade/contracts';
import { Button, cx } from '@ade/ui';
import { Folder, FolderGit2, FolderPlus } from 'lucide-react';
import { useState } from 'react';
import { host, main } from '../lib/bridge.ts';
import { openWithoutCommit, parentToOffer, showWorkspace, useFolders, useNewFolderCheck } from '../lib/folders.ts';
import { attempt, useStore } from '../lib/store.ts';
import { Field, inputClass, Modal } from './Modal.tsx';

/** ST-13: name and place of a new folder, with what the check says, for this computer and remote ones. */
export function NewFolderFields({ id, name, onName, parent, onParent, parentLabel, onBrowse, browsing, browseOff, check, autoFocus }: {
  id: string;
  name: string;
  onName: (v: string) => void;
  parent: string;
  onParent: (v: string) => void;
  parentLabel: string;
  onBrowse: () => void;
  browsing?: boolean;
  browseOff?: boolean;
  check: NewFolderCheck | null;
  autoFocus?: boolean;
}) {
  return (
    <>
      <Field label="Name of the new folder" htmlFor={`${id}-name`}>
        <input id={`${id}-name`} value={name} onChange={(e) => onName(e.target.value)} placeholder="my-project" className={cx(inputClass, 'font-mono')} autoFocus={autoFocus} autoComplete="off" spellCheck={false} aria-describedby={`${id}-check`} aria-invalid={!!check?.problem} />
      </Field>
      <Field label={parentLabel} htmlFor={`${id}-parent`} hint="A folder that is there already. ~ is the home folder.">
        <div className="flex gap-2">
          <input id={`${id}-parent`} value={parent} onChange={(e) => onParent(e.target.value)} className={cx(inputClass, 'min-w-0 flex-1 font-mono')} autoComplete="off" spellCheck={false} aria-describedby={`${id}-check`} />
          <Button onClick={onBrowse} disabled={browseOff} busy={browsing} icon={<Folder className="size-4" aria-hidden="true" />}>
            Browse
          </Button>
        </div>
      </Field>
      <div id={`${id}-check`} role="status" className="flex flex-col gap-2">
        {check?.problem ? (
          <div className="flex flex-wrap items-center gap-3 rounded-[var(--radius)] border border-accent/50 bg-accent-tint p-3">
            <span className="min-w-0 flex-1">{check.problem}</span>
            {check.suggestion ? (
              <Button size="dense" onClick={() => onName(check.suggestion!)}>
                Use {check.suggestion}
              </Button>
            ) : null}
          </div>
        ) : check?.path ? (
          <p className="m-0 text-ink-muted">
            ADE makes <span className="font-mono break-all text-ink">{check.path}</span>, a Git repository with an empty first commit, and opens it.
          </p>
        ) : null}
        {check?.notes.map((n) => (
          <p key={n} className="m-0 text-ink-muted">
            {n}
          </p>
        ))}
      </div>
    </>
  );
}

function ErrorText({ text }: { text: string | null }) {
  return text ? (
    <p role="alert" className="m-0 rounded-[var(--radius)] border border-line-strong p-3">
      {text}
    </p>
  ) : null;
}

/** ST-13: a new folder on this computer as the workspace. Remote ones are made in Add remote workspace. */
export function NewFolderDialog() {
  const open = useFolders((s) => s.newOpen);
  return open ? <NewFolderForm /> : null;
}

function NewFolderForm() {
  const close = () => useFolders.getState().setNewOpen(false);
  const [name, setName] = useState('');
  const [parent, setParent] = useState(() => parentToOffer(useStore.getState().workspaces, useStore.getState().workspaceId, null));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const check = useNewFolderCheck(null, parent, name, !busy);
  const ready = !!name.trim() && !!parent.trim() && !check?.problem && !busy;
  const create = async () => {
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      await showWorkspace(await host.call('folder.create', { host: null, parent, name }));
      close();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };
  const browse = async () => {
    const res = await attempt(() => main('main.pickDirectory', { title: 'Where should the new folder go?' }));
    if (res?.path) setParent(res.path);
  };
  return (
    <Modal
      open
      onOpenChange={(o) => !o && !busy && close()}
      title="New folder"
      description="Start a workspace in a folder that does not exist yet."
      icon={<FolderPlus className="size-5 text-accent-soft" aria-hidden="true" />}
      footer={
        <>
          <Button onClick={close} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" form="new-folder" variant="primary" disabled={!ready} busy={busy}>
            Create and open
          </Button>
        </>
      }
    >
      <form
        id="new-folder"
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void create();
        }}
      >
        <NewFolderFields id="new-folder" name={name} onName={setName} parent={parent} onParent={setParent} parentLabel="Create it in" onBrowse={() => void browse()} check={check} autoFocus />
        <ErrorText text={error} />
      </form>
    </Modal>
  );
}

/** More files than this are not committed unless the user chooses it: they may be downloads or build output. */
const MANY_FILES = 5000;

/** ST-13: a chosen folder that is no repository, or has no commit yet. Nothing changes until the user says yes. */
export function MakeRepositoryDialog() {
  const asking = useFolders((s) => s.asking);
  return asking ? <MakeRepositoryForm key={`${asking.host} ${asking.look.path}`} {...asking} /> : null;
}

function MakeRepositoryForm({ host: where, look, done }: NonNullable<ReturnType<typeof useFolders.getState>['asking']>) {
  const close = () => useFolders.getState().ask(null);
  const files = look.files;
  const [commit, setCommit] = useState(files !== null && files > 0 && files <= MANY_FILES);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const plain = look.state === 'plain';
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      close();
      done?.();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };
  const count = files === null ? '' : `${files.toLocaleString('en-GB')} ${files === 1 ? 'file' : 'files'}`;
  const leftOut = [
    look.privateCount ? `${look.privateFiles.join(', ')}${look.privateCount > look.privateFiles.length ? ` and ${look.privateCount - look.privateFiles.length} more` : ''} (may hold secrets)` : '',
    look.repositories ? `${look.repositories === 1 ? 'a repository' : `${look.repositories} repositories`} inside the folder` : '',
  ].filter(Boolean);
  const choice = (value: boolean, label: string, hint: string) => (
    <label className={cx('flex cursor-pointer items-start gap-3 rounded-[var(--radius)] border p-3', commit === value ? 'border-accent bg-accent-tint' : 'border-line')}>
      <input type="radio" name="first-commit" className="mt-0.5 accent-[var(--accent)]" checked={commit === value} onChange={() => setCommit(value)} disabled={busy} />
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="font-semibold">{label}</span>
        <span className="text-ink-muted">{hint}</span>
      </span>
    </label>
  );
  return (
    <Modal
      open
      onOpenChange={(o) => !o && !busy && close()}
      title={plain ? `Make ${look.name} a Git repository?` : `${look.name} has no commits yet`}
      description={`Each session works in a Git worktree of its own, which needs ${plain ? 'a repository with a first commit' : 'a first commit'}. The folder stays where it is and its files stay as they are.`}
      icon={<FolderGit2 className="size-5 text-accent-soft" aria-hidden="true" />}
      footer={
        <>
          <Button onClick={close} disabled={busy}>
            Cancel
          </Button>
          {plain ? null : (
            <Button disabled={busy} onClick={() => void run(() => openWithoutCommit(where, look.path))}>
              Open without a commit
            </Button>
          )}
          <Button variant="primary" busy={busy} disabled={busy} onClick={() => void run(async () => showWorkspace(await host.call('folder.makeRepository', { host: where, path: look.path, commitFiles: commit })))}>
            {plain ? 'Make it a repository and open' : 'Make the first commit and open'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <p className="m-0 font-mono text-[12px] break-all text-ink-muted">{where === null ? look.path : `${where}:${look.path}`}</p>
        {files ? (
          <div role="radiogroup" aria-label="First commit" className="flex flex-col gap-2">
            {choice(true, `Commit the ${count} in it`, `Sessions start with ${files === 1 ? 'it' : 'them'}. Files your .gitignore names are not counted.${files > MANY_FILES ? ' That is a lot: a .gitignore for downloads and build output may be missing.' : ''}`)}
            {choice(false, 'Start with an empty commit', 'Sessions do not see the files until you commit them yourself.')}
          </div>
        ) : (
          <p className="m-0">{files === 0 ? 'There are no files to commit, so the first commit is empty.' : 'The files could not be counted in time, so the first commit is empty. Commit them yourself for sessions to see them.'}</p>
        )}
        {leftOut.length ? <p className="m-0 text-ink-muted">Left out of the commit: {leftOut.join('; ')}.</p> : null}
        <ErrorText text={error} />
      </div>
    </Modal>
  );
}
