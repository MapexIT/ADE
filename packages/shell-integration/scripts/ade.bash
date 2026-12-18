# ADE shell integration for bash (4.4 or later). Loaded with --init-file, so it sources ~/.bashrc first.
# The terminal's nonce goes into a shell variable and leaves the environment before anything else runs, so programs
# cannot read it and forge ADE's sequences; every sequence below ends with it.
__ade_n="${ADE_SHELL_NONCE:+;n=$ADE_SHELL_NONCE}"
unset ADE_SHELL_NONCE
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

# The newest history entry: its number in __ade_hnum and its text in __ade_htext (empty when there is none).
__ade_last_history() {
  local line
  line="$(HISTTIMEFORMAT='' builtin history 1)"
  if [[ $line =~ ^[[:space:]]*([0-9]+)\*?[[:space:]]+(.*)$ ]]; then
    __ade_hnum="${BASH_REMATCH[1]}"
    __ade_htext="${BASH_REMATCH[2]}"
  else
    __ade_hnum=''
    __ade_htext=''
  fi
}

# SM-02: the command line (OSC 633;E) and the output start (133;C), from the DEBUG trap on the first command after
# the prompt. It cannot come from `history 1` alone: with HISTCONTROL=ignorespace, ignoredups or ignoreboth (Ubuntu's
# default) or HISTIGNORE, a line is not added to the history and `history 1` is the previous command. So:
# - When the line reached the history (the newest entry's number moved on since the prompt), that entry is used: the
#   whole line as typed, pipelines, lists (`a && b`) and compound commands (`for`, `{ }`) included.
# - When it did not, and the newest entry is the first simple command, or starts with it followed by an operator
#   (`|`, `&`, `;`, `<`, `>`), it is taken as a repeat dropped by ignoredups and that entry (the same line) is used.
# - Otherwise $BASH_COMMAND is used. Limits: it is only the first simple command of the line (`a | b` gives `a`,
#   `cd x && ls` gives `cd x`, a `for` loop gives its `for` clause) and aliases in it are expanded.
# The trap runs in the shell itself (also for a pipeline), so what it prints reaches the terminal, not a pipe.
__ade_debug() {
  if [[ -n "${__ade_armed:-}" ]]; then
    __ade_armed=''
    # Enter on an empty line runs nothing; the next thing the trap sees is the prompt command.
    if [[ $BASH_COMMAND != __ade_prompt_command* ]]; then
      local cmd="$BASH_COMMAND" rest re='^[[:space:]]*([|&;<>]|$)'
      __ade_last_history
      rest="${__ade_htext#"$BASH_COMMAND"}"
      if [[ -n "$__ade_hnum" && "$__ade_hnum" != "$__ade_prompt_hnum" ]]; then
        cmd="$__ade_htext"
      elif [[ -n "$BASH_COMMAND" && "$rest" != "$__ade_htext" && $rest =~ $re ]]; then
        cmd="$__ade_htext"
      fi
      printf '\e]633;E;%s%s\a\e]133;C%s\a' "$(__ade_escape "$cmd")" "$__ade_n" "$__ade_n"
    fi
  fi
  if [[ -n "${__ade_user_debug:-}" ]]; then eval "$__ade_user_debug"; fi
  # The trap is called with "$_" as its last argument, so $_ is the user's own again once it returns.
  : "$1"
}

__ade_prompt_command() {
  local ec=$?
  # SM-11: each command goes to the history file as it finishes (as PSReadLine does), so up arrow in another
  # terminal and Command history in ADE see it without waiting for this shell to exit.
  builtin history -a 2>/dev/null
  printf '\e]133;D;%s%s\a' "$ec" "$__ade_n"
  printf '\e]7;file://%s%s%s\a' "${HOSTNAME:-localhost}" "$(__ade_urlencode "$PWD")" "$__ade_n"
  __ade_last_history
  __ade_prompt_hnum="$__ade_hnum"
  return $ec
}

# Runs last in PROMPT_COMMAND: the next command the DEBUG trap sees is the user's.
__ade_arm() {
  __ade_armed=1
}

# Newlines, not `;`, around the user's own prompt command: it may end with a `;` of its own. Bash 5.1 and later also
# take an array and run every element: ADE's go first and last, or the trap would take a later element for the user's
# command.
if [[ "${PROMPT_COMMAND[*]}" != *__ade_prompt_command* ]]; then
  if (( ${#PROMPT_COMMAND[@]} > 1 )); then
    PROMPT_COMMAND=(__ade_prompt_command "${PROMPT_COMMAND[@]}" __ade_arm)
  else
    PROMPT_COMMAND="__ade_prompt_command"$'\n'"${PROMPT_COMMAND:-}"$'\n'"__ade_arm"
  fi
fi
# A DEBUG trap the user's config set keeps running, after ADE's.
eval "set -- $(trap -p DEBUG)"
__ade_user_debug="${3:-}"
set --
trap '__ade_debug "$_"' DEBUG
PS1='\[\e]133;A'"$__ade_n"'\a\]'"$PS1"'\[\e]133;B'"$__ade_n"'\a\]'
export ADE_SHELL_INTEGRATION=1
