#!/usr/bin/env python3
"""SessionStart hook: warns when the registry's skills or Modules have drifted from the code.

Runs skills/skill-drift/scripts/check_skill_drift.py and, when it reports FAIL or STALE claims, shows the developer
a one-line warning and gives Claude the failing claims plus a pointer to the skill-drift skill. WARN and SKIP rows
stay quiet: they depend on the machine or on wording, not on drift.

The result is cached in the git dir (skill-drift-cache.json) per HEAD, working-tree status and diff, checker/claims
content, and target project HEADs and status (e.g. GR.PRIIS). Those change between most sessions and the checker takes
~9 s, so the hook never waits for it: it reports the last cached result at once and starts a detached `--refresh` run
that rewrites the cache for the next session (stale-while-revalidate). The key itself is computed only in that run:
its `git status` on a large project such as GR.PRIIS took up to ~10 s at session start when the index was cold.

It only ever adds context: it never blocks a session and exits 0 even when it fails itself.
"""

import hashlib
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
CHECKER = REPO / "skills" / "skill-drift" / "scripts" / "check_skill_drift.py"
CLAIMS = REPO / "skills" / "skills-claims.json"
SHOWN = 8


def git(cwd: Path, *args: str) -> bytes:
    return subprocess.run(["git", *args], cwd=cwd, capture_output=True, check=True).stdout


def project_heads() -> bytes:
    projects_dir = REPO / "skills" / "Projects"
    if not projects_dir.is_dir():
        return b""
    parts = []
    for ws_file in sorted(projects_dir.glob("*/.workspaces")):
        proj_name = ws_file.parent.name
        for raw in ws_file.read_text(encoding="utf-8", errors="replace").splitlines():
            line = raw.split("#", 1)[0].strip()
            if not line:
                continue
            ws = Path(os.path.expanduser(line)).resolve()
            for cand in (ws / proj_name, ws):
                if (cand / ".git").exists():
                    try:
                        parts.append(git(cand, "rev-parse", "HEAD"))
                        parts.append(git(cand, "status", "--porcelain=v1", "-z"))
                    except Exception:
                        pass
                    break
    return b"".join(parts)


def cache_key() -> str:
    digest = hashlib.sha256()
    for part in (
        git(REPO, "rev-parse", "HEAD"),
        git(REPO, "status", "--porcelain=v1", "-z"),
        git(REPO, "diff", "HEAD"),
        CHECKER.read_bytes(),
        CLAIMS.read_bytes(),
        project_heads(),
    ):
        digest.update(part)
    return digest.hexdigest()


LOCK_MAX_AGE = 120  # seconds; a refresh lock older than this is from a run that died


def git_path(name: str) -> Path:
    p = git(REPO, "rev-parse", "--git-path", name).decode("utf-8").strip()
    return Path(p) if os.path.isabs(p) else (REPO / p)


def read_cache() -> dict | None:
    try:
        return json.loads(git_path("skill-drift-cache.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def cached() -> list[dict] | None:
    """The last cached FAIL and STALE results; None when there is no cache yet."""
    data = read_cache()
    return data.get("results") if data else None


def start_refresh() -> None:
    """Start a detached `--refresh` run; the session does not wait for it."""
    subprocess.Popen(
        [sys.executable, "-I", str(Path(__file__).resolve()), "--refresh"],
        cwd=REPO,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        start_new_session=True,
    )


def refresh() -> None:
    """Run the checker and rewrite the cache. One run at a time: parallel session starts share the lock."""
    lock = git_path("skill-drift-refresh.lock")
    try:
        fd = os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
    except FileExistsError:
        try:
            if time.time() - lock.stat().st_mtime < LOCK_MAX_AGE:
                return
            lock.unlink()
            fd = os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
        except OSError:
            return
    os.close(fd)
    try:
        key = cache_key()  # before the run: a change made while the checker runs makes the next session refresh again
        if (read_cache() or {}).get("key") == key:
            return  # nothing changed since the last check
        proc = subprocess.run(
            [sys.executable, "-I", str(CHECKER), "--claims", str(CLAIMS), "--json"],
            cwd=REPO,
            capture_output=True,
            encoding="utf-8",
            timeout=60,
        )
        results = [r for r in json.loads(proc.stdout)["results"] if r["status"] in ("fail", "stale")]
        cache = git_path("skill-drift-cache.json")
        tmp = cache.with_suffix(".json.tmp")
        tmp.write_text(json.dumps({"key": key, "results": results}, ensure_ascii=False), encoding="utf-8")
        os.replace(tmp, cache)  # atomic: a session starting meanwhile reads the old or the new cache, never half of one
    finally:
        lock.unlink(missing_ok=True)


def open_gaps() -> int:
    gap_dir = REPO / "skill-gaps"
    if not gap_dir.is_dir():
        return 0
    return sum(
        1
        for f in gap_dir.glob("*.md")
        if not re.search(r"^\W*Status:?\W*\s*fixed", f.read_text(encoding="utf-8"), re.I | re.M)
    )


def main() -> None:
    gaps = open_gaps()
    results = cached()
    start_refresh()  # it compares the key itself and skips the checker when nothing changed
    if not results:
        if gaps:
            note = f"{gaps} open skill gap(s) in ~/.terminal/skill-gaps (run /skill-gap)."
            print(json.dumps({"systemMessage": note}, ensure_ascii=False))
        return
    fails = sum(r["status"] == "fail" for r in results)
    stale = len(results) - fails
    summary = (
        f"Skill drift: {fails} failing and {stale} stale claim(s) in ~/.terminal/skills "
        "(python3 -I ~/.terminal/skills/skill-drift/scripts/check_skill_drift.py)."
    )
    summary += " From the last background check."
    lines = [
        f"- {r['status'].upper()} {r['file']}:{r['line']} ({r['kind']}) {r['value'][:60]}: {r['detail'][:160]}"
        for r in results[:SHOWN]
    ]
    if len(results) > SHOWN:
        lines.append(f"- … {len(results) - SHOWN} more; run the checker for the full list.")
    context = (
        f"{summary} A skill or Module may now state something the code no longer does; check the cited code before "
        "relying on these lines, and follow the skill-drift skill to triage and fix them:\n" + "\n".join(lines)
    )
    print(
        json.dumps(
            {
                "systemMessage": summary,
                "hookSpecificOutput": {"hookEventName": "SessionStart", "additionalContext": context},
            },
            ensure_ascii=False,
        )
    )


if __name__ == "__main__":
    try:
        sys.stdout.reconfigure(encoding="utf-8")
        if sys.argv[1:] == ["--refresh"]:
            refresh()
        else:
            main()
    except Exception:  # a warning hook must never break session start
        pass
    sys.exit(0)
