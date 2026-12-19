import type { DiffText, FileChange, GitCommitDetail } from '@ade/contracts';
import { Badge, Button, cx, EmptyState, Waiting } from '@ade/ui';
import { Check, Copy, FileDiff, GitCommitHorizontal } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { host } from '../../lib/bridge.ts';
import { copyText } from '../../lib/clipboard.ts';
import { languageOf } from '../../lib/format.ts';
import { relativeTime } from '../../lib/git-graph.ts';
import { plural, useGitPage } from '../../lib/git-page.ts';
import { EDITOR_OPTIONS } from '../../lib/monaco.ts';
import { SafeDiffEditor as DiffEditor } from '../SafeDiffEditor.tsx';
import { Tooltip } from '../Tooltip.tsx';
import { commitEntries, commitFileEntries } from './actions.ts';
import { MenuButton, openMenu, type MenuEntry } from './GitMenu.tsx';
import { GitSessionBlame } from '../landings/SessionBlame.tsx';

export const STATUS_LETTER: Record<FileChange['status'], string> = { added: 'A', modified: 'M', deleted: 'D', renamed: 'R', binary: 'B' };

type Loaded = { hash: string; detail: GitCommitDetail } | { hash: string; error: string } | null;

/** Loads the commit the graph stops on. Moving quickly through the graph only loads the last one. */
function useCommit(workspaceId: string, hash: string | null) {
  const [loaded, setLoaded] = useState<Loaded>(null);
  const [again, setAgain] = useState(0);
  useEffect(() => {
    if (!hash) return;
    let live = true;
    const t = setTimeout(() => {
      host.call('git.commit', { workspaceId, hash }).then(
        (detail) => live && setLoaded({ hash, detail }),
        (err: Error) => live && setLoaded({ hash, error: err.message }),
      );
    }, 80);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [workspaceId, hash, again]);
  const now = loaded && loaded.hash === hash ? loaded : null;
  return {
    detail: now && 'detail' in now ? now.detail : null,
    error: now && 'error' in now ? now.error : null,
    retry: () => {
      setLoaded(null);
      setAgain((n) => n + 1);
    },
  };
}

/** HI-12: the selected commit in full, right beside the graph: its message and people, its files, and a file's diff under them. */
export function CommitPane({ workspaceId, onSelect }: { workspaceId: string; onSelect(hash: string): void }) {
  const hash = useGitPage((s) => s.selected);
  const refs = useGitPage((s) => s.graph?.commits.find((c) => c.hash === hash)?.refs);
  const { detail, error, retry } = useCommit(workspaceId, hash);
  const [path, setPath] = useState<string | null>(null);
  // Each commit opens on its first file.
  const file = detail?.files.find((f) => f.path === path) ?? detail?.files[0] ?? null;
  const [copied, setCopied] = useState(false);
  const top = useRef<HTMLElement>(null);
  useEffect(() => {
    top.current?.scrollTo({ top: 0 });
  }, [detail]);

  if (!detail) {
    return (
      <section aria-label="Commit details" className="flex h-full min-h-0 items-center justify-center">
        {error ? (
          <div role="alert" className="flex flex-col items-center gap-3 p-4 text-center">
            <p className="m-0">This commit could not be read: {error}</p>
            <Button onClick={retry}>Try again</Button>
          </div>
        ) : hash ? (
          <Waiting className="text-[13px]">Loading the commit…</Waiting>
        ) : (
          <EmptyState icon={<GitCommitHorizontal className="size-5" />} title="Select a commit" body="Its message, parents and changed files appear here." />
        )}
      </section>
    );
  }
  const [subject = '', ...body] = detail.message.split('\n');
  const rest = body.join('\n').trim();
  const added = detail.files.reduce((n, f) => n + f.additions, 0);
  const removed = detail.files.reduce((n, f) => n + f.deletions, 0);
  const copy = () =>
    void copyText(detail.hash, 'Commit hash copied.').then((ok) => {
      if (!ok) return;
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    });
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col gap-2">
      <section ref={top} aria-label="Commit details" className="flex max-h-[50%] min-h-32 shrink-0 flex-col gap-2 overflow-auto rounded-[var(--radius)] border border-line bg-surface-sunken p-3">
        <div className="flex items-start gap-2">
          <h2 className="m-0 min-w-0 flex-1 text-[14px] font-semibold break-words">{subject || '(no message)'}</h2>
          <MenuButton label="Actions for this commit" entries={() => commitEntries({ hash: detail.hash, subject, refs: refs ?? [], parents: detail.parents })} />
        </div>
        {rest ? <p className="m-0 text-[12px] whitespace-pre-wrap text-ink-muted">{rest}</p> : null}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-ink-muted">
          <span>
            <span className="text-ink">{detail.author}</span>, {relativeTime(detail.time)} ({new Date(detail.time * 1000).toLocaleString('en-GB')})
          </span>
          {detail.committer !== detail.author ? <span>Committed by {detail.committer}</span> : null}
          <span className="flex items-center">
            <span className="font-mono">{detail.hash.slice(0, 12)}</span>
            <Tooltip label="Copy commit hash">
              <Button size="icon" variant="ghost" aria-label="Copy commit hash" className="!size-7 !min-h-7 !min-w-7" onClick={copy}>
                {copied ? <Check className="size-3.5" aria-hidden="true" /> : <Copy className="size-3.5" aria-hidden="true" />}
              </Button>
            </Tooltip>
          </span>
          <span className="flex flex-wrap items-center gap-1">
            {detail.parents.length ? <span>{detail.parents.length > 1 ? 'Merge of' : 'Parent'}</span> : <Badge>Root commit</Badge>}
            {detail.parents.map((p) => (
              <button key={p} type="button" aria-label={`Go to parent ${p.slice(0, 7)}`} className="min-h-6 rounded-[var(--radius-small)] px-1 font-mono text-accent-soft underline-offset-2 hover:bg-surface-raised hover:underline" onClick={() => onSelect(p)}>
                {p.slice(0, 7)}
              </button>
            ))}
          </span>
        </div>
        <p className="m-0 text-[12px] font-semibold text-ink-muted tabular-nums">
          {plural(detail.files.length, 'file')} · +{added} −{removed}
          {detail.parents.length > 1 ? ' compared with the first parent' : ''}
        </p>
        <FileList files={detail.files} current={file} onFile={(f) => setPath(f.path)} menu={(f) => commitFileEntries(f, detail.hash, detail.parents[0] ?? null)} empty="This commit changes no files." />
      </section>
      <FileDiffView file={file} load={(f) => host.call('git.commitDiff', { workspaceId, hash: detail.hash, path: f.path, oldPath: f.oldPath })} loadKey={detail.hash} />
    </div>
  );
}

export function FileList({ files, current, onFile, menu, empty }: { files: FileChange[]; current: FileChange | null; onFile(f: FileChange): void; menu?(f: FileChange): MenuEntry[]; empty: string }) {
  return (
    <ul aria-label="Changed files" className="m-0 flex list-none flex-col gap-0.5 p-0">
      {files.map((f) => {
        const name = f.oldPath ? `${f.oldPath} → ${f.path}` : f.path;
        return (
          <li key={f.path} className={cx('flex items-center rounded-[var(--radius-small)] hover:bg-surface-raised', current?.path === f.path && 'bg-accent-tint')} onContextMenu={menu ? (e) => openMenu(e, `Actions for ${f.path}`, menu(f)) : undefined}>
            <button type="button" aria-current={current?.path === f.path ? 'true' : undefined} onClick={() => onFile(f)} className="flex min-h-7 min-w-0 flex-1 items-center gap-2 rounded-[var(--radius-small)] px-1.5 text-left text-[12px]">
              <Tooltip label={f.status}>
                <span className="w-3 shrink-0 font-mono text-accent-soft">{STATUS_LETTER[f.status]}</span>
              </Tooltip>
              <Tooltip label={name}>
                <span className="min-w-0 flex-1 truncate font-mono">{name}</span>
              </Tooltip>
              <span className="shrink-0 text-ink-muted tabular-nums">
                +{f.additions} −{f.deletions}
              </span>
            </button>
            {menu ? <MenuButton label={`Actions for ${f.path}`} entries={() => menu(f)} /> : null}
          </li>
        );
      })}
      {!files.length ? <li className="text-[12px] text-ink-muted">{empty}</li> : null}
    </ul>
  );
}

/** One file's two versions. `loadKey` names what is compared, so the same path in another commit loads again. */
export function FileDiffView({ file, load, loadKey }: { file: FileChange | null; load(f: FileChange): Promise<DiffText>; loadKey: string }) {
  const [diff, setDiff] = useState<{ key: string; diff?: DiffText; error?: string } | null>(null);
  const [inline, setInline] = useState(true);
  const key = file ? `${loadKey}:${file.path}` : '';
  useEffect(() => {
    if (!file) return;
    let live = true;
    load(file).then(
      (d) => live && setDiff({ key, diff: d }),
      (err: Error) => live && setDiff({ key, error: err.message }),
    );
    return () => {
      live = false;
    };
    // `load` is a new function on every render; the key says when there is something else to load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const now = diff?.key === key ? diff : null;

  if (!file)
    return (
      <section aria-label="File diff" className="flex min-h-0 flex-1 items-center justify-center">
        <EmptyState icon={<FileDiff className="size-5" />} title="No file selected" body="Pick a changed file to see its diff here." />
      </section>
    );
  return (
    <section aria-label="File diff" className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
      <div className="flex items-center gap-2 text-[12px]">
        <FileDiff className="size-4 shrink-0 text-accent-soft" aria-hidden="true" />
        <Tooltip label={file.path}>
          <span className="min-w-0 flex-1 truncate font-mono">{file.path}</span>
        </Tooltip>
        <label className="flex items-center gap-1.5">
          <input type="checkbox" checked={inline} onChange={(e) => setInline(e.target.checked)} className="size-4 accent-[var(--accent)]" />
          Inline
        </label>
        <GitSessionBlame path={file.status === 'deleted' ? null : file.path} />
      </div>
      {/* Monaco needs a box with a real size: the editor fills this relative box absolutely. */}
      <div role="region" aria-label={`Diff of ${file.path}`} className="relative min-h-24 flex-1 overflow-hidden rounded-[var(--radius)] border border-line">
        {!now ? (
          <Waiting className="m-3">Loading the diff…</Waiting>
        ) : now.error ? (
          <p role="alert" className="m-3">This diff could not be read: {now.error}</p>
        ) : now.diff!.binary ? (
          <p className="m-3 text-ink-muted">Binary or very large file; no text diff.</p>
        ) : (
          <div className="absolute inset-0">
            <DiffEditor height="100%" theme="ade-dark" original={now.diff!.oldText} modified={now.diff!.newText} language={languageOf(file.path)} options={{ ...EDITOR_OPTIONS, readOnly: true, renderSideBySide: !inline, originalEditable: false }} />
          </div>
        )}
      </div>
    </section>
  );
}
