/**
 * The fake agent's tiny script language. Each line of a prompt is one step; anything unrecognised is ignored.
 * Tests compose behaviour from steps, and named scenarios expand to fixed scripts.
 *
 *   say <text>                      stream an agent message
 *   think <text>                    stream a thought
 *   read <path>                     tool call (kind read) that completes
 *   slow <ms> <path>                a read tool call reported in progress that completes after <ms> (WA-14)
 *   readlate <path>                 the same, with the location only in the update (as Claude Code and OpenCode send it)
 *   blindread <path>                a read tool call with no location (an agent that does not report reads)
 *   edit <path> <content>           write a file in cwd and report a diff tool call
 *   delete <path>                   delete a file in cwd
 *   touch <path> <content>          write a file in cwd and report nothing (like a command that writes files)
 *   ghost <path> <content>          report an edit with a diff but write nothing (an edit that never reached disk)
 *   ask <command>                   permission request for an execute tool call
 *   planask <markdown>              ask to leave plan mode as claude-agent-acp sends ExitPlanMode (AP-13): a
 *                                   `switch_mode` tool call with `rawInput.plan` and the plan as text content, and its
 *                                   options; `\n` in the text is a line break. "No, keep planning" stops the turn, and
 *                                   the next prompt is taken as plan feedback and echoed ("Plan feedback received:")
 *   question <text> | <a> | <b>     a question, answered by picking an option
 *   plan <a>; <b>; <c>              plan with the first entry in progress
 *   fail <message>                  the prompt fails with a JSON-RPC error
 *   hang                            never finish until cancelled
 *   sleep <ms>                      wait
 *   env <NAME>                      say whether an environment variable is set
 *   usage [<used> <size>]           report usage and cost: `used` tokens in a `size` context window
 *                                   (1200 of 200000 without numbers)
 *   tokens <in> <out> [<cached>]    the prompt response reports these token counts (ST-08, `PromptResponse.usage`)
 *   cost <usd>                      report usage with this cumulative cost in US dollars
 *   ratelimit <status> <window> <utilization> <minutes>
 *                                   report a limit window the way claude-agent-acp does (`_meta["_claude/rateLimit"]`),
 *                                   resetting in <minutes>; status is allowed, allowed_warning or rejected
 *   mode <id>                       switch to a mode
 *   whichmodel                      say which model the session uses
 *   run <command> [args...]         run a command through the client's terminal (`terminal/create`) and report it
 *   meta                            say the `_meta` the client sent on session/new, session/load or session/fork
 *   dirs                            say the `additionalDirectories` the client sent (ST-12; needs ADE_FAKE_ADDITIONAL_DIRS=1)
 *   linkedit <n> <path> <content>   write a file in the n-th of those folders and report a diff tool call
 *   agent <type> | <task> | <prompt>  start a sub-agent; later steps run inside it until `endagent`/`failagent`
 *   endagent <result>               the innermost sub-agent finishes with this report
 *   failagent <error>               the innermost sub-agent fails with this error
 *   cmd <command>                   report an execute tool call that fails with exit 1, without running anything
 *   bg <id> | <exit code or running> | <ms> | <command> | <output lines, \n between>
 *                                   start a background shell command: its output file gets the lines over <ms>,
 *                                   then (with an exit code) Claude Code's task notification goes to the transcript
 *   taskstop <id>                   stop a background command with a TaskStop tool call
 *   form <text> | <a> | <b>         ask one question as claude-agent-acp sends AskUserQuestion (a form elicitation,
 *                                   `question_0` with `oneOf` options and a `question_0_custom` box), only to a client
 *                                   that advertised `elicitation.form`; says the answer, or that it was skipped
 *   forms <q1> | <a> | <b> ; <q2> | <c> | <d>   the same with several questions in one form
 *   suggest <text>                  suggest the next prompt (`prompt_suggestions_update`), as claude-agent-acp does,
 *                                   only to a client that advertised `session.promptSuggestions`
 *   ifmodel <model> <step>          run the step only when the session uses that model (HI-16 bench configurations)
 *   ifmode <mode> <step>            run the step only in that mode
 *   mcptool <server> <tool> [<json>]  call a tool on an HTTP MCP server the client passed (needs ADE_FAKE_MCP_HTTP=1,
 *                                   so the agent advertises HTTP MCP) and report it as a tool call whose content is
 *                                   the tool's text answer (CO-16)
 *
 *
 * Hostile steps, for the session lifecycle tests:
 *   crash <code>                    the agent process exits with <code> in the middle of the turn
 *   askaftercancel <command>        hang until cancelled, then ask permission anyway (an agent that ignores cancel)
 *   garbage                         write a line that is not JSON to stdout
 *   stray <text>                    send a message update for a session id the client never opened
 *   flood <n>                       stream an agent message of <n> characters
 *   sayanon <text>                  stream an agent message with no message id (ACP makes `messageId` optional)
 *   reply <thought> | <text>        a thought then a message under one message id, as Claude Code stamps the API
 *                                   message id on both the thinking and the text of a reply
 *
 * With `ADE_FAKE_FORK=1` the agent advertises ACP's unstable `session/fork` (SR-12) and answers it with a copy of the
 * source session in the new cwd; its `meta` then names the session it was forked from.
 *
 * Sub-agents are reported the way `@agentclientprotocol/claude-agent-acp` reports them to a client without native
 * sub-agent sessions: an Agent tool call (`_meta.claudeCode.toolName`), and every update made inside it stamped with
 * `_meta.claudeCode.parentToolUseId`. Background commands are reported the way that adapter reports them to a
 * client without JetBrains AIR's `asyncTasks`: a Bash call with `run_in_background`, a result naming the output file,
 * and the PostToolUse `toolResponse.backgroundTaskId`. Their end never goes over ACP; like Claude Code, the fake agent
 * writes a task notification to `<claudeConfigDir>/projects/<cwd folder>/<session id>.jsonl`, and only when a
 * `claudeConfigDir` is given (tests point it at a temp folder, never the real one).
 */
/** HI-16: `model` (`ifmodel`) and `mode` (`ifmode`) run the step only with that model or in that mode. */
export type Step = StepBody & { model?: string; mode?: string };

type StepBody =
  | { op: 'say'; text: string }
  | { op: 'think'; text: string }
  | { op: 'read'; path: string }
  /** WA-14: a read that stays in progress for `ms`. */
  | { op: 'slow'; ms: number; path: string }
  /** PL-10: the location arrives in a `tool_call_update`, or never. */
  | { op: 'readlate'; path: string }
  | { op: 'blindread'; path: string }
  | { op: 'edit'; path: string; content: string }
  | { op: 'delete'; path: string }
  /** RV-16: writes a file without reporting it. */
  | { op: 'touch'; path: string; content: string }
  /** RV-16: reports an edit without writing it. */
  | { op: 'ghost'; path: string; content: string }
  | { op: 'ask'; command: string }
  /** AP-13: a plan to approve before leaving plan mode. */
  | { op: 'planask'; plan: string }
  | { op: 'question'; text: string; answers: string[] }
  | { op: 'form'; questions: { text: string; answers: string[] }[] }
  | { op: 'plan'; entries: string[] }
  | { op: 'fail'; message: string }
  | { op: 'hang' }
  | { op: 'sleep'; ms: number }
  | { op: 'env'; name: string }
  /** Writes straight to an absolute path, bypassing the worktree check, to test the host sandbox (CN-07). */
  | { op: 'escape'; path: string }
  /** Replies with the names of the MCP servers the client passed (ST-05). */
  | { op: 'mcp' }
  /** WA-13: without numbers, 1200 of 200000. */
  | { op: 'usage'; used?: number; size?: number }
  /** ST-08: token counts for the prompt response, a cumulative cost, a limit window. */
  | { op: 'tokens'; input: number; output: number; cached: number | null }
  | { op: 'cost'; usd: number }
  | { op: 'ratelimit'; status: string; window: string; utilization: number; minutes: number }
  | { op: 'suggest'; text: string }
  | { op: 'mode'; id: string }
  | { op: 'whichmodel' }
  /** TM-04: asks the client to run a command and waits for it to exit. */
  | { op: 'run'; command: string; args: string[] }
  /** CN-04: replies with the session `_meta` as JSON. */
  | { op: 'meta' }
  /** ST-12: say the extra workspace roots the client passed. */
  | { op: 'dirs' }
  /** ST-12: write a file in the n-th extra workspace root (1-based) and report it. */
  | { op: 'linkedit'; index: number; path: string; content: string }
  /** WA-12: sub-agents, nested by order. */
  | { op: 'agent'; agentType: string; description: string; prompt: string }
  | { op: 'endagent'; result: string }
  | { op: 'failagent'; error: string }
  | { op: 'cmd'; command: string }
  /** WA-12: background shell commands. `exitCode` null keeps it running. */
  | { op: 'bg'; id: string; exitCode: number | null; ms: number; command: string; lines: string[] }
  | { op: 'taskstop'; id: string }
  /** Hostile agents (session lifecycle tests). */
  | { op: 'crash'; code: number }
  | { op: 'askaftercancel'; command: string }
  | { op: 'garbage' }
  | { op: 'stray'; text: string }
  | { op: 'flood'; size: number }
  | { op: 'sayanon'; text: string }
  | { op: 'reply'; thought: string; text: string }
  /** CO-16: an MCP tool call over HTTP. */
  | { op: 'mcptool'; server: string; tool: string; args: Record<string, unknown> };

export const SCENARIOS: Record<string, string> = {
  message: 'say Hello from the fake agent.',
  'tool-call': 'read README.md\nsay I read the file.',
  permission: 'ask npm test\nsay The command finished.',
  plan: 'plan Reproduce the bug; Patch it; Add a test\nsay Working through the plan.',
  question: 'question Which database should I use? | SQLite | Postgres\nsay Thanks for the answer.',
  failure: 'fail The fake agent failed on purpose.',
  hang: 'say Starting a long task.\nhang',
  /** WA-12: two sub-agents, one of them nested, and one that fails. */
  subagents: [
    'say I will split this into sub-agents.',
    'agent Explore | Map the auth module | Find every file that handles sign-in and list them with one line each.',
    'think Looking for the sign-in handlers.',
    'read src/auth/login.ts',
    'say Found the login handler.',
    'agent general-purpose | Check token refresh | Look for the code that refreshes tokens and say where it lives.',
    'read src/auth/refresh.ts',
    'sleep 1500',
    'endagent Token refresh lives in src/auth/refresh.ts.',
    'edit notes/auth.md Sign-in: src/auth/login.ts\\nRefresh: src/auth/refresh.ts',
    'endagent The sign-in code is in src/auth/login.ts; refresh is in src/auth/refresh.ts. Notes are in notes/auth.md.',
    'agent general-purpose | Run the auth tests | Run the auth tests and report every failure.',
    'cmd pnpm test auth',
    'failagent The test runner could not start: no test script.',
    'say All sub-agents reported back.',
  ].join('\n'),
  /** CO-16: the crosstalk tools (needs ADE_FAKE_MCP_HTTP=1 and crosstalk switched on for the workspace). */
  'crosstalk-peers': 'mcptool ade-crosstalk list_peers\nsay I listed my peers.',
  'crosstalk-claim': 'mcptool ade-crosstalk claim {"paths":["src/**"],"reason":"Working in src"}\nsay I claimed src.',
  'crosstalk-landed': 'mcptool ade-crosstalk landed_since_my_base\nsay I checked what landed.',
  /** WA-12: three background shell commands: one finishes, one fails, one keeps running. */
  background: [
    'say Starting the checks in the background.',
    'bg bt1 | 0 | 1500 | pnpm test | Running 12 tests\\n✓ auth (4)\\n✓ api (8)\\nTests 12 passed',
    'bg bl1 | 1 | 2500 | pnpm lint | Linting 40 files\\nsrc/auth.ts:3:1 error no-unused-vars\\n1 problem',
    'bg bd1 | running | 1000 | pnpm dev --port 5199 | Starting the dev server\\nReady on http://localhost:5199',
    'say The tests, the lint and the dev server run in the background.',
  ].join('\n'),
};

const rest = (line: string) => line.slice(line.indexOf(' ') + 1).trim();

export function parseScript(text: string): Step[] {
  const steps: Step[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const [head = ''] = line.split(/\s+/, 1);
    const arg = line.includes(' ') ? rest(line) : '';
    switch (head) {
      case 'whichmodel':
        steps.push({ op: 'whichmodel' });
        break;
      case 'ifmodel':
      case 'ifmode': {
        const value = arg.split(/\s+/, 1)[0] ?? '';
        const inner = arg.slice(value.length).trim();
        if (value && inner) steps.push(...parseScript(inner).map((s) => ({ ...s, ...(head === 'ifmode' ? { mode: value } : { model: value }) })));
        break;
      }
      case 'scenario': {
        const script = SCENARIOS[arg];
        if (script) steps.push(...parseScript(script));
        break;
      }
      case 'say':
        // A literal backslash-n in the text becomes a line break, so scripts can send multi-line replies.
        steps.push({ op: 'say', text: arg.replace(/\\n/g, '\n') });
        break;
      case 'think':
        steps.push({ op: 'think', text: arg });
        break;
      case 'read':
        steps.push({ op: 'read', path: arg });
        break;
      case 'slow': {
        const [ms = '0', ...path] = arg.split(/\s+/);
        if (path.length) steps.push({ op: 'slow', ms: Number(ms) || 0, path: path.join(' ') });
        break;
      }
      case 'readlate':
      case 'blindread':
        steps.push({ op: head, path: arg });
        break;
      case 'edit':
      case 'touch':
      case 'ghost': {
        const space = arg.indexOf(' ');
        const path = space === -1 ? arg : arg.slice(0, space);
        const content = space === -1 ? '' : arg.slice(space + 1).replace(/\\n/g, '\n');
        steps.push({ op: head, path, content });
        break;
      }
      case 'delete':
        steps.push({ op: 'delete', path: arg });
        break;
      case 'ask':
        steps.push({ op: 'ask', command: arg });
        break;
      case 'planask':
        steps.push({ op: 'planask', plan: arg.replace(/\\n/g, '\n') });
        break;
      case 'question': {
        const [q = '', ...answers] = arg.split('|').map((s) => s.trim());
        steps.push({ op: 'question', text: q, answers: answers.length ? answers : ['Yes', 'No'] });
        break;
      }
      case 'form':
      case 'forms': {
        const questions = arg
          .split(';')
          .map((part) => part.split('|').map((x) => x.trim()))
          .filter(([q]) => !!q)
          .map(([q = '', ...answers]) => ({ text: q, answers: answers.length ? answers : ['Yes', 'No'] }));
        if (questions.length) steps.push({ op: 'form', questions });
        break;
      }
      case 'plan':
        steps.push({ op: 'plan', entries: arg.split(';').map((s) => s.trim()).filter(Boolean) });
        break;
      case 'fail':
        steps.push({ op: 'fail', message: arg || 'failed' });
        break;
      case 'hang':
        steps.push({ op: 'hang' });
        break;
      case 'crash':
        steps.push({ op: 'crash', code: Number(arg) || 1 });
        break;
      case 'askaftercancel':
        steps.push({ op: 'askaftercancel', command: arg });
        break;
      case 'garbage':
        steps.push({ op: 'garbage' });
        break;
      case 'stray':
        steps.push({ op: 'stray', text: arg });
        break;
      case 'flood':
        steps.push({ op: 'flood', size: Math.max(0, Number(arg) || 0) });
        break;
      case 'sayanon':
        steps.push({ op: 'sayanon', text: arg });
        break;
      case 'reply': {
        const [thought = '', text = ''] = arg.split('|').map((x) => x.trim());
        steps.push({ op: 'reply', thought, text });
        break;
      }
      case 'sleep':
        steps.push({ op: 'sleep', ms: Number(arg) || 0 });
        break;
      case 'env':
        steps.push({ op: 'env', name: arg });
        break;
      case 'escape':
        steps.push({ op: 'escape', path: arg });
        break;
      case 'mcp':
        steps.push({ op: 'mcp' });
        break;
      case 'meta':
        steps.push({ op: 'meta' });
        break;
      case 'dirs':
        steps.push({ op: 'dirs' });
        break;
      case 'linkedit': {
        const m = /^(\d+)\s+(\S+)\s+([\s\S]*)$/.exec(arg);
        if (m) steps.push({ op: 'linkedit', index: Number(m[1]), path: m[2]!, content: m[3]! });
        break;
      }
      case 'usage': {
        const [used, size] = arg ? arg.split(/\s+/).map(Number) : [];
        steps.push(used !== undefined && size !== undefined && Number.isFinite(used) && Number.isFinite(size) ? { op: 'usage', used, size } : { op: 'usage' });
        break;
      }
      case 'tokens': {
        const [input, output, cached] = arg.split(/\s+/).map(Number);
        if (Number.isFinite(input) && Number.isFinite(output)) steps.push({ op: 'tokens', input: input!, output: output!, cached: Number.isFinite(cached) ? cached! : null });
        break;
      }
      case 'cost': {
        const usd = Number(arg);
        if (Number.isFinite(usd)) steps.push({ op: 'cost', usd });
        break;
      }
      case 'ratelimit': {
        const [status = 'allowed', window = 'five_hour', utilization = '0', minutes = '60'] = arg.split(/\s+/);
        steps.push({ op: 'ratelimit', status, window, utilization: Number(utilization) || 0, minutes: Number(minutes) || 60 });
        break;
      }
      case 'mode':
        steps.push({ op: 'mode', id: arg });
        break;
      case 'suggest':
        if (arg.trim()) steps.push({ op: 'suggest', text: arg.trim() });
        break;
      case 'agent': {
        const [agentType = '', description = '', ...prompt] = arg.split('|').map((s) => s.trim());
        steps.push({ op: 'agent', agentType, description, prompt: prompt.join(' | ').replace(/\\n/g, '\n') });
        break;
      }
      case 'endagent':
        steps.push({ op: 'endagent', result: arg.replace(/\\n/g, '\n') });
        break;
      case 'failagent':
        steps.push({ op: 'failagent', error: arg || 'failed' });
        break;
      case 'cmd':
        if (arg) steps.push({ op: 'cmd', command: arg });
        break;
      case 'bg': {
        const [id = '', exit = 'running', ms = '0', command = '', ...lines] = arg.split('|').map((s) => s.trim());
        const code = Number(exit);
        if (id && command) steps.push({ op: 'bg', id, exitCode: exit === 'running' || !Number.isInteger(code) ? null : code, ms: Number(ms) || 0, command, lines: lines.join(' | ').split('\\n').filter(Boolean) });
        break;
      }
      case 'taskstop':
        if (arg) steps.push({ op: 'taskstop', id: arg });
        break;
      case 'mcptool': {
        const [server = '', tool = ''] = arg.split(/\s+/, 2);
        const json = arg.slice(arg.indexOf(tool, server.length) + tool.length).trim();
        let args: Record<string, unknown> = {};
        try {
          const parsed: unknown = json ? JSON.parse(json) : {};
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) args = parsed as Record<string, unknown>;
        } catch {
          break;
        }
        if (server && tool) steps.push({ op: 'mcptool', server, tool, args });
        break;
      }
      case 'run': {
        // Double quotes group an argument that contains spaces (a path such as C:\Program Files\...).
        const [command = '', ...args] = [...arg.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2] ?? '');
        if (command) steps.push({ op: 'run', command, args });
        break;
      }
      default:
        break;
    }
  }
  return steps;
}
