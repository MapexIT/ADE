import type { Readable, Writable } from 'node:stream';
import type {
  AgentCapabilities,
  AgentId,
  AgentOption,
  AgentQuestion,
  QuestionAnswers,
  DistributiveOmit,
  LimitWindow,
  NewSessionEvent,
  PermissionDecision,
  PermissionOption,
  PermissionProfile,
  PromptBlock,
  SandboxState,
  SessionMode,
  ToolKind,
  TurnTokens,
  OwnModel,
} from '@ade/contracts';

/** What an agent reported about its usage (HI-03) and context window (WA-13). Unknown values are null. */
export interface AgentUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  costUsd: number | null;
  contextUsed: number | null;
  contextSize: number | null;
  /** ST-08: a plan limit window reported with this update, when the agent sends one. */
  limit?: LimitWindow | null;
}

/** Session events as the agent layer produces them; the host adds `sessionId`, `seq` and `ts`. */
export type AgentEvent = DistributiveOmit<NewSessionEvent, 'sessionId'>;

export interface AgentInstallInfo {
  id: AgentId;
  /** Executable or script that was found. */
  path: string;
  version: string | null;
}

/** HI-17: what ADE needs of a started process: its streams, its exit and, on this machine only, its pid. */
export interface ChildLike {
  readonly stdin: Writable | null;
  readonly stdout: Readable | null;
  readonly stderr: Readable | null;
  /** Undefined for a process on another machine: a remote pid must never reach local process tools. */
  readonly pid?: number | undefined;
  readonly exitCode: number | null;
  once(event: 'exit' | 'close', listener: (code: number | null, signal: string | null) => void): unknown;
  once(event: 'error', listener: (err: Error) => void): unknown;
}

/**
 * CN-07: Decorator around how a process is started, so the agent and every command it asks ADE to run end up
 * inside an OS sandbox (bubblewrap) or inside another OS (WSL), or (HI-17) on another machine over SSH.
 * Implemented by the host.
 */
export interface LaunchWrapper {
  readonly kind: 'bubblewrap' | 'wsl' | 'ssh';
  /** True when the agent must be the one installed inside the wrapper's OS rather than ADE's bundled adapter. */
  readonly foreign: boolean;
  /** The path the agent sees for a host path, and back. */
  toAgentPath(hostPath: string): string;
  toHostPath(agentPath: string): string;
  /** `cwd` is a host path. Returns what to spawn on the host. */
  wrap(cmd: { command: string; args: string[] }, opts: { cwd: string; env: Record<string, string> }): {
    cmd: { command: string; args: string[] };
    cwd: string;
    env: Record<string, string>;
  };
  /**
   * HI-17: starts the wrapped command itself (on the remote machine) instead of a local spawn. `cwd` is a host path.
   * Left out, ADE spawns `wrap`'s result on this machine.
   */
  spawn?(cmd: { command: string; args: string[] }, opts: { cwd: string; env: Record<string, string>; stdin: boolean }): ChildLike;
  /** HI-17: ends a process `spawn` started and everything it started. */
  killTree?(child: ChildLike): Promise<void>;
}

export type McpServerSpec =
  | { name: string; command: string; args: string[]; env: Record<string, string> }
  | { name: string; url: string; headers: Record<string, string> };

export interface StartOptions {
  /** Absolute path of the session worktree. Every agent process runs here. */
  cwd: string;
  /**
   * ST-12: worktrees of linked repositories (host paths). Sent as ACP `additionalDirectories` on session/new, load and
   * fork when the agent advertises `sessionCapabilities.additionalDirectories`; ADE answers the agent's file and
   * terminal requests inside them too.
   */
  additionalDirectories?: string[];
  permissionProfile: PermissionProfile;
  mcpServers?: McpServerSpec[];
  /** Resume an earlier agent session with `session/load` when the agent supports it. */
  resumeSessionId?: string;
  /**
   * SR-10: keep what the agent replays during `session/load` and hand it to the first `onEvent` listener, so a
   * conversation started in the agent's CLI shows in the timeline. Off for ADE's own reconnects (already stored).
   */
  replayHistory?: boolean;
  /**
   * SR-12: start from a copy of this agent conversation with ACP's unstable `session/fork` instead of `session/new`.
   * Fails when the agent does not advertise `sessionCapabilities.fork`.
   */
  forkSessionId?: string;
  /** Source environment to filter through the allow-list. Defaults to `process.env`. */
  baseEnv?: NodeJS.ProcessEnv;
  /** Set on top of the filtered environment, for the agent and every command it runs (CO-17). */
  extraEnv?: Record<string, string>;
  /** Raw protocol messages, for the protocol inspector (WA-05). Credentials are redacted before this is called. */
  onProtocolMessage?: (direction: 'in' | 'out', body: string) => void;
  /** CN-07: runs the agent, and the commands it asks ADE to run, inside a sandbox or WSL. */
  wrapper?: LaunchWrapper;
  /** CN-04: `_meta` for `session/new` and `session/load`, set by the runtime (the agent's own sandbox settings). */
  sessionMeta?: Record<string, unknown>;
  /**
   * ST-11: advertise ACP's unstable `session.promptSuggestions`, so the agent sends its suggested next prompt. On unless
   * set to false; Claude Code makes one extra request per turn for it.
   */
  promptSuggestions?: boolean;
  /** ST-09: models the user added to this CLI's list, and the one of them to start with. */
  ownModels?: OwnModelsAtStart;
  /** Aborting while the agent is still starting (`initialize`, `session/new`) ends its process and rejects the start. */
  signal?: AbortSignal;
}

export interface OwnModelsAtStart {
  list: readonly OwnModel[];
  chosen: string | null;
}

export interface PermissionRequestInfo {
  requestId: string;
  toolCallId: string;
  title: string;
  kind: ToolKind | null;
  detail: string | null;
  /** The files the tool call names (ACP `locations`, absolute paths), when the agent says. */
  locations?: string[];
  options: PermissionOption[];
}

export type PermissionHandler = (request: PermissionRequestInfo, signal: AbortSignal) => Promise<PermissionDecision>;

/** AP-10: questions the agent asked in a form (ACP `elicitation/create`, form mode). */
export interface QuestionRequestInfo {
  requestId: string;
  toolCallId: string | null;
  message: string;
  questions: AgentQuestion[];
}

/** AP-10: answered (with answers by question id), skipped (none given), or cancelled (the turn was cancelled). */
export type QuestionReply = { outcome: 'answered'; answers: QuestionAnswers } | { outcome: 'skipped' } | { outcome: 'cancelled' };

export type QuestionHandler = (request: QuestionRequestInfo, signal: AbortSignal) => Promise<QuestionReply>;

export type StopReason = 'end_turn' | 'max_tokens' | 'max_turn_requests' | 'refusal' | 'cancelled';

/** One running agent conversation. Implementations adapt a concrete protocol (ACP) to this seam. */
export interface AgentSession {
  readonly capabilities: AgentCapabilities;
  readonly agentSessionId: string;
  readonly modes: SessionMode[];
  readonly currentModeId: string | null;
  /** Models from the agent's `model` config option (ACP session config options); empty when not offered. */
  readonly models: { id: string; name: string }[];
  readonly currentModelId: string | null;
  /** WA-19: every setting the agent offers (ACP session config options) except its mode, which `modes` covers. */
  readonly options?: AgentOption[];
  readonly pid: number | null;
  /** Latest usage the agent reported (HI-03, WA-13), or null when it reports none. */
  readonly usage: AgentUsage | null;
  /** WA-13: every usage report as it arrives, during a turn too. Optional for runtimes that never report usage. */
  onUsage?(listener: (usage: AgentUsage) => void): () => void;
  /** ST-08: the token counts of the last prompt response; absent or null when the agent sent none. */
  readonly turnTokens?: TurnTokens | null;
  prompt(content: PromptBlock[]): Promise<StopReason>;
  cancel(): Promise<void>;
  setMode(modeId: string): Promise<void>;
  /** WF-09: picks a model through `session/set_config_option`. Throws when the agent does not offer it; `unlisted` (ST-09) lets the agent itself decide. */
  setModel(modelId: string, unlisted?: boolean): Promise<void>;
  /** WA-19: changes one of `options` through `session/set_config_option`. Throws when the agent does not offer it; `unlisted` as in `setModel`. */
  setOption?(optionId: string, value: string | boolean, unlisted?: boolean): Promise<void>;
  onEvent(listener: (event: AgentEvent) => void): () => void;
  onPermissionRequest(handler: PermissionHandler): void;
  /** AP-10: questions the agent asks in a form. Without a handler they are declined, as before ADE showed them. */
  onQuestion?(handler: QuestionHandler): void;
  /** TM-04: stops a command the agent started through `terminal/create` (its whole process tree). */
  killCommand(terminalId: string): Promise<boolean>;
  /** CN-11: pids of the commands it runs through ADE now. Optional for runtimes without commands. */
  commandPids?(): number[];
  /** Resolves when the agent process exits, with an error when it crashed. */
  readonly exited: Promise<{ code: number | null; error: string | null }>;
  close(): Promise<void>;
}

/** Strategy for one agent: how to find it and how to start it. Nothing outside this decides per agent. */
export interface AgentRuntime {
  readonly id: AgentId;
  readonly label: string;
  detect(): Promise<AgentInstallInfo | null>;
  start(opts: StartOptions): Promise<AgentSession>;
  /** Sandbox state for a profile on this platform. Never optimistic: unverified means not sandboxed. */
  sandboxFor(profile: PermissionProfile, platform: NodeJS.Platform): SandboxState;
  /**
   * CN-12: whether the user may run this agent with full access (Autonomous) when no OS sandbox contains the session,
   * after confirming it. Left out, Autonomous needs a sandboxed session.
   */
  readonly fullAccessWithoutSandbox?: boolean;
  /** ST-09: a model the user added is known to this CLI only from its start, so choosing one starts it again. */
  readonly ownModelsAtStart?: boolean;
}
