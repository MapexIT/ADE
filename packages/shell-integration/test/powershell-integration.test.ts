import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_SCRIPTS_DIR } from '../src/index.ts';

// Windows PowerShell, or PowerShell 7 where it is installed. The prompt is called directly, with the history faked.
const powershell = ['C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', 'C:\\Program Files\\PowerShell\\7\\pwsh.exe', '/usr/bin/pwsh', '/usr/local/bin/pwsh', '/opt/microsoft/powershell/7/pwsh'].find((p) => existsSync(p));

const SCRIPT = `
function global:prompt { 'PS> ' }
. $env:ADE_SCRIPT
$global:fakeId = 0
function global:Get-History { [pscustomobject]@{ Id = $global:fakeId } }
function Code { $m = [regex]::Match((prompt), '133;D;(-?\\d+)'); $m.Groups[1].Value }
function Next { $global:fakeId++; $global:__AdeRunning = $true }
& $env:ADE_NODE -e "process.exit(3)"
$null = prompt
Next; & $env:ADE_NODE -e "process.exit(4)"; "native=$(Code)"
Next; Get-Item -LiteralPath (Join-Path $env:ADE_MISSING 'x') -ErrorAction SilentlyContinue; "cmdlet=$(Code)"
Next; Get-Date | Out-Null; "ok=$(Code)"
`;

describe.skipIf(!powershell)('PowerShell integration (SM-02)', () => {
  it('reports a failed cmdlet as 1, not the exit code of an earlier native program', () => {
    const out = execFileSync(powershell!, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', '-'], {
      input: SCRIPT,
      encoding: 'utf8',
      windowsHide: true,
      env: { ...process.env, ADE_SCRIPT: join(DEFAULT_SCRIPTS_DIR, 'ade.ps1'), ADE_NODE: process.execPath, ADE_MISSING: join(DEFAULT_SCRIPTS_DIR, 'no-such-folder') },
    });
    expect(out).toContain('native=4');
    expect(out).toContain('cmdlet=1');
    expect(out).toContain('ok=0');
  });
});
