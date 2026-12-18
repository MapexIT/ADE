import type { CommandBlock } from '@ade/contracts';
import { rejoinConptyWraps, settleConptyRepaints, stripAnsi, type ShellEvent } from './parser.ts';

export const MAX_OUTPUT = 256 * 1024;
const MAX_TYPED = 4096;

/**
 * Turns shell events into command blocks (SM-01): command text, cwd, start, end, exit code and output.
 * Builder pattern over the event stream; `onBlock` fires when a block opens and again when it completes.
 */
export class BlockBuilder {
  private cwd: string | null = null;
  private commandLine: string | null = null;
  private current: CommandBlock | null = null;
  private inOutput = false;
  private typed = '';
  private inPrompt = false;
  /** The prompt as printed (between OSC 133 A and B), to find the command line in a ConPTY repaint. */
  private prompt = '';
  private currentPrompt = '';
  private nextId = 1;
  readonly blocks: CommandBlock[] = [];

  /** HI-13: forgets finished blocks; the running one (if any) carries on. */
  clearFinished(): void {
    this.blocks.length = 0;
  }
  /** True once any integration sequence was seen; a shell without it falls back to plain (SM-02). */
  integrated = false;

  private readonly onBlock: (block: CommandBlock) => void;
  private readonly now: () => number;
  private readonly idPrefix: string;

  constructor(onBlock: (block: CommandBlock) => void = () => undefined, now: () => number = Date.now, idPrefix = 'b') {
    this.onBlock = onBlock;
    this.now = now;
    this.idPrefix = idPrefix;
  }

  get currentCwd(): string | null {
    return this.cwd;
  }

  get running(): CommandBlock | null {
    return this.current && this.current.endedAt === null ? this.current : null;
  }

  push(event: ShellEvent): void {
    switch (event.type) {
      case 'cwd':
        this.cwd = event.path;
        this.integrated = true;
        return;
      case 'prompt-start':
        this.integrated = true;
        this.inPrompt = true;
        this.typed = '';
        this.prompt = '';
        return;
      case 'command-start':
        this.integrated = true;
        this.inPrompt = false;
        this.typed = '';
        return;
      case 'command-line':
        this.commandLine = event.command;
        return;
      case 'output-start': {
        this.integrated = true;
        const command = (this.commandLine ?? stripAnsi(this.typed)).trim();
        // A second output start with no command end in between (PowerShell's Enter on an incomplete line, which only
        // shows the continuation prompt) is the same command, now complete: it keeps its block instead of leaving one
        // that runs for ever.
        const again = this.current && this.current.endedAt === null ? this.current.id : null;
        this.current = {
          id: again ?? `${this.idPrefix}${this.nextId++}`,
          command,
          cwd: this.cwd,
          startedAt: this.now(),
          endedAt: null,
          exitCode: null,
          output: '',
          truncated: false,
        };
        this.inOutput = true;
        this.currentPrompt = this.prompt;
        this.commandLine = null;
        this.onBlock(this.current);
        return;
      }
      case 'command-end': {
        this.integrated = true;
        this.inOutput = false;
        if (!this.current) return; // empty prompt (Enter on a blank line)
        if (this.current.command === '' && stripAnsi(this.current.output).trim() === '') {
          this.current = null; // some shells report a blank line as a command
          return;
        }
        const done: CommandBlock = { ...this.current, endedAt: this.now(), exitCode: event.exitCode, output: settleConptyRepaints(rejoinConptyWraps(this.current.output), { prompt: this.currentPrompt, command: this.current.command }) };
        this.blocks.push(done);
        this.current = null;
        this.onBlock(done);
        return;
      }
      case 'text':
        if (this.inOutput && this.current) {
          const next = this.current.output + event.text;
          if (next.length > MAX_OUTPUT) {
            // Keep the tail and say so (SM-18 does not claim a problem was fixed from cut output).
            this.current.output = next.slice(next.length - MAX_OUTPUT);
            this.current.truncated = true;
          } else this.current.output = next;
        } else if (this.inPrompt) {
          if (this.prompt.length < 4096) this.prompt += event.text;
        } else {
          // Text between prompts (a program printing after its command ended, a paste) must not grow without end:
          // only the last few KB can be the command line.
          const typed = this.typed + event.text;
          this.typed = typed.length > MAX_TYPED ? typed.slice(typed.length - MAX_TYPED) : typed;
        }
        return;
      case 'notify':
        return;
    }
  }
}
