import { describe, expect, it } from 'vitest';
import type { ContainmentStatus } from '@ade/contracts';
import { sandboxSteps } from '../src/renderer/src/lib/sandbox-steps.ts';

const status = (s: Partial<ContainmentStatus>): ContainmentStatus => ({ kind: 'bubblewrap', available: false, reason: null, distro: null, defaultOn: false, agents: [], ...s });
const claude = { id: 'claude-code' as const, label: 'Claude Code', missing: false };

describe('CN-12: steps to turn on the host sandbox', () => {
  it('none when the sandbox works or the platform has none', () => {
    expect(sandboxSteps(status({ available: true }), claude)).toEqual([]);
    expect(sandboxSteps(status({ kind: 'wsl', available: true, distro: 'Ubuntu' }), claude)).toEqual([]);
    expect(sandboxSteps(status({ kind: 'none' }), claude)).toEqual([]);
  });

  it('Linux: install bubblewrap, then check again', () => {
    const steps = sandboxSteps(status({}), claude);
    expect(steps[0]?.command).toBe('sudo apt install bubblewrap');
    expect(steps.at(-1)?.text).toMatch(/^Select Check again/);
  });

  it('Windows without WSL2: install it, bubblewrap and the adapter', () => {
    const steps = sandboxSteps(status({ kind: 'wsl' }), claude);
    expect(steps.map((s) => s.command)).toEqual(['wsl --install', 'sudo apt update && sudo apt install bubblewrap', 'npm i -g @agentclientprotocol/claude-agent-acp', undefined]);
  });

  it('Windows with a distribution: no WSL install step', () => {
    const steps = sandboxSteps(status({ kind: 'wsl', distro: 'Debian' }), claude);
    expect(steps[0]).toMatchObject({ text: 'Open Debian and install bubblewrap.' });
  });

  it('WSL works but the agent is not installed inside: only the adapter', () => {
    const steps = sandboxSteps(status({ kind: 'wsl', available: true, distro: 'Ubuntu' }), { id: 'opencode', label: 'OpenCode', missing: true });
    expect(steps).toHaveLength(2);
    expect(steps[0]?.text).toContain('`opencode` is on the PATH');
  });
});
