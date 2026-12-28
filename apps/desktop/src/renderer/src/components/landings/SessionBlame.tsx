import type { LandedBlame, LandedBlameLine } from '@ade/contracts';
import { Button, cx, Waiting } from '@ade/ui';
import { useVirtualizer } from '@tanstack/react-virtual';
import { ScanText } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { host } from '../../lib/bridge.ts';
import { relativeTime } from '../../lib/git-graph.ts';
import { useGitPage } from '../../lib/git-page.ts';
import { agentName, blameSummary, gutterWords, MATCH_WORDS, startsGroup, turnWords } from '../../lib/landed-blame.ts';
import { openSession } from '../../lib/open-session.ts';
import { useStore } from '../../lib/store.ts';
import { Modal } from '../Modal.tsx';
import { Tooltip } from '../Tooltip.tsx';

/**
 * RV-28: the visible button of a file view that opens Blame after landing for a file of the checkout. `why` disables
 * it and says why (a file of a session worktree, another worktree on the Git page).
 */
export function SessionBlameButton({ workspaceId, path, why }: { workspaceId: string | null; path: string | null; why?: string | null }) {
  const [open, setOpen] = useState(false);
  const reason = why ?? (!workspaceId || !path ? 'Open a repository first' : null);
  return (
    <>
      <Tooltip label={reason ?? 'Which ADE session, prompt and approval each line of this file in your checkout came from'}>
        <Button size="dense" icon={<ScanText className="size-4" aria-hidden="true" />} disabled={!!reason} onClick={() => setOpen(true)}>
          Session blame
        </Button>
      </Tooltip>
      {open && workspaceId && path ? <SessionBlameDialog workspaceId={workspaceId} path={path} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

/** RV-28 on the Git page: blame is for the checkout, so it is off while the page works in another worktree. */
export function GitSessionBlame({ path }: { path: string | null }) {
  const workspaceId = useGitPage((s) => s.workspaceId);
  const worktree = useGitPage((s) => s.worktree);
  const why = worktree ? 'Session blame reads your checkout; switch the Git page back to it first' : !path ? 'The file is not in your checkout now' : null;
  return <SessionBlameButton workspaceId={workspaceId} path={path} why={why} />;
}

/** Selects the session, switches to Sessions and scrolls its timeline to the turn's prompt or tool call. */
async function openAt(sessionId: string, focusKey: string | null) {
  if (!(await openSession(sessionId))) return;
  await useStore.getState().loadSession(sessionId).catch(() => undefined);
  useStore.getState().set({ timelineFocus: focusKey ? { sessionId, key: focusKey, seq: Date.now() } : null });
}

export function SessionBlameDialog({ workspaceId, path, onClose }: { workspaceId: string; path: string; onClose(): void }) {
  const [got, setGot] = useState<{ blame?: LandedBlame; error?: string } | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    host.call('landings.blame', { workspaceId, path }).then(
      (blame) => live && setGot({ blame }),
      (err: Error) => live && setGot({ error: err.message }),
    );
    return () => {
      live = false;
    };
  }, [workspaceId, path]);
  const blame = got?.blame ?? null;
  const line = blame && selected !== null ? (blame.lines[selected] ?? null) : null;
  return (
    <Modal open wide onOpenChange={(o) => !o && onClose()} title="Session blame" description={`${path}, as it is in your checkout. From ADE's own records of what landed; nothing is written into the repository.`} footer={<Button onClick={onClose}>Close</Button>}>
      <div className="flex h-[60vh] min-h-0 flex-col gap-2">
        {got?.error ? (
          <p role="alert" className="m-0">{got.error}</p>
        ) : !blame ? (
          <Waiting>Reading the history of the file…</Waiting>
        ) : (
          <>
            <p className="m-0 text-[12px] text-ink-muted" data-testid="session-blame-summary">{blameSummary(blame)}</p>
            {blame.lines.length ? <BlameRows blame={blame} selected={selected} onSelect={setSelected} onClose={onClose} /> : null}
            {line ? <LineDetail blame={blame} line={line} onClose={onClose} /> : blame.lines.length ? <p className="m-0 text-[12px] text-ink-muted">Pick a line to see where it came from.</p> : null}
          </>
        )}
      </div>
    </Modal>
  );
}

function BlameRows({ blame, selected, onSelect, onClose }: { blame: LandedBlame; selected: number | null; onSelect(i: number): void; onClose(): void }) {
  const box = useRef<HTMLDivElement>(null);
  const lines = blame.lines;
  const virtual = useVirtualizer({ count: lines.length, getScrollElement: () => box.current, estimateSize: () => 22, overscan: 20 });
  return (
    <div ref={box} role="list" aria-label={`Lines of ${blame.path}`} className="min-h-0 flex-1 overflow-auto rounded-[var(--radius)] border border-line bg-bg font-mono text-[12px]">
      <div style={{ height: virtual.getTotalSize(), position: 'relative', minWidth: `calc(${Math.max(...lines.map((l) => l.text.length))}ch + 420px)` }}>
        {virtual.getVirtualItems().map((v) => {
          const l = lines[v.index]!;
          const first = startsGroup(lines, v.index);
          const landing = l.landing === null ? null : blame.landings[l.landing]!;
          const origin = landing && l.origin !== null ? (landing.origins[l.origin] ?? null) : null;
          return (
            <div role="listitem" key={v.key} className={cx('absolute left-0 flex w-full items-center gap-2 whitespace-pre', first && v.index > 0 && 'border-t border-line', selected === v.index && 'bg-accent-tint')} style={{ height: v.size, transform: `translateY(${v.start}px)` }}>
              <span className="w-96 shrink-0 truncate pl-2 font-sans">
                {!first ? null : landing ? (
                  <Tooltip label={`${gutterWords(blame, l)}\n${MATCH_WORDS[l.match]}${landing.sessionKept ? '' : '\nThe session was deleted with its history.'}`}>
                    <button
                      type="button"
                      data-testid="session-blame-open"
                      disabled={!landing.sessionKept}
                      className="max-w-full truncate rounded-[var(--radius-small)] text-left text-accent-soft hover:underline disabled:text-ink-muted disabled:no-underline"
                      onClick={() => {
                        onClose();
                        void openAt(landing.sessionId, origin?.focusKey ?? null);
                      }}
                    >
                      {gutterWords(blame, l)}
                    </button>
                  </Tooltip>
                ) : (
                  <span className="text-ink-muted">{gutterWords(blame, l)}</span>
                )}
              </span>
              <button type="button" aria-label={`Line ${l.line}: where it came from`} aria-pressed={selected === v.index} className="flex min-w-0 flex-1 items-center gap-2 rounded-[var(--radius-small)] text-left hover:bg-surface-raised" onClick={() => onSelect(v.index)}>
                <span className="w-10 shrink-0 text-right text-ink-muted select-none">{l.line}</span>
                <span className="[tab-size:4]">{l.text}</span>
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function LineDetail({ blame, line, onClose }: { blame: LandedBlame; line: LandedBlameLine; onClose(): void }) {
  const landing = line.landing === null ? null : blame.landings[line.landing]!;
  const origin = landing && line.origin !== null ? (landing.origins[line.origin] ?? null) : null;
  const commit = /^0+$/.test(line.hash) ? 'Not committed yet' : `${line.hash.slice(0, 7)} ${line.summary}, ${line.author}, ${relativeTime(line.time)}`;
  return (
    <section aria-label={`Line ${line.line}`} data-testid="session-blame-detail" className="ade-fade-in flex flex-col gap-1 rounded-[var(--radius)] border border-line p-3 text-[12px]">
      <p className="m-0 font-semibold">{landing ? landing.sessionTitle : MATCH_WORDS[line.match]}</p>
      {landing ? (
        <dl className="m-0 grid grid-cols-[8rem_1fr] gap-x-3 gap-y-1">
          <dt className="text-ink-muted">Agent</dt>
          <dd className="m-0">{agentName(landing.agentId)}</dd>
          <dt className="text-ink-muted">Turn</dt>
          <dd className="m-0">{turnWords(origin)}</dd>
          <dt className="text-ink-muted">Prompt</dt>
          <dd className="m-0">{origin?.prompt ?? (landing.sessionKept ? 'Not known for this line' : 'Deleted with the session history')}</dd>
          <dt className="text-ink-muted">Approval</dt>
          <dd className="m-0">{origin?.approval ?? (origin && origin.kind === 'agent' && landing.sessionKept ? 'None was asked in the turn' : 'Not known for this line')}</dd>
          <dt className="text-ink-muted">Landed</dt>
          <dd className="m-0">{new Date(landing.landedAt).toLocaleString('en-GB')} ({landing.mode === 'commit' ? 'as a commit' : 'as uncommitted changes'})</dd>
          <dt className="text-ink-muted">Matched</dt>
          <dd className="m-0">{MATCH_WORDS[line.match]}</dd>
          <dt className="text-ink-muted">Commit</dt>
          <dd className="m-0 font-mono">{commit}</dd>
        </dl>
      ) : (
        <p className="m-0 font-mono text-ink-muted">{commit}</p>
      )}
      {landing ? (
        <div>
          <Tooltip label={landing.sessionKept ? null : 'The session was deleted with its history'}>
            <Button
              size="dense"
              disabled={!landing.sessionKept}
              onClick={() => {
                onClose();
                void openAt(landing.sessionId, origin?.focusKey ?? null);
              }}
            >
              {origin?.turnIndex != null ? `Open the session at turn ${origin.turnIndex + 1}` : 'Open the session'}
            </Button>
          </Tooltip>
        </div>
      ) : null}
    </section>
  );
}
