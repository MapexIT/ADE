import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';
import { taskOutputPath } from '@ade/acp-client';
import { redactSecrets, type BackgroundStart, type NewSessionEvent, type SessionEvent, type ToolKind } from '@ade/contracts';
import { notificationTexts, taskNotifications } from './claude-background.ts';

/**
 * WA-12: the sub-agents of Claude Code running as a CLI in a terminal, read from the transcripts Claude Code itself
 * writes. Verified on Claude Code 2.1 (Windows) by reading the structure of real files:
 *
 *   <config>/projects/<cwd with every character other than A-Z, a-z, 0-9 replaced by "-">/
 *     <session id>.jsonl                          the main conversation, one JSON record per line
 *     <session id>/subagents/agent-<id>.jsonl     one sub-agent's conversation
 *     <session id>/subagents/agent-<id>.meta.json { agentType, description, toolUseId, spawnDepth, finished, ... }
 *
 * `<config>` is `CLAUDE_CONFIG_DIR` when set, else `~/.claude`. A record has `type` ("user", "assistant", and
 * bookkeeping types this ignores), `timestamp` and `message.content`: a string (the sub-agent's starting prompt in
 * its first "user" record) or blocks (`text`, `thinking`, `tool_use` with `id`/`name`/`input`, `tool_result` with
 * `tool_use_id`/`content`/`is_error`). The Agent/Task `tool_use` whose id is a sub-agent's `toolUseId` starts it; its
 * `tool_result` is the report, and `toolUseResult.isAsync` marks a background launch.
 *
 * Only the folder of the given working directory is read, and only these transcript files: never credentials or
 * settings. The records are turned into the same generic session events an ACP agent produces, so the sub-agent view
 * derives from them exactly as it does for a session.
 */

export type CliTranscriptResult =
  | { status: 'found'; sessionFile: string; updatedAt: number; events: SessionEvent[] }
  | { status: 'none'; reason: string };

const TEXT_MAX = 4000;
const PROMPT_MAX = 20_000;
const FILE_MAX = 64 * 1024 * 1024;

/** The folder name Claude Code uses for a working directory. */
export const projectFolderName = (cwd: string) => cwd.replace(/[^A-Za-z0-9]/g, '-');

export function claudeConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  const dir = env.CLAUDE_CONFIG_DIR;
  return dir && isAbsolute(dir) ? dir : join(homedir(), '.claude');
}

/** The project folder for `cwd`; on Windows the drive letter's case may differ, so names are compared without case. */
export function findProjectFolder(configDir: string, cwd: string): string | null {
  const projects = join(configDir, 'projects');
  const name = projectFolderName(cwd);
  if (existsSync(join(projects, name))) return join(projects, name);
  if (process.platform !== 'win32' || !existsSync(projects)) return null;
  const match = readdirSync(projects).find((n) => n.toLowerCase() === name.toLowerCase());
  return match ? join(projects, match) : null;
}

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);

function lines(text: string): Rec[] {
  const out: Rec[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const r = rec(JSON.parse(line));
      if (r) out.push(r);
    } catch {
      // A line being written right now is incomplete; the next read picks it up.
    }
  }
  return out;
}

const blocks = (r: Rec): Rec[] => {
  const content = rec(r.message)?.content;
  return Array.isArray(content) ? content.flatMap((b) => (rec(b) ? [b as Rec] : [])) : [];
};

const resultText = (content: unknown): string => {
  const text = typeof content === 'string' ? content : Array.isArray(content) ? content.flatMap((b) => (rec(b)?.type === 'text' && typeof rec(b)!.text === 'string' ? [rec(b)!.text as string] : [])).join('\n') : '';
  return redactSecrets(text.trim()).slice(0, TEXT_MAX);
};

const KINDS: Record<string, ToolKind> = {
  Read: 'read',
  Write: 'edit',
  Edit: 'edit',
  MultiEdit: 'edit',
  NotebookEdit: 'edit',
  Bash: 'execute',
  PowerShell: 'execute',
  Grep: 'search',
  Glob: 'search',
  WebFetch: 'fetch',
  WebSearch: 'fetch',
};

const isLaunch = (name: unknown) => name === 'Agent' || name === 'Task';

const clip = (v: string | null, max: number) => (v ? redactSecrets(v).slice(0, max) : null);

/**
 * WA-12: the background work a tool_use starts, from its input: a Bash/PowerShell call with `run_in_background`, or a
 * `Monitor` call. Null for anything else; a command Claude Code moves to the background by itself shows up only in
 * its result (`toolUseResult.backgroundTaskId`).
 */
function backgroundOf(name: unknown, input: Rec | null): BackgroundStart | null {
  if ((name === 'Bash' || name === 'PowerShell') && (input?.run_in_background === true || input?.run_in_background === 'true')) {
    return { kind: 'shell', taskId: null, command: clip(str(input?.command), 20_000), description: clip(str(input?.description) ?? str(input?.command_description), 500), outputPath: null };
  }
  if (name === 'Monitor') {
    return { kind: 'monitor', taskId: null, command: clip(str(input?.command) ?? str(rec(input?.ws)?.url), 20_000), description: clip(str(input?.description), 500), outputPath: null };
  }
  return null;
}

/** WA-12: what a tool result adds about background work: the task id (structured) and the output file (named in its text). */
function backgroundResult(name: unknown, toolUseResult: Rec | null, text: string): { taskId: string | null; outputPath: string | null } | null {
  const shell = name === 'Bash' || name === 'PowerShell';
  const taskId = shell ? str(toolUseResult?.backgroundTaskId) : name === 'Monitor' ? str(toolUseResult?.taskId) : null;
  if (!shell && name !== 'Monitor') return null;
  return { taskId: taskId?.slice(0, 200) ?? null, outputPath: text ? taskOutputPath(text) : null };
}

/** WA-12: a `TaskStop` (formerly `KillShell`) result: `{ message, task_id, task_type, command }`. */
const stoppedTask = (name: unknown, toolUseResult: Rec | null): string | null =>
  name === 'TaskStop' || name === 'KillShell' || name === 'KillBash' ? (str(toolUseResult?.task_id) ?? str(toolUseResult?.shell_id))?.slice(0, 200) ?? null : null;

function toolTitle(name: string, input: Rec | null, cwd: string): { title: string; locations: string[] } {
  const path = str(input?.file_path) ?? str(input?.notebook_path);
  const shown = path ? (isAbsolute(path) && !relative(cwd, path).startsWith('..') ? relative(cwd, path) : path) : null;
  const one = (s: string | null) => (s ? redactSecrets(s.split('\n')[0]!).slice(0, 300) : null);
  switch (name) {
    case 'Bash':
    case 'PowerShell':
      return { title: one(str(input?.command)) ?? name, locations: [] };
    case 'Read':
    case 'Write':
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
      return { title: shown ? `${name === 'Read' ? 'Read' : name === 'Write' ? 'Write' : 'Edit'} ${shown}` : name, locations: shown ? [shown] : [] };
    case 'Grep':
      return { title: `Search ${one(str(input?.pattern)) ?? ''}`.trim(), locations: [] };
    case 'Glob':
      return { title: `Find ${one(str(input?.pattern)) ?? ''}`.trim(), locations: [] };
    case 'WebFetch':
      return { title: `Fetch ${one(str(input?.url)) ?? ''}`.trim(), locations: [] };
    case 'WebSearch':
      return { title: `Search the web: ${one(str(input?.query)) ?? ''}`.trim(), locations: [] };
    default:
      return { title: name, locations: [] };
  }
}

export interface SubagentFile {
  /** The file name without `.jsonl`, for example `agent-a05380db9ff3a0d3d`. */
  name: string;
  meta: unknown;
  jsonl: string;
}

type Draft = { ts: string; order: number; event: DistributiveDraft };
type DistributiveDraft = NewSessionEvent extends infer E ? (E extends unknown ? Omit<E, 'sessionId'> : never) : never;

/** Pure: Claude Code transcripts to generic session events, in time order. */
export function transcriptEvents(main: string | null, files: SubagentFile[], cwd: string): SessionEvent[] {
  const drafts: Draft[] = [];
  let order = 0;
  const add = (ts: unknown, event: DistributiveDraft) => {
    if (typeof ts === 'string' && !Number.isNaN(Date.parse(ts))) drafts.push({ ts, order: order++, event });
  };

  // Where every launch was made, and how it ended.
  const launchedIn = new Map<string, string | null>();
  const background = new Set<string>();
  const results = new Map<string, { ts: string; error: boolean; text: string; async: boolean }>();
  // WA-12: every tool_use by id, so a result knows which tool it answers.
  const uses = new Map<string, { name: unknown; input: Rec | null; ts: unknown }>();
  const scan = (records: Rec[], owner: string | null) => {
    for (const r of records) {
      for (const b of blocks(r)) {
        if (b.type === 'tool_use' && typeof b.id === 'string') uses.set(b.id, { name: b.name, input: rec(b.input), ts: r.timestamp });
        if (b.type === 'tool_use' && isLaunch(b.name) && typeof b.id === 'string') {
          launchedIn.set(b.id, owner);
          const input = rec(b.input);
          if (input?.run_in_background === true || input?.run_in_background === 'true') background.add(b.id);
        }
        if (b.type === 'tool_result' && typeof b.tool_use_id === 'string' && typeof r.timestamp === 'string') {
          const tur = rec(r.toolUseResult);
          results.set(b.tool_use_id, { ts: r.timestamp, error: b.is_error === true, text: resultText(b.content), async: tur?.isAsync === true || tur?.status === 'async_launched' });
        }
      }
    }
  };

  const parsed = files.map((f) => {
    const meta = rec(f.meta);
    const records = lines(f.jsonl);
    const id = str(meta?.toolUseId) ?? f.name;
    return { f, meta, records, id };
  });
  const allMain = main ? lines(main) : [];
  const mainRecords = allMain.filter((r) => r.type === 'assistant' || r.type === 'user');
  scan(mainRecords, null);
  for (const p of parsed) scan(p.records, p.id);
  const known = new Set(parsed.map((p) => p.id));

  for (const { meta, records, id } of parsed) {
    const timed = records.filter((r) => typeof r.timestamp === 'string');
    if (!timed.length) continue;
    const first = timed[0]!;
    const last = timed.at(-1)!;
    const promptRecord = records.find((r) => r.type === 'user' && (typeof rec(r.message)?.content === 'string' || blocks(r).some((b) => b.type === 'text')));
    const promptContent = promptRecord ? rec(promptRecord.message)?.content : null;
    const prompt = typeof promptContent === 'string' ? promptContent : promptRecord ? blocks(promptRecord).flatMap((b) => (b.type === 'text' && typeof b.text === 'string' ? [b.text] : [])).join('\n') : null;
    const parent = launchedIn.get(id) ?? null;
    const parentField = parent && known.has(parent) ? { parentToolCallId: parent } : {};
    const description = str(meta?.description);
    add(first.timestamp, {
      type: 'tool.call',
      toolCallId: id,
      title: description ?? 'Sub-agent',
      kind: 'think',
      status: 'pending',
      content: [],
      locations: [],
      subagent: {
        description: description?.slice(0, 500) ?? null,
        prompt: prompt ? redactSecrets(prompt).slice(0, PROMPT_MAX) : null,
        agentType: str(meta?.agentType)?.slice(0, 200) ?? null,
        background: background.has(id),
      },
      ...parentField,
    });
    let lastText: string | null = null;
    for (const r of records) {
      const uuid = typeof r.uuid === 'string' ? r.uuid : `r${order}`;
      blocks(r).forEach((b, i) => {
        if (r.type === 'assistant' && b.type === 'text' && str(b.text)) {
          lastText = redactSecrets(b.text as string).slice(0, TEXT_MAX);
          add(r.timestamp, { type: 'agent.message', messageId: `${uuid}:${i}`, text: lastText, parentToolCallId: id });
        } else if (r.type === 'assistant' && b.type === 'thinking' && str(b.thinking)) {
          add(r.timestamp, { type: 'agent.thought', messageId: `${uuid}:${i}`, text: redactSecrets(b.thinking as string).slice(0, TEXT_MAX), parentToolCallId: id });
        } else if (r.type === 'assistant' && b.type === 'tool_use' && b.name === 'SubagentHandback' && str(rec(b.input)?.message)) {
          // A background sub-agent can hand its report back through this tool instead of a last message.
          lastText = redactSecrets(rec(b.input)!.message as string).slice(0, TEXT_MAX);
          add(r.timestamp, { type: 'agent.message', messageId: `${uuid}:${i}`, text: lastText, parentToolCallId: id });
        } else if (r.type === 'assistant' && b.type === 'tool_use' && typeof b.id === 'string' && typeof b.name === 'string' && !isLaunch(b.name)) {
          const { title, locations } = toolTitle(b.name, rec(b.input), cwd);
          const background = backgroundOf(b.name, rec(b.input));
          add(r.timestamp, { type: 'tool.call', toolCallId: b.id, title, kind: KINDS[b.name] ?? 'other', status: 'in_progress', content: [], locations, parentToolCallId: id, ...(background ? { background } : {}) });
        } else if (r.type === 'user' && b.type === 'tool_result' && typeof b.tool_use_id === 'string' && !known.has(b.tool_use_id)) {
          const text = resultText(b.content);
          const name = uses.get(b.tool_use_id)?.name;
          const more = backgroundResult(name, rec(r.toolUseResult), text);
          const background = more && (more.taskId || more.outputPath) ? { ...(backgroundOf(name, uses.get(b.tool_use_id)?.input ?? null) ?? { kind: 'shell' as const, taskId: null, command: null, description: null, outputPath: null }), ...more } : null;
          add(r.timestamp, { type: 'tool.update', toolCallId: b.tool_use_id, title: null, status: b.is_error === true ? 'failed' : 'completed', content: text ? [{ type: 'text', text }] : null, parentToolCallId: id, ...(background ? { background } : {}) });
        }
      });
    }
    // How it ended: its launch call's result, or for a background run (or a missing result) the meta file's flag.
    const result = results.get(id);
    const finished = meta?.finished === true;
    if (result && !result.async) {
      add(result.ts, { type: 'tool.update', toolCallId: id, title: null, status: result.error ? 'failed' : 'completed', content: result.text ? [{ type: 'text', text: result.text }] : null, ...parentField });
    } else if (result?.async || finished) {
      // The launch returns before the sub-agent writes its first line; never place its return before the start.
      if (result?.async) add(Date.parse(result.ts) < Date.parse(first.timestamp as string) ? first.timestamp : result.ts, { type: 'tool.update', toolCallId: id, title: null, status: 'completed', content: null, ...parentField });
      if (finished) {
        // A background launch returned at once; the sub-agent's end is the last thing it wrote, its report its last words.
        const text: string | null = lastText;
        add(last.timestamp, { type: 'tool.update', toolCallId: id, title: null, status: 'completed', content: text ? [{ type: 'text', text }] : null, ...parentField });
      }
    }
  }

  // WA-12: the main conversation's background work. Its other tool calls are not shown, so only these become events.
  for (const r of mainRecords) {
    for (const b of blocks(r)) {
      if (r.type !== 'user' || b.type !== 'tool_result' || typeof b.tool_use_id !== 'string') continue;
      const use = uses.get(b.tool_use_id);
      const tur = rec(r.toolUseResult);
      const text = resultText(b.content);
      const started = backgroundOf(use?.name, use?.input ?? null);
      const more = backgroundResult(use?.name, tur, text);
      if (started || more?.taskId) {
        const background: BackgroundStart = { ...(started ?? { kind: 'shell', taskId: null, command: clip(str(use?.input?.command), 20_000), description: clip(str(use?.input?.description), 500), outputPath: null }), ...(more ?? {}) };
        const title = toolTitle(String(use?.name ?? 'Bash'), use?.input ?? null, cwd).title;
        add(use?.ts ?? r.timestamp, { type: 'tool.call', toolCallId: b.tool_use_id, title, kind: use?.name === 'Monitor' ? 'other' : 'execute', status: 'in_progress', content: [], locations: [], background });
        add(r.timestamp, { type: 'tool.update', toolCallId: b.tool_use_id, title: null, status: b.is_error === true ? 'failed' : 'completed', content: text ? [{ type: 'text', text }] : null });
      }
    }
  }
  // WA-12: how background work ended: the agent stopped it, or Claude Code's task notification (from any conversation).
  const reported = new Set<string>();
  for (const records of [allMain, ...parsed.map((p) => p.records)]) {
    for (const r of records) {
      for (const b of r.type === 'user' ? blocks(r) : []) {
        if (b.type !== 'tool_result' || typeof b.tool_use_id !== 'string') continue;
        const taskId = stoppedTask(uses.get(b.tool_use_id)?.name, rec(r.toolUseResult));
        if (taskId) add(r.timestamp, { type: 'background.task', toolCallId: null, taskId, status: 'stopped', exitCode: null, summary: null, stoppedBy: 'agent', outputPath: null });
      }
      for (const text of notificationTexts(r)) {
        for (const n of taskNotifications(text)) {
          const key = `${n.taskId}:${n.status}`;
          if (reported.has(key)) continue;
          reported.add(key);
          add(r.timestamp, { type: 'background.task', toolCallId: n.toolUseId, taskId: n.taskId, status: n.status, exitCode: n.exitCode, summary: n.summary, stoppedBy: null, outputPath: n.outputFile });
        }
      }
    }
  }

  drafts.sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts) || a.order - b.order);
  return drafts.map((d, seq) => ({ ...d.event, sessionId: 'cli', seq, ts: d.ts }) as SessionEvent);
}

/** The newest conversation Claude Code keeps for `cwd`, as session events; or why there is none. */
export function readCliTranscript(cwd: string, configDir = claudeConfigDir()): CliTranscriptResult {
  const folder = findProjectFolder(configDir, cwd);
  if (!folder) return { status: 'none', reason: 'Claude Code has no conversation for this folder yet.' };
  const newest = readdirSync(folder, { withFileTypes: true })
    .filter((d) => d.isFile() && d.name.endsWith('.jsonl'))
    .map((d) => ({ name: d.name, mtime: statSync(join(folder, d.name)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime)[0];
  if (!newest) return { status: 'none', reason: 'Claude Code has no conversation for this folder yet.' };
  const id = newest.name.slice(0, -'.jsonl'.length);
  const read = (p: string) => (statSync(p).size <= FILE_MAX ? readFileSync(p, 'utf8') : '');
  const dir = join(folder, id, 'subagents');
  const names = existsSync(dir) ? readdirSync(dir).filter((n) => /^agent-[\w-]+\.(jsonl|meta\.json)$/.test(n)) : [];
  // The view polls; parse again only when a file changed.
  const key = [join(folder, newest.name), newest.mtime, ...names.map((n) => `${n}:${statSync(join(dir, n)).mtimeMs}`)].join('|');
  const cached = cache.get(cwd);
  if (cached?.key === key) return cached.result;
  const files: SubagentFile[] = names.length
    ? names
        .filter((n) => n.endsWith('.jsonl'))
        .map((n) => {
          const name = n.slice(0, -'.jsonl'.length);
          const metaPath = join(dir, `${name}.meta.json`);
          let meta: unknown = null;
          try {
            meta = existsSync(metaPath) ? JSON.parse(readFileSync(metaPath, 'utf8')) : null;
          } catch {
            meta = null;
          }
          return { name, meta, jsonl: read(join(dir, n)) };
        })
    : [];
  const result: CliTranscriptResult = { status: 'found', sessionFile: id, updatedAt: newest.mtime, events: transcriptEvents(read(join(folder, newest.name)), files, cwd) };
  cache.set(cwd, { key, result });
  if (cache.size > 20) cache.delete(cache.keys().next().value!);
  return result;
}

const cache = new Map<string, { key: string; result: CliTranscriptResult }>();
