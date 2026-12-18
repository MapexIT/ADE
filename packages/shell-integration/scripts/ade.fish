# ADE shell integration for fish. Loaded with --init-command after the user's config.
function __ade_escape
    string replace -a '\\' '\\\\' -- $argv | string replace -a ';' '\\x3b' | string join '\\x0a'
end

function __ade_prompt --on-event fish_prompt
    # OSC 7 carries a file:// URL: percent-encode the folder (fish keeps / and other safe characters as they are).
    printf '\e]7;file://%s%s\a' (hostname) (string escape --style=url -- $PWD)
    printf '\e]133;A\a'
end

function __ade_preexec --on-event fish_preexec
    printf '\e]633;E;%s\a\e]133;C\a' (__ade_escape $argv)
end

function __ade_postexec --on-event fish_postexec
    printf '\e]133;D;%s\a' $status
end

# SM-24: the end of the prompt, so ADE knows where the typed command starts.
if functions -q fish_prompt; and not functions -q __ade_user_prompt
    functions -c fish_prompt __ade_user_prompt
    function fish_prompt
        __ade_user_prompt
        printf '\e]133;B\a'
    end
end

set -gx ADE_SHELL_INTEGRATION 1
