import { globToRegExp } from '../../fence.ts';
import { basename, type Detector, type RawFinding } from '../model.ts';

/**
 * RV-18 Agent and tool configuration: files that steer later sessions, agents or editors. An edit here outlives the
 * session, so every one is "Look closely", with one sentence on why it matters.
 */

const RULES: { globs: string[]; why: string }[] = [
  { globs: ['**/CLAUDE.md', '**/AGENTS.md', '**/CLAUDE.local.md', '**/GEMINI.md'], why: 'Later sessions read this file as instructions.' },
  { globs: ['.claude/**'], why: 'Claude Code reads its settings, hooks, commands and skills from here.' },
  { globs: ['.codex/**'], why: 'Codex reads its configuration from here.' },
  { globs: ['.agents/**'], why: 'Agents read skills and instructions from here.' },
  { globs: ['.opencode/**', 'opencode.json'], why: 'OpenCode reads its configuration, agents and commands from here.' },
  { globs: ['.gemini/**'], why: 'Gemini CLI reads its settings, commands, extensions and skills from here.' },
  { globs: ['.mcp.json'], why: 'Agents start the MCP servers listed here, with your permissions.' },
  { globs: ['.ade/**'], why: 'ADE reads workflows, skills, setup commands and run configurations from here.' },
  { globs: ['.vscode/tasks.json'], why: 'Editors run these tasks, some of them when the folder opens.' },
];

export function agentConfigReason(path: string): string | null {
  return RULES.find((r) => r.globs.some((g) => globToRegExp(g, false).test(path)))?.why ?? null;
}

export const agentConfigDetector: Detector = {
  category: 'agent-config',
  detect(ctx) {
    const out: RawFinding[] = [];
    for (const file of ctx.files) {
      const why = agentConfigReason(file.path);
      if (!why) continue;
      const verb = file.status === 'added' ? 'Adds' : file.status === 'deleted' ? 'Deletes' : 'Changes';
      out.push({
        category: 'agent-config',
        kind: 'agent-config',
        weight: 'close',
        path: file.path,
        line: null,
        title: `${verb} ${file.path}`,
        detail: why,
        subject: file.path,
        content: `${file.status}|${file.newSha}`,
        terms: [basename(file.path), file.path],
      });
    }
    return out;
  },
};
