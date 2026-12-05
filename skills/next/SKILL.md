---
name: next
description: Manual for the next steps and guidance on what to do after completing a task or reaching a milestone.
disable-model-invocation: true
---

What's next? This skill provides guidance on what to do after completing a task or reaching a milestone. It helps you plan your next steps, set new goals, and continue progressing in your work or personal development.

If multiple options exist, let the user pick one or more: `AskUserQuestion` with `multiSelect: true` in Claude Code, `ask_question` with multiple selection in Antigravity, or a numbered list that takes several numbers. Do the picked steps in the order they depend on each other (a commit or push last), and say that order in one line before starting.
