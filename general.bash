#!/bin/bash

if [[ "$SHELL" == "/bin/bash" ]]; then
  alias reload="source ~/.bashrc"
else
  alias reload="source ~/.zshrc"
fi

if [[ $ENV_PROFILE == "Linux" ]]; then
  alias pbcopy="wl-copy"
  alias pbpaste="wl-paste"
  function pbcopy() { wl-copy "$@"; }
  function pbpaste() { wl-paste "$@"; }
fi

unalias pwdc 2>/dev/null
function pwdc() {
  local target abs_path dir base abs_dir result=""
  local targets=()

  if [[ $# -eq 0 ]]; then
    targets=(".")
  elif [[ $# -gt 1 && -e "$*" ]]; then
    local all_exist=1
    local arg
    for arg in "$@"; do
      if [[ ! -e "$arg" && ! -d "$arg" ]]; then
        all_exist=0
        break
      fi
    done
    if [[ $all_exist -eq 1 ]]; then
      targets=("$@")
    else
      targets=("$*")
    fi
  else
    targets=("$@")
  fi

  for target in "${targets[@]}"; do
    if [[ "$target" == "~"* ]]; then
      target="${target/#\~/$HOME}"
    fi

    if [[ -d "$target" ]]; then
      abs_path="$(cd -- "$target" >/dev/null 2>&1 && pwd)"
    else
      dir="$(dirname -- "$target")"
      base="$(basename -- "$target")"
      abs_dir="$(cd -- "$dir" >/dev/null 2>&1 && pwd)"
      if [[ -n "$abs_dir" ]]; then
        if [[ "$abs_dir" == "/" ]]; then
          abs_path="/$base"
        else
          abs_path="$abs_dir/$base"
        fi
      elif [[ "$target" == /* ]]; then
        abs_path="$target"
      else
        abs_path="$PWD/$target"
      fi
    fi

    if [[ -n "$result" ]]; then
      result="$result
$abs_path"
    else
      result="$abs_path"
    fi
  done

  printf "%s\n" "$result" | pbcopy
}

unalias filec 2>/dev/null
function filec() {
  if [[ $# -eq 0 ]]; then
    echo "usage: filec <file>..." >&2
    return 1
  fi

  local paths=() f
  for f in "$@"; do
    if [[ ! -e "$f" ]]; then
      echo "filec: $f: no such file or directory" >&2
      return 1
    fi
    paths+=("$(cd "$(dirname "$f")" && pwd)/$(basename "$f")")
  done

  if [[ $ENV_PROFILE == "Linux" ]]; then
    printf "file://%s\n" "${paths[@]}" | wl-copy --type text/uri-list
  else
    # delay: exiting right after the write drops every file but the first
    osascript -l JavaScript -e '
      function run(argv) {
        ObjC.import("AppKit");
        const pb = $.NSPasteboard.generalPasteboard;
        pb.clearContents;
        pb.writeObjects($(argv.map(p => $.NSURL.fileURLWithPath(p))));
        delay(0.2);
      }' "${paths[@]}"
  fi
}

alias q="exit"
alias c="clear"

alias wget="wget -c"

alias psg="ps aux | grep -v grep | grep -i"

alias sysinfo="lsb_release -a"

alias myip="curl -s ipinfo.io/json | jq '.'"

alias hs="history"

alias timestamp="date +%s%N | cut -b1-13"

alias xmod="xmodmap ~/.terminal/.Xmodmap"

alias pgrep="pgrep --list-full"

function today() {
  date -u "+%F %T (Week %V)"
  date -u "+%A -%eth of %B"
}

# nosleep [on|off|status]: keep the Mac awake with the lid closed (pmset disablesleep) and
# the screen on, so it doesn't lock by itself (caffeinate -d). No argument toggles.
# A restart keeps disablesleep but ends caffeinate; "nosleep on" then brings the screen part back.
if [[ "$OSTYPE" == darwin* ]]; then
  function nosleep() {
    local awake=0 screen=0 action="${1:-toggle}"
    [[ "$(pmset -g | awk '/SleepDisabled/ {print $2}')" == "1" ]] && awake=1
    # "command" skips the pgrep alias above.
    command pgrep -xf "caffeinate -d" >/dev/null && screen=1

    if [[ "$action" == "toggle" ]]; then
      action=on
      [[ "$awake$screen" == "11" ]] && action=off
    fi

    case "$action" in
      on)
        if [[ "$awake" == "0" ]]; then
          sudo pmset -a disablesleep 1 || return 1
          awake=1
        fi
        if [[ "$screen" == "0" ]]; then
          (nohup caffeinate -d >/dev/null 2>&1 &)
          screen=1
        fi
        ;;
      off)
        if [[ "$screen" == "1" ]]; then
          pkill -xf "caffeinate -d" || return 1
          screen=0
        fi
        if [[ "$awake" == "1" ]]; then
          sudo pmset -a disablesleep 0 || return 1
          awake=0
        fi
        ;;
      status) ;;
      *)
        echo "usage: nosleep [on|off|status]" >&2
        return 1
        ;;
    esac

    case "$awake$screen" in
      11) echo "nosleep: ON (Mac stays awake with the lid closed, screen stays on)" ;;
      10) echo "nosleep: PARTLY ON (Mac stays awake with the lid closed, but the screen can turn off and lock)" ;;
      01) echo "nosleep: PARTLY ON (screen stays on, but closing the lid sleeps the Mac)" ;;
      *) echo "nosleep: OFF (normal sleep)" ;;
    esac
  }
fi
