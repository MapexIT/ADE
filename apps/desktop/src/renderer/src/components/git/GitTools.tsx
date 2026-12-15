import type { GitBlameLine, GitComparison, GitHistoryEntry, GitListedCommit, GitRebasePlan, GitReflogEntry, RebaseStep } from '@ade/contracts';
import { Badge, Button, cx, Tabs, Waiting } from '@ade/ui';
import { useVirtualizer } from '@tanstack/react-virtual';
import { ArrowDown, ArrowUp, Search, Undo2 } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { host } from '../../lib/bridge.ts';
import { relativeTime } from '../../lib/git-graph.ts';
import { mergedBranches, openForm, plural, shortHash, useGitPage, type SearchBy } from '../../lib/git-page.ts';
import { Field, inputClass, Modal } from '../Modal.tsx';
import { Tooltip } from '../Tooltip.tsx';
import { FileDiffView, FileList } from './CommitPane.tsx';
import { newBranchForm, resetForm } from './forms.ts';
import { checkClass, GitFormDialog } from './GitFormDialog.tsx';

/** HI-18: the dialogs of the Git page that are more than a form. One is open at a time. */
export function GitTools({ jump }: { jump(hash: string): void }) {
  const tool = useGitPage((s) => s.tool);
  const close = () => useGitPage.getState().setTool(null);
  const go = (hash: string) => {
    close();
    jump(hash);
  };
  if (!tool) return null;
  switch (tool.kind) {
    case 'form':
      return <GitFormDialog key={tool.spec.title} spec={tool.spec} onClose={close} />;
    case 'rebase-plan':
      return <RebasePlanDialog from={tool.from} onClose={close} />;
    case 'compare':
      return <CompareDialog from={tool.from} to={tool.to} onClose={close} go={go} />;
    case 'search':
      return <SearchDialog by={tool.by} text={tool.text} onClose={close} go={go} />;
    case 'blame':
      return <BlameDialog path={tool.path} rev={tool.rev} onClose={close} go={go} />;
    case 'reflog':
      return <ReflogDialog refName={tool.ref} onClose={close} go={go} />;
    case 'history':
      return <HistoryDialog onClose={close} />;
    case 'command':
      return <CommandDialog onClose={close} />;
    case 'clean-up':
      return <CleanUpDialog onClose={close} />;
  }
}

const at = () => {
  const { workspaceId, worktree } = useGitPage.getState();
  return { workspaceId: workspaceId ?? '', worktree };
};

/** Asks the host once per key, and says so when it fails. */
function useAsked<T>(key: string, ask: () => Promise<T>): { value: T | null; error: string | null } {
  const [got, setGot] = useState<{ key: string; value: T | null; error: string | null } | null>(null);
  useEffect(() => {
    let live = true;
    ask().then(
      (value) => live && setGot({ key, value, error: null }),
      (err: Error) => live && setGot({ key, value: null, error: err.message }),
    );
    return () => {
      live = false;
    };
    // `ask` is a new function on every render; the key says when the question changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return got?.key === key ? got : { value: null, error: null };
}

function Answer<T>({ asked, waiting, children }: { asked: { value: T | null; error: string | null }; waiting: string; children(value: T): ReactNode }) {
  if (asked.error) return <p role="alert" className="m-0">{asked.error}</p>;
  return asked.value === null ? <Waiting>{waiting}</Waiting> : <>{children(asked.value)}</>;
}

const rowClass = 'flex min-h-8 w-full min-w-0 items-center gap-3 rounded-[var(--radius-small)] px-2 text-left text-[12px] hover:bg-surface-raised';

function CommitList({ commits, go, label, empty }: { commits: GitListedCommit[]; go(hash: string): void; label: string; empty: string }) {
  if (!commits.length) return <p className="m-0 text-[12px] text-ink-muted">{empty}</p>;
  return (
    <ul aria-label={label} className="m-0 list-none p-0">
      {commits.map((c) => (
        <li key={c.hash}>
          <button type="button" className={rowClass} onClick={() => go(c.hash)}>
            <span className="shrink-0 font-mono text-accent-soft">{c.hash.slice(0, 7)}</span>
            <span className="min-w-0 flex-1 truncate">{c.subject}</span>
            <span className="max-w-40 shrink-0 truncate text-ink-muted">{c.author}</span>
            <span className="w-28 shrink-0 text-right text-ink-muted">{relativeTime(c.time)}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

// ------------------------------------------------------------------------------------------------ edit commits

type Row = GitRebasePlan['commits'][number] & { action: RebaseStep['action']; text: string };
const ACTIONS: { value: RebaseStep['action']; label: string }[] = [
  { value: 'pick', label: 'Keep' },
  { value: 'reword', label: 'Change message' },
  { value: 'squash', label: 'Join with the one above, edit message' },
  { value: 'fixup', label: 'Join with the one above, drop message' },
  { value: 'drop', label: 'Remove' },
];

function RebasePlanDialog({ from, onClose }: { from: string; onClose(): void }) {
  const asked = useAsked(from, () => host.call('git.rebasePlan', { ...at(), from }));
  return <Answer asked={asked} waiting="">{(plan) => <RebasePlan plan={plan} onClose={onClose} />}</Answer>;
}

/** An interactive rebase as a list: oldest first, the order Git applies them in. */
function RebasePlan({ plan, onClose }: { plan: GitRebasePlan; onClose(): void }) {
  const run = useGitPage((s) => s.run);
  const [rows, setRows] = useState<Row[]>(() => plan.commits.map((c) => ({ ...c, action: 'pick', text: c.message })));
  const list = useRef<HTMLOListElement>(null);
  const change = (i: number, patch: Partial<Row>) => setRows((r) => r.map((x, n) => (n === i ? { ...x, ...patch } : x)));
  const move = (i: number, by: -1 | 1) => {
    setRows((r) => {
      const next = [...r];
      [next[i], next[i + by]] = [next[i + by]!, next[i]!];
      return next;
    });
    // The focus follows the commit that moved, so it can be moved again.
    requestAnimationFrame(() => list.current?.querySelectorAll<HTMLElement>(`[data-move="${by}"]`)[i + by]?.focus());
  };
  /** Choosing to join starts from both messages, as Git does. */
  const choose = (i: number, action: RebaseStep['action']) => {
    let above = i - 1;
    while (above >= 0 && rows[above]!.action === 'drop') above--;
    change(i, { action, text: action === 'squash' && above >= 0 ? `${rows[above]!.text}\n\n${rows[i]!.message}` : rows[i]!.message });
  };
  const changed = rows.some((r, i) => r.action !== 'pick' || r.hash !== plan.commits[i]!.hash);
  const first = rows.find((r) => r.action !== 'drop');
  const pushed = rows.some((r) => r.pushed);
  const why = !first ? 'Keep at least one commit.' : first.action === 'squash' || first.action === 'fixup' ? 'The first commit has nothing above it to join.' : rows.some((r) => (r.action === 'reword' || r.action === 'squash') && !r.text.trim()) ? 'A message is empty.' : !changed ? 'Nothing changed yet.' : null;
  return (
    <Modal
      open
      wide
      onOpenChange={(o) => !o && onClose()}
      title="Edit commits"
      description="Oldest first. Reorder, reword, join or remove; nothing changes until you press Rewrite. You can undo it."
      footer={
        plan.refused ? (
          <Button onClick={onClose}>Close</Button>
        ) : (
          <>
            {why ? <span className="mr-auto self-center text-[12px] text-ink-muted">{why}</span> : null}
            <Button onClick={onClose}>Cancel</Button>
            <Button
              variant="primary"
              disabled={!!why}
              onClick={() => {
                onClose();
                void run({ kind: 'rebase-plan', head: plan.head, base: plan.base, steps: rows.map((r) => ({ hash: r.hash, action: r.action, message: r.action === 'reword' || r.action === 'squash' ? r.text : null })) }, 'Rewriting the commits');
              }}
            >
              Rewrite {plural(rows.length, 'commit')}
            </Button>
          </>
        )
      }
    >
      {plan.refused ? (
        <p className="m-0">{plan.refused}</p>
      ) : (
        <>
          {pushed ? <p className="m-0 mb-3 rounded-[var(--radius)] border border-attention-line bg-attention-tint p-3 text-[12px]">Some of these are on a remote already. After rewriting them you will have to overwrite the remote branch, and others who have it will need to follow.</p> : null}
          <ol ref={list} aria-label="Commits to edit" className="m-0 flex list-none flex-col gap-1 p-0">
            {rows.map((r, i) => (
              <li key={r.hash} className={cx('rounded-[var(--radius)] border border-line p-2', r.action === 'drop' && 'border-dashed')}>
                <div className="flex items-center gap-2 text-[12px]">
                  <Button size="icon" variant="ghost" data-move="-1" aria-label={`Move ${r.subject} up`} disabled={i === 0} className="!size-7 !min-h-7 !min-w-7" onClick={() => move(i, -1)}>
                    <ArrowUp className="size-4" aria-hidden="true" />
                  </Button>
                  <Button size="icon" variant="ghost" data-move="1" aria-label={`Move ${r.subject} down`} disabled={i === rows.length - 1} className="!size-7 !min-h-7 !min-w-7" onClick={() => move(i, 1)}>
                    <ArrowDown className="size-4" aria-hidden="true" />
                  </Button>
                  <span className="shrink-0 font-mono text-accent-soft">{r.hash.slice(0, 7)}</span>
                  <span className={cx('min-w-0 flex-1 truncate', r.action === 'drop' && 'text-ink-muted line-through')}>{r.subject}</span>
                  {r.pushed ? <Badge>on a remote</Badge> : null}
                  <select aria-label={`What to do with ${r.subject}`} value={r.action} onChange={(e) => choose(i, e.target.value as Row['action'])} className={`${inputClass} !min-h-8 max-w-56`}>
                    {ACTIONS.map((a) => (
                      <option key={a.value} value={a.value}>
                        {a.label}
                      </option>
                    ))}
                  </select>
                </div>
                {r.action === 'reword' || r.action === 'squash' ? <textarea aria-label={`Message for ${r.subject}`} rows={4} value={r.text} onChange={(e) => change(i, { text: e.target.value })} className={`${inputClass} mt-2 w-full py-2`} /> : null}
              </li>
            ))}
          </ol>
        </>
      )}
    </Modal>
  );
}

// ------------------------------------------------------------------------------------------- compare and search

function CompareDialog({ from: a, to: b, onClose, go }: { from: string; to: string; onClose(): void; go(hash: string): void }) {
  const [draft, setDraft] = useState({ from: a, to: b });
  const [range, setRange] = useState({ from: a, to: b });
  const [tab, setTab] = useState<'files' | 'from' | 'to'>('files');
  const [path, setPath] = useState<string | null>(null);
  const graph = useGitPage((s) => s.graph);
  const asked = useAsked<GitComparison>(`${range.from}...${range.to}`, () => host.call('git.compare', { ...at(), ...range }));
  const names = [...new Set(['HEAD', ...(graph?.branches.map((x) => x.name) ?? [])])];
  useEffect(() => useGitPage.getState().mark(null), []);
  return (
    <Modal open wide onOpenChange={(o) => !o && onClose()} title="Compare" description="What the second version has that the first does not, counted from where they parted." footer={<Button onClick={onClose}>Close</Button>}>
      <div className="flex h-[60vh] min-h-0 flex-col gap-3">
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            setRange({ from: draft.from.trim(), to: draft.to.trim() });
          }}
        >
          <datalist id="git-revs">
            {names.map((n) => (
              <option key={n} value={n} />
            ))}
          </datalist>
          {(['from', 'to'] as const).map((k) => (
            <Field key={k} label={k === 'from' ? 'From' : 'To'} htmlFor={`compare-${k}`} className="min-w-40 flex-1">
              <input id={`compare-${k}`} list="git-revs" spellCheck={false} value={draft[k]} onChange={(e) => setDraft({ ...draft, [k]: e.target.value })} className={`${inputClass} !min-h-9 font-mono`} />
            </Field>
          ))}
          <Button size="dense" onClick={() => { setDraft({ from: draft.to, to: draft.from }); setRange({ from: draft.to.trim(), to: draft.from.trim() }); }}>
            Swap
          </Button>
          <Button size="dense" type="submit" variant="primary" disabled={!draft.from.trim() || !draft.to.trim()}>
            Compare
          </Button>
        </form>
        <Answer asked={asked} waiting="Comparing…">
          {(c) => {
            const file = c.files.find((f) => f.path === path) ?? c.files[0] ?? null;
            return (
              <>
                <Tabs label="Comparison" size="dense" value={tab} onChange={setTab} items={[{ value: 'files', label: `Files (${c.files.length})` }, { value: 'to', label: `Only in ${shortHash(range.to)} (${c.onlyTo.length})` }, { value: 'from', label: `Only in ${shortHash(range.from)} (${c.onlyFrom.length})` }]} />
                {tab === 'files' ? (
                  <div className="flex min-h-0 flex-1 gap-3">
                    <div className="w-2/5 min-w-0 overflow-auto">
                      <FileList files={c.files} current={file} onFile={(f) => setPath(f.path)} empty="No file differs." />
                    </div>
                    <FileDiffView file={file} loadKey={`${c.from}..${c.to}`} load={(f) => host.call('git.rangeDiff', { ...at(), from: c.from, to: c.to, path: f.path, oldPath: f.oldPath })} />
                  </div>
                ) : (
                  <div className="min-h-0 flex-1 overflow-auto">
                    <CommitList label="Commits" commits={tab === 'to' ? c.onlyTo : c.onlyFrom} go={go} empty="None." />
                  </div>
                )}
              </>
            );
          }}
        </Answer>
      </div>
    </Modal>
  );
}

const BY: { value: SearchBy; label: string }[] = [
  { value: 'message', label: 'Message' },
  { value: 'author', label: 'Author' },
  { value: 'content', label: 'Text added or removed' },
  { value: 'file', label: 'File' },
  { value: 'hash', label: 'Hash' },
];

function SearchDialog({ by: startBy, text: startText, onClose, go }: { by: SearchBy; text: string; onClose(): void; go(hash: string): void }) {
  const [by, setBy] = useState(startBy);
  const [text, setText] = useState(startText);
  const [asking, setAsking] = useState({ by: startBy, text: startText });
  useEffect(() => {
    const t = setTimeout(() => setAsking({ by, text: text.trim() }), 350);
    return () => clearTimeout(t);
  }, [by, text]);
  const asked = useAsked<GitListedCommit[]>(`${asking.by}:${asking.text}`, () => (asking.text ? host.call('git.search', { ...at(), ...asking }) : Promise.resolve([])));
  return (
    <Modal open wide onOpenChange={(o) => !o && onClose()} title="Search commits" description="In every branch, remote branch and tag. Choose one to see it in the graph." footer={<Button onClick={onClose}>Close</Button>}>
      <div className="flex h-[60vh] min-h-0 flex-col gap-3">
        <div className="flex gap-2">
          <select aria-label="Search in" value={by} onChange={(e) => setBy(e.target.value as SearchBy)} className={inputClass}>
            {BY.map((b) => (
              <option key={b.value} value={b.value}>
                {b.label}
              </option>
            ))}
          </select>
          <span className="relative min-w-0 flex-1">
            <Search className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-muted" aria-hidden="true" />
            <input type="search" aria-label="Search text" autoFocus spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} className={`${inputClass} w-full !pl-9`} />
          </span>
        </div>
        <div className="min-h-0 flex-1 overflow-auto">
          <Answer asked={asked} waiting="Searching…">
            {(list) => <CommitList label="Found commits" commits={list} go={go} empty={asking.text ? 'No commit matches.' : 'Type what to look for.'} />}
          </Answer>
        </div>
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------------------------------- blame and reflog

function BlameDialog({ path, rev, onClose, go }: { path: string; rev: string | null; onClose(): void; go(hash: string): void }) {
  const asked = useAsked<GitBlameLine[]>(`${rev}:${path}`, () => host.call('git.blame', { ...at(), rev, path }));
  return (
    <Modal open wide onOpenChange={(o) => !o && onClose()} title="Who wrote each line" description={`${path}${rev ? ` in ${shortHash(rev)}` : ', as it is now'}`} footer={<Button onClick={onClose}>Close</Button>}>
      <div className="flex h-[60vh] min-h-0 flex-col">
        <Answer asked={asked} waiting="Reading the history of the file…">
          {(lines) => <BlameLines lines={lines} go={go} />}
        </Answer>
      </div>
    </Modal>
  );
}

function BlameLines({ lines, go }: { lines: GitBlameLine[]; go(hash: string): void }) {
  const box = useRef<HTMLDivElement>(null);
  const virtual = useVirtualizer({ count: lines.length, getScrollElement: () => box.current, estimateSize: () => 22, overscan: 20 });
  if (!lines.length) return <p className="m-0 text-ink-muted">The file is empty.</p>;
  return (
    <div ref={box} className="min-h-0 flex-1 overflow-auto rounded-[var(--radius)] border border-line bg-bg font-mono text-[12px]">
      <div style={{ height: virtual.getTotalSize(), position: 'relative', minWidth: `calc(${Math.max(...lines.map((l) => l.text.length))}ch + 320px)` }}>
        {virtual.getVirtualItems().map((v) => {
          const l = lines[v.index]!;
          const same = lines[v.index - 1]?.hash === l.hash;
          const uncommitted = /^0+$/.test(l.hash);
          return (
            <div key={v.key} className={cx('absolute left-0 flex w-full items-center gap-2 whitespace-pre', !same && v.index > 0 && 'border-t border-line')} style={{ height: v.size, transform: `translateY(${v.start}px)` }}>
              <span className="w-64 shrink-0 truncate pl-2 text-ink-muted">
                {same ? null : uncommitted ? (
                  'Not committed yet'
                ) : (
                  <Tooltip label={`${l.summary}\n${l.author}, ${new Date(l.time * 1000).toLocaleDateString('en-GB')}`}>
                    <button type="button" className="max-w-full truncate rounded-[var(--radius-small)] text-left hover:text-ink hover:underline" onClick={() => go(l.hash)}>
                      <span className="text-accent-soft">{l.hash.slice(0, 7)}</span> {l.author}, {relativeTime(l.time)}
                    </button>
                  </Tooltip>
                )}
              </span>
              <span className="w-10 shrink-0 text-right text-ink-muted select-none">{l.line}</span>
              <span className="[tab-size:4]">{l.text}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function ReflogDialog({ refName, onClose, go }: { refName: string; onClose(): void; go(hash: string): void }) {
  const asked = useAsked<GitReflogEntry[]>(refName, () => host.call('git.reflog', { ...at(), ref: refName }));
  const branch = useGitPage((s) => s.state?.branch ?? null);
  return (
    <Modal open wide onOpenChange={(o) => !o && onClose()} title={`Where ${refName} has been`} description="Git remembers every position for about 90 days. A commit that seems lost is usually in this list: make a branch from it." footer={<Button onClick={onClose}>Close</Button>}>
      <Answer asked={asked} waiting="Reading the reflog…">
        {(list) =>
          list.length ? (
            <ul aria-label="Positions" className="m-0 max-h-[55vh] list-none overflow-auto p-0">
              {list.map((e) => (
                <li key={e.selector} className="flex items-center gap-1">
                  <button type="button" className={rowClass} onClick={() => go(e.hash)}>
                    <span className="shrink-0 font-mono text-accent-soft">{e.hash.slice(0, 7)}</span>
                    <span className="min-w-0 flex-1 truncate">{e.action}</span>
                    <span className="shrink-0 text-ink-muted">{relativeTime(e.time)}</span>
                  </button>
                  <Button size="dense" variant="ghost" onClick={() => openForm(newBranchForm(e.hash, branch))}>
                    Branch here
                  </Button>
                  <Button size="dense" variant="ghost" onClick={() => openForm(resetForm(e.hash, branch))}>
                    Reset to it
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="m-0 text-ink-muted">Git has no record of it.</p>
          )
        }
      </Answer>
    </Modal>
  );
}

// --------------------------------------------------------------------------------- what was done, command, clean up

const STATUS = { done: 'done', conflicts: 'stopped on conflicts', failed: 'did not work', undone: 'undone' } as const;

function HistoryDialog({ onClose }: { onClose(): void }) {
  const state = useGitPage((s) => s.state);
  const asked = useAsked<GitHistoryEntry[]>('history', () => host.call('git.history', at()));
  return (
    <Modal open wide onOpenChange={(o) => !o && onClose()} title="What was done here" description="Every action from this page, with the commands Git ran. Undo works from the newest back: ADE never undoes over newer work." footer={<Button onClick={onClose}>Close</Button>}>
      <Answer asked={asked} waiting="Reading the history…">
        {(list) =>
          list.length ? (
            <ul aria-label="Actions" className="m-0 flex max-h-[55vh] list-none flex-col gap-1 overflow-auto p-0">
              {list.map((h) => (
                <li key={h.id} className="rounded-[var(--radius)] border border-line p-2 text-[12px]">
                  <div className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate font-semibold">{h.label}</span>
                    <Badge>{STATUS[h.status]}</Badge>
                    <span className="shrink-0 text-ink-muted">{relativeTime(Date.parse(h.time) / 1000)}</span>
                    {h.canUndo && h.worktree === state?.worktree ? (
                      <Button
                        size="dense"
                        variant="ghost"
                        icon={<Undo2 className="size-4" aria-hidden="true" />}
                        onClick={() => {
                          onClose();
                          void useGitPage.getState().undo(h.id);
                        }}
                      >
                        Undo
                      </Button>
                    ) : null}
                  </div>
                  <pre className="m-0 mt-1 max-h-24 overflow-auto font-mono whitespace-pre-wrap text-ink-muted">{h.commands.join('\n')}</pre>
                </li>
              ))}
            </ul>
          ) : (
            <p className="m-0 text-ink-muted">Nothing yet.</p>
          )
        }
      </Answer>
    </Modal>
  );
}

/** Any Git command. ADE splits the words itself and starts Git directly, so no shell reads them. */
function CommandDialog({ onClose }: { onClose(): void }) {
  const [line, setLine] = useState('');
  const run = useGitPage((s) => s.run);
  const running = useGitPage((s) => s.running);
  const last = useGitPage((s) => s.last);
  const shown = last?.op?.kind === 'command' ? last.result : null;
  return (
    <Modal open wide onOpenChange={(o) => !o && onClose()} title="Run a Git command" description="For anything this page has no button for. Undo works for these too, when they only change this computer." footer={<Button onClick={onClose}>Close</Button>}>
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (line.trim() && !running) void run({ kind: 'command', line }, 'Running the command');
        }}
      >
        <div className="flex items-center gap-2">
          <span className="font-mono text-ink-muted">git</span>
          <input aria-label="Git command" autoFocus spellCheck={false} autoComplete="off" value={line} placeholder="log --oneline --graph -20" onChange={(e) => setLine(e.target.value)} className={`${inputClass} min-w-0 flex-1 font-mono`} />
          <Button type="submit" variant="primary" busy={!!running} disabled={!line.trim()}>
            Run
          </Button>
        </div>
        {shown ? (
          <section aria-label="Output" role="status">
            <p className={cx('m-0 mb-2 text-[12px]', shown.status !== 'done' && 'font-semibold')}>{shown.message}</p>
            <pre className="m-0 max-h-[45vh] overflow-auto rounded-[var(--radius)] border border-line bg-bg p-3 font-mono text-[12px]">{shown.output || 'Git printed nothing.'}</pre>
          </section>
        ) : null}
      </form>
    </Modal>
  );
}

function CleanUpDialog({ onClose }: { onClose(): void }) {
  const graph = useGitPage((s) => s.graph);
  const branch = useGitPage((s) => s.state?.branch ?? null);
  const [list] = useState(() => mergedBranches(graph, branch));
  const [off, setOff] = useState<ReadonlySet<string>>(new Set(['main', 'master', 'develop', 'dev', 'trunk', 'release'].filter((n) => list.some((b) => b.name === n))));
  const chosen = list.filter((b) => !off.has(b.name)).map((b) => b.name);
  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      title="Clean up merged branches"
      description="All commits of these are in your checkout already. Only the names on this computer go, and you can undo it."
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="danger"
            disabled={!chosen.length}
            onClick={() => {
              onClose();
              // ADE checked them against the checkout; Git's own check is against what each follows, so it is told to go ahead.
              void useGitPage.getState().run({ kind: 'branch-delete', branches: chosen, force: true }, 'Cleaning up branches');
            }}
          >
            Delete {plural(chosen.length, 'branch', 'branches')}
          </Button>
        </>
      }
    >
      <ul aria-label="Merged branches" className="m-0 flex list-none flex-col gap-2 p-0">
        {list.map((b) => (
          <li key={b.name}>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={!off.has(b.name)}
                onChange={(e) =>
                  setOff((o) => {
                    const next = new Set(o);
                    next[e.target.checked ? 'delete' : 'add'](b.name);
                    return next;
                  })
                }
                className={checkClass}
              />
              <span className="min-w-0 truncate font-mono">{b.name}</span>
            </label>
          </li>
        ))}
      </ul>
    </Modal>
  );
}
