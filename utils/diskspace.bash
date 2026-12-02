#!/usr/bin/env bash

# ==============================================================================
# diskspace.bash — Intelligent Disk Space Inspector & Interactive Cleaner
# Supports macOS (APFS aware), Linux, and Windows (WSL/Git Bash).
# Compatible with both Bash and Zsh.
# ==============================================================================

# Unset any stale alias if previously defined
unalias diskspace 2>/dev/null || true

# Items smaller than this (in KB) are hidden from the clean menus (default 10 MB)
: "${DS_MIN_KB:=10240}"
# Smallest file `diskspace top` lists next to the folders (find -size syntax)
: "${DS_TOP_FILE_MIN:=100M}"
# Smallest model or build-output folder `diskspace clean` offers from the agent
# artifacts (KB, default 500 MB)
: "${DS_ARTIFACT_MIN_KB:=512000}"
# Space-separated device paths to never report as idle (e.g. "/dev/sdb1")
: "${DS_IGNORE_DEVICES:=}"

# ------------------------------------------------------------------------------
# Color & Formatting Utilities
# ------------------------------------------------------------------------------
_ds_setup_colors() {
  if [[ -t 1 ]]; then
    DS_BOLD=$'\033[1m'
    DS_DIM=$'\033[2m'
    DS_RESET=$'\033[0m'
    DS_RED=$'\033[31m'
    DS_GREEN=$'\033[32m'
    DS_YELLOW=$'\033[33m'
    DS_BLUE=$'\033[34m'
    DS_CYAN=$'\033[36m'
  else
    DS_BOLD=""
    DS_DIM=""
    DS_RESET=""
    DS_RED=""
    DS_GREEN=""
    DS_YELLOW=""
    DS_BLUE=""
    DS_CYAN=""
  fi
}

# ------------------------------------------------------------------------------
# Helper: Detect platform ("mac" | "linux" | "other"), honoring ENV_PROFILE
# ------------------------------------------------------------------------------
_ds_os() {
  case "${ENV_PROFILE:-$(uname -s)}" in
    Mac|Darwin) echo "mac" ;;
    Linux)      echo "linux" ;;
    *)          echo "other" ;;
  esac
}

# ------------------------------------------------------------------------------
# Size Helpers — everything is measured in KB so it can be summed and sorted
# ------------------------------------------------------------------------------

# Sum of the on-disk size (KB) of every existing path given; 0 if none exist
_ds_dir_kb() {
  local p sz kb=0
  for p in "$@"; do
    [[ -n "$p" && -e "$p" ]] || continue
    sz=$(du -sk "$p" 2>/dev/null | awk '{print $1; exit}')
    kb=$((kb + ${sz:-0}))
  done
  echo "$kb"
}

# KB → human readable (e.g. 1536 → 1.5M)
_ds_fmt_kb() {
  awk -v kb="${1:-0}" 'BEGIN {
    split("K M G T", unit, " ")
    v = kb; i = 1
    while (v >= 1024 && i < 4) { v /= 1024; i++ }
    fmt = (i > 1 && v < 10) ? "%.1f%s" : "%d%s"
    printf fmt, v, unit[i]
  }'
}

# Human size string → KB. $2 is the unit base: 1000 (Docker) or 1024 (journalctl)
_ds_parse_size() {
  awk -v s="$1" -v base="${2:-1000}" 'BEGIN {
    if (!match(s, /^[0-9.]+/)) { print 0; exit }
    n = substr(s, 1, RLENGTH)
    u = toupper(substr(s, RLENGTH + 1, 1))
    m = (u == "T") ? base^4 : (u == "G") ? base^3 : (u == "M") ? base^2 : (u == "K") ? base : 1
    printf "%d\n", n * m / 1024
  }'
}

# Used KB across the filesystems holding /, $HOME and any extra paths given
# (for the "Freed" delta)
_ds_used_kb() {
  df -kP / "$HOME" "$@" 2>/dev/null | awk 'NR > 1 && !seen[$1]++ { s += $3 } END { print s + 0 }'
}

# ------------------------------------------------------------------------------
# Helper: Render `df -h` output as a colored capacity table
#   $1 = column holding the mount point (macOS: 9, GNU: 6)
#   $2 = 1 to apply APFS filtering (skip synthetic /System/Volumes/* volumes)
# ------------------------------------------------------------------------------
_ds_render_df() {
  awk -v mcol="$1" -v apfs="$2" -v bold="$DS_BOLD" -v reset="$DS_RESET" \
      -v red="$DS_RED" -v yellow="$DS_YELLOW" -v green="$DS_GREEN" '
  BEGIN {
    printf "%-28s %-7s %-7s %-7s %-6s   %-14s   %s\n", "MOUNT", "SIZE", "USED", "AVAIL", "CAP", "USAGE", "STATUS"
    print "--------------------------------------------------------------------------------"
  }
  NR == 1 { next }
  apfs && ($1 !~ /^\/dev\// || $mcol ~ /\/System\/Volumes\/(VM|Preboot|Update|xarts|iSCPreboot|Hardware)/) { next }
  # Btrfs subvolumes / bind mounts expose the same device several times; show it once
  seen[$1]++ { next }
  {
    cap_num = $5 + 0

    filled = int(cap_num / 10)
    bar = ""
    for (i = 1; i <= 10; i++) bar = bar (i <= filled ? "■" : "·")

    mount = $mcol
    if (apfs && mount == "/System/Volumes/Data") mount = "/System/Volumes/Data (User)"
    else if (apfs && mount == "/")               mount = "/ (System)"

    if (cap_num >= 90) {
      c_start = red bold;   status_tag = red bold "🚨 CRITICAL" reset
    } else if (cap_num >= 75) {
      c_start = yellow bold; status_tag = yellow bold "⚠️  LOW" reset
    } else {
      c_start = green;      status_tag = green "🟢 OK" reset
    }

    printf "%-28s %-7s %-7s %-7s %s%-6s%s   %s[%s]%s   %s\n", mount, $2, $3, $4, c_start, $5, reset, c_start, bar, reset, status_tag
  }'
}

# ------------------------------------------------------------------------------
# Helper: Remove the contents of a directory (including dotfiles) but keep it
# ------------------------------------------------------------------------------
_ds_empty_dir() {
  [[ -d "$1" ]] && find "$1" -mindepth 1 -delete 2>/dev/null
  return 0
}

# ------------------------------------------------------------------------------
# Storage Layout Diagnostics (Linux) — idle disks & data dirs stuck on root
# ------------------------------------------------------------------------------

# Filesystem source device backing a path (walks up to the nearest existing,
# accessible ancestor, since data dirs are often root-only)
_ds_path_source() {
  local p="$1"
  while [[ -n "$p" && "$p" != "/" ]]; do
    df -P "$p" >/dev/null 2>&1 && break
    p="${p%/*}"
  done
  df -P "${p:-/}" 2>/dev/null | awk 'NR == 2 { print $1 }'
}

# Docker's data root: daemon.json → running daemon → default
_ds_docker_root() {
  local root=""
  [[ -r /etc/docker/daemon.json ]] &&
    root=$(sed -nE 's/.*"data-root"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/p' /etc/docker/daemon.json | head -n 1)
  if [[ -z "$root" ]] && command -v docker >/dev/null 2>&1; then
    root=$(docker info --format '{{.DockerRootDir}}' 2>/dev/null)
  fi
  [[ -z "$root" && -d /var/lib/docker ]] && root="/var/lib/docker"
  echo "$root"
}

# Ollama model dir: shell env → systemd service env → default locations
_ds_ollama_models() {
  local dir="${OLLAMA_MODELS:-}"
  if [[ -z "$dir" ]] && command -v systemctl >/dev/null 2>&1; then
    dir=$(systemctl show ollama -p Environment --value 2>/dev/null | tr ' ' '\n' | sed -n 's/^OLLAMA_MODELS=//p')
  fi
  if [[ -z "$dir" ]]; then
    local d
    for d in "$HOME/.ollama/models" /usr/share/ollama/.ollama/models; do
      [[ -d "$d" ]] && { dir="$d"; break; }
    done
  fi
  echo "$dir"
}

_ds_storage_warnings() {
  [[ "$(_ds_os)" == "linux" ]] && command -v lsblk >/dev/null 2>&1 || return 0

  local root_src
  root_src=$(df -P / 2>/dev/null | awk 'NR == 2 { print $1 }')

  # Partitions >= 32G that carry a real filesystem: "name|size|fstype|mountpoints"
  local disks
  disks=$(lsblk -bnpPo NAME,SIZE,TYPE,FSTYPE,MOUNTPOINTS 2>/dev/null | awk '
    {
      delete f
      while (match($0, /[A-Z]+="[^"]*"/)) {
        kv = substr($0, RSTART, RLENGTH); $0 = substr($0, RSTART + RLENGTH)
        k = kv; sub(/=.*/, "", k); v = kv; sub(/^[^=]*="/, "", v); sub(/"$/, "", v)
        f[k] = v
      }
      if (f["TYPE"] !~ /^(part|disk|crypt|lvm)$/) next
      if (f["FSTYPE"] == "" || f["FSTYPE"] ~ /^(swap|crypto_LUKS|LVM2_member|linux_raid_member|squashfs)$/) next
      if (f["SIZE"] + 0 < 32 * 1024^3) next
      print f["NAME"] "|" f["SIZE"] "|" f["FSTYPE"] "|" f["MOUNTPOINTS"]
    }')

  local -a warnings=()
  local has_other_disk=0 line name size fstype mounts target

  while IFS='|' read -r name size fstype mounts; do
    [[ -z "$name" || "$name" == "$root_src" ]] && continue
    [[ " $DS_IGNORE_DEVICES " == *" $name "* ]] && continue
    has_other_disk=1
    [[ -n "$mounts" ]] && continue
    line="$name ($(_ds_fmt_kb $((size / 1024))) $fstype) is not mounted"
    target=$(findmnt --fstab -no TARGET -S "$name" 2>/dev/null | head -n 1)
    [[ -n "$target" ]] && line+=" — fstab/automount target: $target"
    warnings+=("$line")
  done <<< "$disks"

  # Data dirs on the root device only matter when there's somewhere else to put them
  if [[ $has_other_disk -eq 1 ]]; then
    local label dir
    while IFS='|' read -r label dir; do
      [[ -n "$dir" ]] || continue
      [[ "$(_ds_path_source "$dir")" == "$root_src" ]] &&
        warnings+=("$label ($dir) is stored on the root disk ($root_src)")
    done <<< "Docker data|$(_ds_docker_root)
Ollama models|$(_ds_ollama_models)"

    # Check if a mount point under /mnt or /media is nested inside a path on root
    local m parent
    while IFS='|' read -r name size fstype mounts; do
      [[ -z "$mounts" ]] && continue
      mounts=$(echo "$mounts" | sed 's/\\x0a/ /g')
      for m in $mounts; do
        if [[ "$m" == /mnt/* || "$m" == /media/* ]]; then
          parent="${m%/*}"
          if [[ -n "$parent" && "$parent" != "/mnt" && "$parent" != "/media" ]]; then
            if [[ "$(_ds_path_source "$parent")" == "$root_src" ]]; then
              warnings+=("Mount $m is nested inside $parent, which sits on the root disk ($root_src)")
            fi
          fi
        fi
      done
    done <<< "$disks"
  fi

  [[ ${#warnings[@]} -eq 0 ]] && return 0

  printf "%s%s🧭 Storage layout%s\n" "$DS_BOLD" "$DS_YELLOW" "$DS_RESET"
  for line in "${warnings[@]}"; do
    printf "   %s⚠%s %s\n" "$DS_YELLOW" "$DS_RESET" "$line"
  done
  printf "   → See %sdiskspace help storage%s for how to relocate data.\n\n" "$DS_BOLD" "$DS_RESET"
}

_ds_help_storage() {
  _ds_setup_colors
  printf "%s%sRelocating data to another disk%s\n\n" "$DS_BOLD" "$DS_CYAN" "$DS_RESET"
  cat <<'EOF'
Mounting a disk over a non-empty directory HIDES its contents but does not free
the space. Move the data first:

  1. Measure:       sudo du -xsh <data-dir>/* | sort -h
  2. Stop users:    sudo systemctl stop docker docker.socket ollama
  3. Mount target:  give the disk its own empty mountpoint in /etc/fstab
                    (e.g. /mnt/data), then: sudo mount -a
  4. Copy:          sudo rsync -aHAX --info=progress2 <data-dir>/ /mnt/data/<name>/
  5. Repoint:       Docker → "data-root" in /etc/docker/daemon.json
                    Ollama → OLLAMA_MODELS via: sudo systemctl edit ollama
  6. Verify:        sudo systemctl daemon-reload && sudo systemctl start docker ollama
                    docker info | grep 'Root Dir'; ollama list; df -h /
  7. Clean up:      only after verifying, remove the old copy from the root disk
EOF
  echo ""
}

# ------------------------------------------------------------------------------
# Subcommand: status (Default) — Accurate Mounts & Visual Capacity Bar
# ------------------------------------------------------------------------------
_diskspace_status() {
  _ds_setup_colors

  printf "%s%s=== Disk Space Overview ===%s\n\n" "$DS_BOLD" "$DS_CYAN" "$DS_RESET"

  local os_type
  os_type=$(_ds_os)

  if [[ "$os_type" == "mac" ]]; then
    df -h | _ds_render_df 9 1
  else
    df -h -x squashfs -x tmpfs -x devtmpfs -x overlay -x efivarfs 2>/dev/null | _ds_render_df 6 0
  fi

  # Determine if user data volume is under pressure
  local data_cap
  if [[ "$os_type" == "mac" ]]; then
    data_cap=$(df -k /System/Volumes/Data 2>/dev/null | awk 'NR==2 {sub(/%/,"",$5); print $5}')
  else
    data_cap=$(df -k "$HOME" 2>/dev/null | awk 'NR==2 {sub(/%/,"",$5); print $5}')
  fi

  data_cap=${data_cap:-0}

  printf "\n"
  _ds_storage_warnings

  if [[ $data_cap -ge 90 ]]; then
    printf "%s%s🚨 WARNING: Disk is critically full (%s%% capacity)!%s\n" "$DS_BOLD" "$DS_RED" "$data_cap" "$DS_RESET"
    printf "   • Run %sdiskspace clean%s to free up caches & unused Docker containers/images\n" "$DS_BOLD" "$DS_RESET"
    printf "   • Run %sdiskspace clean --dry-run%s to preview reclaimable space\n" "$DS_BOLD" "$DS_RESET"
    printf "   • Run %sdiskspace top%s to pick large folders and files in %s to delete\n" "$DS_BOLD" "$DS_RESET" "$HOME"
    printf "   • Run %sdiskspace limits%s to stop caches and logs from growing back\n\n" "$DS_BOLD" "$DS_RESET"
  elif [[ $data_cap -ge 75 ]]; then
    printf "%s%s⚠️  NOTICE: Disk space is getting low (%s%% capacity).%s\n" "$DS_BOLD" "$DS_YELLOW" "$data_cap" "$DS_RESET"
    printf "   • Run %sdiskspace clean%s to interactively reclaim space\n" "$DS_BOLD" "$DS_RESET"
    printf "   • Run %sdiskspace top%s to find and delete large folders and files\n" "$DS_BOLD" "$DS_RESET"
    printf "   • Run %sdiskspace limits%s to stop caches and logs from growing back\n\n" "$DS_BOLD" "$DS_RESET"
  else
    printf "%s💡 Tip:%s Use %sdiskspace clean%s to clean caches or %sdiskspace top%s to scan large folders and files.\n\n" \
      "$DS_DIM" "$DS_RESET" "$DS_BOLD" "$DS_RESET" "$DS_BOLD" "$DS_RESET"
  fi
}

# ------------------------------------------------------------------------------
# Subcommand: limits — Report missing retention policies (read-only)
# ------------------------------------------------------------------------------
_diskspace_limits() {
  _ds_setup_colors
  printf "%s%s=== Retention Limits ===%s\n" "$DS_BOLD" "$DS_CYAN" "$DS_RESET"
  printf "%sCaches and logs grow back after cleaning unless they are capped.%s\n\n" "$DS_DIM" "$DS_RESET"

  local missing=0

  _ds_limit_ok()   { printf "  %s✔%s %s\n" "$DS_GREEN" "$DS_RESET" "$1"; }
  _ds_limit_warn() {
    missing=$((missing + 1))
    printf "  %s⚠%s %s\n" "$DS_YELLOW" "$DS_RESET" "$1"
    shift
    local fix
    for fix in "$@"; do printf "      %s%s%s\n" "$DS_DIM" "$fix" "$DS_RESET"; done
  }

  # systemd journal
  if command -v journalctl >/dev/null 2>&1; then
    local max_use
    max_use=$(systemd-analyze cat-config systemd/journald.conf 2>/dev/null |
      sed -nE 's/^[[:space:]]*SystemMaxUse=[[:space:]]*([^[:space:]]+).*/\1/p' | tail -n 1)
    if [[ -n "$max_use" ]]; then
      _ds_limit_ok "systemd journal capped at $max_use"
    else
      _ds_limit_warn "systemd journal has no size cap (currently $(journalctl --disk-usage 2>/dev/null | grep -oE '[0-9.]+[KMGT]' | head -n 1))" \
        "sudo mkdir -p /etc/systemd/journald.conf.d" \
        "printf '[Journal]\\nSystemMaxUse=500M\\n' | sudo tee /etc/systemd/journald.conf.d/size.conf" \
        "sudo systemctl restart systemd-journald" \
        "sudo journalctl --vacuum-size=500M"
    fi
  fi

  # pacman package cache
  if command -v pacman >/dev/null 2>&1; then
    if systemctl is-enabled paccache.timer >/dev/null 2>&1 ||
       grep -rqs paccache /etc/pacman.d/hooks /usr/share/libalpm/hooks; then
      _ds_limit_ok "pacman cache is pruned automatically (paccache)"
    elif command -v paccache >/dev/null 2>&1; then
      _ds_limit_warn "pacman cache is never pruned ($(_ds_fmt_kb "$(_ds_dir_kb /var/cache/pacman/pkg)"))" \
        "sudo systemctl enable --now paccache.timer" \
        "sudo paccache -rk1"
    else
      _ds_limit_warn "pacman cache is never pruned ($(_ds_fmt_kb "$(_ds_dir_kb /var/cache/pacman/pkg)"))" \
        "sudo pacman -S --needed pacman-contrib && sudo systemctl enable --now paccache.timer" \
        "sudo paccache -rk1"
    fi
  fi

  # snap revisions (reading refresh.retain needs root, so infer from what's kept)
  if command -v snap >/dev/null 2>&1; then
    local max_revs
    max_revs=$(snap list --all 2>/dev/null | awk 'NR > 1 { c[$1]++ } END { m = 0; for (k in c) if (c[k] > m) m = c[k]; print m }')
    if [[ "${max_revs:-0}" -le 2 ]]; then
      _ds_limit_ok "snap keeps at most ${max_revs:-0} revisions per snap"
    else
      _ds_limit_warn "snap keeps up to $max_revs revisions per snap" \
        "sudo snap set system refresh.retain=2"
    fi
  fi

  # Docker build cache garbage collection
  if command -v docker >/dev/null 2>&1; then
    local cfg="/etc/docker/daemon.json"
    [[ "$(_ds_os)" == "mac" ]] && cfg="$HOME/.docker/daemon.json"
    if grep -qs '"gc"' "$cfg"; then
      _ds_limit_ok "Docker build cache GC is configured ($cfg)"
    else
      _ds_limit_warn "Docker build cache grows without limit" \
        "Add to $cfg (merge with existing JSON, preserving data-root if present):" \
        "  \"builder\": { \"gc\": { \"enabled\": true, \"defaultKeepStorage\": \"10GB\" } }" \
        "sudo systemctl restart docker"
    fi
  fi

  unset -f _ds_limit_ok _ds_limit_warn

  echo ""
  if [[ $missing -eq 0 ]]; then
    printf "%sAll detected caches are capped.%s\n\n" "$DS_GREEN" "$DS_RESET"
  else
    printf "%s%d limit(s) missing.%s The commands above are suggestions — nothing was changed.\n\n" \
      "$DS_BOLD$DS_YELLOW" "$missing" "$DS_RESET"
  fi
}

# ------------------------------------------------------------------------------
# Helper: show scan results ($4: "<kb>\t<path>" rows, largest first).
# On a terminal they open in the same multi-select picker as `diskspace clean`
# (_ds_pick) and the picked paths are deleted after a y/N confirmation; ESC or
# an empty pick prints the plain table instead. Off a terminal (piped,
# redirected) only the table is printed. Folders are shown with a trailing /.
#   $1 = picker prompt, $2 = scanned root (picked paths must sit under it),
#   $3 = table column title. Rows come as an argument, not on stdin, so the
#   terminal check below sees the caller's stdin.
# ------------------------------------------------------------------------------
_ds_scan_pick() {
  local pick_prompt="$1" root="$2" title="$3" rows picked sel kb p confirm
  rows=$(awk -F'\t' 'NF >= 2 && $1 ~ /^[0-9]+$/' <<< "$4")
  if [[ -z "$rows" ]]; then
    printf "Nothing found.\n\n"
    return 0
  fi

  if [[ -t 0 && -t 1 ]]; then
    # Command substitution, never < <(...): see the _ds_pick comment
    picked=$(while IFS=$'\t' read -r kb p; do
        printf "%s\t%s%s\t%s\n" "$kb" "$(_ds_tilde "$p")" "$([[ -d "$p" ]] && printf /)" "$p"
      done <<< "$rows" | _ds_pick "$pick_prompt")
  fi

  # Keep only picked paths that came from this scan and sit below the root
  [[ -n "$picked" ]] && sel=$(DS_PICKED="$picked" DS_ROOT="${root%/}/" awk -F'\t' '
    BEGIN { n = split(ENVIRON["DS_PICKED"], a, "\n"); for (i = 1; i <= n; i++) want[a[i]] = 1 }
    ($2 in want) && index($2, ENVIRON["DS_ROOT"]) == 1 && length($2) > length(ENVIRON["DS_ROOT"])' <<< "$rows")
  # A picked file inside a picked folder goes with the folder: drop it so the
  # total is not counted twice
  [[ -n "$sel" ]] && sel=$(awk -F'\t' '{ row[NR] = $0; path[NR] = $2 }
    END {
      for (i = 1; i <= NR; i++) {
        inside = 0
        for (j = 1; j <= NR; j++) if (j != i && index(path[i], path[j] "/") == 1) inside = 1
        if (!inside) print row[i]
      }
    }' <<< "$sel")

  if [[ -z "$sel" ]]; then
    printf "%-10s %s\n" "SIZE" "$title"
    printf "%s\n" "--------------------------------------------------------"
    while IFS=$'\t' read -r kb p; do
      printf "%-10s %s%s\n" "$(_ds_fmt_kb "$kb")" "$p" "$([[ -d "$p" ]] && printf /)"
    done <<< "$rows"
    printf "\n"
    [[ -t 0 && -t 1 ]] && printf "%sNothing selected — nothing deleted.%s\n\n" "$DS_DIM" "$DS_RESET"
    return 0
  fi

  printf "%sDelete these permanently:%s\n" "$DS_BOLD$DS_YELLOW" "$DS_RESET"
  while IFS=$'\t' read -r kb p; do
    printf "  %8s  %s\n" "$(_ds_fmt_kb "$kb")" "$p"
  done <<< "$sel"
  printf "  %s%8s  Total%s\n\n" "$DS_BOLD" "$(_ds_fmt_kb "$(_ds_rows_kb <<< "$sel")")" "$DS_RESET"
  printf "%sProceed?%s (y/N): " "$DS_BOLD$DS_YELLOW" "$DS_RESET"
  read -r confirm </dev/tty || confirm=""
  if [[ ! "$confirm" =~ ^[Yy]$ ]]; then
    printf "Aborted — nothing deleted.\n\n"
    return 0
  fi

  local used_before freed
  used_before=$(_ds_used_kb "$root")
  while IFS=$'\t' read -r kb p; do
    if rm -rf -- "$p" 2>/dev/null && [[ ! -e "$p" ]]; then
      printf "   %s- %s%s\n" "$DS_DIM" "$p" "$DS_RESET"
    else
      printf "   %s✖ Could not fully remove %s (permissions?)%s\n" "$DS_RED" "$p" "$DS_RESET"
    fi
  done <<< "$sel"
  freed=$(( used_before - $(_ds_used_kb "$root") ))
  [[ $freed -lt 0 ]] && freed=0
  printf "\n%sDone — freed %s.%s\n\n" "$DS_BOLD$DS_GREEN" "$(_ds_fmt_kb $freed)" "$DS_RESET"
}

# $HOME/x → ~/x for display
_ds_tilde() {
  if [[ "$1" == "$HOME" || "$1" == "$HOME"/* ]]; then
    printf "~%s" "${1#"$HOME"}"
  else
    printf "%s" "$1"
  fi
}

# ------------------------------------------------------------------------------
# Subcommand: top — Scan Largest Directories and Files
#   Folders one level down plus files at any depth (DS_TOP_FILE_MIN and up),
#   sorted together; --dirs shows the folders only.
# ------------------------------------------------------------------------------
_diskspace_top() {
  _ds_setup_colors
  local dirs_only=0 arg
  local -a pos=()
  for arg in "$@"; do
    case "$arg" in
      --dirs|-d) dirs_only=1 ;;
      --help|-h)
        echo "Usage: diskspace top [path] [n] [--dirs]"
        echo "  Pick from the [n] largest folders (one level down) and files (any depth,"
        echo "  ${DS_TOP_FILE_MIN} and up) in [path] to delete. Defaults: \$HOME, 10."
        echo "  --dirs, -d   Folders only"
        return 0
        ;;
      -*)
        echo "Unknown option: $arg (run 'diskspace top --help' for options)" >&2
        return 1
        ;;
      *) pos+=("$arg") ;;
    esac
  done
  set -- "${pos[@]}"
  local target_dir="${1:-$HOME}"
  local count="${2:-10}"

  # Expand tilde if present
  target_dir="${target_dir/#\~/$HOME}"
  # Strip trailing slash so the "(Total)" row still matches du's output
  [[ "$target_dir" != "/" ]] && target_dir="${target_dir%/}"

  if [[ ! -d "$target_dir" ]]; then
    echo "Error: Directory '$target_dir' does not exist." >&2
    return 1
  fi

  if [[ ! "$count" =~ ^[0-9]+$ ]]; then
    echo "Error: Count must be a positive integer (got '$count')." >&2
    return 1
  fi

  local what="directories and files" title="PATH" prompt_label="Largest"
  [[ $dirs_only -eq 1 ]] && { what="directories"; title="DIRECTORY"; prompt_label="Directories"; }
  printf "%s%sScanning top %s largest %s in: %s%s%s\n\n" \
    "$DS_BOLD" "$DS_CYAN" "$count" "$what" "$DS_RESET$DS_BOLD" "$target_dir" "$DS_RESET"

  # -d 1 and -x (stay on one filesystem) are supported by both BSD and GNU du.
  # du lists the scanned directory itself too: that row is the total.
  local scan total rows
  scan=$(du -x -d 1 -k "$target_dir" 2>/dev/null)
  total=$(DS_T="$target_dir" awk -F'\t' '$2 == ENVIRON["DS_T"] { print $1; exit }' <<< "$scan")
  rows=$(DS_T="$target_dir" awk -F'\t' '$2 != ENVIRON["DS_T"]' <<< "$scan")
  # du without -a lists folders only; find adds the big files at any depth
  [[ $dirs_only -eq 0 ]] &&
    rows+=$'\n'$(find "$target_dir" -xdev -type f -size +"$DS_TOP_FILE_MIN" -exec du -k {} + 2>/dev/null)
  rows=$(sort -t$'\t' -k1,1rn <<< "$rows" | head -n "$count")

  printf "%s%8s  %s (Total)%s\n\n" "$DS_BOLD$DS_BLUE" "$(_ds_fmt_kb "${total:-0}")" "$target_dir" "$DS_RESET"
  _ds_scan_pick "$prompt_label" "$target_dir" "$title" "$rows"
}

# ------------------------------------------------------------------------------
# Subcommand: large — Scan Largest Files
# ------------------------------------------------------------------------------
_diskspace_large() {
  _ds_setup_colors
  local target_dir="${1:-$HOME}"
  local min_size="${2:-500M}"
  local count="${3:-20}"

  # Expand tilde if present
  target_dir="${target_dir/#\~/$HOME}"
  [[ "$target_dir" != "/" ]] && target_dir="${target_dir%/}"

  if [[ ! -d "$target_dir" ]]; then
    echo "Error: Directory '$target_dir' does not exist." >&2
    return 1
  fi

  if [[ ! "$count" =~ ^[0-9]+$ ]]; then
    echo "Error: Count must be a positive integer (got '$count')." >&2
    return 1
  fi

  printf "%s%sScanning for files larger than %s in: %s%s%s\n\n" \
    "$DS_BOLD" "$DS_CYAN" "$min_size" "$DS_RESET$DS_BOLD" "$target_dir" "$DS_RESET"

  local rows
  rows=$(find "$target_dir" -xdev -type f -size +"$min_size" -exec du -k {} + 2>/dev/null |
    sort -t$'\t' -k1,1rn | head -n "$count")

  _ds_scan_pick "Files" "$target_dir" "FILE" "$rows"
}

# ------------------------------------------------------------------------------
# Cleanup Category Registry
#   id | kind (regen = rebuilt on demand, state = holds settings/packages)
#      | priv (user, sudo) | os (any, linux, mac) | label
# Each id has a `_ds_probe_<id>` (prints reclaimable KB) and a `_ds_clean_<id>`.
# sudo ids also have a `_ds_hint_<id>` (prints the command they would run).
# ------------------------------------------------------------------------------
_DS_CATEGORIES='docker|regen|user|any|Docker unused images, stopped containers & build cache
npm|regen|user|any|npm cache (~/.npm)
pnpm|regen|user|any|pnpm store
yarn|regen|user|any|Yarn cache
nuget|regen|user|any|.NET NuGet global cache (~/.nuget)
brew|regen|user|any|Homebrew downloads & stale formulae
playwright|regen|user|any|Playwright browsers (re-downloaded on demand)
gobuild|regen|user|any|Go build cache
pip|regen|user|any|pip download cache
uv|regen|user|any|uv cache
gradle|regen|user|any|Gradle caches (~/.gradle/caches)
maven|regen|user|any|Maven repository (~/.m2/repository)
xcode|regen|user|mac|Xcode DerivedData
trash|regen|user|any|User Trash
pacman|regen|sudo|linux|pacman package cache
aur|regen|user|linux|AUR build cache & packages (~/.cache/yay, ~/.cache/paru)
flatpak|regen|sudo|linux|Unused Flatpak runtimes
snaprev|regen|sudo|linux|Disabled snap revisions
snapdata|regen|user|linux|Obsolete user snap data (~/snap)
journal|regen|sudo|linux|systemd journal (vacuum to 500M)
airgap|state|user|linux|PRIIS airgap builds (~/.cache/priis-airgap*, pick which)
artifacts|state|user|any|Agent artifact model files & build output (pick which, notes kept)
ollama|state|user|any|Ollama models (pick which)
huggingface|state|user|any|Hugging Face hub models (pick which)
jetbrains|state|user|any|Old JetBrains IDE versions (settings, plugins, caches)
nvm|state|user|any|Old nvm Node.js versions (global npm packages)'

# --- Location helpers ---------------------------------------------------------
_ds_brew_cache_dir() {
  local d
  if command -v brew >/dev/null 2>&1; then
    d=$(brew --cache 2>/dev/null)
  fi
  # Brew might be installed but missing from PATH in this shell
  [[ -z "$d" && -d "$HOME/Library/Caches/Homebrew" ]] && d="$HOME/Library/Caches/Homebrew"
  [[ -z "$d" && -d "$HOME/.cache/Homebrew" ]] && d="$HOME/.cache/Homebrew"
  echo "$d"
}

_ds_go_cache_dir() {
  local d=""
  command -v go >/dev/null 2>&1 && d=$(go env GOCACHE 2>/dev/null)
  [[ -z "$d" && -d "$HOME/Library/Caches/go-build" ]] && d="$HOME/Library/Caches/go-build"
  [[ -z "$d" ]] && d="$HOME/.cache/go-build"
  echo "$d"
}

# "name rev" per disabled snap revision
_ds_snap_disabled() {
  command -v snap >/dev/null 2>&1 || return 0
  snap list --all 2>/dev/null | awk 'NR > 1 && $NF ~ /(^|,)disabled(,|$)/ { print $1, $3 }'
}

# Active (not disabled) revision of an installed snap; empty when not installed
_ds_snap_active_rev() {
  snap list --all "$1" 2>/dev/null | awk 'NR > 1 && $NF !~ /(^|,)disabled(,|$)/ { print $3; exit }'
}

# Directories in ~/snap/<name>/<rev> other than the active revision of an
# installed snap (disabled revisions and revisions snapd no longer lists).
# The `current` symlink can lag behind a refresh (it still pointed at a
# disabled revision while the active one's data was already copied), so it
# only protects its target while the active revision has no data dir yet.
# Snaps that are not installed at all are left alone.
_ds_snap_user_stale() {
  [[ -d "$HOME/snap" ]] || return 0
  command -v snap >/dev/null 2>&1 || return 0

  local app app_name active cur d rev
  while IFS= read -r app; do
    app_name="${app##*/}"
    active=$(_ds_snap_active_rev "$app_name")
    [[ -n "$active" ]] || continue
    cur=""
    [[ -L "$app/current" ]] && cur=$(readlink "$app/current" 2>/dev/null)
    cur="${cur##*/}"

    while IFS= read -r d; do
      rev="${d##*/}"
      [[ "$rev" == "$active" ]] && continue
      [[ "$rev" == "$cur" && ! -d "$app/$active" ]] && continue
      echo "$d"
    done < <(find "$app" -mindepth 1 -maxdepth 1 -type d -regex '.*/[0-9]+' 2>/dev/null)
  done < <(find "$HOME/snap" -mindepth 1 -maxdepth 1 -type d 2>/dev/null)
}

_ds_uv_cache_dir() {
  local d=""
  command -v uv >/dev/null 2>&1 && d=$(uv cache dir 2>/dev/null)
  [[ -z "$d" ]] && d="${UV_CACHE_DIR:-$HOME/.cache/uv}"
  echo "$d"
}

_ds_hf_hub_dir() { echo "${HF_HUB_CACHE:-${HF_HOME:-$HOME/.cache/huggingface}/hub}"; }

# Where the agent skills write their artifacts (artifact-protocol › Artifact directory)
_ds_artifacts_dir() { echo "${AGENT_ARTIFACTS_DIR:-$HOME/.cache/agent-artifacts}"; }

# KB held by model weight files under $1 (ONNX, safetensors, PyTorch, GGUF, NumPy, pickles)
_ds_weights_kb() {
  find "$1" -type f \( -iname '*.onnx' -o -iname '*.onnx_data' -o -iname '*.onnx.data' \
    -o -iname '*.safetensors' -o -iname '*.bin' -o -iname '*.pt' -o -iname '*.pth' \
    -o -iname '*.ckpt' -o -iname '*.gguf' -o -iname '*.h5' -o -iname '*.npy' -o -iname '*.npz' \
    -o -iname '*.pkl' \) -exec du -k {} + 2>/dev/null | awk '{ s += $1 } END { print s + 0 }'
}

# --- Pick lists ("<kb>\t<label>\t<value>" rows, largest first) -----------------

# PRIIS airgap build output: every entry in ~/.cache/priis-airgap (the
# .sha256 files go with their .tar) plus ~/.cache/priis-airgap-*. The build
# whose priis-airgap-<id> entry was written last is marked "newest build".
_ds_airgap_rows() {
  local root="$HOME/.cache" newest p name label
  newest=$(find "$root/priis-airgap" -mindepth 1 -maxdepth 1 -name 'priis-airgap-*' -printf '%T@ %f\n' 2>/dev/null |
    sort -rn | sed -nE '1s/^[^ ]+ priis-airgap-([0-9a-f]+).*/\1/p')
  {
    find "$root/priis-airgap" -mindepth 1 -maxdepth 1 ! -name '*.sha256' 2>/dev/null
    find "$root" -mindepth 1 -maxdepth 1 -name 'priis-airgap-*' 2>/dev/null
  } | while IFS= read -r p; do
    name="${p##*/}"
    label="${p#"$root"/}"
    [[ -n "$newest" && "$name" == *"$newest"* ]] && label+="  (newest build)"
    [[ "$name" == "priis-airgap-wheels" ]] && label+="  (wheel download cache)"
    printf "%s\t%s\t%s\n" "$(_ds_dir_kb "$p")" "$label" "$p"
  done | sort -t$'\t' -k1,1rn
}

# Folders inside an agent artifact folder (<artifact dir>/<repo>/...) that
# hold model files or build output, at least DS_ARTIFACT_MIN_KB each. The
# plans, handoffs and scripts beside them are never offered: a folder counts
# as model files only when weights fill 90% of it, an artifact folder itself
# (<repo>/<folder>, where the notes live) also needs no .md file directly in
# it, and only the topmost match of a subtree is listed. Deeper model folders
# may hold a README.md model card (Hugging Face / SetFit save one).
_ds_artifacts_rows() {
  local root kb p rel q hit w kind picked=""
  root=$(_ds_artifacts_dir)
  [[ -d "$root" ]] || return 0
  # Sorted by path, so a folder comes before everything inside it
  du -k -d 5 "$root" 2>/dev/null | LC_ALL=C sort -t$'\t' -k2,2 |
    while IFS=$'\t' read -r kb p; do
      rel="${p#"$root"/}"
      [[ "$rel" != "$p" && "$rel" == */* ]] || continue   # below <repo>/, not the repo itself
      [[ "${kb:-0}" -ge "$DS_ARTIFACT_MIN_KB" ]] || continue
      hit=0
      while IFS= read -r q; do
        [[ -n "$q" && "$p" == "$q"/* ]] && { hit=1; break; }
      done <<< "$picked"
      [[ $hit -eq 0 ]] || continue
      case "${p##*/}" in
        bin|obj|node_modules|.venv)
          kind="build output" ;;
        *)
          if [[ "$rel" != */*/* ]]; then
            [[ -z "$(find "$p" -maxdepth 1 -type f -name '*.md' -print -quit 2>/dev/null)" ]] || continue
          fi
          w=$(_ds_weights_kb "$p")
          [[ $((w * 10)) -ge $((kb * 9)) ]] || continue
          kind="model files" ;;
      esac
      picked+="$p"$'\n'
      printf "%s\t%s\t%s\n" "$kb" "$rel  ($kind)" "$p"
    done | sort -t$'\t' -k1,1rn
}

_ds_ollama_rows() {
  command -v ollama >/dev/null 2>&1 || return 0
  local name size
  # Cloud models list "-" as their size and take no disk space
  ollama list 2>/dev/null | awk 'NR > 1 && $3 ~ /^[0-9.]+$/ { print $1 "\t" $3 $4 }' |
    while IFS=$'\t' read -r name size; do
      printf "%s\t%s\t%s\n" "$(_ds_parse_size "$size" 1000)" "$name" "$name"
    done | sort -t$'\t' -k1,1rn
}

# One row per repo in the hub cache (models--org--name → "model org/name")
_ds_hf_rows() {
  local hub p name kind repo
  hub=$(_ds_hf_hub_dir)
  [[ -d "$hub" ]] || return 0
  find "$hub" -mindepth 1 -maxdepth 1 -type d \( -name 'models--*' -o -name 'datasets--*' -o -name 'spaces--*' \) 2>/dev/null |
    while IFS= read -r p; do
      name="${p##*/}"
      kind="${name%%--*}"
      repo="${name#*--}"
      printf "%s\t%s\t%s\n" "$(_ds_dir_kb "$p")" "${kind%s} ${repo//--//}" "$p"
    done | sort -t$'\t' -k1,1rn
}

# Sum of the kb column of pick-list rows on stdin
_ds_rows_kb() { awk -F'\t' '{ s += $1 } END { print s + 0 }'; }

# Multi-select from pick-list rows on stdin; prints the chosen values.
# fzf when available, else a numbered prompt read from the terminal.
# Capture its output with $(...), never read it through < <(...): in an
# interactive zsh a process substitution runs as a background job, so fzf
# (or read </dev/tty) is stopped on its first terminal read and the shell hangs.
_ds_pick() {
  local prompt="$1" menu line n choices choice kb label value
  menu=$(while IFS=$'\t' read -r kb label value; do
      [[ -n "$value" ]] && printf "%8s  %s\t%s\n" "$(_ds_fmt_kb "$kb")" "$label" "$value"
    done)
  [[ -n "$menu" ]] || return 0

  if command -v fzf >/dev/null 2>&1 && [[ -t 2 ]]; then
    printf "%s\n" "$menu" | fzf -m --delimiter=$'\t' --with-nth=1 \
      --header="TAB/SPACE to select, ENTER to delete the selection, ESC to skip" \
      --prompt="$prompt > " --bind="space:toggle" --height=50% --reverse | cut -f2
    return 0
  fi

  n=1
  while IFS= read -r line; do
    printf "  [%2d] %s\n" "$n" "${line%%$'\t'*}" >&2
    n=$((n + 1))
  done <<< "$menu"
  printf "%s: numbers to delete (e.g. 1 3), Enter to skip: " "$prompt" >&2
  read -r choices </dev/tty || return 0
  while IFS= read -r choice; do
    [[ "$choice" =~ ^[0-9]+$ ]] || continue
    printf "%s\n" "$menu" | sed -n "${choice}p" | cut -f2
  done < <(printf "%s\n" "$choices" | tr -s ' ,' '\n\n')
}

# Paths of JetBrains version dirs older than the newest one per product
# (matches e.g. WebStorm2025.2; Toolbox and other non-versioned dirs are kept)
_ds_jetbrains_stale() {
  local base
  for base in "$HOME/.local/share/JetBrains" "$HOME/.cache/JetBrains" \
              "$HOME/Library/Application Support/JetBrains" "$HOME/Library/Caches/JetBrains"; do
    [[ -d "$base" ]] && find "$base" -mindepth 1 -maxdepth 1 -type d 2>/dev/null
  done | awk '
    {
      name = $0; sub(/.*\//, "", name)
      if (!match(name, /[0-9][0-9][0-9][0-9]\.[0-9]+$/)) next
      product = substr(name, 1, RSTART - 1)
      if (product !~ /^[A-Za-z]+$/) next
      split(substr(name, RSTART), v, ".")
      key = v[1] * 1000 + v[2]
      paths[NR] = $0; prod[NR] = product; ver[NR] = key
      if (key > newest[product]) newest[product] = key
    }
    END { for (i in paths) if (ver[i] < newest[prod[i]]) print paths[i] }'
}

# Paths of nvm Node versions that are safe to offer for removal. Keeps:
# the active version, the newest of each major, and any version referenced by a
# systemd unit (e.g. a service PATH pointing into ~/.nvm).
_ds_nvm_stale() {
  local root="${NVM_DIR:-$HOME/.nvm}/versions/node"
  [[ -d "$root" ]] || return 0
  local keep=" "
  keep+="$(node -v 2>/dev/null) "
  keep+="$(grep -rhos '\.nvm/versions/node/v[0-9][0-9.]*' /etc/systemd/system "$HOME/.config/systemd/user" 2>/dev/null |
    sed 's|.*/||' | sort -u | tr '\n' ' ')"
  find "$root" -mindepth 1 -maxdepth 1 -type d -name 'v*' 2>/dev/null | awk -v keep="$keep" '
    {
      v = $0; sub(/.*\//, "", v)
      split(substr(v, 2), p, ".")
      key = p[1] * 1000000 + p[2] * 1000 + p[3]
      paths[NR] = $0; vers[NR] = v; major[NR] = p[1]; k[NR] = key
      if (key > newest[p[1]]) newest[p[1]] = key
    }
    END {
      for (i in paths)
        if (k[i] < newest[major[i]] && index(keep, " " vers[i] " ") == 0) print paths[i]
    }'
}

# --- Probes (print reclaimable KB) --------------------------------------------
_ds_probe_docker() {
  command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1 || { echo 0; return; }
  local kb=0 type size
  while IFS=$'\t' read -r type size; do
    case "$type" in
      Images|Containers|"Build Cache") kb=$((kb + $(_ds_parse_size "$size" 1000))) ;;
    esac
  done < <(docker system df --format '{{.Type}}\t{{.Reclaimable}}' 2>/dev/null)
  echo "$kb"
}
_ds_probe_npm()        { _ds_dir_kb "$HOME/.npm"; }
_ds_probe_pnpm()       { command -v pnpm >/dev/null 2>&1 && _ds_dir_kb "$(pnpm store path 2>/dev/null)" || echo 0; }
_ds_probe_yarn()       { _ds_dir_kb "$HOME/Library/Caches/Yarn" "$HOME/.cache/yarn"; }
_ds_probe_nuget()      { _ds_dir_kb "$HOME/.nuget/packages"; }
_ds_probe_brew()       { _ds_dir_kb "$(_ds_brew_cache_dir)"; }
_ds_probe_playwright() { _ds_dir_kb "$HOME/.cache/ms-playwright" "$HOME/Library/Caches/ms-playwright"; }
_ds_probe_gobuild()    { _ds_dir_kb "$(_ds_go_cache_dir)"; }
_ds_probe_pip()        { _ds_dir_kb "$HOME/.cache/pip" "$HOME/Library/Caches/pip"; }
_ds_probe_uv()         { _ds_dir_kb "$(_ds_uv_cache_dir)"; }
_ds_probe_airgap()     { _ds_airgap_rows | _ds_rows_kb; }
_ds_probe_artifacts()  { _ds_artifacts_rows | _ds_rows_kb; }
_ds_probe_ollama()     { _ds_ollama_rows | _ds_rows_kb; }
_ds_probe_huggingface() { _ds_hf_rows | _ds_rows_kb; }
_ds_probe_gradle()     { _ds_dir_kb "$HOME/.gradle/caches"; }
_ds_probe_maven()      { _ds_dir_kb "$HOME/.m2/repository"; }
_ds_probe_xcode()      { _ds_dir_kb "$HOME/Library/Developer/Xcode/DerivedData"; }
_ds_probe_trash()      { _ds_dir_kb "$HOME/.Trash" "$HOME/.local/share/Trash"; }
_ds_probe_pacman() {
  command -v pacman >/dev/null 2>&1 || { echo 0; return; }
  if command -v paccache >/dev/null 2>&1; then
    local out
    out=$( { paccache -d -k 1 2>/dev/null; paccache -d -u -k 0 2>/dev/null; } | awk '
      /disk space saved:/ {
        for (i = 1; i <= NF; i++) {
          if ($i ~ /^[0-9.]+$/ && $(i+1) ~ /^[KMGTkmgt]/) {
            val = $i + 0
            u = toupper(substr($(i+1), 1, 1))
            m = (u == "T") ? 1024^3 : (u == "G") ? 1024^2 : (u == "M") ? 1024 : 1
            total += val * m
          }
        }
      }
      END { printf "%d\n", total }
    ')
    if [[ "${out:-0}" -gt 0 ]]; then
      echo "$out"
      return
    fi
  fi
  _ds_dir_kb /var/cache/pacman/pkg
}
_ds_probe_aur() {
  local kb=0
  [[ -d "$HOME/.cache/yay" ]] && kb=$((kb + $(_ds_dir_kb "$HOME/.cache/yay")))
  [[ -d "$HOME/.cache/paru" ]] && kb=$((kb + $(_ds_dir_kb "$HOME/.cache/paru")))
  echo "$kb"
}
_ds_probe_journal() {
  command -v journalctl >/dev/null 2>&1 || { echo 0; return; }
  local kb
  kb=$(_ds_dir_kb /var/log/journal /run/log/journal)
  # Vacuuming keeps 500M
  echo $(( kb > 512000 ? kb - 512000 : 0 ))
}
_ds_probe_flatpak() {
  command -v flatpak >/dev/null 2>&1 || { echo 0; return; }
  local unused
  unused=$(flatpak uninstall --unused <<< "n" 2>/dev/null | awk '/^[[:space:]]+[0-9]+\./ { print $2 "/" $3 }')
  [[ -z "$unused" ]] && { echo 0; return; }
  flatpak list --columns=size,application,branch 2>/dev/null | awk -v unused="$unused" '
    BEGIN { split(unused, uarr, "\n"); for (i in uarr) if (uarr[i] != "") is_u[uarr[i]] = 1 }
    {
      ref = $2 "/" $3
      if (is_u[ref]) {
        s = $1; gsub(/ /, "", s)
        val = s; sub(/[A-Za-z]+/, "", val); val = val + 0
        u = toupper(substr(s, length(val)+1, 1))
        m = (u == "T") ? 1024^3 : (u == "G") ? 1024^2 : (u == "M") ? 1024 : 1
        total += val * m
      }
    }
    END { printf "%d\n", total }
  '
}
_ds_probe_snaprev() {
  local -a files=()
  local name rev
  while read -r name rev; do
    [[ -n "$name" ]] && files+=("/var/lib/snapd/snaps/${name}_${rev}.snap")
  done < <(_ds_snap_disabled)
  [[ ${#files[@]} -eq 0 ]] && { echo 0; return; }
  _ds_dir_kb "${files[@]}"
}
_ds_probe_snapdata() {
  local -a dirs=()
  local d
  while IFS= read -r d; do [[ -n "$d" ]] && dirs+=("$d"); done < <(_ds_snap_user_stale)
  [[ ${#dirs[@]} -eq 0 ]] && { echo 0; return; }
  _ds_dir_kb "${dirs[@]}"
}
_ds_probe_jetbrains() {
  local -a dirs=()
  local d
  while IFS= read -r d; do [[ -n "$d" ]] && dirs+=("$d"); done < <(_ds_jetbrains_stale)
  [[ ${#dirs[@]} -eq 0 ]] && { echo 0; return; }
  _ds_dir_kb "${dirs[@]}"
}
_ds_probe_nvm() {
  local -a dirs=()
  local d
  while IFS= read -r d; do [[ -n "$d" ]] && dirs+=("$d"); done < <(_ds_nvm_stale)
  [[ ${#dirs[@]} -eq 0 ]] && { echo 0; return; }
  _ds_dir_kb "${dirs[@]}"
}

# --- Sudo hints (printed instead of running when --sudo isn't given) ----------
_ds_hint_pacman() {
  if command -v paccache >/dev/null 2>&1; then
    echo "sudo paccache -rk1 && sudo paccache -ruk0   (or full prune: sudo paccache -rk0)"
  else
    echo "sudo pacman -Sc   (or install pacman-contrib for: sudo paccache -rk1)"
  fi
}
_ds_hint_flatpak() { echo "sudo flatpak uninstall --unused -y"; }
_ds_hint_snaprev() {
  echo "snap list --all | awk '\$NF ~ /disabled/ {print \$1, \$3}' | while read -r n r; do sudo snap remove \"\$n\" --revision=\"\$r\"; done"
}
_ds_hint_journal() { echo "sudo journalctl --vacuum-size=500M"; }

# --- Cleanup actions ----------------------------------------------------------
_ds_step() { printf "%s🧹 %s...%s\n" "$DS_BOLD$DS_BLUE" "$1" "$DS_RESET"; }
_ds_done() { printf "%s✔ %s%s\n\n" "$DS_GREEN" "$1" "$DS_RESET"; }

_ds_clean_docker() {
  _ds_step "Cleaning Docker build cache, stopped containers and unused images"
  docker builder prune -f
  docker container prune -f
  docker image prune -a -f
  _ds_done "Docker cleaned."
}

_ds_clean_npm() {
  _ds_step "Cleaning npm cache"
  npm cache clean --force 2>/dev/null || rm -rf "$HOME/.npm/_cacache"
  _ds_done "npm cache cleaned."
}

_ds_clean_pnpm() {
  _ds_step "Pruning pnpm store"
  pnpm store prune 2>/dev/null || true
  _ds_done "pnpm store pruned."
}

_ds_clean_yarn() {
  _ds_step "Cleaning Yarn cache"
  yarn cache clean --all 2>/dev/null || rm -rf "$HOME/Library/Caches/Yarn" "$HOME/.cache/yarn"
  _ds_done "Yarn cache cleaned."
}

_ds_clean_nuget() {
  _ds_step "Clearing .NET NuGet caches"
  if command -v dotnet >/dev/null 2>&1; then
    dotnet nuget locals all --clear
  else
    rm -rf "$HOME/.nuget/packages"
  fi
  _ds_done "NuGet cache cleared."
}

_ds_clean_brew() {
  _ds_step "Cleaning Homebrew downloads and cache"
  command -v brew >/dev/null 2>&1 && { brew cleanup --prune=all -s 2>/dev/null || true; }
  _ds_empty_dir "$(_ds_brew_cache_dir)"
  _ds_done "Homebrew cleaned."
}

_ds_clean_playwright() {
  _ds_step "Removing Playwright browsers"
  _ds_empty_dir "$HOME/.cache/ms-playwright"
  _ds_empty_dir "$HOME/Library/Caches/ms-playwright"
  _ds_done "Playwright browsers removed (run 'npx playwright install' to restore)."
}

_ds_clean_gobuild() {
  _ds_step "Cleaning Go build cache"
  if command -v go >/dev/null 2>&1; then
    go clean -cache
  else
    _ds_empty_dir "$(_ds_go_cache_dir)"
  fi
  _ds_done "Go build cache cleaned."
}

_ds_clean_pip() {
  _ds_step "Cleaning pip cache"
  _ds_empty_dir "$HOME/.cache/pip"
  _ds_empty_dir "$HOME/Library/Caches/pip"
  _ds_done "pip cache cleaned."
}

# "pid cmdline" of processes holding the uv cache: uv/uvx themselves and tools
# that run from inside the cache (a long-lived `uvx` server such as chroma-mcp)
_ds_uv_users() {
  local dir
  dir=$(_ds_uv_cache_dir)
  { pgrep -a -x uv; pgrep -a -f "^$dir/"; } 2>/dev/null | sort -u
}

_ds_claude_mem_start() {
  if claude-mem start >/dev/null 2>&1; then
    printf "   claude-mem started again.\n"
  else
    printf "   %s⚠ claude-mem did not start: run %sclaude-mem start%s\n" "$DS_YELLOW" "$DS_BOLD" "$DS_RESET"
  fi
}

_ds_clean_uv() {
  _ds_step "Cleaning uv cache"
  # uv cache clean waits for every user to exit, and --force would delete the
  # environment a running uvx tool executes from, so skip while it is in use
  local users line i restart_cm=0
  users=$(_ds_uv_users)
  # stop_claude_mem is _diskspace_clean's local (--stop-claude-mem); bash and
  # zsh both scope locals dynamically, so it is visible here
  if [[ "$users" == *chroma-mcp* && "${stop_claude_mem:-0}" -eq 1 ]] && command -v claude-mem >/dev/null 2>&1; then
    printf "   Stopping claude-mem (memory search pauses in every session until it starts again)\n"
    claude-mem stop >/dev/null 2>&1
    restart_cm=1
    # chroma-mcp runs under the claude-mem worker and exits shortly after it
    for i in 1 2 3 4 5 6 7 8 9 10; do
      users=$(_ds_uv_users)
      [[ "$users" == *chroma-mcp* ]] || break
      sleep 1
    done
  fi
  if [[ -n "$users" ]]; then
    printf "   %s⚠ Skipped: the uv cache is in use by:%s\n" "$DS_YELLOW" "$DS_RESET"
    while IFS= read -r line; do
      printf "     %s%s%s\n" "$DS_DIM" "$(printf "%s" "$line" | cut -c1-110)" "$DS_RESET"
    done <<< "$users"
    if [[ $restart_cm -eq 1 && "$users" == *chroma-mcp* ]]; then
      printf "   chroma-mcp kept running after claude-mem stopped. Stop it and re-run.\n"
    elif [[ "$users" == *chroma-mcp* ]] && command -v claude-mem >/dev/null 2>&1; then
      printf "   chroma-mcp is claude-mem's search server: re-run with %s--stop-claude-mem%s to stop\n" "$DS_BOLD" "$DS_RESET"
      printf "   claude-mem for the clean and start it again after. Any other process listed must exit too.\n"
    else
      printf "   Stop them and re-run.\n"
    fi
    [[ $restart_cm -eq 1 ]] && _ds_claude_mem_start
    echo ""
    return 0
  fi
  if command -v uv >/dev/null 2>&1; then
    uv cache clean
  else
    _ds_empty_dir "$(_ds_uv_cache_dir)"
  fi
  [[ $restart_cm -eq 1 ]] && _ds_claude_mem_start
  _ds_done "uv cache cleaned."
}

_ds_clean_airgap() {
  _ds_step "Removing chosen PRIIS airgap build output"
  local picked p
  picked=$(_ds_airgap_rows | _ds_pick "Airgap builds")
  while IFS= read -r p; do
    [[ -n "$p" && "$p" == "$HOME/.cache/priis-airgap"* ]] || continue
    printf "   %s- %s%s\n" "$DS_DIM" "$p" "$DS_RESET"
    rm -rf "$p" "$p.sha256"
  done <<< "$picked"
  _ds_done "Airgap build output removed."
}

_ds_clean_artifacts() {
  _ds_step "Removing chosen model files and build output from agent artifacts"
  local root picked p
  root=$(_ds_artifacts_dir)
  picked=$(_ds_artifacts_rows | _ds_pick "Agent artifacts")
  while IFS= read -r p; do
    [[ -n "$p" && "$p" == "$root"/*/* ]] || continue
    printf "   %s- %s%s\n" "$DS_DIM" "${p#"$root"/}" "$DS_RESET"
    rm -rf "$p"
  done <<< "$picked"
  _ds_done "Agent artifact files removed (notes beside them kept)."
}

_ds_clean_ollama() {
  _ds_step "Removing chosen Ollama models"
  local picked m
  picked=$(_ds_ollama_rows | _ds_pick "Ollama models")
  while IFS= read -r m; do
    [[ -n "$m" ]] || continue
    printf "   %s- %s%s\n" "$DS_DIM" "$m" "$DS_RESET"
    ollama rm "$m" >/dev/null
  done <<< "$picked"
  _ds_done "Ollama models removed (ollama pull restores them)."
}

_ds_clean_huggingface() {
  _ds_step "Removing chosen Hugging Face hub models"
  local hub picked p
  hub=$(_ds_hf_hub_dir)
  picked=$(_ds_hf_rows | _ds_pick "Hugging Face models")
  while IFS= read -r p; do
    [[ -n "$p" && "$p" == "$hub"/* ]] || continue
    printf "   %s- %s%s\n" "$DS_DIM" "${p##*/}" "$DS_RESET"
    rm -rf "$p"
  done <<< "$picked"
  _ds_done "Hugging Face models removed (re-downloaded on next use)."
}

_ds_clean_gradle() {
  _ds_step "Cleaning Gradle caches"
  _ds_empty_dir "$HOME/.gradle/caches"
  _ds_done "Gradle caches cleaned."
}

_ds_clean_maven() {
  _ds_step "Cleaning Maven repository"
  _ds_empty_dir "$HOME/.m2/repository"
  _ds_done "Maven repository cleaned (dependencies re-download on next build)."
}

_ds_clean_xcode() {
  _ds_step "Removing Xcode DerivedData"
  _ds_empty_dir "$HOME/Library/Developer/Xcode/DerivedData"
  _ds_done "Xcode DerivedData removed."
}

_ds_clean_trash() {
  _ds_step "Emptying Trash"
  _ds_empty_dir "$HOME/.Trash"
  _ds_empty_dir "$HOME/.local/share/Trash"
  _ds_done "Trash emptied."
}

_ds_clean_pacman() {
  _ds_step "Pruning pacman package cache"
  if command -v paccache >/dev/null 2>&1; then
    local saved_k1
    saved_k1=$( { paccache -d -k 1 2>/dev/null; paccache -d -u -k 0 2>/dev/null; } | awk '/disk space saved:/ { for (i=1;i<=NF;i++) if ($i ~ /^[0-9.]+$/ && $(i+1) ~ /^[KMGTkmgt]/) s+=$i; } END { print s+0 }')
    if [[ "${saved_k1:-0}" -gt 0 ]]; then
      sudo paccache -rk1 && sudo paccache -ruk0
    else
      sudo paccache -rk0
    fi
  else
    sudo pacman -Sc --noconfirm
  fi
  _ds_done "pacman cache pruned."
}

_ds_clean_aur() {
  _ds_step "Cleaning AUR helper cache (yay/paru)"
  if command -v yay >/dev/null 2>&1; then
    yay -Sc --noconfirm 2>/dev/null || true
  fi
  if command -v paru >/dev/null 2>&1; then
    paru -Sc --noconfirm 2>/dev/null || true
  fi
  # Clean unneeded build directories and sources
  local d
  for d in "$HOME/.cache/yay" "$HOME/.cache/paru"; do
    if [[ -d "$d" ]]; then
      find "$d" -mindepth 2 -maxdepth 2 -type d \( -name src -o -name pkg \) -exec rm -rf {} + 2>/dev/null || true
    fi
  done
  _ds_done "AUR cache cleaned."
}

_ds_clean_flatpak() {
  _ds_step "Uninstalling unused Flatpak runtimes"
  sudo flatpak uninstall --unused -y 2>/dev/null || flatpak uninstall --unused -y
  _ds_done "Unused Flatpak runtimes removed."
}

_ds_clean_snaprev() {
  _ds_step "Removing disabled snap revisions"
  local name rev
  while read -r name rev; do
    [[ -n "$name" ]] && sudo snap remove "$name" --revision="$rev"
  done < <(_ds_snap_disabled)
  _ds_done "Disabled snap revisions removed."
}

_ds_clean_snapdata() {
  _ds_step "Removing obsolete user snap data"
  local d app active
  while IFS= read -r d; do
    [[ -n "$d" ]] || continue
    printf "   %s- %s%s\n" "$DS_DIM" "$d" "$DS_RESET"
    rm -rf "$d"
    # Repoint a `current` symlink that now dangles at the active revision
    app="${d%/*}"
    if [[ -L "$app/current" && ! -e "$app/current" ]]; then
      active=$(_ds_snap_active_rev "${app##*/}")
      [[ -n "$active" && -d "$app/$active" ]] && ln -sfn "$active" "$app/current"
    fi
  done < <(_ds_snap_user_stale)
  _ds_done "Obsolete user snap data removed."
}

_ds_clean_journal() {
  _ds_step "Vacuuming systemd journal to 500M"
  sudo journalctl --vacuum-size=500M
  _ds_done "Journal vacuumed."
}

_ds_clean_jetbrains() {
  _ds_step "Removing old JetBrains IDE version directories"
  local d
  while IFS= read -r d; do
    [[ -n "$d" ]] || continue
    printf "   %s- %s%s\n" "$DS_DIM" "$d" "$DS_RESET"
    rm -rf "$d"
  done < <(_ds_jetbrains_stale)
  _ds_done "Old JetBrains versions removed."
}

_ds_clean_nvm() {
  _ds_step "Removing old nvm Node.js versions"
  local d v
  while IFS= read -r d; do
    [[ -n "$d" ]] || continue
    v="${d##*/}"
    printf "   %s- %s%s\n" "$DS_DIM" "$v" "$DS_RESET"
    if typeset -f nvm >/dev/null 2>&1; then
      nvm uninstall "$v" >/dev/null
    else
      rm -rf "$d"
    fi
  done < <(_ds_nvm_stale)
  _ds_done "Old Node.js versions removed."
}

# ------------------------------------------------------------------------------
# Subcommand: clean — Interactive & Modular Disk Cleanup Engine
# ------------------------------------------------------------------------------
_diskspace_clean() {
  _ds_setup_colors

  local mode="interactive"
  local dry_run=0 use_sudo=0 assume_yes=0 stop_claude_mem=0

  while [[ $# -gt 0 ]]; do
    case "$1" in
      --dry-run) dry_run=1 ;;
      --all)     mode="all" ;;
      --docker)  mode="docker" ;;
      --pkg)     mode="pkg" ;;
      --sudo)    use_sudo=1 ;;
      --yes|-y)  assume_yes=1 ;;
      --stop-claude-mem) stop_claude_mem=1 ;;
      --help|-h)
        printf "%sUsage: diskspace clean [options]%s\n\n" "$DS_BOLD" "$DS_RESET"
        echo "Options:"
        echo "  (none)      Interactive multi-selection menu (fzf if available, else menu)"
        echo "  --dry-run   Preview all reclaimable space without deleting anything"
        echo "  --all       Clean all regenerable caches with a single confirmation prompt"
        echo "  --docker    Clean Docker unused images, stopped containers & build cache only"
        echo "  --pkg       Clean npm, pnpm, yarn, NuGet, uv, and AUR (yay/paru) package caches"
        echo "  --sudo      Also run 🔒 items (asks for your password once, up front)"
        echo "  --yes, -y   Skip the --all confirmation prompt"
        echo "  --stop-claude-mem"
        echo "              When claude-mem's chroma-mcp holds the uv cache, stop claude-mem"
        echo "              for the clean and start it again after"
        echo ""
        echo "Markers:"
        echo "  🔒  needs sudo — without --sudo its command is printed instead of run"
        echo "  ⚠️   holds state (settings/packages) — only offered in the interactive menu"
        echo ""
        echo "Items smaller than DS_MIN_KB (default 10240 KB) are hidden."
        return 0
        ;;
      *)
        echo "Unknown option: $1 (run 'diskspace clean --help' for options)" >&2
        return 1
        ;;
    esac
    shift
  done

  printf "%s%sScanning reclaimable caches and disk hogs...%s\n" "$DS_DIM" "$DS_CYAN" "$DS_RESET"

  # Probe every applicable category → "kb::id::kind::priv::label" (kb first for sorting)
  local cur_os id kind priv os label kb
  cur_os=$(_ds_os)
  local -a probed=()
  while IFS='|' read -r id kind priv os label; do
    [[ -n "$id" ]] || continue
    [[ "$os" == "any" || "$os" == "$cur_os" ]] || continue
    kb=$("_ds_probe_$id" </dev/null)
    [[ "${kb:-0}" -ge "$DS_MIN_KB" ]] || continue
    probed+=("$kb::$id::$kind::$priv::$label")
  done <<< "$_DS_CATEGORIES"

  local -a items=()
  local line
  while IFS= read -r line; do
    [[ -n "$line" ]] && items+=("$line")
  done < <(printf "%s\n" "${probed[@]}" | sort -t: -k1,1rn)

  # Split an item into _it_kb/_it_id/_it_kind/_it_priv/_it_label
  local _it_kb _it_id _it_kind _it_priv _it_label
  _ds_parse_item() {
    local r="$1"
    _it_kb="${r%%::*}";   r="${r#*::}"
    _it_id="${r%%::*}";   r="${r#*::}"
    _it_kind="${r%%::*}"; r="${r#*::}"
    _it_priv="${r%%::*}"; _it_label="${r#*::}"
  }

  # Display line: size, label and markers
  _ds_item_line() {
    _ds_parse_item "$1"
    local marks=""
    [[ "$_it_priv" == "sudo" ]] && marks+=" 🔒"
    [[ "$_it_kind" == "state" ]] && marks+=" ⚠️"
    printf "%8s  %s%s" "$(_ds_fmt_kb "$_it_kb")" "$_it_label" "$marks"
  }

  local entry
  if [[ "$dry_run" -eq 1 ]]; then
    printf "\n%s%s=== Dry-Run: Reclaimable Space Summary ===%s\n\n" "$DS_BOLD" "$DS_CYAN" "$DS_RESET"
    if [[ ${#items[@]} -eq 0 ]]; then
      echo "Nothing reclaimable found."
    else
      local kb_user=0 kb_sudo=0 kb_state=0
      for entry in "${items[@]}"; do
        printf "  %s\n" "$(_ds_item_line "$entry")"
        _ds_parse_item "$entry"
        if [[ "$_it_kind" == "state" ]]; then
          kb_state=$((kb_state + _it_kb))
        elif [[ "$_it_priv" == "sudo" ]]; then
          kb_sudo=$((kb_sudo + _it_kb))
        else
          kb_user=$((kb_user + _it_kb))
        fi
      done
      printf "  %s\n" "--------------------------------------------------------"
      # Padded columns stay ASCII-only: bash pads by bytes, zsh by characters
      printf "  %8s  %-20s %s\n" "$(_ds_fmt_kb $kb_user)" "Regenerable caches" "→ diskspace clean --all"
      [[ $kb_sudo -gt 0 ]]  && printf "  %8s  %-20s %s\n" "$(_ds_fmt_kb $kb_sudo)" "Needs sudo" "→ diskspace clean --all --sudo  🔒"
      [[ $kb_state -gt 0 ]] && printf "  %8s  %-20s %s\n" "$(_ds_fmt_kb $kb_state)" "Holds state" "→ diskspace clean (interactive)  ⚠️"
      printf "  %s%8s  %s%s\n" "$DS_BOLD" "$(_ds_fmt_kb $((kb_user + kb_sudo + kb_state)))" "Total reclaimable" "$DS_RESET"
    fi
    printf "\n%sNo files were deleted.%s To clean, run: %sdiskspace clean%s\n\n" \
      "$DS_DIM" "$DS_RESET" "$DS_BOLD" "$DS_RESET"
    return 0
  fi

  # Selected entries to clean, filled by the chosen mode below
  local -a selected=()

  case "$mode" in
    docker)
      if ! command -v docker >/dev/null 2>&1 || ! docker info >/dev/null 2>&1; then
        echo "Docker is not currently running." >&2
        return 1
      fi
      selected=("0::docker::regen::user::Docker")
      ;;
    pkg)
      for entry in "${items[@]}"; do
        _ds_parse_item "$entry"
        [[ "$_it_id" =~ ^(npm|pnpm|yarn|nuget|uv|aur)$ ]] && selected+=("$entry")
      done
      ;;
    all)
      local kb_total=0
      for entry in "${items[@]}"; do
        _ds_parse_item "$entry"
        [[ "$_it_kind" == "regen" ]] || continue
        [[ "$_it_priv" == "user" || $use_sudo -eq 1 ]] || continue
        selected+=("$entry")
        kb_total=$((kb_total + _it_kb))
      done
      if [[ ${#selected[@]} -gt 0 && $assume_yes -eq 0 ]]; then
        printf "\n%sThe following will be cleaned (~%s):%s\n" "$DS_BOLD" "$(_ds_fmt_kb $kb_total)" "$DS_RESET"
        for entry in "${selected[@]}"; do printf "  %s\n" "$(_ds_item_line "$entry")"; done
        printf "\n%sProceed?%s (y/N): " "$DS_BOLD$DS_YELLOW" "$DS_RESET"
        local confirm
        read -r confirm
        if [[ ! "$confirm" =~ ^[Yy]$ ]]; then
          echo "Cleanup aborted."
          return 0
        fi
      fi
      ;;
    interactive)
      if [[ ${#items[@]} -eq 0 ]]; then
        echo "Nothing reclaimable found."
        return 0
      fi
      if command -v fzf >/dev/null 2>&1 && [[ -t 0 && -t 1 ]]; then
        local picked idx
        picked=$(idx=1; for entry in "${items[@]}"; do
            printf "%s::%s\n" "$idx" "$(_ds_item_line "$entry")"; idx=$((idx + 1))
          done | fzf -m \
          --header="TAB/SPACE to select, ENTER to clean, ESC to cancel   🔒 needs --sudo   ⚠️  holds state" \
          --prompt="Clean > " \
          --delimiter="::" \
          --with-nth=2 \
          --bind="space:toggle" \
          --height=50% \
          --reverse)
        while IFS= read -r line; do
          [[ -n "$line" ]] || continue
          idx="${line%%::*}"
          # Portable 1-based lookup (bash arrays are 0-based, zsh 1-based)
          local n=1
          for entry in "${items[@]}"; do
            [[ $n -eq $idx ]] && selected+=("$entry")
            n=$((n + 1))
          done
        done <<< "$picked"
      else
        # Fallback numbered menu when fzf is missing or not interactive
        printf "\n%s%s=== Select Items to Clean ===%s\n\n" "$DS_BOLD" "$DS_CYAN" "$DS_RESET"
        local idx=1
        for entry in "${items[@]}"; do
          printf "  [%2d] %s\n" "$idx" "$(_ds_item_line "$entry")"
          idx=$((idx + 1))
        done
        printf "  [ a] All regenerable caches (excludes ⚠️ )\n"
        printf "  [ q] Cancel\n\n"
        printf "Enter choices separated by spaces (e.g. 1 2 3 or a): "
        local choices choice curr
        read -r choices

        # Split on spaces/commas via tr so it works identically in bash and zsh
        while IFS= read -r choice; do
          [[ "$choice" == "q" ]] && { selected=(); break; }
          curr=1
          for entry in "${items[@]}"; do
            _ds_parse_item "$entry"
            if [[ ( "$choice" == "a" && "$_it_kind" == "regen" ) || "$choice" == "$curr" ]]; then
              selected+=("$entry")
            fi
            curr=$((curr + 1))
          done
        done < <(printf "%s\n" "$choices" | tr -s ' ,' '\n\n')
      fi
      ;;
  esac

  if [[ ${#selected[@]} -eq 0 ]]; then
    echo "Nothing selected — cleanup cancelled."
    unset -f _ds_parse_item _ds_item_line
    return 0
  fi

  # Validate sudo once, up front, so no password prompt appears mid-run
  if [[ $use_sudo -eq 1 ]]; then
    for entry in "${selected[@]}"; do
      _ds_parse_item "$entry"
      if [[ "$_it_priv" == "sudo" ]]; then
        sudo -v || { echo "sudo authentication failed; 🔒 items will be skipped." >&2; use_sudo=0; }
        break
      fi
    done
  fi

  local used_before
  used_before=$(_ds_used_kb)

  echo ""
  # De-duplicate (e.g. "1 1" or "a 2") while preserving order
  local done_ids=" " hints=""
  for entry in "${selected[@]}"; do
    _ds_parse_item "$entry"
    [[ "$done_ids" == *" $_it_id "* ]] && continue
    done_ids+="$_it_id "
    if [[ "$_it_priv" == "sudo" && $use_sudo -ne 1 ]]; then
      hints+="   • $_it_label: $("_ds_hint_$_it_id")"$'\n'
      continue
    fi
    "_ds_clean_$_it_id"
  done

  if [[ -n "$hints" ]]; then
    printf "%s🔒 Skipped (needs sudo). Re-run with --sudo, or run manually:%s\n%s\n" \
      "$DS_BOLD$DS_YELLOW" "$DS_RESET" "$hints"
  fi

  local freed=$(( used_before - $(_ds_used_kb) ))
  [[ $freed -lt 0 ]] && freed=0
  printf "%sCleaning completed — freed %s.%s\n\n" "$DS_BOLD$DS_GREEN" "$(_ds_fmt_kb $freed)" "$DS_RESET"

  unset -f _ds_parse_item _ds_item_line
  _diskspace_status
}

# ------------------------------------------------------------------------------
# Main Dispatcher
# ------------------------------------------------------------------------------
diskspace() {
  # Claude Code's `!` shell snapshot drops single-underscore functions; reload the helpers if missing
  type _diskspace_status >/dev/null 2>&1 || source "$HOME/.terminal/utils/diskspace.bash"
  local cmd="${1:-status}"
  case "$cmd" in
    status)
      _diskspace_status
      ;;
    top|analyze)
      shift
      _diskspace_top "$@"
      ;;
    large)
      shift
      _diskspace_large "$@"
      ;;
    clean|cleanup)
      shift
      _diskspace_clean "$@"
      ;;
    limits)
      _diskspace_limits
      ;;
    help|--help|-h)
      if [[ "${2:-}" == "storage" ]]; then
        _ds_help_storage
        return 0
      fi
      _ds_setup_colors
      printf "%s%sdiskspace%s — Intelligent Disk Space Inspector & Cleaner\n\n" "$DS_BOLD" "$DS_CYAN" "$DS_RESET"
      printf "%sUsage:%s\n" "$DS_BOLD" "$DS_RESET"
      echo "  diskspace                     Show disk usage, capacity bars, and storage layout warnings"
      echo "  diskspace status              Explicit status overview (same as bare diskspace)"
      echo "  diskspace top [path] [n]      Pick from the top [n] largest folders and files in [path] to delete (default: \$HOME, 10)"
      echo "  diskspace top --dirs          Same, folders only (see diskspace top --help)"
      echo "  diskspace large [path] [size] Pick from the largest files exceeding [size] to delete (default: \$HOME, 500M)"
      echo "  diskspace limits              Check that journal/pacman/snap/Docker caches are capped"
      echo "  diskspace clean               Interactive multi-select cleanup menu"
      echo "  diskspace clean --dry-run     Size-sorted list of reclaimable space with totals"
      echo "  diskspace clean --all         Clean all regenerable caches (add --sudo, --yes as needed)"
      echo "  diskspace clean --docker      Clean Docker images, stopped containers and build cache only"
      echo "  diskspace clean --pkg         Clean npm, pnpm, yarn, NuGet, uv, and AUR (yay/paru) package caches"
      echo "  diskspace clean --help        All clean options and markers"
      echo "  diskspace help storage        How to move Docker/Ollama data to another disk"
      echo "  diskspace help                Show this help message"
      ;;
    *)
      # If first argument is a directory or path, redirect to top
      if [[ -d "$cmd" ]]; then
        _diskspace_top "$@"
      else
        echo "Unknown subcommand: $cmd" >&2
        echo "Run 'diskspace help' for available options." >&2
        return 1
      fi
      ;;
  esac
}
