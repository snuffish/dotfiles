#!/usr/bin/env zsh
# Ask for a value in a tmux popup, then run a tmux command with it.
# Enter runs the command; Esc or Ctrl+C cancels. Every {} in the command's
# arguments becomes the typed value (passed as-is, never through a shell).
#
#   popup-prompt.sh [-i <initial value>] [-p <prompt>] [-e] <tmux command...>
#     -i  value to start from        -p  text shown before the input
#     -e  run even when the value is empty
#
# display-popup does not expand #{...} formats, so this script expands them
# (in -i, -p and the command) for the window under the popup. Single-quote
# them in tmux.conf, or the shell reads the # as a comment:
#   bind r display-popup -E -T " Rename window " -w 70 -h 3 \
#     "~/.terminal/tmux/popup-prompt.sh -i '#{window_name}' rename-window -t '#{window_id}' -- {}"
zparseopts -D -F -- i:=opt_initial p:=opt_prompt e=opt_empty || exit 2
(( $# )) || { print -u2 'popup-prompt: no tmux command given'; exit 2 }

expand() { [[ $1 == *'#'* ]] && tmux display-message -p -- "$1" || print -r -- "$1" }

value=$(expand "${opt_initial[2]}")
label=$(expand "${opt_prompt[2]}")
command=()
for arg in "$@"; do command+=("$(expand "$arg")"); done

KEYTIMEOUT=1
bindkey '\e' send-break
vared -p "$label" value || exit 0

[[ -z $value && -z $opt_empty ]] && exit 0
tmux "${command[@]//\{\}/$value}"
