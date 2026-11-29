# Features

176 features in 17 areas. Phase is `MVP`, `v1` or `Later`. MVP features have acceptance criteria; build
nothing from `v1` or `Later` until the MVP gate in `docs/PLAN.md` has passed. MVP platforms are Windows and
Linux.

## Start a session (ST)

| ID | Feature | Phase | Acceptance criteria / description |
| --- | --- | --- | --- |
| ST-01 | Agent health | MVP | Detects Codex, Claude Code and OpenCode with path and version. Shows Ready, Needs sign-in or Not installed in a popover from the top bar's CLIs button (same size as the other top bar buttons). Sign-in happens in the agent's own flow. Capabilities come from `initialize`. |
| ST-02 | Composer | MVP | Prompt, agent, base branch and permission profile, plus the model and mode options the agent advertises. Start creates the worktree and the session. A missing agent disables Start with the reason. |
| ST-03 | Context attachments | MVP | Files, editor selections, diff hunks and images can be attached, appear as removable chips and are sent as ACP content blocks. |
| ST-04 | Slash commands | MVP | Typing `/` lists the commands the agent advertised. Nothing advertised means no list. |
| ST-05 | Shared MCP servers | v1 | Define MCP servers once per workspace; every session receives them. |
| ST-06 | Prompt library | Later | Saved prompts and task templates. |
| ST-07 | Install a coding CLI | v1 | A CLI that is not installed has an Install button in the CLIs popover; nothing installs until it is pressed. Windows uses winget (`Anthropic.ClaudeCode`, `OpenAI.Codex`, `Anomaly.OpenCode`). Linux uses the system package manager where its official repository has the package, through pkexec so the system asks for the password: pacman on Arch and its derivatives (`openai-codex`, `opencode`), zypper on openSUSE Tumbleweed (the same names). Everything else uses `npm install --global` (`@anthropic-ai/claude-code`, `@openai/codex`, `opencode-ai`); Debian, Ubuntu and Fedora carry none of the three. The exact command is shown before it runs, the installer's output streams into the popover, and health is detected again when it ends. Without winget or npm the popover says what to install. |

## Watch (WA)

| ID | Feature | Phase | Acceptance criteria / description |
| --- | --- | --- | --- |
| WA-01 | Timeline | MVP | Streams messages and thoughts, one card per tool call with kind and status. Virtualised. Rebuilt from stored events after a restart. |
| WA-02 | Inline results | MVP | Edit tool calls show their diff; execute tool calls show live output. |
| WA-03 | Plan panel | MVP | Shows the agent's plan entries with status and updates live. Hidden when no plan is sent. |
| WA-04 | Session header | MVP | State, agent and version, branch, sandbox badge, elapsed time, and tokens and cost or "not reported". |
| WA-05 | Protocol inspector | MVP | Lists raw ACP messages for a session with search. Credentials in `env` or headers are redacted. |
| WA-06 | Follow mode | v1 | The editor follows the file the agent is working on. |
| WA-07 | Live observability | v1 | The Observe page shows every session as it works: what the agent is doing now, a phase timeline, event rate, tool calls, edits, commands, approvals, files touched, plan progress and usage, and the result when a turn ends. Built only from ACP events, so it is the same for every agent. |
| WA-08 | Agent teams, live | v1 | Observe shows every working agent in a team named after who started it: you, a comparison, a workflow run, or a session's reasoning run (whose read-only agents appear while they work). Each team is an animated constellation: the starter in the middle, its agents around it. Motion follows real activity: the orbit speeds up with the team's activity, each agent pulses and glows with its own recent event rate, dashes flow along a working agent's link, and waiting agents hold still. The top bar shows one pulsing dot per working agent, grouped by team (click for Observe), and a session's header shows a thin wave while it or its reasoning works. With reduced motion, everything is shown without moving. |
| WA-09 | Quiet agents | v1 | An agent that should be working but has sent nothing for a while (3 minutes while working or thinking, 5 while starting or in a tool, 10 while running a command) is called quiet: Observe lists it with how long it has been silent, with Open and Cancel turn; its dot in the constellation and the top bar turns hollow. Waiting for you never counts as quiet. |
| WA-10 | Loop watch | v1 | ADE warns when a working agent seems to go round in circles within one turn: the same step repeated (4 times with no new edit in between), the same command failing (5 times), or a file switched back to a version it already had (twice). Built only from ACP events, so it is the same for every agent. The warning is a card in the timeline with what was repeated and how often, an entry in the Needs-you inbox, a "May be looping" badge on the session and in Observe, and one notification per turn (desktop and Telegram). From the card: Redirect the agent (fills the message box with a suggested instruction to edit and send with Interrupt and send), Cancel turn, or Not a loop (no more warnings in that turn). ADE never stops a turn by itself unless "Stop the turn if it carries on" is switched on in Settings; then it cancels the turn at twice the warning level, says so in the timeline and the audit log, and undoes nothing. Warnings can be switched off. |
| WA-11 | Waiting motion | v1 | While ADE waits for something, it shows it quietly. A button that started work shows a small turning arc in place of its icon and ignores further clicks until the work is done. Loading lines (files, diffs, the board, agents being checked, the code editor starting) show three softly breathing violet dots beside what ADE is waiting for; they fade in after a moment, so a quick load never flashes them. With reduced motion switched on, the arc and dots stay still. |

## Steer (SR)

| ID | Feature | Phase | Acceptance criteria / description |
| --- | --- | --- | --- |
| SR-01 | Follow-up | MVP | A Ready session accepts another prompt and returns to Working. |
| SR-02 | Queued message | MVP | A message typed while Working is stored, shown as queued and sent when the turn ends. It can be edited or removed first. |
| SR-03 | Interrupt and redirect | MVP | One action cancels the turn, answers pending permission requests as cancelled, takes a checkpoint and sends the new prompt. |
| SR-04 | Answer questions | MVP | Agent questions render inline and in the Needs-you inbox; answering resumes the turn. |
| SR-05 | Mode switch | MVP | Modes the agent advertises can be switched mid-session; the header reflects the change. |
| SR-06 | Fork | v1 | New session and worktree from any earlier turn's checkpoint. |
| SR-07 | Hand-off | v1 | Continue in the same worktree with another agent, given the summary and diff. |
| SR-08 | Open in the agent's terminal UI | v1 | Resume the same session in the agent's own interface where possible. |
| SR-09 | Mid-turn steering | Later | Add input to a running turn; needs a native adapter. |
| SR-10 | Continue a conversation from the agent's CLI | v1 | Continue from a CLI, in the Sessions list, lists the conversations Claude Code, Codex and OpenCode keep for this repository (ACP `session/list`, filtered to the repository folder; ones ADE already continued are left out), newest first. Choosing one opens New session with that agent fixed; the session gets its own worktree, the agent loads the conversation (`session/load`, its history shows in the timeline), then the user's message is sent. A conversation the agent cannot load starts fresh, and the timeline says so. |

## Generate (GN)

| ID | Feature | Phase | Acceptance criteria / description |
| --- | --- | --- | --- |
| GN-01 | Generation method (reasoning trajectories) | v1 | A dropdown in the composer and in the New session dialog picks how a prompt is generated (a session can start with any method; it reasons about the first prompt once its worktree is ready): IO (sends the prompt as written; the default), Chain of Thought, CoT Self-Consistency, Graph of Thought or Fleet of Agents. Switching to anything but IO first shows a dialog that explains the change and the number of extra agent calls, with the method's settings (paths, thoughts, agents, generations); back to IO needs no dialog. Extra calls go to the session's own agent, read-only, with every permission refused, in temporary detached worktrees of the session's current state: calls that run at the same time (the parallel paths of CoT Self-Consistency, the agents of Fleet of Agents) each get their own worktree, so they never see each other's files. Each run is a timeline card with every step of the graph, its scores and the chosen approach; Cancel reasoning stops it and sends nothing. The user's words are always sent first, unchanged. Interrupt and send skips reasoning. |
| GN-02 | Prompt board | v1 | Besides the chat box, a Board mode where the prompt is built from text boxes that can be added, titled, written, moved by their drag handle and resized (mouse or arrow keys) and deleted. Clicking a free part of a box's header (a toggle button, so also Space or Enter) includes or leaves out that box; an included box's header is filled violet with dark text. Dragging on empty board space draws a violet rubber band, and the boxes it touches are selected on release: a plain drag replaces the selection, Ctrl or Shift adds to it, and a click on empty space or a band that touches nothing leaves the selection as it is. Dragging past the edge of the board scrolls it. Select all and Clear selection act on every box. Selected boxes, read top to bottom and left to right, are the prompt; titled boxes become headings. The board belongs to the workspace: every session there shares the same boxes, and a change in one session shows in the others. Positions, sizes, content and selection are kept across restarts; Chat or Board and the generation method are saved per session. |

## Contain (CN)

| ID | Feature | Phase | Acceptance criteria / description |
| --- | --- | --- | --- |
| CN-01 | Worktree per session | MVP | Every session gets a worktree and branch from a recorded base commit, outside the repository folder. The user's checkout is never written to. |
| CN-02 | Workspace setup script | MVP | Setup commands and the untracked-file copy list from `.ade/workspace.yaml` run after worktree creation; failures are shown and block the first prompt. |
| CN-03 | Bring my changes | MVP | Optional: the checkout's uncommitted and untracked changes are applied in the new worktree. |
| CN-04 | Agent sandbox pass-through | MVP | The permission profile switches on the agent's own sandbox where it exists on this platform. |
| CN-05 | Sandbox badge | MVP | Every session shows Sandboxed, Commands sandboxed or Not sandboxed, derived from agent and platform, never assumed. |
| CN-06 | Minimal environment | MVP | Agent processes receive an allow-listed environment. A test proves an arbitrary user variable is absent. |
| CN-07 | Host sandbox | v1 | Linux: OS sandbox around the whole agent process. Windows: sessions run inside WSL2. |
| CN-08 | Run in place | v1 | One session at a time may use the real checkout after a snapshot. Off by default. |
| CN-09 | Port and cache isolation | Later | Per-worktree ports and caches. |
| CN-10 | Fence | v1 | A session can be given a fence: the paths it may change, as up to 20 patterns relative to the repository (`*`, `**`, `?`, `/` between folders), set from a chip in the session header ("No fence", "Fence: 2 paths"). Suggest proposes the folders named in the first prompt and of the files changed so far; the popover says how many changed files the fence matches and where it overlaps another live session's fence or changes. A fence does not stop an agent and is never shown as a sandbox: ADE reports what crosses it. A crossing is seen live in a reported edit, and when a turn ends in Git between the turn's checkpoints (so files written by commands count); it appears as a card in the timeline with the files and how it was seen, in the chip, and as one notification per turn. The card offers Put back (restores exactly those files in the session's worktree to the start of that turn, after confirmation, only when the session is not working and not in place), Widen fence, and Tell the agent (queues a message naming the files and the fence). Setting, crossing and putting back are session events and audit entries. Matching ignores case on Windows and not on Linux. |

## Approve (AP)

| ID | Feature | Phase | Acceptance criteria / description |
| --- | --- | --- | --- |
| AP-01 | Permission profiles | MVP | Ask, Auto-edit, Autonomous and Read-only map onto each agent's modes at launch. Autonomous is selectable only when the badge is Sandboxed. |
| AP-02 | Approval card | MVP | Shows the tool, the command or diff and the working directory, with exactly the options the agent offered. The decision is stored with who decided. |
| AP-03 | Reject with a note | MVP | Rejecting can queue a message for the agent. |
| AP-04 | Needs-you inbox | MVP | One list of pending approvals and questions across sessions, fully keyboard-driven, with a count in the top bar. |
| AP-05 | Notifications | MVP | A desktop notification when a session needs the user, finishes or fails; clicking it focuses that session. |
| AP-06 | Workspace rules | v1 | Allow and deny rules that answer matching requests; every automatic answer is logged. Allow rules are chain-safe (see AP-09). |
| AP-07 | Review requests in Needs you | v1 | Pull requests where GitHub asks the user for a review join the Needs-you inbox as their own type: a pull-request icon and a violet "Review requested" badge, with the repository and author. ADE asks the GitHub CLI (`gh pr list --search review-requested:@me`) in every workspace folder at start-up and every 3 minutes, only when `gh` is installed and the user is signed in (`gh auth status`, or the GitHub token stored in Settings). Signing out clears them. A pull request in two workspaces shows once. Enter or a click opens it on GitHub. A new request also sends a desktop notification (and Telegram, when on); clicking it opens Needs you. The first check after installing only remembers what is there, and what was notified is remembered across restarts. Read-only: ADE never reviews, approves or comments on its own. |
| AP-08 | Your reviewed pull requests in Needs you | v1 | Once someone else reviews one of the user's own open pull requests (`gh pr list --search author:@me`, same checks and timing as AP-07), it joins Needs you as "Reviewed", with a merge icon, the repository and how it was reviewed ("Approved by alice", "Changes requested by bob"), and a desktop notification for each new review. The item has Squash and merge, Open on GitHub and Dismiss. Squash and merge takes two presses (the second says Confirm squash and merge) and runs `gh pr merge --squash --match-head-commit` with the head ADE last saw, so commits pushed since make GitHub refuse; GitHub's own rules (required checks and approvals) decide, and a refusal is shown as is. Each merge is in the audit log. Dismiss hides the item until a newer review arrives. ADE never merges on its own. |
| AP-09 | Rule suggestions and rehearsal | v1 | ADE learns workspace rules from what you decide. When you have allowed the same kind of command 3 times in a repository and never rejected it, a line under the decided request offers a rule ("You have allowed npm test 3 times here"); two rejections and no approval offer a deny rule. Review rule opens a dialog with the narrowest pattern that covers what you approved (the exact command, or that subcommand with any arguments), what kind of command it is (reads only, runs project code, exact command only) and a rehearsal: the rule replayed over every past request in this repository, from every agent, showing how many it would have answered, any it would have answered against your decision, and the other commands it covers. The pattern can be edited and the rehearsal follows. Nothing is added without Add rule; Not now hides the offer until you have decided the same way 3 more times, and Never suggest this hides it for good. Shells, network, delete, push, publish and install commands are never offered as allow rules. In Settings every workspace rule shows the same rehearsal while you type, how often it has answered, when it last did and which commands it answered that you had never approved yourself; a rule unused for 30 days is marked. An allow rule answers a command made of several steps (joined with &&, ;, or a pipe) only when every step is covered by an allow rule, and answers a command with substitution, redirection to a file or a variable assignment only when the rule is that exact text; a deny rule still applies when any step matches. Built from stored ACP permission requests with no model call, so one rule serves every agent. A rule matches the words of a request; it is not a sandbox, and the dialog says so. Suggestions can be switched off in Settings. |

## Review and land (RV)

| ID | Feature | Phase | Acceptance criteria / description |
| --- | --- | --- | --- |
| RV-01 | Changes view | MVP | File list plus side-by-side and inline diff of the session against its base, computed by Git. |
| RV-02 | Turn checkpoints | MVP | A snapshot on a hidden ref at each turn start and end. Survives an agent crash. |
| RV-03 | Per-turn diff | MVP | Selecting a turn shows only that turn's changes. |
| RV-04 | Undo turn | MVP | Restores the worktree to an earlier checkpoint after confirmation, including deletions. |
| RV-05 | Comment to agent | MVP | A comment on a line or hunk becomes the next prompt with file and line references. |
| RV-06 | Edit in place | MVP | Worktree files can be edited in ADE; edits made while the agent is idle are attributed to the user. |
| RV-07 | Land | MVP | Apply selected files or hunks to the checkout as uncommitted changes, or commit them on the session branch. Never automatic. |
| RV-08 | Discard | MVP | Removes worktree and branch after confirmation; the final patch is kept for 30 days. |
| RV-09 | Batch review | v1 | Collect comments and send them as one review. |
| RV-10 | Checks | v1 | Run configurations as checks, on demand or after each turn; failures go to the agent in one click. |
| RV-11 | Rebase and conflicts | v1 | Shows conflicts when the base moved; offers to ask the agent to resolve them. |
| RV-12 | Pull request | v1 | Push the branch and open a pull request. |
| RV-13 | Commit message draft | v1 | Ask the session's agent for a commit message. |
| RV-14 | Review assistant | v1 | A second agent pre-reviews the diff read-only and ranks files by risk. |
| RV-15 | Review progress | v1 | Mark files as reviewed; a file that changes afterwards shows as changed since review, with a diff of only what changed. Landing unreviewed files warns first and is recorded in the audit log. |
| RV-16 | Turn receipt | v1 | When a turn ends, ADE sets what the agent said against what it did. It reads the agent's closing message for claims (tests pass, build succeeds, lint is clean, type check passes, "I verified it") and looks for proof in the same turn: Supported (the command passed after the last change), Out of date (it passed, then files changed), Contradicted (its last run failed) or Not seen (no such command). It also compares the agent's reported edits with Git's diff of the turn: an edit Git does not see, files changed without a reported edit, tests switched off or narrowed (skip or only markers added) and test files deleted. Built from ACP events and Git only, with no model call, so it is the same for every agent; hedged sentences ("should pass", "I have not run") are never counted as claims. The receipt is a card at the end of the turn in the timeline with a "to check" badge on the session. From the card: Ask for proof (fills the message box with a request to edit and send), Run checks (ADE runs the repository's checks; a pass confirms a claim, a failure contradicts it) or Mark as checked. A later turn in which the command passes clears the item by itself. Open items are listed in Review, added to the land confirmation and recorded in the audit log; ADE never blocks landing and never undoes anything. One notification when a finished turn has something to check. Receipts and their notification can be switched off in Settings. |
| RV-17 | Trace | v1 | Select any changed line in Review and press T (or Trace line) to see where it came from: the turn whose checkpoints first show its current text, the reported edit (tool call) that wrote it, that turn's prompt, the agent's last message or thought before the edit, the approval tied to it or given earlier in the turn, with who decided. Lines no reported edit explains say "Not reported as an edit" and list the commands the turn ran; lines the user edited in ADE say "You"; a missing checkpoint says "Turn unknown", never a guess. Deleted lines are traced on the old side to the turn that removed them. The diff gutter shows the turn of each line and the selected line's turn is highlighted. Open in timeline scrolls to the tool call; Comment to agent starts a line comment with the turn and prompt. A Files or Prompts switch on the changed-files list groups every hunk under the prompt whose turn wrote it, plus Not reported as an edit, You and Turn unknown, with the same totals as the Files view. Computed on demand from the turn checkpoints and ACP events only, identical for every agent, with no model call and nothing new stored. |

## Parallel (PL)

| ID | Feature | Phase | Acceptance criteria / description |
| --- | --- | --- | --- |
| PL-01 | Sessions list | MVP | All sessions grouped as Needs you, Working, Ready for review, Done; updates live. |
| PL-02 | Concurrency cap | MVP | At most N sessions run at once (default 3); extra sessions wait as Queued. |
| PL-03 | Compare run | v1 | One prompt to two or three agents in separate worktrees, compared side by side. |
| PL-04 | Overlap warning | v1 | Flags two live sessions that changed the same file. |
| PL-05 | Background sessions | v1 | Sessions keep running with the window closed. The ADE icon sits in the tray whenever ADE runs, also in development; clicking it reopens the window, and its menu shows running sessions and Quit. |
| PL-06 | Integrate | v1 | An Integrate page (Ctrl 0) shows how ready sessions fit together before anything lands. Candidates are the workspace's ready sessions with changes (not in place); sessions still working are listed greyed as Still working and compared at their last checkpoint. A fit matrix of at most eight sessions reads, for every pair, Fits (different files), Same files (shared files that merge cleanly) or Conflicts with the file count, from a three-way `git merge-tree` of the two worktree snapshots on the merge base of their base commits; a column gives each session against the checkout's current commit. The user orders the sessions (Move up, Move down, include or leave out; default fewest changed lines first) and runs a trial: each session is merged onto the checkout's commit in turn entirely in Git's object database, each result kept under `refs/ade/integrate/<trial>/<n>`, stopping at the first conflict with its files. Optionally the workspace's checks (RV-10) run on the combined result in a temporary detached worktree after workspace setup, then the worktree is removed; each check reads Passes, Fails or "Passed alone, fails together" (every session's own last run passed), with Not run alone for a session that never ran it. On a conflicting step, or when checks fail together, Ask the agent to adapt moves that session onto the trial commit before it (as RV-11 does, conflict markers included) and sends a prompt the user sees and edits first, naming the conflicted files or failing checks and what the earlier sessions changed and said last. A trial goes out of date when a member takes a new checkpoint or ends, or the checkout moves. Land in order (refused while out of date or files changed since the trial) asks once, listing each session's files, unreviewed files (RV-15) and open receipt items (RV-16), then applies each session to the checkout in order as uncommitted changes with the normal land, stops at the first failure and says what landed; each step is in the audit log. Overview and trial never change a worktree, index or checkout file. Trial refs are removed with the trial or when a member ends. |
| PL-07 | Catch up | v1 | ADE remembers, per session, the last event you had on screen (the session selected on the Sessions page with the window focused for 1.5 seconds). A session that has moved since shows a violet dot in the Sessions list, and the "Catch up" button at the top of the Sessions list (always there once a session exists, with the count of sessions with news; its tooltip shows Ctrl+Shift+J, which works from any page) opens one list of those sessions, most pressing first: stopped with an error or interrupted, then open turn receipt items and loop warnings, then requests a workspace rule answered for you, then clean finishes. Each shows what happened since you looked, from stored events only and so the same for every agent: turns ended and how, commands that failed with their exit codes, files changed, rule-answered requests grouped by command, receipt items, warnings, and the first two sentences of the agent's last message (at most six lines, then a count). Streaming text alone is not news. Up and Down or J and K move, Enter opens, R opens in Review, M marks as seen, Shift M marks all. Sessions that existed when the feature arrived start as seen; a session you are watching never shows news; with the window closed (PL-05) everything is kept for your return. |

## Terminals (TM)

| ID | Feature | Phase | Acceptance criteria / description |
| --- | --- | --- | --- |
| TM-01 | Terminal panel | MVP | PTY terminals with tabs and splits, shell choice, scrollback and search, on Windows and Linux. |
| TM-02 | Terminal per worktree | MVP | New terminals open in the selected session's worktree; selecting a session switches the panel to its terminals. |
| TM-03 | Agent terminal UI | MVP | Starts Codex, Claude Code or OpenCode in its own terminal interface inside a session worktree. |
| TM-04 | Agent command terminals | MVP | Commands an agent runs through ADE appear live in the timeline and can be opened and killed. |
| TM-05 | Send to agent | MVP | Selected terminal output attaches to the next prompt. |
| TM-06 | Process list | MVP | Lists processes ADE started per session and kills the whole tree when the session ends. |
| TM-07 | Saved commands | v1 | Named commands per workspace. |
| TM-08 | Port labels | Later | Detects a dev server port and offers to open it. |

## Smart terminal (SM)

| ID | Feature | Phase | Acceptance criteria / description |
| --- | --- | --- | --- |
| SM-01 | Command blocks | MVP | Each command and its output form a block with exit code, duration and time; blocks collapse, copy and re-run. |
| SM-02 | Shell integration | MVP | Injected automatically for PowerShell, bash, zsh and fish; reports cwd, command boundaries and exit codes. A shell without it falls back to a plain terminal with a notice. |
| SM-03 | Status bar | MVP | Segments: location, Git, session, process, ports, resources, usage, work item. Each hides when it has no data. |
| SM-04 | Agent awareness | MVP | Detects an agent running in the terminal and shows working, waiting or finished. |
| SM-05 | Attention ring | MVP | A waiting terminal gets a ring, a badge in the sessions list and an entry in the Needs-you inbox. |
| SM-06 | Jump and sticky header | MVP | Shortcuts jump between blocks; the running command stays pinned while output scrolls. |
| SM-07 | Clickable output | MVP | File paths with line numbers open in the editor or diff; links open in the browser. |
| SM-08 | Fix with agent | MVP | A failed block offers one action that starts a turn with command, output and exit code attached. |
| SM-09 | Suggested commands | v1 | An agent proposes a command as a pending block; Enter runs it. |
| SM-10 | Ask in the prompt | v1 | A question in the prompt is drafted into a command by the selected agent. |
| SM-11 | Command history search | v1 | Search across terminals, worktrees and sessions. |
| SM-12 | Inline viewers | v1 | Images, Markdown, JSON, CSV and test results render inside a block. |
| SM-13 | Layouts | v1 | Saved splits and tabs per workspace, restored with scrollback. |
| SM-14 | Guard rails | v1 | Confirmation before destructive commands and multi-line pastes; secret warning before sending to an agent. |
| SM-18 | Problems in a block | v1 | When a command in a smart terminal finishes, ADE reads its output for problems (TypeScript, ESLint, gcc and clang style, .NET, Rust, Python tracebacks, pytest, vitest and jest, go test) and lists them under the block: file, line, code and message; a row opens the file at that line. The list is compared with the previous run of the same command in the same worktree: each problem is marked New or Still there, and problems that are gone are listed as Fixed, with a summary such as "2 new, 5 fixed, 3 still there since 14:02 (before turn 4)". A problem keeps its identity when its line number moves. In a session worktree a problem also says when it is in a file this session changed and when the same problem exists in your checkout's last run of that command. "Fix new problems with agent" starts a turn with only the new problems; "Send problems to agent" attaches the list to the next prompt; both pass the secret warning. "New only" filters the list. Built from the block's output only, with no model call, so it is the same for every agent; nothing is sent anywhere until you press a button. A block with no recognised problem looks as it does today. When the output was cut or the earlier run is not comparable, ADE says so and does not claim anything was fixed. |
| SM-19 | Watch a command | v1 | A running command in a smart terminal, or the next one, can be watched (Watch button or Ctrl+Shift+M): ADE tells you when it finishes, when it fails, when it prints a line containing text you give (plain text, not case sensitive), or when it prints nothing for a number of seconds (5 to 3600) and may be waiting for you. A fired watch gives the terminal the attention ring with the reason in words ("Failed · exit 1", "Quiet for 30 s · may be waiting for you"), puts its session under Needs you in the sessions list, adds an entry to the Needs-you inbox, shows a toast, and sends an operating-system notification when the window is not focused; the notification shows the command and the reason, never the output. A command that has run for 30 seconds in a terminal you are not looking at is watched for finishing automatically; a setting turns this off. Decided in the terminal process from the output alone, with no model call, so it is the same for every agent and nothing leaves the machine. The quiet rule pauses for full-screen programs. Not offered for agent terminal interfaces (SM-04 covers them) or plain terminals. Works with PowerShell, Git Bash, bash, zsh and fish. |
| SM-20 | Filter a block's output | v1 | A finished block's output can be filtered (Filter button or Ctrl+Shift+L) to the lines that contain a text or match a regular expression, with match case, hide matching lines and 0 to 9 lines of context; nothing is deleted and clearing the filter restores the output. Shown lines keep their original line numbers and their clickable paths, with a count such as "42 of 3,120 lines". Two presets need no typing: "Errors and warnings", and "Changed since last run", which shows only lines the previous run of the same command in this terminal did not print (numbers such as times are ignored). The filter stays with the command, so a re-run opens already filtered. "Copy shown lines" and "Send shown lines to agent" act on the filtered lines only; sending passes the secret warning. A regular expression that takes too long is stopped and ADE says so. When the output was cut ADE says the start is missing and does not offer "Changed since last run". Done in the app from the block's output, with no model call. |
| SM-21 | Run in other worktrees | v1 | A finished block offers "Run in other worktrees" (or Ctrl+Shift+E): ADE runs the same command in a new smart terminal, with the same shell, in each worktree you tick (the live worktrees of this workspace's sessions, and your checkout only when you tick it; at most six), one after another or at the same time. Under the block a comparison table lists each worktree with its result in words ("Passed", "Failed · exit 1", "Running", "Could not start" with the reason), its duration and its problem count from SM-18, with a summary such as "1 of 3 passed", and actions to open a row's terminal, stop a run, run the other worktrees again and send the comparison to the agent (which passes the secret warning). The command is typed into each shell only when its prompt is ready. A command the guard rails call destructive, or one with several lines, is not offered for this; it runs in one worktree at a time. Nothing is committed, landed or sent anywhere by running it, no model is called, and it works the same for every agent. The terminals it opens are ordinary smart terminals with blocks, problems and history. |
| SM-15 | Recording | Later | Replayable terminal log linked to the audit trail. |
| SM-16 | Remote terminals | Later | SSH profiles with blocks and status bar. |
| SM-17 | Terminal CLI | Later | A command to open tabs, notify and attach blocks. |

## Code runner (CR)

| ID | Feature | Phase | Acceptance criteria / description |
| --- | --- | --- | --- |
| CR-01 | Run configurations | MVP | Detects run, test and build commands from project manifests; the user can edit them and add their own. |
| CR-02 | Run bar | MVP | Run button, configuration picker and worktree picker; a run executes in the chosen worktree. Pressing Run (here, in the scratchpad or from the editor) switches to the output at once and shows Starting <name> with a waiting animation until the program first prints or ends. |
| CR-03 | Run output | MVP | Every run is a smart terminal block with exit code, duration and clickable stack traces, and a row in run history. |
| CR-04 | Send run to agent | MVP | One action attaches a run's command, output and result to the next prompt. |
| CR-05 | Run file and selection | v1 | Run the current file or selection with the right interpreter. |
| CR-06 | Test results view | v1 | Parsed pass and fail tree; run one test, one file or only failures. |
| CR-07 | Scratchpad | v1 | Run a snippet in JavaScript, TypeScript, Python or C# in a temporary sandboxed folder. |
| CR-08 | Runner for agents | v1 | Agents call configurations through a tool and get a structured result. |
| CR-09 | Run history and compare | v1 | Compare a run between two worktrees. |
| CR-10 | Preview | v1 | A web run opens the preview pane on the detected port. |
| CR-11 | Environment sets | v1 | Named variable sets; secrets from the credential store, never shown to agents. |
| CR-12 | Watch mode | Later | Re-run on file change. |
| CR-13 | Debugging | Later | Breakpoints and stepping. |
| CR-14 | Container runs | Later | Run inside a dev container. |
| CR-15 | Delete run history | v1 | Each run in the history has a delete button; "Clear history" deletes every run of the workspace after a second press ("Delete all runs", armed for 4 seconds). Only that workspace's runs are touched, and deleted runs stay gone after a restart. |

## Connectors (CO)

| ID | Feature | Phase | Acceptance criteria / description |
| --- | --- | --- | --- |
| CO-01 | Work item panel | MVP | Browse and search Shortcut stories and GitHub issues. Two top-level tabs, Assigned to me and Board; under Assigned to me a Shortcut / GitHub switch picks the source and three columns load side by side: I own (owner / assignee), I requested (requester / author) and My teams (stories of the user's Shortcut teams; GitHub issues that mention one of the user's teams), grouped by state in the first two and by team in the third. GitHub items can be narrowed to one repository. Each column scrolls on its own. Read scope only. |
| CO-02 | Start from a work item | MVP | Opens the composer with title, description and acceptance criteria attached, shown for review before sending. |
| CO-03 | Branch naming | MVP | The session branch is named from the work item; Shortcut items use the `sc-<id>` form. |
| CO-04 | Linked sessions | MVP | A session shows its work item; the panel shows which items have sessions. |
| CO-05 | State sync | v1 | Opt-in moves of the story or project item on session start, pull request and merge. |
| CO-06 | Review comments to agent | v1 | Pull-request review comments become one prompt. |
| CO-07 | Failed checks to agent | v1 | A failing GitHub Actions job and its log go to the session. |
| CO-08 | Progress notes | v1 | Summary and pull-request link posted to the work item on landing. |
| CO-09 | Board view | v1 | A GitHub board or the Shortcut stories the user owns (every open one, plus those completed in the last 14 days), in workflow-state columns, with session badges. Columns that do not fit scroll sideways, and each column scrolls its own cards. The GitHub board starts from a repository: nothing loads until one is chosen (typed as owner/name, or picked from this workspace's own repository and the user's repositories). Then a Project list offers the projects linked to that repository (needs the `read:project` scope; without it the board says so); a project shows only that repository's items, by status. Without a project, the board shows the repository's open issues and pull requests. |
| CO-10 | More connectors | v1 | Any MCP server can be added. |
| CO-14 | Connection guides | v1 | An unconnected Shortcut or GitHub source (work items or board) shows numbered steps instead of an empty list, each ticked when this machine shows it done: `gh` installed (with its version), the account `gh` signs in as, the Git identity (with `git config` commands prefilled from the GitHub account), the Shortcut token stored. Commands copy in one click; "Check again" re-reads. Read locally; no token value is ever shown. |
| CO-12 | Telegram notifications | v1 | Settings take a bot token (from @BotFather) and a sign-in password, both in the OS credential store, and an on/off switch that stays disabled until both are saved. The top bar shows whether Telegram notifications are on or off, and how many chats are signed in. A private chat signs in by sending `/auth <password>` to the bot; ADE deletes every `/auth` message straight away, right or wrong. A chat stays signed in for 3 hours and is told when that ends; sign-ins are kept in memory only, so a restart signs every chat out, as do a new token or password. Five wrong passwords lock a chat out for 15 minutes; group chats and `/auth` messages sent while ADE was not listening never sign in. Signed-in chats get every notification (finished, failed, needs you, workflows) with the workspace name. `/status` and `/logout` work in the chat; Settings can send a test message. |
| CO-13 | MCP servers dialog | v1 | One dialog (Settings, or "MCP servers" in the command palette) lists every MCP server a new session receives: personal servers, the repository's servers from `.ade/workspace.yaml`, and ADE's own (code runner, preview, Shortcut). Each row shows its source, its type (command or HTTP) and a status: on, off, missing variables or connections, or the last check. Check connects to the server, lists its tools and disconnects (a command runs on this machine for the check). Every server has an on/off switch: personal servers keep theirs, repository servers can be switched off for this machine only, and ADE's map to their existing settings. Personal servers can be added, edited (name, command or URL, environment variables or headers) and removed, or edited in bulk as YAML. Variable and header values are never shown in the list; secrets are written as `$VARIABLE`. Changes apply to sessions started afterwards. |
| CO-11 | Work item triggers | Later | Start a workflow from a story state or issue label. |

## Agent workflows (WF) and skills (SK)

| ID | Feature | Phase | Description |
| --- | --- | --- | --- |
| WF-01 | Node canvas | v1 | Drag nodes from a palette, connect them, pan and zoom, watch nodes light up as they run. "New workflow" starts one from scratch (an empty canvas) or from a template; an empty workflow saves but cannot run until it has a first step. Clicking a connection opens its settings (when it applies, round limit, delete). Each step type has its own outline, texture and icon, so the kind of step reads without its label: a rounded, glowing card for an agent, a terminal with scan lines for a command, a striped octagon for a gate, a rippled stadium for a loop, a cross-hatched pointed hexagon for a branch, a dotted parallelogram for a connector and a solid violet arrow for land; a running step glows. Dragging a step moves it smoothly, without the canvas redrawing. Connection points are large enough to hit easily (a 14px dot with a 24px hit area) and light up violet on hover. |
| WF-02 | Workflow picker | v1 | Choose a workflow instead of a single agent when starting a session or work item. |
| WF-03 | Workflow files | v1 | YAML in `.ade/workflows/`, versioned with the code. |
| WF-04 | Templates | v1 | Plan-build-review, fix failing tests, cross-review, spec first, story to pull request. |
| WF-05 | Hand-off packet | v1 | Summary, diff and check output passed between nodes. |
| WF-06 | Run view | v1 | Node status, session per node, time and cost per node. |
| WF-07 | Budgets and stop rules | v1 | Time, turns, loops and cost limits; a run that hits one pauses and asks. |
| WF-08 | Retry from step | v1 | Re-run from any node using its checkpoint. |
| WF-09 | Mixed agents per step | v1 | Different agent or model per node. |
| WF-10 | Manual and event triggers | v1 | By hand, from a terminal command, on a failed check or a ready session. |
| WF-11 | Test a node | v1 | Run one node on sample input. |
| WF-16 | Several inputs and several next steps | v1 | A step may connect to several next steps and receive from several steps. Next steps whose condition matches all run, at the same time; a step with several inputs waits until each input has either arrived or been ruled out (its step took another path), then runs once with the inputs merged (summaries, diffs and check output joined). Steps that use the run's worktree (agents, commands, landing) take turns, so parallel branches never write over each other; gates and connectors run alongside. Several gates can wait for you at once, each with its own decision; the run view says which steps run in parallel. A branch that fails with nowhere to go fails the run once the other branches stop. |
| WF-17 | Round limits on cycles | v1 | A connection that closes a cycle is marked on the canvas (dashed, with its limit) and has a "Maximum rounds" setting: how many times a run may go back round that cycle. The default is 1. When the limit is reached the run pauses until you resume it, which grants the rounds again. A cycle that has a loop step and no limit of its own uses the loop step's limit. The run view shows the rounds used. |
| WF-18 | Several starting points | v1 | A run starts at every step nothing leads into, all at once with the same work item; a connection that closes a cycle does not count, so the first step of a retry cycle can be a start. When every step has an input, the first step listed starts. A step fed by several starts waits for all of them (or for each to be ruled out), as for any join. The canvas marks each start and lines them up in the first column; a step with no connections at all is a start of its own and the editor warns about it. "Start here" only appears where it has an effect: on a cycle no start leads into. |
| WF-12 | Fan-out and join | Later | Parallel nodes with a compare view. |
| WF-13 | Scheduled and external triggers | Later | Schedule, story state, issue label. |
| WF-14 | Shared library | Later | Export and import workflows and skills. |
| WF-15 | Missions | Later | A goal, success criteria and a budget on top of a workflow. |
| SK-01 | Skills on a node | v1 | Attach Agent Skills to any agent node; loaded for that step only. |
| SK-02 | Skill library | v1 | Browse and search repository, personal and installed skills. |
| SK-03 | Skill builder | v1 | Create a skill in a form; ADE writes the `SKILL.md` folder. |
| SK-04 | Draft a skill with an agent | v1 | Describe it or point at a past session; an agent drafts it. |
| SK-05 | Skills manager | v1 | Install a skill once and sync it to all three agents. |

Node types: agent, command, gate, loop, branch, fan-out, connector, land.

## Editor (ED), history and platform (HI), packaging (PK)

| ID | Feature | Phase | Acceptance criteria / description |
| --- | --- | --- | --- |
| HI-12 | Git page and branch graph | v1 | A Git page (Ctrl 9) is built around the repository's branch graph, in the middle: lanes and merges, branch, remote (optional) and tag labels, HEAD, and a list of branches with the session that owns each, where it is checked out, and how many commits it is ahead of or behind the checkout. The selected commit is shown on both sides: on the left its message, author, time, hash (copy), parents (each a link) and changed files with line counts; on the right the selected file's diff against the first parent (inline or side by side). Arrow keys, Page Up and Down, Home and End move through the graph and the details follow. The Inspector has the same graph in a Branches tab, with a larger view. Read-only: ADE's own checkpoint refs are never shown, and nothing here changes the repository. The graph reloads when a session changes state. The graph shows a waiting animation until it has loaded (and says so if loading fails); the commit details wait the same way. |
| ED-01 | Editor | MVP | Monaco with syntax highlighting, file tree, search and go to file for the checkout and every worktree. Saving detects external changes. The file tree is virtualised, with compact folders, indent guides, file-type icons, the session's changes marked on files and counted on folders, a "Changed only" view, a filter that opens the folders it matches in, the editor's file revealed, and WAI-ARIA tree keyboard navigation with type-ahead. |
| ED-02 | Open in my editor | MVP | Opens a worktree in the configured external editor. |
| ED-03 | Language servers | v1 | Diagnostics, hover, go to definition. |
| ED-04 | Instruction files | v1 | Shows which instruction files each agent reads and flags divergence. |
| ED-05 | Lessons | v1 | ADE recognises the user's corrections (the message sent when declining a request, Interrupt and send, review comments sent to the agent, the first prompt after an undo; no model call) and, when the same correction appears in two sessions or to two agents, offers it as a lesson in the user's own words under the newest correction ("Lesson suggested"; Not now, Never suggest this, switchable off in Settings). Review lesson shows the sentence (editable), each occasion with session, agent and date, the route and an optional watch pattern with a rehearsal; nothing is added without Add lesson. Routes: with the first prompt (a "Standing notes from the user" block after the user's words in each new session; switchable per session in New session) or in a marked block of AGENTS.md in the checkout (uncommitted; says which agents read it and offers CLAUDE.md). A matching watch pattern adds one "Lesson not followed" notice per lesson per turn and counts it; nothing is blocked. Settings lists lessons with route, occasions, last sent, times not followed, on/off, Edit and Remove; a first-prompt lesson not sent in 30 days is marked. |
| HI-01 | History | MVP | Every session is stored and can be reopened read-only; it continues when the agent supports `session/load`. |
| HI-02 | Audit log | MVP | Append-only record of agent, version, permission decisions and landing actions per workspace. |
| HI-03 | Usage | MVP | Tokens and cost per session when reported, otherwise "not reported". |
| HI-04 | Limits | MVP | Maximum duration and turn count per session, enforced by ADE. |
| HI-05 | Settings | MVP | Agents, workspace setup, notifications, retention, external editor. No telemetry setting exists because there is no telemetry. |
| HI-06 | History search | v1 | Full-text search across sessions. |
| HI-13 | Delete history | v1 | Wherever ADE keeps history, it can be deleted: ended (landed or discarded) sessions in the Sessions list, one at a time or Delete all, with their events, turns and ADE's own Git refs; finished workflow runs; Run history (CR-15); commands typed in terminals, in Command history; and a smart terminal's finished blocks. Deleting everything asks for a second press within 4 seconds. Live sessions and running workflow runs cannot be deleted. The audit log stays append-only (HI-02) and records that sessions were deleted. |
| HI-07 | Audit export | v1 | JSON export with secrets and local paths redacted. |
| HI-08 | Preview pane | v1 | A built-in browser the agent can drive, with screenshots in the timeline. |
| HI-09 | Built-in agent | Later | A fourth runtime that ADE supplies itself. |
| HI-10 | Debugger, extensions, remote hosts | Later | - |
| HI-11 | Phone companion | Later | Approve and answer from a phone. |
| PK-01 | Installers | MVP | One per-user installer for Windows and an AppImage plus `.deb` for Linux, each carrying the app, host, adapters and terminal layer. |
| PK-02 | First-run setup | MVP | One screen: Git, shells, agents with sign-in state, connectors, sandbox state per agent. |
| PK-03 | Signed self-update | MVP | The app updates itself where the package format supports it and announces new versions where it does not. |
| PK-04 | macOS installer | v1 | Notarised `.dmg`. |
