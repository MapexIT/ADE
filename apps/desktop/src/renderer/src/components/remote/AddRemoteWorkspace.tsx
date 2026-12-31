import { ArrowUp, Check, Folder, FolderGit2, FolderPlus, KeyRound, Minus, PlugZap, Server, X } from 'lucide-react';
import { Button, cx, Spinner } from '@ade/ui';
import type { RemoteFolder, RemoteTestResult } from '@ade/contracts';
import { useEffect, useState } from 'react';
import { host } from '../../lib/bridge.ts';
import { openFolder, parentToOffer, showWorkspace, useNewFolderCheck } from '../../lib/folders.ts';
import { useRemote } from '../../lib/remote.ts';
import { useStore } from '../../lib/store.ts';
import { Field, inputClass, Modal } from '../Modal.tsx';
import { NewFolderFields } from '../NewFolder.tsx';
import { Tooltip } from '../Tooltip.tsx';

const CHECK_WORDS = { true: 'Passed', false: 'Failed', null: 'Not checked' } as const;

/**
 * HI-17: add a workspace whose folder lives on another machine, or is made there (ST-13). ADE reaches it with the system `ssh` and the
 * user's own config, keys and agent; when ssh needs a password, passphrase, code or a host key decision, ADE's
 * sign-in dialog asks over this one, with ssh's own words.
 */
export function AddRemoteWorkspaceDialog() {
  const open = useRemote((s) => s.dialogOpen);
  const setOpen = useRemote((s) => s.setDialogOpen);
  const [hosts, setHosts] = useState<string[]>([]);
  const [sshFound, setSshFound] = useState(true);
  const [hostName, setHostName] = useState('');
  const [path, setPath] = useState('');
  /** ST-13: `new` makes a folder there; `existing` takes one as it is. */
  const [mode, setMode] = useState<'existing' | 'new'>('existing');
  const [name, setName] = useState('');
  const [parent, setParent] = useState('~');
  /** The host answered in this dialog: names can be checked while typing without a sign-in question. */
  const [answered, setAnswered] = useState(false);
  const [test, setTest] = useState<RemoteTestResult | null>(null);
  const [testing, setTesting] = useState(false);
  const [browse, setBrowse] = useState<RemoteFolder | null>(null);
  const [browsing, setBrowsing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setTest(null);
    setBrowse(null);
    setError(null);
    setName('');
    setAnswered(false);
    host.call('remote.hosts', {}).then(
      (r) => {
        setHosts(r.hosts);
        setSshFound(r.sshFound);
      },
      () => undefined,
    );
  }, [open]);

  const h = hostName.trim();
  const isNew = mode === 'new';
  const p = (isNew ? parent : path).trim();
  const setP = isNew ? setParent : setPath;
  const connected = useRemote((s) => s.statuses[h]?.kind === 'connected');
  const check = useNewFolderCheck(h || null, parent, name, open && isNew && !!h && (answered || connected) && !adding);

  const runTest = async () => {
    setTesting(true);
    setError(null);
    try {
      const result = await host.call('remote.test', { host: h, path: p || null, forNew: isNew });
      setTest(result);
      if (result.checks.some((c) => c.id === 'connection' && c.ok) && !result.action) setAnswered(true);
      if (result.resolvedPath && result.ok) setP(result.resolvedPath);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setTesting(false);
    }
  };

  const goTo = async (folder: string | null) => {
    setBrowsing(true);
    setError(null);
    try {
      setBrowse(await host.call('remote.browse', { host: h, path: folder }));
      setAnswered(true);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBrowsing(false);
    }
  };

  const add = async () => {
    setAdding(true);
    setError(null);
    try {
      if (isNew) {
        await showWorkspace(await host.call('folder.create', { host: h, parent: p, name }));
        setOpen(false);
      } else await openFolder(h, p, () => setOpen(false));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setAdding(false);
    }
  };

  const needsSignIn = test?.action === 'trust-host' || test?.action === 'sign-in';

  return (
    <Modal
      open={open}
      onOpenChange={setOpen}
      wide
      title="Add remote workspace"
      description="Work in a folder on another computer over SSH. Its worktrees, Git, agents and terminals run there; this window stays here."
      icon={<Server className="size-5 text-accent-soft" aria-hidden="true" />}
      footer={
        <>
          <Button onClick={() => setOpen(false)}>Cancel</Button>
          <Button onClick={() => void runTest()} disabled={!h} busy={testing} icon={<PlugZap className="size-4" aria-hidden="true" />}>
            Test connection
          </Button>
          <Button variant="primary" onClick={() => void add()} disabled={!h || !p || (isNew && (!name.trim() || !!check?.problem)) || adding} busy={adding}>
            {isNew ? 'Create and add' : 'Add workspace'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {!sshFound ? (
          <p role="status" className="m-0 rounded-[var(--radius)] border border-line bg-surface-sunken p-3 text-ink-muted">
            The OpenSSH client (ssh) was not found on this computer. On Windows, add the optional feature “OpenSSH Client”; on Linux, install the openssh-client package.
          </p>
        ) : null}
        <Field label="Host" htmlFor="remote-host" hint="An SSH alias from your SSH config, or user@host. ADE uses your own ssh, keys and agent. When ssh asks for a password or code, ADE shows its question and passes your answer to ssh without keeping it.">
          <input
            id="remote-host"
            list="remote-host-list"
            value={hostName}
            onChange={(e) => {
              setHostName(e.target.value);
              setAnswered(false);
              setParent(parentToOffer(useStore.getState().workspaces, useStore.getState().workspaceId, e.target.value.trim()));
              setTest(null);
              setBrowse(null);
            }}
            placeholder={hosts[0] ?? 'me@devbox'}
            className={cx(inputClass, 'font-mono')}
            autoFocus
            autoComplete="off"
            spellCheck={false}
          />
          <datalist id="remote-host-list">
            {hosts.map((x) => (
              <option key={x} value={x} />
            ))}
          </datalist>
        </Field>
        <div role="radiogroup" aria-label="Folder" className="flex gap-0.5 self-start rounded-[var(--radius)] border border-line bg-surface-sunken p-0.5">
          {(
            [
              ['existing', 'Existing folder', Folder],
              ['new', 'New folder', FolderPlus],
            ] as const
          ).map(([value, label, Icon]) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={mode === value}
              onClick={() => {
                setMode(value);
                setTest(null);
                setBrowse(null);
                setError(null);
              }}
              className={cx('flex min-h-9 items-center gap-1.5 rounded-[var(--radius-small)] px-3 outline-none focus-visible:ring-2 focus-visible:ring-accent', mode === value ? 'bg-accent-tint font-semibold text-ink' : 'text-ink-muted hover:text-ink')}
            >
              <Icon className="size-4" aria-hidden="true" />
              {label}
            </button>
          ))}
        </div>
        {isNew ? (
          <NewFolderFields
            id="remote-new"
            name={name}
            onName={setName}
            parent={parent}
            onParent={(v) => {
              setParent(v);
              setTest(null);
            }}
            parentLabel="Create it in, on the remote computer"
            onBrowse={() => void goTo(p || null)}
            browsing={browsing}
            browseOff={!h}
            check={check}
          />
        ) : (
        <Field label="Folder on the remote computer" htmlFor="remote-path" hint="An absolute path, or ~/ for the home folder.">
          <div className="flex gap-2">
            <input
              id="remote-path"
              value={path}
              onChange={(e) => {
                setPath(e.target.value);
                setTest(null);
              }}
              placeholder="~/projects/app"
              className={cx(inputClass, 'min-w-0 flex-1 font-mono')}
              autoComplete="off"
              spellCheck={false}
            />
            <Button onClick={() => void goTo(p || null)} disabled={!h} busy={browsing} icon={<Folder className="size-4" aria-hidden="true" />}>
              Browse
            </Button>
          </div>
        </Field>
        )}

        {browse ? (
          <section aria-label="Folders on the remote computer" className="flex flex-col gap-2 rounded-[var(--radius)] border border-line bg-surface-sunken p-2">
            <div className="flex items-center gap-2">
              <Button size="dense" variant="ghost" disabled={!browse.parent || browsing} onClick={() => void goTo(browse.parent)} icon={<ArrowUp className="size-4" aria-hidden="true" />}>
                Up
              </Button>
              <Tooltip label={browse.path}><span className="min-w-0 flex-1 truncate font-mono text-[12px]">
                {browse.path}
              </span></Tooltip>
              <Button size="dense" variant={browse.isRepo || isNew ? 'primary' : 'secondary'} onClick={() => { setP(browse.path); setTest(null); setBrowse(null); }}>
                {isNew ? 'Create it here' : `Use this folder${browse.isRepo ? ' (Git repository)' : ''}`}
              </Button>
            </div>
            <ul className="m-0 flex max-h-56 list-none flex-col overflow-auto p-0">
              {browse.folders.map((f) => (
                <li key={f.path}>
                  <button
                    type="button"
                    onClick={() => void goTo(f.path)}
                    className="flex min-h-9 w-full items-center gap-2 rounded px-2 text-left font-mono text-[12px] outline-none hover:bg-accent-tint focus-visible:ring-2 focus-visible:ring-accent"
                  >
                    <Folder className="size-4 shrink-0 text-ink-muted" aria-hidden="true" />
                    {f.name}
                  </button>
                </li>
              ))}
              {!browse.folders.length ? <li className="px-2 py-1 text-ink-muted">No folders here.</li> : null}
              {browse.truncated ? <li className="px-2 py-1 text-ink-muted">Only the first folders are listed; type the path to go further.</li> : null}
            </ul>
          </section>
        ) : null}

        {testing && !test ? <Spinner label="Testing the connection" /> : null}
        {test ? (
          <section aria-label="Connection test" className="flex flex-col gap-2">
            <ul className="m-0 flex list-none flex-col gap-1 p-0">
              {test.checks.map((c) => (
                <li key={c.id} className="flex items-start gap-2">
                  {c.ok === true ? (
                    <Check className="mt-0.5 size-4 shrink-0 text-accent-soft" aria-hidden="true" />
                  ) : c.ok === false ? (
                    <X className="mt-0.5 size-4 shrink-0 text-ink" aria-hidden="true" />
                  ) : (
                    <Minus className="mt-0.5 size-4 shrink-0 text-ink-muted" aria-hidden="true" />
                  )}
                  <span className="min-w-0">
                    <span className="font-semibold">{c.label}</span>
                    <span className="text-ink-muted">: {CHECK_WORDS[String(c.ok) as keyof typeof CHECK_WORDS]}. </span>
                    <span>{c.detail}</span>
                  </span>
                </li>
              ))}
            </ul>
            <p role="status" className="m-0 flex items-center gap-2 font-semibold">
              <FolderGit2 className="size-4 text-accent-soft" aria-hidden="true" />
              {test.ok ? (isNew ? 'Ready: give the folder a name and create it.' : 'Ready to add.') : 'Not ready yet: see the failed checks above.'}
            </p>
            {needsSignIn ? (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-ink-muted">{test.action === 'trust-host' ? 'ssh needs you to check this computer’s host key.' : 'ssh needs you to sign in.'}</span>
                <Button size="dense" onClick={() => void runTest()} busy={testing} icon={<KeyRound className="size-4" aria-hidden="true" />}>
                  Sign in again
                </Button>
              </div>
            ) : null}
          </section>
        ) : null}
        {error ? (
          <p role="alert" className="m-0 rounded-[var(--radius)] border border-line-strong p-3">
            {error}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}
