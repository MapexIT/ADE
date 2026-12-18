# ADE shell integration for fish. Loaded with --init-command after the user's config.
# The terminal's nonce goes into a shell variable and leaves the environment, so programs cannot read it and forge
# ADE's sequences; every sequence below ends with it.
set -g __ade_n ''
if test -n "$ADE_SHELL_NONCE"
    set -g __ade_n ";n=$ADE_SHELL_NONCE"
end
set -e ADE_SHELL_NONCE
function __ade_escape
    string replace -a '\\' '\\\\' -- $argv | string replace -a ';' '\\x3b' | string join '\\x0a'
end

function __ade_prompt --on-event fish_prompt
    # OSC 7 carries a file:// URL: percent-encode the folder (fish keeps / and other safe characters as they are).
    printf '\e]7;file://%s%s%s\a' (hostname) (string escape --style=url -- $PWD) "$__ade_n"
    printf '\e]133;A%s\a' "$__ade_n"
end

function __ade_preexec --on-event fish_preexec
    printf '\e]633;E;%s%s\a\e]133;C%s\a' (__ade_escape $argv) "$__ade_n" "$__ade_n"
end

function __ade_postexec --on-event fish_postexec
    printf '\e]133;D;%s%s\a' $status "$__ade_n"
end

# SM-24: the end of the prompt, so ADE knows where the typed command starts.
if functions -q fish_prompt; and not functions -q __ade_user_prompt
    functions -c fish_prompt __ade_user_prompt
    function fish_prompt
        __ade_user_prompt
        printf '\e]133;B%s\a' "$__ade_n"
    end
end

set -gx ADE_SHELL_INTEGRATION 1
