import type { AgentId, ContainmentStatus } from '@ade/contracts';

/** One step towards a working host sandbox: words, and a command to copy when there is one. */
export interface SandboxStep {
  text: string;
  command?: string;
}

/**
 * CN-12: the ACP adapter an agent needs inside WSL, by the commands ADE looks for there (`WSL_COMMANDS` in
 * host/containment.ts). npm packages are the ones ADE bundles; other agents only name their command.
 */
const WSL_ADAPTERS: Partial<Record<AgentId, { command: string; install?: string }>> = {
  'claude-code': { command: 'claude-agent-acp', install: 'npm i -g @agentclientprotocol/claude-agent-acp' },
  codex: { command: 'codex-acp', install: 'npm i -g @agentclientprotocol/codex-acp' },
  opencode: { command: 'opencode' },
  gemini: { command: 'gemini' },
};

function adapterStep(agentId: AgentId | null, agentLabel: string, distro: string): SandboxStep {
  const adapter = agentId ? WSL_ADAPTERS[agentId] : undefined;
  if (adapter?.install)
    return { text: `Inside ${distro}, install Node.js and ${agentLabel}'s ACP adapter, then sign in to ${agentLabel} there once in its own terminal UI.`, command: adapter.install };
  if (adapter) return { text: `Inside ${distro}, install ${agentLabel} so that \`${adapter.command}\` is on the PATH, then sign in to it there once.` };
  return { text: `Inside ${distro}, install the agent and its ACP adapter, then sign in to it there once.` };
}

/**
 * What to do so that sessions can run in the host sandbox, from what the probe found. Empty when it already works
 * or when this platform has no host sandbox yet. Pure.
 */
export function sandboxSteps(status: ContainmentStatus, agent: { id: AgentId | null; label: string; missing: boolean }): SandboxStep[] {
  const recheck: SandboxStep = { text: 'Select Check again. ADE tests the sandbox before it calls a session sandboxed.' };
  if (status.kind === 'bubblewrap') {
    if (status.available) return [];
    return [
      { text: 'Install bubblewrap with your package manager. On Debian and Ubuntu:', command: 'sudo apt install bubblewrap' },
      { text: 'On Fedora:', command: 'sudo dnf install bubblewrap' },
      { text: 'On Arch:', command: 'sudo pacman -S bubblewrap' },
      {
        text: 'If bubblewrap is installed but cannot start, the system blocks unprivileged user namespaces. Ubuntu 24.04 and newer do this through AppArmor: allow bwrap there, or ask whoever manages the machine.',
      },
      recheck,
    ];
  }
  if (status.kind === 'wsl') {
    const distro = status.distro ?? 'the distribution';
    if (status.available) return agent.missing ? [adapterStep(agent.id, agent.label, distro), recheck] : [];
    const steps: SandboxStep[] = [];
    if (!status.distro) steps.push({ text: 'Install WSL2 with Ubuntu from PowerShell, then restart Windows.', command: 'wsl --install' });
    steps.push({ text: `Open ${status.distro ?? 'Ubuntu'} and install bubblewrap.`, command: 'sudo apt update && sudo apt install bubblewrap' });
    steps.push(adapterStep(agent.id, agent.label, status.distro ?? 'Ubuntu'));
    steps.push(recheck);
    return steps;
  }
  return [];
}
