import type { PermissionOption, SensitiveRoute, SessionEvent } from '@ade/contracts';
import { repoPath } from '../receipt.ts';
import { wordRe, type RawFinding } from './model.ts';

/**
 * RV-18: who asked for a finding and how it got into the diff, from the session's stored events only. A mention is
 * one of the user's prompts naming the package, file or host; a route is the command (or edit) behind it and who
 * answered its permission request: the user, a workspace rule or the permission profile.
 */

export interface PromptSeen {
  turnIndex: number;
  text: string;
}

export interface Answer {
  /** `approved` only when the user allowed it; a rule or the profile counts whatever it decided. */
  kind: 'approved' | 'rule' | 'profile' | 'rejected';
}

export interface CommandSeen {
  turnIndex: number;
  command: string;
  answer: Answer | null;
}

export interface EditSeen {
  turnIndex: number;
  title: string;
  answer: Answer | null;
}

export interface SensitiveFacts {
  prompts: PromptSeen[];
  commands: CommandSeen[];
  /** Reported edits by repository path. */
  edits: Map<string, EditSeen[]>;
}

/** The command in an execute title: "Run npm install x" and "`npm install x`" both give "npm install x". */
export function titleCommand(title: string): string {
  return title
    .trim()
    .replace(/^(?:run|running|execute|bash|shell|terminal)\s*:?\s+/i, '')
    .replace(/^`+|`+$/g, '')
    .trim();
}

const promptText = (e: Extract<SessionEvent, { type: 'user.message' }>) => e.content.flatMap((b) => (b.type === 'text' ? [b.text] : b.type === 'resource' ? [b.name] : [])).join('\n');

function answerOf(decidedBy: string, allowed: boolean): Answer {
  if (decidedBy.startsWith('rule:')) return { kind: 'rule' };
  if (decidedBy.startsWith('profile:')) return { kind: 'profile' };
  return { kind: allowed ? 'approved' : 'rejected' };
}

/** Prompts, commands and reported edits with their turns and answers. `roots` are the worktree's absolute paths. */
export function sensitiveFacts(events: readonly SessionEvent[], roots: readonly string[]): SensitiveFacts {
  const prompts: PromptSeen[] = [];
  const pending: string[] = [];
  let turn = -1;
  const requests = new Map<string, { toolCallId: string; options: PermissionOption[] }>();
  const answers = new Map<string, Answer>();
  const calls = new Map<string, { turnIndex: number; title: string; kind: string; paths: Set<string> }>();
  const started: CommandSeen[] = [];
  for (const e of events) {
    switch (e.type) {
      case 'user.message':
        pending.push(promptText(e));
        break;
      case 'turn.started':
        turn = e.index;
        for (const text of pending.splice(0)) prompts.push({ turnIndex: turn, text });
        break;
      case 'permission.requested':
        requests.set(e.requestId, { toolCallId: e.toolCallId, options: e.options });
        if (!calls.has(e.toolCallId) && e.kind === 'execute') calls.set(e.toolCallId, { turnIndex: Math.max(turn, 0), title: e.title, kind: 'execute', paths: new Set() });
        break;
      case 'permission.decided': {
        const req = requests.get(e.requestId);
        if (!req) break;
        const option = e.decision.outcome === 'selected' ? req.options.find((o) => o.optionId === (e.decision as { optionId: string }).optionId) : undefined;
        answers.set(req.toolCallId, answerOf(e.decidedBy, !!option?.kind.startsWith('allow')));
        break;
      }
      case 'tool.call':
      case 'tool.update': {
        const prev = calls.get(e.toolCallId);
        if (e.type === 'tool.update' && !prev) break;
        const call = prev ?? { turnIndex: Math.max(turn, 0), title: '', kind: e.type === 'tool.call' ? e.kind : 'other', paths: new Set<string>() };
        if (e.title) call.title = e.title;
        if (e.type === 'tool.call') {
          call.kind = e.kind;
          for (const l of e.locations) addPath(call.paths, l, roots);
        }
        for (const c of e.content ?? []) if (c.type === 'diff') addPath(call.paths, c.path, roots);
        calls.set(e.toolCallId, call);
        break;
      }
      case 'command.started':
        started.push({ turnIndex: Math.max(turn, 0), command: e.command, answer: null });
        break;
      default:
        break;
    }
  }
  const commands: CommandSeen[] = [];
  const edits = new Map<string, EditSeen[]>();
  for (const [id, c] of calls) {
    const answer = answers.get(id) ?? null;
    if (c.kind === 'execute') commands.push({ turnIndex: c.turnIndex, command: titleCommand(c.title), answer });
    else if (c.kind === 'edit' || c.kind === 'delete' || c.kind === 'move') {
      for (const p of c.paths) edits.set(p, [...(edits.get(p) ?? []), { turnIndex: c.turnIndex, title: c.title, answer }]);
    }
  }
  // Commands ADE ran for the agent (terminal/create) that no execute call already reported.
  for (const s of started) if (!commands.some((c) => c.turnIndex === s.turnIndex && c.command === s.command)) commands.push(s);
  return { prompts, commands, edits };
}

function addPath(into: Set<string>, reported: string, roots: readonly string[]) {
  const p = repoPath(reported, [...roots]);
  if (p) into.add(p);
}

/** The first prompt that names any of the terms as a whole word (case-insensitive). */
export function findMention(terms: readonly string[], prompts: readonly PromptSeen[]): { turnIndex: number } | null {
  const res = terms.filter((t) => t.trim().length >= 2).map((t) => wordRe(t.trim()));
  if (!res.length) return null;
  const hit = prompts.find((p) => res.some((re) => re.test(p.text)));
  return hit ? { turnIndex: hit.turnIndex } : null;
}

/** Install commands per ecosystem. */
const INSTALL: Record<string, RegExp> = {
  npm: /\b(?:npm|pnpm|yarn|bun)\s+(?:[\w-]+\s+)*?(?:i|install|add)\b/i,
  python: /\b(?:pip3?|python3?\s+-m\s+pip|uv\s+pip)\s+install\b|\b(?:uv|poetry|pdm|pipenv)\s+(?:add|install)\b/i,
  cargo: /\bcargo\s+(?:add|install)\b/i,
  go: /\bgo\s+(?:get|install|mod\s+tidy)\b/i,
  dotnet: /\bdotnet\s+add\s+(?:\S+\s+)?package\b/i,
};

/** True when the command installs packages of that ecosystem and, when a name is given, names it. */
export function isInstallCommand(command: string, ecosystem: string, name?: string): boolean {
  const re = INSTALL[ecosystem];
  if (!re?.test(command)) return false;
  return !name || wordRe(name).test(command);
}

function fromAnswer(answer: Answer | null, extra: { command: string; turnIndex: number }): SensitiveRoute {
  if (!answer || answer.kind === 'rejected') return { kind: 'none', ...extra };
  return { kind: answer.kind, ...extra };
}

const clip = (s: string) => (s.length > 300 ? `${s.slice(0, 299)}…` : s);

/**
 * How a finding came about. Dependencies: the install command that names the package (the latest one up to the
 * finding's turn, else any). Other findings: the reported edit of that file in the finding's turn and its approval.
 * `origin` is what Trace said about the finding's line; a user edit in ADE is the user's own route.
 */
export function routeFor(raw: Pick<RawFinding, 'path' | 'install'>, facts: SensitiveFacts, origin: { turnIndex: number | null; kind: string } | null): SensitiveRoute {
  if (origin?.kind === 'user') return { kind: 'user' };
  if (raw.install) {
    const { ecosystem, name } = raw.install;
    const named = facts.commands.filter((c) => isInstallCommand(c.command, ecosystem, name));
    const upTo = origin?.turnIndex != null ? named.filter((c) => c.turnIndex <= origin.turnIndex!) : named;
    const pick = (upTo.length ? upTo : named).at(-1);
    if (!pick) return { kind: 'none' };
    return fromAnswer(pick.answer, { command: clip(pick.command), turnIndex: pick.turnIndex });
  }
  const edits = facts.edits.get(raw.path) ?? [];
  const inTurn = origin?.turnIndex != null ? edits.filter((e) => e.turnIndex === origin.turnIndex) : edits;
  const answered = inTurn.filter((e) => e.answer && e.answer.kind !== 'rejected').at(-1);
  if (answered) return fromAnswer(answered.answer, { command: clip(answered.title), turnIndex: answered.turnIndex });
  return { kind: 'none' };
}
