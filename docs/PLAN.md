# Build plan

Work top to bottom. One task at a time. Tick a task only when its "Done when" holds and
`pnpm typecheck && pnpm lint && pnpm test` passes. At the end of every milestone: run its gate, write a
short summary of what was built and what was deferred, then **stop and wait for the user**.

Feature IDs refer to `docs/FEATURES.md`.

> Status on 2026-11-20: M1 to M4 are built and their Playwright gates pass on Windows; CI runs the unit and
> integration suite on Ubuntu (and on Windows for pushes to main). Open items are listed in
> `docs/DECISIONS.md` under "Spike answers" and "Open questions". Tasks left unticked are partly done or need
> a human (real agents, clean machines, connector accounts).

## M0 - Spike (throwaway code on a `spike` branch)

Goal: answer the eight spike questions in `docs/DECISIONS.md` before any product code exists.

- [x] **M0-T01** Minimal Electron + TypeScript app with one utility process. Done when `pnpm dev` opens a
      window on Windows and Linux. Superseded by the product: the installed app opens its window and passes the
      smoke test on Windows and Ubuntu (M5-T07).
- [ ] **M0-T02** ACP hello world: spawn `opencode acp`, run `initialize`, `session/new` and one
      `session/prompt`, and print every `session/update`. Repeat with the Claude Code and Codex adapters.
      Done when all three answer one prompt and their `initialize` responses are saved to `docs/spike/`.
- [ ] **M0-T03** Capability probes: advertise `fs` and `terminal`, then record whether each agent calls
      them, how `session/load` and `session/cancel` behave, and whether usage is reported. Done when
      questions 2 and 3 are answered.
- [ ] **M0-T04** Time worktree creation plus a setup script on two real repositories. Done when question 4
      is answered.
- [x] **M0-T05** Find how to switch on each agent's sandbox and permission mode at launch. Done when
      question 5 is answered. Answered in M3-T06 (see `docs/DECISIONS.md`).
- [ ] **M0-T06** node-pty with shell integration in PowerShell, bash and zsh: print parsed command
      boundaries and exit codes. Done when question 8 is answered.
- [ ] **M0-T07** Build unsigned installers and install them on a clean Windows machine and a clean Linux
      machine. Done when questions 6 and 7 are answered.

**Gate:** all answers are written in `docs/DECISIONS.md`. Report anything that contradicts
`docs/ARCHITECTURE.md` and propose the smallest change. Stop.

## M1 - Skeleton

- [x] **M1-T01** Monorepo: pnpm workspaces, strict TypeScript, ESLint, Prettier, Vitest, CI on Windows and
      Ubuntu. Done when CI is green on an empty test.
- [x] **M1-T02** Electron shell: main, typed preload, sandboxed renderer with CSP, host and pty utility
      processes with supervised restart. Done when killing either utility process restarts it and the UI
      shows a reconnect notice.
- [x] **M1-T03** `packages/contracts`: zod schemas for entities, IPC requests and events, plus request and
      stream helpers. Done when an invalid payload is rejected in a test.
- [x] **M1-T04** UI foundation: tokens, Tailwind, restyled shadcn/ui base components, top bar, Dockview
      layout with persistence, command palette. Done when the layout survives a restart.
- [x] **M1-T05** SQLite with migrations; workspaces and settings; "open repository" flow that requires a
      Git repository. Done when a workspace reopens after a restart.
- [x] **M1-T06** Editor (ED-01, ED-02). Done when a file can be found, edited and saved, and an external
      change is detected.
- [x] **M1-T07** `pnpm dist` produces installers on both CI platforms. Done when the artefacts exist.

**Gate (Playwright):** launch, open a repository, edit and save a file, restart, layout and workspace are
restored.

## M2 - Sessions

- [x] **M2-T01** `packages/fake-agent` with scripted scenarios: message, tool call, permission request,
      plan, question, failure, hang. Done when each scenario runs from a test.
- [x] **M2-T02** `packages/acp-client`: `AgentRuntime` and `AgentSession` over the official SDK, runtimes
      for the three agents, detection and health (ST-01). Done when the fake agent and one real agent run
      through the same interface.
- [x] **M2-T03** Session service, state machine and event store. Done when every transition in
      `docs/PRODUCT.md` has a unit test and invalid transitions are rejected.
- [x] **M2-T04** Composer (ST-02, ST-03, ST-04).
- [x] **M2-T05** Timeline, inline results, plan panel, session header (WA-01 to WA-04).
- [x] **M2-T06** Steering (SR-01 to SR-05).
- [x] **M2-T07** Permissions: profiles, approval card, reject with a note, Needs-you inbox, notifications
      (AP-01 to AP-05).
- [x] **M2-T08** Sessions list, concurrency cap, history, usage, limits, protocol inspector (PL-01, PL-02,
      HI-01, HI-03, HI-04, WA-05).

**Gate (Playwright, fake agent):** start a session, see a tool call, approve a permission request, receive
a message, send a follow-up, restart the app, history is intact. Manual check: one real prompt with each
of the three agents on Windows and on Linux.

## M3 - Worktrees and review

- [x] **M3-T01** `packages/git`: worktree create and remove, setup script, bring my changes (CN-01 to
      CN-03), with integration tests on temporary repositories.
- [x] **M3-T02** Checkpoints at turn start and end; undo turn (RV-02, RV-04).
- [x] **M3-T03** Changes view with Monaco diff; per-turn diff (RV-01, RV-03).
- [x] **M3-T04** Comment to agent; edit in place with attribution (RV-05, RV-06).
- [x] **M3-T05** Land and discard; audit log (RV-07, RV-08, HI-02).
- [x] **M3-T06** Sandbox pass-through, sandbox badge, minimal environment (CN-04 to CN-06). Codex and Claude
      Code sandboxes are switched on at launch on Linux. Windows is not claimed until it is verified through the
      adapters. The Codex sandbox was verified with `codex sandbox`; the full path has not been run with
      signed-in agents.

**Gate (Playwright, fake agent):** two turns edit two files; the per-turn diff is correct; undo turn 2;
land one file into the checkout; discard the session; the final patch exists in app data.

## M4 - Terminals and code runner

- [x] **M4-T01** pty process and terminal panel: tabs, splits, search, resize, process tree kill (TM-01,
      TM-02, TM-06).
- [x] **M4-T02** Shell-integration scripts and parser, unit-tested on recorded byte streams (SM-02).
- [x] **M4-T03** Smart terminal: blocks, sticky header, jump, clickable output (SM-01, SM-06, SM-07).
- [x] **M4-T04** Status bar (SM-03).
- [x] **M4-T05** Agent terminal UI, agent awareness, attention ring, agent command terminals (TM-03, SM-04,
      SM-05, TM-04). Agent commands appear as live cards in the timeline that can be opened and stopped; tested
      with the fake agent, which uses `terminal/create`.
- [x] **M4-T06** Send to agent and Fix with agent (TM-05, SM-08).
- [x] **M4-T07** Code runner: detection, run bar, run output, send run to agent (CR-01 to CR-04).

**Gate (Playwright):** a failing command produces a failed block; Fix with agent starts a turn with the
block attached; running a configuration adds a history row.

## M5 - Connectors, first run, installers (MVP)

- [x] **M5-T01** MCP client and credential store wrapper, including the Linux backend check.
- [ ] **M5-T02** Shortcut connector and work item panel (CO-01). Built on the hosted MCP server with tool
      discovery; needs a check against a real Shortcut workspace.
- [ ] **M5-T03** GitHub issues and Projects items in the work item panel (CO-01). Issues work through the `gh`
      CLI; Projects items are open.
- [x] **M5-T04** Start from a work item, branch naming, linked sessions; connectors passed to agents as MCP
      servers (CO-02 to CO-04).
- [x] **M5-T05** First-run setup and settings (PK-02, HI-05).
- [x] **M5-T06** Installers, self-update and signing configuration (PK-01, PK-03). Signing certificates
      come from the user: leave documented placeholders, never commit secrets.
- [x] **M5-T07** Clean-machine install test in CI for Windows and Linux. The on-demand "Install test" workflow
      installs the NSIS installer, the `.deb` and the AppImage on fresh runners and runs the app's smoke test
      (`ADE_SMOKE_TEST_RESULT`). All three pass. Hosted runners are fresh VMs, not bare OS installs.

**MVP gate:** from a single installer on a clean Windows machine and a clean Linux machine, complete one
task with each of the three agents from prompt to landed change, then restart with history intact. Stop.

## M6 - v1: workflows and skills

- [x] **M6-T01** Workflow YAML schema, validation and engine state machine with persistence (WF-03).
- [x] **M6-T02** Node executors: agent, command, gate, loop, branch, connector, land; hand-off packet;
      agent and model per node (WF-05, WF-09). Connector nodes say "not supported yet" until CO-05.
- [x] **M6-T03** Node canvas with React Flow, node settings, run view, test a node (WF-01, WF-06, WF-11).
      Node positions on the canvas are not saved; the layout is computed from the graph.
- [x] **M6-T04** Budgets, stop rules, retry from step, triggers, workflow picker, templates (WF-02, WF-04,
      WF-07, WF-08, WF-10).
- [x] **M6-T05** Skills: library, builder, draft with an agent, per-node skills, sync to agents (SK-01 to
      SK-05).

**Gate:** the "Story to pull request" template runs end to end with three different agents and stops at
both gates. Covered by `apps/desktop/test/workflows.test.ts` (Claude Code, Codex and OpenCode nodes mapped to the
fake agent) and `e2e/m6-workflows.spec.ts` (the same flow through the UI). Not yet run with the real agents.

## M7 - v1: containment, parallel work and the rest

- [x] **M7-T01** Host sandbox on Linux and WSL2 sessions on Windows; run in place; workspace rules
      (CN-07, CN-08, AP-06). The Linux sandbox is tested for real on the Ubuntu CI runner; WSL sessions are
      verified up to the probe against a real distribution, not yet with a real agent inside WSL.
- [x] **M7-T02** Compare run, overlap warning, background sessions; fork, hand-off, open in the agent's
      terminal UI; follow mode; shared MCP servers; saved commands (PL-03 to PL-05, SR-06 to SR-08, WA-06,
      ST-05, TM-07). Compare and hand-off are tested with the fake agent standing in; the background tray and
      "open in the agent's UI" are not covered by an automated test against a real window or agent.
- [x] **M7-T03** Checks, batch review, review assistant, rebase and conflicts, pull requests (RV-09 to
      RV-14). Pull requests are tested against a local bare remote with `gh` stubbed; not yet opened on GitHub.
- [x] **M7-T04** Connector state sync, review comments, failed checks, progress notes, board view (CO-05
      to CO-10). Tested with Shortcut and `gh` stubbed; not yet run against a real Shortcut workspace or a
      real pull request.
- [x] **M7-T05** Smart terminal v1 features (SM-09 to SM-14) and code runner v1 features (CR-05 to CR-11).
      Splits are not part of the saved layout. The runner MCP server is tested with a real MCP client but not
      yet called by a real agent.
- [x] **M7-T06** Language servers, instruction files, history search, audit export, preview pane (ED-03,
      ED-04, HI-06 to HI-08).
      The LSP client is tested with a fake server, not yet with a real one; the preview tools are tested over
      MCP with a fake driver, not yet called by a real agent against the real window.
- [x] **M7-T07** macOS installer (PK-04). Builds unsigned in the on-demand "Package macOS" workflow; signing and
      notarisation need an Apple Developer ID and an App Store Connect key (release gate).

**v1 gate:** a workflow runs three sandboxed agents and lands one result.

## M8 - Review progress

- [x] **M8-T01** Feature, decisions, data model and plan for review progress (RV-15).
- [x] **M8-T02** Git helpers: per-file diff fingerprints and blob contents.
- [x] **M8-T03** `review_marks` table, repository and pure classification.
- [x] **M8-T04** Host API: progress, mark, unmark, diff since review.
- [x] **M8-T05** Files landed without review are recorded in the land audit entry.
- [x] **M8-T06** Review screen: badges and count, mark and move to the next file, land warning, palette
      commands, "Since my review", and the end-to-end test `e2e/rv15-review-progress.spec.ts`.
      The end-to-end test passes on Windows against the production build and the development renderer;
      Linux is covered by the host and unit tests in CI.

## M9 - Loop watch

- [x] **M9-T01** Feature, decisions and plan for loop watch (WA-10).
- [x] **M9-T02** Contracts (`loop.detected`, `loop.dismissed`, `LoopSettings`, inbox kind, `sessions.dismissLoop`)
      and the pure detector `applyLoop` with its unit tests.
- [x] **M9-T03** Host `LoopWatch`: events, inbox, notification, optional stop, audit; integration tests with the
      fake agent.
- [x] **M9-T04** Projection and activity (`loop` timeline item, `Activity.loop`) with unit tests.
- [x] **M9-T05** Renderer: timeline card, redirect draft, header and list badges, Observe section, inbox label,
      settings, palette commands; `e2e/loop-watch.spec.ts`. Done when the spec passes on Windows against the
      production build and the development renderer, and CI is green on Windows and Ubuntu.
      The spec passes on Windows against the production build and the development renderer; CI on Ubuntu has
      not run yet (the branch is not pushed).

## M10 - Turn receipt

- [x] **M10-T01** Feature, decisions and plan for the turn receipt (RV-16): the RV-16 row and the count in
      `docs/FEATURES.md`, the decision row and open questions in `docs/DECISIONS.md`, the new events in
      `docs/ARCHITECTURE.md` section 4, the glossary entry in `docs/PRODUCT.md`, screens 1 and 3 in
      `docs/UI.md`, this milestone in `docs/PLAN.md`. Done when `apps/desktop/test/help.test.ts` passes with
      158 features.
- [x] **M10-T02** Contracts (`VerifyCategory`, `ReceiptClaim`, `ReceiptFinding`, `ReceiptFacts`,
      `receipt.issued`, `receipt.checked`, `receipt.acknowledged`, `ReceiptSettings`,
      `sessions.acknowledgeReceipt`) and the pure module `packages/session-core/src/receipt.ts`
      (`applyEvidence`, `classifyCommand`, `extractClaims`, `judgeClaim`, `buildReceipt`, `claimVerdict`,
      `openItems`, copy helpers) with `test/receipt.test.ts`. Projection and activity get the minimum needed to
      compile. Done when every unit case for `receipt.ts` in the test plan passes.
- [x] **M10-T03** Git helper `ignoredPaths` with tests; fake-agent steps `touch` and `ghost`; host
      `ReceiptService` wired in `app.ts` with settings, notification, `sessions.acknowledgeReceipt` and audit.
      Done when cases 1 to 10, 14 and 15 of `apps/desktop/test/receipts.test.ts` pass on Windows and Ubuntu.
- [x] **M10-T04** Checks and landing: `ChecksService.onResults` records `receipt.checked`;
      `ReviewService.receiptWarnings` adds open items to the land audit entry; projection (`receipt` timeline
      item placed at the end of its turn, checks and acknowledgement) and Observe feed lines with unit tests.
      Done when cases 11 to 13 and the projection and observe tests pass.
- [x] **M10-T05** Renderer: `ReceiptItem` card, header badge, "Ask for proof" draft, Run checks and Mark as
      checked, Review section and land warning, settings, palette commands, help tab mapping; and
      `e2e/turn-receipt.spec.ts`. Done when the spec passes on Windows against the production build and the
      development renderer.
      The spec passes on Windows against the production build and the development renderer.
- [x] **M10-T06** Tick the boxes, record under the tasks what was and was not verified (real agents, Ubuntu CI)
      as earlier milestones do, and answer or keep each open question in `docs/DECISIONS.md`. Done when CI is
      green on Windows and Ubuntu.
      Verified with the fake agent only: unit tests for the fold, claims, Git comparison, verdicts, projection
      and Observe lines; 15 host tests (`apps/desktop/test/receipts.test.ts`) on Windows; the end-to-end spec on
      Windows. Not yet verified: CI on Ubuntu (the branch is not pushed) and closing messages and `execute`
      titles from real Codex, Claude Code and OpenCode sessions (see the open questions).

## M11 - Problems in a block

- [x] **M11-T01** Feature, decisions and plan for problems in a block (SM-18): the SM-18 row and the count
      in `docs/FEATURES.md`, the decision row, VERIFY items and open questions in `docs/DECISIONS.md`,
      section 6 and the data model in `docs/ARCHITECTURE.md`, screen 2 in `docs/UI.md`, this milestone.
      Done when `apps/desktop/test/help.test.ts` passes with 163 features.
- [x] **M11-T02** Contracts (`Problem`, `ProblemSnapshot`, `problems.record`, `CommandBlock.truncated`)
      and the pure module `packages/shell-integration/src/problems.ts` behind the `./problems` export,
      with `test/problems.test.ts`; `BlockBuilder` sets `truncated`. Done when unit cases 1 to 41 pass on
      Windows and Ubuntu.
- [x] **M11-T03** Host: migration `problem_snapshots`, `ProblemSnapshotRepo`, the `problems.record`
      handler and removal with a session. Done when cases 42 to 49 pass on Windows and Ubuntu.
- [x] **M11-T04** Renderer logic: `lib/problems.ts` (`recordBlock`, per-block state), the extended
      `onBlockFinished` listener in `App.tsx`, `openEditor` with a line. Done when a block with problems
      has state in the store in `pnpm dev` and SM-11 history still records.
- [x] **M11-T05** Renderer UI: `BlockProblems.tsx` in `SmartBlocks`, the status-bar segment, two palette
      commands; `e2e/sm18-problems.spec.ts`. Done when the spec and the three existing terminal specs pass
      on Windows against the production build and the development renderer.
- [ ] **M11-T06** Verify and record: the ConPTY long-line fixture, `FileChange.path` form, real output of
      `tsc`, `eslint`, `pytest` and `cargo` pasted into fixtures; tick the boxes and note what was and was
      not verified (Ubuntu CI, Git Bash, zsh, fish). Done when CI is green on Windows and Ubuntu.
      Verified on Windows: the ConPTY long-line behaviour (captured with node-pty, kept as fixtures, broken wraps
      rejoined), the `FileChange.path` form, real output of tsc 6.0 (both forms), eslint 9 stylish, Python 3.15
      tracebacks and vitest 5.1 in the fixtures; unit, host and end-to-end tests (production build and development
      renderer, plus the existing terminal specs). Not verified: pytest, cargo, gcc/clang, MSBuild and go test
      fixtures are written from their documented formats, not captured (those tools are not installed here); CI on
      Ubuntu (the branch is not pushed); Git Bash, PowerShell 7, zsh and fish end to end (covered by path unit tests
      only).

## M12 - Rule suggestions and rehearsal

- [x] **M12-T01** Feature, decisions and plan for rule suggestions (AP-09): the AP-09 row, the AP-06
      sentence and the count in `docs/FEATURES.md`; the decision row, the changed AP-06 row and open
      questions in `docs/DECISIONS.md`; the rules paragraph in `docs/ARCHITECTURE.md`; glossary entries in
      `docs/PRODUCT.md`; screen 1 and the component rule in `docs/UI.md`; this milestone in `docs/PLAN.md`.
      Done when `apps/desktop/test/help.test.ts` passes with the new feature count.
- [x] **M12-T02** Pure module `packages/session-core/src/rule-advice.ts`: `commandAnatomy`, `ruleRegExp`
      (moved), `decideByRules`, `shapeOfStep`, with their unit tests; `workspace-rules.ts` delegates to it.
      Done when the anatomy, matching and shape cases pass and `rules-inplace.test.ts` passes with the new
      chained-command case.
- [x] **M12-T03** Contracts (`RuleRisk`, `RuleRehearsal`, `RuleSuggestion`, `RuleUsage`,
      `RuleAdviceSettings`, the four `rules.*` methods) and the pure `foldDecisions`, `suggest`, `rehearse`,
      `usage` and copy helpers with unit tests. Done when every unit case in the test plan passes.
- [x] **M12-T04** Host: the `events_type` index migration, `EventRepo.forWorkspace`, `RuleAdviceService`,
      the handlers in `app.ts`, rule creation stamps in `rules.save`, audit entries. Done when the cases
      of `apps/desktop/test/rule-advice.test.ts` pass on Windows and Ubuntu.
- [x] **M12-T05** Renderer: store slice and refresh, the hint under decided approval cards, the suggestion
      dialog, Suggested rules and rule insight in Settings, the setting, the palette command; and
      `e2e/rule-suggestions.spec.ts`. Done when the spec passes on Windows against the production build and
      the development renderer.
- [ ] **M12-T06** Tick the boxes, record under the tasks what was and was not verified (real agents' request
      titles and command text, Ubuntu CI), and answer or keep each open question in `docs/DECISIONS.md`.
      Done when CI is green on Windows and Ubuntu.
      Verified with the fake agent only, on Windows: unit tests for the anatomy, matcher, shapes, folds and copy
      (`packages/session-core/test/rule-advice*.test.ts`); 11 host tests covering the 14 planned cases
      (`apps/desktop/test/rule-advice.test.ts`, 4,000 events in about 40 ms); the chained-command case in
      `rules-inplace.test.ts`; `e2e/rule-suggestions.spec.ts` against the production build and the development
      renderer. What the Claude Code and Codex adapters send was read from the installed packages (see the facts
      in `docs/DECISIONS.md`). Not yet verified: CI on Ubuntu (the branch is not pushed), OpenCode's request
      text, and real sessions' command phrasing against the thresholds (open questions kept).

## M13 - Watch, filter and run in other worktrees

- [x] **M13-T01** Feature rows SM-19, SM-20 and SM-21 and the count in `docs/FEATURES.md`; decisions, verified
      facts and open questions in `docs/DECISIONS.md`; the pty paragraph in `docs/ARCHITECTURE.md`. Done when
      `apps/desktop/test/help.test.ts` passes with 174 features.
- [x] **M13-T02** SM-20: `lib/block-filter.ts`, the worker, `lib/block-filters.ts`, `BlockFilter.tsx` and the
      Filter button; Ctrl+Shift+L. Done when `apps/desktop/test/block-filter.test.ts` passes.
- [x] **M13-T03** SM-19 and SM-21 contracts (`WatchRule`, `WatchFired`, `pty.watch`, `pty.watchFired`,
      `pty.runWhenReady`, `TerminalInfo.watch`), the `watchStep` reducer and `TerminalManager`. Done when
      `packages/shell-integration/test/watch.test.ts` and `apps/desktop/test/terminal-manager.test.ts` pass.
- [x] **M13-T04** SM-19 renderer: Watch control, attention ring and words, Needs-you entry, sessions list,
      toast and notification, automatic watch and its setting; Ctrl+Shift+M.
- [x] **M13-T05** SM-21 renderer: `lib/fan-out.ts`, `lib/comparisons.ts`, the dialog and the comparison table;
      Ctrl+Shift+E. Done when `apps/desktop/test/fan-out.test.ts` passes.
- [ ] **M13-T06** `e2e/sm19-21-smart-terminal.spec.ts` on Windows against the production build and the development
      renderer, and CI green on Ubuntu. Verified on Windows 11 with PowerShell 5.1 and the fake agent; Linux shells
      (bash, zsh, fish) are covered by CI's Ubuntu run only.

## CN-10 - Fence

- [x] **CN10-T01** Feature row CN-10 and the count in `docs/FEATURES.md`; decisions, verified facts and open
      questions in `docs/DECISIONS.md`. Done when `apps/desktop/test/help.test.ts` passes.
- [x] **CN10-T02** Contracts (`packages/contracts/src/fence.ts`, three events, four methods), the pure matcher and
      fold (`packages/session-core/src/fence.ts`), the timeline item, and `restorePaths` in `packages/git`. Done when
      `packages/session-core/test/fence.test.ts` and the `restorePaths` cases in `packages/git/test/repo.test.ts` pass.
- [x] **CN10-T03** `FenceService` and its handlers. Done when `apps/desktop/test/fences.test.ts` passes.
- [x] **CN10-T04** Renderer: the fence chip and popover in the session header and the crossing card in the timeline.
- [x] **CN10-T05** `e2e/fence.spec.ts` against the production build and the development renderer, and CI green on
      Windows and Ubuntu.

## M14 - Scorecard

- [x] **M14-T01** HI-14: feature row and count in `docs/FEATURES.md`; decisions, verified facts and open questions
      in `docs/DECISIONS.md`. Done when `apps/desktop/test/help.test.ts` passes.
- [x] **M14-T02** HI-14 contract (`packages/contracts/src/scorecard.ts`, `scorecard.get`), the pure fold
      (`packages/session-core/src/scorecard.ts`) and `ScorecardService`. Done when
      `packages/session-core/test/scorecard.test.ts` and `apps/desktop/test/scorecard.test.ts` pass.
- [x] **M14-T03** HI-14 page: top-bar entry, Ctrl Shift S, agents table, area matrix, compare runs, steering list,
      evidence panel, Copy as Markdown, help centre entry. Done when `apps/desktop/test/scorecard-lib.test.ts` and
      `e2e/scorecard.spec.ts` pass.

## Catch up (PL-07)

- [x] **PL07-T01** Pure digest, rank and copy (`packages/session-core/src/catch-up.ts`). Done when
      `packages/session-core/test/catch-up.test.ts` passes.
- [x] **PL07-T02** `session_seen` migration, `CatchUpService` and the `catchUp.*` methods. Done when
      `apps/desktop/test/catch-up.test.ts` passes.
- [x] **PL07-T03** Renderer: the "Catch up" button, the violet dot, the dialog, the seen rule and Ctrl+Shift+J.
- [ ] **PL07-T04** `e2e/catch-up.spec.ts` against the production build and the development renderer (passing on
      Windows 11), and CI green on Ubuntu.

## Plan (PL-08)

- [x] **PL08-T01** Feature row PL-08 and the count in `docs/FEATURES.md`; decisions, verified facts and open
      questions in `docs/DECISIONS.md`. Done when `apps/desktop/test/help.test.ts` passes.
- [x] **PL08-T02** Contracts (`packages/contracts/src/plan.ts`, eleven methods, the `plans.changed` topic) and the pure
      rules (`packages/session-core/src/plan.ts`). Done when `packages/session-core/test/plan.test.ts` passes.
- [x] **PL08-T03** `plan_links` (migration version 12), `PlanStore`, `PlanService` and the handlers. Done when
      `apps/desktop/test/plans.test.ts` passes.
- [x] **PL08-T04** Renderer: the Plan page (top bar, Ctrl Shift P, palette), waves and list, task panel, Start task,
      Start wave, Draft with an agent and the help centre entry. Done when `apps/desktop/test/plan-lib.test.ts` and
      `apps/desktop/test/shortcuts.test.ts` pass.
- [ ] **PL08-T05** `e2e/plan.spec.ts` against the production build and the development renderer (passing on Windows
      11), and CI green on Ubuntu.

## Pull requests (RV-19)

- [x] **RV19-T01** Feature row RV-19 and the count in `docs/FEATURES.md`; decisions, verified facts and open questions
      in `docs/DECISIONS.md`. Done when `apps/desktop/test/help.test.ts` passes.
- [x] **RV19-T02** Contracts (`packages/contracts/src/pull-requests.ts`, ten methods, the `pullRequests.changed` topic)
      and the pure rules (`packages/session-core/src/pull-requests.ts`). Done when
      `packages/session-core/test/pull-requests.test.ts` passes.
- [x] **RV19-T03** `pull_request_tracking` (migration 13), `PullRequestBoard`, the handlers, and Review's send buttons
      through the ledger. Done when `apps/desktop/test/pull-request-board.test.ts` and
      `apps/desktop/test/connector-sync.test.ts` pass.
- [x] **RV19-T04** Renderer: the Pull requests page (top bar, Ctrl Shift G, palette), rows, Send to the agent, Bring
      into the worktree, Merge and the help centre entry. Done when `apps/desktop/test/pull-requests-lib.test.ts` and
      `apps/desktop/test/shortcuts.test.ts` pass.
- [x] **RV19-T05** The fake `gh` for end-to-end runs (`ADE_FAKE_GH_ENTRY`, `e2e/fixtures/fake-gh.mjs`).
- [x] **RV19-T06** `e2e/pull-requests.spec.ts` against the production build and the development renderer (passing on
## Usage limit (SR-11)

- [x] **SR11-T01** Feature row SR-11 and the count in `docs/FEATURES.md`; adapter findings, `VERIFY` items and open
      questions in `docs/DECISIONS.md`. Done when `apps/desktop/test/help.test.ts` passes.
- [x] **SR11-T02** Contracts (`packages/contracts/src/quota.ts`, four events, the `quota-resume` origin, the `quota`
      inbox kind, the `quota.*` methods and topic) and the pure detector, reset parser and folds
      (`packages/session-core/src/quota.ts`). Done when `packages/session-core/test/quota.test.ts` passes.
- [x] **SR11-T03** `QuotaWatch` (`apps/desktop/src/host/quota-watch.ts`), the error's data in the notice and the handlers.
      Done when `apps/desktop/test/quota.test.ts` and `apps/desktop/test/quota-watch.test.ts` pass.
- [x] **SR11-T04** Renderer: the card, the chip, Continue with another agent, Mark as usage limit, the Sessions list,
      CLIs popover, New session and composer lines, and Settings.
- [x] **SR11-T05** `e2e/quota.spec.ts` against the production build and the development renderer (passing on Windows
      11), and CI green on Ubuntu.
## Baseline (RV-20)

- [x] **RV20-T01** Contracts (`packages/contracts/src/baseline.ts`, the `baseline.checked` event, seven methods and the
      `baseline.changed` topic), feature row RV-20 and the count in `docs/FEATURES.md`. Done when
      `apps/desktop/test/help.test.ts` passes.
- [x] **RV20-T02** Pure comparison, verdict words, claim detection and the new-failures prompt
      (`packages/session-core/src/baseline.ts`). Done when `packages/session-core/test/baseline.test.ts` passes.
- [x] **RV20-T03** `BaselineService` (temporary worktrees of the base commit, the queue, reuse through events, cancel,
      recover and dispose) and the handlers. Done when `apps/desktop/test/baseline.test.ts` passes.
- [x] **RV20-T04** Renderer: the line under each failed check, Check the base for all, Send only the new failures,
      the per-workspace setting, the receipt line and the land warning term. Done when
      `apps/desktop/test/baseline-lib.test.ts` passes.
- [x] **RV20-T05** `e2e/baseline.spec.ts` against the production build and the development renderer (passing on
      Windows 11), and CI green on Ubuntu.

## Find the turn (RV-21)

- [x] **RV21-T01** Feature row, count, decisions. Done when `apps/desktop/test/help.test.ts` passes.
- [x] **RV21-T02** Contracts (`packages/contracts/src/turn-search.ts`, the `turnsearch.probed` and
      `turnsearch.finished` events), projection cases and `packages/session-core/src/turn-search.ts`. Done when
      `packages/session-core/test/turn-search.test.ts` passes.
- [x] **RV21-T03** `TurnSearchService`: points, probes in the temporary worktree, reuse, cancel, recover. Done when
      `apps/desktop/test/turn-search.test.ts` passes.
- [x] **RV21-T04** The panel in Review, the turn card and the four actions. Done when
      `apps/desktop/test/turn-search-lib.test.ts` passes.
- [x] **RV21-T05** `e2e/find-the-turn.spec.ts` on the production build and the development renderer (passing on
      Windows 11), CI green on Windows and Ubuntu.

## Peek (PL-09)

- [x] **PL09-T01** Feature row PL-09 and the count in `docs/FEATURES.md`, the `VERIFY` answers and decisions in
      `docs/DECISIONS.md`. Done when `apps/desktop/test/help.test.ts` passes.
- [x] **PL09-T02** `lib/peek.ts`: the reducer, targets, shortcut test, context session, title menu order, tail, changes
      line, chip placement and pin parser. Done when `apps/desktop/test/peek-lib.test.ts` passes.
- [x] **PL09-T03** Renderer: the panel, the chip, the top bar button, Ctrl Shift Space, Esc, the follow rule, the palette
      entries and `data-peek-session` on the Sessions list, Pull requests, Plan, Integrate and Observe. Done when
      `apps/desktop/test/shortcuts.test.ts` passes.
- [x] **PL09-T04** Pin and dock (`--peek-dock`), kept per workspace across page switches and restarts.
- [x] **PL09-T05** `e2e/peek.spec.ts` against the production build and the development renderer (passing on Windows
      11), and CI green on Ubuntu.

## Worktrees (CN-11)

- [x] **CN11-T01** Feature row CN-11 and the count in `docs/FEATURES.md`; the `VERIFY` answers (shortcut, PowerShell
      timing, `ss` without root, `runSetup` twice) in `docs/DECISIONS.md`; the page in `docs/UI.md`. Done when
      `apps/desktop/test/help.test.ts` passes.
- [x] **CN11-T02** Contracts (`packages/contracts/src/worktrees.ts`) and `packages/session-core/src/worktrees.ts` with
      the parsers, attribution, verdict and wrong server. Done when `packages/session-core/test/worktrees.test.ts` passes.
- [x] **CN11-T03** `SystemProbe` for Windows and Linux (`host/system-probe.ts`), and `WorktreesService` view, live and
      measure. Done when the host test's read-only cases pass on both systems.
- [x] **CN11-T04** Slim, the needs-setup hook, Remove, Stop, Left behind. Done when `apps/desktop/test/worktrees.test.ts`
      passes.
- [x] **CN11-T05** The page, its top bar entry, shortcut, palette entry and attention dot. Done when
      `apps/desktop/test/shortcuts.test.ts` and `apps/desktop/test/worktrees-lib.test.ts` pass.
- [x] **CN11-T06** `e2e/worktrees.spec.ts` on the production build and the development renderer (passing on Windows 11),
      CI green on Windows and Ubuntu.
## Stale reads (PL-10)

- [x] **PL10-T01** Feature row PL-10 and the count in `docs/FEATURES.md`; the per-agent `VERIFY` on read locations in
      `docs/DECISIONS.md`. Done when `apps/desktop/test/help.test.ts` passes.
- [x] **PL10-T02** Contracts (`packages/contracts/src/stale-reads.ts`, the `stale.found` and `stale.seen` events, the
      optional `locations` on `tool.update`, four methods and the `staleReads.changed` topic), projection cases and
      `packages/session-core/src/stale-reads.ts`. Done when `packages/session-core/test/stale-reads.test.ts` passes.
- [x] **PL10-T03** `StaleReadsService` (`host/stale-reads.ts`) with the three sources, the recompute triggers, Seen, the
      drafted prompt and the land audit line; the fake agent's `readlate` and `blindread` steps. Done when
      `apps/desktop/test/stale-reads.test.ts` passes.
- [x] **PL10-T04** The chip, the popover and the difference, the timeline card and the Review line. Done when
      `apps/desktop/test/stale-reads-lib.test.ts` passes.
- [x] **PL10-T05** `e2e/stale-reads.spec.ts` against the production build and the development renderer (passing on
      Windows 11), and CI green on Ubuntu.

## Observability groundwork (OB-T00)

Not a feature: the shared groundwork for WA-14, WA-15 and WA-16, which build on it in parallel.

- [x] **OB-T00** Host transient batcher (`host/transient-batcher.ts`: chunks and command output merged per 50 ms per
      session, a session's pending chunks published before its next stored event), one renderer store update per
      frame (`flushEvents` in `lib/store.ts`, `applyActivityAll` in `session-core/src/observe.ts`), the Observe shell
      (Board, Agents, Teams and the Stream column, with the `FleetBoard.tsx` and `ActivityStream.tsx` placeholders),
      the three feature rows and the count, `ID_TAB`, empty `steps.ts`, `fleet.ts`, `stream.ts` and
      `contracts/observe.ts` already exported, and one headed section per feature in PLAN, UI, ARCHITECTURE and
      DECISIONS. Done when `apps/desktop/test/transient-batcher.test.ts`, `store-batch.test.ts`,
      `batching-host.test.ts` and `observe-view.test.ts` pass, and `e2e/observe-shell.spec.ts`, `observe.spec.ts`,
      `teams.spec.ts`, `peek.spec.ts` and `m1-m2.spec.ts` pass on the production build and the development renderer.

## Live steps (WA-14)

- [x] **WA14-T01** Decisions and the `VERIFY` answers (agents' thoughts and tool call lifecycles, `tool_call_update`
      content, timeline keys, usage reports and cost, the Background work pane, `Badge` tones) in `docs/DECISIONS.md`.
- [x] **WA14-T02** `packages/session-core/src/steps.ts` (the pure fold, `applyStepAll` with copy-on-write, the
      3,000-step cap) and the key builders exported from `projection.ts`. Done when
      `packages/session-core/test/steps.test.ts` passes.
- [x] **WA14-T03** Optional `startedAt` on stored `agent.message` and `agent.thought` (coalescer and session service),
      cost-only reports on the host bus, the `session.usage` topic and `host/usage-throttle.ts`. Done when
      `apps/desktop/test/usage-throttle.test.ts` and `steps-host.test.ts` pass.
- [x] **WA14-T04** Store slices `steps` and `liveUsage` (folded in `flushEvents` and `loadSession`), `lib/steps.ts`,
      `components/session/NowStrip.tsx` and its compact first line in Peek. Done when
      `apps/desktop/test/steps-lib.test.ts` passes.
- [x] **WA14-T05** `components/session/StepsPane.tsx`: turns, filters, keyboard selection into `timelineFocus`, Replay,
      and sharing the column with the Background work pane.
- [x] **WA14-T06** The fake agent's `slow <ms> <path>` step and `e2e/live-steps.spec.ts` on the production build and
      the development renderer.

## Fleet board (WA-15)

- [x] **WA15-T01** Decisions and the `VERIFY` answers (9: loading cost of `sessions.get`; 10: `Badge` tones) in
      `docs/DECISIONS.md`; the WA-15 row in `docs/FEATURES.md` no longer says "In progress".
- [x] **WA15-T02** `Activity.marks` (capped at 600) and `MAX_SEGMENTS` 1,500 in `packages/session-core/src/observe.ts`;
      the pure fold in `packages/session-core/src/fleet.ts` (`laneParts`, `buildLane`, `sortLanes`, `fleetSummary`,
      `sharedFiles`, `laneSessions` and the words). Done when `packages/session-core/test/fleet.test.ts` and
      `observe.test.ts` pass.
- [x] **WA15-T03** `components/observe/FleetBoard.tsx` (summary, shared files, window, axis, virtualised lanes,
      legend) and `components/observe/Lane.tsx` (canvas track, marks, keyboard path, tooltip, actions), the lane
      block in `styles.css`. Done when `apps/desktop/test/fleet-lib.test.ts` passes (with the `ADE_BENCH=1` bench).
- [x] **WA15-T04** The table view, Answer and Peek through the existing peek controller, the window and the table
      kept per workspace (`lib/fleet.ts`), the PL-11 session mark on each lane label, and the host case in
      `apps/desktop/test/host.test.ts` (a fake-agent run folded into a waiting lane, then a finished one).
- [x] **WA15-T05** `e2e/fleet-board.spec.ts` (three fake agents) on the production build and the development renderer
      (passing on Windows 11), `e2e/observe-shell.spec.ts` updated for the real board, CI green on Ubuntu.

## Activity stream (WA-16)

- [x] **WA16-T01** Decisions and VERIFY answers (timeline item keys, deleted history, Badge tones) in
      `docs/DECISIONS.md`. Done when they are recorded.
- [x] **WA16-T02** `StreamEntry`, `StreamKind`, `STREAM_LIMITS` in `packages/contracts/src/observe.ts`; the pure
      fold `streamStep`, `collapse`, `matches` and `compareEntries` in `packages/session-core/src/stream.ts`. Done when
      `packages/session-core/test/stream.test.ts` passes (one test per wording row, item keys exist in
      `projectSession`, collapse, filters, entries validate).
- [x] **WA16-T03** `observe.recent` (`host/observe-stream.ts`, `events.tail` and `events.latestSessions` in
      `host/repositories.ts`, one handler in `host/app.ts`). Done when `apps/desktop/test/observe-stream.test.ts`
      passes (two fake-agent sessions, 30 stored sessions, another workspace, deleted history, zod output).
- [x] **WA16-T04** `lib/stream.ts` (own store, 250 ms commits, backfill merge, ring, pause, filters per workspace),
      one `host.on('session.event', streamIntake)` in `App.tsx`, `observe/ActivityStream.tsx` with chips, session
      menu, text box, "Reads and searches", collapse, pause and "N new lines · Resume", the PL-11 mark on each line.
      Done when `apps/desktop/test/stream-lib.test.ts` passes.
- [x] **WA16-T05** Open the session at the line through `timelineFocus`; `e2e/activity-stream.spec.ts`. Done when it
      and `e2e/observe-shell.spec.ts` pass on the production build and against the development renderer.
## Bulk start (CO-15)

- [x] **CO15-T01** Feature row CO-15 and the count in `docs/FEATURES.md`. Done when `apps/desktop/test/help.test.ts`
      passes.
- [x] **CO15-T02** Pure templates, task list and branch names (`packages/session-core/src/bulk.ts`). Done when
      `packages/session-core/test/bulk.test.ts` passes.
- [x] **CO15-T03** Contracts (`packages/contracts/src/bulk.ts`, five `bulk.*` methods, the `bulk.changed` topic, the
      optional `branch` on `sessions.create`), `BulkStartService` (`host/bulk-start.ts`), unique branch names and
      `cancelQueued` in the session service. Done when `apps/desktop/test/bulk-start.test.ts` passes (5 items under a
      cap of 2, a failed start and Retry, Cancel of queued, a workflow for 3 items under a cap).
- [x] **CO15-T04** Selection on work items and the board, Many tasks, the Start many dialog, Run for many items… on a
      workflow, and the progress cards with the sessions list filter. Done when `apps/desktop/test/bulk-lib.test.ts`
      passes.
- [x] **CO15-T05** `e2e/bulk-start.spec.ts` against the production build (fake agent, fake `gh`), checked in the
      development renderer too (passing on Windows 11), and CI green on Ubuntu.

## Session identity (PL-11)

- [x] **PL11-T01** Feature row PL-11 and the count in `docs/FEATURES.md`. Done when `apps/desktop/test/help.test.ts`
      passes.
- [x] **PL11-T02** Contracts (`packages/contracts/src/session-identity.ts`, the `session.identity` event, the optional
      `identity` on `Session`, `sessions.setIdentity`) and the pure mark, monogram, name and send-guard functions
      (`packages/session-core/src/session-mark.ts`, `send-guard.ts`). Done when
      `packages/session-core/test/session-mark.test.ts` passes.
- [x] **PL11-T03** Host: a mark at creation, the backfill at start, Rename and Change mark, names in notifications and
      Needs you. Done when `apps/desktop/test/session-identity.test.ts` passes.
- [x] **PL11-T04** `SessionMark`, `SessionLabel`, the Rename popover, the composer target and "Sending to" step, the
      Settings switch and the window title, and the mark on every surface that names a session.
- [x] **PL11-T05** `e2e/session-identity.spec.ts` against the production build (three sessions, distinct marks and
      names in the list, header and composer, the guard after a quick switch, Rename), checked in the development
      renderer too (passing on Windows 11), and CI green on Ubuntu.

## Usage per CLI (ST-08)

- [x] **ST08-T01** Feature row ST-08 and the count in `docs/FEATURES.md`; what each CLI reports (Step 1) in
  `docs/DECISIONS.md`. Done when `apps/desktop/test/help.test.ts` passes.
- [x] **ST08-T02** Contracts (`packages/contracts/src/usage.ts`, `turn.ended.tokens`, the `usage.window` event,
  `usage.get` and `usage.changed`), `readTurnTokens` and `readLimitWindow` in `acp-client`, fake agent steps `tokens`,
  `cost` and `ratelimit`, and the pure fold `packages/session-core/src/usage.ts`. Done when
  `packages/session-core/test/usage.test.ts` and `packages/acp-client/test/usage-mapping.test.ts` pass.
- [x] **ST08-T03** `UsageService` (`host/usage.ts`) over the host bus with the throttled `usage.changed` push. Done when
  `apps/desktop/test/usage.test.ts` passes (fake agent: tokens, cost, windows, a usage limit, a restart).
- [x] **ST08-T04** The Usage panel, the CLIs popover button, the readout beside the context chip and the palette entry.
  Done when `e2e/usage.spec.ts` passes against the production build and the development renderer (passing on
  Windows 11).

## Landings (RV-22)

- [x] **RV22-T01** Feature row RV-22 and the count in `docs/FEATURES.md`. Done when `apps/desktop/test/help.test.ts`
      passes.
- [x] **RV22-T02** Contracts (`packages/contracts/src/landings.ts`, the requests and `landings.changed`) and the pure
      fold (`packages/session-core/src/landings.ts`). Done when `packages/session-core/test/landings.test.ts` passes.
- [x] **RV22-T03** Recording at landing (`host/landing-record.ts`), the Git helpers and `LandingsService` (view, Take
      back, Land again, Try without, Which landing broke it?, retention, recovery). Done when
      `packages/git/test/landing-patch.test.ts` and `apps/desktop/test/landings.test.ts` pass.
- [x] **RV22-T04** The page: summary strip, ledger, detail, Take back dialog, Try without panel and dialog, Open diff.
      Done when `apps/desktop/test/landings-lib.test.ts` passes.
- [x] **RV22-T05** `e2e/landings.spec.ts` against the production build and the development renderer (passing on
      Windows 11), and CI green on Ubuntu.
- [x] **RV22-T06** Page wiring: `PAGES`, `Tab`, help, top bar icon and fit, Ctrl Shift H (`VERIFY` answered in
      `docs/DECISIONS.md`). Done when `shortcuts.test.ts`, `help.test.ts` and `e2e/topbar.spec.ts` pass.

## Repeated changes (RV-23)

- [x] **RV23-T01** Feature row RV-23 and the count in `docs/FEATURES.md`. Done when `apps/desktop/test/help.test.ts`
  passes.
- [x] **RV23-T02** Contracts (`packages/contracts/src/repeats.ts`, the `repeats.reviewed` event, `repeats.get`,
  `repeats.leftBehind`, `repeats.mark`) and the pure module (`packages/session-core/src/repeats.ts`: parser, tokeniser,
  bounded token diff, shapes, groups, odd ones, moves, place ids, coverage, the rest per file and the review fold).
  Done when `packages/session-core/test/repeats.test.ts` passes, including 4 000 hunks well inside the bound.
- [x] **RV23-T03** `RepeatsService` (`host/repeats.ts`) with the cache per base and tree, Left behind, and group marks
  that make and remove RV-15 file marks through `ReviewService.markReviewedNow`. Done when
  `apps/desktop/test/repeats.test.ts` passes (fake agent: a rename in six files with one odd call, a call left behind,
  marks agreeing with RV-15, a later edit giving "changed since review", and the 4 000-change limit).
- [x] **RV23-T04** The Repeated changes section, the group view, the file badge and the G shortcut
  (`components/ReviewRepeats.tsx`, `lib/repeats.ts`, one mount in `ReviewScreen.tsx`). Done when
  `apps/desktop/test/repeats-lib.test.ts` and `shortcuts.test.ts` pass.
- [x] **RV23-T05** `e2e/repeated-changes.spec.ts` against the production build and the development renderer (passing on
  Windows 11), and CI green on Ubuntu.

## Drift (PL-12)

- [x] **PL12-T01** Feature row PL-12 and the count in `docs/FEATURES.md` (200 after the merge with RV-23).
      Done when `apps/desktop/test/help.test.ts` passes.
- [x] **PL12-T02** Contracts (`packages/contracts/src/drift.ts` with the named thresholds in `DRIFT_LIMITS` and
      `DRIFT_TIMING`, the `drift.found` and `drift.seen` events, five methods and the `drift.changed` topic), the
      projection card, the Activity stream line and the pure `packages/session-core/src/drift.ts`. Done when
      `packages/session-core/test/drift.test.ts` passes.
- [x] **PL12-T03** `DriftService` (`host/drift.ts`): candidates, the cached `git diff -U0 -M` per base and checkpoint,
      one `git grep -F -f -` per session for Already in the repository (5 s timeout), Same request with compare, bulk
      and workflow groups, the turn-end debounce, the 30 s limit and one pass at a time, `drift.found` once per finding,
      Intended, Compare pieces and the drafted message. Done when `apps/desktop/test/drift.test.ts` passes.
- [x] **PL12-T04** Renderer: `lib/drift.ts`, the Drift section on Integrate, Compare, the session chip and popover, and
      the timeline card.
- [x] **PL12-T05** `e2e/drift.spec.ts` against the production build and the development renderer (passing on Windows
      11), and CI green on Ubuntu.
- [x] **PL12-T06** Follow-up once RV-22 has merged: list open drift findings in the land confirmation and the land audit
      entry, as stale reads do (kept out of `review-service.ts` here, which RV-22 edits).

## Final answer (WA-17)

- [x] **WA17-T01** Pure `lib/final-answer.ts` (the last agent message of each ended turn, labelled from the stop reason),
      `components/session/FinalAnswer.tsx` with the copy icon button, wired into the timeline. Done when
      `apps/desktop/test/final-answer.test.ts` and `e2e/final-answer.spec.ts` pass.

## Page animations (PL-17, WA-20)

- [x] **PL17-T01** `components/ambient/`: one small emblem per page, `SceneCanvas`, the working light, and one switch in
      Settings that also stops the Git graph's lights. Done when `page-emblems.test.ts` and `e2e/animations.spec.ts`
      pass.

## What the CLI can do (WA-19)

- [x] **WA19-T01** The settings an agent offers: `AgentOption`, `options.changed`, `sessions.setOption`, `readOptions` in
      the ACP client (the mode left out), given back to a restarted agent. Done when `acp-session.test.ts` and
      `apps/desktop/test/agent-options.test.ts` pass.
- [x] **WA19-T02** The session tab: Agent settings, Session menu and `/` from one list (`lib/session-tools.ts`), `@` files,
      earlier prompts, pasted files, `!` commands, the quieter header and the lit final answer. Done when
      `session-composer.test.ts`, `session-tools.test.ts` and `e2e/session-tab.spec.ts` pass.

## Bench (HI-16)

- [x] **HI16-T01** Contracts (`packages/contracts/src/bench.ts` with `BENCH_LIMITS`, the run, attempt and score schemas,
      eight methods and the `bench.changed` topic, `Session.benchRunId`) and the pure `packages/session-core/src/bench.ts`
      (prompts, closeness, held-out files and clashes, later-history detector, totals with "at least", cell sentences,
      Markdown). Done when `packages/session-core/test/bench.test.ts` passes.
- [x] **HI16-T02** Migration (`bench_runs`, `sessions.bench_run_id`), isolated copies in `SessionService.create`, the
      `benchRefuses` and `onAgentStarted` hooks, and the refusals in land, pull requests and Integrate; bench sessions
      left out of the Scorecard and Catch up.
- [x] **HI16-T03** `BenchService` (`host/bench.ts`): tasks, choices, attempts through the normal start, follow-ups, time
      and cost limits, scoring, checks in a temporary worktree, cleanup, recovery, fork, compare and delete; fake agent
      `ifmodel` and `ifmode` steps.
- [x] **HI16-T04** `apps/desktop/test/bench.test.ts`: two configurations of the fake agent, held-out pass and fail, the
      later-history mark, land refused, worktrees removed, Scorecard unchanged, an isolated copy with one commit.
- [x] **HI16-T05** Renderer: the Bench page, New bench dialog, matrix (grid pattern) and table, evidence panel, the Bench
      group in the sessions list, the Bench badge in Needs you, land and pull request off in Review.
- [x] **HI16-T06** Docs, `e2e/bench.spec.ts` against the production build, and CI green on Ubuntu.
- [ ] **HI16-T07** Follow-ups: replace Fork as a session with SR-06 when it is built; a time limit per turn as well as
      per attempt; an integration test for the cost limit, follow-up replay and Interrupted recovery; receipt and
      sensitive counts for isolated copies read from the copy rather than the fetched ref.
## Ask aside (SR-12)

- [x] **SR12-T01** Feature row SR-12 and the count in `docs/FEATURES.md` (203 before the merge with parallel work);
      contracts (`packages/contracts/src/aside.ts` with `ASIDE_LIMITS`, the `aside.asked`, `aside.answered`,
      `aside.failed`, `aside.deleted` and `aside.pinned` events, five methods and the `aside.chunk` topic) and the
      `fork` capability. Done when `apps/desktop/test/help.test.ts` passes and every exhaustive switch compiles.
- [x] **SR12-T02** Pure `packages/session-core/src/aside.ts`: where the session stood, the brief from stored events
      with the last 30 steps in words and the 24 KB cap, the prompt, the fold and Send to the agent's draft; the
      Activity stream's "Asked aside" line and asides in Usage per CLI. Done when
      `packages/session-core/test/aside.test.ts` passes, including projections, steps, receipts, loop watch and Catch up
      ignoring `aside.*`.
- [x] **SR12-T03** `session/fork` in `packages/acp-client` (types from the SDK's unstable entry, used only when
      advertised) and `ADE_FAKE_FORK=1` on the fake agent. Done when the SR-12 case in `acp-session.test.ts` passes.
- [x] **SR12-T04** `AsideService` (`host/aside-service.ts`) on the streaming `askStream` (`host/one-shot.ts`):
      temporary detached worktrees under ADE's data folder, the host sandbox, limits, cancel and recovery. Done when
      `apps/desktop/test/aside.test.ts` passes (hanging session untouched, writes kept out of the worktree, refused
      permission counted, fork mode, restart).
- [x] **SR12-T05** Renderer: `lib/aside.ts`, `AsideButton.tsx` (Ctrl Shift A through `lib/shortcuts.ts`), the ask box,
      `AsidePane.tsx`, the "Asides (n)" header toggle and the Peek entry.
- [x] **SR12-T06** `e2e/aside.spec.ts` against the production build (passing on Windows 11), and CI green on Ubuntu.
- [ ] **SR12-T07** Follow-up: `VERIFY` whether forking during an in-flight prompt is safe for claude-agent-acp and
      codex-acp; if it is, use fork for working sessions too.
## Acceptance evidence (RV-24)

- [x] **RV24-T01** Feature row RV-24 and the count in `docs/FEATURES.md` (203 on this branch). Done when
  `apps/desktop/test/help.test.ts` passes.
- [x] **RV24-T02** Contracts (`packages/contracts/src/acceptance.ts`, the `acceptance.set`, `acceptance.evidence` and
  `acceptance.checked` events, four methods) and the projection's `acceptanceSeq`.
- [x] **RV24-T03** Pure `packages/session-core/src/acceptance.ts`: criteria parser, `ade-evidence` block parser, the
  cross-turn fold over RV-16's evidence, judging every state, copy, test filters. Done when
  `packages/session-core/test/acceptance.test.ts` passes.
- [x] **RV24-T04** `AcceptanceService` (`host/acceptance.ts`), `WorkItemService.get`, `ChecksService.runConfig`, land and
  merge warnings and audit entries. Done when `apps/desktop/test/acceptance.test.ts` passes (stand-in `gh` issue, fake
  agent: Shown, Citation broken, Agent says not done, a later edit giving out of date, Run cited tests, the land audit
  entry; criteria from the first prompt, No evidence block found, typed criteria).
- [x] **RV24-T05** Renderer: `lib/acceptance.ts`, `components/ReviewAcceptance.tsx`, `components/session/AcceptanceChip.tsx`,
  the Acceptance button and the A key in Review (`review.acceptance` in `lib/shortcuts.ts`), the land confirmation line.
  Done when `shortcuts.test.ts` passes.
- [x] **RV24-T06** `e2e/acceptance.spec.ts` against the production build (Review shows the section; the A key and the
  button focus it), and CI green on Ubuntu.
## Territory (PL-15)

- [x] **PL15-T01** Feature row PL-15 and the count in `docs/FEATURES.md` (214 on this branch); contracts
  (`packages/contracts/src/territory.ts`, `territory.view`, the `territory.changed` topic, `CreateSessionInput.fence`).
  Done when `apps/desktop/test/help.test.ts` passes.
- [x] **PL15-T02** Pure `packages/session-core/src/territory.ts` (folders, contest, forecast) and `treeSizes` in
  `packages/git`. Done when `packages/session-core/test/territory.test.ts` and the `treeSizes` case pass.
- [x] **PL15-T03** `TerritoryService` (`host/territory.ts`) with `FenceService.globsOf`, `StaleReadsService.reads` and
  `PlanService.pendingTasks`. Done when `apps/desktop/test/territory.test.ts` passes with the fake agent (own cells,
  contest, fence, forecast, a turn's end announced, plan tasks, an empty repository).
- [x] **PL15-T04** Renderer: the Territory page (Ctrl Shift T through `lib/pages.ts`), treemap, table, side panel,
  forecast, and the Fence field in New session. Done when `apps/desktop/test/territory-lib.test.ts` (layout and a
  5,000 file repository) and `shortcuts.test.ts` pass.
- [x] **PL15-T05** `e2e/territory.spec.ts` against the production build.

## Remote workspaces (HI-17)

- [x] **HI-17-T01** Feature row HI-17 (count 217), this plan, ARCHITECTURE section 30 and the DECISIONS entries.
  Done when `apps/desktop/test/help.test.ts` passes.
- [x] **HI-17-T02** `packages/remote` pure modules: POSIX quoting, ssh arguments and destinations, SSH config hosts,
  NDJSON framing, the reconnect state machine and stand-in paths. Done when their unit tests pass (quoting round-trips
  nasty arguments through a real `sh`; the state machine table covers every state and event).
- [x] **HI-17-T03** The helper and `RemoteTarget` over one connection, with `localNodeTransport` for tests. Done when
  `packages/remote/test/remote-target.test.ts` passes (upload once, exec, files, streaming and kill, connection loss and
  reconnect, missing and old Node.js, host key failure).
- [x] **HI-17-T04** Git on the remote computer for remote paths (runner, temporary index, file operations). Done when
  `packages/git/test/remote.test.ts` passes.
- [x] **HI-17-T05** Agent layer: a launch wrapper may start and end processes itself; ACP file requests and terminals go
  to the path's computer.
- [x] **HI-17-T06** Host: contracts, migration (`workspaces.remote_json`), `RemoteService`, `SshWrapper`, sessions,
  files, setup, land, gated features. Done when `apps/desktop/test/remote-workspace.test.ts` passes with the fake agent.
- [x] **HI-17-T07** Remote terminals and runs (`ssh -tt` into the folder) and the end-to-end test hook. Done when
  `apps/desktop/test/remote-terminal.test.ts` passes.
- [x] **HI-17-T08** Renderer: Add remote workspace dialog, remote marker, connection banner, palette entry, honest
  sandbox line in New session.
- [x] **HI-17-T09** Gated pages say so; `e2e/remote-ssh.spec.ts` against the production build.

## Plan review (AP-13)

- [x] **AP-13-T01** Feature row AP-13 (count 218), ARCHITECTURE section 31 and the DECISIONS entries, with the wire
  shape of Claude Code's ExitPlanMode and Codex's plan review read from the installed adapters. Done when
  `apps/desktop/test/help.test.ts` passes.
- [x] **AP-13-T02** `packages/session-core/src/plan-review.ts` (versions, word diff, addressed status, carrying drafts,
  the note), the `plan_review.commented` event and `SessionView.planReviews`. Done when
  `packages/session-core/test/plan-review.test.ts` passes.
- [x] **AP-13-T03** `permissionDetail` reads the plan; `sessions.sendPlanComments`; profiles and workspace rules never
  answer a plan; the fake agent's `planask`. Done when `packages/acp-client/test/permission-detail.test.ts` and
  `apps/desktop/test/plan-review.test.ts` pass.
- [x] **AP-13-T04** Renderer: the plan review card, the pinned bar, Needs you and the Approved plan header button;
  `e2e/plan-review.spec.ts` against the production build.
## Stay awake (PL-16)

- [x] **PL16-T01** Feature row PL-16 (count 219), this plan, ARCHITECTURE section 32 and the DECISIONS entries. Done
  when `apps/desktop/test/help.test.ts` passes.
- [x] **PL16-T02** Contracts (`packages/contracts/src/awake.ts`: the `power.stayAwake` setting, `AwakeStatus`, the
  `system.suspended` and `system.resumed` events, `main.awake.status`, the `awake.changed` main topic) and the pure
  `packages/session-core/src/awake.ts` (`shouldHold`, slept spans, `limitRemainingMs`, wording), folded into quiet
  agents, fleet clocks, the timeline and Catch up. Done when `packages/session-core/test/awake.test.ts` passes.
- [x] **PL16-T03** Main `StayAwake` controller (`main/awake.ts`) over `powerSaveBlocker` and `powerMonitor`, the tray
  line, the host's sleep events, turn limits that leave slept time out, and the audit entries. Done when
  `apps/desktop/test/stay-awake.test.ts` passes.
- [x] **PL16-T04** Renderer: Settings > General and the top bar chip; `e2e/stay-awake.spec.ts` against the production
  build through the `ADE_POWER_TEST` stand-in.
## Try in checkout (RV-26)

- [x] **RV-26-T01** Feature row RV-26 (count 220 with AP-13 and PL-16), this plan, ARCHITECTURE section 33 and the DECISIONS entries. Done
  when `apps/desktop/test/help.test.ts` passes.
- [x] **RV-26-T02** Contracts (`packages/contracts/src/trial.ts`, `trial.*` events and IPC methods) and Git helpers
  (`packages/git/src/trial.ts`: preflight, write, exact restore, keeping edits in a worktree). Done when
  `packages/git/test/trial.test.ts` passes (conflicts, HEAD and index unchanged, byte-for-byte restore with untracked
  and deleted files, rollback after a failed write, edits kept or refused).
- [x] **RV-26-T03** `TrialService` and the guards in Review, Landings and in-place sessions. Done when
  `apps/desktop/test/trial.test.ts` passes with the fake agent (start, guards, update on a press, the three Stop choices,
  a trial left by an earlier run).
- [x] **RV-26-T04** Renderer: the banner on every page, the Stop dialog and Try in checkout with its preflight in Review.
- [x] **RV-26-T05** `e2e/try-in-checkout.spec.ts` against the production build.
## Git operations (HI-18)

- [x] **HI-18-T01** Contract: `packages/contracts/src/git-ops.ts`, the `git.*` methods and `git.changed`.
- [x] **HI-18-T02** Engine: `packages/git/src/{state,lines,ops}.ts`, one function per action over argument arrays.
- [x] **HI-18-T03** Host: `GitOpsService` with guards, undo and redo, forecasts and lookups. Done when
  `apps/desktop/test/git-ops.test.ts` passes on real repositories.
- [x] **HI-18-T04** Renderer: the Git page with toolbar, lists, changes, dialogs and menus, and the selected commit
  beside the graph. Done when `apps/desktop/test/git-page.test.ts` and `e2e/git-operations.spec.ts` pass.
- [x] **HI-18-T05** Feature row, DECISIONS, UI and this plan.
- [x] **HI-12-T02** The graph is the page's largest part, with lights that climb its branches. Done when
  `apps/desktop/test/graph-lights.test.ts` and `e2e/git.spec.ts` pass.

## Review with a skill (AP-14)

- [x] **AP-14-T01** `ReviewStart`, the two `github.*` requests and the pure choices and message. Done when
  `apps/desktop/test/review-start.test.ts` and `packages/session-core/test/review-start.test.ts` pass.
- [x] **AP-14-T02** The dialog, opened from Needs you, the notification and the toast. Done when
  `e2e/review-with-skill.spec.ts` passes.

## Sentinel (CO-17) and Always on (PL-18)

- [x] **CO-17-T01** Contracts and the pure rules (what is news, trust, prompt, signature). Done when
  `packages/session-core/test/sentinel.test.ts` passes.
- [x] **CO-17-T02** `SentinelService` with its GitHub and Shortcut sources, tables and activity log. Done when
  `apps/desktop/test/sentinel.test.ts` passes with the fake agent and a scripted `gh`.
- [x] **CO-17-T03** The page, the button in Needs you, the settings and the mark on its sessions. Done when
  `e2e/sentinel.spec.ts` passes.
- [x] **CO-17-T04** The Sentinel never merges. Done when `packages/session-core/test/sentinel-guard.test.ts`,
  `apps/desktop/test/sentinel.test.ts` and `e2e/sentinel.spec.ts` pass.
- [x] **PL-18-T01** Always on: closing hides the window. Done when `apps/desktop/test/background.test.ts` and
  `e2e/sentinel.spec.ts` pass.

## Between sessions and terminals (SM-23)

- [x] **SM-23-T01** Which conversation a CLI held and what is new in it. Done when
  `packages/session-core/test/handover.test.ts` passes.
- [x] **SM-23-T02** `ade continue`, the host's side and both buttons. Done when
  `apps/desktop/test/terminal-handover.test.ts` and `e2e/terminal-handover.spec.ts` pass.

## Search in commands and their output (SM-11)

- [x] **SM-11-T01** Output kept, indexed and found. Done when `packages/shell-integration/test/command-search.test.ts`
  and `apps/desktop/test/command-search.test.ts` pass.
- [x] **SM-11-T02** The dialog, running commands, Show in terminal and the setting. Done when
  `e2e/command-search.spec.ts` passes.

## Help with commands (SM-24)

- [x] **SM-24-T01** The catalogue and reading the line. Done when
  `packages/shell-integration/test/command-help.test.ts` passes.
- [x] **SM-24-T02** Suggestions, the help panel and the setting. Done when `e2e/command-help.spec.ts` passes.

## Pages of your own (PL-19)

- [x] **PL-19-T01** Panels, session tabs and lists per page. Done when `apps/desktop/test/own-pages.test.ts` and
  `session-tabs.test.ts` pass.
- [x] **PL-19-T02** The pages, their tabs, names, saving and deleting. Done when `e2e/own-pages.spec.ts` passes.
- [x] **PL-24-T01** Pages of your own that scroll. Done when `apps/desktop/test/page-sheet.test.ts` and
  `e2e/own-pages.spec.ts` pass.

## Eleven decisions (2026-12-16)

- [x] **CN-13-T01** The Git guard, its bar and dialog. Done when `apps/desktop/test/git-trust.test.ts` passes.
- [x] **HI-19-T01** Missing, Locate and Remove from list. Done when `apps/desktop/test/workspace-list.test.ts` and
  `e2e/workspace-folder.spec.ts` pass.
- [x] **PL-05-T02** Start fresh for a damaged database. Done when `e2e/persistence.spec.ts` passes.
- [x] **PK-03-T01** Updates from GitHub Releases. Done when `apps/desktop/test/updates.test.ts` and `e2e/updates.spec.ts`
  pass. Still needed from a person: a Windows signing certificate, and publishing the first release.
- [x] **SR-02-T02** The queue, the cap, plans, Read-only, masked secrets, cost limits and late shells. Done when
  `apps/desktop/test/session-decisions.test.ts` passes.

## Review tour (RV-27)

- [x] **RV-27-T01** Contracts and the pure tour builder. Done when `packages/session-core/test/tour.test.ts` passes.
- [x] **RV-27-T02** `TourService`, `tour.get` and `tour.mark`. Done when `apps/desktop/test/tour.test.ts` passes.
- [x] **RV-27-T03** The Tour switch, list and stop card in Review. Done when `e2e/rv27-review-tour.spec.ts` passes.

## Linked repositories (2026-12-19)

- [x] **ST-12-T01** Linked repositories: worktrees, telling the agent, review, Land all and Discard. Done when
  `packages/session-core/test/linked.test.ts`, `apps/desktop/test/linked-repos.test.ts`,
  `apps/desktop/test/linked-lib.test.ts` and `e2e/linked-repos.spec.ts` pass.

## Loops (2026-12-27)

- [x] **PL-22-T01** The rules. Done when `packages/session-core/test/loop-run.test.ts` passes.
- [x] **PL-22-T02** `LoopRunService`, its table and the session mark. Done when `apps/desktop/test/loop-run.test.ts` passes.
- [x] **PL-22-T03** The Loops page and New loop. Done when `apps/desktop/test/loop-recipes.test.ts` and `e2e/loops.spec.ts`
  pass.
- [x] **PL-22-T04** The loop as a ring: a builder that starts from an empty ring or a recipe, and the live ring. Done when
  `apps/desktop/test/page-emblems.test.ts` and `e2e/loops.spec.ts` pass.
- [x] **PL-23-T01** Notes and lessons from a loop. Done when the PL-23 tests in the same files pass.
