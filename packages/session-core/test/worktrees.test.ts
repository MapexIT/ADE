import { describe, expect, it } from 'vitest';
import {
  worktreeAgo,
  attribute,
  bytesText,
  lossSentence,
  mentionsPath,
  parseBootTime,
  parseCmdline,
  parseNetstat,
  parseProcStat,
  parseSs,
  parseVmRss,
  parseWindowsProcesses,
  refersToPort,
  slimCandidates,
  lossVerdict,
  lossVerdictText,
  wrongServer,
  wrongServerLine,
  type ProbeProcess,
} from '../src/worktrees.ts';

// Captured on Windows 11 (netstat.exe -ano -p TCP, then -p TCPv6), trimmed.
const NETSTAT_V4 = `
Active Connections

  Proto  Local Address          Foreign Address        State           PID
  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       1776
  TCP    0.0.0.0:445            0.0.0.0:0              LISTENING       4
  TCP    127.0.0.1:3000         0.0.0.0:0              LISTENING       9120
  TCP    127.0.0.1:3000         127.0.0.1:53122        ESTABLISHED     9120
  TCP    192.168.1.20:49812     140.82.112.25:443      ESTABLISHED     5520
`;
const NETSTAT_V6 = `
Active Connections

  Proto  Local Address          Foreign Address        State           PID
  TCP    [::]:135               [::]:0                 LISTENING       1776
  TCP    [::1]:5173             [::]:0                 ABHÖREN         7044
  TCP    [::1]:5173             [::1]:50110            ESTABLISHED     7044
`;
// Captured on Ubuntu 24.04 under WSL 2 (iproute2 6.19), as an ordinary user: own processes carry users:.
const SS = `LISTEN 0      1000   10.255.255.254:53    0.0.0.0:*
LISTEN 0      4096       127.0.0.54:53    0.0.0.0:*
LISTEN 0      5             0.0.0.0:38517 0.0.0.0:* users:(("python3",pid=415,fd=3))
LISTEN 0      511                 *:3000        *:* users:(("node",pid=900,fd=21),("node",pid=901,fd=21))
LISTEN 0      4096                *:5432        *:*
`;

describe('parsers', () => {
  it('reads listening rows of netstat, IPv4 and IPv6, whatever the state word says', () => {
    expect(parseNetstat(NETSTAT_V4)).toEqual([
      { port: 135, pid: 1776, address: '0.0.0.0:135' },
      { port: 445, pid: 4, address: '0.0.0.0:445' },
      { port: 3000, pid: 9120, address: '127.0.0.1:3000' },
    ]);
    expect(parseNetstat(NETSTAT_V6)).toEqual([
      { port: 135, pid: 1776, address: '[::]:135' },
      { port: 5173, pid: 7044, address: '[::1]:5173' },
    ]);
  });

  it('reads ss with and without users:', () => {
    const ports = parseSs(SS);
    expect(ports.filter((p) => p.port === 53).every((p) => p.pid === null)).toBe(true);
    expect(ports.find((p) => p.port === 38517)).toEqual({ port: 38517, pid: 415, address: '0.0.0.0:38517' });
    expect(ports.filter((p) => p.port === 3000).map((p) => p.pid)).toEqual([900, 901]);
    expect(ports.find((p) => p.port === 5432)?.pid).toBeNull();
  });

  it('reads the Windows process list, one object or many, with /Date()/ times', () => {
    const one = parseWindowsProcesses('{"ProcessId":12,"ParentProcessId":4,"Name":"node.exe","ExecutablePath":"C:\\\\n\\\\node.exe","CommandLine":"node x","WorkingSetSize":1024,"CreationDate":"/Date(1794438687594)/"}');
    expect(one).toEqual([{ pid: 12, parentPid: 4, name: 'node.exe', exe: 'C:\\n\\node.exe', commandLine: 'node x', cwd: null, memoryBytes: 1024, startedAt: 1794438687594 }]);
    const many = parseWindowsProcesses('[{"ProcessId":0,"ParentProcessId":0,"Name":"System Idle Process","ExecutablePath":null,"CommandLine":null,"WorkingSetSize":8192,"CreationDate":"2026-12-01T10:00:00Z"},{"Name":"no pid"}]');
    expect(many).toHaveLength(1);
    expect(many[0]!.startedAt).toBe(Date.parse('2026-12-01T10:00:00Z'));
    expect(parseWindowsProcesses('')).toEqual([]);
  });

  it('reads /proc records, names with spaces and brackets included', () => {
    expect(parseProcStat('415 (python3) S 1 415 415 0 -1 4194560 1 0 0 0 0 0 0 0 20 0 1 0 98765 1000 100')).toEqual({ pid: 415, parentPid: 1, name: 'python3', startTicks: 98765 });
    expect(parseProcStat('77 (my (odd) app) R 5 77 77 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 4242 0 0')?.name).toBe('my (odd) app');
    expect(parseProcStat('garbage')).toBeNull();
    expect(parseVmRss('Name:\tpython3\nVmRSS:\t   21836 kB\n')).toBe(21836 * 1024);
    expect(parseVmRss('Name: kthreadd\n')).toBeNull();
    expect(parseBootTime('cpu 1 2 3\nbtime 1764590000\n')).toBe(1764590000);
    expect(parseCmdline('node\0server.js\0--port\x003000\0')).toBe('node server.js --port 3000');
  });
});

const proc = (p: Partial<ProbeProcess> & { pid: number }): ProbeProcess => ({ parentPid: 0, name: `p${p.pid}`, exe: null, commandLine: null, cwd: null, memoryBytes: null, startedAt: 1000, ...p });

describe('attribute', () => {
  const roots = [
    { key: 'A', path: 'C:\\ade\\worktrees\\demo\\fix-login', agentPid: 10, startedPids: [20] },
    { key: 'B', path: 'C:\\ade\\worktrees\\demo\\fix-login-2', agentPid: null, startedPids: [] },
  ];

  it('places processes by each rule, in order, and says how', () => {
    const list = [
      proc({ pid: 10, name: 'agent' }),
      proc({ pid: 11, parentPid: 10, startedAt: 1100 }),
      proc({ pid: 12, parentPid: 11, startedAt: 1200 }),
      proc({ pid: 20, name: 'pwsh' }),
      proc({ pid: 30, commandLine: 'node C:/ade/worktrees/demo/fix-login-2/node_modules/vite/bin/vite.js' }),
      proc({ pid: 31, exe: 'c:\\ADE\\worktrees\\demo\\fix-login\\tool.exe' }),
      proc({ pid: 40, cwd: '/home/u/ade/x' }),
      proc({ pid: 50, commandLine: 'code C:\\ade\\worktrees\\demo\\fix-login-old' }),
    ];
    const out = attribute(list, roots, true);
    expect(out.get('A')!.map((a) => [a.process.pid, a.reason, a.isAgent])).toEqual([
      [10, 'started-by-ade', true],
      [11, 'started-by-ade', false],
      [12, 'started-by-ade', false],
      [20, 'started-by-ade', false],
      [31, 'runs-from-folder', false],
    ]);
    expect(out.get('B')!.map((a) => [a.process.pid, a.reason])).toEqual([[30, 'runs-from-folder']]);
  });

  it('uses the working folder on Linux, and Started by ADE before it', () => {
    const linuxRoots = [{ key: 'L', path: '/home/u/.config/ADE/worktrees/demo/a', agentPid: 5, startedPids: [] }];
    const out = attribute(
      [proc({ pid: 5, cwd: '/home/u/.config/ADE/worktrees/demo/a' }), proc({ pid: 6, cwd: '/home/u/.config/ADE/worktrees/demo/a/src' }), proc({ pid: 7, cwd: '/home/u/.config/ADE/worktrees/demo/ab' })],
      linuxRoots,
      false,
    );
    expect(out.get('L')!.map((a) => [a.process.pid, a.reason])).toEqual([
      [5, 'started-by-ade'],
      [6, 'working-folder'],
    ]);
  });

  it('does not take a reused parent pid, started after its child, as an ancestor', () => {
    const out = attribute([proc({ pid: 10, startedAt: 5000 }), proc({ pid: 11, parentPid: 10, startedAt: 2000 })], roots, true);
    expect(out.get('A')!.map((a) => a.process.pid)).toEqual([10]);
  });

  it('leaves out excluded pids (ADE itself)', () => {
    const out = attribute([proc({ pid: 31, exe: 'C:\\ade\\worktrees\\demo\\fix-login\\x.exe' })], roots, true, new Set([31]));
    expect(out.get('A')).toEqual([]);
  });

  it('matches whole paths only', () => {
    expect(mentionsPath('node "C:\\w\\a\\x.js"', 'C:\\w\\a', true)).toBe(true);
    expect(mentionsPath('node C:\\w\\ab\\x.js', 'C:\\w\\a', true)).toBe(false);
    expect(mentionsPath('/w/A/x', '/w/a', false)).toBe(false);
  });
});

describe('verdict', () => {
  const base = { status: { uncommitted: [], untracked: [] }, commitsOnlyHere: 0, landedFiles: null, remoteRef: null, pullRequest: null };

  it('says nothing to lose for a clean worktree', () => {
    const v = lossVerdict(base);
    expect(v.kind).toBe('nothing');
    expect(lossVerdictText(v)).toBe('Nothing to lose');
  });

  it('says kept elsewhere when pushed or in a pull request', () => {
    expect(lossVerdictText(lossVerdict({ ...base, remoteRef: 'origin/sc-123' }))).toBe('Kept elsewhere: pushed to origin/sc-123');
    expect(lossVerdictText(lossVerdict({ ...base, pullRequest: 12 }))).toBe('Kept elsewhere: in pull request #12');
    expect(lossVerdictText(lossVerdict({ ...base, keptBranch: 'agent/x' }))).toBe('Kept elsewhere: on branch agent/x');
  });

  it('lists what exists only here, and leaves out what landed', () => {
    const v = lossVerdict({ ...base, status: { uncommitted: ['a.ts', 'b.ts'], untracked: ['new.ts'] }, commitsOnlyHere: 3, landedFiles: ['b.ts'], remoteRef: 'origin/x' });
    expect(v).toMatchObject({ kind: 'only-here', uncommitted: 1, untracked: 1, commitsOnlyHere: 3, files: ['a.ts', 'new.ts'] });
    expect(lossVerdictText(v)).toBe('Only here: 2 uncommitted files, 3 commits');
    expect(lossSentence(v)).toContain('3 commits on no remote or other branch');
    const landedAll = lossVerdict({ ...base, status: { uncommitted: ['b.ts'], untracked: [] }, landedFiles: ['b.ts'] });
    expect(landedAll.kind).toBe('nothing');
  });

  it('says not available when Git gave no answer', () => {
    const v = lossVerdict({ ...base, status: null, error: 'not a git repository' });
    expect(v.kind).toBe('unavailable');
    expect(lossVerdictText(v)).toBe('Not available');
    expect(lossSentence(v)).toContain('not a git repository');
  });
});

describe('wrong server', () => {
  const owner = { port: 3000, pid: 9120, processName: 'node', startedAt: 10_000, ownerSessionId: 'A' };

  it('counts other sessions that called the port after the owner started', () => {
    const out = wrongServer(
      [owner],
      [
        { sessionId: 'A', title: 'Fix login', commands: [{ at: 20_000, text: 'curl localhost:3000' }] },
        {
          sessionId: 'B',
          title: 'Add export',
          commands: [
            { at: 5_000, text: 'curl http://localhost:3000/health' },
            { at: 11_000, text: 'curl http://localhost:3000/health' },
            { at: 12_000, text: 'curl http://127.0.0.1:3000' },
            { at: 13_000, text: 'curl localhost:30001' },
          ],
        },
        { sessionId: 'C', title: 'IPv6', commands: [{ at: 14_000, text: 'curl -g "http://[::1]:3000/"' }] },
      ],
    );
    expect(out.get('3000:9120')).toEqual([
      { sessionId: 'B', title: 'Add export', count: 2 },
      { sessionId: 'C', title: 'IPv6', count: 1 },
    ]);
  });

  it('knows every local form of a port and nothing more', () => {
    expect(refersToPort('wget 0.0.0.0:8080', 8080)).toBe(true);
    expect(refersToPort('LOCALHOST:8080/x', 8080)).toBe(true);
    expect(refersToPort('example.com:8080', 8080)).toBe(false);
    expect(refersToPort('localhost:80801', 8080)).toBe(false);
  });

  it('writes the line', () => {
    const now = 10_000 + 72 * 60_000;
    expect(wrongServerLine({ ...owner, ownerTitle: 'Fix login' }, { title: 'Add export', count: 2 }, now)).toBe('Port 3000 answers from Fix login (node, started 1 h 12 min ago). Add export called it 2 times since.');
    expect(wrongServerLine({ ...owner, ownerTitle: null }, { title: 'Add export', count: 1 }, now)).toBe('Port 3000 answers from a process outside ADE (node, 9120). Add export called it once since.');
  });
});

describe('slim and wording', () => {
  it('offers ignored folders of 1 MB or more, largest first, never loose files', () => {
    const mb = 1024 * 1024;
    const out = slimCandidates([
      { path: 'node_modules/', bytes: 300 * mb },
      { path: '.env', bytes: 5 * mb },
      { path: 'dist/', bytes: 20 * mb },
      { path: 'tmp/', bytes: mb - 1 },
    ]);
    expect(out.folders).toEqual([
      { path: 'node_modules', bytes: 300 * mb },
      { path: 'dist', bytes: 20 * mb },
    ]);
    expect(out.totalBytes).toBe(320 * mb);
  });

  it('writes sizes and ages', () => {
    expect(bytesText(0)).toBe('0 B');
    expect(bytesText(1536)).toBe('1.5 KB');
    expect(bytesText(1.9 * 1024 ** 3)).toBe('1.9 GB');
    expect(bytesText(340 * 1024 ** 2)).toBe('340 MB');
    expect(worktreeAgo(30_000)).toBe('just now');
    expect(worktreeAgo(4 * 60_000)).toBe('4 min ago');
    expect(worktreeAgo(3 * 86_400_000)).toBe('3 days ago');
  });
});
