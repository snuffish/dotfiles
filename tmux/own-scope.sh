#!/usr/bin/env bash
# Moves the tmux server into its own systemd user scope (app.slice/tmux-server-<pid>.scope, next to tmux's own
# tmux-spawn-*.scope panes). Otherwise the server lives in whatever started it: an SSH login's session-N.scope,
# which logind kills on logout (KillUserProcesses=yes), or a Ghostty window's app-ghostty-surface-*.scope.
# tmux.conf runs this at server start with the server pid. Does nothing without systemd or once moved.
pid=$1
[[ -n $pid && -r /proc/$pid/cgroup ]] || exit 0
command -v busctl >/dev/null || exit 0
grep -q '/tmux-server-' "/proc/$pid/cgroup" && exit 0
if ! err=$(busctl --user call org.freedesktop.systemd1 /org/freedesktop/systemd1 org.freedesktop.systemd1.Manager \
  StartTransientUnit 'ssa(sv)a(sa(sv))' "tmux-server-$pid.scope" fail \
  3 PIDs au 1 "$pid" Slice s app.slice Description s "tmux server $pid" 0 2>&1 >/dev/null); then
  logger -t tmux-own-scope "could not move tmux server $pid: $err"
fi
exit 0
