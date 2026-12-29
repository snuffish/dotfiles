---
name: write-prompt
description: "Use when the user asks for a prompt to run in a fresh Claude session or thread, or asks which model and effort a task needs."
---

# Write a prompt

Write a brief that a fresh session can act on without having seen this conversation. Its value is in what you look up first, so look before you write. Write the prompt only; don't start the work unless the user says so. When the request is a question, or holds one, answer it in the reply too; a prompt alone is not an answer.

## 1. Look things up

Read what applies, and skip what doesn't:

- **The skill or command the prompt will run.** Read its SKILL.md. Leave out what it already says, and note where this repo differs from what it expects (paths, file names, conventions).
- **The repo's rules**: AGENTS.md, CLAUDE.md, and the docs they point to. A fresh session loads the rule files itself, so name only the documents it might miss.
- **Git history**, when the task is about existing code: which files changed most in the period that matters, how long they are, and which recent commits or bugs bear on the task.
- **Work in flight**: open pull requests, issues and branches that touch the same files, and other threads or recent prompts about the same area. Say if the prompt should wait for them, and if it changes something they treat as decided.
- **What it needs to run**: which computer, sign-ins, accounts, tokens and paid services. Check outside requirements in current docs. Whatever the user must do first belongs in the reply, before they start.
- **What the user has already decided** in this conversation, in memory or in the project's instructions.

Check every path, number and issue you name, and that the session can reach each file where it will run. A session on the user's computer may not see a project's shared folder, so say which files must be copied there. If you couldn't check one, leave it out or tell the user.

If the request can be read in ways that lead to different work, ask one question. Otherwise pick the likely reading and name it outside the prompt.

## 2. Write the prompt

Include only what a fresh session couldn't know or would likely get wrong:

1. **The slash command**, if there is one, alone on the first line.
2. **The goal and why**, in a sentence or two, with the user's own words where they carry the intent.
3. **Where to start**: real files, issues or pages, and what to find out about each. Questions work better than instructions when the answer isn't known yet.
4. **What is decided**, so it isn't reopened: only what the user said or a record settles. Put your own choices under a separate heading, **Assumed**, so nobody takes them for the user's. Then say what is left for the session to choose.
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

A recommendation changes nothing by itself. If the work would start in this same session, put the settings in the words you offer for starting it, such as "start on high", and apply them when the user answers with them and you have a way to. If the user only says "start", go ahead on the current settings and say so in one line.

## 4. Answer

In this order, and short:

1. What you found that the user should know: the answer to their question, or the likely cause.
2. What you assumed or added, most far-reaching first. Lead with scope, how long something lasts, and what may happen without asking. These are what the user is most likely to change, so they come before the prompt.
3. What the user must do first, and what should finish first, if anything.
4. Model and effort, with the reason.
5. The prompt. If you can attach a file the user can open, and the prompt is longer than about 200 words, save it as a file and attach it instead of pasting it. Otherwise give it in one code block, ready to copy, with a four-backtick fence if it holds code blocks.
6. An offer to start it, if you can from here, with the exact words to answer.

When the user changes something, update the prompt and say only what changed. Repeat the whole prompt only if it was pasted and they need to copy it again.

When the work starts in another session, hand over the prompt as it was approved, by its file or message rather than retyped. Send the files it names along, and tell the user about anything you add.
