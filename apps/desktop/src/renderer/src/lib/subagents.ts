import { deriveSubagents, type SubagentState } from '@ade/session-core';
import { useEffect, useState } from 'react';
import { host } from './bridge.ts';

/** How often the Claude Code transcripts are read again while the view is open. */
export const CLI_POLL_MS = 2000;

export type CliSubagents =
  | { status: 'loading' }
  | { status: 'found'; state: SubagentState; updatedAt: number }
  | { status: 'none'; reason: string };

export { claudeInTerminal, startsClaude } from './claude-terminal.ts';

/** SA-02: polls Claude Code's transcripts for `cwd` while mounted, and derives the sub-agents from them. */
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
            setResult({ status: 'found', state: deriveSubagents(r.events), updatedAt: r.updatedAt });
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
