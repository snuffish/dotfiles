#!/usr/bin/env python3
"""Unit tests for tail_task.py; the tasks root and HOME are a temp dir, on_pc.py is mocked.

Also writes claude/mods/tail/tests/contract.ts, the JSON the mod tests draw from. Fake ids only.
"""

from __future__ import annotations

import io
import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import tail_task  # noqa: E402

NOW = 1_800_000_000.0
PROJECT = "-home-fake-proj"
SESSION = "11111111-aaaa-4bbb-8ccc-222222222222"
OTHER_SESSION = "33333333-aaaa-4bbb-8ccc-444444444444"
CONTRACT = Path(__file__).resolve().parents[3] / "claude" / "mods" / "tail" / "tests" / "contract.ts"


def done(stdout: str = "", rc: int = 0, stderr: str = "") -> subprocess.CompletedProcess:
    return subprocess.CompletedProcess([], rc, stdout, stderr)


class Base(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name) / "tasks"
        self.home = Path(self.tmp.name) / "home"
        self.home.mkdir()
        env = mock.patch.dict(os.environ, {"CLAUDE_TASKS_ROOT": str(self.root), "HOME": str(self.home), "TZ": "UTC"})
        env.start()
        self.addCleanup(env.stop)
        time.tzset()  # PC run ids are local times; the golden contract must not depend on the machine's zone
        self.addCleanup(time.tzset)
        clock = mock.patch.object(tail_task.time, "time", return_value=NOW)
        clock.start()
        self.addCleanup(clock.stop)
        # Not the PC: the tests run on any machine, the PC included.
        hostname = mock.patch.object(tail_task.socket, "gethostname", return_value="test-mac.local")
        hostname.start()
        self.addCleanup(hostname.stop)

    def tasks_dir(self, session: str = SESSION) -> Path:
        d = self.root / PROJECT / session / "tasks"
        d.mkdir(parents=True, exist_ok=True)
        return d

    def bash(self, task_id: str, text: str, age: int = 60, session: str = SESSION) -> Path:
        p = self.tasks_dir(session) / f"{task_id}.output"
        p.write_text(text)
        os.utime(p, (NOW - age, NOW - age))
        return p

    def agent(self, task_id: str, lines: list[dict], finished: bool = False, age: int = 60,
              description: str = "Fake agent", session: str = SESSION) -> Path:
        d = self.tasks_dir(session)
        transcript = d / f"agent-{task_id}.jsonl"
        transcript.write_text("".join(json.dumps(line) + "\n" for line in lines))
        (d / f"agent-{task_id}.meta.json").write_text(json.dumps({"description": description, "finished": finished}))
        link = d / f"{task_id}.output"
        link.symlink_to(transcript)
        os.utime(transcript, (NOW - age, NOW - age))
        return link

    def transcript(self, session: str, entries: list[tuple[str, str, str]]) -> None:
        """(task id, description, tool_use id) as the session transcript records a background Bash call."""
        d = self.home / ".claude" / "projects" / PROJECT
        d.mkdir(parents=True, exist_ok=True)
        records = []
        for task_id, description, use in entries:
            records.append({"message": {"content": [{"type": "tool_use", "id": use, "name": "Bash",
                                                     "input": {"description": description, "command": "x"}}]}})
            records.append({"message": {"content": [{"type": "tool_result", "tool_use_id": use,
                                                     "content": f"Command running in background with ID: {task_id}"}]}})
        path = d / f"{session}.jsonl"
        path.write_text("".join(json.dumps(r) + "\n" for r in records))
        os.utime(path, (NOW, NOW))

    def call(self, *argv: str) -> tuple[int, str, str]:
        out, err = io.StringIO(), io.StringIO()
        with redirect_stdout(out), redirect_stderr(err):
            rc = tail_task.main(list(argv))
        return rc, out.getvalue(), err.getvalue()

    def json_of(self, *argv: str):
        rc, out, err = self.call(*argv)
        self.assertEqual(rc, 0, err)
        return json.loads(out)


def agent_lines() -> list[dict]:
    return [
        {"message": {"role": "user", "content": "Find the thing"}},
        {"message": {"role": "assistant", "content": [{"type": "text", "text": "Looking."},
                                                      {"type": "tool_use", "name": "Grep", "input": {"pattern": "thing"}}]}},
    ]


def populate(t: Base) -> None:
    t.bash("bfakerun1", "start\n", age=30)
    t.bash("bfakedone", "ok\n[exited with code 0]\n", age=120)
    t.bash("bfakefail", "boom\n[exited with code 1]\n", age=180)
    t.bash("bfakekill", "work\n[killed]\n", age=240)
    t.agent("afakeagent00000001", agent_lines(), age=90)
    t.agent("afakestale00000001", agent_lines(), age=20 * 60, description="Quiet agent")
    t.transcript(SESSION, [("bfakerun1", "Run the fake server", "use1"), ("bfakedone", "Build it", "use2"),
                           ("bfakefail", "Test it", "use3"), ("bfakekill", "Watch it", "use4")])


class ListTests(Base):
    def test_json_rows_cover_every_kind_newest_first(self):
        populate(self)
        rows = self.json_of("list", "--json")
        self.assertEqual([r["id"] for r in rows],
                         ["bfakerun1", "afakeagent00000001", "bfakedone", "bfakefail", "bfakekill", "afakestale00000001"])
        by_id = {r["id"]: r for r in rows}
        self.assertEqual(by_id["bfakerun1"], {"id": "bfakerun1", "kind": "bash", "state": "running", "age_s": 30,
                                              "project": "proj", "session": SESSION, "label": "Run the fake server"})
        self.assertEqual(by_id["bfakedone"]["state"], "done exit 0")
        self.assertEqual(by_id["bfakefail"]["state"], "done exit 1")
        self.assertEqual(by_id["bfakekill"]["state"], "killed")
        self.assertEqual((by_id["afakeagent00000001"]["kind"], by_id["afakeagent00000001"]["state"]), ("agent", "running"))
        self.assertEqual(by_id["afakestale00000001"]["state"], "stale")
        self.assertEqual(by_id["afakestale00000001"]["label"], "Quiet agent")

    def test_end_marker_followed_by_dying_output_still_ends_the_task(self):
        trace = "Unhandled exception. System.InvalidOperationException: already completed.\n" + "   at Frame()\n" * 40
        self.bash("bfakekil2", "Press CTRL+C to stop.\n[killed]\n" + trace + "Stopping Aspire.\n", age=60)
        self.bash("bfakedon2", "ok\n[exited with code 0]\n" + trace, age=70)
        self.transcript(SESSION, [("bfakekil2", "Start the stack", "use1"), ("bfakedon2", "Build it", "use2")])
        by_id = {r["id"]: r for r in self.json_of("list", "--json")}
        self.assertEqual(by_id["bfakekil2"]["state"], "killed")
        self.assertEqual(by_id["bfakedon2"]["state"], "done exit 0")

    def test_text_list_is_unchanged(self):
        populate(self)
        rc, out, _ = self.call("list")
        self.assertEqual(rc, 0)
        rows = out.splitlines()
        self.assertEqual(len(rows), 6)
        self.assertRegex(rows[0], r"^afakestale00000001 +agent +running +20m ago  proj/11111111  Quiet agent$")
        self.assertRegex(rows[-1], r"^bfakerun1 +bash +running +0m ago  proj/11111111  Run the fake server$")
        self.assertNotRegex(out, r"\bstale +\d")  # text keeps "running"; stale is a --json state

    def test_empty_root(self):
        self.assertEqual(self.json_of("list", "--json"), [])
        rc, out, _ = self.call("list")
        self.assertEqual(rc, 0)
        self.assertIn("no tasks in the last 6 h", out)

    def test_session_filter(self):
        populate(self)
        self.bash("bfakeother", "x\n[exited with code 0]\n", session=OTHER_SESSION)
        rows = self.json_of("list", "--json", "--session", "3333")
        self.assertEqual([r["id"] for r in rows], ["bfakeother"])

    def test_control_characters_are_stripped(self):
        self.bash("bfakeesc", "x\n[exited with code 0]\n")
        self.agent("afakeesc000000001", agent_lines(), description="Hi\x1b[31m red\x07")
        rows = {r["id"]: r for r in self.json_of("list", "--json")}
        self.assertEqual(rows["afakeesc000000001"]["label"], "Hi[31m red")

    def test_pc_rows(self):
        run = "20270115-080000-ab12"
        with mock.patch.object(tail_task.subprocess, "run", return_value=done(f"{run} running\nnot-an-id junk\n")) as sp:
            rows = self.json_of("list", "--json", "--pc", "--hours", "100000")
        self.assertEqual(sp.call_args.args[0][-1], "list")
        self.assertEqual(sp.call_args.kwargs["timeout"], tail_task.PC_TIMEOUT_S)
        self.assertEqual([(r["id"], r["kind"], r["state"]) for r in rows], [(run, "pc", "running")])

    def test_pc_timeout_exits_2(self):
        with mock.patch.object(tail_task.subprocess, "run", side_effect=subprocess.TimeoutExpired("x", 20)):
            rc, _, err = self.call("list", "--json", "--pc")
        self.assertEqual(rc, 2)
        self.assertIn("did not answer within 20 s", err)

    def test_after_clear_the_label_comes_from_the_new_transcript(self):
        # The tasks folder keeps the old session id; the record is in the new session's transcript.
        self.bash("bfakeclr1", "tick\n", age=10)
        self.transcript(OTHER_SESSION, [("bfakeclr1", "Tick after clear", "use9")])
        rows = self.json_of("list", "--json")
        self.assertEqual([(r["id"], r["state"], r["session"], r["label"]) for r in rows],
                         [("bfakeclr1", "running", SESSION, "Tick after clear")])

    def pc_run(self, run_id: str, log: str, exit_code: str | None = None) -> None:
        d = self.home / ".cache" / "on-snuffish-pc" / run_id
        d.mkdir(parents=True)
        (d / "log.txt").write_text(log)
        if exit_code is not None:
            (d / "exit").write_text(exit_code + "\n")

    def on_the_pc(self, tmux_rc: int = 1):
        """This machine is the PC; tmux answers has-session with tmux_rc; nothing may ssh."""
        host = mock.patch.object(tail_task.socket, "gethostname", return_value="Snuffish-PC")
        sp = mock.patch.object(tail_task.subprocess, "run", return_value=done(rc=tmux_rc))
        host.start()
        self.addCleanup(host.stop)
        mocked = sp.start()
        self.addCleanup(sp.stop)
        return mocked

    def test_on_the_pc_runs_are_listed_from_disk(self):
        self.bash("bfakedone", "ok\n[exited with code 0]\n")
        self.pc_run("20270115-070000-aaaa", "a\n", "0")
        self.pc_run("20270115-075500-bbbb", "b\n")
        self.pc_run("20270101-000000-cccc", "old\n", "1")
        (self.home / ".cache" / "on-snuffish-pc" / "runs").mkdir()  # the Mac-side meta folder: not a run
        sp = self.on_the_pc(tmux_rc=0)
        rows = self.json_of("list", "--json", "--pc")
        self.assertEqual([(r["id"], r["kind"], r["state"]) for r in rows],
                         [("bfakedone", "bash", "done exit 0"), ("20270115-075500-bbbb", "pc", "running"),
                          ("20270115-070000-aaaa", "pc", "done exit 0")])
        self.assertTrue(all(c.args[0][0] == "tmux" for c in sp.call_args_list))
        rc, out, _ = self.call("list", "--pc")
        self.assertEqual(rc, 0)
        self.assertRegex(out, r"20270115-070000-aaaa +pc +done exit 0")

    def test_on_the_pc_show_reads_the_local_log(self):
        self.pc_run("20270115-070000-aaaa", "one\ntwo\nthree\n", "3")
        self.on_the_pc()
        doc = self.json_of("show", "20270115-070000-aaaa", "--json", "-n", "2")
        self.assertEqual(doc, {"id": "20270115-070000-aaaa", "kind": "pc", "state": "done exit 3", "session": "",
                               "lines": ["two", "three"]})
        rc, out, _ = self.call("show", "20270115-070000-aaaa")
        self.assertEqual((rc, out.splitlines()[0]), (0, "run 20270115-070000-aaaa: done (exit 3)"))

    def test_on_the_pc_show_states_and_missing_log(self):
        self.pc_run("20270115-070000-aaaa", "x\n")
        self.on_the_pc(tmux_rc=1)
        self.assertEqual(self.json_of("show", "20270115-070000-aaaa", "--json")["state"], "died")
        rc, _, err = self.call("show", "20270115-070000-zzzz", "--json")
        self.assertEqual((rc, "no log for run" in err), (2, True))

    def test_on_the_pc_follow_prints_until_the_run_ends(self):
        self.pc_run("20270115-070000-aaaa", "one\ntwo\n", "0")
        self.on_the_pc()
        rc, out, _ = self.call("follow", "20270115-070000-aaaa")
        self.assertEqual(rc, 0)
        self.assertIn("one\ntwo\n", out)
        self.assertTrue(out.rstrip().endswith("=== 20270115-070000-aaaa done exit 0"))
        rc, _, err = self.call("follow", "20270115-070000-zzzz")
        self.assertEqual((rc, "no run" in err), (2, True))

    def test_pc_failure_exits_2_in_json_and_is_noted_in_text(self):
        self.bash("bfakedone", "ok\n[exited with code 0]\n")
        with mock.patch.object(tail_task.subprocess, "run", return_value=done(rc=255, stderr="ssh: no route")):
            rc, _, err = self.call("list", "--json", "--pc")
            self.assertEqual((rc, "ssh: no route" in err), (2, True))
            rc, out, _ = self.call("list", "--pc")
        self.assertEqual(rc, 0)
        self.assertIn("(PC: ssh: no route)", out)
        self.assertIn("bfakedone", out)

    def test_vanished_file_is_skipped(self):
        p = self.bash("bfakegone", "x\n[exited with code 0]\n")
        dangling = self.tasks_dir() / "bfakedang.output"
        dangling.symlink_to(self.tasks_dir() / "nowhere.jsonl")
        self.assertEqual([r["id"] for r in self.json_of("list", "--json")], [p.stem])


class ShowTests(Base):
    def test_json_shapes(self):
        populate(self)
        bash = self.json_of("show", "bfakefail", "--json")
        self.assertEqual(bash, {"id": "bfakefail", "kind": "bash", "state": "done exit 1", "session": SESSION,
                                "lines": ["boom", "[exited with code 1]"]})
        agent = self.json_of("show", "afakeagent00000001", "--json")
        self.assertEqual(agent["lines"], ["[user] Find the thing", "[assistant] Looking.", "  -> Grep: thing"])
        self.assertEqual(self.json_of("show", "afakestale00000001", "--json")["state"], "stale")

    def test_line_limit(self):
        self.bash("bfakelong", "".join(f"line {n}\n" for n in range(100)))
        lines = self.json_of("show", "bfakelong", "--json", "-n", "3")["lines"]
        self.assertEqual(lines, ["line 97", "line 98", "line 99"])

    def test_unknown_id_exits_2(self):
        populate(self)
        rc, _, err = self.call("show", "bnothere", "--json")
        self.assertEqual(rc, 2)
        self.assertIn("no task bnothere", err)

    def test_text_show_is_unchanged(self):
        populate(self)
        rc, out, _ = self.call("show", "bfakedone")
        self.assertEqual(rc, 0)
        first, _, rest = out.partition("\n")
        self.assertRegex(first, r"^bfakedone \(bash\): done exit 0  .*bfakedone\.output$")
        self.assertEqual(rest, "ok\n[exited with code 0]\n")

    def test_empty_output(self):
        self.bash("bfakeempty", "")
        self.assertEqual(self.json_of("show", "bfakeempty", "--json")["lines"], [])
        _, out, _ = self.call("show", "bfakeempty")
        self.assertIn("(no output yet)", out)

    def test_corrupt_agent_jsonl_is_skipped(self):
        self.agent("afakebad000000001", [])
        target = (self.tasks_dir() / "agent-afakebad000000001.jsonl")
        target.write_text("{not json\n" + json.dumps(agent_lines()[0]) + "\n")
        self.assertEqual(self.json_of("show", "afakebad000000001", "--json")["lines"], ["[user] Find the thing"])

    def test_vanished_file_is_gone_with_exit_0(self):
        p = self.bash("bfakegone", "x\n")
        with mock.patch.object(tail_task.Path, "open", side_effect=FileNotFoundError):
            doc = self.json_of("show", "bfakegone", "--json")
            rc, _, err = self.call("show", "bfakegone")
        self.assertEqual(doc, {"id": "bfakegone", "kind": "bash", "state": "gone", "session": SESSION, "lines": []})
        self.assertEqual((rc, "is gone" in err), (2, True))
        self.assertTrue(p.exists())

    def test_duplicate_id_resolves_to_newest_or_to_the_session(self):
        self.bash("bfakedupe", "old\n[exited with code 0]\n", age=500, session=OTHER_SESSION)
        self.bash("bfakedupe", "new\n[exited with code 0]\n", age=5)
        self.assertEqual(self.json_of("show", "bfakedupe", "--json")["session"], SESSION)
        self.assertEqual(self.json_of("show", "bfakedupe", "--json", "--session", "3333")["lines"][0], "old")

    def test_escape_sequences_are_stripped(self):
        self.bash("bfakeesc", "\x1b[2J\x1b[31mred\x1b[0m\x07\n")
        self.assertEqual(self.json_of("show", "bfakeesc", "--json")["lines"], ["[2J[31mred[0m"])

    def test_only_the_last_256_kb_are_read(self):
        big = "".join(f"row {n:07d}\n" for n in range(60000))  # about 720 KB
        self.bash("bfakebig", big)
        lines = self.json_of("show", "bfakebig", "--json", "-n", "100000")["lines"]
        self.assertLess(len(lines) * 12, tail_task.TAIL_BYTES + 12)
        self.assertEqual(lines[-1], "row 0059999")
        self.assertTrue(lines[0].startswith("row "))
        self.assertEqual(len(lines[0]), len("row 0059999"))  # the cut-off first line was dropped

    def test_pc_show(self):
        run = "20270115-080000-ab12"
        out = f"run {run}: done (exit 3)\nline a\nline b\n"
        with mock.patch.object(tail_task.subprocess, "run", return_value=done(out)) as sp:
            doc = self.json_of("show", run, "--json")
        self.assertEqual(sp.call_args.args[0][-4:], ["tail", run, "-n", "40"])
        self.assertEqual(doc, {"id": run, "kind": "pc", "state": "done exit 3", "session": "", "lines": ["line a", "line b"]})

    def test_pc_show_with_an_unexpected_first_line(self):
        run = "20270115-080000-ab12"
        with mock.patch.object(tail_task.subprocess, "run", return_value=done("garbage\nmore\n")):
            doc = self.json_of("show", run, "--json")
        self.assertEqual((doc["state"], doc["lines"]), ("unknown", ["garbage", "more"]))

    def test_pc_failure_and_timeout(self):
        run = "20270115-080000-ab12"
        with mock.patch.object(tail_task.subprocess, "run", return_value=done(rc=1, stderr="no log")):
            rc, _, err = self.call("show", run, "--json")
        self.assertEqual((rc, "no log" in err), (2, True))
        with mock.patch.object(tail_task.subprocess, "run", side_effect=subprocess.TimeoutExpired("x", 20)):
            rc, _, err = self.call("show", run, "--json")
        self.assertEqual((rc, "20 s" in err), (2, True))


class ContractTests(Base):
    def test_write_golden_contract(self):
        populate(self)
        pc = "20270115-080000-ab12"
        with mock.patch.object(tail_task.subprocess, "run", return_value=done(f"{pc} running\n")):
            listed = self.json_of("list", "--json", "--pc", "--hours", "100000")
        shown = {task_id: self.json_of("show", task_id, "--json") for task_id in ("bfakerun1", "afakestale00000001")}
        with mock.patch.object(tail_task.subprocess, "run", return_value=done(f"run {pc}: running\nstep 1\n")):
            shown[pc] = self.json_of("show", pc, "--json")
        self.assertEqual({r["kind"] for r in listed}, {"bash", "agent", "pc"})
        if CONTRACT.parent.is_dir():
            # A .ts file: the mod engine loads only code files, so tests cannot import a .json.
            CONTRACT.write_text("// Written by skills/tail-check/scripts/test_tail_task.py from the real script; do not edit.\n"
                                f"export const contract = {json.dumps({'list': listed, 'show': shown}, indent=2)}\n")


if __name__ == "__main__":
    unittest.main()
