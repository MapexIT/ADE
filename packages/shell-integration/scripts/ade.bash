# ADE shell integration for bash (4.4 or later). Loaded with --init-file, so it sources ~/.bashrc first.
if [ -f "$HOME/.bashrc" ]; then
  . "$HOME/.bashrc"
fi

__ade_escape() {
  local s="$1"
  s="${s//\\/\\\\}"
  s="${s//;/\\x3b}"
  s="${s//$'\n'/\\x0a}"
  printf '%s' "$s"
}

# OSC 7 carries a file:// URL, so the folder is percent-encoded byte by byte (a `%` or a space in a folder name
# must not reach ADE raw). LC_ALL=C makes the loop and printf work on bytes, so UTF-8 names encode correctly.
__ade_urlencode() {
  local LC_ALL=C s="$1" out='' c i
  for (( i = 0; i < ${#s}; i++ )); do
    c="${s:i:1}"
    case "$c" in
      [a-zA-Z0-9/._~:-]) out+="$c" ;;
      *) printf -v c '%%%02X' "'$c"; out+="$c" ;;
    esac
  done
  printf '%s' "$out"
}

# Runs inside PS0, after the command is read and before it executes.
__ade_preexec() {
  local cmd
  cmd="$(HISTTIMEFORMAT='' builtin history 1 | sed 's/^ *[0-9]\+\*\? *//')"
  printf '\e]633;E;%s\a\e]133;C\a' "$(__ade_escape "$cmd")"
}

__ade_prompt_command() {
  local ec=$?
  # SM-11: each command goes to the history file as it finishes (as PSReadLine does), so up arrow in another
  # terminal and Command history in ADE see it without waiting for this shell to exit.
  builtin history -a 2>/dev/null
  printf '\e]133;D;%s\a' "$ec"
  printf '\e]7;file://%s%s\a' "${HOSTNAME:-localhost}" "$(__ade_urlencode "$PWD")"
  return $ec
}

if [[ "$PROMPT_COMMAND" != *__ade_prompt_command* ]]; then
  PROMPT_COMMAND="__ade_prompt_command${PROMPT_COMMAND:+;$PROMPT_COMMAND}"
fi
PS0='$(__ade_preexec)'"${PS0:-}"
PS1='\[\e]133;A\a\]'"$PS1"'\[\e]133;B\a\]'
export ADE_SHELL_INTEGRATION=1
