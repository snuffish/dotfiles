#!/bin/bash

# Add ssh-key (interactive shells only)
[[ $- == *i* ]] && ssh-add -q "$HOME/.ssh/id_rsa" 2>/dev/null

# LazyGit
# Same config on macOS and Linux, whatever lazygit's own config folder is.
export LG_CONFIG_FILE="$HOME/.terminal/lazygit/config.yml"
alias lg="lazygit"
alias gs="lg status"
alias lgl="lg log"
alias lgb="lg branch"
alias lgst="lg stash"

# Git
alias g="git"

alias gg="run_fzf_json gg --title 'Git'"

alias gP="g pull"
alias gc="g commit --no-verify -m"
unalias gd 2>/dev/null
function gd() {
  if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    git diff -w "$@"
    return $?
  fi

  local has_cached=0
  for arg in "$@"; do
    if [[ "$arg" == "--cached" || "$arg" == "--staged" ]]; then
      has_cached=1
      break
    fi
  done

  if [[ $has_cached -eq 1 ]]; then
    git diff -w "$@"
    return $?
  fi

  local tmp_untracked
  tmp_untracked=$(mktemp) || {
    git diff -w "$@"
    return $?
  }

  git ls-files -z --others --exclude-standard -- ":/" > "$tmp_untracked" 2>/dev/null

  if [[ ! -s "$tmp_untracked" ]]; then
    rm -f "$tmp_untracked"
    git diff -w "$@"
    return $?
  fi

  local cleaned=0
  cleanup() {
    if [[ $cleaned -eq 0 ]]; then
      cleaned=1
      if [[ -f "$tmp_untracked" ]]; then
        git reset -q --pathspec-from-file="$tmp_untracked" --pathspec-file-nul 2>/dev/null || true
        rm -f "$tmp_untracked"
      fi
    fi
  }

  trap cleanup INT TERM EXIT

  git add -N --pathspec-from-file="$tmp_untracked" --pathspec-file-nul 2>/dev/null || true

  git diff -w "$@"
  local ret=$?

  cleanup
  trap - INT TERM EXIT

  return $ret
}
alias gds="gd --stat"
alias gch="g checkout"
alias grh="g reset --hard && gclean"

alias gpa="git-pull-all"

# Data & key-binding helper for gb:
#   _gb_list list local|all [current_root]  -> TSV rows: "<age>\t<branch>\t<meta+subject>\t<checkout_branch>\t<ref>\t<wt_dir>\t<lock>"
#   _gb_list key                            -> fzf transform action for ctrl-t (toggles Local> / All> prompt + reloads list,
#                                              keeping pattern mode; utils/fzf-pattern.sh filters it)
function _gb_list() {
  if [[ "$1" == key ]]; then
    local self="$HOME/.terminal/git.bash" fp="$HOME/.terminal/utils/fzf-pattern.sh" mode=
    [[ "$FZF_PROMPT" == *pattern* ]] && mode=' pattern'
    if [[ "$FZF_PROMPT" == All* ]]; then
      echo "change-prompt(Local$mode> )+reload(bash -c 'source \"$self\" && _gb_list list local' | bash $fp pipe 2,3)"
    else
      echo "change-prompt(All$mode> )+reload(bash -c 'source \"$self\" && _gb_list list all' | bash $fp pipe 2,3)"
    fi
    return 0
  fi

  local scope="${2:-local}"
  local current_root="${3:-$(git rev-parse --show-toplevel 2>/dev/null)}"
  local now_ts
  now_ts=$(date +%s)

  local -a ref_patterns=(refs/heads)
  [[ "$scope" == all ]] && ref_patterns+=(refs/remotes/origin)

  {
    # 1. Worktrees: W \t <branch> \t <dir> \t <wt_name> \t <is_cur> \t <lock>
    git worktree list --porcelain 2>/dev/null | awk -v cur="$current_root" '
      function flush() {
        if (dir != "" && !prunable && branch != "") {
          n = split(dir, parts, "/")
          wname = parts[n]
          is_cur = (dir == cur ? 1 : 0)
          printf "W\t%s\t%s\t%s\t%d\t%s\n", branch, dir, wname, is_cur, lock
        }
        dir = ""; branch = ""; lock = ""; prunable = 0
      }
      /^worktree / { flush(); dir = substr($0, 10); next }
      /^branch /   { branch = substr($0, 8); sub(/^refs\/heads\//, "", branch); next }
      /^locked/    { lock = substr($0, 8); if (lock == "") lock = "locked"; next }
      /^prunable/  { prunable = 1; next }
      END          { flush() }
    '

    # 2. Recent checkouts from reflog: R \t <branch>
    git reflog --format='%gs' 2>/dev/null \
      | awk '/^checkout: moving from / { print $NF; print $4 }' \
      | sed 's|^origin/||' \
      | awk '!seen[$0]++ { printf "R\t%s\n", $0 }'

    # 3. Branches: B \t <full_ref> \t <short_ref> \t <symref> \t <unix_ts> \t <short_date> \t <track> \t <subject>
    git for-each-ref --sort=refname \
      --format=$'B\t%(refname)\t%(refname:short)\t%(symref)\t%(committerdate:unix)\t%(committerdate:short)\t%(upstream:track,nobracket)\t%(contents:subject)' \
      "${ref_patterns[@]}" 2>/dev/null
  } | awk -F '\t' -v now="$now_ts" '
    function pad(s, len,    l) {
      l = length(s)
      return (l >= len) ? s : s sprintf("%*s", len - l, "")
    }
    function rel_age(ts, sdate,    d) {
      if (ts <= 0) return ""
      d = now - ts
      if (d < 60) return "now"
      if (d < 3600) return int(d / 60) "m ago"
      if (d < 86400) return int(d / 3600) "h ago"
      if (d < 604800) return int(d / 86400) "d ago"
      return sdate
    }
    function fmt_track(t,    out) {
      if (t == "") return ""
      out = t
      gsub(/ahead /, "↑", out)
      gsub(/behind /, "↓", out)
      gsub(/, /, " ", out)
      return out
    }
    $1 == "W" {
      b = $2; wt_dir[b] = $3; wt_name[b] = $4; wt_cur[b] = ($5 == 1); wt_lock[b] = $6
      next
    }
    $1 == "R" {
      if (!($2 in rank)) rank[$2] = ++rcount
      next
    }
    $1 == "B" {
      full = $2; short = $3; sym = $4; ts = $5 + 0; sdate = $6; trk = $7; subj = $8
      if (sym != "") next
      is_remote = (full ~ /^refs\/remotes\//)
      bname = short
      if (is_remote) sub(/^origin\//, "", bname)

      # Local branch always shadows its remote counterpart
      if (bname in seen_branch) next
      seen_branch[bname] = 1

      order[++bcount] = bname
      b_ref[bname] = short
      b_remote[bname] = is_remote
      b_ts[bname] = ts
      b_sdate[bname] = sdate
      b_trk[bname] = fmt_track(trk)
      b_subj[bname] = subj
    }
    END {
      # Emit reflog-visited branches first (in reflog order), then remaining branches alphabetically
      out_n = 0
      for (i = 1; i <= bcount; i++) {
        b = order[i]
        if (b in rank) {
          r = rank[b]
          if (r < 1 || r > 100000) r = 100000
          by_rank[r] = b
          if (r > max_r) max_r = r
        }
      }
      for (r = 1; r <= max_r; r++) {
        if (r in by_rank) final[++out_n] = by_rank[r]
      }
      for (i = 1; i <= bcount; i++) {
        b = order[i]
        if (!(b in rank)) final[++out_n] = b
      }

      # Size the branch column to the longest name rather than truncating: fzf matches the displayed text
      b_width = 0
      for (i = 1; i <= out_n; i++) if (length(final[i]) > b_width) b_width = length(final[i])

      for (i = 1; i <= out_n; i++) {
        b = final[i]
        marker = (wt_cur[b] ? "\033[32m●\033[0m " : (wt_dir[b] != "" ? "\033[31m◆\033[0m " : "  "))
        age_str = marker "\033[90m" pad(rel_age(b_ts[b], b_sdate[b]), 10) "\033[0m"

        b_col = (b_remote[b] ? "\033[36m" : "\033[35m") pad(b, b_width) "\033[0m"

        meta = ""
        if (b_remote[b]) meta = "\033[90morigin\033[0m"
        else if (b_trk[b] != "") meta = "\033[33m" b_trk[b] "\033[0m"
        if (wt_dir[b] != "" && !wt_cur[b]) {
          wt_badge = "\033[31mwt:" wt_name[b] "\033[0m"
          meta = (meta != "" ? meta "  " wt_badge : wt_badge)
        }
        if (wt_lock[b] != "") {
          lock_badge = "🔒 " wt_lock[b]
          meta = (meta != "" ? meta "  " lock_badge : lock_badge)
        }

        subj = b_subj[b]
        line_body = (meta != "" ? meta "  " subj : subj)

        printf "%s\t%s\t%s\t%s\t%s\t%s\t%s\n", age_str, b_col, line_body, b, b_ref[b], wt_dir[b], wt_lock[b]
      }
    }
  '
}

# Wrap fzf header shortcuts dynamically so they do not get truncated behind the preview window
function _git_fzf_wrap_header() {
  local max_len="$1"
  local header_str="$2"
  python3 -I -c '
import sys
max_len = int(sys.argv[1])
header = sys.argv[2]
out_lines = []
for line in header.split("\n"):
    if len(line) <= max_len:
        out_lines.append(line)
        continue
    sep = " | " if " | " in line else (" · " if " · " in line else " ")
    parts = [p.strip() for p in line.split(sep) if p.strip()]
    curr = ""
    for p in parts:
        if not curr:
            curr = p
        elif len(curr) + len(sep) + len(p) <= max_len:
            curr += sep + p
        else:
            out_lines.append(curr)
            curr = p
    if curr:
        out_lines.append(curr)
print("\n".join(out_lines))
' "$max_len" "$header_str" 2>/dev/null || printf "%s" "$header_str"
}

# Checkout a branch (or switch to its worktree if already checked out), most recently visited first (from the reflog), then the rest alphabetically
unalias gb 2>/dev/null
function gb() {
  if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    echo "gb: not inside a git repository" >&2
    return 1
  fi

  local current_root
  current_root=$(git rev-parse --show-toplevel) || return $?
  local current_branch
  current_branch=$(git symbolic-ref --quiet --short HEAD 2>/dev/null)

  local scope=local prompt='Local> '
  local rows
  rows=$(_gb_list list "$scope" "$current_root")
  if [[ -z "$rows" ]] || { [[ -n "$*" ]] && ! grep -qiF "$1" <<< "$rows"; }; then
    scope=all
    prompt='All> '
    rows=$(_gb_list list "$scope" "$current_root")
  fi
  [[ -n "$rows" ]] || return 0

  # Pre-select the current branch row when no initial query is given
  local -a pos_bind=()
  if [[ -z "$*" && -n "$current_branch" ]]; then
    local cur_pos
    cur_pos=$(printf '%s\n' "$rows" | awk -F '\t' -v cur="$current_branch" '$4 == cur { print NR; exit }')
    [[ -n "$cur_pos" ]] && pos_bind=(--bind "load:pos($cur_pos)")
  fi

  local self="$HOME/.terminal/git.bash"
  local preview_log='git show --stat --color=always {5} 2>/dev/null; echo; git log --oneline --graph --color=always -n 20 {5} 2>/dev/null'
  local preview_diff='if git diff --quiet HEAD...{5} 2>/dev/null; then echo "No diff against HEAD"; else git diff --color=always HEAD...{5} 2>/dev/null; fi'

  local cols="${COLUMNS:-$(tput cols 2>/dev/null || echo 100)}"
  local max_len=$(( cols * 45 / 100 - 4 ))
  [[ $max_len -lt 35 ]] && max_len=35
  local header
  header=$(_git_fzf_wrap_header "$max_len" '[Enter] Checkout/Switch · [Ctrl-T] Local/All · [Ctrl-R] Fuzzy/pattern · [Ctrl-D] Diff · [Ctrl-S] Log · [Ctrl-Y] Copy · [?] Keys')

  # Ctrl-R pattern mode (regex or glob on branch + subject) filters this cache of the full list
  local fp="$HOME/.terminal/utils/fzf-pattern.sh" fk="$HOME/.terminal/utils/fzf-keys.sh"
  local -x FZFP_DIR
  FZFP_DIR=$(mktemp -d) || return $?
  printf '%s\n' "$rows" > "$FZFP_DIR/rows"

  local pick
  pick=$(printf '%s\n' "$rows" | fzf --ansi \
    --header "$header" \
    --border rounded --border-label ' Checkout branch ' --preview-border rounded \
    --color 'border:8,label:6:bold,preview-border:8,preview-label:6:bold,info:8,separator:8,scrollbar:8' \
    --color 'prompt:6:bold,pointer:5,marker:5,hl:3:bold,hl+:3:bold,fg+:-1:bold,query:-1:bold' \
    --prompt "$prompt" --delimiter='\t' --with-nth=1,2,3 --nth=2,3 --tabstop=1 --tiebreak=index \
    --query "$*" --select-1 --exit-0 "${pos_bind[@]}" \
    --bind='focus:transform-preview-label:printf " %s " {4}' \
    --bind="ctrl-t:transform:bash -c 'source \"$self\" && _gb_list key'" \
    --bind="ctrl-r:transform:bash $fp toggle 2,3" \
    --bind="change:transform:bash $fp change 2,3" \
    --bind="ctrl-d:change-preview:$preview_diff" \
    --bind="ctrl-s:change-preview:$preview_log" \
    --bind="?:transform:bash $fk bind gb" \
    --bind="ctrl-y:execute-silent(printf %s {4} | (wl-copy 2>/dev/null || xclip -selection clipboard 2>/dev/null || pbcopy 2>/dev/null))+abort" \
    --preview="$preview_log" \
    --preview-window 'right,55%,wrap' --height 60% --layout reverse)
  command rm -rf -- "$FZFP_DIR"
  [[ -n "$pick" ]] || return 0

  local target_branch target_wt target_lock
  target_branch=$(printf '%s\n' "$pick" | cut -f4)
  target_wt=$(printf '%s\n' "$pick" | cut -f6)
  target_lock=$(printf '%s\n' "$pick" | cut -f7)

  if [[ -n "$target_wt" && "$target_wt" != "$current_root" ]]; then
    echo "gb: '$target_branch' is checked out in worktree $target_wt — switching there" >&2
    cd -- "$target_wt" || return $?
    if [[ "$target_lock" == *"claude-skill:"* ]]; then
      echo "gb: warning — an agent is working in this worktree; avoid checkout/stash/edits here" >&2
    fi
    return 0
  fi

  git checkout "$target_branch"
}

# gw rows, one per live worktree: "<label>\t<badges>\t<dir>\t<raw lock>\t<branch>". Prunable (deleted) worktrees are skipped
function _gw_list() {
  local stale classes
  stale=$(date -v-3d +%F 2>/dev/null || date -d '3 days ago' +%F)
  # "<dir>\t<live>\t<class>" per linked worktree from wt-status (wt.bash); via the env, since awk -v rejects newlines
  classes=$(wt-status "$1" 2>/dev/null | cut -f1,3,6)
  git worktree list --porcelain | GW_CLASSES="$classes" awk -v cur="$1" -v stale="$stale" '
  function flush() {
    if (dir != "" && !prunable) {
      n++
      if (branch != "") w_label[n] = branch
      else { k = split(dir, seg, "/"); w_label[n] = seg[k] " (detached " substr(head, 1, 7) ")" }
      w_dir[n] = dir; w_lock[n] = lock; w_branch[n] = branch
      if (length(w_label[n]) > width) width = length(w_label[n])
    }
    dir = ""; head = ""; branch = ""; lock = ""; prunable = 0
  }
  # "✎<changes> ↑<ahead>↓<behind>" from one status call; the plain twin (same width, ASCII only) sizes the column
  function status(d,    cmd, line, dirty, ahead, behind, trk, out) {
    cmd = "git --no-optional-locks -C \"" d "\" status --porcelain -b 2>/dev/null"
    while ((cmd | getline line) > 0) {
      if (line ~ /^## /) {
        if (match(line, /ahead [0-9]+/)) ahead = substr(line, RSTART + 6, RLENGTH - 6)
        if (match(line, /behind [0-9]+/)) behind = substr(line, RSTART + 7, RLENGTH - 7)
      } else dirty++
    }
    close(cmd)
    trk = (ahead > 0 ? "↑" ahead : "") (behind > 0 ? "↓" behind : "")
    out = (dirty > 0 ? "\033[31m✎" dirty "\033[0m" : "")
    plain = (dirty > 0 ? "x" dirty : "")
    if (trk != "") {
      out = out (out != "" ? " " : "") "\033[33m" trk "\033[0m"
      gsub(/[↑↓]/, "x", trk); plain = plain (plain != "" ? " " : "") trk
    }
    return out
  }
  # Agent locks ("claude-skill:<name> ticket:<id> started:<date> …") shrink to "🔒 <name> #<id> <date>"; dates older than 3 days turn red
  # A "session:<uuid>" token (the locking Claude session) is lifted out of the text and shown as a cyan "@<first 8>"
  function badge(l,    parts, i, k, skill, ticket, started, out, sid, rest) {
    if (l == "") return ""
    rest = l
    if (match(l, /session:[^ ]+/)) {
      sid = " \033[36m@" substr(l, RSTART + 8, 8) "\033[0m"
      rest = substr(l, 1, RSTART - 1) substr(l, RSTART + RLENGTH)
      gsub(/  +/, " ", rest); sub(/^ /, "", rest); sub(/ $/, "", rest)
    }
    if (l !~ /^claude-skill:/) return "\033[33m🔒" (rest != "" ? " " : "") (length(rest) > 40 ? substr(rest, 1, 39) "…" : rest) "\033[0m" sid
    k = split(l, parts, " ")
    for (i = 1; i <= k; i++) {
      if (parts[i] ~ /^claude-skill:/) skill = substr(parts[i], 14)
      else if (parts[i] ~ /^ticket:/) ticket = substr(parts[i], 8)
      else if (parts[i] ~ /^started:/) started = substr(parts[i], 9)
    }
    out = "\033[33m🔒 " skill (ticket != "" ? " #" ticket : "") "\033[0m"
    return out (started != "" ? " \033[" (started < stale ? "31" : "90") "m" started "\033[0m" : "") sid
  }
  /^worktree / { flush(); dir = substr($0, 10); next }
  /^HEAD /     { head = substr($0, 6); next }
  /^branch /   { branch = substr($0, 8); sub(/^refs\/heads\//, "", branch); next }
  /^locked/    { lock = substr($0, 8); if (lock == "") lock = "locked"; next }
  /^prunable/  { prunable = 1; next }
  # wt-status verdict: green "safe", gray "keep:<reason>", plus red "dead" for a locked tree no live session is in
  function verdict(d,    out) {
    if (!(d in w_class)) return ""
    out = (w_class[d] == "safe" ? "\033[32msafe\033[0m" : "\033[90m" w_class[d] "\033[0m")
    return out (w_live[d] == "dead" && w_lockof[d] != "" ? " \033[31mdead\033[0m" : "")
  }
  END {
    flush()
    k = split(ENVIRON["GW_CLASSES"], crow, "\n")
    for (i = 1; i <= k; i++) { split(crow[i], c, "\t"); w_live[c[1]] = c[2]; w_class[c[1]] = c[3] }
    for (i = 1; i <= n; i++) w_lockof[w_dir[i]] = w_lock[i]
    for (i = 1; i <= n; i++) {
      w_status[i] = status(w_dir[i]); w_plain[i] = length(plain)
      if (w_plain[i] > s_width) s_width = w_plain[i]
    }
    for (i = 1; i <= n; i++) {
      marker = (w_dir[i] == cur ? "\033[32m●\033[0m " : "  ")
      label = marker "\033[35m" sprintf("%-" width "s", w_label[i]) "\033[0m"
      badges = w_status[i]
      if (w_lock[i] != "") badges = badges sprintf("%" (s_width - w_plain[i] + (s_width > 0 ? 2 : 0)) "s", "") badge(w_lock[i])
      v = verdict(w_dir[i]); if (v != "") badges = badges (badges != "" ? "  " : "") v
      printf "%s\t%s\t%s\t%s\t%s\n", label, badges, w_dir[i], w_lock[i], w_branch[i]
    }
  }
  '
}

# gw preview header for lock reason $1: the locking Claude session's full ID, its title (last /rename) and when its
# transcript was last written; prints nothing when the lock names no session
function _gw_session() {
  local re='session:([0-9a-f-]+)' id f title
  [[ $1 =~ $re ]] || return 0
  id=${BASH_REMATCH[1]}
  f=$(find "$HOME/.claude/projects" -maxdepth 2 -name "$id.jsonl" -print -quit 2>/dev/null)
  printf '\033[36msession %s\033[0m\n' "$id"
  if [[ -z "$f" ]]; then
    printf '\033[90m(no transcript on this machine)\033[0m\n\n'
    return 0
  fi
  title=$(grep -o '"customTitle":"[^"]*"' "$f" | tail -n 1 | cut -d'"' -f4)
  [[ -n "$title" ]] && printf '%s\n' "$title"
  printf '\033[90mlast write %s\033[0m\n\n' "$(date -r "$f" '+%F %H:%M')"
}

# Copy stdin to the clipboard: wl-copy / xclip only when their display is set (wl-copy with none hangs), pbcopy on
# macOS, else OSC 52 to the terminal, which tmux (set-clipboard on) forwards to Ghostty, over ssh too
function _clip() {
  local s
  s=$(cat)
  if [[ -n "$WAYLAND_DISPLAY" ]] && command -v wl-copy >/dev/null; then
    # The tools fork a holder that keeps stdout open; fzf waits for EOF on a transform, so send theirs to /dev/null
    printf %s "$s" | wl-copy >/dev/null 2>&1
  elif [[ -n "$DISPLAY" ]] && command -v xclip >/dev/null; then
    printf %s "$s" | xclip -selection clipboard >/dev/null 2>&1
  elif command -v pbcopy >/dev/null; then
    printf %s "$s" | pbcopy
  else
    printf '\033]52;c;%s\a' "$(printf %s "$s" | base64 | tr -d '\n')" >/dev/tty
  fi
}

# gw Ctrl-T (an fzf transform): copy the session ID from lock reason $1 and print "abort" so the picker closes;
# prints nothing when the lock names no session, so the picker stays open and the clipboard is left alone
function _gw_copy_session() {
  local re='session:([0-9a-f-]+)'
  [[ $1 =~ $re ]] || return 0
  printf %s "${BASH_REMATCH[1]}" | _clip && echo abort
}

# gw Ctrl-X: remove a worktree after confirmation through wt-rm (wt.bash), which refuses dirty, unpushed and live ones
# and deletes a branch it made that has no commits; then offers to delete a remaining branch (merged only)
function _gw_delete() {
  local dir="$1" cur="$2" branch="$3" reply
  if [[ "$dir" == "$cur" ]]; then
    echo "gw: can't delete the worktree you're in"
  else
    printf 'Delete worktree %s? [y/N] ' "$dir"
    read -r reply </dev/tty
    [[ "$reply" == [yY] ]] || return 0
    if wt-rm "$dir"; then
      [[ -n "$branch" ]] && git show-ref -q --verify "refs/heads/$branch" || return 0
      printf 'Also delete branch %s? [y/N] ' "$branch"
      read -r reply </dev/tty
      [[ "$reply" == [yY] ]] || return 0
      git branch -d -- "$branch" && return 0
    fi
  fi
  printf 'Press any key…'
  read -rsn1 </dev/tty
}

# gw Alt-C: remove every safe worktree of repo $1 (wt-sweep --apply), then pause to show what was kept
function _gw_sweep() {
  wt-sweep "$1" --apply
  printf 'Press any key…'
  read -rsn1 </dev/tty
}

# gw Ctrl-R: drop admin entries of worktrees whose folders are gone; only pauses when something was pruned
function _gw_prune() {
  local out
  out=$(git worktree prune -v 2>&1)
  [[ -n "$out" ]] || return 0
  printf '%s\nPress any key…' "$out"
  read -rsn1 </dev/tty
}

# Switch to another worktree of the current repo (agent-locked ones are flagged)
unalias gw 2>/dev/null
function gw() {
  if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    echo "gw: not inside a git repository" >&2
    return 1
  fi

  local current_root
  current_root=$(git rev-parse --show-toplevel) || return $?

  # Status badges and previews read other worktrees, agent ones included; never take their index.lock
  local -x GIT_OPTIONAL_LOCKS=0

  local rows
  rows=$(_gw_list "$current_root") || return $?

  if [[ $(printf '%s\n' "$rows" | grep -c .) -le 1 ]]; then
    echo "gw: no other worktrees in $current_root"
    return 0
  fi

  # Pre-select the current worktree's row; skipped with a query, where positions refer to the filtered list
  local -a pos_bind
  local cur_pos
  cur_pos=$(printf '%s\n' "$rows" | awk -F '\t' -v cur="$current_root" '$3 == cur { print NR; exit }')
  [[ -z "$*" && -n "$cur_pos" ]] && pos_bind=(--bind "load:pos($cur_pos)")

  # Two preview modes: status + per-file change stat + log, or the full diff (untracked files included)
  # The path is hidden from the list, so both modes open with it dimmed, then the locking session (_gw_session)
  local preview_path='printf "\033[90m%s\033[0m\n\n" {3};'
  preview_path+=" bash -c 'source \"\$HOME/.terminal/git.bash\" && _gw_session \"\$1\"' _ {4};"
  local preview_status="$preview_path"' git -C {3} -c color.status=always status -sb; echo;'
  preview_status+=' git -C {3} diff HEAD --quiet 2>/dev/null || { git -C {3} diff HEAD --stat --color=always; echo; };'
  preview_status+=' git -C {3} log --oneline --color=always -n 20'
  local preview_diff="$preview_path"' cd {3} || exit;'
  preview_diff+=' if git diff HEAD --quiet 2>/dev/null && [ -z "$(git ls-files --others --exclude-standard)" ]; then echo "No changes"; exit; fi;'
  preview_diff+=' git diff HEAD --color=always;'
  preview_diff+=' git ls-files -z --others --exclude-standard | xargs -0 -n1 git diff --no-index --color=always -- /dev/null 2>/dev/null; true'

  # Ctrl-X / Ctrl-R / Alt-C run in a bash subshell (helpers use bash syntax) that also sources the wt.bash verbs,
  # then reload the list; reloads go through fzf-pattern.sh, which keeps the Ctrl-F pattern-mode cache current
  local self="$HOME/.terminal/git.bash" wt="$HOME/.terminal/wt.bash" q_root
  q_root=$(printf %q "$current_root")
  local src="source \"$self\" && source \"$wt\""
  local delete_cmd="bash -c '$src && _gw_delete \"\$@\"' _ {3} $q_root {5}"
  local prune_cmd="bash -c '$src && _gw_prune'"
  local sweep_cmd="bash -c '$src && _gw_sweep \"\$1\"' _ $q_root"
  local fp="$HOME/.terminal/utils/fzf-pattern.sh" fk="$HOME/.terminal/utils/fzf-keys.sh"
  local reload_cmd="bash -c '$src && _gw_list \"\$1\"' _ $q_root | bash $fp pipe 1"

  local cols="${COLUMNS:-$(tput cols 2>/dev/null || echo 100)}"
  local max_len=$(( cols * 50 / 100 - 4 ))
  [[ $max_len -lt 35 ]] && max_len=35
  local header
  header=$(_git_fzf_wrap_header "$max_len" '[Enter] Switch · [Ctrl-D] Diff · [Ctrl-S] Status · [Ctrl-O] Open in Antigravity · [Ctrl-Y] Copy path · [Ctrl-T] Copy session ID · [Ctrl-X] Delete · [Alt-C] Sweep safe · [Ctrl-R] Prune · [Ctrl-F] Fuzzy/pattern · [Shift-↑/↓] Scroll preview · [?] Keys')

  local -x FZFP_DIR
  FZFP_DIR=$(mktemp -d) || return $?
  printf '%s\n' "$rows" > "$FZFP_DIR/rows"

  # Show label + badges; match the query against the label only (the shared parent path would fuzzy-match everything)
  local wt_line
  wt_line=$(printf '%s\n' "$rows" | fzf --ansi --border --border-label ' Switch worktree ' \
    --header "$header" \
    --delimiter '\t' --with-nth 1,2 --nth 1 --tabstop=2 --tiebreak=index \
    --query "$*" --select-1 --exit-0 "${pos_bind[@]}" \
    --preview "$preview_status" --preview-label ' status ' \
    --bind "ctrl-d:change-preview-label( diff )+change-preview:$preview_diff" \
    --bind "ctrl-s:change-preview-label( status )+change-preview:$preview_status" \
    --bind "ctrl-x:execute($delete_cmd)+reload($reload_cmd)" \
    --bind "ctrl-r:execute($prune_cmd)+reload($reload_cmd)" \
    --bind "alt-c:execute($sweep_cmd)+reload($reload_cmd)" \
    --bind "ctrl-f:transform:bash $fp toggle 1" \
    --bind "change:transform(bash $fp change 1)+transform:[[ {q} == @* ]] && echo 'change-nth(2)' || echo 'change-nth(1)'" \
    --bind "?:transform:bash $fk bind gw" \
    --bind "ctrl-o:execute-silent(antigravity-ide {3})+abort" \
    --bind "ctrl-y:execute-silent(printf %s {3} | bash -c '$src && _clip')+abort" \
    --bind "ctrl-t:transform:bash -c 'source \"\$HOME/.terminal/git.bash\" && _gw_copy_session \"\$1\"' _ {4}" \
    --height 50% --layout reverse)
  command rm -rf -- "$FZFP_DIR"
  [[ -n "$wt_line" ]] || return 0

  local wt_dir
  wt_dir=$(printf '%s\n' "$wt_line" | cut -f3)
  cd -- "$wt_dir" || return $?

  local wt_lock wt_sid
  wt_lock=$(printf '%s\n' "$wt_line" | cut -f4)
  wt_sid=$(printf '%s\n' "$wt_lock" | grep -oE 'session:[0-9a-f-]+' | cut -d: -f2)
  if [[ "$wt_lock" == claude-skill:* || -n "$wt_sid" ]]; then
    echo "gw: warning — an agent is working in this worktree${wt_sid:+ (session $wt_sid)}; avoid checkout/stash/edits here" >&2
  fi
}

alias gclean="g clean -f"

alias gst="g status"
alias gcwip="g add . && g status && gc wip && gp"

function gcw() {
  git add . || return $?
  git status || return $?

  if git diff --cached --quiet; then
    echo "Nothing to commit, working tree clean."
    return 0
  fi

  local msg="$*"
  if [ -z "$msg" ]; then
    printf "\nEnter commit message: "
    read -r msg
  fi

  if [[ -z "${msg// }" ]]; then
    echo "Commit message cannot be empty. Aborted."
    return 1
  fi

  git commit --no-verify -m "$msg" || return $?

  local current_branch
  current_branch=$(git symbolic-ref --short HEAD 2>/dev/null)
  if [ -n "$current_branch" ] && [ -z "$(git config branch.${current_branch}.remote)" ]; then
    echo "No upstream branch set for ${current_branch}. Setting it now..."
    git push --set-upstream origin "$current_branch"
  else
    git push
  fi
}

function gdw() {
  SEARCH=$1
  if [[ ! $SEARCH ]]; then
    echo "Usage: gdw <string>"
    return
  fi

  gd "*$SEARCH*"
}

# Create and push a tag to Bitbcket
function gt() {
  g tag "$1" && g push origin "$1"
}

# Commit and push the changes
function gP() {
  if [ -n "$1" ]; then
    gc "$1"
  fi

  # Check if the current branch has an upstream branch
  CURRENT_BRANCH=$(git symbolic-ref --short HEAD)
  if [ -z "$(git config branch.${CURRENT_BRANCH}.remote)" ]; then
    echo "No upstream branch set for ${CURRENT_BRANCH}. Setting it now..."
    git push --set-upstream origin "$CURRENT_BRANCH"
  else
    g push origin
  fi
}

# Push a specific local branch without switching to it
function gpb() {
  local branch="$1"
  if [ -z "$branch" ]; then
    if command -v fzf >/dev/null 2>&1; then
      branch=$(git branch --format='%(refname:short)' | fzf --header 'Select branch to push:' --preview 'git show --color=always {-1}' --height 50% --layout reverse)
    fi
  else
    shift
  fi

  if [ -z "$branch" ]; then
    echo "Usage: gpb <branch-name> [git push options...]"
    return 1
  fi

  git push origin "$branch:$branch" "$@"
}


