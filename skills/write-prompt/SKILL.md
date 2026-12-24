---
name: write-prompt
description: "Use when the user asks for a prompt to run in a fresh Claude session or thread, or asks which model and effort a task needs."
---

# Write a prompt

Write a brief that a fresh session can act on without having seen this conversation. Its value is in what you look up first, so look before you write. Write the prompt only; don't start the work unless the user says so.

## 1. Look things up

Read what applies, and skip what doesn't:

- **The skill or command the prompt will run.** Read its SKILL.md. Leave out what it already says, and note where this repo differs from what it expects (paths, file names, conventions).
- **The repo's rules**: AGENTS.md, CLAUDE.md, and the docs they point to. A fresh session loads the rule files itself, so name only the documents it might miss.
- **Git history**, when the task is about existing code: which files changed most in the period that matters, how long they are, and which recent commits or bugs bear on the task.
- **Work in flight**: open pull requests, issues and branches that touch the same files. Say if the prompt should wait for them.
- **What the user has already decided** in this conversation, in memory or in the project's instructions.

Check every path, number and issue you name. If you couldn't check one, leave it out or tell the user.

If the request can be read in ways that lead to different work, ask one question. Otherwise pick the likely reading and name it outside the prompt.

## 2. Write the prompt

Include only what a fresh session couldn't know or would likely get wrong:

1. **The slash command**, if there is one, alone on the first line.
2. **The goal and why**, in a sentence or two, with the user's own words where they carry the intent.
3. **Where to start**: real files, issues or pages, and what to find out about each. Questions work better than instructions when the answer isn't known yet.
4. **What is decided**, so it isn't reopened, and what is left for the session to choose.
5. **What to deliver**, and how to know that it is done and right.
6. **Limits**: what not to touch, and where to stop and wait for the user.

State the outcome and leave the method to the session. Skip role play, generic advice such as "be thorough", and rules the repo already gives. Give the reason for a limit when it isn't obvious. Don't invent requirements: if you add one of your own, say so outside the prompt.

If the prompt will end up somewhere public, keep client names, private code and personal details out of it.

## 3. Pick model and effort

Recommend one model and one effort level, with one sentence of reason. Use models that are current and that the user has; look them up if you aren't sure. A choice the user has already made for this kind of work wins.

- **Small, clear edits**: a fast model, or low to medium effort.
- **Normal building from a settled plan**: a strong model on high.
- **Open-ended design, architecture, or hard bugs**: the strongest reasoning available, on high or xhigh.
- **Max**: only when the user asks for it.

If planning and building need different settings, say both.

## 4. Answer

In this order, and short:

1. Model and effort, with the reason.
2. When to run it, only if something should finish first.
3. The prompt in one code block, ready to copy. Use a four-backtick fence if the prompt holds code blocks.
4. Any assumption or requirement you added.
5. An offer to start it, if you can from here.
