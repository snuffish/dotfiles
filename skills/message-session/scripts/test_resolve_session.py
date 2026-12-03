#!/usr/bin/env python3
"""Unit tests for resolve_session.py; the sessions folder is a temp dir. Fake ids only."""

from __future__ import annotations

import io
import json
import os
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import resolve_session  # noqa: E402

LIVE = "11111111-aaaa-4bbb-8ccc-222222222222"
DEAD = "33333333-aaaa-4bbb-8ccc-444444444444"
TWIN = "11111111-ffff-4bbb-8ccc-555555555555"
DEAD_PID = 999_999_999


class ResolveSessionTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.folder = Path(self.tmp.name)
        env = mock.patch.dict(os.environ, {"CLAUDE_SESSIONS_DIR": str(self.folder)})
        env.start()
        self.addCleanup(env.stop)
        self.addCleanup(self.tmp.cleanup)

    def write(self, pid: int, session_id: str, **extra: object) -> None:
        data = {"pid": pid, "sessionId": session_id, "cwd": "/fake/repo", "status": "idle", **extra}
        (self.folder / f"{pid}.json").write_text(json.dumps(data), encoding="utf-8")

    def run_main(self, *args: str) -> tuple[int, str, str]:
        out, err = io.StringIO(), io.StringIO()
        with redirect_stdout(out), redirect_stderr(err):
            code = resolve_session.main(list(args))
        return code, out.getvalue(), err.getvalue()

    def test_full_id_of_a_live_session_prints_its_name_and_pane(self) -> None:
        self.write(os.getpid(), LIVE, name="· fake title", tmux="S:@0.%1")
        code, out, _ = self.run_main(LIVE)
        self.assertEqual(code, 0)
        self.assertIn("name: · fake title", out)
        self.assertIn("tmux: S:@0.%1", out)
        self.assertTrue(out.startswith("result: live\n"))

    def test_a_unique_prefix_resolves_like_the_full_id(self) -> None:
        self.write(os.getpid(), LIVE, name="fake")
        code, out, _ = self.run_main(LIVE[:13].upper())
        self.assertEqual(code, 0)
        self.assertIn(f"sessionId: {LIVE}", out)

    def test_a_prefix_shared_by_two_sessions_lists_both(self) -> None:
        self.write(os.getpid(), LIVE, name="one")
        self.write(os.getppid(), TWIN, name="two")
        code, out, _ = self.run_main(LIVE[:8])
        self.assertEqual(code, 2)
        self.assertTrue(out.startswith("result: ambiguous\n"))
        self.assertIn(LIVE, out)
        self.assertIn(TWIN, out)

    def test_an_exact_id_wins_over_a_longer_id_it_prefixes(self) -> None:
        self.write(os.getpid(), LIVE, name="exact")
        self.write(os.getppid(), LIVE + "-x", name="longer")
        code, out, _ = self.run_main(LIVE)
        self.assertEqual(code, 0)
        self.assertIn("name: exact", out)

    def test_a_session_whose_process_is_gone_has_ended(self) -> None:
        self.write(DEAD_PID, DEAD, name="gone")
        code, out, _ = self.run_main(DEAD)
        self.assertEqual(code, 3)
        self.assertTrue(out.startswith("result: ended\n"))

    def test_an_unknown_id_is_not_found(self) -> None:
        self.write(os.getpid(), LIVE)
        code, out, _ = self.run_main(DEAD)
        self.assertEqual(code, 4)
        self.assertTrue(out.startswith("result: not-found\n"))

    def test_a_session_without_a_name_says_so(self) -> None:
        self.write(os.getpid(), LIVE)
        code, out, _ = self.run_main(LIVE)
        self.assertEqual(code, 0)
        self.assertIn("name: (none)", out)

    def test_a_broken_file_is_skipped(self) -> None:
        (self.folder / "1.json").write_text("{not json", encoding="utf-8")
        self.write(os.getpid(), LIVE, name="fake")
        code, _, _ = self.run_main(LIVE)
        self.assertEqual(code, 0)

    def test_a_prefix_shorter_than_eight_characters_is_refused(self) -> None:
        code, out, _ = self.run_main(LIVE[:7])
        self.assertEqual(code, 2)
        self.assertTrue(out.startswith("result: too-short\n"))
        self.assertIn("at least 8", out)

    def test_no_argument_prints_the_usage(self) -> None:
        code, _, err = self.run_main()
        self.assertEqual(code, 2)
        self.assertIn("Usage", err)


if __name__ == "__main__":
    unittest.main()
