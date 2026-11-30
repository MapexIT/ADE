import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deriveSubagents, subagentDigest, subagentOrder } from '@ade/session-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { findProjectFolder, projectFolderName, readCliTranscript, transcriptEvents } from '../src/host/claude-transcript.ts';
import { removeTemp } from './cleanup.ts';

/** A synthetic transcript in the shape Claude Code writes (SA-02). Every value here is made up. */
const at = (s: number) => new Date(Date.UTC(2026, 10, 1, 9, 0, s)).toISOString();
const line = (r: object) => JSON.stringify(r);
const assistant = (s: number, uuid: string, content: object[]) => line({ type: 'assistant', uuid, timestamp: at(s), isSidechain: true, message: { role: 'assistant', content } });
const result = (s: number, id: string, text: string, extra: object = {}, isError = false) =>
  line({ type: 'user', uuid: `u${s}`, timestamp: at(s), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text, ...(isError ? { is_error: true } : {}) }] }, ...extra });

function fixture(cwd: string) {
  const main = [
    line({ type: 'user', uuid: 'm0', timestamp: at(0), message: { role: 'user', content: 'Look at the auth code' } }),
    line({ type: 'api-request', timestamp: at(0) }),
    assistant(1, 'm1', [
      { type: 'text', text: 'Starting two sub-agents.' },
      { type: 'tool_use', id: 'toolu_A', name: 'Agent', input: { description: 'Map auth', prompt: 'Find the sign-in code.', subagent_type: 'Explore' } },
      { type: 'tool_use', id: 'toolu_C', name: 'Agent', input: { description: 'Watch build', prompt: 'Watch the build.', subagent_type: 'general-purpose', run_in_background: true } },
    ]),
    result(2, 'toolu_C', 'Async agent launched', { toolUseResult: { isAsync: true, status: 'async_launched' } }),
    result(20, 'toolu_A', 'Sign-in lives in src/login.ts.'),
  ].join('\n');
  const a = [
    line({ type: 'user', uuid: 'a0', timestamp: at(3), isSidechain: true, message: { role: 'user', content: 'Find the sign-in code.' } }),
    assistant(4, 'a1', [{ type: 'thinking', thinking: '', signature: 'x' }, { type: 'text', text: 'Reading.' }]),
    assistant(5, 'a2', [{ type: 'tool_use', id: 'toolu_r', name: 'Read', input: { file_path: join(cwd, 'src', 'login.ts') } }]),
    result(6, 'toolu_r', 'export function login() {}'),
    assistant(7, 'a3', [{ type: 'tool_use', id: 'toolu_B', name: 'Agent', input: { description: 'Check tests', prompt: 'Run the tests.', subagent_type: 'general-purpose' } }]),
    result(15, 'toolu_B', 'Tests failed to start.', {}, true),
    assistant(16, 'a4', [{ type: 'tool_use', id: 'toolu_w', name: 'Write', input: { file_path: join(cwd, 'notes.md'), content: 'x' } }]),
    result(17, 'toolu_w', 'File written'),
    'not json, a line still being written',
  ].join('\n');
  const b = [
    line({ type: 'user', uuid: 'b0', timestamp: at(8), message: { role: 'user', content: 'Run the tests.' } }),
    assistant(9, 'b1', [{ type: 'tool_use', id: 'toolu_x', name: 'Bash', input: { command: 'pnpm test --filter auth', description: 'Run tests' } }]),
    result(10, 'toolu_x', 'Exit code 1 token=abcdefghijkl', {}, true),
  ].join('\n');
  const c = [
    line({ type: 'user', uuid: 'c0', timestamp: at(3), message: { role: 'user', content: 'Watch the build.' } }),
    assistant(30, 'c1', [{ type: 'text', text: 'The build passed.' }]),
  ].join('\n');
  return {
    main,
    files: [
      { name: 'agent-a', meta: { agentType: 'Explore', description: 'Map auth', toolUseId: 'toolu_A', spawnDepth: 1, finished: true }, jsonl: a },
      { name: 'agent-b', meta: { agentType: 'general-purpose', description: 'Check tests', toolUseId: 'toolu_B', spawnDepth: 2, finished: true }, jsonl: b },
      { name: 'agent-c', meta: { agentType: 'general-purpose', description: 'Watch build', toolUseId: 'toolu_C', spawnDepth: 1, finished: true }, jsonl: c },
    ],
  };
}

describe('SA-02 Claude Code CLI transcripts', () => {
  const cwd = join(tmpdir(), 'repo one');

  it('names the project folder the way Claude Code does', () => {
    expect(projectFolderName('C:\\Users\\Máté\\repo one')).toBe('C--Users-M-t--repo-one');
    expect(projectFolderName('/home/ana/my.repo')).toBe('-home-ana-my-repo');
  });

  it('turns transcripts into the sub-agent tree, with nesting, results and a background run', () => {
    const { main, files } = fixture(cwd);
    const s = deriveSubagents(transcriptEvents(main, files, cwd));
    expect(subagentOrder(s).map((a) => [a.id, a.depth, a.status])).toEqual([
      ['toolu_A', 0, 'finished'],
      ['toolu_B', 1, 'failed'],
      ['toolu_C', 0, 'finished'],
    ]);
    const a = s.byId.toolu_A!;
    expect(a).toMatchObject({ description: 'Map auth', agentType: 'Explore', prompt: 'Find the sign-in code.', result: 'Sign-in lives in src/login.ts.' });
    expect(subagentDigest(a)).toMatchObject({ filesRead: [join('src', 'login.ts')], filesChanged: ['notes.md'], subagents: 1, durationMs: 17_000 });
    const b = s.byId.toolu_B!;
    expect(subagentDigest(b)).toMatchObject({ commands: ['pnpm test --filter auth'], errors: ['pnpm test --filter auth', 'Sub-agent failed: Tests failed to start.'] });
    // Secrets in tool output are redacted.
    const out = b.steps.find((st) => st.kind === 'tool');
    expect(out?.kind === 'tool' && out.content[0]?.type === 'text' && out.content[0].text).toContain('token=[redacted]');
    // The background run ended with its last words, not when its launch returned.
    expect(s.byId.toolu_C).toMatchObject({ background: true, result: 'The build passed.' });
    expect(subagentDigest(s.byId.toolu_C!).durationMs).toBe(27_000);
  });

  it('shows a sub-agent still working as running', () => {
    const { main, files } = fixture(cwd);
    const s = deriveSubagents(transcriptEvents(main.split('\n').slice(0, 4).join('\n'), [{ ...files[2]!, meta: { ...(files[2]!.meta as object), finished: false } }], cwd));
    expect(s.byId.toolu_C).toMatchObject({ status: 'background' });
  });

  describe('reading from disk', () => {
    let config: string;
    beforeEach(() => {
      config = mkdtempSync(join(tmpdir(), 'ade-claude-'));
    });
    afterEach(() => removeTemp(config));

    it('reads the newest conversation for the folder and its sub-agents', () => {
      const { main, files } = fixture(cwd);
      const folder = join(config, 'projects', projectFolderName(cwd));
      mkdirSync(join(folder, 'sess-1', 'subagents'), { recursive: true });
      writeFileSync(join(folder, 'sess-1.jsonl'), main);
      for (const f of files) {
        writeFileSync(join(folder, 'sess-1', 'subagents', `${f.name}.jsonl`), f.jsonl);
        writeFileSync(join(folder, 'sess-1', 'subagents', `${f.name}.meta.json`), JSON.stringify(f.meta));
      }
      expect(findProjectFolder(config, cwd)).toBe(folder);
      const r = readCliTranscript(cwd, config);
      expect(r.status).toBe('found');
      if (r.status === 'found') {
        expect(r.sessionFile).toBe('sess-1');
        expect(Object.keys(deriveSubagents(r.events).byId)).toHaveLength(3);
      }
    });

    it('says so when Claude Code has nothing for the folder', () => {
      expect(readCliTranscript(join(tmpdir(), 'elsewhere'), config)).toMatchObject({ status: 'none' });
    });
  });
});
