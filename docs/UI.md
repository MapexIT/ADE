# UI

ADE has one theme: dark. There is no light mode and no theme switch. The look is calm: few panels at once,
detail on demand, soft borders, short motion.

## Tokens (CSS custom properties in `packages/ui/tokens.css`)

Three colours only: black, white and violet. Greys are mixes of black and white with a hint of violet. "Needs you" is the violet at
its brightest on a filled tint; danger is white, bold and outlined. Canvas libraries (xterm.js, Monaco, React
Flow) read the same values from `packages/ui/src/palette.ts`.

| Token | Value | Use |
| --- | --- | --- |
| `--bg` | `#07070B` | App ground |
| `--surface` | `#0E0E14` | Panels, bars, cards |
| `--surface-raised` | `#191922` | Hover, raised controls |
| `--surface-sunken` | `#040407` | Terminals, code, canvas, inputs |
| `--line` | `#272438` | Hairlines and borders |
| `--line-strong` | `#443F5E` | Hovered borders |
| `--line-control` | `#716C86` | Borders that identify a control: inputs, text areas, selects (3.6 to 3.9:1, WCAG 1.4.11) |
| `--ink` | `#FAFAFA` | Primary text |
| `--ink-muted` | `#A1A1AA` | Secondary text |
| `--accent` | `#8B5CF6` | Selection, focus ring, indicators, fills (not text on a surface: 3.8 to 4.5:1) |
| `--accent-strong` | `#7C3AED` | Primary button fill (white text, 5.7:1) |
| `--accent-hover` | `#6D28D9` | Primary button hover (white text, 7.1:1) |
| `--accent-tint` | `#1D1530` | Selected backgrounds |
| `--accent-soft` | `#C4B5FD` | Violet text and links on any surface or tint, success |
| `--attention` | `#DDD6FE` | Needs you, waiting |
| `--attention-tint` | `#261B44` | Attention backgrounds |
| `--attention-line` | `#A78BFA` | Attention borders and rings |
| `--danger` | `#FFFFFF` | Failure text (bold) |
| `--danger-tint` | `#1F1F24` | Failure backgrounds |
| `--danger-line` | `#E4E4E7` | Failure borders |
| `--radius` | `4px` (cards 6px, small 3px) | Corners |

Futuristic layer (UI-F1): `apps/desktop/src/renderer/src/futuristic.css` holds the decoration. `ade-beam`: a violet
line of light under the top bar and page headers. `ade-grid`: a fine grid that fades out behind empty states and page
headers. `ade-corners`: corner marks on dialogs and empty-state tiles; a dialog's marks move out in 200 ms as it opens
(still under reduced motion). Buttons, the selected tab and pop-ups carry a soft violet glow and a thin light along
their top edge; section labels are in JetBrains Mono. It is decoration only: it takes no space, catches no clicks, says
nothing, and never sits behind long text, code or terminals.

Icons: lucide-react, next to the words of a control (never instead of them, except a labelled icon button). One
scale (UI-R4, Fluent 2: use icons at their designed sizes): 16 px (`size-4`) in every button, menu, tab and list row;
14 px (`size-3.5`) only inside chips and badges with 11 to 12 px text; 20 px (`size-5`) only in empty-state tiles.
lucide's default stroke (2) everywhere; the one exception is the Observe phase tile (`PhaseGlyph`, a 12 px glyph at 2.5
in a 16 px tile). Size never carries emphasis: variant and weight do.

Targets (UI-R4, WCAG 2.2 SC 2.5.8 and 2.5.5): controls are at least 36 px tall in dense toolbars and 44 px elsewhere;
never force a button below that with `!min-h-*`. Top-bar tabs and More are 36 px. A chip that is a button may look 24 px
tall when its hit area reaches 32 px or more (a transparent `::before`, as Material's "glyph smaller than the hit area"),
with enough gap that hit areas never overlap.

Type: Inter for UI (13px base, 16px section titles), JetBrains Mono for code and terminals (12 to 12.5px).
Spacing in steps of 4px. Controls are at least 36px tall in dense toolbars and 44px elsewhere.

Colour never carries meaning alone: every state also has a word (Waiting on you, Failed, Sandboxed).

Contrast (UI-R1): text reaches 4.5:1 and control borders, state indicators and the focus ring 3:1 against what they
sit on (WCAG 2.2 SC 1.4.3 and 1.4.11). Violet text is `--accent-soft`, never `--accent`; `--line` stays a quiet hairline
between panels, and a border that is the only edge of a control uses `--line-control`. Code comments and line numbers
use `palette.inkDim` (`#8A8A94`, 5.1:1 or more). `packages/ui/test/contrast.test.ts` checks every documented pair.
APCA (the WCAG 3 candidate) is a second check for dark UI, not the pass rule.

## Motion presets

Every animation runs 120 to 200 ms, eases out and stands still under reduced motion. CSS uses the tokens; Motion
components use `apps/desktop/src/renderer/src/lib/motion.ts`, which carries the same values. `main.tsx` wraps the app
in `MotionConfig reducedMotion="user"`, and the CSS tokens drop to 0 ms under `prefers-reduced-motion`.

| Preset | CSS | Motion (`lib/motion.ts`) | Use |
| --- | --- | --- | --- |
| Fast, 120 ms | `--motion-fast` | `transition.fast`, `DURATION.fast` | Exits, tooltips, closing dialogs |
| Base, 160 ms | `--motion` | `transition.base`, `DURATION.base` | Hover and press, folds, panes fading in |
| Slow, 200 ms | `--motion-slow` | `transition.slow`, `layoutTransition`, `meter` | Opening dialogs, sliding indicators, layout moves, meters |
| Ring | | `ringSpring` | Only the steps on the ring of a loop (PL-22), which travel far: a spring that settles in about half a second |
| Curve | `--ease` (`cubic-bezier(0.2, 0.8, 0.2, 1)`) | `EASE_OUT` | Everything |

| Pattern | How |
| --- | --- |
| Page switch | `pageIn` (fade and rise 4 px) on every page but Sessions; the Sessions workspace stays mounted and fades in (`ade-fade-in`) |
| Dialogs and popovers | `ade-overlay`, `ade-dialog`, `ade-pop` and `ade-tip` classes on the Radix parts (fade and lift; popovers that open above rise from below) |
| List items | `listItem` with `AnimatePresence` and `layout="position"`: toasts, Needs-you items, session cards (which also slide to their new group) |
| Timeline entries | `ade-item-in` (fade and rise 4 px) once, only for entries that arrive while the timeline is open; never on streaming text |
| Folds | Every `<details>` opens and closes its content height in 160 ms (`::details-content`); disclosure chevrons turn in 150 ms |
| Indicators | `Tabs` has one underline that slides to the selected tab; the top bar's selected page pill slides with `layoutId` |
| Press | `Button` scales to 0.97 while pressed (not under reduced motion); cards ease their border and background on hover |
| Loading | `Spinner` in busy buttons, `Waiting` for loading lines, `Skeleton` (still, fades in after 150 ms) where a pane would otherwise flash empty |
| Live progress (GN-03, WF-19) | The step at work: `ade-live-edge` (a turning violet edge) on a trajectory node, `ade-step-running` (a breathing glow) on a canvas step, `ade-strip-now` on its strip button, and a flowing connection into it (`ade-flow` in the trajectory, `ade-edge-live` on the canvas). A node that arrives while its graph is on screen grows in (`ade-node-in`, scale 0.92 and fade, 160 ms); a new connection fades in (`ade-edge-in`). State changes ease border, background and opacity in 160 ms. The canvas pans to the step at work in 200 ms. Under reduced motion none of it moves: the live connection is solid and thicker, and the words (Now, Running, Waiting for you) carry the state |

Never animate each streaming token, never animate a property that moves other content (use transform and opacity),
and do not add other loading animations.

## Shared layout

- `PageHeader` (`@ade/ui`): the bar at the top of a page, 56 px high with a 16 px gutter, the page title as `h1`
  (16 px semibold, truncated), an optional description (wraps to at most two lines), `meta` (badges and
  pickers after the title) and `actions` (dense buttons on the right). Every page has one, with the page's icon from the top bar (UI-L1).
- `EmptyState` (`@ade/ui`): centred in its area, icon tile, title (an `h2`, or `level` 3 or 4), one sentence and the
  one next action. Every "no repository open" state offers "Open a repository" (`OpenRepositoryButton`); the empty
  Inspector reads "Select a session" (UI-R7).
- `Skeleton` (`@ade/ui`): a still title bar and lines, for a pane that loads.
- Scroll areas: rows in lists and trees (`treeitem`, `option`, `row`, `gridcell`) draw their focus ring inside
  (`outline-offset: -2px`), so a scroll area never clips it. A checkbox or radio never shrinks beside a long label.

Layout rules (UI-L1), for every page:

- **One side column width**, `--rail` (300 to 360 px, 21% of the window): left and right columns use it alike
  (`w-(--rail)`), so a page with both is symmetrical. The Sessions page starts with equal Sessions and Inspector panels.
- **One inset**, 16 px: pages, side columns, toolbars and tab rows (the first tab's words start at 16 px).
- **Content fills the width.** No page caps its width; only running text does (a guide or a form, centred).
- **A side column is there only when it has something to show.** In Workflows the settings column opens with a selected
  step, connection or problem; until then one line under the canvas says what the workflow does.
- **A row of tabs draws one line over its full width**, with the actions on the same row (`Tabs` with `line={false}`).
- Buttons stacked in a side column are as wide as the column.

## Layout

A Dockview workspace with a fixed top bar:

- Top bar: ADE wordmark, workspace switcher, the core page tabs with icon and name (Sessions, Sentinel, Observe, Work items, Git, Plan),
  the open page as one more tab when it is not a core page, and a labelled "More" menu with every other page (Work
  items, Workflows, Skills, Terminals, Observe, Integrate, Scorecard, Pull requests, Worktrees, Landings, Bench,
  Territory), each with its icon, name and shortcut and the open page ticked; then the Peek button, Needs-you button with a count, command
  palette (Ctrl K), and the coding CLIs button ("2/4 ready") whose popover lists Codex, Claude Code, OpenCode and
  Gemini CLI in that order.
- The page tabs fill the bar (UI-R8): the `Main` nav takes all the width between the workspace switcher and the
  right-hand group, and every tab, More included, grows from its own width with its icon and name centred, so there is
  no empty gap at any width. Tabs grow but never shrink below their content, so the fit below still measures their
  natural widths; the selected pill fills the selected tab and slides with it. `e2e/topbar.spec.ts` checks that no
  more than the 12 px gap is left after the tabs.
- Pages of your own (PL-19, `components/own-pages/`): after the More menu, a vertical `--line-strong` divider, then up to three
  tabs (the open one always) and a plus, which is a menu once there is a page. Icon: the first letter in an 18 px dashed
  `--accent-soft` frame; name in italics, cut at 128 px. The names go at fit level 3, the tabs but the open one at level 4.
  The page has a 48 px header: icon, name, a dashed Your page pill, its small animation, Rename and Delete. Empty, it offers
  one button per kind of panel.
- Scrolling pages of your own (PL-24, `PageSheet`, `PageScroll`): before Rename, Page size reads Fits or Scrolls and opens a
  menu with both choices, Height and Width (Auto, 1.5, 2, 3 windows) and Go to. The map left of it is at most 120 x 36 px:
  panels in `--line-strong`, the part in sight framed in violet; it is hidden from screen readers, as Go to does the same.
  Edges with more behind them have a 20 px violet shade. Below 1,100 px "The panels are tight." goes and its button stays.
- The top bar never hides a control. Every page tab and button is on screen and uncovered at every window width from
  the 960 px minimum, with the peek open or pinned. The bar fits itself in steps (`lib/topbar-fit.ts`): the words on the right-hand
  buttons go first (their counts stay), then the page names (the More menu keeps its word longer), then space, and
  last the workspace name. Words
  that go stay in the tooltips and accessible names. The page tabs never scroll. The bar sits above the peek and its
  chip and below modal dialogs. `e2e/topbar.spec.ts` checks it at 960, 1024, 1280, 1440 and 1920 px.
- Left: sessions list grouped as Needs you, Working, Ready for review, Done. Cards are neutral (raised surface, `--line`
  border); the selected card has the violet edge and tint, and a Needs-you card the attention tint with a bell and its
  state word in semibold (UI-R3).
- Centre: the active surface (timeline, diff, canvas, terminal, runner).
- Right: inspector for the selection (changes, file tree, node settings, checkpoints).
- Bottom: terminal panel, collapsible, with tabs and splits. With no terminal it shrinks to one slim bar ("Terminals · none in this worktree yet" and New terminal) and grows back when one opens.

Default to three visible regions at most. Everything else opens on demand and remembers its place.

## Screens (see the wireframe canvas for each)

| # | Screen | Purpose |
| --- | --- | --- |
| 1 | Main workspace | Sessions list, peek panel (PL-09), timeline with plan, approval card, rule suggestion under a decided approval, turn receipt, context chip in the session header with its popover, stale-reads chip, popover and card (PL-10), compaction card and Fresh start dialog (WA-13), usage limit card, resume chip and Continue with another agent dialog (SR-11), composer (Chat or Board, generation method), background work pane beside the timeline (WA-12: Sub-agents tree and Background tasks list with live status, then the selected one's prompt or command, activity or live output, and summary), inspector, terminal strip |
| 2 | Smart terminal | Terminal list, command blocks, problems with new, still there and fixed, suggested command, status bar, agent terminal with attention ring, Background work button while Claude Code runs (WA-12), Telegram alerts button in smart PowerShell and bash terminals (SM-22), plain terminal |
| 3 | Review and land | Sensitive changes (RV-18) and Repeated changes (RV-23) above the changed files, changed files with a shield on flagged ones, per-turn selector, side-by-side diff with a margin mark on flagged lines, comment to agent, review assistant, receipts to check, checks with the baseline line and Find the turn under each failed check (RV-20, RV-21), landing actions |
| 4 | Workflow canvas | Node palette, skills list, node graph, run strip, node settings with skills |
| 5 | Work items and new session | Shortcut and GitHub items by state, new-session form with a preview of what is sent; tick boxes, "Select all" per column, the sticky "N selected" bar and the Start many dialog (CO-15) |
| 6 | First-run setup | Git, shells, agents, connectors, sandbox state per agent |
| 7 | Skill builder | Form, `SKILL.md` preview, save location, trial run |
| 8 | Code runner | Run bar, configurations, test results, raw output, history, scratchpad |
| 9 | Git | A toolbar (Working in, branch with to push and to pull, Undo, Redo, Fetch, Pull, Push, Branch, Stash, Tools), then at most one line each for what is in progress and how the last action went (with Undo, the usual next step and Git's own words). Below it, left to right: lists of branches, remotes, stashes, worktrees, tags and submodules with a filter (a toggle; closed at first under 1,200 px); Uncommitted changes above the branch graph, which is the widest part (34 px rows; at most three labels a row, then "+2 more" with the names in a tooltip); and beside the graph the selected commit (message, people, parents, files, diff) or the changes (conflicts, staged, not staged, a diff with a tick box per changed line, the commit box). Each row has a menu button; a right-click, the menu key or Shift F10 opens the same menu |
| 10 | Scorecard | Per-agent outcomes in this repository (sessions, landed out of ended with a thin violet bar, the steering each needed), agent by area matrix in violet shades, compare runs, the sessions that needed the most steering, and an evidence panel on the right listing the sessions behind a number |
| 11 | Plan | Plans in `.ade/plans/` on the left (New plan, Draft with an agent); the tasks in waves or as a list in the middle, with the header line ("3 of 9 landed · 2 working · 1 needs you · 3 blocked"), Save, Start wave per wave and the collision forecast on each card ("Shares 4 files with T3", Run T3 first, Show files); the selected task on the right with Start task, its attempts, its evidence (each check as Passes, Fails, Out of date, Not run or Check not found) and its fields (PL-08) |
| 12 | Pull requests | A header with "Checked 2 minutes ago" (or "Could not reach GitHub · last checked 14:02"), Check now and, with two or more, "Send failing checks to their sessions (3)"; "From your sessions": one row per pull request with the title and number (a button that opens the session in Review), its state, "Stacked on #12", the session and agent, `branch -> base`, "Checks: 5 pass · 1 fails · 2 running", the review ("Approved by alice", "No review yet (3 days)"), each failing check with "Fails on main too", "New in this pull request" or "Not compared" (and "Sent in turn 6"), and "Next:" with the one next step and its button, then Open session, Open in Review and Open on GitHub; a "Finished" fold; "Waiting for your review" and "Your pull requests with a review" below (RV-19) |
| 13 | Worktrees | The page header (Measure all, Refresh, Cancel measuring while one runs), then the totals line ("7 worktrees · 14.2 GB, of which 11.8 GB can be rebuilt · 38 GB free on this drive · 9 processes · 3 ports", a polite live region), Warn below (the low-space threshold in GB, per machine), Show (All, Idle for 7 days, Ended, With processes) and Sort by (Size, Idle time, Name); the reasons for the attention dot in words on the attention tint; "2 selected" with Slim selected, Measure selected and Clear selection; then two panes in `SplitPane`: the table of worktrees on the left (Your checkout first and read-only, then one row per session: tick box, title with the agent and branch and its state in words, the size with a 4 px bar, processes and port chips, what removing it would lose, "Idle 3 days", and Slim, Remove and a menu with Open in Sessions, Open terminal here and Peek), Left behind folded under it; the selected row on the right in four sections: What would be lost, Folders, Processes (Stop, Stop all) and Ports (the wrong-server lines with Tell the agent) (CN-11); Warm worktrees above Left behind: Spare worktrees (None, 1, 2, 3; disabled for remote workspaces with the reason), a hint, why none is being made in words, and one line per spare with its fingerprint state, path, size, age and commit, and Remove (CN-14) |
| 14 | Landings | The page header, then the summary strip ("31 changed files in your checkout: 23 as landed, 3 changed since, 5 from no session." and "On `main`"; Keep patches for 7, 30 or 90 days; Which landing broke it?, off with the reason in words when there is no uncommitted landing or no check; Refresh); then two panes in `SplitPane`: the ledger on the left (virtualised, newest first, groups Not committed, Committed in a1b2c3d · subject, Taken back, On their own branches, Read only; each 56 px row a real button with a tick box for Try without, the session mark and name, title, agent, relative time, "6 files · +120 −14" and the state sentence; the selected row on `--accent-tint`; Up and Down move, Space ticks, Enter moves focus to the detail), the detail on the right (title, "Landed 14:02 from Kestrel (Codex) · Applied cleanly", the state sentence, the branch it landed on when it differs, the read-only reason; Take back or Land again (primary), Try without, Open diff, Open session and a menu with Copy patch and Copy summary; the Try without panel with "typecheck · With it: Fails (3) · Without it: Passes", each failure as Gone without it, Still there or New without it, Sandboxed or Not sandboxed, and the verdict in a polite live region; Carried; the file table with each file's state now). The Take back dialog lists every file as Clean (ticked), Changed since (unticked, with the three-way note) or Already taken back (disabled). A row's sentence cross-fades (160 ms); the panel and dialogs use the motion presets; nothing moves under reduced motion (RV-22) |
| 15 | Bench | The page header (New bench, Run again, Stop while one runs, Copy as Markdown, Delete with a second press within 4 seconds); the runs on the left (title, "Running · 2 of 4 done · 3 Dec, 14:02", the selected run on `--accent-tint`); the chosen run in the middle: the summary in a polite live region ("1 task, 2 configurations, 2 attempts: 2 done. Few tasks."), a line with where and how the attempts ran and the agent versions, "Configurations are not ranked.", a Matrix and Table toggle; the matrix is tasks by configurations (grid pattern: one tab stop, arrows, Home and End), each cell a real button with its words ("Passes checks · held-out 4 of 4 · 2 of 3 runs") and a 4 px violet bar for the held-out share; the table has one row per attempt. The evidence panel on the right (380 px, slides in over 160 ms) shows how often each outcome happened, then each attempt: checks, held-out tests, closeness, size, steering, receipt items, sensitive findings, files outside the landed paths, time, tokens and cost ("Not reported"), "Looked at later history"; Open, Compare with landed (a wide dialog with both patches), Fork as a session (a prompt box); Land and Pull request shown off with the reason. The New bench dialog: landed sessions with tick boxes, PL-11 marks and the reason a row cannot be chosen; Replay my follow-ups too; configuration rows (agent, model, mode, lessons, runs) with "Not supported" in words; Worktree or Isolated copy with a sentence each; permission profile, Refuse what no rule answers, minutes, cost limit (reported cost only), checks, Keep worktrees; the plan sentence and "Start N attempts". Nothing moves under reduced motion (HI-16) |
| 16 | Territory | The page header (Refresh); the summary strip ("5 tracked files · 1.2 MB · 3 live sessions" or "No agents at work", a polite live region), the layer toggles Changed, Read, Fences, Planned and Landed (real buttons with `aria-pressed`, on as accent outline on the accent tint; default Changed, Fences and Planned; kept in `localStorage` as `ade.territory.layers`) and a Map and Table toggle; a row with Up and the breadcrumb (`nav` "Folder path", the current folder with `aria-current="location"`); then the map: a squarified treemap of the current folder's subfolders by tracked bytes plus a "Files here" cell, each cell a row of an ARIA `treegrid` (one tab stop; Up and Down move, Right or Enter opens a folder, Left or Backspace goes up, Home and End), filled with one of five violet mixes into `--surface` by how busy it is (changed lines plus claimed files, relative to the busiest cell shown), with the folder name, files, "Contested: 2 sessions" on a dark label over a violet hatch, the PL-11 marks with "+12 −3", a dashed `--accent-soft` outline for a fence and "Fenced · Planned" in words; every cell's accessible name and tooltip say all of it, including the activity word. The Table shows the same cells in the same order with the same words (folder, size, sessions changing with marks, what happens here, state). The right panel (340 px): Forecast (a fence pattern box, the live result in a polite region: each session, plan task or landing with "Changing files there and fenced there: src/b", or "Free ground"; Start session here, primary), "No agents at work" when no session is live, then the selected cell: path, size, the contest label on the attention tint, and each owner as a card (mark and name, Session, Plan task or Landing and the agent, one line per thing it does, its paths in a fold, Peek and Open), and "Reads not reported" for agents that do not say what they read. Loading shows the waiting dots (WA-11). The map fades in when the folder changes; cells ease their fill and border in 160 ms; nothing moves under reduced motion (PL-15) |
| 17 | Sentinel (CO-17) | The page header (Activity; its settings are in Settings > Sentinel); Activity opens in the same flyout on the right as Peek (`SideFlyout`: width, motion, Close, Esc), over the watched items; one of the two is open at a time, and a pinned Peek stays beside it; it has a toggle per type (`aria-pressed`) and entries with icon, type, time, message and links; the picker in the middle: a trail of the steps taken, each a way back, one question ("Where is it?", "Which one?") and either large choices or a filtered list, then a bar with the repository to work in and Put Sentinel on; on the right the watched items, 384 px, a card each with state badges, what waits for the user on the attention tint, what the session does and when it was checked, Open on GitHub or Shortcut (on an open pull request Merge on GitHub instead, primary once its Approved badge shows), Open session, Push to pull request (asks for the commit message and names the branch first) and Stop watching; while it stops, a Stopping or Stopped badge, Watch again and End session now (two presses). The radar is at the foot of that column |
| 18 | Loops (PL-22, PL-23) | The page header (New loop). New loop, and the page while there is no loop, is the builder: from 1,400 px a ring in the middle and an equal column on each side, in a smaller window the ring on the left and both columns stacked on the right. The ring grows with its room. First the columns list Your own loop (an empty ring) and the recipes, saved ones under Yours, and the ring shows the one pointed at, going through them by itself until then. A chosen recipe's steps fly to their places on the ring, which is then the editor: pick a step to edit it beside the ring, drag it round the ring or use Earlier and Later to move it, and add a worker, reviewer, check or backlog after it. The first column has the goal, the name and the step, the second the limits, safety and what the loop will do; the foot has Your loops, Other recipes, Save as recipe, what is still missing and Start loop. The draft stays per workspace when the user looks elsewhere. With loops, they are listed on the left (name, "Paused · 3 rounds · 27 Dec, 23:09", the CLIs; those that have not ended first; each with a small ring of its steps and how many of its rounds are used), the chosen one in the middle and what it learned on the right. The middle: the name, one sentence for where it is (a polite live region) and the goal folded; Pause after this round, Pause now and Stop while it runs; when it is paused, a card with a word for the next round, more of the limit that ran out, Resume, See the work so far, Finish with this work, Change the steps and Stop; Answer it when an agent waits for the user; when it is done, Review the result. Then the ring: the steps clockwise with their state in words (reviewers dashed; one with a session opens it), the round so far lit, one segment round the middle for each allowed round, and the round number and time, Paused, Your turn or Done in the middle. The ring is centred, with rounds and time as meters on its left and progress, tokens and cost on its right, or both under it in a narrow window, and a word for the next round under them; the measured number over the rounds, if there is one; and every round, newest first and open, with its outcome in words, why, its steps, the end of a failed check's output and Open session. The right side has the notes, with the ones worth a lesson on top on the accent tint with their reason. Under 1,240 px what it learned goes under the rounds. |

## UI refresh

Rules that came out of the UI refresh (UI-R1 to UI-R10). They hold for every new screen.

- **Icon buttons.** An action shown as an icon alone uses `Button size="icon"`: a 36px square, a 16px icon, an
  `aria-label` and a `Tooltip` with the same words (and its shortcut). Never a bare `title` attribute.
- **Tooltips, never `title` (UI-R2).** A browser `title` never opens on keyboard focus and screen readers treat it
  unevenly, so the renderer has none: ESLint (`no-restricted-syntax` in `eslint.config.js`) rejects `title` on DOM
  elements, `Button`, `Badge` and `ToggleButton`. Use `Tooltip` (`components/Tooltip.tsx`): it opens on hover and focus,
  takes a `shortcut` for the keys (never written into the label) and a `description`, never opens with an empty label,
  and sets a sentence in regular weight. Do not repeat a visible label in it, and never put essential words only in a
  tooltip: show them, or, for a badge that explains a state (the session header's sandbox, In your checkout, May be
  looping, to check), make the badge focusable with the words as its accessible description as well
  (`ExplainedBadge` in `SessionView.tsx`). Internal feature IDs never appear in tooltips.
- **Navigation.** The top bar holds the core pages as tabs with their words (Sessions, Sentinel, Observe, Work items, Git, Plan).
  Every other page is in the **More** menu with its icon, shortcut and attention marks; while one of them is open
  it shows as an extra tab. Narrow windows hide words in a fixed order (right-hand words first, tab words next,
  the More word last); icons and accessible names stay.
- **Page header.** Every full page starts with `PageHeader`: its icon, title and one-line description from
  `lib/pages.ts`, with the page's main actions on the right. Columns inside a page use `h2`.
- **Toggles are not actions.** A switch between views or a filter is a `ToggleButton` (`aria-pressed`, violet
  tint and border when on); the solid violet primary fill is kept for the one action that moves work forward.
- **Type scale.** 11px (labels, legends), 12px (secondary text, chips), 13px (body), 16px (section and page
  titles). No other sizes in the UI chrome; numbers that change (counts, durations, sizes, costs) use
  `tabular-nums`. Body text stays at 13 px on this dark-only display (light-on-dark costs some legibility,
  Piepenbrock et al. 2013): density comes from layout and disclosure, never from smaller text. Mono code may use 12.5 px.
  Cards (the `Card` component, timeline tool calls, approval cards, the plan panel) use `--radius-card`; controls use
  `--radius`. Corners come from the radius tokens only; colours on canvases come from `palette.ts`.
- **Status glyphs.** A state is never a shade alone: phases in Observe pair their shade with their own icon
  (starting, working, thinking, writing, tool, command, waiting), always next to the word. Command palette
  entries carry the icon of what they do (the page icon for Go to).
- **Icons for scanning (UI-R5).** An icon goes with a word, not instead of it (NN/g; labelled icons are understood
  far more often than unlabelled ones). Primary and destructive actions are icon plus label; icon-only is kept for
  well-known toolbar glyphs (close, settings, help, search, copy, previous and next, fold), each with a `Tooltip` and an
  `aria-label`. Each tool kind has one glyph, shown in a 16 px muted gutter beside its word in timeline tool calls, the
  Steps pane and the Activity stream (`TOOL_KIND_ICONS` in `TimelineItems.tsx`: Read a file, Edit a file with a pen,
  Delete a bin, Move an arrow, Search a magnifier, Run a terminal, Think a brain, Fetch a globe, Switch mode two arrows,
  other tools a wrench), so a long trace can be scanned by shape (Grunde-McLaughlin et al. 2026). No icon on every line
  of prose, on every chip or on headings; soft violet icons mark a page or feature, not decoration. The top bar's right
  side is three groups (status; Peek, Needs you and Telegram; Help, Settings, Search and the CLIs) split by a `--line`
  hairline that the fit removes first. The Help button carries the version (`v0.2.0`, mono, `--accent-soft`), which the
  fit never hides (PK-05).
- **Settings.** One column with a section list on the left that follows the scroll.
- **Settings, CLIs** (after General, ST-09): one bordered block per CLI. A checkbox per model the CLI reported (name, then the
  id in mono when it differs), scrolling after about six; below it a row per added model (id, optional name, Remove) and
  "Add a model". Saved with the dialog's Save; an id that does not fit is said in a toast and nothing of the lists is saved.
- **Settings, Agent limits**: a muted line "Changes apply to the next agent that
  starts. Lowering a limit never stops an agent that is already working.", then two number inputs: "Agents working at
  once (normal method)" (1 to 20, default 3; hint: each session is one agent, more wait as Queued) and "Background
  agents for reasoning methods" (1 to 20, default 3; hint: shared by every reasoning run, steps wait their turn, and
  these helpers do not count towards the sessions limit). Save rounds a typed value and keeps it in range.
  A third input, "Agent start timeout (seconds)" (0 for no limit, or 30 to 1800, default 180), keeps what was typed;
  its hint says a stopped agent's session waits in Needs you with Try again and its messages queued, and that the
  first run of an agent can be slow because its adapter installs. A value out of range is not saved and the toast
  says why ("Use 0 for no limit, or from 30 to 1800 seconds.").
- **Needs you, Try again.** An Interrupted or Setup failed item whose session never finished starting (setup cut
  off or failed, no worktree, the agent did not start or timed out) shows a "Try again" button under it. It starts
  the session again; its queued messages are sent once the agent is ready.
- **Review with a skill (AP-14).** A wide dialog in two columns. Left: the pull request card and the editable first
  message. Right: the agent, then the skills as radio cards (name, where it comes from, two lines of description), with
  No skill last. No review skill, and a repository that is not open, show on the attention tint with the one next step.
  The footer says why Start review is off.
- **Canvas labels.** Workflow labels are 12px and the automatic fit never zooms below 11px text; Fit view shows
  the whole graph.

## Component rules

- Use shadcn/ui components restyled with the tokens. Do not introduce a second component library.
- Lists that can grow (timeline, terminal blocks, history) are virtualised.
- Streaming text never re-renders the whole timeline; append to the last item.
- Every destructive action (discard session, undo turn, remove worktree) asks for confirmation and says
  what will be lost.
- Unsaved work (PL-05, PL-08): closing or quitting ADE with unsaved editor text or an unsaved plan, and leaving the
  Plan page or switching workspace with an unsaved plan, opens the ADE confirmation "Discard unsaved changes?" with
  "You have unsaved changes in README.md and the plan "Checkout"." and, left to right, Cancel, Discard (danger) and
  Save all (primary, only when everything can be saved). Never a native dialog. A plan file changed on disk opens
  "This plan changed on disk since you opened it." with Cancel, Reload (danger; a second confirmation when it drops
  edits) and Overwrite (primary).
- Keyboard: every action is reachable from the command palette; the Needs-you inbox is fully keyboard-driven.
- Every shortcut has a visible control; the shortcut is an accelerator, never the only way in.
- Motion: 120 to 200 ms ease-out for panels, cards and rings (see Motion presets); none for streaming text. Respect
  `prefers-reduced-motion`.
- Ambient on the Git graph (HI-12): Violet lights with a fading tail climb
  the lines at 38 px a second, 460 px apart, leave the trunk, follow the branch and come in at its merge; at a branch
  tip one opens into a faint ring. HEAD glows over 4.8 s. The lines are drawn at 70% so the lights read. A Pause or
  Play button sits above the graph; under reduced motion nothing is drawn.
- Page animations (PL-17, `components/ambient/`): each page has one small animation that says what the page is about,
  next to what it is about and never in the same place twice: Observe in the Working now card, Work items in the middle
  of the tab row, Git above the graph, Plan and Territory at the foot of their side column, Review after the turns,
  Workflows in the corner of the canvas, Skills beside the title, Terminals at the end of the header, Run after the
  command, Integrate at the foot of the page, Scorecard in the bottom right corner, Pull requests after the status,
  Worktrees in the Left behind row, Landings after the branch, Bench before New bench, Sentinel at the foot of Watched. `PageEmblem` draws it at
  64 x 40 px (`large`: 112 x 70 px). `emblems.ts` has one pure function of time per page; a new page does not compile
  without one. Violet, loops of 3 to 7 s, 30 frames a second, hidden from screen readers. Nothing is ever said by it
  alone. Backgrounds never move.
- Sessions (`SessionMinds`, `minds.ts`) has a 112 px strip under its list with a net of nerve cells round a core. At rest
  it is dim and breathes over 6 s. Each agent at work gets one of its own, bright, with thoughts that run between cells
  and the core: rings spread when it thinks, words leave the core when it writes, squares circle it when it uses a tool
  or runs a command. The line below says "At rest" or "At work: 2".
- Loops (`LoopRing`, `lib/loop-ring.ts`) has no small emblem: its ring is the loop itself, 460 px, and draws at the
  screen's own rate. While a loop is made, a light goes round in 6 s and each step answers as it passes. Running: lights
  stream into the step at work, which has rings and two sparks. An agent that waits for the user glows slowly, a wait
  between rounds has one slow light, a pause is dim. A goal reached while the page is open bursts once, in 2.2 s. The
  names, states and numbers are HTML over it, so the still ring says the same.
- An agent works (WA-20): two lights run round the edge of the session and signals jump down strands inside its 16 px
  side margins, never over words. Only while the agent or a reasoning run works; it stops when the agent waits for the
  user.
- One switch, Settings > General > Page animations, stops and starts all of them, the Git graph's lights included. On by
  default, kept on this computer. When off, and under reduced motion, none of them shows.
- Waiting (WA-11): `Button busy` swaps the icon for `Spinner` (an arc in the text colour, 0.9 s a turn);
  loading lines use `Waiting` (three breathing violet dots, fading in after 150 ms). Both stand still under
  reduced motion. The one other is the light on the Now strip while a session connects (WA-14). Do not add more.
- Sub-agent status (WA-12) is an icon plus words, never colour alone: Running uses `Spinner` in violet,
  In the background a violet clock, Finished a muted check, Failed a white cross with the name in semibold,
  Cancelled a muted ban sign. The tree uses `role="tree"` with `aria-level`, roving focus and arrow keys,
  Home and End (standard navigation, so not in the shortcuts table); the pane fades in over 160 ms.
- Background task status (WA-12) follows the same rule: Running a violet `Spinner`, Finished a muted check,
  Failed a white cross with the name in semibold, Stopped a muted ban sign, Unknown a muted question mark; the
  exit code and who stopped it are words ("Finished · exit 0", "Stopped by the agent"). The list is a
  `role="listbox"` with arrow keys, Home and End. The pane, its header button and the terminal button are all
  called "Background work", with "· N running" in soft violet. No new shortcut.
- Telegram alerts button (SM-22, `components/terminal/TelegramAlertButton.tsx`): an icon-only `size="icon"` button
  (36 px target, 20 px icon) in the terminal header and the terminal strip, shown only for smart PowerShell and bash
  terminals. On: a ringing bell, accent-outlined on the accent tint with the soft violet glow (as the Needs-you mute
  button), `aria-pressed="true"`, named "Telegram alerts on for this terminal". Off: a muted crossed-out bell,
  `aria-pressed="false"`, "Telegram alerts off for this terminal". While Telegram is not set up or switched off it is
  `aria-disabled` at 45% opacity (still focusable so its tooltip shows), named "Telegram alerts unavailable for this
  terminal" plus the reason, and the tooltip says "Set up Telegram in Settings to turn this on" or "Turn Telegram
  notifications on in Settings to turn this on". The state is always in words, never colour alone. No new shortcut.
- Terminal names (TM-01, `components/terminal/TerminalName.tsx`): a double-click on a terminal tab's name, Rename in
  the tab's menu, or the pencil beside the name in the Terminals page header turns the name into the same field as a
  session's rename (`components/InlineNameField.tsx`: input with Save and Cancel icons; 12.5 px in a tab, 13 px in the
  header). Enter, the tick or a click elsewhere saves; Escape or the cross cancels; emptied, the name ADE gives the
  terminal comes back and shows as the placeholder; at most 60 characters. Each tab has a 24 px actions button
  (ellipsis, "Actions for <name>") between its name and its close button: always shown on the selected tab, on the
  others on hover, on focus and while its menu is open; a right-click on the tab opens the same menu (Rename, Close).
  No new shortcut.
- Continue in terminal (SM-23, `components/session/ContinueInTerminal.tsx`): a terminal icon button among the session
  actions in the header. Continue in Sessions (`components/terminal/ContinueInSessions.tsx`): a speech bubbles icon
  button, first among the actions of the terminal header and the terminal strip. Both stay focusable and say why while
  they cannot be used (`aria-disabled`); the second shows a spinner while the CLI closes and the session opens.
- Search commands and output (SM-11, `components/terminal/CommandSearch.tsx`): a field-like button above the command
  blocks opens the Command history dialog (`wide="full"`). Results are on the left in up to three labelled lists, the
  chosen command, its runs and its output on the right. The focus stays in the field: Up, Down, Page Up and Page Down
  choose, Enter pastes without running. Matches are marked with weight, tint and an underline.
- Command suggestions (SM-24, `components/terminal/CommandSuggestions.tsx`): a 420 px list on the raised surface under
  the cursor, or above it near the bottom; 32 px rows with the name in mono (the typed part in soft violet) and its
  meaning in muted text, at most seven in sight, and the keys in words below. The terminal keeps the focus. The help
  panel (`CommandHelpPanel.tsx`) covers the command history on the surface colour and slides in over 12 px (not with
  reduced motion): the command, its usage in a sunken box, What you typed, Commands, Options.
- Context gauge (WA-13): a chip beside the fence chip says "Context 62%" with a thin violet bar, "Context 84% · nearly
  full" on the attention tint, or muted "Context not reported"; its popover lists the fill at each turn end with the
  growth in words. The compaction card uses the attention tokens; the fresh-start divider is a soft violet separator
  with words ("Fresh start · context 84% to 2%"). The header's usage line keeps only counted tokens and cost. No new
  shortcut: Fresh start is a button in the popover and a command palette entry.
- Peek (PL-09): a panel on the right, 440 px wide (the window minus 320 px when less; the full width minus 16 px
  under 760 px), from under the top bar to the bottom, `--surface` with a `--line` left border and `--shadow-pop`,
  `z-30`, not modal. `role="complementary"`, `aria-label="Peek: {title}"`, focusable itself (`tabIndex={-1}`). Top to
  bottom: the title as a menu button listing sessions under Needs you, Working and Ready for review with their state
  words; one muted line "agent · branch · state · sandbox" ("Not sandboxed" in semibold ink); Pin ("Pinned" when on,
  `aria-pressed`; disabled below 1180 px with "The window is too narrow to pin"), Open session, Open in Review and
  Close; "Since you last looked" with Mark as seen; Now (violet `Spinner` and what the agent is doing, then "Turn 3 ·
  1 min 12 s", "Plan: 3 of 5 done", "Context 62%"; when not live the outcome in words, an error in semibold ink, and the
  usage line); Needs you (the existing approval card, other inbox items by title on the attention tint); Latest (the
  last 40 timeline rows, not virtualised, sticking to the bottom unless scrolled up more than 80 px, with "Earlier
  activity is in the session"); Changes ("4 files changed · +120 −14" and the five busiest files); the message box
  ("Message {agent}", Send or Queue message, Cancel turn while it works; "This session has ended." once ended); and a
  muted hint "Ctrl Shift Space moves between the page and the peek · Esc closes". Hovering a session reference for
  350 ms or focusing it with the keyboard shows a floating "Peek" chip (out of the tab order, hidden from assistive
  technology). Pinned, the page narrows by the panel's width (`--peek-dock`) and the shadow goes. Motion: the panel
  slides 24 px and fades in 160 ms and out 120 ms; the body fades 120 ms when it moves to another session; the chip
  fades and scales from 0.96 in 120 ms; a new Needs-you card fades down 4 px in 160 ms; docking has none; all ease out
  and drop to 0 under reduced motion. No status colour. One new shortcut.
- Usage limit (SR-11): the card takes the place of the turn's error notice, on the attention tokens with an hourglass
  icon and no status colour. Its first line says it in words ("Claude Code reached its usage limit. It says the limit
  resets at 15:00 (in 2 h 13 min).", with ", local time assumed" when the agent named no zone, "This looks like a usage
  limit." for a short closing message, and "Waiting will not help" for no credit); the agent's sentence is quoted below.
  Buttons: "Resume at 15:02" (primary), "Continue with another agent…", "Not a limit"; "Resume now" first when the time
  passed while ADE was closed; "Resume all 3 sessions of Claude Code at 15:02" when other sessions stopped the same way,
  after a confirmation that lists them. Resume at opens a small form in the card (time, message, "If it fails again, try
  up to 3 times", Arm). The header chip says "Resumes at 15:02" with a Cancel button, or "Stopped: usage limit"; the
  Sessions list row says "Waiting for a usage limit · resumes at 15:02" under Working, and a stopped session sits under
  Needs you. The CLIs popover says "Usage limit reported · resets 15:00 (according to the agent)" under the agent; the
  New session dialog and the composer say "Claude Code reported a usage limit 20 minutes ago (resets 15:00)." under the
  agent picker, and Start stays enabled. Error notices offer "Mark as usage limit…". No new shortcut.
- Reasoning trajectory (GN-03): inside the reasoning card, a progress line (semibold while live, a polite live region:
  "Call 4 of 9 · Evaluating: Thought 1, Thought 2", then "Finished · 9 agent calls · chose Refine (8/10)") with the
  oldest active step's clock beside it, then the graph on `--bg`: nodes 150 x 62 px in columns 36 px apart, each with
  its kind (Thought, Merge, Refine, Final answer), its label and its state as an icon plus words: Now or Evaluating (violet
  `Spinner`, accent tint, turning edge, clock), Done or the score (muted check), Chosen (badge check, soft violet ring),
  Pruned (scissors, dashed border, no fill, the label muted; dimmed by colour so the words keep 4.5:1), Failed (white cross, bold), Stopped (ban sign, dashed). Connections on
  the chosen path are soft violet and 2 px; others are hairlines. A finished run adds Replay (or Pause), Previous
  moment, Next moment, a Moment slider and Show the result; the line then starts "Replay, moment 3 of 10". The graph
  scrolls sideways inside the card when it is wide. No new shortcut.
- Run position (WF-19): a strip above the run canvas with the line ("Step 3 of 7: Review · 1 m 12 s", a polite live region
  without the clock) and Follow (`aria-pressed`, "Following" while on), then one button per counted step in reading
  order: an icon, its number, title and state (Running a violet `Spinner`, Done a check, Approved, Failed and Rejected a
  white cross in bold on the danger tint, Waiting for you a hand on the attention tint, Skipped a ban sign, Not started a
  dashed circle, Not reached a circle), with "Attempt 2" when it ran again. On the canvas the running step shows
  "Running · Attempt 2 · 1 m 12 s", travelled connections are 2 px and untravelled ones 55% opacity. A run elsewhere is
  one soft violet line (runs list, Observe team, the session preview) or a tooltip line (agent pulse). No new shortcut.
- Empty states say what the area is for and offer the one obvious next action.
- **Oversight flows (UI-R6).** An approval card shows, top to bottom: the session label with "Waiting 3 min" (muted,
  tabular, updated once a minute, not a live region), the full command or path in mono (never truncated), the agent's
  sentence, where it runs and the sandbox, then the answers: allow once (primary), reject, Reject with a note, and after
  a divider the standing "always" answers as plain secondary buttons in a group "Standing answers". The Needs-you inbox
  lists "Blocking an agent" (approvals, questions, gates, agent terminals waiting) before "For later", each a labelled
  group with its count, each item with its waiting time; arrow keys move through both in that order. Empty, it shows the
  empty state "Nothing is waiting on you". In Review's landing bar, Discard session sits behind a divider, away from
  Commit to branch, and keeps its confirmation. No extra confirmations, no pre-selected "always", no confidence numbers
  ADE does not have (Amershi et al. 2019; Magentic-UI 2025; Dhanorkar et al. 2026; Vasconcelos et al. 2023).
- A rule suggestion (AP-09) never uses the attention tint and never appears on a pending approval. Settings
  shows suggested rules above the workspace rules and a rehearsal line under each rule.
- Problem states are words (New, Still there, Fixed), never colour alone; New uses the attention tokens.
- **Attention budget (UI-R3).** The attention tokens mean "act on this now": approvals, questions, gates, usage-limit
  stops, stale reads, drift. A lasting risk that needs no answer (Not sandboxed, In your checkout, Autonomous without a
  sandbox) uses the danger style (white, bold, `--danger-line` outline on `--danger-tint`) with its icon (`ShieldOff`,
  `KeyRound`) and words, so real requests keep standing out and warnings that look the same everywhere do not wear out
  (Anderson et al., CHI 2015; Vance et al., MISQ 2018). Never animate a warning to get attention. On an approval, the
  first allow-once option is the primary; "always" options are plain secondary buttons, never highlighted (Amershi et
  al. G10: scope services when in doubt).
- Sensitive changes (RV-18) have two weights, always in words: "Look closely" (a shield on a filled violet square) and
  "Worth a look" (the same shield outlined). "Seen" is a neutral badge and "Changed since seen" uses the attention
  tokens. The section is a disclosure (`aria-expanded`) whose list fades in over 150 ms (none under reduced motion);
  the Changed files column widens from 288 to 320 px while it has findings. Each row's place (`path:line`) is a link
  button that opens the diff at the line, and its actions are real buttons with words (Seen, Ask the agent why, Leave
  out of landing, Look up in the registry). No new shortcut.
- Repeated changes (RV-23) sit under Sensitive changes: a disclosure headed "Repeated changes: 212 of 388 changed
  lines are in 3 groups" (hidden with no group and in the per-turn view) with one row per group (at least 40 px): the
  kind's icon in violet, the sentence ("`getUser` to `fetchUser` · 37 places in 21 files"), "Reviewed" when it is,
  and a Review button. Review replaces the diff pane with the group view: Back to files (and Esc), the sentence and
  the state in words ("Not reviewed", "Reviewed", "2 places changed since review", cross-fading over 120 ms),
  Pattern (one place in the diff editor, 160 px), Places (rows of two mono lines, old above new, the replaced words in
  `del` with a strike-through in `--ink-muted` and in `ins` on `--accent-tint`, path and line as a link button,
  virtualised), Not quite the same (the same rows with "also changes ..." in violet), "Still says `getUser` (4
  places). This may be right." with each place's file, line and text, and the footer: the one primary button
  "Mark 37 places as reviewed (finishes 12 files)" (G while the group view, not a diff editor, has focus) or Unmark.
  In the file list a file with grouped changes shows "3 other changes" (a button listing each line to jump to) or
  "All in groups" in `--ink-muted`. The list and the group view fade in over 160 ms; nothing moves under reduced
  motion.
- Baseline (RV-20) lines sit under each failed check in Review's Checks section, always in words with an icon in
  violet: "Did it fail before the session?" with Check the base; while running "Preparing a copy of the base
  (setup)...", "Running lint on the base..." or "Waiting for another base run", with Cancel; then the verdict:
  "New in this session: passes on the base (a1b2c3d), fails here", "Failed before the session: the same 4 problems on
  the base", "3 new in this session · 2 failed before · 1 fixed by this session", "Fails on the base too. The output
  has no problems ADE recognises, so they cannot be compared", "Unstable: passed on a second run here", "Unstable on
  the base: two runs there disagree" or "Could not tell: setup failed on the base (exit 1)" with the output. Below
  it: "Checked 2 h 5 min ago for another session", Run the base again, Run again here, and a disclosure button
  (`aria-expanded`, its chevron turns in 150 ms, none under reduced motion) for the problems grouped New in this
  session, Failed before and Fixed by this session, with "in a file this session changed" and "added by this
  session" in words. "Check the base for all (2)" sits in the section header and "Send only the new failures"
  beside "Send failures to the agent". The receipt card adds one line, "The agent says a failure was there before
  the session" with Check it, then "Confirmed for lint: fails on the base too" or "Not confirmed for test: passes
  on the base". No green, amber or red; no new shortcut.
- Find the turn (RV-21) sits under each failed check in Review's Checks section, below Baseline's line: a ghost
  button "Find the turn" with a search icon. Pressing it shows the estimate in words ("About 4 runs of pnpm test,
  about 5 min (the last run took 1 min 20 s). The session is not touched."), the per-workspace checkbox "Run each
  point twice", Start and Cancel. While running: the turning arc, "Finding the turn: run 2 of about 4, after turn 6"
  (`aria-live="polite"`, one update per probe) and Cancel; "Queued: another search in this repository runs first"
  while another search runs. The result is a strip of small squares, one per point, each with a tooltip and an
  `aria-label` ("After turn 6: passes"): outlined is not run, white-filled passes, white with a diagonal hatch fails,
  dotted could not run; the culprit square has a violet ring and a text label under it ("Turn 7"). The strip is
  decoration; the grouped lines beneath carry everything: "Began in turn 7 of 12 (2 failures)", "Began in your edit
  before turn 5", "Failed before the session", "Came and went: fails after turn 4, passes after turn 6", "Not steady:
  two runs after turn 6 disagree", "Could not be placed: turns 3 to 4 could not run", "Could not run at turn 3: setup
  failed (exit 1)", "and 14 more, not followed". Each line is a disclosure (`aria-expanded`, chevron turns in 150 ms)
  listing the failures and, for a placed one, the turn card: the turn's prompt and the agent's closing message (300
  characters each), "Files this turn changed that the failure names" or "This turn changed 6 files; none is named
  by the failure", and Open the turn's changes, Fork from before it, Undo to before it (its own confirmation) and
  Tell the agent, the one violet action, which fills the message box and sends nothing. A cancelled search reads
  "Stopped with 3 points known. Continue reuses them." with Continue; a result overtaken by a new turn reads "The
  session has moved on since. Search again". A session without checkpoints (in place, CN-08) reads "Not supported:
  this session has no turn checkpoints." Squares fill in 150 ms and the card fades in over 160 ms; both are instant
  under reduced motion. No new shortcut.
- Plan task states (PL-08) are an icon plus a word: Blocked a lock, Ready a dashed circle, Queued a clock, Working a
  violet `Spinner`, Needs you a bell on the attention tint, To review an eye, Landed a check. Only the selected card
  and running cards have the violet fill. Cards are real buttons with roving focus: arrow keys, Home and End move
  between them (standard navigation), Enter opens Start task, which is also a button in the task panel. "Land after
  T1" uses the attention text; the forecast line on a card always says "Forecast:".
- Pull request next steps (RV-19) are an icon plus "Next:" and the words, in this priority order: Merged; Closed
  without merging; "2 commits on GitHub that you have not seen in ADE"; "GitHub and the worktree have diverged"; "The
  agent is working" (a violet `Spinner`); "Changes not pushed (4 files)"; "Conflicts with main"; "2 checks fail";
  "1 check fails, and it fails on main too"; "3 new review comments"; Draft; "Checks are running (2 of 7 left)";
  "Behind main by 6 commits"; "Ready to merge"; "Waiting for review for 3 days". Two more say why a row has no step:
  "Session discarded · pull request still open" and "Not checked yet"; failing checks that already went to the agent
  read "Waiting for the agent's fix (checks sent in turn 2)". Steps that are yours are in semibold ink and counted on
  the tab (a violet-outlined number); the rest are muted. No green or red: failing checks are a crossed circle and
  words. The one action is the primary (violet) button; Open session, Open in Review and Open on GitHub are ghost
  buttons. Rows' title buttons take arrow keys, Home and End (standard navigation); Enter opens the session in Review.
  No single-letter action keys.
- Stale reads (PL-10): a chip after the context chip, the same component and height, with a file-clock icon. "Stale
  reads: 2" on the attention tint in semibold while unseen files changed elsewhere, the quiet muted "Reads not reported"
  when the agent never says which files it reads, absent otherwise; it fades in and rises 4 px over 140 ms
  (`ade-chip-in`, none under reduced motion) and its `aria-label` says the count in words ("2 files this agent read
  have changed elsewhere. Show stale reads"). Its popover (`ade-pop`) has headed groups in the order Landed from another
  session, Changed in your checkout, Being changed by a live session, then "Seen (n)" collapsed. Each row: the path as a
  button that opens the read-only difference (Monaco, left the version the agent read, right the newer one), "read in
  turn 3, 2 times", the source ("landed from Fix login, 14:02", "in your checkout, not committed", "being changed by
  Session C", with `data-peek-session` on another session), the line counts ("+12 −4 in your checkout") and Seen. Then
  "1 more file you both changed: see Rebase", Tell the agent (primary) and Bring the base in, or "Not landed yet" when
  every file is a live session's, and a muted note that reads through shell commands are not seen. "Reads not
  reported" opens one sentence: "This agent does not say which files it reads, so ADE cannot tell when one of them
  changes." The timeline card (`StaleItem.tsx`, `role="region"` "Stale reads", announced through the timeline's live
  region) says "A file this agent read has changed elsewhere", the first three files ("and 2 more"), the sources in
  words and the same actions with Seen; once nothing is open it reads "Seen" or "No longer changed elsewhere, or seen".
  Review shows "2 files this agent read have changed since." with a "See stale reads" link above Land on the attention
  tint; landing is not blocked. No new shortcut and no status colours.

- Session identity (PL-11): `components/SessionMark.tsx` is the only way a session is named on screen. `SessionMark` is
  a small badge (sunken surface, violet border at 45%, radius small): the 11 px shape (14 px at size `md`) and the
  monogram in JetBrains Mono, 10 px semibold (11 px at `md`), in ink. Solid fills with `--accent`; outline and half
  stroke `--accent-soft` at 1.5 px, half fills the left half with `--accent`. `SessionLabel` is mark, name (truncated),
  then agent and branch in muted ink when asked; size `md` in the session header, Peek header, Review and Observe
  detail headings, `sm` everywhere else. The composer's first line is "TO" (11 px uppercase muted) and the label; the
  "Sending to" step is an attention-tint row with an attention-line border above the box, rising 4 px over 160 ms
  (still under reduced motion), with Cancel and Send; Enter sends and Escape cancels from the box. Rename (pencil
  beside the name; on a card it shows on hover, on focus and while selected) turns the name into a field in place with
  Save and Cancel icons (`RenameField.tsx`). Change mark (shapes icon) in the session header opens a 24rem popover: the
  preview, a Fill segmented radio group (Solid, Outline,
  Half) and a four-column Shape radio grid whose cells say "In use" for a mark another live session holds. The window
  title is "<name> · ADE" on the Sessions and Review pages. No new shortcut.
- Bulk start (CO-15): every work item card (Assigned to me and Board) starts with a real tick box labelled "Select
  <ref> <title>"; Shift-click ticks the range from the last item clicked; a ticked card gets the violet border. Each
  column header has a dense ghost "Select all" (it becomes "Clear column" once every selectable item is ticked); items
  with a session in progress read "Already has a session in progress" and are left out of Select all. The sticky bar
  at the bottom (surface, violet top border) reads "3 selected" (a polite live region) with "Start sessions…" (primary)
  and Clear. The New session dialog has a fourth tab, Many tasks: a monospace text box, "4 lines · blank lines are
  ignored", and "Continue with 4 tasks…". The Start many dialog (wide modal): Run with Agent | Workflow tabs (and Items
  from Work items | Task list when nothing was chosen beforehand, as from a workflow's "Run for many items…"); the cap
  line on the accent tint near the top; on the left the task box or work item picker, the prompt template with its
  placeholders listed under it, an alert in attention ink for unknown placeholders, and the preview (each row: a
  disclosure button with the title and branch, "Has a session in progress" and "Empty prompt" badges, Remove; "Put back
  N removed"); on the right the agent, permission profile and base branch, or the workflow, its numbered steps (a gate
  reads "waits for your approval") and stand-ins. The footer gives the reason Start is disabled in words. After
  starting, a card per bulk start sits under Continue from a CLI in the sessions list: the headline as a live region,
  the agent or workflow, Show items, Only these sessions (pressed state), Cancel N queued, Dismiss; each item shows its
  state in words, failures in attention ink with Retry, and Open session or Open run. No new shortcut; no status
  colours; motion only from the shared presets.
- Drift (PL-12): a section on Integrate above "How they fit" (`components/integrate/DriftSection.tsx`), also under
  the "Nothing to integrate yet" empty state, hidden with fewer than two candidates. "DRIFT" section label with the
  open count in semibold ink; a polite live region says "2 drift findings" once per pass. Rows are list items at least
  52 px tall on the sunken surface: the kind in semibold ("Built twice", "Already in the repository", "Removed here,
  used there", "Same request"), then the sentence with each session as its PL-11 label (`data-peek-session`, so Peek
  works): "Kestrel and Heron · Same 14 lines · src/lib/time.ts 40 to 53 and src/util/duration.ts 8 to 21", "Kestrel
  and Heron both add parseDuration", "Wren adds formatBytes; src/lib/format.ts line 12 has it", "Kestrel removes
  cacheFor; Heron's new code uses it in 3 places", "Kestrel and Wren were both started from sc-4821". Second line: the
  state as a badge ("New" and "Changed since" on the accent tone, "Intended" quiet), "Kestrel: Still working" for a
  working session, and the places of a Removed here, used there finding in mono. Buttons at the row's end (dense):
  Compare (or "Open existing code" for the repository), "Tell <name>" per session (its `aria-label` says nothing is
  sent) and a ghost Intended. Intended rows sit under a `details` fold "Intended (2)" that fades in over 160 ms. Then
  sessions that were skipped ("Wren: Too large to compare", "Already in the repository was not checked") and the muted
  sentence "ADE compares text, not meaning. Similar code can be right. Names are recognised in TypeScript, JavaScript,
  Python, Go, Rust, C#, Java, Kotlin and Swift." With no findings: "No drift found between 5 sessions." Compare
  (`DriftCompare.tsx`) is the wide modal "Compare · Built twice" with each side's PL-11 label, path and line above a
  read-only Monaco diff (left one session, right the other or the repository); "Read-only." and the honest sentence
  in its description. The session header chip (`DriftChip.tsx`, after the stale-reads chip, same component and height,
  a copy icon) reads "Drift: 2" on the attention tint in semibold and is absent at 0 or for a session in the checkout;
  its `aria-label` says the count in words; its 34rem popover lists the same rows with Open Integrate. The timeline card
  (`DriftItem.tsx`, one per turn, `ade-fence` fade): "Drift found: Heron added the same 14 lines as this session.",
  "And 2 more findings.", then Compare and Open Integrate; once every finding is marked it reads "Marked as intended" on
  the plain surface, and "No longer found" when the findings are gone. The Activity stream line is "Drift: <the same
  sentence>" with the copy icon. Only black, white and violet; no new shortcut; rows fade in with `ade-item-in`; nothing
  moves under reduced motion.

- Warm worktrees (CN-14): a violet flame beside the heading; each spare's state is a word (Setup matches the checkout,
  Setup out of date: the lockfile changed, Preparing: running the workspace setup); an out-of-date spare is semibold
  ink, never a colour alone. Nothing animates. Remove takes one press: a spare holds nobody's work.
- Worktrees (CN-11): every state is a word with an icon, never colour alone: Not measured, Measuring (a violet
  `Spinner`), Waiting to be measured, Measured 4 min ago, Not available; Nothing to lose (a muted check), Kept elsewhere
  (a cloud), Only here (an archive box, semibold ink), Never removed for the checkout; Started by ADE, Runs from this
  folder, Working folder is here; Idle 3 days, In use. The size bar is 4 px: violet for your work, white at 30% for what
  can be rebuilt, with the figures as text beside it; it grows to its width in 160 ms (transform only) when a
  measurement lands. A removed row fades out in 140 ms. The page enters with `pageIn`. Under reduced motion none of it
  moves. The list is a table with column headers; each row's title is a `button` (`aria-pressed`) carrying
  `data-peek-session`, and its actions are separate buttons. Slim shows a preview of the ignored folders of 1 MB or more
  with their sizes and the total, then one confirmation; Remove and Remove folder say what is lost, and work that
  exists only here (or a verdict that is not available, or a folder without a session) needs two presses: the button
  arms as "Remove and lose this work" for 4 seconds. Stop confirms with the process name and the session; the agent's
  own process reads "End the session instead" and is disabled. The Worktrees tab carries a violet dot when free space is
  below the threshold (10 GB, per machine), when a port answers from another worktree, or when a process runs in an
  ended session's worktree, with the reasons in its tooltip and accessible name and in words on the page. Tell the agent
  is the one violet action. One new shortcut.

- Usage panel (ST-08): a wide `Modal` titled "Usage by CLI", opened from Usage in the CLIs popover header (a ghost
  button beside Check again), the usage readout in the session header and the palette entry "Show usage by CLI"; no
  shortcut. One card per CLI (two columns from 1024 px): the name and "2 live sessions now"; the limit line with an
  hourglass, on the attention tint and semibold only while a limit holds ("Rate limited until 14:20"), with a muted note
  for what the agent does not report; a small table with Today and the current window ("5-hour window since 13:00")
  for tokens in, out and cached, cost, turns and sessions, every missing number in muted "Not reported"; Live now
  (`SessionLabel` with the PL-11 mark, the state in words, "Context 62%" and the thin violet `FillBar`); and "Last 7
  days, tokens" as seven bars (today `--accent`, other days the accent at 45%, a dashed outline for a day whose turns
  reported no tokens) with the number above and the day below, a `figure` with `role="img"` and every day in its
  label, and "Show as a table" (`aria-pressed`) for the same numbers as a table. The cards are a polite live region;
  bars grow in `--motion` and stand still under reduced motion. The readout is a rounded chip like the context chip,
  right after it: "Claude Code today: 182k tokens · $1.20" (cost only from an agent that reports it).

- Session header (WA-04, compact): two tight rows on the session tint with the violet left edge, 6 px top and bottom.
  The agent orb (WA-08, `session/AgentOrb.tsx`) sits with the fold button in the top right corner: 34 px under it
  while the header is open, in the strip beside the facts that they never use, so it takes no width from the rows and
  never makes them wrap; 24 px beside it when folded. While the agent generates it grows on a spring (about 0.3 s, no
  jump) to 1.7 times open (34 to 58 px, from its top right corner, to the left and down) and 1.5 times folded (24 to
  36 px, from its right edge and middle), a little more the faster the stream; it shrinks back the same way when the turn
  ends. Grown, it is brighter (core, halo and arcs), its lines are heavier, its pulses stronger and up to half as many
  again, and its rings turn up to 60% faster. The layout only ever sees the rest square: the canvas sits absolutely in
  it, sized for the grown orb and its glow (the glow ends at 1.2 times the radius, inside the canvas), anchored at the
  square's right edge. It takes no clicks and is lifted just above the page (`z-[1]`, under popovers), so in a short
  header the grown orb may reach over the top right of the timeline, and its rim over the end of the facts row.
  It shows a soft violet halo, a
  white-to-violet core inside a rippling membrane, a fine dotted inner ring, three short arcs turning one way and two
  longer arcs on a faint outer circle turning the other. Impulses are rings leaving the core: soft violet ones at a rate
  that follows the stream, a thin white quick one for each tool call or command. Waiting for you holds a slow halo and
  nearly stills the rings; a failure dims it for about half a second; a stopped session shows it at half strength. A
  canvas with `role="img"` and the state in its name (`Agent idle`, `Agent starting`, `Agent generating`, `Agent
  waiting for you`, `Agent stopped`). Under reduced motion or with Page animations off it is drawn still at its rest
  size and only its opacity changes with the state (200 ms). It replaces the thin activity wave under the header.
  Row one: the `md` session label at 14 px, the state badge, any attention badges (May be looping, to check) and In your
  checkout in the danger style, then on the right the muted 12 px "Turn n · elapsed · usage" line (usage only when reported), four 36 px icon buttons
  (`HeaderAction.tsx`: Change mark, Background work and Asides with their count beside the icon, and the Session menu) and
  Auto answers at the same height. Each icon button keeps its full
  name as screen-reader text and shows it in a tooltip; a pressed one is accent-outlined on the accent tint. Row two: the
  facts (agent and version, branch, sandbox, fence, context, usage, stale reads, drift, quota, acceptance, permission
  profile, work item) as 24 px chips that wrap, 8 px apart between rows; chip buttons keep a 32 px hit area. Fence,
  context, usage and acceptance show only once they have something to say; until then they wait behind "4 more" at the
  end of the row (`lib/session-facts.ts`). The sandbox and the permission profile always show (rule 5).
- Session menu (WA-19, `SessionMenu.tsx`): two columns, four groups (Conversation, Agent, Project, View); each entry has
  an icon, its name, one short line and its slash name in mono on the right. A blocked entry says why in that line.
  `lib/session-tools.ts` is the one list behind the menu and the `/` menu: a new session action goes there, not in the
  header.
- Agent settings (WA-19, `AgentSettings.tsx`): one button that says what is set, opening a 24 rem popover with a row per
  setting (a select, or a `Switch` for on and off) and the meaning of the chosen value under it, then Prompt preparation
  (GN-01). Only what the agent offers shows.
- Final answer (WA-17, `final-answer.css`): full width, a gradient violet frame, a lit header band with a filled icon,
  and 14 px text. Only the newest one glows; earlier ones keep the frame. One lit thing in the timeline at a time.
- Plan (WA-03, `PlanPanel.tsx`): "Plan · 2 of 5 done" with a thin bar; opened, each step has an icon and its state in
  words.
- The timeline is 16 px from both sides, with or without its scrollbar (the 10 px gutter is kept free).
- New session layout: two balanced columns (3 : 2). On the left, the prompt box grows to the height of the settings
  beside it, with Title and Base branch side by side under it; on the right, the agents as 40 px rows, the sandbox (with
  "How to turn on the sandbox" folded under it when the sandbox is not available), the permission profile with the
  full access confirmation (CN-12) on the accent tint, and the checkboxes. No column ends with a large empty area.
- Composer row (WA-04): the message box, Send (or the busy-turn buttons) and the fold button share one row, open or
  folded; Attach file, Mode, Agent settings, Commands and Ask aside sit on the row under it, all 36 px high. When the box is taller (wrapped
  words in a narrow tab, or a long message), the buttons sit at its vertical middle; beside the board, at the bottom.
- Attaching files (ST-03, `FileMenu.tsx`, `AttachPicker.tsx`): `@` opens a menu of files above the box; a file that is only
  in the user's checkout says "your checkout". With "Attach only files tracked by Git" on, the key strip says so, `@!`
  offers every file, and a search without a match says that `@!` exists. Attach file opens a dialog with the same list,
  "Include files Git does not track", and "From this computer" for a file from anywhere.
- Slash commands (ST-04, `CommandPicker.tsx`), the same in the session composer and New session's first prompt:
  - Typing `/` opens a menu above the box: each row is `/name` in mono, the input it takes as `<hint>` in muted mono,
    and the agent's description under it. It matches the name first, then the description; recently used commands
    lead. Up and down move, Enter or Tab picks, Escape closes only the menu (in New session the dialog stays open).
    The box keeps focus throughout (`aria-activedescendant`), and a key strip at the bottom says so in words.
  - The "Commands" button (square slash icon, with a count) opens a searchable popover: "Recently used", then "All
    commands", and a line saying where the list came from ("Advertised by … in this session" or "Remembered from your
    last … session", or that none has been advertised yet). Picking puts `/name ` in front of what is already written.
    In a session, a command that takes no input also has "Send", which sends it through the usual send path and guards.
  - Once a command that takes input is picked, a line under the box says what it takes until something is typed.
  - The agent's commands are only those it advertised (rule 6). In a session ADE's own follow them, each marked "in ADE"
    (WA-19). New session has no session yet, so it offers the list
    that agent sent last time, kept in local storage (`ade.agent.commands`) with the recent ones.
- Folding (WA-04): the session header and the message area under the timeline each have a chevron fold button in their
  top right corner (`SessionFold.tsx`). Both start open. The folded header is one row: the session label, the state and
  attention badges, then "On and off" indicators as 24 px icons (Auto answers, Markdown replies, sandbox, Asides pane,
  Background work pane). An indicator that is on is accent-outlined on the accent tint, and one that is off is muted.
  The two risks also show their words in the danger style: "Not sandboxed" and "Full access" (UI-R3).
  Each one says its state in words, in its tooltip and to a screen reader. The folded message area hides what runs now,
  the aside box and the composer's controls, and keeps the row with the message box, Send (or the busy-turn buttons)
  and the fold button. A send confirmation and attachments still show. The choice is kept in `localStorage`
  (`ade.session.fold`) and applies to every session.

## Attention windows (AP-17)

- Settings, General: "Attention windows", a select with Off, Every 15 minutes, Every 30 minutes, Every hour and Every
  2 hours, with a hint that says what waits, what still comes at once and that it is separate from muting.
- Top bar, after the stay-awake chip, only while on: a ghost chip with an hourglass and "Next delivery 14:30, 6 held"
  (its name and tooltip say the same; where the words do not fit, a small violet count sits on the hourglass). Clicking
  it opens the notifications drawer. A secondary Deliver now button with a send icon follows it while something is held;
  its tooltip is the summary that would be delivered.
- The notifications drawer shows the same line under its header with Deliver now. While on, the Notifications button
  and the drawer are in use even unmuted, because delivered items land there; the desktop shows one summary.
- No new shortcut and no motion of its own.

## Errors in ADE (HI-20)

- Top bar: a warning icon with the number of new errors, violet like Needs you while there are new ones, plain once
  looked at, gone when the list is cleared or has none. It never uses red: the palette has none.
- A failed page or panel shows its error centred in its own place. A failed dialog or bar has no place, so it shows a card
  in the bottom left corner (toasts are on the right), above any open dialog. Buttons: Try again (or Close it), Copy
  details.
- The dialog shows a row per error: message, where, when and how often, New, Copy, and Details with the same text Copy
  takes. Footer: Clear, Copy all.

## Keyboard shortcuts

Every shortcut lives in one registry, `apps/desktop/src/renderer/src/lib/shortcuts.ts`. Each entry names its action,
where it works and the visible control that does the same thing. That control reads its keys from the registry
(`shortcut(id)`) for its tooltip and `aria-keyshortcuts`; the command palette and the help centre's list read the same
entries, and `apps/desktop/test/shortcuts.test.ts` fails when a shortcut has no declared control. Keys are written
as shown in the UI (`Ctrl Shift J`), and `aria-keyshortcuts` gets the ARIA form (`Control+Shift+J`).

Not listed: arrow keys, Home, End and Tab in lists, trees and grids; Esc on a dialog or popover with a visible
close button; Shift and arrow keys to move or resize prompt-board boxes (the same as dragging their handles); `*` in
the file tree (the WAI-ARIA tree pattern); and Monaco's own editor keys. The main process has no menu accelerators.

| Shortcut | Action | Where | Visible control | File (under `apps/desktop/src/renderer/src`) |
| --- | --- | --- | --- | --- |
| Ctrl K | Open search and commands | Anywhere | Search button in the top bar | `components/TopBar.tsx` |
| Ctrl N | New session | Anywhere | New session button in the Sessions list | `components/SessionsList.tsx` |
| F2 | Rename the focused session card | Session | Pencil on the session card | `components/session/RenameField.tsx` |
| Ctrl I | Open the Needs-you inbox | Anywhere | Needs you button in the top bar | `components/TopBar.tsx` |
| Ctrl Shift J | Catch up on sessions | Anywhere | Catch up button in the Sessions list | `components/CatchUp.tsx` |
| Ctrl Shift Space | Peek at a session | Anywhere | Peek button in the top bar | `components/peek/PeekButton.tsx` |
| Ctrl O | Open folder | Anywhere | Open folder in the workspace switcher | `components/TopBar.tsx` |
| F1 | Open the help centre | Anywhere | Help button in the top bar | `components/TopBar.tsx` |
| Ctrl , | Settings | Anywhere | Settings button in the top bar | `components/TopBar.tsx` |
| Ctrl 1 | Go to Sessions | Anywhere | Sessions tab in the top bar | `components/TopBar.tsx` |
| Ctrl 2 | Go to Review | Anywhere | Review in the More menu of the top bar | `components/TopBar.tsx` |
| Ctrl 3 | Go to Workflows | Anywhere | Workflows in the More menu of the top bar | `components/TopBar.tsx` |
| Ctrl 4 | Go to Skills | Anywhere | Skills in the More menu of the top bar | `components/TopBar.tsx` |
| Ctrl 5 | Go to Terminals | Anywhere | Terminals in the More menu of the top bar | `components/TopBar.tsx` |
| Ctrl 6 | Go to Observe | Anywhere | Observe tab in the top bar | `components/TopBar.tsx` |
| Ctrl 7 | Go to Work items | Anywhere | Work items tab in the top bar | `components/TopBar.tsx` |
| Ctrl 8 | Go to Run | Anywhere | Run in the More menu of the top bar | `components/TopBar.tsx` |
| Ctrl 9 | Go to Git | Anywhere | Git tab in the top bar | `components/TopBar.tsx` |
| Ctrl 0 | Go to Integrate | Anywhere | Integrate in the More menu of the top bar | `components/TopBar.tsx` |
| Ctrl Shift S | Go to Scorecard | Anywhere | Scorecard in the More menu of the top bar | `components/TopBar.tsx` |
| Ctrl Shift P | Go to Plan | Anywhere | Plan tab in the top bar | `components/TopBar.tsx` |
| Ctrl Shift G | Go to Pull requests | Anywhere | Pull requests in the More menu of the top bar | `components/TopBar.tsx` |
| Ctrl Shift D | Go to Worktrees | Anywhere | Worktrees in the More menu of the top bar | `components/TopBar.tsx` |
| Ctrl Shift H | Go to Landings | Anywhere | Landings in the More menu of the top bar | `components/TopBar.tsx` |
| Ctrl Shift B | Go to Bench | Anywhere | Bench in the More menu of the top bar | `components/TopBar.tsx` |
| Ctrl Shift T | Go to Territory | Anywhere | Territory in the More menu of the top bar | `components/TopBar.tsx` |
| Ctrl Shift Y | Go to CLIs | Anywhere | CLIs in the More menu of the top bar | `components/TopBar.tsx` |
| Ctrl Shift N | Go to Loops | Anywhere | Loops in the More menu of the top bar | `components/TopBar.tsx` |
| Ctrl Shift W | Go to Sentinel | Anywhere | Sentinel tab in the top bar | `components/TopBar.tsx` |
| Ctrl Shift F | Search commands and their output | Terminal | Search commands and output button above the command blocks | `components/terminal/SmartBlocks.tsx` |
| Ctrl Shift M | Watch the command in the active terminal | Terminal | Watch button on the terminal | `components/terminal/WatchControl.tsx` |
| Ctrl Shift L | Filter a block's output | Terminal | Filter button on a command block | `components/terminal/SmartBlocks.tsx` |
| Ctrl Shift E | Run a block in other worktrees | Terminal | Run in other worktrees button on a command block | `components/terminal/SmartBlocks.tsx` |
| Ctrl F | Search the terminal | Terminal | Search button in the corner of the terminal | `components/terminal/TerminalView.tsx` |
| Enter | Next match | Terminal | Next match button in the terminal search | `components/terminal/TerminalView.tsx` |
| Shift Enter | Previous match | Terminal | Previous match button in the terminal search | `components/terminal/TerminalView.tsx` |
| Ctrl S | Save the file | Editor | Save button in the editor header | `components/EditorPanel.tsx` |
| Ctrl P | Go to file | Editor | Go to file button in the editor | `components/EditorPanel.tsx` |
| T | Trace the line at the cursor | Review | Trace line button above the diff, and Trace this line in its context menu | `components/ReviewScreen.tsx` |
| A | Open the acceptance evidence | Review | Acceptance button above the changed files | `components/ReviewScreen.tsx` |
| G | Mark the open group as reviewed | Review | Mark as reviewed button under the group | `components/ReviewRepeats.tsx` |
| Enter | Send the message | Session | Send (or Queue message) button under the composer | `components/session/SessionView.tsx` |
| Ctrl Enter | Send the selected boxes | Session | Send button under the board | `components/session/SessionView.tsx` |
| Ctrl Shift A | Ask aside | Session | Ask aside button beside Send under the composer | `components/session/AsideButton.tsx` |
| Esc | Cancel the running turn | Session | Cancel turn button under the composer | `components/session/SessionView.tsx` |
| Ctrl Enter | Send the plan comments | Session | Send comments button on the plan review | `components/session/PlanReview.tsx` |
| Ctrl Enter | Save the fence | Session | Save fence button | `components/session/FenceChip.tsx` |
| J / K | Next or previous session | Catch up | Each session card (Tab or click) | `components/CatchUp.tsx` |
| Enter | Open the session | Catch up | Open button on the card | `components/CatchUp.tsx` |
| R | Open the session in Review | Catch up | Review button on the card | `components/CatchUp.tsx` |
| M | Mark the session as seen | Catch up | Mark as seen button on the card | `components/CatchUp.tsx` |
| Shift M | Mark all as seen | Catch up | Mark all as seen button | `components/CatchUp.tsx` |
| Enter | Start the selected task | Plan | Start task button in the task panel | `components/plan/PlanTaskPanel.tsx` |
| Ctrl S | Save the plan | Plan | Save button above the tasks | `components/PlanScreen.tsx` |
| Enter | Open the item | Needs you | The item itself | `components/Dialogs.tsx` |
| A | Allow once | Needs you | Allow once button on an approval | `components/Dialogs.tsx` |
| R | Reject | Needs you | Reject button on an approval | `components/Dialogs.tsx` |
| Delete / Backspace | Delete the selected step | Workflow canvas | Delete step button in the step settings | `components/workflows/NodeSettings.tsx` |
| Delete / Backspace | Delete the selected connection | Workflow canvas | Delete connection button in the connection settings | `components/workflows/EdgeSettings.tsx` |

## Observe views (OB-T00)

Observe keeps the overview numbers, then the looping and quiet agents, at the top. Under them a `Tabs` row
labelled "Observe view" switches between **Board** (the default; WA-15, `observe/FleetBoard.tsx`), **Agents**
(the cards and the selected agent's detail, as before) and **Teams** (the team constellations at full height, as
before). At the right end of the row a **Stream** button (a real `button` with `aria-pressed`, ghost when closed,
secondary when open, with a tooltip saying what it does and no shortcut) opens a 380 px column on the right,
labelled "Activity stream", beside whichever view is open (WA-16, `observe/ActivityStream.tsx`). The column fades
and slides in by 16 px with `transition.slow`; under reduced motion it appears at once. The open view and the
Stream column are kept per workspace in renderer storage (`lib/observe-view.ts`, the same mechanism as Peek's pin).
Until WA-15 and WA-16 land, the board reads "The board arrives with WA-15." and the column "The stream arrives with
WA-16."

## Live steps (WA-14)

**Now strip** (`components/session/NowStrip.tsx`), a section labelled "Now" between the timeline and the message
box, on `bg-surface-sunken` with a top `border-line`, 12 px text. It is not rendered for a session that has never
run (it shows "Starting the agent" while the first start is under way). While ADE connects to the agent it says
`Connecting to the agent · 0:07`, a violet light runs along the strip's top edge (`ade-connecting`, 1.4 s; a still line
under reduced motion) and the orb is in its starting state. A message sent meanwhile stays in the timeline as
"Queued · sent when the agent is connected", with Edit and Remove. An empty timeline says "Opening the conversation"
while it is read and "Connecting to the agent" while the agent starts, with a turning arc. Three rows:

1. The step line, 13 px semibold, after the `Orb` at 12 px: `Step 14 · Editing app.ts:42 · 0:12`. The running
   step's words carry `ade-shimmer`. Wording: `Thinking`, `Writing a reply`, `Reading` / `Editing` / `Deleting` /
   `Moving` / `Searching` / `Fetching {file}`, the agent's own title for other tools, `Running {command}`,
   `Sub-agent: {type} · {task}`, `Waiting for you: {request}` (the clock then counts the wait). Between steps
   `Working · 0:02`; during a reasoning run `Reasoning: {GN-03 line}`; past the WA-09 threshold ` · quiet for 4 min`
   is added; after the turn `Turn 3 finished · 27 steps · 4 min 12 s` (or `cancelled`, `stopped with an error`). On
   the right, muted: `Plan 2 of 5: Patch it` (left out without a plan) and usage: `Context 62% · $0.42`,
   `Context 62%`, `$0.42` or `Usage not reported`, with the tooltip "As the agent last reported it."
2. `Before: Read package.json · 2 s · Done` (and the step's result when it has one), then the buttons **Hide output**
   / **Show output** (kept per workspace, `ade.steps.output.<workspaceId>`), **Steps** (`aria-pressed`, opens the
   pane) and **Follow** (`aria-pressed` while the timeline sticks to the newest item; pressing it scrolls there and
   follows again). No shortcut.
3. The tail: up to three lines of what the step is producing (a running command's output, or the thought or reply
   being written), monospace 12 px, each truncated, `aria-hidden` because the timeline card holds the same text.
   Sampled four times a second.

A visually hidden polite live region says `Step {n}: {words}` and changes only when the step changes. Peek's Now
section shows the step line alone (no orb, no shimmer). The words fade in over 160 ms when the step changes
(opacity only); under reduced motion nothing moves.

**Steps pane** (`components/session/StepsPane.tsx`), a 360 px section labelled "Steps" beside the timeline, where
the Background work pane opens; when both are open they share a 44% column as two stacked halves that scroll on
their own. Header: "Steps", the count (`12 of 27 steps`, or `27 steps`), Close, and filter radio buttons `All`,
`Edits`, `Commands`, `Failed`, `Waited for you`. The list is a listbox (arrow keys, Home, End, Enter; choosing a
step scrolls the timeline to it and marks it), virtualised, one fold per turn (a 40 px button: `Turn 3 · 27 steps ·
4 min 12 s · Finished`, or `Turn 3 · 14 steps so far · 2 min 5 s`), the newest open. A turn that lost steps to the
cap says "Earlier steps are in the timeline." A 28 px row: number, kind icon (with its word for screen readers),
the step's words, its state in words (Running, Done, Failed, Waiting for you, Cut off), the result (`exit 1 · 42
lines`, `+12 −3`, the first line of a failure, `waited 1 min 4 s`) and the duration (`under 1 s`, `2 s`, `duration
not recorded`). Under the words a 2 px bar shows the step's share of the turn's longest step: violet while running
or waiting, white at 60% when done, grey when cut off, with the waited part striped. A sub-agent launch reads
`Sub-agent: Explore · Map the auth module · 6 steps` and has **Show sub-agent**. At the bottom, for the selected
step's finished turn (or the newest finished turn): **Replay** / **Stop**, **Previous**, **Next**, a slider labelled
`Step 14 of 27`, and **Show the latest**, which ends the replay and follows again. Empty: "No steps yet. They appear
as the agent works." Rows fade in once with `ade-item-in`; bars grow over 200 ms; under reduced motion both are
instant.

## Fleet board (WA-15)

The Board tab (Observe's default) is a `section` labelled "Fleet board". From the top:

- **Summary**, 13 px, a polite live region that changes at most every 5 s: "8 agents: 5 working, 2 waiting for you,
  1 quiet · 34 tool calls and commands in the last 5 minutes" (singulars "1 agent", "1 tool call or command", "no
  tool calls or commands"; the window words follow the window). "Showing 24 of n sessions" under it beyond 24.
- **Touched by more than one agent:** up to five file buttons ("README.md (2)", `aria-expanded`); choosing one opens
  a list of the sessions and what each did ("edited 3 times and read once"). Not rendered when there are none.
- **Window** (a group labelled "Time window" of three toggle buttons with `aria-pressed`: Last 5 minutes, Last 15
  minutes, Last hour) and, on the right, **Show as table** / **Show as board**.
- **Axis**: a 280 px spacer, then four to six local time labels on round minutes (`HH:MM:SS` for 5 minutes) and
  "now" in violet at the right edge; every track has a 1 px violet line on its right edge.
- **Lanes**, 56 px, 6 px apart, in a virtualised list labelled "Agents". Each is a `section` named
  "{title}, {agent}, {status line}". Row one: the orb (hollow and dashed when quiet), the PL-11 session mark, the
  title and the agent badge in a 280 px column, then the 20 px track on `bg-surface-sunken`. Row two: the status
  line in ink and the meta in muted text ("Running pnpm test · 0:42 · Turn 1 · Plan 2/4 · Context 18%"), then 24 px
  buttons: **Answer** (waiting lanes only, the attention style), **Peek**, **Open**. A waiting lane has
  `border-attention-line bg-attention-tint` and a semibold status.
- **Track**: parts in `PHASE_STYLE` shades (grey starting and working, light violet thinking, white writing, violet
  tool, deep violet command, striped pale violet waiting), idle time left empty; the newest part of a busy lane
  carries `ade-live-edge`. Marks are 12 px white discs with an 8 px glyph on the top edge (cross: failed; hand:
  approval asked; tick: turn ended; loop: may be looping); "+3 earlier" at the left edge when more than 40 fall in
  the window. Choosing a mark opens Peek.
- **Keyboard and pointer**: the track is one tab stop ("Phases of {title}"); Left and Right move between parts and
  marks in time order, Home and End jump, Enter on a mark opens Peek, Escape hides the tooltip. The active part gets
  a white ring. Pointing anywhere on the track shows the same tooltip: "Running a command · 14:02:10 to 14:03:31 ·
  1 min 21 s" or "Command failed: pnpm test exited 1 · 14:03:31" ("to now" for the open part). A visually hidden
  polite region repeats it while the track has focus.
- **Legend** under the lanes: the seven phases and the four marks, in words.
- **Table** (the text equivalent): Session, Agent, State, Doing now, For, Turn, Plan, Context, Last heard from
  ("just now", "12 s ago", "Quiet for 4 min"), Actions. Waiting rows have the attention tint.
- **Empty**: with no sessions, "No agents to observe yet" and New session; with sessions but none in the window,
  "No agent was active in the last 5 minutes".

Status line wording: "Waiting for you: {request} · 3 min", "Stopped on a usage limit · resumes at 15:02", "May be
looping: {loop} · 2 min", "Quiet for 4 min · was Thinking", "Reasoning: …", "Starting the agent · 0:07",
"{now} · 0:42", "Queued: waiting for a free slot", "Finished turn 3 · 2 min ago" (or "Turn 3 cancelled", "Turn 3
stopped with an error"), "Interrupted · …", "Landed · …", "Discarded · …". Anything not reported reads "Plan not
reported" or "Context not reported".

Motion: tracks are redrawn once a second with no tween; lanes fade in once (160 ms) and glide to a new place
(200 ms); a lane changes group at most once every 2 s; under reduced motion lanes jump and the live edge and the orbs
stand still.

## Activity stream (WA-16)

The Stream column (`observe/ActivityStream.tsx`, 380 px, hosted by `ObserveScreen`) holds one list of what every
agent of the workspace did, oldest at the top, newest at the bottom.

- **Header.** "Stream" (13 px semibold) and the count on the right: "42 of 380 lines", or "380 lines" with no filter
  (reads and searches count only while shown). Under it a group labelled "Show" of six toggle chips (real buttons
  with `aria-pressed`): All, Edits, Commands, Failures, Needs you, Messages. Then a "Sessions: all" menu button (a
  Radix dropdown of checkbox items, "All sessions" first, each session by its PL-11 name with its agent), a search
  box labelled "Filter text" (debounced 150 ms), and the "Reads and searches" switch (`role="switch"`) with "Shown"
  or "Hidden" written beside it. The chip, sessions and switch are kept per workspace
  (`ade.observe.streamFilter.<workspaceId>`); the text is not.
- **Lines.** A `role="list"` labelled "What every agent did", virtualised with fixed 28 px rows (`listitem` with
  `aria-setsize` and `aria-posinset`). Each row: the time `HH:MM:SS` (local, tabular, muted), the session chip (a
  button that opens Peek, `peekTarget(sessionId)`, accessible name "Peek at {name}, {agent}": the PL-11 mark, then
  the name, truncated), a disclosure chevron for a collapsed group ("Show the 6 lines" / "Hide the 6 lines",
  `aria-expanded`), then one button with the kind icon and the text that opens the session at the item. The full
  text is in the button's `title`. An expanded group lists its lines as indented rows under it.
- **States in words, three colours.** Failed lines use white text at full strength with the `CircleAlert` icon and
  the word in the text ("failed", "exited 1", "stopped with an error"); there is no red. Lines that need the user
  carry the "Needs you" treatment (a 2 px `border-attention-line` on the left, a faint attention tint, attention
  text) and the words "Needs you". Other lines are muted.
- **Following and pausing.** The list follows the newest line. Scrolled up more than 80 px it holds still (it is not
  re-rendered for new lines) and a button floats at the bottom: "12 new lines · Resume" (counted at most every
  second), or "Resume following" when nothing new passes the filter. Pressing it, or scrolling back to the bottom,
  follows again.
- **Screen readers.** The list is not a live region. One polite, atomic, visually hidden region speaks at most every
  5 s: while paused, "12 new lines"; while following, only the newest line that needs the user
  ("Fix login: Asks: Run npm test · Needs you").
- **Empty and loading.** "Loading what the agents did…" while the backfill loads; "Nothing has happened yet" with no
  lines; "No lines match" when filters hide everything; "Could not load earlier activity: …" as an alert if the
  backfill fails (live lines still arrive). When the ring dropped older lines: "Earlier activity is in each session."
- **Motion.** A new row uses `ade-item-in` once, only while following and only for lines newer than the last render
  (never for the backfill). The resume button fades with `transition.fast`. Under reduced motion both are instant.

## Ask aside (SR-12)

- **Ask aside** sits beside Send (also in the ended-session line and in Peek's header). Ctrl Shift A does the same
  while a session is open, except inside a terminal (the shell keeps it) or Monaco (block comment on Linux).
- **Ask box** under the composer, violet left edge: first the sentence "Asked aside: the agent keeps working and does
  not see this" (the question field's `aria-describedby`, so a screen reader hears it on focus), then "Your side
  question", Close and Ask aside. Enter asks, Shift Enter breaks a line, Escape closes. Errors (not installed, limits)
  show in words in the box.
- **Aside pane** beside the timeline (380 px), opened by asking or by "Asides (n)" in the header. One card per aside,
  pinned first: the question; "Asked as of step N of turn M, HH:MM · Using … · Read-only · Not sandboxed"; the status
  in words with duration, tokens and cost or "Tokens and cost not reported", and refused permission requests; the
  answer (a live region while it streams); Show what was sent; and Ask a follow-up, Copy, Pin, Send to the agent,
  Cancel and Delete. Pinned cards also say "Pinned" in words. Motion uses `ade-item-in` and `ade-pane-in`, both off
  under `prefers-reduced-motion`.
## Acceptance evidence (RV-24)

- The session header carries an Acceptance chip: "No criteria" or "Acceptance: 2 of 5 shown". White outline while
  anything is not shown, violet tint when every criterion is shown or ticked. Its popover lists the criteria with the
  same actions as Review, and Open in Review.
- In Review, an Acceptance button (key A) sits above the changed files with the Acceptance evidence section under it.
  The section opens by default when the session has criteria; A and the button open it and move focus to its heading.
  A is ignored while typing, inside Monaco or the terminal, and inside a dialog (the Needs-you inbox keeps its own A).
- Each criterion: its number and text, a status badge in words (Shown and Checked by you in violet with a check mark;
  every other state in white, semibold), and what ADE found in one muted line. Buttons: Open the test or Open the code,
  Checked by me (with an optional note), Remove my tick. Section actions: Ask for proof, Run cited tests, Tell the
  agent, Edit criteria (or Add criteria). "No evidence block found" shows in a violet outline with Ask again.
- Only black, white and violet; every state is also said in words. Motion is the 150 ms chevron turn, off under
  reduced motion.

## Untested changes (RV-25)

- In Review (all turns), an Untested changes section sits under Acceptance evidence, above the changed files: a
  disclosure (`aria-expanded`, the 150 ms chevron turn, none under reduced motion) with "Out of date" (a white outlined
  badge with a history icon) when a newer checkpoint exists. Inside: the headline in a polite live region ("Added lines
  run by tests: 142 of 180 · 38 never ran in 4 files", "No coverage report found at coverage/lcov.info", "Could not run:
  setup failed (...)", or while running "Preparing a copy of the newest checkpoint (setup)..." and "Running unit with
  coverage..."); one muted line with the configuration, format, report path, when and how long; the split by turn
  ("Turn 5 added 22 that never ran", "You added 2 that never ran", "Turn unknown: 1 never ran"); each file as a mono link
  button that opens the diff at its first such line, with "6 not run by tests" in a dashed violet outline; "Not in the
  report, so not counted: ..." in muted text. The old-tests result follows under a hairline: "Run only by tests this
  session wrote: 6 lines in 1 file" and what the run put back. Buttons: Run coverage (primary until there is a fresh
  result, then Run coverage again), Check against old tests (off with the reason when the session changed no test
  file), Ask for tests (fills the message box, sends nothing), and Cancel while running. A muted footnote says where it
  runs and that landing is never blocked. Never a percentage.
- In the changed-files list and above the diff, a file with such lines shows "6 not run by tests" in a dashed violet
  outline with a tiny hollow bar. In the diff (all turns, while the result is not out of date) the modified side gains a
  glyph column left of the line numbers with a hollow violet bar beside each line no test ran (one continuous bar per
  run of lines), labelled "Not run by tests" on hover; lines only the session's own tests run get a dashed bar labelled
  "Run only by tests this session wrote". The column never covers the diff's + and - signs or RV-17's marks.
- An RV-24 criterion whose cited code never ran shows "Not run by tests: All 6 of these lines never ran in the coverage
  run." in a dashed violet outline under its finding. The land confirmation adds one sentence ("6 added lines never ran
  in the coverage run."). Only black, white and violet; every state is also said in words. No new shortcut.
## Review tour (RV-27)

- In Review (all turns), the switch above the changed files reads Files, Prompts and Tour. Tour replaces the list with
  "Review tour": a muted progress line ("12 stops · 3 reviewed · 1 changed since you reviewed"), any notes, and one
  bordered section per group ("Turn 3" with its prompt cut to three lines, "Your edits", "Turn unknown", "Skim"). Each
  stop is a numbered button with the file in mono (Skim: "Skim · 4 files"), a small violet shield for sensitive stops,
  and a badge with its state in words when it is not "Not reviewed": "Reviewed" (violet, with a tick) or "Changed since
  you reviewed" (white, dashed). The open stop has the 2 px violet border and tint.
- Above the diff, the stop card (violet border): a footprints icon and "Stop 3 of 12 · 3 reviewed · Turn 3", the state
  badge, and the buttons Previous, Mark stop as reviewed (primary; Mark stop as not reviewed when reviewed), Next and
  Next not reviewed (ghost). Below: "Changed since you reviewed: a later turn changed these lines. Look again, then
  mark the stop." when it applies; the stop's files as buttons that open the diff at the first changed line (Skim adds
  a badge with the reason: Lockfile, Generated, Renamed, no edits, Formatting only, Binary, Mode change only, Empty
  file); badges "Tests src/util.ts", "Edited in turns 1, 3", "Some lines not reported as an edit", "Uses src/util.ts,
  shown earlier"; for sensitive stops "Sensitive, so it comes first" with each finding's weight in words; and the
  evidence as a definition list: Approval, Checks (one line per kind) and Coverage ("2 lines no test ran: 14-15." or
  "No coverage data.").
- Marking moves to the next stop not reviewed; when none is left a toast says "Every stop of the tour is reviewed.".
  No new shortcut; every control is a button. Only black, white and violet; every state is said in words.
## Session blame (RV-28)

- A Session blame button (scan-text icon, dense) sits in the header of every file view of the Git page (the commit's
  file diff, Compare and Uncommitted changes) and in the editor header. It is off, with the reason in its tooltip, for a
  file of a session worktree, while the Git page works in another worktree, for a deleted file, and in the editor while
  the file has unsaved changes. No shortcut.
- It opens a wide dialog, "Session blame", described as the file in your checkout from ADE's own records. A muted
  summary line ("12 of 40 lines from ADE sessions · 2 landings · 1 added by more than one landing"), then the file as a
  virtual list in mono: a gutter that names each block of lines ("Kestrel · Claude Code · Turn 3" as a violet link
  button, or "Not from an ADE session" and "several landings" in muted text), the line number and the text. A hairline
  separates blocks. Hovering the gutter shows the match in words. Each line is a button; the picked line gets the violet
  tint and a panel below lists Agent, Turn, Prompt, Approval, Landed (and how), Matched (in words: by commit, by patch-id
  for squash, rebase or cherry-pick, by line content) and Commit, with "Open the session at turn 3". A session deleted
  with its history cannot be opened and says so. Only black, white and violet; every state is also said in words. The
  panel fades in (the shared 150 ms fade, none under reduced motion).

## Crosstalk (CO-16)

- **MCP servers dialog**: `ade-crosstalk` is a built-in HTTP row with a "This workspace" badge; its switch reads "Pass
  ade-crosstalk to new sessions in this workspace" and starts off.
- **Tool calls** are the ordinary tool cards ("ade-crosstalk: list_peers"); nothing about them is special.
- **Claim card** in the claimant's timeline: a flag icon, "Claimed" and the paths in mono, the reason in muted text,
  a neutral badge "A claim, not a lock." and the line "Other sessions of this workspace see it in crosstalk. Nothing
  stops them from changing these paths."
- **Note card** in the sender's timeline: "Note for [mark] name", the note quoted, and a badge with its state in words:
  "Waiting for you in Needs you" (violet), "Delivered by you", "Delivered by you, edited" or "Dropped by you".
- **Needs you**: a Note item titled "Note from A for B" with B's mark and name, the note quoted, "Written by an agent.
  It reaches B only if you deliver it.", and Deliver (primary), Edit and Drop. Edit swaps the quote for a labelled box
  with "Deliver edited note" and Cancel. A note waits for an answer, so Dismiss all leaves it.
- **Delivered note** in the target's timeline: above the message bubble, "Note from [mark] A, delivered by you" in
  violet, 12 px, with a share icon. The message itself says which session wrote it.
- Only black, white and violet; every state is said in words. No motion beyond the existing list motion.

## Folders (ST-13)

- **New folder** (standard modal): Name of the new folder (focused), Create it in (with Browse, offered next to the
  current workspace), and a `role="status"` line under them: the full path that will be made, or the problem in a
  violet-outlined box with "Use app-2" when a free name exists. Create and open (Enter) is off while there is a problem.
- **Add remote workspace** has a radio pair, Existing folder and New folder, over the same fields; Browse lists the
  remote folders and its button reads "Create it here". Names are checked while typing once the computer has answered.
- **Make <name> a Git repository?** Two radio cards, "Commit the 12 files in it" and "Start with an empty commit"; the
  first is chosen up to 5,000 files. Under them what is left out. A repository without commits asks for its first commit
  with the same cards, and offers Open without a commit.

## Remote connection (HI-17)

- **Connection control** in the top bar, right of the workspace switcher, rendered only while the current workspace
  is remote (a local workspace has none of it, not even disabled). A dense button with a 16 px lucide icon (plug-zap
  connected, refresh connecting or waiting, unplug disconnected or failed, plug not connected) and the state in words:
  "Connected · 42 ms", "Connecting", "Reconnecting in 1 min 20 s" (counts down each second), "Disconnected by you",
  "Failed", "Not connected". Secondary style when connected, the attention (violet) style otherwise. Its tooltip and
  accessible name carry the whole sentence.
- **Popover** "Connection to <host>": the state sentence (`role="status"`), then a two-by-two grid of real buttons,
  36 px high, icon and text: Connect (off while connected or connecting), Disconnect (off while disconnected), Check
  connection, Reconnect now (off while connecting). Under them a muted line says what Disconnect means. With sessions
  working in the workspace, Disconnect first shows a violet-outlined alert: "2 sessions are working on <host>.",
  what ends and what stays, with "Disconnect anyway" (primary) and "Stay connected". The last check shows in a bordered
  box: "Check passed." or "Check failed." in bold, then the result in words with the latency. The footer says
  "Automatic reconnect is on; waits double up to 5 min." (or "is off") with a ghost "Reconnect settings" button that
  opens Settings.
- **Banner** under the top bar while the connection is not simply connected or idle: the state in words (with the
  live countdown while waiting) and Reconnect now while waiting, Connect when disconnected by the user, and when
  failed Sign in (primary, key icon) for a password or an unknown host key ("Needs your password: <host> asks you to
  sign in."), otherwise Try again. The connection control's short label reads "Needs your password" then.
- **Sign-in dialog** (`role="dialog"`, the standard dark modal, opens over the Add remote workspace dialog): title by
  what ssh asks ("Sign in to <host>", "Unlock your key for <host>", "Verification for <host>", "Check the host key of
  <host>"), the description "ssh asks for this to connect. ADE passes your answer to ssh and keeps it nowhere.", then
  "ssh asks" over ssh's prompt word for word in a bordered monospace block (escaped, control characters shown as
  `^X`). A repeated prompt adds a violet-outlined alert "That password was not accepted. Try again." The field is a
  labelled `input type="password"` (focused, no autocomplete or spell check) with a Show / Hide button
  (`aria-pressed`); the footer has Cancel and Sign in (primary; Enter submits). The input is cleared as soon as it is
  sent. For a host key: the fingerprint in violet monospace, what to compare it with, and "Do not trust" and "Trust
  and connect" (primary). A muted line under a password says how to use an SSH key in ssh-agent instead. Escape is
  Cancel (or Do not trust).
- **Settings, Remote workspaces**: "Reconnect automatically when the connection drops" (checkbox, on) and "Longest wait
  between reconnect attempts (seconds)" (5 to 3600, default 300) with a hint that explains the doubling; a value out of
  range shows an alert in words and is not saved.
- Only black, white and violet; every state is said in words. Motion only on the connecting icon, and only without
  `prefers-reduced-motion`.

## Review budget (PL-21)

- **Sessions list**: under Catch up, a Review waiting card: the state in words on the right ("Within budget · 25 of 60
  min", "Over budget · 75 of 60 min · new sessions wait"; Off reads "12 min of review waiting · no budget set" and hides
  when nothing waits), a thin meter (violet fill, the attention tone when over, full when over) whose tooltip says how the
  estimate is made ("Estimated at your reading rate, 14 lines a minute (learnt from 3 review stretches on this
  computer)"), Review next (primary when over) with a line under it naming the session and why ("Next: Fix login ·
  Largest share of the waiting review (75%)"), and each held session with Start anyway.
- A held session's card reads "Held · review budget" instead of "Queued".
- **Settings, Agent limits**: a Review budget section with three radios (Off, Warn, Hold new sessions, each with a hint)
  and "Review budget (minutes)", 5 to 600; a value out of range is not saved and the toast says why.
- No new shortcut. Only black, white and violet; the meter's width moves in 200 ms ease-out, not with
  `prefers-reduced-motion`.

## Session digest (HI-21)

- **Session menu**, Conversation group: "Save session digest" ("One offline file to send someone: answers, checks and
  the diff, redacted", `/digest`), unavailable with "Nothing said yet" before the first message. No shortcut.
- **Dialog** "Save session digest": a sentence on what the file holds and what it never holds; a violet-edged status line
  with the redaction count in bold ("12 secrets and 40 paths redacted.", or "Preparing the digest and redacting it…"
  while the host builds it); Format radios, Web page (HTML) (default) and Markdown, each with a hint; Cancel and Save…
  (primary, enabled once the digest is ready). Save opens the system save dialog; a saved file closes the dialog with the
  toast "Session digest saved to <path>.".
- **The HTML file**: the tokens of this file inlined (`--bg`, `--surface`, `--line`, `--ink`, `--ink-muted`, violet
  accent), system fonts only, facts as a definition list, one card per prompt, tables for approvals, checks and changes
  by prompt, and one open `<details>` per changed file with added lines in violet on the accent tint and removed lines
  struck through on the danger tint (said by the `+` and `-` too). For print: black on white.

## Linked repositories (ST-12)

- **New session** (One agent only): under "Work in my checkout", a fieldset "Linked repositories (optional, up to 3)".
  Each chosen repository is a row with the accent border and tint, a folder-git icon, its name, its path in muted mono
  and a ghost Remove button (X, with a tooltip). Below: a select "Add an open repository…" (open workspaces other than
  this one; remote and missing ones are listed disabled with the reason in brackets) and "Choose folder…" (opens the
  folder as a workspace without switching to it). A muted hint says each gets its own worktree on this session's branch,
  writable by the agent like the session's own, and "Remote workspaces cannot be linked in this version." When linking
  is not possible (in the checkout, a remote workspace, a fence) the reason replaces the controls.
- **Session header facts**: an accent badge with the layers icon, "Linked: api, web", whose tooltip lists each folder.
  Beside it, once the agent started, how it was told in words: "Linked folders passed to the agent as extra workspace
  roots" (neutral), or "Linked folders passed in the prompt, not enforced by the agent" (attention style).
- **Review**: a bar under the base banner with a repository switcher (toggle buttons: the own repository marked "this
  repository", each linked one with its state: Not landed, Landed: applied, Landed: committed, Worktree missing) and, on
  the right, Apply all (secondary) and Commit all (primary) with tooltips that say every repository is checked first.
  Land all first checks; a failed check shows a danger toast naming each blocked repository and its reason ("Nothing
  lands: api (The checkout has uncommitted changes)."), otherwise a confirmation with the check's sentence. The result is
  a toast that names what landed and what did not. Choosing a linked repository replaces the file list and diff with
  that repository's: files across all turns, a side-by-side diff, and its own land box (Apply to its checkout, Commit to
  branch, a commit message). The own repository keeps the full Review; once it landed a status line says so and names
  the repositories still to land, and its land buttons are off.
- Only black, white and violet; every state is said in words; no motion of its own.
