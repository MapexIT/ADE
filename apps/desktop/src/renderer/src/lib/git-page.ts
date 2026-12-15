import type { GitGraph, GitOp, GitOpResult, GitState } from '@ade/contracts';
import { create } from 'zustand';
import type { FormSpec } from '../components/git/forms.ts';
import { host } from './bridge.ts';
import type { LastResult } from './git-words.ts';
import { useStore } from './store.ts';

export * from './git-words.ts';

/** HI-18: what the Git page shows and does. One store for the open repository; the host decides what is allowed. */

export type SearchBy = 'message' | 'author' | 'content' | 'file' | 'hash';

export type GitTool =
  | { kind: 'form'; spec: FormSpec }
  | { kind: 'rebase-plan'; from: string }
  | { kind: 'compare'; from: string; to: string }
  | { kind: 'search'; by: SearchBy; text: string }
  | { kind: 'blame'; path: string; rev: string | null }
  | { kind: 'reflog'; ref: string }
  | { kind: 'history' }
  | { kind: 'command' }
  | { kind: 'clean-up' };

interface GitPage {
  workspaceId: string | null;
  /** The folder actions run in; null is the checkout. */
  worktree: string | null;
  state: GitState | null;
  graph: GitGraph | null;
  error: string | null;
  /** What is running now, in words. */
  running: string | null;
  last: LastResult | null;
  tool: GitTool | null;
  view: 'commit' | 'changes';
  selected: string | null;
  /** The commit, branch or tag chosen with "Compare from here". */
  marked: string | null;
  open(workspaceId: string | null): void;
  workIn(worktree: string | null): void;
  load(): Promise<void>;
  run(op: GitOp, label?: string): Promise<GitOpResult | null>;
  undo(id: string): Promise<void>;
  cancel(): void;
  setTool(tool: GitTool | null): void;
  show(hash: string | null): void;
  showChanges(): void;
  setGraph(graph: GitGraph | null): void;
  clearLast(): void;
  mark(rev: string | null): void;
}

let seq = 0;
const refusal = (message: string): GitOpResult => ({ status: 'failed', message, commands: [], output: '', conflicts: [], undoId: null });

export const useGitPage = create<GitPage>((set, get) => {
  const act = async (label: string, op: GitOp | null, call: (at: { workspaceId: string; worktree: string | null }) => Promise<GitOpResult>) => {
    const { workspaceId, worktree, running } = get();
    if (!workspaceId || running) return null;
    set({ running: label });
    let result: GitOpResult;
    try {
      result = await call({ workspaceId, worktree });
    } catch (err) {
      result = refusal((err as Error).message);
    }
    // The user may have opened another repository meanwhile: then this belongs to the one that was left.
    if (get().workspaceId !== workspaceId) {
      if (result.status !== 'done') useStore.getState().toast(`${label}: ${result.message}`, 'danger');
      return result;
    }
    set({ running: null, last: { op, result } });
    await get().load();
    if (result.conflicts.length) set({ view: 'changes' });
    return result;
  };
  return {
    workspaceId: null,
    worktree: null,
    state: null,
    graph: null,
    error: null,
    running: null,
    last: null,
    tool: null,
    view: 'commit',
    selected: null,
    marked: null,
    open(workspaceId) {
      if (workspaceId !== get().workspaceId) set({ workspaceId, worktree: null, state: null, graph: null, error: null, running: null, last: null, tool: null, view: 'commit', selected: null, marked: null });
      void get().load();
    },
    workIn(worktree) {
      // An action, its dialog and its next steps belong to the folder they were opened in.
      if (get().running) return useStore.getState().toast('Git is still busy here. Wait for it, or press Stop, then change folder.', 'danger');
      set({ worktree, state: null, error: null, last: null, tool: null });
      void get().load();
    },
    async load() {
      const { workspaceId, worktree } = get();
      if (!workspaceId) return;
      const mine = ++seq;
      try {
        const state = await host.call('git.state', { workspaceId, worktree });
        if (mine !== seq) return;
        // Looking at the newest commit stays looking at the newest commit.
        const { state: before, selected } = get();
        const follow = before?.worktree === state.worktree && before.head === selected && state.head !== before.head;
        set({ state, error: null, ...(follow ? { selected: state.head } : {}) });
      } catch (err) {
        if (mine !== seq) return;
        // The worktree was removed: go back to the checkout rather than stay on a folder that is gone.
        if (worktree && /not a worktree/.test((err as Error).message)) return get().workIn(null);
        set({ error: (err as Error).message });
      }
    },
    run: (op, label) => act(label ?? 'Git is working', op, (at) => host.call('git.run', { ...at, op })),
    async undo(id) {
      await act('Undoing', null, (at) => host.call('git.undo', { ...at, id }));
    },
    cancel() {
      const { workspaceId, worktree } = get();
      if (workspaceId) void host.call('git.cancel', { workspaceId, worktree }).catch(() => undefined);
    },
    setTool: (tool) => set({ tool }),
    show: (hash) => set({ selected: hash, view: 'commit' }),
    showChanges: () => set({ view: 'changes' }),
    setGraph: (graph) => set({ graph }),
    clearLast: () => set({ last: null }),
    mark: (marked) => set({ marked }),
  };
});

export const openForm = (spec: FormSpec) => useGitPage.getState().setTool({ kind: 'form', spec });

/** Reloads when the host says the repository changed, and when the window comes back (the user may have used another tool). */
export function followGit(): () => void {
  const reload = () => {
    if (!useGitPage.getState().running) void useGitPage.getState().load();
  };
  const off = host.on('git.changed', ({ workspaceId }) => {
    if (useGitPage.getState().workspaceId === workspaceId) reload();
  });
  window.addEventListener('focus', reload);
  return () => {
    off();
    window.removeEventListener('focus', reload);
  };
}
