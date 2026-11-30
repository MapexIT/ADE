import { deriveBackground, deriveSubagents, type BackgroundState, type SubagentState } from '@ade/session-core';
import { useEffect, useState } from 'react';
import { host } from './bridge.ts';

/** How often the Claude Code transcripts (and a running task's output) are read again while the view is open. */
export const CLI_POLL_MS = 2000;

export type CliSubagents =
  | { status: 'loading' }
  | { status: 'found'; state: SubagentState; background: BackgroundState; updatedAt: number }
  | { status: 'none'; reason: string };

export { claudeInTerminal, startsClaude } from './claude-terminal.ts';

/** WA-12: polls Claude Code's transcripts for `cwd` while mounted, and derives the sub-agents and background tasks. */
export function useCliSubagents(cwd: string | null): CliSubagents {
  const [result, setResult] = useState<CliSubagents>({ status: 'loading' });
  useEffect(() => {
    if (!cwd) {
      setResult({ status: 'none', reason: 'This terminal has no folder ADE knows.' });
      return;
    }
    let live = true;
    let seen = '';
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      try {
        const r = await host.call('subagents.cliTranscript', { cwd });
        if (!live) return;
        if (r.status === 'none') setResult({ status: 'none', reason: r.reason });
        else {
          // Derive again only when something changed.
          const key = `${r.sessionFile}:${r.updatedAt}:${r.events.length}`;
          if (key !== seen) {
            seen = key;
            setResult({ status: 'found', state: deriveSubagents(r.events), background: deriveBackground(r.events), updatedAt: r.updatedAt });
          }
        }
      } catch (err) {
        if (live) setResult({ status: 'none', reason: err instanceof Error ? err.message : String(err) });
      }
      if (live) timer = setTimeout(() => void read(), CLI_POLL_MS);
    };
    setResult({ status: 'loading' });
    void read();
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
  }, [cwd]);
  return result;
}

/** Where a background task was reported: a session's events, or Claude Code's transcript for a folder. */
export type TaskSource = { source: 'session'; sessionId: string } | { source: 'cli'; cwd: string };

export type TaskOutput =
  | { status: 'loading' }
  | { status: 'found'; lines: number; tail: string[]; truncated: boolean; updatedAt: number }
  | { status: 'none'; reason: string };

/** WA-12: the end of a background task's output file, read again every 2 s while it runs, and once when it ended. */
export function useTaskOutput(where: TaskSource | null, toolCallId: string, running: boolean): TaskOutput {
  const [out, setOut] = useState<TaskOutput>({ status: 'loading' });
  const key = where ? (where.source === 'session' ? `s:${where.sessionId}` : `c:${where.cwd}`) : '';
  useEffect(() => {
    if (!where) {
      setOut({ status: 'none', reason: 'ADE does not know where this task was reported.' });
      return;
    }
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      try {
        const r = await host.call('background.output', { ...where, toolCallId });
        if (live) setOut(r.status === 'found' ? { status: 'found', lines: r.lines, tail: r.tail, truncated: r.truncated, updatedAt: r.updatedAt } : r);
      } catch (err) {
        if (live) setOut({ status: 'none', reason: err instanceof Error ? err.message : String(err) });
      }
      if (live && running) timer = setTimeout(() => void read(), CLI_POLL_MS);
    };
    void read();
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
    // `where` is described by `key`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, toolCallId, running]);
  return out;
}
