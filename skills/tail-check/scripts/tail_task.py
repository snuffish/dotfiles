#!/usr/bin/env python3
"""List, show and follow the background work Claude Code sessions start.

Three kinds of task:
  bash   a Bash call with run_in_background (or moved to the background):
         <root>/<project>/<session>/tasks/<id>.output, written as the command prints and
         ending with "[exited with code N]" or "[killed]", possibly followed by output from the
         dying process (the last such line within 8 KiB of the end wins); neither line = running
         (or killed with its session)
  agent  a background sub-agent: tasks/<id>.output links to its JSONL transcript; the
         sibling <id>.meta.json holds the description and "finished"
  pc     an /on-snuffish-pc run (id YYYYMMDD-HHMMSS-xxxx); handed to on_pc.py tail, or read from
         ~/.cache/on-snuffish-pc/<id>/ when this machine is the PC

Subcommands:
  list [--hours H] [--session S] [--pc] [--json]
                                          tasks changed in the last H hours (default 6), newest last
                                          (--json: newest first)
  show <id> [-n N] [--session S] [--json] the last N lines (agent transcripts rendered as text)
  follow <id> [-n N] [--pane]             print new output until the task ends; --pane does it
                                          in a new tmux pane below this one

<root> is $CLAUDE_TASKS_ROOT, else /private/tmp/claude-<uid> (macOS) or /tmp/claude-<uid>.
Exit 2 = unknown id, no tmux for --pane, or the PC unreachable or slow (20 s).

JSON contract (the /tail mod, claude/mods/tail, reads exactly this; its types/index.d.ts and
tests/contract.json follow it). One JSON document on stdout; text output is unchanged.
  list --json   [{"id", "kind": "bash"|"agent"|"pc", "state", "age_s", "project", "session",
                  "label"}, ...]   newest first; "session" is the full session id, "" for pc
  show --json   {"id", "kind", "state", "session", "lines": [...]}
  "state" is "running", "done exit N", "done", "killed", "stale" (an agent still "running"
  after 15 minutes without output), "gone" (the file vanished; show only), or a PC run's state.
Text in "label" and "lines" has control characters and ESC removed: it is another session's
output, shown as data. Duplicate ids resolve to the newest task, or the one in --session.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shlex
import socket
import subprocess
import sys
import time
from pathlib import Path

ON_PC = Path(__file__).resolve().parent.parent.parent / "on-snuffish-pc" / "scripts" / "on_pc.py"
PC_ID = re.compile(r"^\d{8}-\d{6}-[a-z0-9]{4}$")
EXIT_LINE = re.compile(r"^\[exited with code (-?\d+)\]$", re.M)
KILLED_LINE = re.compile(r"^\[killed\]$", re.M)  # stopped with TaskStop or a killed shell
# "Command running in background with ID: X" (run_in_background) or "moved to the background (ID: X)".
BG_ID = re.compile(r"background (?:with ID: |\(ID: )(\w+)")
TEXT_MAX = 300  # characters kept from one rendered agent message
STALE_S = 15 * 60  # an agent silent this long is shown as stale: a killed agent never sets "finished"
TAIL_BYTES = 256 * 1024  # show reads this much of a task's output at most
# The end marker can be followed by output from the dying process (a .NET signal-handler stack
# trace after [killed]), so the state is the last marker within this many bytes of the end.
STATE_BYTES = 8 * 1024
PC_TIMEOUT_S = 20  # on_pc.py reads go over ssh, which hangs while the PC is down
PC_HEAD = re.compile(r"^run \S+: (\w+)(?: \(exit (-?\d+)\))?")
CONTROL = re.compile(r"[\x00-\x08\x0b-\x1f\x7f-\x9f]")  # keeps tab and newline; drops ESC


class TaskError(Exception):
    """Exit 2."""


class PcListFailed(TaskError):
    """on_pc.py list exited non-zero: text mode notes it and goes on, --json exits 2."""


def clean(text: str) -> str:
    return CONTROL.sub("", text)


def run_pc(*argv: str) -> subprocess.CompletedProcess:
    try:
        return subprocess.run([sys.executable, "-I", str(ON_PC), *argv], text=True, capture_output=True,
                              timeout=PC_TIMEOUT_S)
    except subprocess.TimeoutExpired:
        raise TaskError(f"the PC did not answer within {PC_TIMEOUT_S} s") from None


def tasks_root() -> Path:
    env = os.environ.get("CLAUDE_TASKS_ROOT")
    if env:
        return Path(env)
    mac = Path("/private/tmp") / f"claude-{os.getuid()}"
    return mac if mac.is_dir() else Path("/tmp") / f"claude-{os.getuid()}"


def task_files() -> list[Path]:
    return sorted(tasks_root().glob("*/*/tasks/*.output"))


def mtime_of(path: Path) -> float:
    try:
        return path.stat().st_mtime
    except OSError:
        return 0.0


def find(task_id: str, session: str | None = None) -> Path:
    hits = [p for p in task_files()
            if p.stem == task_id and (not session or p.parent.parent.name.startswith(session))]
    if not hits:
        raise TaskError(f"no task {task_id} under {tasks_root()}" + (f" in session {session}" if session else ""))
    return max(hits, key=mtime_of)


def kind(path: Path) -> str:
    return "agent" if path.is_symlink() else "bash"


def agent_meta(path: Path) -> dict:
    meta = path.resolve().with_suffix(".meta.json")
    try:
        return json.loads(meta.read_text())
    except (OSError, ValueError):
        return {}


def bash_state(path: Path) -> str:
    try:
        size = path.stat().st_size
        with path.open("rb") as fh:
            fh.seek(max(0, size - STATE_BYTES))
            tail = fh.read().decode(errors="replace")
    except OSError:
        return "gone"
    ends = [(m.start(), f"done exit {m.group(1)}") for m in EXIT_LINE.finditer(tail)]
    ends += [(m.start(), "killed") for m in KILLED_LINE.finditer(tail)]
    return max(ends)[1] if ends else "running"


def state(path: Path) -> str:
    if kind(path) == "agent":
        return "done" if agent_meta(path).get("finished") else "running"
    return bash_state(path)


def project_transcripts(project: str) -> Path:
    return Path.home() / ".claude" / "projects" / project


def bash_labels(session_dir: Path) -> dict[str, str]:
    """Task id -> the Bash call's description, read from the session transcript."""
    return transcript_labels(project_transcripts(session_dir.parent.name) / f"{session_dir.name}.jsonl")


def project_labels(project: str, cutoff: float) -> dict[str, str]:
    """bash_labels over every transcript of the project written since the cutoff.

    After /clear a session keeps its tasks folder under the old session id while its
    transcript gets a new id, so a task's own session transcript can lack its record.
    """
    labels: dict[str, str] = {}
    for transcript in sorted(project_transcripts(project).glob("*.jsonl"), key=mtime_of):
        if mtime_of(transcript) >= cutoff:
            labels.update(transcript_labels(transcript))
    return labels


def transcript_labels(transcript: Path) -> dict[str, str]:
    labels: dict[str, str] = {}
    inputs: dict[str, dict] = {}
    try:
        lines = transcript.read_text(errors="replace").splitlines()
    except OSError:
        return labels
    for raw in lines:
        if "tool_use" not in raw and "background" not in raw:
            continue
        try:
            content = (json.loads(raw).get("message") or {}).get("content")
        except ValueError:
            continue
        for block in content if isinstance(content, list) else []:
            if block.get("type") == "tool_use":
                inputs[block.get("id", "")] = block.get("input") or {}
            elif block.get("type") == "tool_result":
                body = block.get("content")
                text = body if isinstance(body, str) else " ".join(
                    b.get("text", "") for b in body or [] if isinstance(b, dict))
                m = BG_ID.search(text)
                if m:
                    inp = inputs.get(block.get("tool_use_id", ""), {})
                    labels[m.group(1)] = inp.get("description") or inp.get("command", "")[:80]
    return labels


def age_s(path: Path) -> int | None:
    try:
        return max(0, int(time.time() - path.stat().st_mtime))
    except OSError:
        return None


def age(path: Path) -> str:
    secs = age_s(path)
    if secs is None:
        return "?"
    return f"{secs // 60}m" if secs < 3600 else f"{secs // 3600}h{secs % 3600 // 60:02d}m"


def state_json(path: Path) -> str:
    """state(), except an agent still running after STALE_S without output is stale."""
    st = state(path)
    secs = age_s(path)
    if st == "running" and kind(path) == "agent" and secs is not None and secs > STALE_S:
        return "stale"
    return st


def is_the_pc() -> bool:
    """This machine is the PC on_pc.py would ssh to: it has no key for itself, so its runs are read from disk."""
    pc = os.environ.get("ON_PC_HOST", "snuffish-pc")
    return socket.gethostname().split(".")[0].lower() == pc.split(".")[0].lower()


def pc_run_dir(run_id: str) -> Path:
    """Where on_pc.py keeps a run on the PC (its REMOTE_ROOT, under the PC's home)."""
    return Path.home() / ".cache" / "on-snuffish-pc" / run_id


def pc_run_state(run_id: str) -> tuple[str, int | None]:
    """on_pc.py's state(), read from this disk: exit file = done, tmux session onpc-<id> = running."""
    rdir = pc_run_dir(run_id)
    try:
        code = (rdir / "exit").read_text().strip()
    except OSError:
        code = ""
    if code.lstrip("-").isdigit():
        return "done", int(code)
    try:
        has_session = subprocess.run(["tmux", "has-session", "-t", f"onpc-{run_id}"], capture_output=True).returncode == 0
    except OSError:
        has_session = False
    if has_session:
        return "running", None
    return ("died" if rdir.is_dir() else "missing"), None


def pc_run_text(st: str, code: int | None) -> str:
    return st if code is None else f"{st} exit {code}"


def pc_rows(cutoff: float) -> list[tuple[float, str, str]]:
    """(started, run id, state) of the PC runs started after the cutoff; read from disk on the PC itself."""
    if is_the_pc():
        rows = []
        for rdir in sorted(pc_run_dir("").glob("*")):
            if not PC_ID.match(rdir.name) or not rdir.is_dir():
                continue
            started = time.mktime(time.strptime(rdir.name[:15], "%Y%m%d-%H%M%S"))
            if started >= cutoff:
                rows.append((started, rdir.name, pc_run_text(*pc_run_state(rdir.name))))
        return rows
    res = run_pc("list")
    if res.returncode != 0:
        raise PcListFailed(f"PC: {res.stderr.strip() or res.stdout.strip() or 'list failed'}")
    rows = []
    for line in res.stdout.splitlines():
        run_id, _, st = line.partition(" ")
        if not PC_ID.match(run_id):
            continue
        started = time.mktime(time.strptime(run_id[:15], "%Y%m%d-%H%M%S"))
        if started >= cutoff:
            rows.append((started, run_id, st))
    return rows


def cmd_list(args: argparse.Namespace) -> int:
    cutoff = time.time() - args.hours * 3600
    rows, labels, by_project = [], {}, {}
    for p in task_files():
        try:
            mtime = p.stat().st_mtime
        except OSError:
            continue
        session = p.parent.parent
        if mtime < cutoff or (args.session and not session.name.startswith(args.session)):
            continue
        if kind(p) == "agent":
            label = agent_meta(p).get("description", "")
        else:
            if session not in labels:
                labels[session] = bash_labels(session)
            if p.stem not in labels[session]:
                if session.parent.name not in by_project:
                    by_project[session.parent.name] = project_labels(session.parent.name, cutoff)
                if p.stem in by_project[session.parent.name]:
                    labels[session][p.stem] = by_project[session.parent.name][p.stem]
            if p.stem not in labels[session] and state(p) == "running":
                continue  # foreground call: no background record
            label = labels[session].get(p.stem, "")
        project = session.parent.name.rsplit("-", 1)[-1]
        if args.json:
            rows.append((mtime, {"id": p.stem, "kind": kind(p), "state": state_json(p), "age_s": age_s(p) or 0,
                                 "project": clean(project), "session": clean(session.name), "label": clean(str(label))}))
        else:
            rows.append((mtime, f"{p.stem:20}  {kind(p):5}  {state(p):12}  {age(p):>6} ago  "
                                f"{project}/{session.name[:8]}  {label}"))
    if args.pc and args.json:
        for started, run_id, st in pc_rows(cutoff):
            rows.append((started, {"id": run_id, "kind": "pc", "state": clean(st),
                                   "age_s": max(0, int(time.time() - started)), "project": "", "session": "", "label": ""}))
    elif args.pc:
        try:
            for started, run_id, st in pc_rows(cutoff):
                rows.append((started, f"{run_id:20}  pc     {st:12}  started {time.strftime('%H:%M', time.localtime(started))}"))
        except PcListFailed as exc:
            print(f"({exc})")
    if args.json:
        print(json.dumps([row for _, row in sorted(rows, key=lambda r: r[0], reverse=True)]))
        return 0
    for _, row in sorted(rows, key=lambda r: r[0]):
        print(row)
    if not rows:
        print(f"no tasks in the last {args.hours:g} h under {tasks_root()}" + (" or on the PC" if args.pc else ""))
    return 0


def render(raw: str) -> list[str]:
    """One agent transcript record as readable lines."""
    try:
        rec = json.loads(raw)
    except ValueError:
        return []
    msg = rec.get("message") or {}
    content = msg.get("content")
    role = msg.get("role")
    if isinstance(content, str):
        return [f"[{role}] {content[:TEXT_MAX]}"] if role else []
    out = []
    for block in content if isinstance(content, list) else []:
        t = block.get("type")
        if t == "text" and block.get("text", "").strip():
            out.append(f"[{role}] {block['text'].strip()[:TEXT_MAX]}")
        elif t == "tool_use":
            inp = block.get("input") or {}
            what = inp.get("description") or inp.get("command") or inp.get("file_path") or inp.get("pattern") or ""
            out.append(f"  -> {block.get('name')}: {str(what)[:160]}")
        elif t == "tool_result":
            body = block.get("content")
            text = body if isinstance(body, str) else " ".join(
                b.get("text", "") for b in body or [] if isinstance(b, dict))
            first = text.strip().splitlines()[0][:160] if text.strip() else ""
            out.append(f"  <- {'error: ' if block.get('is_error') else ''}{first}")
    return out


def lines_of(path: Path, text: str) -> list[str]:
    if kind(path) == "bash":
        return text.splitlines()
    return [line for raw in text.splitlines() for line in render(raw)]


def read_tail(path: Path) -> str:
    """The last TAIL_BYTES of the output; a cut-off first line is dropped."""
    with path.open("rb") as fh:
        size = fh.seek(0, os.SEEK_END)
        fh.seek(max(0, size - TAIL_BYTES))
        text = fh.read().decode(errors="replace")
    if size > TAIL_BYTES:
        text = text.partition("\n")[2]
    return text


def pc_tail_local(run_id: str, lines: int) -> subprocess.CompletedProcess:
    """What `on_pc.py tail` prints, from this disk: a `run <id>: <state> (exit N)` line, then the log's last lines."""
    log = pc_run_dir(run_id) / "log.txt"
    try:
        text = read_tail(log)
    except OSError:
        return subprocess.CompletedProcess([], 1, "", f"no log for run {run_id} on this machine")
    st, code = pc_run_state(run_id)
    head = f"run {run_id}: {st}" + (f" (exit {code})" if code is not None else "")
    return subprocess.CompletedProcess([], 0, head + "\n" + "\n".join(text.splitlines()[-lines:]) + "\n", "")


def show_pc(args: argparse.Namespace) -> int:
    res = pc_tail_local(args.id, args.lines) if is_the_pc() else run_pc("tail", args.id, "-n", str(args.lines))
    if not args.json:
        sys.stdout.write(res.stdout)
        sys.stderr.write(res.stderr)
        return res.returncode
    if res.returncode != 0:
        raise TaskError(f"PC: {res.stderr.strip() or res.stdout.strip() or 'tail failed'}")
    head, _, rest = res.stdout.partition("\n")
    m = PC_HEAD.match(head)
    st = "unknown" if m is None else m.group(1) + (f" exit {m.group(2)}" if m.group(2) is not None else "")
    lines = rest.splitlines() if m is not None else res.stdout.splitlines()
    print(json.dumps({"id": args.id, "kind": "pc", "state": clean(st), "session": "",
                      "lines": [clean(line) for line in lines[-args.lines:]]}))
    return 0


def cmd_show(args: argparse.Namespace) -> int:
    if PC_ID.match(args.id):
        return show_pc(args)
    path = find(args.id, args.session)
    session = path.parent.parent.name
    try:
        lines = lines_of(path, read_tail(path))
    except OSError:
        if not args.json:
            raise TaskError(f"task {args.id} is gone: {path}") from None
        print(json.dumps({"id": args.id, "kind": kind(path), "state": "gone", "session": clean(session), "lines": []}))
        return 0
    if args.json:
        print(json.dumps({"id": args.id, "kind": kind(path), "state": state_json(path), "session": clean(session),
                          "lines": [clean(line) for line in lines[-args.lines:]]}))
        return 0
    print(f"{args.id} ({kind(path)}): {state(path)}  {path}")
    print("\n".join(lines[-args.lines:]) if lines else "(no output yet)")
    return 0


def open_pane(task_id: str, lines: int) -> int:
    if not os.environ.get("TMUX"):
        raise TaskError("--pane needs tmux; run: " + shlex.join(
            ["python3", "-I", str(Path(__file__).resolve()), "follow", task_id]))
    inner = shlex.join([sys.executable, "-I", str(Path(__file__).resolve()), "follow", task_id, "-n", str(lines)])
    res = subprocess.run(["tmux", "split-window", "-d", "-v", "-l", "30%", "-P", "-F", "#{pane_id}", inner],
                         text=True, capture_output=True)
    if res.returncode != 0:
        raise TaskError(f"tmux split-window failed: {res.stderr.strip()}")
    pane = res.stdout.strip()
    subprocess.run(["tmux", "set-option", "-p", "-t", pane, "remain-on-exit", "on"], capture_output=True)
    print(f"following {task_id} in tmux pane {pane} (close: tmux kill-pane -t {pane})")
    return 0


def follow_pc_local(args: argparse.Namespace) -> int:
    """cmd_follow for a PC run when this is the PC: print the log as it grows until the run ends."""
    log = pc_run_dir(args.id) / "log.txt"
    if not pc_run_dir(args.id).is_dir():
        raise TaskError(f"no run {args.id} on this machine")
    print(f"following run {args.id} on this machine; Ctrl-C stops the view, not the run", flush=True)
    pos, shown = 0, False
    while True:
        try:
            with log.open("rb") as fh:
                fh.seek(pos)
                chunk = fh.read().decode(errors="replace")
                pos = fh.tell()
        except OSError:
            chunk = ""
        new = chunk.splitlines()
        if new:
            print("\n".join(new if shown else new[-args.lines:]), flush=True)
            shown = True
        st, code = pc_run_state(args.id)
        if st != "running":
            print(f"=== {args.id} {pc_run_text(st, code)}", flush=True)
            return 0
        time.sleep(args.poll)


def cmd_follow(args: argparse.Namespace) -> int:
    if args.pane:
        if not PC_ID.match(args.id):
            find(args.id)
        return open_pane(args.id, args.lines)
    if PC_ID.match(args.id) and is_the_pc():
        return follow_pc_local(args)
    if PC_ID.match(args.id):
        os.execv(sys.executable, [sys.executable, "-I", str(ON_PC), "tail", args.id, "-n", str(args.lines), "-f"])
    path = find(args.id)
    print(f"following {args.id} ({kind(path)}); Ctrl-C stops the view, not the task", flush=True)
    target = path.resolve()
    pos, buf, shown = 0, "", False
    while True:
        try:
            with target.open("rb") as fh:
                fh.seek(pos)
                chunk = fh.read().decode(errors="replace")
                pos = fh.tell()
        except OSError:
            chunk = ""
        buf += chunk
        done_text, _, buf = buf.rpartition("\n")
        if done_text:
            new = lines_of(path, done_text)
            print("\n".join(new if shown else new[-args.lines:]), flush=True)
        shown = True
        st = state(path)
        if st != "running":
            if buf:
                print("\n".join(lines_of(path, buf)), flush=True)
            print(f"=== {args.id} {st}", flush=True)
            return 0
        time.sleep(args.poll)


def parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    ls = sub.add_parser("list")
    ls.add_argument("--hours", type=float, default=6)
    ls.add_argument("--session")
    ls.add_argument("--pc", action="store_true")
    ls.add_argument("--json", action="store_true")
    ls.set_defaults(fn=cmd_list)
    sh = sub.add_parser("show")
    sh.add_argument("id")
    sh.add_argument("-n", "--lines", type=int, default=40)
    sh.add_argument("--session")
    sh.add_argument("--json", action="store_true")
    sh.set_defaults(fn=cmd_show)
    fo = sub.add_parser("follow")
    fo.add_argument("id")
    fo.add_argument("-n", "--lines", type=int, default=20)
    fo.add_argument("--pane", action="store_true")
    fo.add_argument("--poll", type=float, default=1)
    fo.set_defaults(fn=cmd_follow)
    return p


def main(argv: list[str] | None = None) -> int:
    args = parser().parse_args(argv)
    try:
        return args.fn(args)
    except TaskError as exc:
        print(f"tail_task: {exc}", file=sys.stderr)
        return 2
    except KeyboardInterrupt:
        return 130


if __name__ == "__main__":
    sys.exit(main())
