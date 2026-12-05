#!/usr/bin/env python3
"""Tests for skill-flags.py. Run: python3 -I claude/test_skill_flags.py"""
import importlib.util
import io
import json
import pathlib
import unittest
from unittest import mock

SPEC = importlib.util.spec_from_file_location("skill_flags", pathlib.Path(__file__).with_name("skill-flags.py"))
flags = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(flags)


def run_main(payload):
    out = io.StringIO()
    with mock.patch("sys.stdin", io.StringIO(json.dumps(payload))), mock.patch("sys.stdout", out):
        flags.main()
    return out.getvalue()


def expansion(args, name="suggestion", kind="slash_command"):
    return {"expansion_type": kind, "command_name": name, "command_args": args}


class Instruction(unittest.TestCase):
    def test_rec_and_recommended(self):
        for flag in ("--rec", "--recommended"):
            text = flags.instruction("plan", ["--review", flag, "x"])
            self.assertIn(f"`{flag}` was passed to /plan", text)
            self.assertIn("answer it with your own recommendation", text)

    def test_rec_asks_when_impossible(self):
        text = flags.instruction("commit", ["--rec"])
        self.assertIn("Only when that is impossible do you ask the user", text)
        self.assertIn("no grounds for a recommendation", text)
        self.assertIn("`/proceed` gate", text)

    def test_help_wins_over_rec(self):
        for args in (["--rec", "--help"], ["-h", "--recommended"]):
            text = flags.instruction("plan", args)
            self.assertIn("Do not execute /plan", text)
            self.assertNotIn("own recommendation", text)

    def test_only_exact_tokens(self):
        for args in ([], ["--recursive"], ["--rec=yes"], ["rec"], ["--reco"], ["fix", "--record"]):
            self.assertIsNone(flags.instruction("x", args), args)


class Main(unittest.TestCase):
    def test_emits_additional_context(self):
        out = json.loads(run_main(expansion("--rec how do I cache this?")))
        hook = out["hookSpecificOutput"]
        self.assertEqual(hook["hookEventName"], "UserPromptExpansion")
        self.assertIn("/suggestion", hook["additionalContext"])

    def test_help_still_works(self):
        out = json.loads(run_main(expansion("--help")))
        self.assertIn("Explain how it works", out["hookSpecificOutput"]["additionalContext"])

    def test_silent_without_flag_or_for_other_expansions(self):
        self.assertEqual(run_main(expansion("plain args")), "")
        self.assertEqual(run_main(expansion("--rec", kind="mcp_prompt")), "")
        self.assertEqual(run_main({"expansion_type": "slash_command"}), "")

    def test_bad_stdin_is_silent(self):
        out = io.StringIO()
        with mock.patch("sys.stdin", io.StringIO("not json")), mock.patch("sys.stdout", out):
            flags.main()
        self.assertEqual(out.getvalue(), "")


if __name__ == "__main__":
    unittest.main()
