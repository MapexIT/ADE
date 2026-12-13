import { SessionLabel } from '../SessionMark.tsx';
import type { WorktreePort, WorktreeProcess, WorktreeRow, WorktreesView } from '@ade/contracts';
import { bytesText, lossSentence, worktreeAgo, wrongServerLine, wrongServerPrompt } from '@ade/session-core';
import { Button, EmptyState, SectionLabel } from '@ade/ui';
import { Ban, FolderTree, SendHorizontal } from 'lucide-react';
import type { ReactNode } from 'react';
import { fillComposer } from '../../lib/baseline.ts';
import { host } from '../../lib/bridge.ts';
import { attempt, useStore } from '../../lib/store.ts';
import { REASON_TEXT, sessionTerminals } from '../../lib/worktrees.ts';
import { Tooltip } from '../Tooltip.tsx';

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-2 border-b border-line px-4 py-3">
      <SectionLabel>{title}</SectionLabel>
      {children}
    </section>
  );
}

const time = (ms: number | null, now: number) => (ms === null ? 'Not available' : `started ${worktreeAgo(now - ms)}`);

/**
 * CN-11: the selected worktree in four sections: what would be lost, its folders, its processes (with Stop) and its
 * ports (with the wrong-server lines and Tell the agent). Not a live region: the processes would chatter.
 */
export function WorktreeDetails({ view, row, now }: { view: WorktreesView; row: WorktreeRow | null; now: number }) {
  const ask = useStore((s) => s.set);
  const toast = useStore((s) => s.toast);
  const sessions = useStore((s) => s.sessions);
  if (!row) return <EmptyState icon={<FolderTree className="size-5" aria-hidden="true" />} title="No worktree selected" body="Select a worktree to see what it holds, what runs in it and what removing it would lose." />;
  const checkout = !row.sessionId;

  const stop = (procs: WorktreeProcess[]) => {
    const names = procs.map((p) => `${p.name} (${p.pid})`).join(', ');
    ask({
      confirm: {
        title: procs.length > 1 ? `Stop ${procs.length} processes?` : `Stop ${procs[0]!.name}?`,
        body: `${names} in ${row.title} and everything ${procs.length > 1 ? 'they' : 'it'} started will be ended. Unsaved work in ${procs.length > 1 ? 'those programs' : 'that program'} is lost.`,
        confirmLabel: procs.length > 1 ? 'Stop all' : 'Stop process',
        danger: true,
        onConfirm: async () => {
          const res = await attempt(() => host.call('worktrees.stopProcess', { workspaceId: view.workspaceId, path: row.path, processes: procs.map((p) => ({ pid: p.pid, startedAt: p.startedAt })), terminals: sessionTerminals() }));
          if (!res) return;
          for (const r of res.refused) toast(r, 'danger');
          if (res.stopped.length) toast(`Stopped ${res.stopped.length === 1 ? 'one process' : `${res.stopped.length} processes`}.`);
        },
      },
    });
  };

  const tell = (sessionId: string, p: WorktreePort) => fillComposer(sessionId, wrongServerPrompt(p));
  const canTell = (sessionId: string) => {
    const s = sessions[sessionId];
    return !!s && s.state !== 'landed' && s.state !== 'discarded';
  };
  const held = view.ports.filter((p) => row.processes.some((x) => x.pid === p.pid));
  // Ports this session called that another worktree (or a process outside ADE) answers.
  const called = row.sessionId ? [...view.ports, ...view.strayPorts].filter((p) => p.calledBy.some((c) => c.sessionId === row.sessionId)) : [];
  const stoppable = row.processes.filter((p) => !p.isAgent);

  return (
    <div className="flex h-full min-h-0 flex-col overflow-auto">
      <div className="border-b border-line px-4 py-3">
        <Tooltip label={row.title}><h2 className="m-0 flex min-w-0 text-[16px] font-semibold">
          {row.sessionId ? <SessionLabel sessionId={row.sessionId} fallback={row.title} size="md" /> : <span className="truncate">{row.title}</span>}
        </h2></Tooltip>
        <Tooltip label={row.path}><p className="m-0 truncate font-mono text-[12px] text-ink-muted">
          {row.path}
        </p></Tooltip>
      </div>

      <Section title="What would be lost">
        {checkout ? (
          <p className="m-0 text-ink-muted">Your checkout is never slimmed or removed here.</p>
        ) : (
          <>
            <p className="m-0">{lossSentence(row.verdict)}</p>
            {row.verdict.files.length ? (
              <ul className="m-0 flex list-none flex-col gap-0.5 p-0 font-mono text-[12px]">
                {row.verdict.files.map((f) => (
                  <Tooltip key={f} label={f}><li className="truncate">
                    {f}
                  </li></Tooltip>
                ))}
              </ul>
            ) : null}
          </>
        )}
      </Section>

      <Section title="Folders">
        {!checkout && !row.canSlim && row.slimReason ? <p className="m-0 text-[12px] text-ink-muted">Slim is not available now: {row.slimReason}</p> : null}
        {!row.size ? (
          <p className="m-0 text-ink-muted">Not measured. Measure the worktree to see which folders can be rebuilt.</p>
        ) : row.size.unavailable ? (
          <p className="m-0 text-ink-muted">Not available: the folder could not be read while it was measured.</p>
        ) : (
          <>
            {row.size.folders.length ? (
              <ul className="m-0 flex list-none flex-col gap-1 p-0">
                {row.size.folders.map((f) => (
                  <li key={f.path} className="flex items-baseline justify-between gap-3 text-[12px]">
                    <Tooltip label={f.path}><span className="min-w-0 truncate font-mono">
                      {f.path}
                    </span></Tooltip>
                    <span className="shrink-0 text-ink-muted">
                      {bytesText(f.bytes)} · can be rebuilt
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="m-0 text-ink-muted">No ignored folders.</p>
            )}
            <p className="m-0 flex items-baseline justify-between gap-3 text-[12px]">
              <span className="font-semibold tabular-nums">Your work</span>
              <span>{bytesText(row.size.work)}</span>
            </p>
            <p className="m-0 text-[11px] text-ink-muted">Hard links counted once. Loose ignored files, such as a copied .env, count as your work.</p>
          </>
        )}
      </Section>

      <Section title="Processes">
        {!view.processesAvailable ? (
          <Tooltip label={view.processesReason ?? undefined}><p className="m-0 text-ink-muted">
            Not available{view.processesReason ? `: ${view.processesReason}` : ''}
          </p></Tooltip>
        ) : row.processes.length ? (
          <>
            {stoppable.length > 1 ? (
              <div>
                <Button size="dense" icon={<Ban className="size-4" aria-hidden="true" />} onClick={() => stop(stoppable)}>
                  Stop all ({stoppable.length})
                </Button>
              </div>
            ) : null}
            <ul className="m-0 flex list-none flex-col gap-2 p-0">
              {row.processes.map((p) => (
                <li key={p.pid} className="flex flex-col gap-1 rounded-[var(--radius-small)] border border-line bg-surface-sunken/50 px-3 py-2">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="font-semibold">{p.name}</span>
                    <span className="text-[12px] text-ink-muted">pid {p.pid}</span>
                    <span className="text-[12px] text-ink-muted tabular-nums">{p.memoryBytes !== null ? bytesText(p.memoryBytes) : 'Memory not available'}</span>
                    <span className="text-[12px] text-ink-muted">{time(p.startedAt, now)}</span>
                    <span className="text-[12px]">{p.isAgent ? "The session's agent" : REASON_TEXT[p.reason]}</span>
                    <span className="ml-auto">
                      {p.isAgent ? (
                        <Button size="dense" variant="ghost" disabled>
                          End the session instead
                        </Button>
                      ) : (
                        <Button size="dense" variant="ghost" icon={<Ban className="size-4" aria-hidden="true" />} onClick={() => stop([p])} aria-label={`Stop ${p.name} (${p.pid})`}>
                          Stop
                        </Button>
                      )}
                    </span>
                  </div>
                  {p.commandLine ? (
                    <Tooltip label={p.commandLine}><code className="block truncate font-mono text-[11px] text-ink-muted">
                      {p.commandLine}
                    </code></Tooltip>
                  ) : null}
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p className="m-0 text-ink-muted">Nothing runs in this worktree.</p>
        )}
      </Section>

      <Section title="Ports">
        {!view.portsAvailable ? (
          <Tooltip label={view.portsReason ?? undefined}><p className="m-0 text-ink-muted">
            Not available{view.portsReason ? `: ${view.portsReason}` : ''}
          </p></Tooltip>
        ) : (
          <>
            {held.length ? (
              <ul className="m-0 flex list-none flex-col gap-2 p-0">
                {held.map((p) => (
                  <li key={`${p.port}:${p.pid}`} className="flex flex-col gap-1 text-[12px]">
                    <span>
                      <span className="mr-2 rounded-[var(--radius-small)] border border-line px-1.5 font-mono">{p.port}</span>
                      {p.processName} (pid {p.pid})
                    </span>
                    {p.calledBy.map((c) => (
                      <span key={c.sessionId} className="flex flex-wrap items-center gap-2 font-semibold text-attention">
                        {wrongServerLine(p, c, now)}
                        {canTell(c.sessionId) ? (
                          <Button size="dense" variant="primary" icon={<SendHorizontal className="size-4" aria-hidden="true" />} onClick={() => tell(c.sessionId, p)}>
                            Tell {c.title}
                          </Button>
                        ) : null}
                      </span>
                    ))}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="m-0 text-ink-muted">This worktree holds no listening port.</p>
            )}
            {called.length ? (
              <div className="flex flex-col gap-2 border-t border-line pt-2">
                <p className="m-0 text-[12px] font-semibold">Answers from another worktree: ports this session called that something else holds</p>
                {called.map((p) => {
                  const c = p.calledBy.find((x) => x.sessionId === row.sessionId)!;
                  return (
                    <div key={`c${p.port}:${p.pid}`} className="flex flex-wrap items-center gap-2 text-[12px] text-attention">
                      <span>{wrongServerLine(p, c, now)}</span>
                      {canTell(row.sessionId!) ? (
                        <Button size="dense" variant="primary" icon={<SendHorizontal className="size-4" aria-hidden="true" />} onClick={() => tell(row.sessionId!, p)}>
                          Tell the agent
                        </Button>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            ) : null}
          </>
        )}
      </Section>
    </div>
  );
}
