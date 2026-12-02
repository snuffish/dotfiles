#!/usr/bin/env bash
# Block until the user presses "Send to Claude" in the companion's footer bar.
# Usage: wait-for-submit.sh <state_dir> [--timeout-minutes N]
#
# The server appends one JSON line per send to <state_dir>/submitted. This
# script renames that file away (so each send wakes exactly one wait), prints
# its lines and exits. Run it in the background (Claude Code:
# run_in_background: true); its exit is the agent's wake-up.
#
# Exit codes: 0 submitted (stdout: the JSON lines)
#             2 server stopped (stdout: {"type":"server-stopped"})
#             3 timed out      (stdout: {"type":"timeout"})
#             1 usage error

STATE_DIR="$1"
TIMEOUT_MINUTES=240

if [[ -z "$STATE_DIR" || ! -d "$STATE_DIR" ]]; then
  echo '{"error": "Usage: wait-for-submit.sh <state_dir> [--timeout-minutes N]"}'
  exit 1
fi
shift
while [[ $# -gt 0 ]]; do
  case "$1" in
    --timeout-minutes)
      [[ "$2" =~ ^[0-9]+$ && "$2" -gt 0 ]] || { echo '{"error": "--timeout-minutes needs a positive integer"}'; exit 1; }
      TIMEOUT_MINUTES="$2"
      shift 2
      ;;
    *)
      echo "{\"error\": \"Unknown argument: $1\"}"
      exit 1
      ;;
  esac
done

SUBMITTED="${STATE_DIR}/submitted"
STOPPED="${STATE_DIR}/server-stopped"
deadline=$(( $(date +%s) + TIMEOUT_MINUTES * 60 ))

while :; do
  if [[ -s "$SUBMITTED" ]]; then
    consumed="${STATE_DIR}/submitted-$(date +%s)-$$.jsonl"
    # rename is atomic: a send that lands after it starts a new file for the next wait.
    if mv "$SUBMITTED" "$consumed" 2>/dev/null; then
      cat "$consumed"
      exit 0
    fi
  fi
  # stop-server.sh deletes a /tmp session dir outright, so a vanished dir counts as stopped.
  if [[ -e "$STOPPED" || ! -d "$STATE_DIR" ]]; then
    echo '{"type":"server-stopped"}'
    exit 2
  fi
  if (( $(date +%s) >= deadline )); then
    echo '{"type":"timeout"}'
    exit 3
  fi
  sleep 1
done
