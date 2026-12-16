# zsh reads this before .zshrc, from the folder ADE points ZDOTDIR at. The user's own .zshenv is loaded as zsh would have:
# it often sets PATH, and may set ZDOTDIR, which is where their .zshrc is.
__ade_zdotdir="$ZDOTDIR"
ZDOTDIR="${ADE_USER_ZDOTDIR:-$HOME}"
[ -f "$ZDOTDIR/.zshenv" ] && source "$ZDOTDIR/.zshenv"
export ADE_USER_ZDOTDIR="${ZDOTDIR:-$HOME}"
ZDOTDIR="$__ade_zdotdir"
unset __ade_zdotdir
