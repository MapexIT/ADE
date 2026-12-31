import { z } from 'zod';

/** SM-11: keeps what commands in smart terminals printed, so they can be found by it. On unless switched off. */
export const KEEP_COMMAND_OUTPUT_SETTING = 'terminalKeepOutput';

const Id = z.string().min(1).max(200);

/** One run of a command. */
export const CommandRun = z.object({
  /** Null for a run whose output ADE does not keep here (run history, agents, the shells' own history). */
  id: z.string().nullable(),
  at: z.string(),
  exitCode: z.number().int().nullable(),
  durationMs: z.number().nullable(),
  cwd: z.string().nullable(),
  sessionId: z.string().nullable(),
  terminalId: z.string().nullable(),
  blockId: z.string().nullable(),
  hasOutput: z.boolean(),
});
export type CommandRun = z.infer<typeof CommandRun>;

export const CommandSource = z.enum(['terminal', 'run', 'agent', 'powershell', 'bash']);
export type CommandSource = z.infer<typeof CommandSource>;

/** A command that was found, once, with its runs that match (newest first). */
export const CommandFound = z.object({
  /** `powershell` and `bash`: the shell's own saved history file (PSReadLine's HistorySavePath, `$HISTFILE`). */
  source: CommandSource,
  command: z.string(),
  runs: z.array(CommandRun).min(1),
  runCount: z.number().int(),
  /** Found by its output: the first lines of the newest run that match, and how many match. */
  lines: z.array(z.object({ n: z.number().int(), text: z.string(), ranges: z.array(z.tuple([z.number().int(), z.number().int()])) })),
  lineCount: z.number().int(),
});
export type CommandFound = z.infer<typeof CommandFound>;

export const CommandSearchInput = z.object({
  query: z.string().max(500),
  workspaceId: Id.optional(),
  /** Only what ran in this terminal. */
  terminalId: Id.optional(),
  /** Only runs that ended with an exit code other than 0. */
  failed: z.boolean().optional(),
});
export type CommandSearchInput = z.infer<typeof CommandSearchInput>;

/** Three lists, each newest first: found by the command, by its output (some by both), and in the shells' saved history. */
export const CommandSearchResult = z.object({
  commands: z.array(CommandFound),
  outputs: z.array(CommandFound),
  /** There are older matches than those listed. */
  commandsMore: z.boolean(),
  outputsMore: z.boolean(),
  saved: z.array(CommandFound),
});
export type CommandSearchResult = z.infer<typeof CommandSearchResult>;

/** What one run printed. `truncated`: only the end was kept. */
export const CommandOutput = z.object({ output: z.string(), truncated: z.boolean() });
export type CommandOutput = z.infer<typeof CommandOutput>;

export const CommandRecord = z.object({
  workspaceId: Id.nullable(),
  sessionId: Id.nullable(),
  command: z.string().min(1).max(10_000),
  cwd: z.string().max(4096).nullable(),
  exitCode: z.number().int().nullable(),
  terminalId: Id.optional(),
  blockId: Id.optional(),
  durationMs: z.number().nonnegative().optional(),
  output: z.string().max(400_000).optional(),
  truncated: z.boolean().optional(),
});
export type CommandRecord = z.infer<typeof CommandRecord>;
