#!/usr/bin/env python3
"""Resolve a Claude Code session id to the address SendMessage takes.

Reads the live-session files Claude Code keeps at ~/.claude/sessions/<pid>.json
(override with $CLAUDE_SESSIONS_DIR) and prints the matching session's name,
tmux pane, status and cwd.

Usage: resolve_session.py <session-id | prefix of 8+ characters>

The first stdout line is `result: <live | ambiguous | too-short | ended | not-found>`,
so the outcome is readable when the caller cannot see the exit code.

Exit codes:
  0  live: one live session matches
  2  ambiguous: the prefix matches several sessions (all are listed); too-short: under
     8 characters; or no argument (usage on stderr)
  3  ended: the session's file exists but its process is gone
  4  not-found: no session file matches (the session ended, or never ran on this machine)
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path

MIN_PREFIX = 8


def sessions_dir() -> Path:
    override = os.environ.get("CLAUDE_SESSIONS_DIR")
    return Path(override) if override else Path.home() / ".claude" / "sessions"


def load_sessions(folder: Path) -> list[dict]:
    sessions = []
    if not folder.is_dir():
        return sessions
    for path in sorted(folder.glob("*.json")):
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if isinstance(data, dict) and isinstance(data.get("sessionId"), str):
            sessions.append(data)
    return sessions


def pid_alive(pid: object) -> bool:
    if not isinstance(pid, int) or pid <= 0:
        return False
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def describe(session: dict) -> str:
    return "\n".join(
        [
            f"sessionId: {session.get('sessionId')}",
            f"name: {session.get('name') or '(none)'}",
            f"tmux: {session.get('tmux') or '(none)'}",
            f"status: {session.get('status') or '(unknown)'}",
            f"cwd: {session.get('cwd') or '(unknown)'}",
            f"pid: {session.get('pid')}",
        ]
    )


def main(argv: list[str]) -> int:
    if len(argv) != 1 or not argv[0].strip():
        print(__doc__.strip(), file=sys.stderr)
        return 2
    wanted = argv[0].strip().lower()
    if len(wanted) < MIN_PREFIX:
        print("result: too-short")
        print(f"give the full session id or at least {MIN_PREFIX} characters of it")
        return 2

    sessions = load_sessions(sessions_dir())
    exact = [s for s in sessions if s["sessionId"].lower() == wanted]
    matches = exact or [s for s in sessions if s["sessionId"].lower().startswith(wanted)]

    if not matches:
        print("result: not-found")
        print(f"no live-session file for {wanted} in {sessions_dir()}")
        return 4
    if len(matches) > 1:
        print("result: ambiguous")
        print(f"{len(matches)} sessions start with {wanted}:")
        for session in matches:
            print(f"- {session['sessionId']}  name: {session.get('name') or '(none)'}")
        return 2

    session = matches[0]
    if not pid_alive(session.get("pid")):
        print("result: ended")
        print(describe(session))
        return 3
    print("result: live")
    print(describe(session))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
