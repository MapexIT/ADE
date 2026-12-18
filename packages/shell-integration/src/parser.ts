/**
 * Streaming parser for shell-integration sequences (SM-02). It understands
 *   OSC 133 ; A|B|C|D[;exit]   prompt start, command start, output start, command end
 *   OSC 633 ; E ; <command>    the command line (VS Code's convention, escaped with \xHH)
 *   OSC 7 ; file://host/path   working directory
 *   OSC 9 ; <text> and OSC 777 ; notify ; <title> ; <body>   desktop notifications from programs (agents)
 * Sequences may be split across chunks; the parser buffers partial ones. Terminators are BEL or ESC \.
 */
export type ShellEvent =
  | { type: 'text'; text: string }
  | { type: 'prompt-start' }
  | { type: 'command-start' }
  | { type: 'output-start' }
  | { type: 'command-end'; exitCode: number | null }
  | { type: 'command-line'; command: string }
  | { type: 'cwd'; path: string }
  | { type: 'notify'; title: string; body: string };

const ESC = '\x1b';
const BEL = '\x07';
const MAX_OSC = 64 * 1024;

/**
 * Decodes an OSC 633;E command line in one pass: `\\` is a backslash and `\xHH` a character. The scripts escape `\`
 * first, so a literal `\x41` typed by the user arrives as `\\x41` and decodes back to `\x41`, not `\A`.
 */
export function decodeCommandLine(value: string): string {
  return value.replace(/\\(\\|x([0-9a-fA-F]{2})|u([0-9a-fA-F]{4}))/g, (_, _a: string, x: string | undefined, u: string | undefined) => (x || u ? String.fromCharCode(parseInt((x ?? u)!, 16)) : '\\'));
}

export function fileUrlToPath(url: string): string | null {
  const m = /^file:\/\/[^/]*(\/.*)$/.exec(url);
  if (!m?.[1]) return null;
  let p = m[1];
  try {
    p = decodeURIComponent(p);
  } catch {
    // Not valid percent-encoding (an older script, or another program): the raw text is the best guess.
  }
  // file:///C:/Users/x -> C:/Users/x on Windows
  if (/^\/[A-Za-z]:/.test(p)) p = p.slice(1);
  return p;
}

/**
 * An exit code from OSC 133;D: a plain integer (a shell reports 0-255, PowerShell any 32-bit value), otherwise
 * unknown. `1.5`, `1e9`, `Infinity` or a huge number would break the integer the block's contract promises.
 */
export function parseExitCode(arg: string | undefined): number | null {
  if (arg === undefined || !/^-?\d{1,10}$/.test(arg)) return null;
  const n = Number(arg);
  return n >= -0x80000000 && n <= 0xffffffff ? n : null;
}

/** The codes the integration scripts emit, and that must carry this terminal's nonce when it has one. */
const SHELL_CODES = new Set(['133', '633', '7']);

/**
 * Hunt 7: a program's output could print the same sequences as the shell and forge command blocks, exit codes and the
 * working folder. A smart terminal's shell is given a random nonce (ADE_SHELL_NONCE, removed from the environment by
 * the script before the user's commands run) and ends every 133, 633 and 7 sequence with `;n=<nonce>`. With a nonce
 * set, a shell sequence without it is ignored (it reaches the screen and the block output as an unknown OSC).
 */
function checkNonce(body: string, nonce: string | null): string | null {
  if (nonce === null) return body;
  const semi = body.indexOf(';');
  const code = semi === -1 ? body : body.slice(0, semi);
  if (!SHELL_CODES.has(code)) return body;
  const tail = `;n=${nonce}`;
  return body.endsWith(tail) ? body.slice(0, -tail.length) : null;
}

function interpret(body: string): ShellEvent | null {
  const semi = body.indexOf(';');
  const code = semi === -1 ? body : body.slice(0, semi);
  const rest = semi === -1 ? '' : body.slice(semi + 1);
  switch (code) {
    case '133': {
      const [kind, arg] = rest.split(';');
      if (kind === 'A') return { type: 'prompt-start' };
      if (kind === 'B') return { type: 'command-start' };
      if (kind === 'C') return { type: 'output-start' };
      if (kind === 'D') return { type: 'command-end', exitCode: parseExitCode(arg) };
      return null;
    }
    case '633': {
      if (rest.startsWith('E;')) return { type: 'command-line', command: decodeCommandLine(rest.slice(2).split(';')[0] ?? '') };
      // 633 A-D mirror 133.
      const mirrored = interpret(`133;${rest}`);
      return mirrored;
    }
    case '7': {
      const path = fileUrlToPath(rest);
      return path ? { type: 'cwd', path } : null;
    }
    case '9':
      // OSC 9;4 is a progress report (ConEmu/Windows Terminal), not a notification.
      if (rest.startsWith('4;')) return null;
      return { type: 'notify', title: '', body: rest };
    case '777': {
      const [kind, title = '', ...body] = rest.split(';');
      return kind === 'notify' ? { type: 'notify', title, body: body.join(';') } : null;
    }
    default:
      return null;
  }
}

export class ShellIntegrationParser {
  private pending = '';
  private readonly nonce: string | null;

  /** `nonce`: the value this terminal's shell appends to its sequences; null accepts them without one. */
  constructor(nonce: string | null = null) {
    this.nonce = nonce;
  }

  /** Feeds a chunk of terminal output; returns events in order. Unrecognised OSCs pass through as text. */
  feed(chunk: string): ShellEvent[] {
    const data = this.pending + chunk;
    this.pending = '';
    const events: ShellEvent[] = [];
    let text = '';
    let i = 0;
    const flush = () => {
      if (text) events.push({ type: 'text', text });
      text = '';
    };
    while (i < data.length) {
      const start = data.indexOf(`${ESC}]`, i);
      if (start === -1) {
        // Keep a trailing lone ESC: it may start an OSC in the next chunk.
        if (data.endsWith(ESC)) {
          text += data.slice(i, -1);
          this.pending = ESC;
        } else text += data.slice(i);
        break;
      }
      text += data.slice(i, start);
      const bel = data.indexOf(BEL, start + 2);
      const st = data.indexOf(`${ESC}\\`, start + 2);
      let end = -1;
      let termLen = 0;
      if (bel !== -1 && (st === -1 || bel < st)) {
        end = bel;
        termLen = 1;
      } else if (st !== -1) {
        end = st;
        termLen = 2;
      }
      // As in xterm, an ESC that does not start the ST ends an unterminated OSC (a program stopped mid-sequence, or
      // binary output): what follows is parsed afresh, so the shell's own sequences after it are not swallowed.
      const esc = data.indexOf(ESC, start + 2);
      if (esc !== -1 && (end === -1 || esc < end) && esc + 1 < data.length && data[esc + 1] !== '\\') {
        text += data.slice(start, esc);
        i = esc;
        continue;
      }
      if (end === -1) {
        if (data.length - start > MAX_OSC) {
          text += data.slice(start);
        } else this.pending = data.slice(start);
        break;
      }
      const body = data.slice(start + 2, end);
      let event: ShellEvent | null = null;
      try {
        const checked = checkNonce(body, this.nonce);
        event = checked === null ? null : interpret(checked);
      } catch {
        // A malformed sequence must never take the terminal (or the pty process) down; it shows as text.
      }
      if (event) {
        flush();
        events.push(event);
      } else {
        text += data.slice(start, end + termLen);
      }
      i = end + termLen;
    }
    flush();
    return events;
  }
}

/** Removes ANSI escape sequences, for storing and searching block output as plain text. */
/**
 * SM-18: ConPTY (Windows) breaks a wrapped line once the screen is full: it writes CRLF, moves the cursor back to the
 * last cell of the row above (`ESC[<row>;<cols>H`) and prints that cell's character again before the rest. Verified on
 * Windows 11 with node-pty 1.1.0 (fixtures in test/fixtures). This puts such lines back together. The repeated
 * character must match, so ordinary output with cursor moves is left alone; other platforms never produce it.
 */
// eslint-disable-next-line no-control-regex
const CONPTY_WRAP = /([^\r\n\x1b])((?:\x1b\[[0-9;]*m)*)\r\n\x1b\[\d+;\d+H((?:\x1b\[[0-9;]*m)*)\1/g;
export function rejoinConptyWraps(text: string): string {
  let prev: string;
  let out = text;
  // A line wrapped several times chains the pattern; each pass rejoins one break per match.
  do {
    prev = out;
    out = out.replace(CONPTY_WRAP, '$1$2$3');
  } while (out !== prev);
  return out;
}

/**
 * SM-18, SM-20: ConPTY (Windows) sometimes redraws the whole screen in the middle of a command, for example when the
 * terminal is resized: it hides the cursor, homes it (`ESC[?25l ESC[H`), writes every row followed by `ESC[K` and CRLF,
 * then puts the cursor back and shows it (`ESC[<row>;<col>H ESC[?25h`). Verified on Windows 11 with node-pty 1.1.0 and
 * Windows PowerShell 5.1 (fixture test/fixtures/conpty-repaint-rerun.json). Such a frame repeats whatever was on
 * screen, including earlier prompts and the previous command's output, so taken as output it puts those lines into
 * the block. This turns raw block output into plain text with each frame resolved:
 * - if the block's own command line (`prompt` + `command`) is on the redrawn screen, the rows below it are the whole
 *   block so far and replace what was captured before the frame;
 * - otherwise the screen holds only this block's output (it is longer than the screen): the rows that repeat the end
 *   of what was captured are dropped and only rows after them are added.
 * Only complete frames with both ends are touched, so output on other platforms passes through as `stripAnsi` would.
 */
// eslint-disable-next-line no-control-regex
const CONPTY_FRAME = /(?:\x1b\[\?25l)?\x1b\[H((?:(?!\x1b\[\d+;\d+H\x1b\[\?25h)[\s\S])*?)\x1b\[(\d+);(\d+)H\x1b\[\?25h/g;
export function settleConptyRepaints(raw: string, echo: { prompt: string; command: string }): string {
  if (!raw.includes('\x1b[H')) return stripAnsi(raw);
  const promptLine = (stripAnsi(echo.prompt).split(/\r?\n/).pop() ?? '').trim();
  const command = echo.command.trim();
  let out = '';
  let last = 0;
  for (const m of raw.matchAll(CONPTY_FRAME)) {
    out += stripAnsi(raw.slice(last, m.index));
    last = m.index + m[0].length;
    const rows = stripAnsi(m[1] ?? '')
      .split('\n')
      .map((r) => r.replace(/\r/g, '').trimEnd());
    while (rows.length > 0 && rows[rows.length - 1] === '') rows.pop();
    const echoEnd = findEcho(rows, promptLine, command);
    let kept: string[];
    if (echoEnd !== -1) {
      kept = rows.slice(echoEnd + 1);
      out = '';
    } else {
      const before = out.split('\n').map((l) => l.replace(/\r/g, '').trimEnd());
      if (before.length > 0 && before[before.length - 1] === '') before.pop();
      kept = rows.slice(overlap(before, rows));
      if (out !== '' && !out.endsWith('\n')) out += '\r\n';
    }
    if (kept.length === 0) continue;
    // The cursor goes back to the first column after a finished line; anywhere else the last row is still open.
    out += kept.join('\r\n') + (m[3] === '1' ? '\r\n' : '');
  }
  return out + stripAnsi(raw.slice(last));
}

/** Index of the last row holding the command line, which may wrap over several rows; -1 when it is not on screen. */
function findEcho(rows: string[], promptLine: string, command: string): number {
  if (command === '') return -1;
  for (let k = rows.length - 1; k >= 0; k--) {
    const row = rows[k] ?? '';
    if (promptLine === '') {
      if (row.endsWith(command)) return k;
      continue;
    }
    if (!row.startsWith(promptLine)) continue;
    let text = row;
    let j = k;
    while (!text.endsWith(command) && text.length < promptLine.length + command.length + 1 && j + 1 < rows.length) text += rows[++j] ?? '';
    if (text.endsWith(command)) return j;
  }
  return -1;
}

/** How many of the screen's first rows repeat the end of what was already captured. */
function overlap(before: string[], rows: string[]): number {
  for (let n = Math.min(before.length, rows.length); n > 0; n--) {
    let same = true;
    for (let i = 0; i < n && same; i++) same = before[before.length - n + i] === rows[i];
    if (same) return n;
  }
  return 0;
}

export function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]|\x1b[@-Z\\-_]/g, '');
}
