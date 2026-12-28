import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { describe, expect, it } from 'vitest';
import { AcpAgentSession, claudeSandbox, codexSandbox, createRuntimes, modeRefusal, olderThan, openCodePermissionEnv, pickModeForProfile, type AdapterLocator } from '../src/index.ts';

const PROFILES = ['ask', 'read-only', 'auto-edit', 'autonomous'] as const;

describe('agent sandbox pass-through (CN-04, CN-05)', () => {
  it('never picks a Codex preset that switches its sandbox off', () => {
    for (const p of PROFILES) expect(codexSandbox(p, 'linux').env?.INITIAL_AGENT_MODE).not.toBe('agent-full-access');
    expect(codexSandbox('ask', 'linux').env).toEqual({ INITIAL_AGENT_MODE: 'read-only' });
    expect(codexSandbox('auto-edit', 'linux').env).toEqual({ INITIAL_AGENT_MODE: 'workspace-write' });
    expect(codexSandbox('autonomous', 'linux').env).toEqual({ INITIAL_AGENT_MODE: 'agent' });
    const codexModes = ['read-only', 'workspace-write', 'agent', 'agent-full-access'].map((id) => ({ id, name: id, description: null }));
    expect(pickModeForProfile('autonomous', codexModes)).toBe('agent');
  });

  it('claims a sandbox only where it was verified', () => {
    for (const p of PROFILES) {
      expect(codexSandbox(p, 'linux').state).toBe('commands-sandboxed');
      expect(codexSandbox(p, 'win32').state).toBe('not-sandboxed');
      expect(codexSandbox(p, 'darwin').state).toBe('not-sandboxed');
      expect(claudeSandbox(p, 'linux').state).toBe('commands-sandboxed');
      expect(claudeSandbox(p, 'win32')).toEqual({ state: 'not-sandboxed' });
    }
  });

  it('asks Claude Code to fail closed and to ignore the unsandboxed escape', () => {
    expect(claudeSandbox('ask', 'linux').sessionMeta).toEqual({
      claudeCode: { options: { sandbox: { enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false } } },
    });
  });

  it('reports the badge from the runtime: fake, OpenCode and Gemini CLI are not sandboxed', () => {
    const runtimes = createRuntimes({ adapterEntry: () => null, nodeCommand: () => ({ command: process.execPath, args: [] }), nodeEnv: () => ({}) } satisfies AdapterLocator, { fakeAgentEntry: FAKE_AGENT_ENTRY });
    expect(runtimes.get('codex')!.sandboxFor('auto-edit', 'linux')).toBe('commands-sandboxed');
    expect(runtimes.get('claude-code')!.sandboxFor('auto-edit', 'win32')).toBe('not-sandboxed');
    expect(runtimes.get('opencode')!.sandboxFor('auto-edit', 'linux')).toBe('not-sandboxed');
    for (const p of PROFILES) expect(runtimes.get('gemini')!.sandboxFor(p, 'linux')).toBe('not-sandboxed');
    expect(runtimes.get('fake')!.sandboxFor('autonomous', 'linux')).toBe('not-sandboxed');
  });

  it('makes OpenCode ask, over what the user allows, but keeps the rest of their rules', () => {
    const rules = (profile: (typeof PROFILES)[number], own?: string) => JSON.parse(openCodePermissionEnv(profile, own === undefined ? {} : { OPENCODE_PERMISSION: own }).OPENCODE_PERMISSION ?? 'null') as unknown;
    expect(rules('ask')).toEqual({ edit: 'ask', bash: 'ask' });
    expect(rules('read-only')).toEqual({ edit: 'ask', bash: 'ask' });
    expect(rules('auto-edit', '{"edit":"deny"}')).toEqual({ edit: 'deny', bash: 'ask' });
    expect(rules('autonomous')).toBeNull();
    // The last matching rule wins in OpenCode, so ADE's come last.
    expect(Object.keys(rules('ask', '{"bash":"allow","*":"allow","webfetch":"deny"}') as object)).toEqual(['*', 'webfetch', 'edit', 'bash']);
    expect(rules('ask', 'not json')).toEqual({ edit: 'ask', bash: 'ask' });
  });

  it('maps profiles to the modes Gemini CLI advertises', () => {
    // Gemini CLI's buildAvailableModes: default, autoEdit, yolo, and plan when plan mode is on.
    const modes = ['default', 'autoEdit', 'yolo', 'plan'].map((id) => ({ id, name: id, description: null }));
    expect(pickModeForProfile('ask', modes)).toBe('default');
    expect(pickModeForProfile('auto-edit', modes)).toBe('autoEdit');
    expect(pickModeForProfile('autonomous', modes)).toBe('yolo');
    expect(pickModeForProfile('read-only', modes)).toBe('plan');
    expect(pickModeForProfile('read-only', modes.slice(0, 3))).toBeNull();
  });

  it('compares versions for the minimum Gemini CLI that knows --acp', () => {
    expect(olderThan('0.32.1', '0.33.0')).toBe(true);
    expect(olderThan('0.33.0', '0.33.0')).toBe(false);
    expect(olderThan('0.71.1', '0.33.0')).toBe(false);
    expect(olderThan('1.0.0', '0.33.0')).toBe(false);
    expect(olderThan('not a version', '0.33.0')).toBe(false);
  });

  it('sends the session _meta on session/new', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ade-meta-'));
    const meta = claudeSandbox('ask', 'linux').sessionMeta!;
    const session = await AcpAgentSession.start({ command: process.execPath, args: [FAKE_AGENT_ENTRY] }, { ...process.env } as Record<string, string>, { cwd: dir, permissionProfile: 'ask', sessionMeta: meta });
    let said = '';
    session.onEvent((e) => {
      if (e.type === 'agent.message.chunk') said += e.text;
    });
    try {
      await session.prompt([{ type: 'text', text: 'meta' }]);
      expect(JSON.parse(said.replace(/^Meta: /, ''))).toEqual(meta);
    } finally {
      await session.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });
});

describe('modes picked during a session (AP-01, CN-12, rule 5)', () => {
  it("refuses a mode that switches the agent's sandbox off, on every profile", () => {
    for (const p of PROFILES) expect(modeRefusal(p, 'agent-full-access')).toMatch(/sandbox off/);
  });

  it('refuses an Autonomous mode unless the session started on Autonomous', () => {
    for (const mode of ['bypassPermissions', 'agent', 'yolo']) {
      for (const p of ['ask', 'read-only', 'auto-edit'] as const) expect(modeRefusal(p, mode), `${p} ${mode}`).toMatch(/without asking/);
      expect(modeRefusal('autonomous', mode)).toBeNull();
    }
  });

  it('allows the other modes', () => {
    for (const p of PROFILES) for (const mode of ['default', 'acceptEdits', 'plan', 'read-only', 'workspace-write', 'build']) expect(modeRefusal(p, mode)).toBeNull();
  });
});
