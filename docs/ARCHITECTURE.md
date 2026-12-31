# Architecture

Items marked `VERIFY` are not confirmed. Check them against the official docs or the installed package and
record the answer in `docs/DECISIONS.md` before building on them.

## 1. Processes

| Process | Kind | Owns |
| --- | --- | --- |
| main | Electron main | Windows, menus, updater, notifications, credential store (`safeStorage`), supervising the other processes |
| renderer | Sandboxed browser window | The React UI. Talks only through the preload API |
| host | Electron `utilityProcess` | Sessions, ACP clients, SQLite, worktrees, checkpoints, workflows, skills, connectors, run records |
| pty | Electron `utilityProcess` | node-pty instances for terminals and runs, shell-integration parsing, scrollback |

Requests go renderer -> main -> host/pty with `invoke`-style calls. High-volume streams (session events,
terminal bytes) use `MessagePort`s between the renderer and the host or pty process so they bypass main.
`VERIFY` the current Electron guidance for `utilityProcess` and `MessagePortMain` before wiring this.

An error nothing caught does not end a process (HI-20): `main/process-guard.ts` reports it to main, whose `ErrorLog`
keeps it in `errors.json` (not in SQLite, which may be what failed) and publishes `errors.changed`.

If the host or pty process dies, main restarts it and the renderer shows a reconnect banner. Sessions that
were mid-turn become `Interrupted`. A host that cannot start (its database is not a database, or is locked) posts
`{ type: 'start-failed', reason }` before it exits; main passes the reason on with `process.status` and the banner
says it ("The host process cannot start. ADE could not open its database ...") while main keeps restarting it.

## 2. Repository layout

```
ade/
  apps/desktop/
    src/main/        # windows, updater, process supervision, safeStorage
    src/preload/     # contextBridge API (typed)
    src/renderer/    # React app
    src/host/        # utility process
    src/pty/         # utility process
    electron-builder.yml
  packages/
    contracts/         # zod schemas + types: IPC requests, events, entities
    acp-client/        # AgentRuntime + AgentSession over the official ACP SDK
    fake-agent/        # scripted ACP agent for tests
    git/               # worktrees, checkpoints, diffs (argument arrays only)
    shell-integration/ # scripts for pwsh, bash, zsh, fish + sequence parser + problem matchers
    workflow-engine/   # v1
    ui/                # design tokens, shared components
  docs/
  .ade/                # this repo's own workflows, skills, run configurations (dogfooding)
```

## 3. Data model (SQLite in WAL mode, migrations from day one)

| Table | Key columns |
| --- | --- |
| `workspaces` | id, root_path, name, created_at, last_opened_at |
| `agents` | id (`codex`, `claude-code`, `opencode`, `gemini`), path, version, capabilities_json, detected_at |
| `sessions` | id, workspace_id, agent_id, title, state, base_commit, branch, worktree_path, permission_profile, sandbox_state, agent_session_id, work_item_ref, created_at, ended_at |
| `turns` | id, session_id, index, started_at, ended_at, stop_reason, start_checkpoint, end_checkpoint |
| `events` | session_id, seq (unique per session), ts, type, payload_json, turn_id |
| `permission_requests` | id, session_id, turn_id, tool_call_id, title, options_json, decision, decided_by (`user` or rule id), decided_at |
| `terminals` | id, workspace_id, session_id, kind (`smart`, `plain`, `agent-ui`), shell, cwd, layout_json |
| `run_configs` | id, workspace_id, name, command_json, cwd, env_set, source (`detected`, `user`) |
| `runs` | id, run_config_id, session_id, worktree_path, started_at, ended_at, exit_code, summary_json |
| `workflow_runs`, `workflow_node_runs` | v1: run state, node state, session_id per node, budgets used |
| `skills_index` | v1: name, description, location (`repo`, `library`), path |
| `review_marks` | v1: session_id, path, fingerprint, marked_at (one row per reviewed file, RV-15) |
| `session_seen` | v1: session_id, seq, seen_at (the last event the user had on screen, PL-07; deleted with the session) |
| `plan_links` | v1: session_id, workspace_id, plan_path, task_id, on_top_of, created_at (the plan task a session works on, PL-08; deleted with the session) |
| `pull_request_tracking` | v1: session_id, workspace_id, url, pushed_head, sent_comments_json, sent_checks_json, snapshot_json, checked_at (what ADE knows about a session's pull request: the commit it pushed, the ledger of what went to the agent and the last result from GitHub, RV-19, migration 13; deleted with the session) |
| `problem_snapshots` | v1: id, workspace_id, session_id, command_key, exit_code, turn_count, cut, problems_json, created_at (SM-18, newest 3 per workspace, scope and command) |
| `audit_log` | id, ts, workspace_id, session_id, actor, action, detail_json (append-only) |
| `settings` | key, value_json |

An index on `events(type, session_id)` serves reads of one event type across a workspace's sessions (AP-09).

Secrets are never stored in SQLite. Large terminal output is stored as files under the app data folder with
a reference in the row.

## 4. Agent layer

ADE's own seam (define it in `packages/acp-client`):

```ts
interface AgentRuntime {
  id: 'codex' | 'claude-code' | 'opencode' | 'gemini';
  detect(): Promise<AgentInstall | null>;            // path + version, or null when missing
  start(opts: StartOptions): Promise<AgentSession>;  // spawn, initialize, authenticate if needed, session/new
}

interface AgentSession {
  readonly capabilities: AgentCapabilities;          // from the initialize response, never hard-coded
  readonly agentSessionId: string;
  prompt(content: PromptBlock[]): Promise<StopReason>;
  cancel(): Promise<void>;
  setMode?(modeId: string): Promise<void>;
  events: AsyncIterable<SessionEvent>;               // mapped from ACP session/update
  onPermissionRequest(handler: PermissionHandler): void;
  close(): Promise<void>;
}
```

How each agent is started (one agent process per session, `cwd` = the session worktree):

| Agent | Command | Notes |
| --- | --- | --- |
| OpenCode | `opencode acp` from the user's install | Native ACP over stdio, protocol version 1 |
| Claude Code | the `@agentclientprotocol/claude-agent-acp` package, bundled | Built on the Claude Agent SDK. `VERIFY` its entry point and how it locates Claude Code |
| Codex | the `@agentclientprotocol/codex-acp` package, bundled | `VERIFY` its entry point and whether it needs the Codex CLI installed |
| Gemini CLI | `gemini --acp` from the user's install (`@google/gemini-cli` 0.33.0 or newer) | Native ACP over stdio. Older releases only know the deprecated `--experimental-acp`, so ADE reports them as too old. No `session/list` |

ACP facts confirmed on 2026-11-20 (https://agentclientprotocol.com/protocol/overview.md):

- Client to agent: `initialize`, `authenticate`, `session/new`, `session/prompt`; optional `session/load`
  (needs the `loadSession` capability) and `session/set_mode`; notification `session/cancel`.
- Agent to client: `session/request_permission`; optional `fs/read_text_file`, `fs/write_text_file`,
  `terminal/create`, `terminal/output`, `terminal/wait_for_exit`, `terminal/kill`, `terminal/release`;
  notification `session/update`.
- `session/update` carries message chunks (agent, user, thought), tool calls and tool call updates, plans,
  available commands, mode changes and notices.
- Tool calls have a `kind` (`read`, `edit`, `delete`, `move`, `search`, `execute`, `think`, `fetch`,
  `switch_mode`, `other`) and a `status` (`pending`, `in_progress`, `completed`, `failed`). Content can be
  text, a diff (`path`, `oldText`, `newText`) or a terminal reference.
- Permission options have kinds `allow_once`, `allow_always`, `reject_once`, `reject_always`. When a turn is
  cancelled the client must answer every pending permission request with the `cancelled` outcome.
- `session/new` takes an absolute `cwd` and optional `mcpServers` (stdio always; HTTP only if the agent
  advertises it). `session/load` replays the conversation as `session/update` notifications.
  `session/resume` does not; ADE prefers it for its own sessions, whose conversation is in the event log already.

ADE advertises the `fs` and `terminal` client capabilities. When an agent uses them, ADE performs the file
operation or runs the command itself, inside the worktree, and refuses paths outside it. `VERIFY` which of
the three agents actually route file writes and commands through the client; where they do not, containment
relies on the worktree and the agent's own sandbox.

Event mapping (ADE event types in `packages/contracts`): `user.message`, `turn.started`, `turn.ended`,
`agent.message.chunk`, `agent.thought.chunk`, `tool.call`, `tool.update`, `plan.updated`,
`permission.requested`, `permission.decided`, `commands.available`, `mode.changed`, `checkpoint.created`,
`session.state_changed`, `session.landed`, `session.discarded`, `run.finished`, and ADE's own `loop.detected` and
`loop.dismissed` (WA-10, recorded by the host's loop watch), and `receipt.issued`, `receipt.checked` and
`receipt.acknowledged` (RV-16, recorded by the host's receipt service), `sensitive.seen` (RV-18, the ids of
sensitive-change findings the user marked as seen; findings themselves are computed on demand and never stored),
`repeats.reviewed` (RV-23, a repeated-changes group marked or unmarked: its place ids and the RV-15 file marks it
made or removed; groups themselves are computed on demand and never stored),
`tour.reviewed` (RV-27, review tour stops marked with the fingerprint seen, or unmarked; the tour itself is
computed on demand and never stored),
`baseline.checked` (RV-20, one run of a check at the session's base commit: status, exit code, run id and up to 200
recognised problems), `turnsearch.probed` and `turnsearch.finished` (RV-21, one run of a check at one turn
checkpoint in Find the turn's temporary worktree, and a finished search's placements),
and `context.measured`, `context.compacted`, `context.compaction_dismissed`, `context.warned` and
`context.fresh_start` (WA-13, recorded by the host's context watch and the session service), and `quota.reached`, `quota.resume_armed`, `quota.resume_cancelled` and `quota.resumed`
(SR-11, recorded by the host's quota watch). Persist every event except raw chunks, which are coalesced into the completed
message before storage.

Delivery to the renderer (OB-T00): host subscribers (loop watch, context watch, Telegram and the rest) see every
event on the bus, chunks included. On the way to the renderer `host/index.ts` passes them through
`TransientBatcher` (`host/transient-batcher.ts`): `agent.message.chunk` and `agent.thought.chunk` merge by session,
type, message id and `parentToolCallId`, `command.output` by session and terminal, keeping the first chunk's `seq`
and `ts`; pending events go out every 50 ms, at once when a merged text passes 16,000 characters, and always
before the next stored event of the same session (stored events are never delayed or merged, and other sessions are
not flushed by them). In the renderer `onEvent` (`lib/store.ts`) keeps the load buffering at push time and queues
the rest; `flushEvents` runs on the next animation frame, with a 250 ms timer armed as well because a hidden,
minimised or occluded window gets no frames, and folds the queue in one `set` (`applyEvent` per event into the
view, `applyActivityAll` once per session), then runs the per-event side effects (follow the agent, suggestions,
rule and lesson advice, the turn list) in order.

Context gauge (WA-13): `AgentSession.onUsage` hands every ACP `usage_update` to the session service, which publishes
the ones with a window size on the host-internal bus topic `context.usage`; `turn.ended` also stores the last one in
`Usage.contextUsed` and `Usage.contextSize`. `apps/desktop/src/host/context-watch.ts` folds them with the pure
`applyReport` from `packages/session-core/src/context.ts` and records what it finds; the renderer folds the same
events into `SessionView.context`. `SessionService.freshStart` restarts the agent like Hand-off but with the same
agent, then sends the brief the user confirmed as a `user.message` with the origin `fresh-start`.

Usage per CLI (ST-08): `AcpAgentSession.prompt` keeps the prompt response's unstable `usage` (`readTurnTokens`) and
the session service stores it on `turn.ended.tokens`; every usage report also goes on the host-internal bus topic
`usage.report` with its cost and any limit window (`readLimitWindow` reads `_meta["_claude/rateLimit"]`).
`apps/desktop/src/host/usage.ts` (`UsageService`) records a changed window as `usage.window`, folds the usage events of
the last 7 days with the pure `buildUsage` (`packages/session-core/src/usage.ts`), adds live sessions with their
context fill from `context.usage`, and publishes the whole `UsageView` as the `usage.changed` topic at most twice a
second; `usage.get` answers the same view. No table: the totals are derived from stored events.

Usage limit (SR-11): when a prompt fails, `SessionService` stores the error's message and, since the ACP SDK keeps a
JSON-RPC error's `data` only on `.data`, a "Details:" line with that data (secrets masked). `apps/desktop/src/host/quota-watch.ts`
(shaped like the loop and context watches) reads, on each `turn.ended`, the turn's error notice, or for a normal end the
agent's only top-level message when it is under 400 characters, and runs the pure `detectQuota` and `parseReset` from
`packages/session-core/src/quota.ts` (wording patterns in the constant `QUOTA_PATTERNS` plus up to 10 from the `quota`
setting). A finding is recorded as `quota.reached` on the next microtask. The watch keeps one timer per armed session on an
injected clock, re-checked at least every 15 minutes; when it fires it compares the wall clock and sends nothing more than
60 minutes late. At start-up it rebuilds limits and armed resumes from the newest events (`events_type` index, no table, no
migration) and marks every armed time already past as `missed`. A resume is `SessionService.prompt` with the message
origin `quota-resume`, which is not a correction (ED-05). Continue with another agent is `sessions.handOff` with a brief from
WA-13's `briefParts` and `cutOffSection` (the cut-off turn's files from its start and end checkpoints); the agent-wide state
(`quota.agents`) is the newest limit per agent whose reset lies ahead. The renderer folds the same events into
`SessionView.quota`, and the card replaces the turn's error notice in the timeline.

Agent process environment: an allow-list of variables (PATH, HOME or USERPROFILE, locale, proxy settings and
the variables each agent documents), not the user's full environment.

Sandbox badge per session, derived at start: `sandboxed`, `commands-sandboxed` or `not-sandboxed`.
The host sandbox (CN-07, `apps/desktop/src/host/containment.ts`) makes a session `sandboxed` on Linux
(bubblewrap) and, when chosen, on Windows (WSL2 plus bubblewrap), after a probe proves it; see
`docs/DECISIONS.md` for exactly what it enforces. In WSL2 the agent is the CLI installed there, run through ADE's own
adapter (`REMOTE_CLIS` in `remote-agents.ts`, shared with remote machines).
CLIs on this computer are found through `UserPath` (`packages/acp-client/src/user-path.ts`), which extends the PATH of
the host and pty processes.
Known today: Claude Code's sandbox covers shell commands on Linux, macOS and WSL2 and does not exist on
native Windows; OpenCode has no sandbox; Gemini CLI's own container sandbox (`--sandbox`) is not switched on or
claimed by ADE. `VERIFY` Codex's sandbox on Windows and Linux and how each adapter
accepts sandbox and permission-mode settings at launch.

Workspace rules (AP-06) are matched by `packages/session-core/src/rule-advice.ts`, which is chain-safe: a wildcard
allow rule answers a multi-step command only when every step is allowed. The host's rule advice service
(`apps/desktop/src/host/rule-advice.ts`, AP-09) derives rule suggestions and rehearsals from the stored
`permission.requested` and `permission.decided` events, with no model call.

## 5. Worktrees, checkpoints and landing (`packages/git`)

- Worktree: `git worktree add -b agent/<slug> <app-data>/worktrees/<workspace>/<slug> <base-commit>`.
  Worktrees live outside the repository folder.
- Setup: run the workspace setup commands from `.ade/workspace.yaml` after creation, and copy the listed
  untracked files (for example a local env file).
- Unfinished start (CN-02): the session service writes `setup.started` before the worktree is made and
  `setup.finished { ok }` after setup, bring my changes and skills. An interrupted session with no `ok` finish, or
  with no turn yet, boots again on its next message or on `sessions.retryStart` (Try again; the state-machine
  trigger `retry`, interrupted to starting). That boot skips what exists (a worktree with its `.git`, a setup that
  finished) and makes a missing worktree with `restoreWorktree` (prune, then check out the session branch if it
  exists, otherwise `-b` from the base commit). Start options stay under the setting `session.boot:<id>` until the
  start finishes.
- Start timeout (PL-02): every `AgentRuntime.start` runs under `sessions.startTimeoutSeconds` (0 off, 30 to 1800,
  default 180). The clock pauses while `AgentInstaller` installs that agent; when it expires the start's
  `AbortController` aborts (`StartOptions.signal`, the process tree ends) and `StartTimeoutError` ("The agent did
  not start within 3 min.") fails the boot, which moves the session to Interrupted with its queue kept.
- Checkpoint (turn start and turn end): build a tree from the whole worktree with a temporary index file,
  `git commit-tree` it, and point `refs/ade/checkpoints/<session>/<n>` at it. The session branch and the
  user's index are never touched.
- Change set: Git diff between the base commit and the latest checkpoint. Per-turn diff: between a turn's
  start and end checkpoints. Changes between one turn's end and the next turn's start are the user's.
- Undo turn: restore the worktree to a checkpoint tree, including deleting files that the tree lacks.
- Land: (a) apply the selected files or hunks to the user's checkout as uncommitted changes with a
  three-way apply, or (b) commit them on the session branch. Pull requests are v1.
- Discard: write the final patch to app data (kept 30 days), remove the worktree, delete the branch.

Cover all of this with integration tests against temporary repositories, including untracked files,
deleted files, renames, binary files and CRLF line endings.

## 6. Terminals (`src/pty`, `packages/shell-integration`)

- One node-pty per terminal. Windows uses ConPTY. Shells: PowerShell and Git Bash on Windows; bash, zsh and
  fish on Linux.
- Smart terminal: inject the integration script when the shell starts. It emits OSC 133 A/B/C/D (prompt
  start, command start, output start, command end with exit code) and OSC 7 (working directory). The parser
  turns the byte stream into command blocks: command text, cwd, start, end, exit code, output range.
- Plain terminal: same pty, no injection, no blocks, no status bar.
- Agent terminal UI: a terminal that starts `codex`, `claude`, `opencode` or `gemini` in the session worktree.
- Agent awareness: watch the foreground process name and OSC 9 / OSC 777 notifications to mark a terminal
  as working, waiting or finished. Waiting terminals get the attention ring and join the Needs-you inbox.
- Status bar segments: location, Git, session, process, ports, resources, usage, work item.
- Scrollback is serialised on exit and restored on start. Processes are not resurrected.
- Watch (SM-19): `pty.watch` sets a `WatchRule` on a smart terminal; the pty process feeds the pure
  `watchStep` reducer from the parser and publishes `pty.watchFired`; `TerminalInfo.watch` carries the rule.
- Run when ready (SM-21): `pty.runWhenReady` types one line into a smart shell once its prompt is ready.
- Continue in Sessions (SM-23): the `ade` command (`packages/shell-integration/scripts/bin`, first on PATH in every
  terminal) leaves a file in a folder the pty process watches (`ADE_INBOX`, named after `ADE_TERMINAL`), because output
  printed from inside a CLI never reaches the terminal. The pty process publishes `pty.continueHere`; the renderer
  finds the CLI in the terminal's blocks, has `pty.endCli` close it and calls `sessions.fromTerminal`
  (`src/host/terminal-handover.ts`), which picks the conversation (`heldConversation`) and either hands it back to its
  session (`takeBack`, adding only what `sinceLastKnown` says is new) or creates one.
- Pages of panels (PL-14, PL-19): a `Dock` (`lib/session-tabs.ts`) is Sessions or a page of the user's, with its own session
  tabs, lists and settings keys; `PanelDock` draws one. `workspaceLayout` is the one in front, and `session-tabs-wire.ts`
  hands the selected session from page to page. `useStore().page` is the user's page in front, while `tab` is `sessions`.
  `PageSheet` (PL-24) wraps the dock of a user's page only and sizes it with the pure `lib/page-sheet.ts`.
- Command and output search (SM-11): the window sends each finished block with `history.record`; the host keeps its
  output in `command_output` (`src/host/command-history.ts`) with an FTS5 index of trigrams, kept in step by triggers.
  `history.search` takes candidates from the index and checks them with `@ade/shell-integration/command-search`, which is
  pure and also searches running commands (read through `pty.blocks`) and marks the matches in the window.
- Help with commands (SM-24): `followPrompt` (renderer) marks where the prompt ends (OSC 133;B) and reads the typed line
  from xterm's own buffer up to the cursor; nothing is asked of the shell. `@ade/shell-integration/command-help` is
  pure: a catalogue written as plain text (`common.ts`, `shells.ts`), `suggestions` and `helpFor`.
- Agent CLI Telegram alerts (SM-22): `TerminalInfo.telegram` is true or false in smart PowerShell and bash terminals
  (on by default) and null elsewhere; `pty.setTelegram` switches it and `pty.create` takes a restored choice. The
  pty process feeds the pure `alertStep` reducer (`@ade/shell-integration/agent-alert`) with the running block's
  command, keystrokes (`pty.write`), output, OSC 9 / 777 notifications, resizes and the block's end, and publishes
  `pty.agentFinished` (CLI, turn or exit, exit code, duration; never output) for terminals that are on. The renderer
  forwards it while Telegram can send to the host's `telegram.terminalAlert`, which formats the message and sends it
  through the CO-12 notifier. The choice is saved with the terminal in its SM-13 layout (`telegram`). Like every
  CO-12 notification it ignores the AP-12 desktop mute.
- Terminal names (TM-01): `TerminalInfo.name` (null when the user gave none; `title` stays ADE's own name) is held by
  the pty process. `pty.rename` (zod: `TerminalName`, trimmed, 1 to 60 characters, or null) sets or clears it and
  `pty.changed` tells every window; `pty.create` takes a restored name and the SM-13 layout saves it (`name`). The
  renderer shows `terminalLabel` (`lib/terminal-name.ts`, pure) everywhere a terminal is named.
- Block filters (SM-20) and comparisons (SM-21) are renderer state only, not persisted.
- Problems (SM-18): when a smart block finishes, the renderer runs `extractProblems` from
  `@ade/shell-integration/problems` over the block's stored output, the host stores a snapshot per workspace,
  scope (session or checkout) and command (`problems.record`) and returns the previous one, and the checkout's
  latest, for the diff. A block carries `truncated` when the 256 KiB output cap dropped its head.

## 7. Code runner

A run configuration is `{ name, command: string[], cwd, envSet }`. Detection reads project manifests
(package scripts, .NET projects and launch profiles, Makefile targets, Python project files). A run is a
command executed by the pty process in a chosen worktree; it appears as a smart terminal block and as a row
in `runs`. Review checks and workflow command nodes call the same service. Test report parsing (TRX, JUnit
XML) and scratchpads are v1.

### Reasoning trajectory (GN-03)

The `reasoning.step` events already carry each step's parents, status and score, and every event has its `ts`. The
session projection keeps `startedAt` (the step's first report) and `endedAt` (its done or failed report) on each
`ReasoningStepView`. `packages/session-core/src/trajectory.ts` derives the graph from those steps (score steps fold
into the thought they rate; columns follow parents), the state of every node (Now, Done, Chosen, Pruned, Failed,
Stopped), the flowing connections and the progress line. Replay is the same derivation over `stepsAsOf(steps, t)` at
each recorded moment, so a reopened session replays exactly what the events say. No new events.

### Background agent limit (GN-01)

Reasoning helpers are `askOnce` calls, not sessions, so the PL-02 cap (`SessionService.concurrencyCap()`, setting
`concurrencyCap`) never sees them. `ReasoningService` owns one `AgentLimiter` (`packages/reasoning/src/limiter.ts`)
shared by every run: a FIFO semaphore whose limit is read from the setting `reasoning.maxConcurrentAgents` (1 to 20,
default 3) each time a slot could be handed out. Strategies get it as `StrategyContext.slot`; `Trace.ask` takes a slot
before it reports a step running and gives it back in `finally`, so failures, timeouts and cancels always release it,
and an aborted wait is dropped from the queue. Each run's own pool is sized to the maximum, so the shared limit is
the only one. A raised limit wakes waiting steps through `settings.changed`; a lowered one only stops new grants.

## 8. Workflow engine (v1, `packages/workflow-engine`)

- A workflow is a YAML file in `.ade/workflows/`. Nodes: `agent`, `command`, `gate`, `loop`, `branch`,
  `fanout`, `connector`, `land`. Edges carry an optional condition (`pass`, `fail`).
- A run starts at every node whose only incoming edges, if any, are back edges of cycles (WF-18), all at once;
  with none, the first node listed starts. A node with several incoming forward edges waits for each one to
  deliver a result or a skip (an edge not taken), so joins after several starts or parallel branches terminate.
- A run is a state machine persisted in `workflow_runs` and `workflow_node_runs`. Each agent node runs as a
  normal session, so everything in sections 4 and 5 applies to it.
- Hand-off packet between nodes: previous summary, diff, check output, work item fields.
- Budgets per run: wall-clock time, turns, loop count, cost where reported. Hitting one pauses the run and
  raises a Needs-you item. A workflow that changes code must end in a gate before any land node.
- Nodes that run without approval prompts are allowed only when the session badge is `sandboxed`.
- Live position (WF-19): the run view the host sends on every change (`workflow.run`) is all the renderer needs to say
  where a run is. `lib/run-progress.ts` derives the step at work, "Step 3 of 7", the words for every step, the
  connection flowing into the step at work and the connections a result has travelled. No new events.

## 9. Skills (v1)

A skill is a folder with a `SKILL.md` whose frontmatter has `name` and `description` (the Agent Skills
format). Repository skills live in `.ade/skills/<name>/`; personal ones in the app data folder. Before an
agent node or session starts, ADE copies its selected skills into that agent's skills folder inside the
worktree and excludes them from the change set. Folder names and discovery rules were verified in M6-T05 (see `docs/DECISIONS.md`).

## 10. Connectors

The host is an MCP client. Shortcut uses the hosted server `https://mcp.shortcut.com/mcp` with OAuth.
GitHub and GitHub Projects use the official GitHub MCP server with the `issues`, `pull_requests`, `actions`
and `projects` toolsets, plus the `gh` CLI where it is simpler. The same server definitions are passed to
agents in `session/new`, with read scope unless the user opted into write. Tokens are encrypted with
`safeStorage`. On Linux, `VERIFY` `safeStorage.getSelectedStorageBackend()` and refuse to store tokens when
the backend is plain text; tell the user to install a keyring instead. `main.credentials.set` validates with
`CredentialSetInput`: a token (`shortcut`, `github`, `telegram`) goes through `SecretToken`, which trims spaces and line
breaks around it before it is stored; the Telegram sign-in password goes through `SecretPassword`, kept exactly as typed.

## 11. Packaging

electron-builder produces a per-user NSIS installer for Windows and an AppImage plus a `.deb` for Linux in
the MVP, and a notarised `.dmg` for macOS in v1. Native modules (node-pty, better-sqlite3) are rebuilt per
platform in CI. The two adapters ship inside the app. Agents themselves are not bundled: first-run setup
detects them and offers each vendor's official installer. Updates use electron-updater; `VERIFY` update
behaviour for AppImage and plan a "new version available" notice for `.deb` installs.

CI runs on Windows and Ubuntu: typecheck, lint, tests, end-to-end tests and `pnpm dist`, followed by an
install on a clean machine image that starts one fake-agent session.

## 12. Sharing by export and import (HI-15)

An export is a plain JSON file with the `.json` extension; there is no ADE file type. The zod schemas live in
`packages/contracts/src/sharing.ts` and are checked strictly (unknown fields are refused):

```json
{
  "format": "ade-export",
  "version": 1,
  "exportedAt": "2026-11-30T10:00:00.000Z",
  "items": [
    { "kind": "workflow", "name": "Review", "file": "review.yaml", "definition": { "name": "Review", "nodes": [] } },
    { "kind": "runConfig", "name": "Web tests", "command": ["pnpm", "test"], "cwd": "apps/web" },
    { "kind": "command", "name": "Lint", "command": "pnpm lint" },
    { "kind": "lesson", "text": "Use pnpm.", "route": "first-prompt", "pattern": "npm *", "enabled": true },
    { "kind": "rule", "decision": "allow", "toolKind": "read", "pattern": "*" },
    { "kind": "promptBox", "title": "Context", "text": "We use React.", "w": 320, "h": 200 },
    { "kind": "skill", "name": "house-style", "description": "Use when writing code here.", "body": "Use two spaces.", "location": "repository", "owner": { "user": "alex", "machine": "LAPTOP-7" }, "files": [{ "path": "scripts/check.sh", "content": "echo ok\n" }] }
  ]
}
```

Files are UTF-8, LF, two-space indented, with a final newline; a byte order mark is tolerated on import. A file
with a higher `version` is refused ("Version 2 is newer than this ADE supports"); older versions will be
migrated here when version 2 exists.

- **Host** (`src/host/sharing.ts`): one strategy per kind (collect for export, list existing items, rename for
  Keep both, apply a batch) in a registry; `SharingService` does the envelope, the conflict check and the
  scrubbing once for all kinds. Every exported string passes the scrubber: the repository folder becomes `.`,
  ADE's data folder `<ade-data>` and the home folder `~` (both slash styles), then `redactSecrets`. Run folders are
  stored relative to the repository; a folder outside it becomes `.`.
- **Conflicts** are by name, ignoring case (rules by tool kind and pattern). Keep both renames to
  `<name> (imported)`, `(imported 2)`, ...; it is not offered for lessons and rules, whose name is their content.
  Skills follow the Agent Skills name rule, so their Keep both name is `<name>-imported`, `-imported-2`, ....
- **Skills** (`SkillService.exportable` and `writeImported`): the owner comes from the skill's metadata
  (`owner`, `owner-machine`) or, when it has none, from `os.userInfo().username` and `os.hostname()`. Extra file
  paths are relative with forward slashes and checked on export, in the schema and again before writing, so a file
  can never land outside the skill folder. Replace empties the existing folder first and re-syncs it if it was
  synced to the agents (SK-05).
  Workflows are written with `workflows.save` (so the workflow schema validates them and the audit log records
  them) under their own file name or the next free `-2.yaml`. Imported prompt boxes are unselected, so they do not
  change the next prompt.
- **Requests**: `sharing.counts`, `sharing.export` (returns the file text), `sharing.preview` (changes nothing)
  and `sharing.import` (re-validates the same text, applies one decision per item, skips undecided items) in the
  host; `main.saveText` and `main.openText` (an open dialog filtered to JSON, refusing files over 5 MB before
  reading) in main. The audit log records `sharing.exported` and `sharing.imported`.

Left out on purpose: environment sets (values are often credentials or machine-specific even when not marked
secret), terminal layouts (absolute working folders, per machine), check selections (they point at run
configuration ids that differ per machine), detected run configurations (detected again on the other machine),
skills (already files in the repository or the agent's skills folder), sessions, transcripts, history, receipts,
fences (session data), connector settings and tokens, and personal preferences in Settings.

## Sensitive changes (RV-18)

Computed on demand, like Trace (RV-17), and never stored: `apps/desktop/src/host/sensitive.ts` reads the session's
diff from Git (`changedEntries`, `blobSizes`, `treePaths`, `presentInCommit` and `tracksFileMode` in
`packages/git`), hands each changed file to the pure detectors in `packages/session-core/src/sensitive/` (one per
category behind the `Detector` interface), and adds the turn from Trace and the mention, route and seen state from
the event log. The only thing written is the `sensitive.seen` event with the ids the user marked; per-workspace
settings live under the settings key `sensitive.<workspaceId>`. Requests: `sensitive.list`, `sensitive.seen`,
`sensitive.settings.get`, `sensitive.settings.set`, `sensitive.lookupPreview` and `sensitive.lookup` (the opt-in
npm registry look-up, see `docs/DECISIONS.md`).

## Baseline (RV-20)

`apps/desktop/src/host/baseline.ts` (`BaselineService`) runs a session's checks (RV-10) at its base commit. It adds a
detached worktree of that commit under `<userData>/baseline-tmp/<4 characters of the workspace id><8 of the commit>`
with `git worktree add --detach`, copies the CN-02 copy list and runs the setup commands, then each run configuration
at the same relative folder as `ChecksService`, through `runArgv` with the session's sandbox wrapper. Each run joins
the run history with `sessionId: null` (as Integrate's combined checks do) and is recorded as one
`baseline.checked` session event on the session that asked. One base run per workspace at a time (a queue; it does
not count towards the PL-02 cap); 15 minutes per check, the workspace's own setup timeout for setup. A copy is kept
for 30 minutes after its last use, at most two per workspace, and removed with `git worktree remove --force` falling
back to a retried folder delete and `git worktree prune` (Windows file locks); `recover` empties the folder at
start-up and `dispose` removes every copy. A cancelled run removes its copy and writes no event.

There is no table and no migration: the cache is the events. The newest `baseline.checked` in the workspace with the
same `baseCommit` and `commandKey` (`commandKey` of SM-18 over the command, plus the folder when it is not the root)
is the base result for every session from that commit, whatever its agent; read with `EventRepo.forWorkspace`
through the `events_type` index. The session's own side is its latest run of the check (ChecksService's result, a
failing "Run again here", or the run history), whose stored output (the last 200,000 characters) is parsed again.
The pure part is `packages/session-core/src/baseline.ts`: `baselineProblems` (SM-18 `extractProblems` with each
worktree's own root as the `PathContext`, so paths compare as relative), `compare` and `verdict` (multiset by SM-18
fingerprint; added files always new; cut output lists nothing as fixed), `findPriorFailureClaims` and
`priorFailureClaims` (the closing statement of each turn through RV-16's evidence fold), `claimResults`,
`newFailuresPrompt` and the words. `ChecksService.onResults` is fanned out by the composition root to the receipts
and to the baseline (for the per-workspace "Check the base whenever a check fails" setting, key
`baseline.<workspaceId>`). Requests: `baseline.get`, `baseline.run`, `baseline.cancel`, `baseline.rerunHere`,
`baseline.prompt`, `baseline.settings.get`, `baseline.settings.set`; topic `baseline.changed`.

## 13. Plans (PL-08)

A plan is a YAML file in the checkout's `.ade/plans/`, validated by the zod schema `PlanFile` in
`packages/contracts/src/plan.ts` (strict: unknown fields are refused, at most 60 tasks):

```yaml
version: 1
title: Checkout
goal: Rebuild the checkout in React
tasks:
  - id: T1
    title: Payment form
    brief: Build the payment form with the existing Button.
    paths: [src/payments/**]
    after: []
    doneWhen: { checks: [unit tests, lint], notes: The form submits with Enter. }
    agent: codex
  - id: T2
    title: Receipt page
    after: [T1]
```

Only what the user wrote is in the file (`done: true` is written by "Mark done in file"). Everything else is derived:

- **Pure rules** (`packages/session-core/src/plan.ts`): `validatePlan` (duplicate ids, unknown prerequisites, self
  references, cycles named in run order), `planWaves` (wave 1 has no prerequisites; a task sits one wave after its
  latest prerequisite; 0 for a task in or after an error), `planStates` (a task's state from its attempts: a landed
  attempt or `done` is Landed; else the newest attempt that is not discarded decides, queued to Queued, starting and
  working to Working, waiting-on-user and interrupted to Needs you, ready to To review; without one, Ready when every
  prerequisite landed, else Blocked; plus the "on top of" offer and "Land after"), `forecastOverlaps` (tracked files
  both tasks of a wave match, with the CN-10 matcher and the platform case rule), `buildTaskPrompt`,
  `checkEvidence` and `agentHints`.
- **Host** (`apps/desktop/src/host/plans.ts`, `plan-store.ts`): `PlanStore` reads and writes the files (only names
  matching `PlanFileName`; Save leaves empty defaults out; Mark done edits the YAML document in place, keeping
  comments), `PlanLinkRepo` owns `plan_links` (the migration after `session_seen`, version 12), and `PlanService` builds the `PlanView`: states from
  the linked sessions, the forecast from `git ls-files -z` (cached 5 s, at most 100,000 files), and evidence for the
  current attempt from stored events only: each named check from the session's `run.finished` events and the run
  configuration of each run (by id, else by the same command), out of date when the latest pass is older than the
  last change (the end of the last turn whose start and end checkpoint trees differ, or a fence put back), open fence
  crossings and open receipt items. Starting a task calls `SessionService.create` (so the concurrency cap, worktree,
  approvals and audit apply unchanged), then `FenceService.set` with the task's paths, the link, a `notice` and a
  `plan.task_started` audit entry. "Start on top of" passes the prerequisite session's last end checkpoint as
  `baseRef`, as Fork does. A linked session's state change or evidence event publishes `plans.changed`; a state change
  also checks for a finished wave and sends one notification per plan and wave (remembered in the settings key
  `plans.notified.<workspaceId>`). Draft with an agent uses `askOnce` (read-only, every permission refused) in the
  checkout and keeps the first 200,000 characters of the reply.
- **Requests**: `plans.list`, `plans.get`, `plans.forecast` (the view of an unsaved draft), `plans.save`,
  `plans.delete`, `plans.startPreview`, `plans.start`, `plans.link`, `plans.unlink`, `plans.draft`, `plans.markDone`;
  topic `plans.changed`. No new session event types. A view read from or written to the file carries `hash`, the
  SHA-256 of the file's bytes (null for drafts and forecasts); `plans.save` and `plans.markDone` take it back as
  `expectedHash` and fail with the code `conflict` ("This plan changed on disk since you opened it.") when the file on
  disk differs or is gone. Without `expectedHash` they write unchecked (Overwrite).
- **Renderer** (`components/PlanScreen.tsx`, `components/plan/*`, `lib/plan.ts`): the plan being edited is local
  state; waves and problems are computed in the renderer as the user types, and the host's view (states, evidence,
  forecast) is asked for 250 ms after the last edit. While the draft is unsaved it is registered in `lib/unsaved.ts`
  (with the editor's unsaved file); a store guard (`withLeaveGuard` in `lib/store.ts`) holds any state change that
  leaves the Plan page or the workspace until the user picks Save all, Discard or Cancel.
- **Close and quit** (`main/index.ts`, `lib/leave-guard.ts`): `main.unsaved.set` sends main the names of the unsaved
  items on every change; while the list is not empty main holds a destroying window `close` and `before-quit`,
  publishes `unsaved.confirm { action }` and finishes after `main.unsaved.leave { action }`. Hiding to the tray is not
  held. A reload or a crashed renderer clears the list.

## 14. Pull requests (RV-19)

The Pull requests page lists every pull request opened from a session of the workspace. The `pullRequests` settings
key (RV-12) stays the record of which session has which pull request; `pull_request_tracking` (migration 13) adds the
rest. Everything on GitHub is read through the user's own `gh` (or the stored GitHub token, as RV-12 does); nothing
else leaves the machine.

- **Pure rules** (`packages/session-core/src/pull-requests.ts`): `nextStep` (the fifteen rows of the table in
  `docs/FEATURES.md`, first match wins, plus "Session discarded · pull request still open" and "Not checked yet"; a
  failing check already sent for this head waits for the agent's fix instead of being a step), `checkSummary`,
  `reviewWords`, `selectComments` (resolved threads and empty bodies out; the user's own and outdated ones unticked;
  a comment's id is GitHub's id plus a hash of the body, so an edited comment is new), `withSent` and `selectChecks`
  (sent marks only for the same head; checks failing on the base unticked), `addToLedger` and the two prompt builders,
  which quote every comment and log as data.
- **Host** (`apps/desktop/src/host/pull-request-board.ts`, `PullRequestBoard`, with the injected `Runner` and `gh`
  that `PullRequestService` uses):
  - One `gh pr list --state all --author @me --limit 100 --json <fields>` per refresh in the workspace root, matched to
    records by URL; a record not in the list falls back to `gh pr view` (at most 20 per refresh, the rest keep their
    last result as "Not checked yet").
  - Checks come from `statusCheckRollup` (`CheckRun` with `workflowName`, or `StatusContext`), one per workflow and
    name. A failing Actions check is compared with `gh run list --branch <base> --workflow <name> --status completed
    --limit 1`, cached 10 minutes per repository, base and workflow; a status from another service reads "Not
    compared".
  - Review summaries, conversation comments and line comments with `isResolved` and `isOutdated` come from one
    `gh api graphql` call per open pull request.
  - Drift, in the session worktree with Git argument arrays: GitHub's head is fetched (`git fetch origin
    +refs/heads/<branch>:refs/remotes/origin/<branch>`) only when it is not in the object database, then `git rev-list
    --left-right --count HEAD...<head>` gives commits on GitHub the worktree lacks and whether both sides moved;
    unpushed files are the uncommitted changes (tracked and untracked, ignored left out) plus local commits not on
    GitHub. "Behind the base" fetches the base once per refresh in the checkout.
  - A refresh runs once per workspace at a time with a 20 second limit; offline, signed out (exit 4 or HTTP 401) or
    not a GitHub origin keeps the last snapshot and says why. A merged pull request lands its session (CO-05).
  - `bringIn` takes a checkpoint (`refs/ade/pull-requests/<session>/before-bring-in`), refuses when the sides diverged
    or uncommitted changes overlap the incoming files, then `git merge --ff-only`. `sendChecks` refuses a head that is
    no longer GitHub's; `sendComments` keeps only ids still unsent. `merge` passes `--match-head-commit` with the head
    the dialog showed. Each writes a timeline notice or prompt and an audit entry (`session.pull_request.brought_in`,
    `.sent_checks`, `.sent_comments`, `.marked_ready`, `.merged`).
  - `PullRequestService.open` and `pushUpdate` store `pushed_head`; Review's "Send review comments" and "Send failing
    checks" go through the same ledger, so they too send only what is new.
- **Requests**: `pullRequests.board`, `.checksPreview`, `.sendChecks`, `.commentsPreview`, `.sendComments`,
  `.remoteCommits`, `.bringIn`, `.markReady`, `.mergePreview`, `.merge`; topic `pullRequests.changed`. No new session
  event types.
- **Renderer** (`components/PullRequestsScreen.tsx`, `components/pull-requests/*`, `lib/pull-requests.ts`): a small
  Zustand store holds the last board per workspace (the top bar's count reads it); the page refreshes on opening, on
  Check now and every 3 minutes while visible and focused.
- **End-to-end**: when `ADE_FAKE_GH_ENTRY` is set, `host/index.ts` runs that script with Electron's Node in place of
  `gh` (`apps/desktop/e2e/fixtures/fake-gh.mjs`, which keeps its state in a JSON file the test edits).

## 15. Peek (PL-09)

Renderer only: no IPC method, event, migration or host code. Any element that stands for a session carries
`data-peek-session="<id>"` (spread with `peekTarget(id)` from `lib/peek.ts`), and one component,
`components/peek/PeekRoot.tsx`, mounted once in `App.tsx`, owns the window listeners (Ctrl Shift Space and Esc in the
capture phase, `focusin` for the follow rule and the chip, `pointerover` for the chip). The panel reads `sessions`,
`views`, `activity` and `inbox` from the main store and Catch up's items, and writes only through existing methods
(`sessions.answerPermission` inside the shared approval card, `sessions.prompt`, `sessions.queue`, `sessions.cancel`,
`catchUp.seen`); it fetches `sessions.changes` (`turnIndex: null`) on open and after each `turn.ended`. Its own state is
a small Zustand store driven by the pure `peekReducer`; the pinned session is kept per workspace in `localStorage`
(`ade.peek.pinned.<workspaceId>`, read through `parsePinned`). The first peek of a session in an app run calls
`loadSession`. Docking sets `--peek-dock` on the root element; App's content container reads it as a right margin.

## 16. Stale reads (PL-10)

`StaleReadsService` (`host/stale-reads.ts`) keeps no table. The read set is folded from stored `tool.call`,
`tool.update` (whose optional `locations` replace the call's) and `user.message` events by the pure `readSet`
(`session-core/stale-reads.ts`), limited to files tracked at the session's base. Git then gives the checkout's changes
against the base (working tree and commits, whitespace ignored), the session's own change set (base to newest
checkpoint), other sessions' `session.landed` events after this session started, and up to 8 live sessions' change sets
(base to newest checkpoint, cached per checkpoint). `staleReads` combines them; `stale.found` records each new version
once, `stale.seen` the user's answers, and both are projected into one card per turn. It recomputes after `turn.ended`
and after any `session.landed` in the workspace (250 ms to settle), and when the renderer asks (`staleReads.get` with
`refresh`, at most once in 10 s per session); `staleReads.changed` tells the renderer. `ReviewService.staleWarnings`
adds the open lines to the land audit entry. No watcher, no `git fetch`, no model.

## 17. Worktrees (CN-11)

`apps/desktop/src/host/worktrees.ts` (`WorktreesService`) serves the Worktrees page. Rows are the checkout (read-only)
and every session of the workspace whose `worktreePath` exists. Processes and listening ports come from a `SystemProbe`
(`host/system-probe.ts`) chosen by platform and injected: on Windows one `powershell.exe -NoProfile -NonInteractive`
call (`Get-CimInstance Win32_Process ... | ConvertTo-Json -Compress`) and `netstat.exe -ano -p TCP` plus `-p TCPv6`; on
Linux `/proc/<pid>/{stat,cmdline,exe,cwd,status}` read directly and `ss -ltnpH`; elsewhere a probe that answers "Not
available". End-to-end runs use `FileProbe` (`ADE_FAKE_PROBE`, only with the fake agent). The pure part
(`packages/session-core/src/worktrees.ts`) parses those outputs, attributes each process to a worktree (descends from a
process ADE started for the session: the agent, its `terminal/create` commands and the session's terminals; else names
the folder in its executable or command line; else, on Linux, has its working folder inside it), computes the loss
verdict from `git status --porcelain -z`, `git rev-list --count HEAD --not --exclude=<branch> --branches --remotes`,
`session.landed` events and the pull request records, and counts the wrong-server calls from `command.started` and
`tool.call` (execute) events. Sizes are measured on demand, one at a time, cancellable, yielding every 500 entries:
symbolic links and junctions are not followed, `.git` is skipped, a file with more than one hard link counts once per
measurement (device and file id), and the folders `git ls-files --others --ignored --exclude-standard --directory`
prints are what can be rebuilt. Results are kept in the settings key `worktrees.sizes.<workspaceId>`; the slim mark is
`worktrees.slimmed.<sessionId>`, which `SessionService.sendNext` reads before a queued prompt to run the setup again
(files already copied in are left alone). Command lines are redacted (`redactSecrets`), cut at 300 characters and never
stored. No migration and no session event types: slim and remove write `notice` events and audit entries
(`worktree.slim`, `worktree.remove`, `worktree.removeLeftover`, `worktree.prune`, `process.stop`). Requests:
`worktrees.view`, `worktrees.live` (the 5 s poll), `worktrees.attention` (the top bar's dot, reusing a probe up to a
minute old), `worktrees.measure`, `worktrees.cancelMeasure`, `worktrees.slimPreview`, `worktrees.slim`,
`worktrees.remove`, `worktrees.stopProcess`, `worktrees.removeLeftover`, `worktrees.prune`, `worktrees.settings.get`,
`worktrees.settings.set`; topic `worktrees.changed`.

**Warm worktrees (CN-14).** `apps/desktop/src/host/warm-worktrees.ts` (`WarmWorktrees`) keeps up to three spare
worktrees per workspace in `<userData>/worktrees/.warm/<workspace6>-<id8>`: detached at the checkout's HEAD, with the
CN-02 setup commands run (in the bubblewrap sandbox when new sessions use it by default) and the copy list left out.
Settings keys: `warm.count.<workspaceId>` (0 to 3, `WarmCount`), `warm.spares.<workspaceId>` (`WarmRecord[]`: id,
path, commit, size, and the setup inputs) and `warm.failed.<workspaceId>` (the fingerprint whose setup failed, not
tried again until it changes). The inputs are the blob ids of `.ade/workspace.yaml`, lockfiles and package manifests
from `git ls-tree -r -z --full-tree <commit>` plus the setup commands (`setupInputs`, `inputsChange` and
`refillDecision` in `packages/session-core/src/warm.ts`). A pass runs every 30 s, on a setting, on every
`session.changed` and when main reports the power source (`{ type: 'battery', onBattery }`, `BatteryMessage`, sent on
every host start and change); it makes spares only while no session is Starting or Working and not on battery, and
rebuilds one spare per pass whose inputs differ from HEAD's. A session that becomes busy, or going on battery, aborts the
spare being made. `SessionService.boot` asks `claimForSession` on a first start (not a retry, not WSL, not remote):
`git worktree move` to the session's path, then `git checkout -b <branch> <base>`; `runSetup` copies the copy list and
skips the commands when the inputs at the base equal the spare's, and a `notice` says which. Baseline, Find the turn,
Integrate and Landings call `borrow(workspaceId, commit, path)` (detached checkout) before their own
`git worktree add`. Requests: `worktrees.warm.set`, `worktrees.warm.remove`; `worktrees.view` carries `warm`
(`WarmView`). Audit: `worktrees.warm.set`, `worktrees.warm.remove`, `worktrees.warm.claimed`. At start-up folders in
`.warm` that no record names are deleted and Git forgets them. No migration and no new session event type.
## 18. Find the turn (RV-21)

`apps/desktop/src/host/turn-search.ts` (`TurnSearchService`) runs one check on a session's turn checkpoints. Points
come from the `turns` table: the base commit, then per turn with an end checkpoint "Your edit before turn N" (when the
start checkpoint's tree differs from the point before) and "After turn N"; points with the same tree as the one before
are merged (`turnPoints` in `packages/session-core/src/turn-search.ts`; trees are read once with
`git cat-file --batch-check`). The newest point uses the session's own last run of the check when it started after the
newest checkpoint and a snapshot of the worktree (objects only, no ref or index) has the same tree; otherwise it is
probed. Then `nextTurnProbe` picks the median of the widest open range among the failures not placed yet (ties go to
the earlier point), so one run serves every failure. Failures are the newest run's SM-18 problems keyed by
fingerprint (never the line), at most 20, or the exit code when nothing is recognised. Each probe checks the point
out in one detached worktree per workspace under `<userData>/turn-search-tmp/<id>` (`git checkout --detach --force`
and `git clean -fd`, so installed packages stay), runs the CN-02 copy list and setup on the search's first probe and
again when the files changed since the previous probe include a dependency manifest or lock file (RV-18's lists),
runs the check with the session's sandbox wrapper and the 15 minute limit, and records a `turnsearch.probed` event.
Setup failures, a missing command or folder and timeouts are "could not run"; the search treats that point as
unknown. A finished search records `turnsearch.finished` with its placements and the newest commit (`headCommit`); a
newer checkpoint makes it stale. Probes are reused by commit and command key (Baseline's key) across searches and
sessions; the base point reuses Baseline's `baseline.checked`. One search per workspace at a time (a queue). The copy
is kept for 30 minutes after its last use, removed at once after a cancel or a failure, removed by `dispose` and
cleared by `recover`. The session's worktree, branch and checkpoint refs are only read. Settings key
`turnSearch.<workspaceId>` ("Run each point twice"). Requests: `turnSearch.get`, `turnSearch.estimate`,
`turnSearch.start`, `turnSearch.cancel`, `turnSearch.card`, `turnSearch.prompt`, `turnSearch.settings.get`,
`turnSearch.settings.set`; topic `turnSearch.changed`. Renderer: `components/ReviewTurnSearch.tsx` under each failed
check in `ChecksPanel`, `lib/turn-search.ts` and `lib/turn-search-model.ts`.

## 19. Live steps (WA-14)

`packages/session-core/src/steps.ts` folds session events into steps, purely: `emptySteps`, `applyStep`,
`applyStepAll` (one copy-on-write draft per batch: arrays, maps and each step are copied the first time the batch
changes them, so unchanged steps keep their identity and a batch of chunks for an open step returns the same fold),
`stepsFrom`, `currentStep`, `previousStep`, `openTurn` and `stepLine`. Rules: `turn.started` opens a turn and
`turn.ended` closes it and its open steps (`done` for `end_turn`, otherwise `cut-off`); `session.state_changed` to
`interrupted` does the same. A chunk opens a `thinking` or `writing` step for its stream (the main agent, or the
sub-agent named by `parentToolCallId`) unless that stream's open text step has the same message id; the stored
message closes it, and a stored message with no open step (a reopened session) is one closed step from its
`startedAt`, or from `ts` with `startKnown: false`. `tool.call` opens a step of its kind (`execute` is a command,
`think` thinking, `switch_mode` and `other` a tool, a call with `subagent` a sub-agent); a call already completed or
failed opens and closes at once; `tool.update` refreshes the title and target and closes it. `command.started`
joins the open tool step that lists its terminal, or else the newest open command step without one (the fake agent
calls `terminal/create` before reporting the terminal); otherwise it is its own step, closed by `command.exited`,
which also sets the result. `permission.requested` makes the matching tool step wait, or opens an `approval` step;
`permission.decided` adds the wait to `waitedMs`. Main-agent steps are numbered from 1 per turn; sub-agent steps
have `n = 0` and count on their launch step (`childSteps`). Events outside a turn are not steps. The newest 3,000
steps are kept (`MAX_STEPS`); older turns keep their `StepTurn` and `cut`. `itemKey` uses the key builders now
exported from `projection.ts` (`textItemKey`, `toolItemKey`, `commandItemKey`, `permissionItemKey`, `turnItemKey`).

Stored events: `agent.message` and `agent.thought` have an optional `startedAt`, the time the coalescer
(`ChunkCoalescer.push(..., at)`) saw the first chunk; the session service passes the arrival time and writes it on
flush. Nothing else is stored and there is no migration.

Live usage: `AgentSession.onUsage` reports go on the host bus as `context.usage` with `used`, `size` (both or neither)
and `costUsd`, also when only a cost was sent; `ContextWatch` ignores reports without a window. `host/index.ts`
publishes them to the renderer as the `session.usage` topic (`SessionUsage` in `contracts/src/events.ts`) through
`UsageThrottle` (`host/usage-throttle.ts`): at most one per second per session, trailing value wins.

Renderer: `lib/store.ts` keeps `steps` (folded with `applyStepAll` beside `applyActivityAll` in `flushEvents`, and
from `stepsFrom` in `loadSession`) and `liveUsage` (`onUsage`, subscribed in `App.tsx`). `lib/steps.ts` has the
words, `tailLines`, `tailSource`, the filters, `replayReducer`, `diffStat` (memoised, `matchLines` up to 2,000 lines
per side), `useSecond` (one shared one-second ticker for every clock) and `useStepsUi` (pane open, the timeline's
follow state and follow requests, Hide output). `NowStrip` subscribes with selectors that return the current step
object (stable while it does not change); its tail samples the store every 250 ms. `StepsPane` is virtualised
(`@tanstack/react-virtual`, 40 px turn rows, 28 px step rows, memoised rows). Only the selected session's strip is
mounted; every other loaded session costs the fold alone. Measured (`steps-lib.test.ts`, `ADE_BENCH=1`): 8 sessions
at 20 merged events a second for 60 s fold within the 150 ms budget.

## 20. Fleet board (WA-15)

Renderer only; no host code, no event, topic, request or table. The board reads `sessions`, `activity`, `views` and
`inbox` from the store like the rest of Observe.

- **Data.** `Activity` (`packages/session-core/src/observe.ts`) gains `marks`: one entry per tool call, command,
  failure, approval asked, turn end and loop warning, appended where the feed is written, capped at `MAX_MARKS`
  (600). `MAX_SEGMENTS` is 1,500, enough for an hour of a busy agent. Both stay in memory.
- **Fold.** `packages/session-core/src/fleet.ts` is pure. `laneSessions` picks the lanes (live, or heard from inside
  the window; at most 24, live first). `buildLane` gives one `Lane`: the status line in parts (`doing`, `when`),
  turn, plan and context words, the group (`waiting`, `attention` with a reason, `working`, `queued`, `done`), the
  parts and marks in the window and the times of the tool calls and commands. It reuses `quietFor` (WA-09),
  `loopTitle` (WA-10), the context fold (WA-13) and the quota view (SR-11); the GN-03 reasoning line is passed in.
  `laneParts` clips segments to the window, leaves idle and stopped time blank, packs runs of parts shorter than
  half a slot (`window / 120`) into slots drawn as their main phase, and then absorbs the shortest part into its
  longer touching neighbour (a min-heap) until at most 120 remain. `sortLanes` orders by group, then by wait
  (longest first) or by recency in 10 s steps, stably. `fleetSummary` and `sharedFiles` (paths made relative to each
  session's worktree, active sessions only) complete it.
- **Board.** `components/observe/FleetBoard.tsx` rebuilds every lane on a 1 s tick (`useTick`) and at once when a
  short signature string changes (each session's state, phase, "now" line, loop flag, pending request count, usage
  limit flag and mark count), so streamed chunks re-render nothing. A lane may change group at most once every 2 s
  (`holdGroups`), and sorting starts from the order on screen so busy lanes keep their places. The summary changes at
  most every 5 s; shared files are recomputed on a 5 s tick. Lanes are rows of a `@tanstack/react-virtual` list keyed
  by session id; a row glides to a new place with a CSS transform transition (200 ms).
- **Lane.** `components/observe/Lane.tsx` is memoised (`sameLane`). The track is a canvas redrawn when the lane
  changes, with the device pixel ratio, `PHASE_STYLE` colours and a striped pattern for waiting; marks are buttons on
  its top edge; the track itself is one keyboard stop whose arrow keys walk parts and marks (`trackStops`) and show
  a tooltip in a portal. Answer and Peek call the PL-09 peek controller (`peek({ type: 'open' })`); Open selects the
  session and switches to Sessions. The label shows the PL-11 mark (`SessionMarkOf`).
- **Kept per workspace.** `ade.observe.window.<workspaceId>` and `ade.observe.table.<workspaceId>` in renderer
  storage through `observeStorage` (`lib/fleet.ts`), as OB-T00 does for the Observe view.

## 21. Activity stream (WA-16)

One merged list of what every agent of a workspace did, built from the same ACP-derived events as the timeline,
with no model call and no agent-specific code.

- **Contract** (`packages/contracts/src/observe.ts`): `StreamEntry` (`sessionId`, `seq`, `at`, `kind`, `text` up to
  300 characters, `path`, `failed`, `needsYou`, `itemKey`), `StreamKind` and `STREAM_LIMITS` (backfill 400, 200 per
  session, 2,000 kept, 24 sessions, 1,500 events per session).
- **Fold** (`packages/session-core/src/stream.ts`, pure): `streamStep(fold, event)` mutates a small per-session fold
  (open tool calls with title, kind, path and sub-agent words; command text by terminal id; requests and their
  options; turn numbers; last plan counts; loops already said) and returns zero, one or two lines. Events with
  `parentToolCallId` and transient events give none. Non-execute tool calls give their line when they complete or
  fail; an execute call says "Started {title}" at once, and a command (`terminal/create`) started while it is open
  joins it, so the command's exit line ends it. `collapse(entries)` groups reads, searches and edits of one session
  within 10 s into one row at the first line's place (other sessions' lines in between do not break a group);
  `matches(entry, filter)` applies the chip, sessions, text and the reads switch; `compareEntries` orders by `at`,
  session id, then `seq`. `itemKey` uses the formats of `applyEvent` (`tool:`, `cmd:`, `perm:`, `turn:`, `user:`,
  `agent-message:`, `notice:`, `loop:`, `stale:`, `fence:`, `context-warned:`, `compacted:`, `quota:`), guarded by a
  test that every key exists in `projectSession(events).items`.
- **Backfill** (`host/observe-stream.ts`, RPC `observe.recent { workspaceId } -> { entries }`, zod-validated):
  `events.latestSessions(workspaceId, 24)` picks the sessions by the time of their newest event (one subquery per
  session on the `(session_id, seq)` key), `events.tail(sessionId, 1500)` reads each one's newest events, each is
  folded from an empty fold, the newest 200 lines per session are kept, merged and the newest 400 returned. Measured
  at about 85 ms for 24 sessions of 5,000 events once warm (150 to 170 ms on the first call), mostly reading.
- **Renderer** (`lib/stream.ts`, its own zustand store, not `lib/store.ts`): `App.tsx` adds
  `host.on('session.event', streamIntake)`; transient events return after one set lookup; lines go to a buffer
  committed every 250 ms in one `set`, sorted only when one is out of order, capped at 2,000. `loadStream` (on each
  opening of the column and on a workspace switch, which also clears) replaces what is held with the backfill plus
  live lines newer than each session's newest backfilled `seq`; later live lines at or below it are dropped as
  duplicates; sessions the backfill does not name drop out. The live fold runs from app start and is never reset
  (it is keyed by session). The column filters to the open workspace's sessions, then by the filter, then
  collapses, in `useMemo`; while paused it keeps the lines it held. Choosing a line selects the session, loads it,
  switches to Sessions and sets `timelineFocus` to the line's `itemKey` (none: the session opens at its end). Each
  line shows the session's PL-11 mark (`SessionMarkOf`) and name.

## 22. Repeated changes (RV-23)

Computed on demand, like Sensitive changes, and never stored. `apps/desktop/src/host/repeats.ts` (`RepeatsService`)
takes the all-turns range from `ReviewService.allTurnsRange` (base to a fresh snapshot), reads `git diff -U0 -M`
(large files left out by pathspec, the patch cut at 4 MB) and hands it to the pure
`packages/session-core/src/repeats.ts`, which parses hunks, tokenises both sides, shapes each hunk with a bounded
token diff (400 tokens a side, D at most 64) and groups equal shapes; moved blocks are paired first. The analysis is
cached per base commit and snapshot tree id. Review state is applied per request from `repeats.reviewed` events and
the RV-15 marks: `repeats.mark` records the event and marks the files every hunk of which is a reviewed place through
`ReviewService.markReviewedNow` (their fingerprints at the analysed snapshot), and Unmark removes only the file marks
groups made. `repeats.leftBehind` runs `git grep -n -z -w -F -I` on the snapshot for the old name of a one-word rename
(5 s, 50 places) and re-checks each hit with a Unicode word boundary. Requests: `repeats.get`, `repeats.leftBehind`,
`repeats.mark`; no topic (the renderer refetches with the changes list). Measured on Windows 11: 4 000 hunks of
typical edits in about 100 ms, a 4 MB patch of rewritten hunks in about 220 ms.

## 23. Drift (PL-12)

`DriftService` (`host/drift.ts`) keeps no table and adds no migration. Candidates are the workspace's working (also
waiting) and ready sessions with a worktree, not in the checkout, with at least one checkpoint: at most 8, most
recently active first, each compared at its newest checkpoint. Per session it reads `git diff -U0 -M <base>
<checkpoint>` and `git diff --raw` (blob sizes leave out files over 400 KB), parses them with the pure
`session-core/drift.ts` (significant added lines in two normalised forms, declarations by text patterns, removed
declarations) and runs one `git grep -n -z -F -I -f - <base>` with up to 200 patterns on stdin (5 s timeout) to learn
what the base already declares and which base files hold an added block's two most distinctive lines; those files are
read and compared run by run. The result per session is cached in memory by session, base, checkpoint and the leave-out
list (16 entries, least recently used first), so a pass over unchanged sessions runs no Git at all. Runs are found by
indexing one side's lines and extending maximal matches, linear apart from lines that occur more than 20 times, which
never start a run; 8 sessions with 2 000 added lines each take about 40 ms in the unit test on Windows. Same request
uses the first stored `user.message` and `workItemRef`; sessions sharing a PL-03 `compareGroup`, a CO-15 bulk run
(settings `bulk.runs`) or a workflow run (`workflow_runs.state_json`) are excluded. A pass is scheduled 5 s after the
last `turn.ended` of the workspace, never sooner than 30 s after the previous pass and never while one runs (the timer
waits for it); `drift.get` with `refresh` (Integrate opening, window focus, the header chip) keeps the same 30 s limit and
otherwise returns the last result. The first time a finding names a session, one `drift.found` (turn id, finding ids,
one summary) is recorded on it; the projection folds them into one card per turn and the stream shows one line.
Intended records `drift.seen` with the finding's text hash; the view applies states on every read (Intended while the
hash matches, Changed since after it changes). `drift.changed` tells the renderer. Paths can be left out per workspace
with the settings key `drift.<workspaceId>` (`{ leaveOut: string[] }`, folders end with `/`). No model, no network, no
agent-specific code; Tell the agent only returns a draft.

## 24. Landings (RV-22)

`apps/desktop/src/host/landings.ts` (`LandingsService`) serves the Landings page. `ReviewService.land()` records each
`apply` landing through `host/landing-record.ts`: the before and after blob of every landed file in the checkout
(stored with `hash-object -w`), `refs/ade/landings/<id>/{to,from,blobs}`, the checkout's HEAD and branch and per-file
line counts, all in the `session.land.apply` audit row; `commit` landings get `to` and `from` refs too. The pure fold
(`packages/session-core/src/landings.ts`: `foldLandings`, `fileState`, `landingSentence`, `attributeCheckout`,
`tryVerdict`, `culpritVerdict`) turns audit rows and Git's answers into the view; `AuditRepo.byActionPrefix` reads only
`session.land.*` and `landing.*` rows. Git helpers in `packages/git/src/repo.ts`: `statusPaths`, `workingBlobs`,
`blobsAt`, `keepBlobs`, `writeBlob`, `mergeInto`, `operationInProgress`. Take back and Land again write blobs or merge
with `git merge-file`, never touching the index, after a snapshot under `refs/ade/landings/<id>/before-take-back`. Try
without runs checks in a temporary detached worktree under `<userData>/landings-tmp` (removed after every run and at
start-up), comparing failures with `baselineProblems`. No migration and no session events: actions are audit rows
(`landing.taken-back`, `landing.landed-again`, `landing.committed`, `landing.settled`, `landing.expired`). Requests:
`landings.view`, `landings.patch`, `landings.takeBackPreview`, `landings.takeBack`, `landings.landAgain`,
`landings.tryWithout`, `landings.findCulprit`, `landings.cancel`, `landings.settings.get`, `landings.settings.set`; topic
`landings.changed` (with the run while one moves on).

## 25. Bench (HI-16)

`apps/desktop/src/host/bench.ts` (`BenchService`) replays landed sessions. Runs are rows of a new `bench_runs` table
(`id`, `workspace_id`, `status`, `run_json`, timestamps; the run, its tasks, configurations, options and attempts with
their scores are one zod-checked JSON value) and every attempt is an ordinary session with the new
`sessions.bench_run_id` column (`Session.benchRunId`, like `compareGroup`). A task is a landed session from the RV-22
fold (`foldLandings`): its `baseCommit`, its first `user.message` (standing notes stripped) and its later prompts, and
the patch between `refs/ade/landings/<id>/from` and `/to`. A task cannot be chosen, with the reason, when it was deleted,
ran in place, is a legacy landing without refs, has no base or prompt, or its base is unreachable
(`git cat-file --batch-check`). Attempts start through `SessionService.create(input, { benchRunId, isolatedRepo })`, the
same path and PL-02 queue as a single start. Worktree attempts get a normal session worktree at the base. An Isolated
copy is made with `git --work-tree <tmp> checkout <base> -- .` under a temporary `GIT_INDEX_FILE` (the user's index is
never touched), then `git init -b ade-bench`, `add -A` and one commit in the copy, which sits under the app's data
folder; the session works in the copy directly (its `.git` is a folder, so boot creates no worktree). Models and modes
come from what each agent advertised when it last started (`SessionService.onAgentStarted`, settings key
`bench.advertised`). Requests no rule or profile answers go to Needs you with `bench: true`, or are refused
(`benchRefuses`: the first reject option, else cancel). Follow-ups are sent in order after each `turn.ended`. A timer per
attempt and the reported-cost total stop it; `quota.reached` reads "Stopped: usage limit".

When an attempt ends its final checkpoint is kept as `refs/ade/bench/<runId>/<attemptId>` (an isolated copy's result
and base are fetched in). Scoring is the pure `packages/session-core/src/bench.ts` over Git's answers: closeness
(`parseBenchPatch`, files in both and added lines matched ignoring whitespace), held-out files (test files the landed
patch added or changed) and their clash with the attempt's own edits, files outside the landed paths (`fence.ts` case
rules), steering (`sessionFacts`), refused count, usage, receipts, sensitive findings, and in Worktree mode
`laterHistoryHits` over the attempt's commands and reads (later commit hashes, session branches, `refs/ade/`,
`git log --all`). Checks run with `host/checks.ts` in a temporary detached worktree under `<userData>/bench-tmp`; the
held-out files are copied from the landing's `to` ref and the test checks run again there. The temporary folder is
removed after each attempt and at start-up. When a run ends its attempts are discarded through `ReviewService.discard`
unless Keep worktrees is ticked. Land, commit for landing, Pull request and Integrate refuse bench sessions with
`BENCH_NO_LAND`; Scorecard and Catch up add `bench_run_id IS NULL`; the Fleet board and the sessions list's groups leave
them out. On start-up running runs become Interrupted; Run again resumes their unfinished attempts. Requests:
`bench.choices`, `bench.list`, `bench.start`, `bench.runAgain`, `bench.stop`, `bench.delete`, `bench.compare`,
`bench.fork`; topic `bench.changed`. No model call and no agent-specific code.
## 26. Ask aside (SR-12)

A side question to a session's own agent that never reaches its running conversation. `AsideService`
(`host/aside-service.ts`) takes a snapshot of the session's worktree (`snapshot` from `@ade/git`: uncommitted and
untracked files, not ignored ones; an ended session, or one without a worktree, uses its last checkpoint), adds a
detached worktree of it under `<userData>/aside-tmp` (outside every repository), wraps the agent in the host sandbox
when the session is contained (`SandboxProvider.wrapperFor`), and runs `askStream` (`host/one-shot.ts`): the agent's
unmodified adapter started with the read-only profile, one prompt, every permission request refused and counted, and
the process tree closed at the end, on Cancel, on Delete and after 10 minutes. The worktree is removed afterwards;
asides still running when ADE quit are closed as `aside.failed` (`closed`) at the next start.

Context. When the session's live agent advertised `agentCapabilities.sessionCapabilities.fork` (ACP's unstable
`session/fork`, typed from `@agentclientprotocol/sdk/unstable`) and no prompt is in flight, a second agent process
starts with `StartOptions.forkSessionId` and sends `session/fork { sessionId, cwd: <temp worktree> }` instead of
`session/new`, so the session's own process is never asked anything. Otherwise ADE sends the brief from
`packages/session-core/src/aside.ts` (`asideBriefInput`, `buildAsideBrief`): the first prompt, later prompts, the
plan, the last 30 steps in words (`stepsFrom`, `stepLine`), the changed files against the base with line counts, the
current step and the last message, user and agent text quoted line by line, lists shrinking and then a hard cut to
24 KB. `asidePrompt` puts the question last, as written.

Events and topics. `aside.asked` (question, mode, the brief verbatim, where the session stood from the step fold,
the sandbox state), `aside.answered` (text, duration, token counts, cost, refusals), `aside.failed`, `aside.pinned`
and `aside.deleted`. The answer streams live on the `aside.chunk` topic and is stored once at the end. The
projection, steps, receipts, loop watch, lessons and Catch up ignore `aside.*`; the Activity stream gives one "Asked
aside" line (kind `message`); `usageTurns` counts `aside.answered` as aside use (`UsageTotals.asides`). Limits: 2
running per session, 4 in all, no concurrency slot. Requests: `aside.ask`, `aside.list`, `aside.cancel`,
`aside.delete`, `aside.pin`. Renderer: `lib/aside.ts` folds the events with `asideFold`; `AsideButton.tsx`,
`AsidePane.tsx` (ask box, pane, header toggle) and the Peek entry.
## 27. Acceptance evidence (RV-24)

`AcceptanceService` (`apps/desktop/src/host/acceptance.ts`) keeps no table and adds no migration: criteria, evidence
and ticks are the session events `acceptance.set { criteria, source }`, `acceptance.evidence { turnId, turnIndex,
found, entries }` and `acceptance.checked { number, on, note }` (contracts in `packages/contracts/src/acceptance.ts`).
On a session's first `user.message` it looks up the work item (`WorkItemService.get`: `gh issue view <n> --repo <r>
--json number,title,body,state,url` for GitHub, else the user's own items; 8 s limit) and parses its "Acceptance
criteria" section with `acceptanceOf` (CO-15), falling back to the same section of the first prompt, which also covers
a Plan task brief. It folds every session event through RV-16's `applyEvidence`; at `turn.ended` it parses the last
`ade-evidence` block of the closing statement and records `acceptance.evidence`, or `found: false` when the turn was
started by a message naming the block (Ask for proof). `acceptance.get` folds the stored events with the pure
`packages/session-core/src/acceptance.ts` and checks each citation against `ReviewService.allTurnsRange` (base to a fresh
snapshot; for an ended session the newest end checkpoint, read in the repository): test files and names with `fileAt`,
code ranges with RV-17's `toLines` and `matchLines` against the base version (CRLF normalised). A test is Shown when the
last run that covers it (an agent command, or an ADE run from `run.finished` and the run history, matched by file name or
a whole-suite test command) passed after the last change to the files it covers: the test file and every non-test file
the session changed (ADE cannot tell which code a test exercises). The last change per path is the latest reported edit,
or, for files Git shows a turn changed without one, that turn's end (`changedFiles` cached per checkpoint pair). Run
cited tests picks a run configuration whose command is a test command (checks first, the deepest folder holding the test
file), narrows it with `filteredCommand` (Vitest and Jest `-t`, Node `--test-name-pattern`, pytest `-k`) or runs it whole
and says so, through `ChecksService.runConfig` (the run history, the sandbox, `run.finished`). `ReviewService.land` and
the in-place keep add `acceptance` lines to the land audit row; `PullRequestBoard.mergePreview` lists them and `merge`
records them. Requests: `acceptance.get`, `acceptance.set`, `acceptance.check`, `acceptance.runCited`; no topic: the
projection moves `acceptanceSeq` on events that can change the view and the renderer refetches (debounced 250 ms). The
timeline, steps, catch-up and the activity stream ignore the three events. No model, no network beyond the user's own
`gh`, no agent-specific code; Ask for proof and Tell the agent only fill the message box.

## 28. Territory (PL-15)

`TerritoryService` (`apps/desktop/src/host/territory.ts`) serves the Territory page; no table, no migration, no session
events. The map is the checkout's HEAD: one `git ls-tree -r -l -z` (`treeSizes` in `packages/git`), cached per root and
commit, at most 200,000 files. Owners come from three `OwnerSource`s, each asked on its own: `SessionSource` (live,
non-bench sessions: `changedFiles` from base to the newest checkpoint, cached per checkpoint, plus PL-04's
`SessionService.touchedFiles`; the PL-10 read set from `StaleReadsService.reads`; the CN-10 fence from
`FenceService.globsOf`), `PlanSource` (`PlanService.pendingTasks`: Ready or Blocked tasks with paths) and `LandingSource`
(`LandingsService.view`: uncommitted landings, files As landed or Changed since). The pure
`packages/session-core/src/territory.ts` folds them: `buildFolders` gives one entry per folder (tracked bytes and files,
own bytes and files, claims on the subtree and on the folder's own files; new paths count on their deepest existing
folder, patterns use their literal prefix to skip files that cannot match, case ignored on Windows), `contestOf` and
`contestLabel` say which cells two owners change, fence or plan, and `forecast` lists what a pattern meets (CN-10's
`inFence` and `fencesOverlap`). Request `territory.view`; topic `territory.changed`, 300 ms after the last `turn.ended`,
`session.state_changed`, `fence.set`, `fence.restored`, `session.landed` or `checkpoint.created`, or a
`session.changed`, `plans.changed` or `landings.changed` without a run. `CreateSessionInput.fence` lets "Start session
here" fence a new session: `sessions.create` calls `FenceService.set` right after `SessionService.create`. Renderer:
`components/TerritoryScreen.tsx`, `components/territory/*` (`TreemapView` as an ARIA tree grid, `TerritoryTable`,
`CellPanel`, `ForecastBox`), `lib/territory.ts` (the view store, `cellsAt` for both map and table, words, intensity,
pattern parsing) and `lib/treemap.ts` (the squarified layout, linear in the number of cells). The forecast runs in the
renderer on the view as the user types.

## 29. Untested changes (RV-25)

`CoverageService` (`apps/desktop/src/host/coverage.ts`) keeps no table and adds no migration. `coverage.run { mode }`
queues a job (one per workspace at a time); the job takes a snapshot of the session (`ReviewService.allTurnsRange`),
adds a detached worktree of it under `<userData>/coverage-tmp`, runs the workspace setup (CN-02) with the session's
sandbox wrapper, for `old-tests` removes the test files the session added and writes the base version of those it
changed, deletes every candidate report path, runs the run configuration (`runArgv`, argument array, 15 min), reads the
report, and records `coverage.measured` (contracts in `packages/contracts/src/coverage.ts`); the worktree is removed in
every case and left-overs are deleted at start-up. Which configuration and report: `.ade/workspace.yaml`'s `coverage`
map (configuration name to `{ report, format }`), else a guessed test configuration with `COVERAGE_REPORT_PATHS`. The pure
`packages/session-core/src/coverage.ts` holds one `ReportParser` per format (lcov, Istanbul JSON, Cobertura XML, Go
coverprofile), `mapReportPath` (absolute under the copy, relative from the configuration's folder or a Cobertura source,
else a unique trailing-segment match), `addedLines` (RV-23's `parseHunks` over `git diff -U0 -M`), `measure`,
`turnSplit` (over RV-17's `traceMany` at the measured snapshot) and `onlyNewTests`; `coverage-view.ts` folds the events
into `CoverageView` (newest of each mode, Out of date by tree) and holds every sentence, the Ask for tests text, the land
sentence and the RV-24 note. `coverage.get` / `coverage.prompt` / `coverage.cancel` complete the IPC; `coverage.changed`
tells Review to reload. `ReviewService` adds the sentence to the land audit entry as `untested`; the renderer adds it to
the confirmation. The session's worktree is never touched.

## 30. Remote workspaces over SSH (HI-17)

**Package.** `packages/remote` (depends only on `@ade/contracts`) holds the pure parts and the connection: `quote.ts` (POSIX
`shQuote`/`shJoin`), `ssh.ts` (`parseDestination`, `formatDestination`, `sshArgs`, `bootstrapLine`, `terminalCommand`,
`findSsh`), `ssh-config.ts` (`Host` entries), `rpc.ts` (NDJSON framing), `reconnect.ts` (the connection state machine,
pure, exhaustively tested), `paths.ts` (stand-in paths), `remote-target.ts` (`RemoteTarget`, `RemoteProcess`,
`sshTransport`, `localNodeTransport`), `askpass.ts` (prompt parsing, the askpass protocol, runtime folder and
connection sharing paths, pure), `askpass-server.ts` (`AskpassServer`) and `registry.ts`;
`helper/ade-remote-helper.cjs` is the helper itself and `askpass/ade-askpass.cjs` the askpass program.

**Stand-in paths.** A remote path `host:/home/me/app` is known to the rest of ADE as
`<userData>/remote-hosts/<host, ~xx-encoded>/home/me/app`, an absolute local-looking path. Everything that keys on
paths (database rows, IPC schemas, the renderer, Git command arguments) keeps working; the places that touch the
disk ask `remoteFor(path)` and, for a registered host, go to the remote target instead: the Git runner
(`packages/git/src/runner.ts`), Git's file operations (`packages/git/src/fs.ts`), ACP file requests and terminals in
`packages/acp-client`, the host's file service, workspace config and run configuration detection. The pty process
parses the stand-in itself (`parseVirtual`), so it needs no registry.

**Connection.** One `ssh -T [-o BatchMode=yes] -o ConnectTimeout=15 -o ServerAliveInterval=15 -o ServerAliveCountMax=3
[connection sharing] -- <host> exec /bin/sh -c '<read one line and eval it>'` per host. Automatic attempts (`want`,
`timer`) run with `BatchMode=yes`; attempts the user starts (`connect`, `reconnect`, `RemoteTarget.retry`) run without
it and with the askpass variables (below). The first line ADE writes finds Node.js (PATH, then
nvm, volta, Homebrew and /usr/local), prints `{"t":"no-node"}` without one, or starts a tiny loader that reports the
cached helper; ADE uploads the helper source once per version (`~/.ade-remote/<sha256 prefix>/helper.cjs`). The helper
answers requests `{id, m, p}` with `{id, ok|err}` and streams process output as events: `hello`, `which`, `exec`,
`spawn`/`write`/`end`/`kill`, and `fs.*`. Spawned processes are detached into their own process group; `kill` ends the
group (SIGTERM, SIGKILL after 1.5 s), and the helper ends every process when its stdin closes, so closing the
connection ends the whole remote tree. Programs are looked up and started with the PATH of the user's own shell: the
helper asks it once per connection (`$SHELL -ilc`, no terminal, 5 s at most, then `-lc`), and adds its own PATH and the
folders CLIs are usually installed in (npm prefixes, nvm, bun, pnpm, volta, Homebrew). A drop rejects pending calls, ends every remote process with a line saying so,
and the state machine reconnects with exponential back-off; host key, authentication, missing Node.js and unknown
host failures stop with an action instead (`classifySshFailure`).

**CLIs there.** `host/remote-agents.ts` (`RemoteAgents`) looks for each CLI by its own name. For Claude Code and Codex
it uploads ADE's ACP adapter once per version to `~/.ade-remote/adapters/<name>-<sha256 prefix>.mjs` and `SshWrapper`
runs it with the remote `node`, with the CLI's path in `CLAUDE_CODE_EXECUTABLE` or `CODEX_PATH`. codex-acp ships as one
file; the build makes one of claude-agent-acp (`out/remote`, `electron.vite.config.ts`). `agents.status` with a remote
`workspaceId` answers for that machine; the renderer reads it through `useAgentsHere`.

**Reconnect state machine.** `connectionStep(state, event, options)` is pure. States: `idle`, `connecting{attempt}`,
`connected`, `waiting{attempt, delayMs, reason, wasConnected}`, `failed{reason, action}` and `disconnected` (by the
user). Events: `want` (something needs the connection), `opened`, `failed{fatal}`, `dropped`, `timer`, `connect` (the
Connect and Try again buttons), `reconnect` (Reconnect now), `disconnect`, `settings` and `close` (ADE shutting down).
Effects: `start`, `schedule{delayMs}`, `cancel-timer` and `stop{why: close | disconnect | reconnect}`.
`backoffMs(attempt, maxMs, rand)` is 1 s doubling per attempt, capped at `maxMs`, moved up to 10% either way by the
injected `rand` (0.5 means none; the target passes `Math.random`), never under 1 s or over the cap; there is no
attempt limit, so retries go on at the cap. Options come from the settings `remote.maxBackoffSeconds` (5 to 3600,
default 300) and `remote.autoReconnect` (default true), read at every step; with retrying off a non-fatal failure or
drop goes to `failed{action: retry}`. `settings` shortens a wait longer than the new cap (or ends it when retrying is
off). `disconnected` ignores `want`, `timer`, `dropped`, `failed` and `settings`; `ready()` and every request reject
with its words (`ENOTCONN`) and a session start refuses before launching anything, until `connect` or `reconnect`.
`reconnect` while connected stops and starts at once; while waiting it skips the wait and keeps the attempt count.
`RemoteTarget.check()` is a round trip that never changes the state: a `hello` request to the helper when connected
(its latency is kept and shown), otherwise the transport's `probe` (`ssh -o BatchMode=yes ... <host> exit 0`, or
`node -e 0` for the local test transport), timed, with failures read by `classifySshFailure`.

**Sign-in (askpass).** OpenSSH asks for a password, passphrase, keyboard-interactive answer or host key decision
through the program in `SSH_ASKPASS` when `SSH_ASKPASS_REQUIRE=force` (OpenSSH 8.4+). `AskpassServer`, one per ADE
launch, created on the first user-started attempt, listens on a random named pipe (`\\.\pipe\ade-askpass-<128-bit
hex>`) on Windows or a socket in the owner-only runtime folder (`$XDG_RUNTIME_DIR/ade-<profile hash>`, else
`<userData>/ssh-runtime`, mode 0700) elsewhere, and writes `ade-askpass.cjs` to
`<userData>/ssh-runtime` (some systems mount `$XDG_RUNTIME_DIR` noexec). Each attempt gets a session:
`ADE_ASKPASS_SOCKET`, `ADE_ASKPASS_TOKEN` (32 random bytes per launch, compared in constant time) and
`ADE_ASKPASS_ID` in that ssh's environment only. Linux: `SSH_ASKPASS` is a 0700 sh script running
`ELECTRON_RUN_AS_NODE=1 <electron> ade-askpass.cjs "$@"`. Windows: `SSH_ASKPASS` is Electron's executable itself
(a `.cmd` would hand a server-chosen prompt to cmd.exe), with `ELECTRON_RUN_AS_NODE=1` and
`NODE_OPTIONS=--require <ade-askpass.cjs>`; the preload points Node's main module back at itself and reads the exact
prompt from its own command line (CIM `Win32_Process.CommandLine`, split by the C runtime rules), as Node has already
turned argv[1] into a path. The program acts only when its mode, token, session id and executable match (an inherited
`NODE_OPTIONS` in another Node program under ssh does nothing). Protocol, one NDJSON line each way:
`{v:1, token, id, prompt, hint}` (hint = `SSH_ASKPASS_PROMPT`), answered `{v:1, answer}` (printed with a newline,
exit 0) or `{v:1, cancel:true}` (exit 1); an answer with a line break or over 4096 characters is refused.
`RemoteTarget` turns each request into a `prompt` event (`parseAskpassPrompt`: password, passphrase, code, host-key
with its fingerprint, confirm, notice, secret; `repeat` when the same kind was asked before in the attempt), pauses
the 45 s connect timer while the user answers, and ends the attempt with "Sign-in cancelled." on Cancel or "You did
not trust the host key" on Do not trust; a closed attempt aborts its open prompts. `classifySshFailure` tells
`host-changed` (REMOTE HOST IDENTIFICATION HAS CHANGED; never asked) from `trust-host` and `sign-in`, worded by whether
the attempt could ask.

**Connection sharing (Linux).** `-o ControlMaster=auto -o ControlPath=<runtime>/cm-%C -o ControlPersist=10m` on the
helper connection, the probe and remote terminals (the pty process computes the same path from `ADE_USER_DATA`), so
one sign-in serves them all; left out when the socket path would exceed 104 bytes (with OpenSSH's 17-character
temporary suffix). `RemoteTarget.close` runs the transport's `release` (`ssh -O exit`). Windows' OpenSSH has no
connection sharing: the one helper connection carries everything, and a terminal's own ssh asks in the terminal.

**Service.** `RemoteService` (`apps/desktop/src/host/remote.ts`)
owns the targets, publishes `remote.status` (with `retryAt`, `attempt`, `reason`, `wasConnected` and `latencyMs`,
broadcast to the renderer for the live countdown), answers
`remote.hosts/test/browse/open/status/retry/connect/disconnect/reconnect/check/terminalFolder/prompts/answer` (every
payload checked by its zod schema in `packages/contracts/src/remote.ts`), publishes `remote.prompt` (a
`RemoteSignInPrompt`: id, host, kind, text, fingerprint, repeat; never an answer) and `remote.promptClosed`, passes
`remote.answer` straight to the target without keeping it, applies a change to a `remote.*` setting at once, and
supplies `SshWrapper`, a launch wrapper (CN-07) whose `spawn` and `killTree` start and end the agent on the remote
computer. Only `ADE_*`, `CLAUDE_CODE_*`, `CODEX_*`, `OPENCODE_*`, `GEMINI_*` and a few display variables are passed,
and never one whose name says key, token, secret, password, credential or auth.

**Sessions.** `SessionService.create` refuses the host sandbox, in-place and isolated copies for a remote workspace,
checks the agent's ACP command on the remote PATH, records containment `none` and sandbox state `not-sandboxed`, and
creates the worktree under `~/.ade-remote/worktrees/<repo>-<hash>/`. MCP servers ADE serves on loopback (code runner,
crosstalk, preview) are left out, as the remote agent cannot reach them. Terminals and runs in a remote folder run
`ssh -tt <host> exec /bin/sh -c 'cd "$1" && exec "${SHELL:-/bin/sh}" -l' sh <path>` (or `... && shift && exec "$@"`
with the program) as plain terminals. Gated host methods (`REMOTE_GATES` in `host/app.ts`) answer
`remote_unsupported` in words; the renderer shows a page notice for the gated pages.

**Tests.** `localNodeTransport` runs the same helper and loader with local Node instead of ssh. The host integration
test (`apps/desktop/test/remote-workspace.test.ts`) and the end-to-end tests (`e2e/remote-ssh.spec.ts` and
`e2e/remote-connection.spec.ts`, through
`ADE_REMOTE_TEST_HOME`, honoured only with the fake agent) run whole sessions through it.

## 31. Plan review (AP-13)

**Trigger.** A `permission.requested` whose `kind` is `switch_mode` and whose `detail` holds text is a plan review
(`isPlanRequest` in `packages/session-core/src/plan-review.ts`); anything else stays an approval card. `acp-client`'s
`permissionDetail` (`mapping.ts`) fills `detail` with the command of a shell call as before, or for a `switch_mode` call
with `rawInput.plan`, else its text content (at most 200,000 characters). EnterPlanMode carries no plan, so it stays an
approval card.

**Events.** No new request or decision events: the review reuses `permission.requested` and `permission.decided`. One
new event, `plan_review.commented {requestId, version, comments: [{quote, start, end, text}]}`, records the comments sent
on a version just before the request is declined. Offsets are character offsets into that version's plan text; a
comment on the plan as a whole has an empty quote. Approval needs no event of its own: the version comes from the fold
and the option and who decided from `permission.decided`.

**Fold.** `applyPlanReviewEvent` folds those three events into `SessionView.planReviews` (one `PlanVersion` per
proposal: version, chain, text, options, state `waiting`, `approved`, `commented`, `declined` or `withdrawn`, the option,
who decided and the comments sent). Proposals after the last approved one form a chain and are numbered 1, 2, 3; an
approved plan ends its chain. The same module has the word-level diff (`wordDiff`: words, whitespace runs and single
other characters, longest common subsequence after trimming the common prefix and suffix, a whole replacement above 4
million cells), `commentStatus` ("Text changed" when a removal overlaps the quoted range or an addition falls inside it),
`carryComment` (moves a draft to a newer version through the diff, else to the nearest copy of the quote, else leaves it
unanchored) and `formatPlanNote`. No model call anywhere.

**Host.** `sessions.sendPlanComments` checks that the request waits and is a plan, picks `reject_once` (else
`reject_always`), appends `plan_review.commented`, then calls `answerPermission` with that option and the formatted note,
which queues the note as the next prompt (AP-03). `profilePolicy.autoAnswer` returns null for a plan review, and the
session service skips workspace rules for it, so only the user answers it (Auto Answers answers questions only). The
Needs-you item is titled "Plan to review" and the notification says the agent has a plan to review. Verified in the
installed claude-agent-acp 0.109: "No, keep planning" interrupts the turn (`deny` with `interrupt: true`), so the note
starts the next turn, as with any reject-with-a-note.

**Renderer.** `components/session/PlanReview.tsx`: the card renders the Markdown source as written, each line styled by
kind (`planLines` in `lib/plan-review.ts`), so a selection maps straight to offsets (`textOffset`). Draft comments live
in a small Zustand store per session (`usePlanDrafts`), not in events: they survive scrolling, the pinned bar and a
cancelled turn, and are carried to the next version. The pinned bar (`PendingApprovals.tsx`) and Needs you
(`Dialogs.tsx`) name a plan "Plan to review" with the draft count; Needs you opens it instead of answering it with A or
R. `ApprovedPlanChip` in the session header opens the last approved plan read-only.

## 32. Stay awake (PL-16)

**Where.** Electron's `powerSaveBlocker` and `powerMonitor` exist only in main, so the hold lives there:
`main/awake.ts` holds `StayAwake`, a controller with no Electron import (the blocker and power source are passed in)
that applies the pure `holdDecision` / `shouldHold` from `session-core/awake.ts`. The host already sends main a
`background` report on every session change (PL-05); it now also carries `awake: { states, settings }` (zod
`AwakeInput`), and saving the `power.stayAwake` setting (validated with `StayAwakeSettings` in `settings.set`) sends
one at once, so the hold follows within a message's time. Battery: `on-ac` and `on-battery` where Electron emits them,
plus `isOnBatteryPower()` every 30 s.

**Honesty.** `holding` is true only while `powerSaveBlocker.isStarted(id)` is. A blocker that does not start is
stopped and reported as `refused`; main publishes `awake.changed` (and serves `main.awake.status`), the renderer shows
the chip from it, and the tray menu adds the same line.

**Sleep.** On `suspend` main notes the time and posts `{type: 'power', event: 'suspend'}` to the host; on `resume` it
posts the wake time and `sleptMs`. `SessionService.systemSuspended` / `systemResumed` append `system.suspended {at}`
and `system.resumed {at, sleptMs}` to every queued, starting, working or waiting session, pause the turn limit timers
and re-arm them from `limitRemainingMs` (awake time only). A limit timer that comes due checks again 2 s later, so a
wake-up whose resume message has not arrived yet does not cancel a turn early. The activity fold keeps resumed spans
(`Activity.sleeps`, newest 20) without treating them as the agent speaking; `quietFor`, the fleet clocks and turn
durations subtract them with `awakeBetween`. The projection turns `system.resumed` into a plain info line, and Catch up
reads it as news ("Slept while working").

**Audit.** Main posts `awake-audit` messages; the host appends `awake.hold_started` / `awake.hold_ended` (actor `ade`,
no workspace) to the local audit log.

**Tests.** `ADE_POWER_TEST=1`, honoured only with the fake agent like the other end-to-end hooks, swaps
`powerMonitor` for `TestPowerSource`, reachable from Playwright's `app.evaluate` as `globalThis.__adePowerTest`
(suspend, resume with a chosen slept time, battery, refuse). The real blocker is still used.
## 33. Try in checkout (RV-26)

`TrialService` (`apps/desktop/src/host/trial.ts`) over Git helpers in `packages/git/src/trial.ts`; contracts in
`packages/contracts/src/trial.ts`. No table and no migration: the active trial of a workspace is the
`trial.active.<workspaceId>` setting (its record: session, turn, the shown commit, the snapshots, the files), and its
history is the session events `trial.started`, `trial.updated` and `trial.stopped` plus audit rows of the same names.
At start-up a trial still in the setting is shown as left over. Hidden refs keep the commits alive:
`refs/ade/trials/<workspaceId>/snapshot` (raw snapshot of the checkout before the trial, untracked files included),
`shown` (the turn's end checkpoint, or a snapshot of the worktree for the latest state), `after` and `after-norm` (raw
and normalised snapshots right after the trial wrote). **Preflight** (`trialPreflight`): `git diff --raw --no-renames`
from the session's base to the shown commit; a path with the checkout's own changes (`git status`, untracked included),
a folder at the path, a file where a folder is needed, or a submodule is a conflict; a file whose working blob
(`hash-object`, with filters) is the base blob is written directly; any other is checked with `git apply --check` on its
own patch. **Write** (`trialWrite`): direct files through `checkout-index -f` from a temporary index of the shown commit
(the checkout's filters, line endings and modes), deletions with empty folders removed, the rest with `git apply` on the
working tree only; one file at a time, so the first failure names its file and the service restores the snapshot.
**Stop**: a raw snapshot of the checkout now against `after` gives the files changed during the trial; without any,
`trialRestore` puts every path that differs from `snapshot` (plus every file the trial wrote) back through a temporary
index with line-ending conversion off, byte for byte. With edits, `trial.stop { choice: null }` lists them and changes
nothing; `keep-in-session` runs `keepEditsIn` (a worktree file still as `after-norm` had it takes the checkout's blob
through the worktree's filters; any other refuses the whole choice) and records `user.edit` audit rows, `keep-in-checkout`
restores everything else, `throw-away` restores everything. The listing reply carries `seen`, every edit with its
content then (`<mode>:<blob id>` from `trialChangesWithHash`, or `deleted`); `throw-away` must send that list back
(the zod schema refuses it without one) and is refused, changing nothing, when any edit now is missing from it or has
other content (`unseenEdits`); the reply is then the fresh list with `refused` saying which files changed, in words. Update restores the snapshot, preflights and writes the
newer turn, and on any failure writes the turn it showed before; it is refused while the checkout holds edits made
during the trial. Guards: `ReviewService.trialGuard` (Land, commit, Discard and Undo turn of the tried session; any apply
landing into a checkout that shows a trial), `LandingsDeps.trialGuard` (Take back, Land again) and
`SessionService.trialBlocks` (a new in-place session). Remote workspaces are refused (`REMOTE_GATES`). Renderer:
`components/TrialBanner.tsx` (the banner under the top bar, the Stop dialog with the armed Throw away, and the Review
button with its preflight dialog) and `lib/trial.ts` (the store, reloaded on `trial.changed`).

## 34. Sentinel (CO-17)

`SentinelService` (`apps/desktop/src/host/sentinel/service.ts`) owns the one-minute timer, which only runs while something
is watched. A round reads GitHub through `GitHubSource` (aliased `resource(url:)` or `node(id:)` fields, twenty a request,
over `GitHubGraph`: the user's `gh`, else the stored token) and Shortcut through `ShortcutSource` (the connector's MCP
client). Each item becomes a `SentinelSnapshot`; the pure `sentinelChanges` (`packages/session-core/src/sentinel.ts`)
compares it with the stored cursor and returns what is new.

**Storage.** `sentinel_watches` has one row per item: what it is, and as JSON its cursor, the changes not handed over yet
(`pending`), those that wait for the user (`held`) and comments not posted yet (`outbox`). A round saves them before
anything starts, so quitting in between loses nothing; what fails stays and is tried at the next round.
`sentinel_activity` is the log, pruned to 30 days. `sessions.started_by` marks the sessions.

**Handing over.** Work on one item runs in one chain. For a pull request the head and base are fetched first
(`ReviewStart.fetchPull`) and a new session starts on the head commit. News for a session that has not ended goes through
`sessions.prompt` with the origin `sentinel`, so it queues behind a running turn.

**Answering.** On `turn.ended` ADE takes the last `<sentinel-comment>` block of that turn's messages, masks secrets, adds
the signature and posts it. Requests are `sentinel.*`; the topic `sentinel.changed` carries the whole view.

## 35. Review budget (PL-21)

`ReviewBudgetService` (`apps/desktop/src/host/review-budget.ts`) over the pure `packages/session-core/src/review-budget.ts`
(`fileWeight`, `measureSession`, `learnRate`, `budgetState`, `reviewNext`, `budgetWords`); no table, no migration, no
session events. Per Ready session it runs `git diff --numstat -M` and `--numstat -M -w --ignore-blank-lines` from the base
commit to the last turn checkpoint, and `changedBlobs` for RV-15's fingerprints; the result is cached per base,
checkpoint and review marks. A workspace view is worked out on `reviewBudget.get` when something changed since the last
time (`session.changed`, `landings.changed`, the `reviewBudget` setting, a reading report), and on its own 750 ms after a
change when the workspace has held sessions, so they are released without the renderer. The topic
`reviewBudget.changed` (`{ workspaceId }`) tells the meter to reload.

**Hold.** `SessionService.create(input, { reviewHold: true })` (the `sessions.create` request and bulk start only) asks
`reviewHold(workspaceId, sessionId)`; in Hold mode over the budget the id is stored in the settings key
`reviewBudget.held` and the session starts as `queued` with the reason in words. `maybeDequeue` skips ids for which
`isReviewHeld` is true. Releasing (within the budget, or no longer Hold) or `reviewBudget.startAnyway` (audited) removes
the id and calls `capChanged`, so the PL-02 queue starts it when a slot is free.

**Reading rate.** The Review screen's `useReadingClock` (`renderer/src/lib/review-budget.ts`) counts 5-second ticks while
the window is focused, shown and had input in the last 90 s, and sends `reviewBudget.reading` `{ sessionId, seconds,
start }` on open (`start`), every 30 counted seconds and on leaving. The host keeps, per session in memory, the weighted
reviewed lines at the start of the stretch and the seconds since; `learnRate` turns a stretch into a new rate stored as
`reviewBudget.rate`. Requests: `reviewBudget.get`, `reviewBudget.reading`, `reviewBudget.startAnyway`. Renderer:
`components/ReviewBudget.tsx` (the card at the top of the Sessions list), `components/ReviewBudgetSetting.tsx`
(Settings, Agent limits) and the pure `lib/reading-clock.ts`.

## 36. Attention windows (AP-17)

Every emitter of the host bus `notify` event names its `kind`. The pure `apps/desktop/src/host/attention-windows.ts`
classifies every kind as blocking (delivered at once) or held under a summary group, computes the next clock-aligned
boundary and writes the summary. A kind it does not know, or none, is blocking.

`AttentionWindows` (`host/attention-service.ts`) sits between `notify` and the new bus event `notify.deliver`: what it
does not hold goes straight on, and the desktop (host/index.ts to main), the notifications drawer store and Telegram now
listen to `notify.deliver`. Held items are rows of `held_notices` (`at`, `kind`, the notification as JSON), so they
survive a restart. A timer, re-armed at most a minute ahead so a sleep or clock change is noticed, delivers at each
boundary: every held item goes to `notices` as new with its own time, then one `notify.deliver` with `summary: true` and
`target: 'notices'` goes to the desktop and Telegram (the drawer store skips it). Main opens the drawer on its click
through the `focus.notices` topic. The setting is `notifications.attentionWindowMinutes` (0, 15, 30, 60 or 120,
`SETTING_SCHEMAS`); saving it re-times the next boundary, and 0 delivers what is held at once. Requests:
`attention.status`, `attention.deliver` (Deliver now); topic `attention.changed` carries `AttentionStatus` (`minutes`,
`nextAt`, `held`, `summary`). Renderer: `lib/attention.ts` (store), `lib/attention-words.ts` (pure words),
`components/attention/`.

## 37. Review tour (RV-27)

`TourService` (`apps/desktop/src/host/tour.ts`) over the pure `packages/session-core/src/tour.ts`; contracts in
`packages/contracts/src/tour.ts`. No table and no migration. On `tour.get` the service asks `TraceService.tourFiles`
for every changed file (up to RV-17's 2 000) with its trace (RV-17's `TracedFile` and line origins, from the same
cache) and its text now, `SensitiveService.list` for RV-18's findings (expected paths left out), and
`CoverageService.get` for RV-25's result, then folds the session's events once (`tourFacts`: prompts, the seq of each
tool call's last content, approvals per tool call, turn ends, the agent's check commands through RV-16's
`applyEvidence`, ADE's checks from `receipt.checked`, and the stop marks) and calls `buildTour`. **Stops**: a file's
traced lines are cut into pieces per turn (You and Turn unknown apart); pieces of turns that share one diff hunk are
joined (union-find) into one stop, keyed `<path>@t<first turn>` and grouped under the last turn. **Order**: groups by
turn, then You, Turn unknown, Skim; inside a group `orderStops` puts sensitive stops first, then the rest topologically
by `importGraph` (regex specifiers per language resolved among the changed files only; Kahn's algorithm, path order for
ties and cycles), and each test file (`isTestPath`, `testSubject`) right after its subject. **Skim**: `skimReason`
(lockfile via RV-18's `lockfileEcosystem`, `isGenerated`, a rename without lines, `formattingOnly`, binary, mode change,
empty); a file with a finding stays in its prompt. **Evidence**: `approvalSentence`, `checkSentences` after `editSeq`
(the last content of the stop's tool calls; the turn end when a line was not reported) and `coverageSentence`.
**Progress**: `tour.mark` records `tour.reviewed { stops: [{ key, fingerprint }], on }` (quiet in the projection);
the fingerprint hashes the stop's path and changed lines without line numbers. `stopStates`: same fingerprint is
Reviewed, another is Changed since you reviewed, and a stop without a mark whose file has a mark for a stop that no
longer exists is Changed too; marking settles such stale marks of the same files. Requests: `tour.get` and `tour.mark`; no topic (the renderer refetches with the changes list). Renderer:
`components/ReviewTour.tsx` (`useTour`, `TourList` in the rail, `TourStopCard` above the diff), switched on by the Tour
button next to Files and Prompts in `ReviewScreen.tsx`.

## 38. Session digest (HI-21)

The pure `packages/session-core/src/digest.ts` builds the digest: `digestModel` reads the session's events (prompts
through `turnsOf`, the last top-level `agent.message` of each turn, top-level `tool.call` count, `turn.ended` stop
reason and cost, the latest `plan.updated`, `permission.requested`/`decided` pairs, `receipt.issued` and
`receipt.checked`), `buildDigest` runs every string of the model through a `Redactor` and renders `digestHtml` and
`digestMarkdown`; `parseDigestPatch` splits the patch by file. The redactor (`packages/session-core/src/redact.ts`,
`makeRedactor`) is the one the audit export (HI-07, `exportAudit`) now uses too: local paths to placeholders, user names
in users folders to `<user>`, then `redactSecretsCounted` (`packages/contracts/src/secrets.ts`); it counts what it
replaced, so only what the digest holds is counted.

The host's `sessionDigest` (`apps/desktop/src/host/digest.ts`) gathers the input: the session, its workspace name and
events, and the changes: with a live worktree a fresh snapshot (as RV-17 takes one) and `git diff` from the base commit
(`PATCH_FLAGS`, `-M`, `core.quotePath=false`, no `--binary`) plus `TraceService.changesByPrompt`; once the worktree is
gone, the base to the last turn's end checkpoint in the repository if Git still has it. The patch is cut at 5 MB on a
file boundary. Request: `sessions.digest` `{ sessionId }` returns `SessionDigest` (`html`, `markdown`, `htmlName`,
`markdownName`, `redacted`). Nothing is stored, no event or audit entry is written, and the host writes no file: the
renderer's `DigestDialog` (`components/session/DigestDialog.tsx`, opened from the session menu entry in
`lib/session-tools.ts`) passes the chosen text to `main.saveText`, which now takes `format` (`json`, `html`,
`markdown`) for the save dialog's file type.

## 39. Linked repositories (ST-12)

Contracts in `packages/contracts/src/linked.ts`; pure helpers (`linkProblem`, `planLinkedWorktrees`, `landAllVerdict`,
`landAllSummary`, `leftToLand`, `linkedPromptNote`) in `packages/session-core/src/linked.ts`. No table and no
migration: the session events `links.set` (the linked repositories, once at creation), `links.directories` (`agent` or
`prompt`, at each agent start) and `link.landed` (one per repository that landed; position 0 is the session's own) are
the record. `CreateSessionInput.linkedWorkspaceIds` (at most 3 open local workspaces) is checked in
`SessionService.create` (`linkTargets`), which also makes the branch name free in every repository. `boot` makes the
linked worktrees (`restoreWorktree`, so a retry reuses the branch) before the agent starts; `startAgent` adds each linked
worktree and its repository's common Git folder to the sandbox's writable paths and passes the worktrees as
`StartOptions.additionalDirectories`. `AcpAgentSession` sends them as `additionalDirectories` on `session/new`,
`session/load` and `session/fork` only when `initialize` advertised `sessionCapabilities.additionalDirectories`
(`AgentCapabilities.additionalDirectories`), and accepts absolute paths inside them in its file and terminal requests.
Otherwise `LiveSession.linkNote` makes `runTurn` add the folder list to the first prompt of the conversation.
`namesOutside` counts the linked worktrees as inside. Review: `LinkedRepos` (`apps/desktop/src/host/linked-repos.ts`)
answers `sessions.changes`, `sessions.diff` and `sessions.land` with `repo` 1 to 3, `sessions.links`,
`sessions.landAllCheck` and `sessions.landAll`, and implements `ReviewService.linked` (`LinkedLandingHooks`): the own
repository lands once, `recordLanding` ends the session only when `leftToLand` is empty, Discard keeps a branch that
landed as a commit and removes every linked worktree (`discardWorktree`, patch `<session>-linked-<n>.patch`).
`commitChosen` is the commit landing shared by both. `hasLinks` is the refusal check used by Bench, Integrate, pull
requests, Try in checkout and fences; Compare and stacking are refused in `SessionService`. Worktrees (CN-11) counts
linked worktrees as owned and removes them with a landed session. Renderer: `components/session/LinkedRepos.tsx`
(picker, header chip, Review bar and per-repository review) and `lib/linked.ts` (pure text and option helpers).

## 40. Blame after landing (RV-28)

`LandedBlameService` (`apps/desktop/src/host/landed-blame.ts`) over the pure `packages/session-core/src/landed-blame.ts`;
contracts in `packages/contracts/src/landed-blame.ts`. **Recording.** `ReviewService.land` calls the `landedBlame` hook
(set by the composition root) for `apply` and `commit` landings after RV-22's refs and before the session ends, while the
worktree and checkpoints still exist; a failure is swallowed and never fails or blocks a landing. The landing id is
RV-22's. It reads, in the worktree: `git diff --no-color --no-ext-diff --no-textconv --no-renames --src-prefix=a/
--dst-prefix=b/ -U3 from to -- <files>` piped into `git patch-id --stable`; the same diff with `-U0`, parsed by RV-23's
`parseHunks` into the added lines; `git rev-list --max-count=50 from..commit` for a commit landing; and RV-17's
`TraceService.traceMany(sessionId, files, to)`. `landedHunks` keeps each added line (at most 20,000) with an index into a
short list of origins (turn, tool call, kind); each origin gets the turn's prompt (`shortPrompt`, redacted), the approval
(`approvalText` over `traceDetail`'s permissions), the turn start and a timeline key (`tool:<id>`, or `user:<seq>` of the
turn's prompt). A new table `landing_blame` (migration appended in `db.ts`; `LandingBlameRepo`) holds one row per landing:
`landing_id`, `workspace_id`, `session_id`, `session_title`, `agent_id`, `mode`, `commit_sha`, `commits_json`,
`patch_id`, `landed_at`, `hunks_json`, `origins_json`, `truncated`. Delete history (HI-13) keeps the rows and clears
prompt, approval and focus key in `origins_json`. Nothing is written into the repository.

**Blame.** `landings.blame { workspaceId, path }` returns `LandedBlame`. The host runs `git blame --porcelain -- <path>`
in the workspace root (the checkout) through `gitOutput` (argument array, trust guard, no prompts, 60 s limit); a file
Git does not track (`ls-files` empty) inside the root is read as all lines uncommitted. `parseBlamePorcelain` keeps
final and original line, commit, path in the commit, author and committer time. When any landing has a patch-id, the
blamed commits (at most 500) go through `git diff-tree --stdin --root -p` with the same flags into `git patch-id
--stable`. `matchBlame` then ties each commit group: by commit (`commit_sha` or `commits`), by patch-id (newest landing
with that patch made before the commit's committer time plus 120 s), else line by line by exact text among the lines of
eligible landings in the current path or the path in the commit: one candidate names it; several are settled only by a
landing the commit's other meaningful lines name alone, otherwise `several`; a line without a letter or digit never
names a landing on its own. Line origins come from the landing's lines with the same text: by line number too for a
commit match, otherwise only when every such line has the same origin. The reply lists the landings used, with
`sessionKept` and the session's current title. The renderer's `SessionBlameButton` and `SessionBlameDialog`
(`components/landings/SessionBlame.tsx`, wording in `lib/landed-blame.ts`) sit in the Git page's `FileDiffView` and
`WorkingDiff` and in the editor header; opening a session sets `timelineFocus` to the origin's key.

## 41. Loops (PL-22, PL-23)

Contracts in `packages/contracts/src/loop-run.ts`; the rules are the pure `packages/session-core/src/loop-run.ts` (what
agents are told, verdicts, numbers, backlog boxes, `judgeRound`, `limitReached`, notes, `lessonCandidates`); the driver
is `LoopRunService` (`apps/desktop/src/host/loop-run.ts`). Not to be confused with the loop watch (WA-10, `loops.ts` and
`loop-watch.ts`), which looks for one agent going round in circles.

**Storage.** One JSON row per run in `loop_runs`; every change reads the row fresh, so the driver and the user's edits do
not overwrite each other. `sessions.loop_run_id` (`Session.loopRunId`) marks a step's session until the loop ends. Topic
`loops.changed`; methods `loops.*`.

**Sessions.** Each CLI of each agent step has one session for the whole loop, made with an empty prompt at the run's base
commit. Before its turn, `restoreSnapshot` puts the work so far into its worktree, so every session's diff is the whole
loop's. A clean memory is `SessionService.freshStart` in the same worktree (no second setup); a memory that goes on is
`prompt`. Messages have the origin `loop`. Reviewers get the Read-only profile, and what they leave in their worktree is
never taken over.

**A round.** Work step, snapshot, protected files put back to `protectCommit` (`git diff --diff-filter=MDT`, then
`restorePaths`), checks through `runArgv` in that worktree (in the session's sandbox, if it has one), review unless a
check failed. After each check the worktree is put back to the round's
snapshot; a check that changed the work's own files fails. Checks that ran before later work run again at the end; a
review before later work is passed on to the next worker and does not decide (`decidingSteps`). `baselineReason` may
pause the loop before the first round. `judgeRound` decides; a round taken back leaves
`headCommit` where it was. Round commits are kept as `refs/ade/loops/<run>/round-<n>`, cut-off work as `cut-off-*`, the
user's edits during a pause as `edits-*`; Delete removes them. The checks also run once before the first round.

**Pausing and ending.** One `AbortController` per driver; its reason is the pause's reason. A round cut off is put back
and runs again after Resume, without counting as a round. `SessionService.quiet` waits out a prompt that is still on its way
and cancels its turn, so nothing runs in a paused loop; what a cut-off turn used still counts. Between a session's turns
`guardPrompt` refuses messages to it. Going back marks later rounds `dropped`, and prompts and judging leave them out. At start-up `recover` does the same for loops that were running.
The end discards every session but the one with the kept work, which loses its mark and becomes an ordinary session.
While marked, a session cannot land, open a pull request or be tried in the checkout, sends no turn notifications, and is
left out of Integrate, Territory, crosstalk, drift, overlaps and the review budget.

**The page.** `lib/loop-ring.ts` has the ring's geometry and its light as pure functions; `LoopRing` draws both the
builder's ring (`LoopDesigner`, shared with Change the steps) and the live one (`LiveRing`). `lib/loop-draft.ts` keeps the
loop being made in each workspace.

**Lessons.** `loops.addLesson` calls `LessonService.adopt` with occasions of the origin `loop`. Nothing else writes one.
