import { ArrowUp, Check, Folder, FolderGit2, Minus, PlugZap, Server, SquareTerminal, X } from 'lucide-react';
import { Button, cx, Spinner } from '@ade/ui';
import type { RemoteFolder, RemoteTestResult } from '@ade/contracts';
import { useEffect, useState } from 'react';
import { host } from '../../lib/bridge.ts';
import { openRemoteTerminal, useRemote } from '../../lib/remote.ts';
import { useStore } from '../../lib/store.ts';
import { Field, inputClass, Modal } from '../Modal.tsx';
import { Tooltip } from '../Tooltip.tsx';

const CHECK_WORDS = { true: 'Passed', false: 'Failed', null: 'Not checked' } as const;

/**
 * HI-17: add a workspace whose repository lives on another machine. ADE reaches it with the system `ssh` and the
 * user's own config, keys and agent; when a host key must be trusted or a password typed, that happens in a terminal
 * running ssh itself, never in this dialog.
 */
export function AddRemoteWorkspaceDialog() {
  const open = useRemote((s) => s.dialogOpen);
  const setOpen = useRemote((s) => s.setDialogOpen);
  const [hosts, setHosts] = useState<string[]>([]);
  const [sshFound, setSshFound] = useState(true);
  const [hostName, setHostName] = useState('');
  const [path, setPath] = useState('');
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
    host.call('remote.hosts', {}).then(
      (r) => {
        setHosts(r.hosts);
        setSshFound(r.sshFound);
      },
      () => undefined,
    );
  }, [open]);

  const h = hostName.trim();
  const p = path.trim();

  const runTest = async () => {
    setTesting(true);
    setError(null);
    try {
      const result = await host.call('remote.test', { host: h, path: p || null });
      setTest(result);
      if (result.resolvedPath && result.ok) setPath(result.resolvedPath);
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
      const ws = await host.call('remote.open', { host: h, path: p });
      useStore.setState({ workspaces: await host.call('workspace.list', {}) });
      await useStore.getState().selectWorkspace(ws.id);
      setOpen(false);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setAdding(false);
    }
  };

  const needsTerminal = test?.action === 'trust-host' || test?.action === 'sign-in';

  return (
    <Modal
      open={open}
      onOpenChange={setOpen}
      wide
      title="Add remote workspace"
      description="Work on a repository on another computer over SSH. Its worktrees, Git, agents and terminals run there; this window stays here."
      icon={<Server className="size-5 text-accent-soft" aria-hidden="true" />}
      footer={
        <>
          <Button onClick={() => setOpen(false)}>Cancel</Button>
          <Button onClick={() => void runTest()} disabled={!h} busy={testing} icon={<PlugZap className="size-4" aria-hidden="true" />}>
            Test connection
          </Button>
          <Button variant="primary" onClick={() => void add()} disabled={!h || !p || adding} busy={adding}>
            Add workspace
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
        <Field label="Host" htmlFor="remote-host" hint="An SSH alias from your SSH config, or user@host. ADE uses your own ssh, keys and agent, and never sees a password.">
          <input
            id="remote-host"
            list="remote-host-list"
            value={hostName}
            onChange={(e) => {
              setHostName(e.target.value);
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
        <Field label="Repository folder on the remote computer" htmlFor="remote-path" hint="An absolute path, or ~/ for the home folder.">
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

        {browse ? (
          <section aria-label="Folders on the remote computer" className="flex flex-col gap-2 rounded-[var(--radius)] border border-line bg-surface-sunken p-2">
            <div className="flex items-center gap-2">
              <Button size="dense" variant="ghost" disabled={!browse.parent || browsing} onClick={() => void goTo(browse.parent)} icon={<ArrowUp className="size-4" aria-hidden="true" />}>
                Up
              </Button>
              <Tooltip label={browse.path}><span className="min-w-0 flex-1 truncate font-mono text-[12px]">
                {browse.path}
              </span></Tooltip>
              <Button size="dense" variant={browse.isRepo ? 'primary' : 'secondary'} onClick={() => { setPath(browse.path); setTest(null); setBrowse(null); }}>
                Use this folder{browse.isRepo ? ' (Git repository)' : ''}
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
              {test.ok ? 'Ready to add.' : 'Not ready yet: see the failed checks above.'}
            </p>
            {needsTerminal ? (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-ink-muted">
                  {test.action === 'trust-host' ? 'ssh needs you to confirm this computer’s host key.' : 'ssh needs you to sign in.'} Do it in a terminal, then test again.
                </span>
                <Button size="dense" onClick={() => void openRemoteTerminal(h).then(() => setOpen(false), (err: Error) => setError(err.message))} icon={<SquareTerminal className="size-4" aria-hidden="true" />}>
                  Open a terminal running ssh {h}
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
