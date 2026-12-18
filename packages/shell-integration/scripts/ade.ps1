# ADE shell integration for PowerShell 7 and Windows PowerShell 5.1.
# Dot-sourced into the global scope by ADE after the user's profile.
# The terminal's nonce goes into a variable and leaves the environment before the profile runs, so programs cannot read
# it and forge ADE's sequences; every sequence this script writes ends with it.
$global:__AdeNonce = if ($env:ADE_SHELL_NONCE) { ";n=$($env:ADE_SHELL_NONCE)" } else { '' }
Remove-Item Env:ADE_SHELL_NONCE -ErrorAction SilentlyContinue
if ($PROFILE -and (Test-Path $PROFILE)) { . $PROFILE }

$global:__AdeEsc = [char]27
$global:__AdeBel = [char]7
$global:__AdeRunning = $false
$global:__AdeLastHistoryId = -1
$global:__AdeLastExitCode = $global:LASTEXITCODE
$global:__AdeOriginalPrompt = $function:prompt

function global:__AdeOsc([string]$body) { return "$($global:__AdeEsc)]$body$($global:__AdeNonce)$($global:__AdeBel)" }

function global:prompt {
    $ok = $?
    $ec = $global:LASTEXITCODE
    $out = ''
    if ($global:__AdeRunning) {
        $global:__AdeRunning = $false
        $last = Get-History -Count 1
        $code = 0
        if ($last -and $last.Id -ne $global:__AdeLastHistoryId) {
            $global:__AdeLastHistoryId = $last.Id
            # $LASTEXITCODE belongs to the last native program, however long ago it ran. It is the command's exit code
            # only when it changed since the last prompt; a failed cmdlet (or a native exit code that did not change)
            # reports 1.
            if (-not $ok) {
                if ($ec -and $ec -ne $global:__AdeLastExitCode) { $code = $ec } else { $code = 1 }
            }
        }
        $out += __AdeOsc "133;D;$code"
    }
    $loc = $ExecutionContext.SessionState.Path.CurrentLocation
    if ($loc.Provider.Name -eq 'FileSystem') {
        # OSC 7 carries a file:// URL: percent-encode each part of the folder (a % or a space must not reach ADE raw).
        $parts = ($loc.ProviderPath -replace '\\', '/') -split '/' | ForEach-Object { [Uri]::EscapeDataString($_) }
        $out += __AdeOsc "7;file://localhost/$($parts -join '/')"
    }
    $out += __AdeOsc '133;A'
    $out += & $global:__AdeOriginalPrompt
    $out += __AdeOsc '133;B'
    # After the user's prompt, which may run programs of its own (a Git status, say).
    $global:__AdeLastExitCode = $global:LASTEXITCODE
    return $out
}

if (Get-Module -Name PSReadLine) {
    Set-PSReadLineKeyHandler -Chord Enter -ScriptBlock {
        $line = $null
        $cursor = $null
        [Microsoft.PowerShell.PSConsoleReadLine]::GetBufferState([ref]$line, [ref]$cursor)
        $escaped = $line -replace '\\', '\\' -replace ';', '\x3b' -replace "`r", '' -replace "`n", '\x0a'
        # The console writes in its own code page, which has no place for most of Unicode; plain ASCII always arrives.
        $escaped = [regex]::Replace($escaped, '[^\x20-\x7e]', { param($m) '\u{0:x4}' -f [int][char]$m.Value })
        [Console]::Write((__AdeOsc "633;E;$escaped"))
        [Microsoft.PowerShell.PSConsoleReadLine]::AcceptLine()
        $global:__AdeRunning = $true
        [Console]::Write((__AdeOsc '133;C'))
    }
}

$env:ADE_SHELL_INTEGRATION = '1'
