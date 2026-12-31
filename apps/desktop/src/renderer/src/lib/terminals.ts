import type { AgentId, CommandBlock, Session, ShellKind, TerminalInfo, TerminalKind, WatchFired, WatchReason } from '@ade/contracts';
import { isSameOrInside } from '@ade/shell-integration/paths';
import { watchReasonText } from '@ade/shell-integration/watch';
import { create } from 'zustand';
import { host, platform, pty } from './bridge.ts';
import { useStore } from './store.ts';

/** SM-19: a fired watch, shown as the attention ring and a reason in words until the terminal is selected. */
export interface WatchAttention {
  reason: WatchReason;
  text: string;
  command: string;
  blockId: string;
  auto: boolean;
  at: number;
}

interface TerminalState {
  terminals: Record<string, TerminalInfo & { exited: boolean; exitCode: number | null }>;
  blocks: Record<string, CommandBlock[]>;
  attention: Record<string, WatchAttention>;
  clearAttention(id: string): void;
  shells: { id: ShellKind; label: string; path: string }[];
  active: string | null;
  setActive(id: string | null): void;
  /** TM-02: a terminal something just opened or used: a panel that lists it shows it, whatever tab was chosen there. */
  revealed: { id: string } | null;
  reveal(id: string): void;
  create(opts: { kind: TerminalKind; cwd: string; sessionId: string | null; shell?: ShellKind; command?: string[]; title?: string; agentId?: AgentId; telegram?: boolean; env?: Record<string, string>; name?: string; workspaceId?: string | null }): Promise<TerminalInfo>;
  close(id: string): Promise<void>;
}

const MAX_BUFFER = 400_000;
/** Raw output per terminal, so a terminal mounted later (or remounted) can replay its scrollback. */
const buffers = new Map<string, string>();
const dataListeners = new Map<string, Set<(data: string) => void>>();
const runListeners = new Set<(r: { runId: string; exitCode: number | null; output: string }) => void>();

export const useTerminals = create<TerminalState>((set, get) => ({
  terminals: {},
  blocks: {},
  attention: {},
  shells: [],
  active: null,
  revealed: null,
  reveal(id) {
    get().setActive(id);
    set({ revealed: { id } });
  },
  setActive(id) {
    set((s) => ({ active: id, attention: id && s.attention[id] ? omit(s.attention, id) : s.attention }));
  },
  clearAttention(id) {
    set((s) => (s.attention[id] ? { attention: omit(s.attention, id) } : {}));
  },
  async create(opts) {
    const info = await pty.call('pty.create', { cols: 100, rows: 30, workspaceId: useStore.getState().workspaceId, ...opts });
    set((s) => ({ terminals: { ...s.terminals, [info.id]: { ...info, exited: false, exitCode: null } }, active: info.id, revealed: { id: info.id } }));
    return info;
  },
  async close(id) {
    await pty.call('pty.kill', { id }).catch(() => undefined);
    forget([id]);
    void get();
  },
}));

/** Takes terminals out of the list (their pty has already exited or been killed). */
export function forget(ids: readonly string[], keepOutput = false) {
  if (!ids.length) return;
  if (!keepOutput) for (const id of ids) buffers.delete(id);
  useTerminals.setState((s) => {
    const terminals = { ...s.terminals };
    const blocks = { ...s.blocks };
    let attention = s.attention;
    for (const id of ids) {
      delete terminals[id];
      delete blocks[id];
      attention = omit(attention, id);
    }
    return { terminals, blocks, attention, active: s.active && ids.includes(s.active) ? (Object.keys(terminals)[0] ?? null) : s.active };
  });
}

/**
 * TM-06: when a session is landed or discarded the host has ended its terminals (those started for it and those
 * in its worktree) before removing the worktree; they leave the terminal list.
 */
export function forgetEndedSessionTerminals(session: Pick<Session, 'id' | 'state' | 'worktreePath' | 'inPlace'>) {
  if (session.state !== 'landed' && session.state !== 'discarded') return;
  const worktree = session.worktreePath && !session.inPlace ? session.worktreePath : null;
  const os = platform();
  const ids = Object.values(useTerminals.getState().terminals)
    .filter((t) => t.sessionId === session.id || (worktree !== null && isSameOrInside(t.cwd, worktree, os)))
    .map((t) => t.id);
  forget(ids);
}

/** HI-13: forgets a terminal's finished command blocks, also what the search kept of their output; a running one stays. */
export async function clearBlocks(id: string): Promise<void> {
  await pty.call('pty.clearBlocks', { id });
  await host.call('history.forgetOutput', { terminalId: id }).catch(() => undefined);
  useTerminals.setState((s) => ({ blocks: { ...s.blocks, [id]: (s.blocks[id] ?? []).filter((b) => b.endedAt === null) } }));
}

export function subscribeData(id: string, listener: (data: string) => void): () => void {
  const set = dataListeners.get(id) ?? new Set();
  set.add(listener);
  dataListeners.set(id, set);
  return () => {
    set.delete(listener);
    if (!set.size && dataListeners.get(id) === set) dataListeners.delete(id);
  };
}

export const scrollback = (id: string) => buffers.get(id) ?? '';
/** Drops the output kept for a terminal that is gone (see `forget`). */
export const dropScrollback = (id: string) => void buffers.delete(id);

/** SM-13: puts restored scrollback in front of whatever the new terminal printed so far. */
export function seedScrollback(id: string, text: string) {
  if (text) buffers.set(id, `${text}${buffers.get(id) ?? ''}`.slice(-MAX_BUFFER));
}

export function onRunFinished(listener: (r: { runId: string; exitCode: number | null; output: string }) => void) {
  runListeners.add(listener);
  return () => {
    runListeners.delete(listener);
  };
}

/** SM-11: told about every finished command block (set by the app, which records it in the history). */
let blockFinished: ((terminal: TerminalInfo, block: CommandBlock) => void) | null = null;
export function onBlockFinished(listener: (terminal: TerminalInfo, block: CommandBlock) => void) {
  blockFinished = listener;
}
const finished = new Set<string>();

/** SM-19: told about every fired watch (set by the app, which shows a toast and an OS notification). */
let watchListener: ((terminal: TerminalInfo, fired: WatchFired) => void) | null = null;
export function onWatchFired(listener: (terminal: TerminalInfo, fired: WatchFired) => void) {
  watchListener = listener;
}

function omit<T>(record: Record<string, T>, key: string): Record<string, T> {
  const next = { ...record };
  delete next[key];
  return next;
}

let wired = false;
/**
 * Subscribes to the pty process streams once (the bridge re-subscribes across reconnects), and on every connection
 * syncs the terminal list: after the pty process restarted, terminals it no longer has are shown as exited.
 */
export function wireTerminals() {
  syncTerminals();
  if (wired) return;
  wired = true;
  pty.on('pty.data', ({ id, data }) => {
    const next = (buffers.get(id) ?? '') + data;
    buffers.set(id, next.length > MAX_BUFFER ? next.slice(-MAX_BUFFER) : next);
    for (const l of dataListeners.get(id) ?? []) l(data);
  });
  pty.on('pty.block', ({ id, block }) => {
    const term = useTerminals.getState().terminals[id];
    if (block.endedAt !== null && block.command.trim() && !finished.has(block.id) && term) {
      finished.add(block.id);
      blockFinished?.(term, block);
    }
    useTerminals.setState((s) => {
      const list = s.blocks[id] ?? [];
      const idx = list.findIndex((b) => b.id === block.id);
      const next = idx === -1 ? [...list, block] : list.map((b, i) => (i === idx ? block : b));
      return { blocks: { ...s.blocks, [id]: next.slice(-500) } };
    });
  });
  pty.on('pty.changed', (info) => {
    useTerminals.setState((s) => (s.terminals[info.id] ? { terminals: { ...s.terminals, [info.id]: { ...s.terminals[info.id]!, ...info } } } : {}));
  });
  pty.on('pty.exit', ({ id, exitCode }) => {
    useTerminals.setState((s) => (s.terminals[id] ? { terminals: { ...s.terminals, [id]: { ...s.terminals[id]!, exited: true, exitCode } } } : {}));
  });
  pty.on('pty.watchFired', (f) => {
    const term = useTerminals.getState().terminals[f.id];
    if (!term) return;
    const attention: WatchAttention = { reason: f.reason, text: watchReasonText(f), command: f.command, blockId: f.blockId, auto: f.auto, at: f.at };
    useTerminals.setState((s) => ({ attention: { ...s.attention, [f.id]: attention } }));
    watchListener?.(term, f);
  });
  pty.on('pty.runFinished', (r) => {
    for (const l of runListeners) l(r);
  });
  void pty.call('pty.shells', {}).then((shells) => useTerminals.setState({ shells }));
}

function syncTerminals() {
  // Only terminals known before the call can be missing from its answer; one created meanwhile is not.
  const known = new Set(Object.keys(useTerminals.getState().terminals));
  void pty
    .call('pty.list', {})
    .then((list) => {
      const live = new Set(list.map((t) => t.id));
      useTerminals.setState((s) => {
        const terminals = { ...Object.fromEntries(list.map((t) => [t.id, { ...t, exited: false, exitCode: null }])), ...s.terminals };
        for (const id of known) {
          const t = terminals[id];
          if (t && !live.has(id) && !t.exited) terminals[id] = { ...t, exited: true, exitCode: null };
        }
        return { terminals };
      });
      // A reloaded window has lost the command blocks; which CLI runs in a terminal is read from them.
      for (const t of list)
        if (t.smart)
          void pty.call('pty.blocks', { id: t.id }).then((blocks) => {
            // A window that was only cut off records what ended meanwhile; a reloaded one knows none of these, and they
            // were recorded when they ended.
            const before = useTerminals.getState().blocks[t.id] ?? [];
            for (const b of blocks) {
              if (b.endedAt === null || finished.has(b.id)) continue;
              finished.add(b.id);
              if (b.command.trim() && before.length && !before.some((n) => n.id === b.id && n.endedAt !== null)) blockFinished?.(t, b);
            }
            useTerminals.setState((s) => {
              const now = s.blocks[t.id] ?? [];
              const newer = new Map(blocks.map((b) => [b.id, b]));
              // Of a command known here, the end is what matters: it may have come while nothing was heard.
              const kept = now.map((n) => (n.endedAt === null ? (newer.get(n.id) ?? n) : n));
              const missing = blocks.filter((b) => !now.some((n) => n.id === b.id));
              return { blocks: { ...s.blocks, [t.id]: [...missing, ...kept].sort((a, b) => a.startedAt - b.startedAt).slice(-500) } };
            });
          }).catch(() => undefined);
    })
    .catch(() => undefined);
}
