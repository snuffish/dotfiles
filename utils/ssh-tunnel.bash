#!/bin/bash
# ssh-tunnel: generic SOCKS (-D) SSH tunnel helpers, keyed by local port + target.
# Used by ivo-proxy.bash and gr-tunnel. bash 3.2 and zsh safe.
#
#   ssh-tunnel-pid    <port> <target>
#   ssh-tunnel-start  <port> <target> [key]
#   ssh-tunnel-stop   <port> <target>
#   ssh-tunnel-status <port> <target>
#   ssh-tunnel-toggle <port> <target> [key]

_sst_check() {
  if [ -z "$1" ] || [ -z "$2" ]; then
    echo "ssh-tunnel: port and target are required (target empty? check .env.bash)" >&2
    return 1
  fi
}

ssh-tunnel-pid() {
  _sst_check "$1" "$2" || return 1
  command pgrep -f "ssh.*-D.*$1.*$2" 2>/dev/null ||
    command lsof -nP -iTCP:"$1" -sTCP:LISTEN 2>/dev/null | command awk 'NR>1 {print $2}' | command head -n1
}

ssh-tunnel-start() {
  local port=$1 target=$2 key=${3:-} pid rc waited=0
  _sst_check "$port" "$target" || return 1
  pid=$(ssh-tunnel-pid "$port" "$target")
  if [ -n "$pid" ]; then
    echo "SSH tunnel is already running (PID: $pid, port $port)."
    return 0
  fi

  echo "Starting SSH tunnel to $target on port $port..."
  if [ -n "$key" ]; then
    command ssh -f -N -D "$port" -i "$key" \
      -o ExitOnForwardFailure=yes -o ServerAliveInterval=60 -o ServerAliveCountMax=3 \
      "$target"
  else
    command ssh -f -N -D "$port" \
      -o ExitOnForwardFailure=yes -o ServerAliveInterval=60 -o ServerAliveCountMax=3 \
      "$target"
  fi
  rc=$?
  if [ $rc -ne 0 ]; then
    echo "Error: Failed to start SSH tunnel (exit code $rc)." >&2
    return $rc
  fi

  while [ $waited -lt 6 ]; do
    pid=$(ssh-tunnel-pid "$port" "$target")
    if [ -n "$pid" ]; then
      echo "SSH tunnel connected (PID: $pid)."
      return 0
    fi
    sleep 0.5
    waited=$((waited + 1))
  done
  echo "Warning: SSH tunnel started, but port $port is not yet listening." >&2
}

ssh-tunnel-stop() {
  local pid
  pid=$(ssh-tunnel-pid "$1" "$2") || return 1
  if [ -n "$pid" ]; then
    echo "Stopping SSH tunnel (PID: $pid)..."
    kill "$pid" 2>/dev/null || true
    echo "SSH tunnel stopped."
  else
    echo "SSH tunnel is not running."
  fi
}

ssh-tunnel-status() {
  local pid
  pid=$(ssh-tunnel-pid "$1" "$2") || return 1
  if [ -n "$pid" ]; then
    echo "SSH Tunnel:  RUNNING (PID: $pid, port $1 -> $2)"
  else
    echo "SSH Tunnel:  STOPPED"
  fi
}

ssh-tunnel-toggle() {
  _sst_check "$1" "$2" || return 1
  if [ -n "$(ssh-tunnel-pid "$1" "$2")" ]; then
    ssh-tunnel-stop "$1" "$2"
  else
    ssh-tunnel-start "$@"
  fi
}

# gr-tunnel <01|02> [toggle|on|off|status]: SOCKS tunnel to $GR_DOCKER01_SSH / $GR_DOCKER02_SSH.
# Own ports, never ivo-proxy's 9090: stopping that tunnel while the Wi-Fi SOCKS proxy is on cuts web traffic.
# Targets resolve at call time (.env loads after utils).
gr-tunnel() {
  local host=${1:-} verb=${2:-toggle} port target
  case "$host" in
    01 | docker01) port=9092 target=$GR_DOCKER01_SSH ;;
    02 | docker02) port=9091 target=$GR_DOCKER02_SSH ;;
    *)
      echo "Usage: gr-tunnel <01|02> [toggle|on|off|status]" >&2
      return 1
      ;;
  esac
  case "$verb" in
    on | start) ssh-tunnel-start "$port" "$target" "$HOME/.ssh/gr_rsa" ;;
    off | stop) ssh-tunnel-stop "$port" "$target" ;;
    toggle) ssh-tunnel-toggle "$port" "$target" "$HOME/.ssh/gr_rsa" ;;
    status) ssh-tunnel-status "$port" "$target" ;;
    *)
      echo "Usage: gr-tunnel <01|02> [toggle|on|off|status]" >&2
      return 1
      ;;
  esac
}
