#!/usr/bin/env python3
"""UserPromptExpansion hook: global flags for any typed `/<skill>`.

- `--help` / `-h`: explain the skill instead of running it.
- `--rec` / `--recommended`: run the skill, answering every question that
  arises with Claude's own recommendation; ask the user only when that is
  impossible.

The skill still expands, so Claude reads the real SKILL.md; this hook only adds
an instruction. A hook cannot rewrite the arguments, so the instruction tells
Claude to drop the flag before the skill parses them. `--help` wins over `--rec`.
"""
import json
import sys

HELP_FLAGS = {"--help", "-h"}
REC_FLAGS = {"--rec", "--recommended"}

HELP_INSTRUCTION = (
    "`--help` was passed to /{name}. Do not execute /{name} and ignore any task, "
    "arguments or steps in the skill text below. Explain how it works, as if "
    "asked 'how does /{name} work?': what it is for, how to call it and its "
    "flags, what it reads and writes, its main steps, and when to use "
    "something else. Read-only, no tool calls beyond reading files the skill "
    "points to. Keep it short."
)

REC_INSTRUCTION = (
    "`{flag}` was passed to /{name}. It is a global flag, not one of the "
    "skill's arguments: remove it before parsing them. Run /{name} as usual, "
    "but whenever a question arises that you would put to the user (the "
    "skill's own questions, AskUserQuestion, a vc card, 'pick rows', 'which "
    "option?', a clarifying or interview question), answer it with your own "
    "recommendation and continue without asking. Only when that is impossible "
    "do you ask the user: you have no grounds for a recommendation, the answer "
    "is a fact only the user knows, or it is a go-ahead that needs explicit "
    "approval (a `/proceed` gate, a commit, push, merge, PR or host write, a "
    "message, a delete). At the end, list each question answered this way, "
    "one line each: the question, the answer, why."
)


def instruction(name, args):
    """The instruction for the flags in `args`, or None when none is set."""
    if HELP_FLAGS.intersection(args):
        return HELP_INSTRUCTION.format(name=name)
    rec = next((a for a in args if a in REC_FLAGS), None)
    if rec:
        return REC_INSTRUCTION.format(name=name, flag=rec)
    return None


def main() -> None:
    try:
        data = json.load(sys.stdin)
    except ValueError:
        return
    if data.get("expansion_type") != "slash_command":
        return
    args = str(data.get("command_args") or "").split()
    text = instruction(data.get("command_name") or "this skill", args)
    if not text:
        return
    print(
        json.dumps(
            {
                "hookSpecificOutput": {
                    "hookEventName": "UserPromptExpansion",
                    "additionalContext": text,
                }
            }
        )
    )


if __name__ == "__main__":
    main()
