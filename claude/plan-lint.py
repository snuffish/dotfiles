#!/usr/bin/env python3
"""PostToolUse hook: checks a just-written implementation plan against /plan › §2 Style (~/.claude/CLAUDE.md › Plans),
and a just-written handoff for session-scoped paths only (claude/rules/handoffs.md › Portable to a new session).

Both reach disk through Write/Edit, or through Bash when artifact-protocol › Claim publishes a scratchpad draft (the
command names the target and prints the path it wrote). Only files modified in the last two minutes are checked, so
reading an old one doesn't nag. On a breach it adds a reminder to the conversation; it never blocks and always exits 0.
"""

import json
import os
import re
import sys
import time

PLAN_PATH = re.compile(r"[^\s'\"`()<>]*(?:implementation_plan|-handoff)-[^\s'\"`()<>]*")
FRESH_SECONDS = 120
MAX_BULLET_WORDS = 25
MAX_PROSE_WORDS = 15
SKIP_PREFIXES = ("#", "|", ">", "<!--", "**Status", "**Suffix", "**Inputs", "**Review")
# Session-scoped locations a fresh `/proceed` session cannot read (/plan › §1 Style › Portable to a new session).
SESSION_PATH = re.compile(r"<scratchpad>|(?<![\w.~-])(?:/private)?/tmp/")
# The vc session folder sits beside <suffix>/, so `on-snuffish-pc` › *Hand work over* leaves it behind
# (/plan › Case B step 2 › *Agreed mockup in the inputs*).
VC_SESSION_PATH = re.compile(r"(?<![\w-])\.visual-companion/")
# A Proposed Changes entry (/plan › §1 Skeleton: `[NEW|MODIFY|DELETE] <path>`).
CHANGE_LINE = re.compile(r"\s*-\s*\[(?:NEW|MODIFY|DELETE)\]")


def candidate_paths(event):
    tool_input = event.get("tool_input") or {}
    if event.get("tool_name") in ("Write", "Edit", "MultiEdit"):
        path = tool_input.get("file_path") or ""
        return [path] if PLAN_PATH.fullmatch(os.path.basename(path)) else []
    response = event.get("tool_response")
    output = "\n".join(str(response.get(key) or "") for key in ("stdout", "stderr")) if isinstance(response, dict) else ""
    found = PLAN_PATH.findall(str(tool_input.get("command") or "") + "\n" + output)
    return [os.path.expanduser(path if path.endswith(".md") else path + ".md") for path in found]


def session_path_problems(lines):
    problems = []
    for number, line in enumerate(lines, start=1):
        if SESSION_PATH.search(line):
            problems.append(f"L{number}: session-scoped path, gone in a new session; copy it under "
                            f"<artifact-dir>/<suffix>/: {line.strip()[:60]}")
        elif VC_SESSION_PATH.search(line):
            problems.append(f"L{number}: vc session folder, left behind on a hand-over; copy it to "
                            f"<artifact-dir>/<suffix>/vc-<id8>/ and cite it there: {line.strip()[:60]}")
    return problems


def inline_review_problems(lines):
    """`fan-out` › *Review lenses* › *Inline threshold*: inline only for a plan whose Proposed Changes names one file."""
    review = next((line for line in lines if line.startswith("**Review")), "")
    files = sum(1 for line in lines if CHANGE_LINE.match(line))
    if "inline" not in review.lower() or files <= 1:
        return []
    return [f"**Review:** says inline review, but Proposed Changes names {files} files; run the three review "
            f"lenses (fan-out › Review lenses), or write \"`/plan --review` of this revision pending\""]


def is_handoff(path):
    return "implementation_plan-" not in os.path.basename(path)


def problems_in(text):
    lines = text.splitlines()
    problems = []
    headings = [line for line in lines if line.startswith("## ")]
    if not headings or "Open Questions" not in headings[-1]:
        problems.append(f"the last section is {headings[-1] if headings else 'missing'!r}; Open Questions must be last")

    start = next((i for i, line in enumerate(lines) if line.startswith("## ") and "Open Questions" in line), None)
    if start is not None:
        blocks = []
        for line in lines[start + 1:]:
            if line.startswith("## "):
                break
            if re.match(r"(\d+\.|-)\s", line):  # a top-level question; indented lines belong to it
                blocks.append([line])
            elif blocks:
                blocks[-1].append(line)
        problems += [f"question without a Rec: {block[0].strip()[:80]}" for block in blocks
                     if not re.search(r"\*\*rec|\brec:", " ".join(block), re.IGNORECASE)]

    problems += session_path_problems(lines)
    problems += inline_review_problems(lines)

    in_code = False
    for number, line in enumerate(lines, start=1):
        if line.startswith("```"):
            in_code = not in_code
        if in_code or not line.strip() or line.lstrip().startswith(SKIP_PREFIXES):
            continue
        words = len(re.sub(r"`[^`]*`", "x", line).split())
        bullet = re.match(r"\s*(-|\d+\.)\s", line)
        if words > (MAX_BULLET_WORDS if bullet else MAX_PROSE_WORDS):
            kind = "bullet" if bullet else "prose line"
            problems.append(f"L{number}: {kind} of {words} words; use fragments or sub-bullets: {line.strip()[:60]}")
    return problems


def main():
    event = json.load(sys.stdin)
    now = time.time()
    reports = []
    for path in dict.fromkeys(candidate_paths(event)):
        if not path.endswith(".md") or not os.path.isfile(path) or now - os.path.getmtime(path) > FRESH_SECONDS:
            continue
        with open(path, encoding="utf-8") as artifact:
            text = artifact.read()
        problems = session_path_problems(text.splitlines()) if is_handoff(path) else problems_in(text)
        if problems:
            shown = problems[:8] + ([f"… {len(problems) - 8} more"] if len(problems) > 8 else [])
            reports.append(f"{path}:\n- " + "\n- ".join(shown))
    if not reports:
        return
    reminder = ("Plan and handoff check (/plan › §2 Style; claude/rules/handoffs.md: a fresh session must be able to "
                "read every path). Fix these before presenting it:\n" + "\n".join(reports))
    print(json.dumps({"hookSpecificOutput": {"hookEventName": "PostToolUse", "additionalContext": reminder}},
                     ensure_ascii=False))


if __name__ == "__main__":
    try:
        sys.stdout.reconfigure(encoding="utf-8")
        sys.stdin.reconfigure(encoding="utf-8")
        main()
    except Exception:  # a reminder hook must never break a tool call
        pass
    sys.exit(0)
