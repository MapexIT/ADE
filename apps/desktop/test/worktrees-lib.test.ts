import type { WorktreeRow } from '@ade/contracts';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/renderer/src/lib/bridge.ts', () => ({ host: { call: vi.fn(), on: vi.fn(() => () => undefined) }, pty: { call: vi.fn(), on: vi.fn(() => () => undefined) } }));

const { barShares, filterRows, idleText, mergeLive, processesText, sizeState, sizeText, sortRows, stateText, tickedRows, toggleTick, totalsLine } = await import('../src/renderer/src/lib/worktrees.ts');

const NOW = Date.parse('2026-12-01T12:00:00Z');
const DAY = 86_400_000;
const GB = 1024 ** 3;
const iso = (ms: number) => new Date(ms).toISOString();

const row = (over: Partial<WorktreeRow> & { path: string }): WorktreeRow => ({
  sessionId: over.path,
  title: over.path,
  agentId: 'fake',
  branch: `ade/${over.path}`,
  state: 'ready',
  endedAt: null,
  landedAt: null,
  lastEventAt: iso(NOW - DAY),
  size: null,
  processes: [],
  ports: [],
  verdict: { kind: 'nothing', where: null, uncommitted: 0, untracked: 0, commitsOnlyHere: 0, files: [] },
  canSlim: true,
  slimReason: null,
  needsSetup: false,
  ...over,
});
const size = (total: number, rebuildable: number, agoMs = 4 * 60_000) => ({ total, work: total - rebuildable, rebuildable, measuredAt: iso(NOW - agoMs), folders: [], unavailable: false });
const proc = (pid: number) => ({ pid, parentPid: 1, name: 'node', commandLine: 'node x', memoryBytes: null, startedAt: null, reason: 'runs-from-folder' as const, isAgent: false });

const checkout = row({ path: 'repo', sessionId: null, title: 'Your checkout', agentId: null, branch: null, state: null, lastEventAt: null });
const big = row({ path: 'big', title: 'Big', size: size(10 * GB, 8 * GB), lastEventAt: iso(NOW - 2 * DAY) });
const old = row({ path: 'old', title: 'Old', size: size(2 * GB, 1 * GB), lastEventAt: iso(NOW - 9 * DAY), processes: [proc(1), proc(2)], ports: [3000] });
const landed = row({ path: 'landed', title: 'Landed', state: 'landed', endedAt: iso(NOW - 12 * DAY), landedAt: iso(NOW - 12 * DAY), lastEventAt: iso(NOW - 12 * DAY), ports: [3000, 5173] });
const unmeasured = row({ path: 'new', title: 'Another', state: 'working', lastEventAt: iso(NOW - 60_000) });
const all = [checkout, big, old, landed, unmeasured];

describe('worktrees page helpers', () => {
  it('filters: idle for 7 days, ended, with processes', () => {
    expect(filterRows(all, 'all', NOW)).toHaveLength(5);
    expect(filterRows(all, 'idle', NOW).map((r) => r.path)).toEqual(['old', 'landed']);
    expect(filterRows(all, 'ended', NOW).map((r) => r.path)).toEqual(['landed']);
    expect(filterRows(all, 'processes', NOW).map((r) => r.path)).toEqual(['old']);
  });

  it('sorts with the checkout first: by size (unmeasured last), idle time, name', () => {
    expect(sortRows(all, 'size').map((r) => r.path)).toEqual(['repo', 'big', 'old', 'new', 'landed']);
    expect(sortRows(all, 'idle').map((r) => r.path)).toEqual(['repo', 'landed', 'old', 'big', 'new']);
    expect(sortRows(all, 'name').map((r) => r.path)).toEqual(['repo', 'new', 'big', 'landed', 'old']);
  });

  it('writes the totals line', () => {
    expect(totalsLine({ rows: all, freeBytes: 38 * GB, processesAvailable: true, portsAvailable: true })).toBe(
      '4 worktrees · 12 GB (2 measured), of which 9.0 GB can be rebuilt · 38 GB free on this drive · 2 processes · 2 ports',
    );
    expect(totalsLine({ rows: [checkout], freeBytes: null, processesAvailable: false, portsAvailable: false })).toBe('0 worktrees · processes not available · ports not available');
  });

  it('says states, sizes and idle time in words', () => {
    expect(stateText(checkout, NOW)).toBe('Your checkout');
    expect(stateText(landed, NOW)).toBe('Landed 12 days ago');
    expect(stateText(big, NOW)).toBe('Ready for review');
    expect(stateText(row({ path: 'x', state: 'discarded' }), NOW)).toBe('Ended');
    expect(idleText(old, NOW)).toBe('Idle 9 days');
    expect(idleText(unmeasured, NOW)).toBeNull();
    expect(idleText(checkout, NOW)).toBeNull();
    expect(sizeState(unmeasured, [], NOW)).toBe('Not measured');
    expect(sizeState(unmeasured, ['new'], NOW)).toBe('Measuring');
    expect(sizeState(unmeasured, ['big', 'new'], NOW)).toBe('Waiting to be measured');
    expect(sizeState(big, [], NOW)).toBe('Measured 4 min ago');
    expect(sizeState(row({ path: 'u', size: { ...size(0, 0), unavailable: true } }), [], NOW)).toBe('Not available');
    expect(sizeText(big)).toBe('10 GB · 8.0 GB can be rebuilt');
    expect(processesText(old, true)).toBe('2 processes');
    expect(processesText(big, true)).toBe('No processes');
    expect(processesText(big, false)).toBe('Processes not available');
    expect(barShares(old, 10 * GB)).toEqual({ work: 0.1, rebuildable: 0.1 });
  });

  it('ticks rows, never the checkout, and drops rows that are gone', () => {
    let t = toggleTick(new Set(), checkout);
    expect(t.size).toBe(0);
    t = toggleTick(toggleTick(t, big), old);
    expect(tickedRows(all, t).map((r) => r.path)).toEqual(['big', 'old']);
    expect(tickedRows([checkout, old], t).map((r) => r.path)).toEqual(['old']);
    expect(toggleTick(t, big).has('big')).toBe(false);
  });

  it('merges a poll of processes and ports into the view', () => {
    const view = { workspaceId: 'w', rows: [big], leftovers: [], freeBytes: 1, lowSpace: false, strayPorts: [], ports: [], portsAvailable: true, portsReason: null, processesAvailable: true, processesReason: null, attention: [], measuring: [], pollMs: 5000 };
    const merged = mergeLive(view, { workspaceId: 'w', rows: [{ path: 'big', processes: [proc(9)], ports: [8080], canSlim: false, slimReason: 'Stop its process first.' }], ports: [], strayPorts: [], portsAvailable: true, portsReason: null, processesAvailable: true, processesReason: null, attention: ['x'] });
    expect(merged.rows[0]).toMatchObject({ size: big.size, ports: [8080], canSlim: false, slimReason: 'Stop its process first.' });
    expect(merged.attention).toEqual(['x']);
  });
});
