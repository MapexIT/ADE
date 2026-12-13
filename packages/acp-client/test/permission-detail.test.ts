import { describe, expect, it } from 'vitest';
import { permissionDetail } from '../src/mapping.ts';

describe('permission request detail', () => {
  it('is the command of a shell call, as before', () => {
    expect(permissionDetail({ kind: 'execute', rawInput: { command: 'npm test' } })).toBe('npm test');
    expect(permissionDetail({ kind: 'execute', rawInput: { command: ['git', 'status'] } })).toBe('git status');
    expect(permissionDetail({ kind: 'edit', rawInput: { file_path: 'a.ts' } })).toBeNull();
    expect(permissionDetail({ kind: 'edit', rawInput: { plan: '# not a plan' } })).toBeNull();
  });

  it("AP-13: is the plan of Claude Code's ExitPlanMode (rawInput.plan, also sent as text content)", () => {
    const plan = '# Plan\n\n1. Add a cache.';
    expect(
      permissionDetail({ kind: 'switch_mode', rawInput: { plan, planFilePath: '/home/u/.claude/plans/x.md' }, content: [{ type: 'content', content: { type: 'text', text: plan } }] }),
    ).toBe(plan);
  });

  it("AP-13: is the plan of codex-acp's plan review (rawInput.plan only)", () => {
    expect(permissionDetail({ kind: 'switch_mode', rawInput: { plan: '- step one' } })).toBe('- step one');
  });

  it('AP-13: falls back to text content, and is null for EnterPlanMode, which carries no plan', () => {
    expect(permissionDetail({ kind: 'switch_mode', content: [{ type: 'content', content: { type: 'text', text: 'a' } }, { type: 'content', content: { type: 'text', text: 'b' } }] })).toBe('a\n\nb');
    expect(permissionDetail({ kind: 'switch_mode', rawInput: {} })).toBeNull();
    expect(permissionDetail({ kind: 'switch_mode', rawInput: { plan: '  ' }, content: [] })).toBeNull();
  });

  it('AP-13: keeps at most 200,000 characters of a plan', () => {
    expect(permissionDetail({ kind: 'switch_mode', rawInput: { plan: 'x'.repeat(250_000) } })?.length).toBe(200_000);
  });
});
