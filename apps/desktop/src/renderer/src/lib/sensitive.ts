import type { SensitiveCategory, SensitiveFinding, SensitiveWeight } from '@ade/contracts';

/** RV-18: the words of the Sensitive changes section. Pure, so they are unit tested. */

export const CATEGORY_LABELS: Record<SensitiveCategory, string> = {
  dependencies: 'Dependencies',
  secrets: 'Secrets',
  automation: 'Automation',
  'agent-config': 'Agent and tool configuration',
  guards: 'Guards switched off',
  files: 'Files and modes',
  web: 'New web addresses',
};

export const CATEGORY_HINTS: Record<SensitiveCategory, string> = {
  dependencies: 'Packages added, removed or re-versioned, sources that are not a registry, install scripts and lockfiles.',
  secrets: 'Keys and passwords in added lines, shown masked, and new environment or key files.',
  automation: 'CI workflows, container files, Git hooks, attributes, submodules and package scripts.',
  'agent-config': 'Instruction files, agent folders, MCP configuration, .ade/ and editor tasks.',
  guards: 'Lint, type and warning suppressions added.',
  files: 'Executable bits, links, submodule pointers, binary files and files over 1 MB.',
  web: 'Host names in added lines that appear nowhere in the base commit.',
};

export const weightLabel = (w: SensitiveWeight) => (w === 'close' ? 'Look closely' : 'Worth a look');

export const turnText = (f: Pick<SensitiveFinding, 'turnIndex'>) => (f.turnIndex === null ? 'Turn unknown' : `Turn ${f.turnIndex + 1}`);

export const mentionText = (f: Pick<SensitiveFinding, 'mention'>) => (f.mention ? `You mentioned it in turn ${f.mention.turnIndex + 1}` : 'Not mentioned in any prompt');

export const whereText = (f: Pick<SensitiveFinding, 'path' | 'line'>) => (f.line ? `${f.path}:${f.line}` : f.path);

/** How the finding came about, in one sentence. */
export function routeText(f: Pick<SensitiveFinding, 'route' | 'category'>): string {
  const { kind, command, turnIndex } = f.route;
  const turn = turnIndex !== undefined ? ` in turn ${turnIndex + 1}` : '';
  const cmd = command ? `\`${command}\`` : '';
  switch (kind) {
    case 'approved':
      return cmd ? `You approved ${cmd}${turn}` : 'You approved it';
    case 'rule':
      return cmd ? `Answered by a workspace rule: ${cmd}${turn}` : 'Answered by a workspace rule';
    case 'profile':
      return cmd ? `Answered by the permission profile: ${cmd}${turn}` : 'Answered by the permission profile';
    case 'user':
      return 'You edited this file in ADE';
    case 'none':
      if (cmd) return `Ran ${cmd}${turn} without asking you`;
      return f.category === 'dependencies' ? 'No install command seen' : 'No approval was asked';
  }
}

export const seenText = (f: Pick<SensitiveFinding, 'seen'>) => (f.seen === 'yes' ? 'Seen' : f.seen === 'changed' ? 'Changed since seen' : null);

/** Findings that count: not seen as they are now and not on an expected path. */
export const isOpen = (f: Pick<SensitiveFinding, 'seen' | 'expected'>) => f.seen !== 'yes' && !f.expected;

const WARN_LIST = 3;

/**
 * RV-18: the sentence the land confirmation adds while selected files hold sensitive changes not marked as seen,
 * naming the first three. Landing is never refused because of it. Empty when there are none.
 */
export function sensitiveLandWarning(findings: readonly Pick<SensitiveFinding, 'title' | 'path' | 'seen' | 'expected'>[], selected: readonly string[]): string {
  const files = new Set(selected);
  const open = findings.filter((f) => isOpen(f) && files.has(f.path));
  if (!open.length) return '';
  const shown = open.slice(0, WARN_LIST).map((f) => `${f.title} (${f.path}).`);
  const more = open.length > WARN_LIST ? ` And ${open.length - WARN_LIST} more.` : '';
  return `${open.length === 1 ? '1 sensitive change is' : `${open.length} sensitive changes are`} not marked as seen: ${shown.join(' ')}${more}`;
}

/** "Ask the agent why": a message for the user to edit before sending. Secrets are already masked in the title. */
export function askWhyPrompt(f: Pick<SensitiveFinding, 'title' | 'path' | 'line' | 'turnIndex'>): string {
  const when = f.turnIndex === null ? '' : ` in turn ${f.turnIndex + 1}`;
  return `Why did you make this change${when}? ${f.title} (${whereText(f)}). Explain why it is needed and whether there is a safer way. Do not change anything else yet.`;
}
