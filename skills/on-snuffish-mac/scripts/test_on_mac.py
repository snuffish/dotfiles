#!/usr/bin/env python3
"""Unit tests for on_mac.py: the Mac target on top of on_pc.py. ssh is mocked."""

from __future__ import annotations

import io
import os
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import on_mac  # noqa: E402

on_pc = on_mac.on_pc


def done(stdout: str = "", rc: int = 0, stderr: str = "") -> subprocess.CompletedProcess:
    return subprocess.CompletedProcess([], rc, stdout, stderr)


class Base(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.addCleanup(self.tmp.cleanup)
        self.addCleanup(on_pc.configure, on_pc.PC)
        on_pc.configure(on_mac.MAC)
        patcher = mock.patch.object(on_pc, "LOCAL_ROOT", self.root / "runs")
        patcher.start()
        self.addCleanup(patcher.stop)

    def call(self, *argv: str) -> tuple[int, str, str]:
        out, err = io.StringIO(), io.StringIO()
        with redirect_stdout(out), redirect_stderr(err):
            rc = on_mac.main(list(argv))
        return rc, out.getvalue(), err.getvalue()


class TestTarget(Base):
    def test_help_text_names_the_mac(self) -> None:
        desc = on_pc.parser().description
        self.assertIn("ON_MAC_HOST", desc)
        self.assertNotIn("ON_PC_HOST", desc)

    def test_default_host_and_override(self) -> None:
        with mock.patch.dict(os.environ, {}, clear=True):
            self.assertEqual(on_pc.host(), "christoffers-macbook-pro")
        with mock.patch.dict(os.environ, {"ON_MAC_HOST": "mac-test", "ON_PC_HOST": "pc-test"}):
            self.assertEqual(on_pc.host(), "mac-test")

    def test_remote_commands_get_homebrew_on_path(self) -> None:
        self.assertEqual(on_pc.ssh_argv("tmux ls")[-1], "export PATH=/opt/homebrew/bin:$PATH COPYFILE_DISABLE=1; tmux ls")

    def test_follow_command_gets_homebrew_too(self) -> None:
        # execvp is mocked, so cmd_tail falls through to the plain tail; run stops it there.
        with mock.patch.object(on_pc.os, "execvp") as ex, \
                mock.patch.object(on_pc, "run", return_value=done(rc=1)):
            self.call("tail", "r1", "-f")
        remote_cmd = ex.call_args.args[1][-1]
        self.assertTrue(remote_cmd.startswith("export PATH=/opt/homebrew/bin:$PATH COPYFILE_DISABLE=1; tail -n 40 -F"))
        self.assertIn("tmux has-session -t onmac-r1", remote_cmd)

    def test_roots_and_dest_use_mac_skill_name(self) -> None:
        self.assertEqual(on_pc.REMOTE_ROOT, ".cache/on-snuffish-mac")
        with mock.patch.object(on_pc, "run", return_value=done("/x/GR.PRIIS/.git\n")):
            dest = on_pc.default_dest("r1")
        self.assertEqual(dest, on_pc.ARTIFACT_ROOT / "GR.PRIIS" / "on-snuffish-mac" / "r1")

    def test_run_script_uses_mac_env_and_identity(self) -> None:
        script = on_pc.run_script("shell", None)
        self.assertIn('export ONMAC_RUN="$RUN" ONMAC_OUT="$RUN/out"', script)
        self.assertIn("-c user.name=on-mac -c user.email=on-mac@local commit", script)
        self.assertNotIn("ONPC", script)

    def test_prompt_has_mac_rules_brief_and_task(self) -> None:
        prompt = on_pc.build_prompt("list the simulators")
        self.assertIn("You run headless on Christoffers-MacBook-Pro", prompt)
        self.assertIn("$ONMAC_OUT", prompt)
        self.assertIn("You are a sub-agent.", prompt)
        self.assertTrue(prompt.rstrip().endswith("Task:\nlist the simulators"))

    def test_setup_error_names_mac_script(self) -> None:
        rc, _, err = self.call("fetch", "nope")
        self.assertEqual(rc, 2)
        self.assertTrue(err.startswith("on_mac: unknown run id"))


class TestStartAndPush(Base):
    def test_start_uses_onmac_session_and_mac_sha(self) -> None:
        calls: list[str] = []

        def fake_run(argv, **kw):
            calls.append(argv[-1])
            return done("abc1234\n" if "rev-parse" in argv[-1] else "")

        with mock.patch.object(on_pc, "run", side_effect=fake_run), mock.patch.object(on_pc, "upload"):
            rc, out, _ = self.call("start", "--kind", "shell", "--dest", str(self.root / "d"), "--", "sw_vers")
        self.assertEqual(rc, 0)
        self.assertIn("tmux new-session -d -s onmac-", calls[1])
        self.assertIn("'zsh -l $HOME/.cache/on-snuffish-mac/", calls[1])
        self.assertIn("mac_terminal_sha=abc1234", out)

    def test_push_prints_continue_on_the_mac(self) -> None:
        art = self.root / "art" / "Repo"
        art.mkdir(parents=True)
        (art / "x-handoff-sfx.md").write_text(f"/proceed {Path.home()}/.cache/x-handoff-sfx.md\n")

        def fake_run(argv, **kw):
            cmd = argv[-1]
            if cmd.endswith('printf %s "$HOME"'):
                return done("/Users/mac")
            if "rev-parse --abbrev-ref" in cmd:
                return done("main\n")
            if argv[:2] == ["git", "rev-parse"]:
                return done(f"{Path.home()}/Projects/Repo/.git\n")
            return done()

        staged: dict[str, bytes] = {}

        def fake_tar(local, remote_cmd, stdin=None):
            stage = Path(local[2])
            staged.update({p.name: p.read_bytes() for p in stage.iterdir()})

        with mock.patch.object(on_pc, "ARTIFACT_ROOT", self.root / "art"), \
                mock.patch.object(on_pc, "run", side_effect=fake_run), \
                mock.patch.object(on_pc, "pipe_tar", side_effect=fake_tar):
            rc, out, err = self.call("push-artifacts", "sfx")
        self.assertEqual(rc, 0, err)
        self.assertEqual(staged["x-handoff-sfx.md"], b"/proceed /Users/mac/.cache/x-handoff-sfx.md\n")
        self.assertIn("mac checkout ~/Projects/Repo on main", out)
        self.assertIn("continue on the Mac: /proceed /Users/mac/.cache/agent-artifacts/Repo/x-handoff-sfx.md", out)


if __name__ == "__main__":
    unittest.main()
