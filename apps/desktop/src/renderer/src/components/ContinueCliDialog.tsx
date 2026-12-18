import { ChevronRight, History, RefreshCw } from 'lucide-react';
import { Button, EmptyState, Spinner, ToggleButton, Waiting } from '@ade/ui';
import { AGENT_LABELS, type CliSession } from '@ade/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';
import { host } from '../lib/bridge.ts';
import { attempt, useStore } from '../lib/store.ts';
import { Modal } from './Modal.tsx';
import { OpenRepositoryButton } from './OpenRepositoryButton.tsx';

const when = (iso: string | null) => {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
};

/**
 * SR-10: lists the conversations Claude Code, Codex and OpenCode keep for this repository (ACP `session/list`).
 * Gemini CLI does not advertise `session/list` (it has `loadSession` only), so it is shown as not supported.
 * Choosing one starts the session at once (SR-10, no New session step): the conversation loads in a new worktree and
 * the session opens on the Sessions page, ready for the next message in its composer.
 */
export function ContinueCliDialog() {
  const open = useStore((s) => s.cliSessionsOpen);
  const workspaceId = useStore((s) => s.workspaceId);
  // HI-17: in a remote workspace the agents are asked on that machine.
  const remoteHost = useStore((s) => s.workspaces.find((w) => w.id === s.workspaceId)?.remote?.host ?? null);
  const set = useStore((s) => s.set);
  const [result, setResult] = useState<{ sessions: CliSession[]; problems: { agentId: string; message: string }[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState<string | null>(null);
  // Like Ctrl A in `claude --resume`: every conversation the agents keep, wherever it ran.
  const [everywhere, setEverywhere] = useState(false);
  const here = result?.sessions.filter((s) => !s.outside) ?? [];
  const shown = everywhere ? (result?.sessions ?? []) : here;

  // Only the newest request answers: an older one (another repository, or Check again pressed twice) is ignored.
  const request = useRef(0);
  const load = useCallback(() => {
    const asked = ++request.current;
    setResult(null);
    setError(null);
    if (!workspaceId) return;
    const current = () => asked === request.current && useStore.getState().workspaceId === workspaceId;
    host.call('sessions.cliList', { workspaceId }).then(
      (r) => current() && setResult(r),
      (err: Error) => current() && setError(err.message),
    );
  }, [workspaceId]);

  useEffect(() => {
    if (open) load();
  }, [open, load]);

  const close = () => set({ cliSessionsOpen: false });
  const choose = async (s: CliSession) => {
    if (!workspaceId || starting) return;
    const key = `${s.agentId}:${s.sessionId}`;
    setStarting(key);
    // The same defaults New session starts with: ask before acting, nothing brought from the checkout, the host's
    // sandbox default. No first message: the user writes it in the composer once the conversation is loaded.
    const session = await attempt(() =>
      host.call('sessions.create', {
        workspaceId,
        agentId: s.agentId,
        prompt: [],
        permissionProfile: 'ask',
        bringChanges: false,
        continueFrom: s.sessionId,
        ...(s.title ? { title: s.title.slice(0, 200) } : {}),
      }),
    );
    setStarting(null);
    if (!session) return;
    const store = useStore.getState();
    store.upsertSession(session);
    store.selectSession(session.id);
    set({ cliSessionsOpen: false, tab: 'sessions' });
  };

  return (
    <Modal
      open={open}
      onOpenChange={(o) => !o && close()}
      title="Continue from a CLI"
      description={`Conversations you started in Claude Code, Codex or OpenCode in this repository, its subfolders or its other worktrees${remoteHost ? `, as kept on ${remoteHost}` : ''}. The one you choose continues in its own worktree${remoteHost ? ` on ${remoteHost}` : ''}.`}
      wide
      footer={
        <>
          <Button icon={<RefreshCw className="size-4" aria-hidden="true" />} onClick={load} disabled={!result && !error}>
            Check again
          </Button>
          <Button onClick={close}>Close</Button>
        </>
      }
    >
      {!workspaceId ? (
        <EmptyState icon={<History className="size-5" />} title="Open a repository" body="CLI conversations are listed for the repository they were started in." action={<OpenRepositoryButton />} />
      ) : error ? (
        <p role="alert" className="m-0 text-ink-muted">
          {error}
        </p>
      ) : !result ? (
        <Waiting>Asking the agents for their conversations…</Waiting>
      ) : (
        <div className="flex flex-col gap-3">
          <div role="group" aria-label="Which conversations" className="flex flex-wrap items-center gap-2">
            <ToggleButton pressed={!everywhere} onClick={() => setEverywhere(false)}>
              This repository · {here.length}
            </ToggleButton>
            <ToggleButton pressed={everywhere} onClick={() => setEverywhere(true)}>
              All folders · {result.sessions.length}
            </ToggleButton>
            <span className="text-[12px] text-ink-muted" data-testid="cli-count">
              {shown.length === 1 ? '1 conversation can be continued' : `${shown.length} conversations can be continued`}
            </span>
          </div>
          {shown.length === 0 ? (
            <p className="m-0 text-ink-muted">{everywhere ? 'The agents keep no conversations that ADE has not continued already.' : 'No conversations found for this repository. A conversation counts when it was started in the repository, one of its subfolders or one of its worktrees. All folders lists the others.'}</p>
          ) : (
            <ul className="m-0 flex max-h-[50vh] list-none flex-col gap-2 overflow-y-auto p-0" aria-label="CLI conversations">
              {shown.map((s) => (
                <li key={`${s.agentId}:${s.sessionId}`}>
                  <button
                    type="button"
                    onClick={() => void choose(s)}
                    disabled={!!starting}
                    aria-busy={starting === `${s.agentId}:${s.sessionId}` || undefined}
                    className="flex w-full items-center gap-3 rounded-[var(--radius)] border border-line bg-surface px-3 py-2.5 text-left transition-colors duration-[var(--motion)] hover:border-accent disabled:cursor-wait disabled:opacity-60"
                  >
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="truncate font-semibold">{s.title ?? 'Untitled conversation'}</span>
                      <span className="text-[12px] text-ink-muted">
                        {AGENT_LABELS[s.agentId]}
                        {s.where ? ` · in ${s.where}` : ''}
                        {when(s.updatedAt) ? ` · ${when(s.updatedAt)}` : ''}
                      </span>
                    </span>
                    {starting === `${s.agentId}:${s.sessionId}` ? (
                      <Spinner label="Continuing" />
                    ) : (
                      <ChevronRight className="size-4 shrink-0 text-ink-muted" aria-hidden="true" />
                    )}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {result.problems.map((p) => (
            <p key={p.agentId} className="m-0 text-[12px] text-ink-muted">
              {AGENT_LABELS[p.agentId as keyof typeof AGENT_LABELS] ?? p.agentId}: {p.message}
            </p>
          ))}
        </div>
      )}
    </Modal>
  );
}
