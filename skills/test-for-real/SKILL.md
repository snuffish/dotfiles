---
name: test-for-real
description: Use when the user wants a feature tested for real, by using the built app as a person would, to find odd or wrong behavior that normal tests miss. Also for "real test" or "find real gaps".
---

# Test a feature for real

Use a feature the way a person would over a working day, with the real parts its tests fake, and report where it behaves oddly or wrongly. Find problems; don't fix them. Changing the app midway changes what you are testing.

The feature comes from the user's message. If they named none, ask which one.

## 1. Find out what was never tried

- Read what the user is promised (the guide page), what is deliberate (decision records, the plan) and how it works (the code, and any prompt a model gets).
- Look at what its tests fake: a model, a process, the network, time, a file picker. Those seams are where to look. Don't rerun or extend the suites.
- Read the open issues and earlier real tests of the feature, so you don't report the same thing twice. Start with what the last run couldn't try.
- Write down five to ten questions that only a real run can answer. Every one gets an answer, or a reason it has none.

A deliberate limit is a finding only if it hurts in use.

## 2. Choose where to run it

Run it where the real parts are. If it needs a signed-in account, such as Claude Code, a cloud container usually doesn't have one. Check with one small request first. If nothing real answers, run it on the user's computer through Remote Control, or give the user a brief to run there. Never fall back to stand-ins without saying so.

## 3. Keep the user's things apart

- Build from a separate clone or worktree of the default branch. Leave the user's checkout, uncommitted changes, branches and running apps alone. Note the commit, and stay on it.
- Give the app a new profile folder.
- Work in throwaway repositories with a bare local folder as `origin`: small, but with real code, tests that run, and files that two tasks both want to change.
- Start the app without your own session's environment variables, which can change how it behaves.
- Keep the feature's defaults, since those are what users get.
- The user's own hooks and instructions run too, and are part of real use. When one might be the cause, repeat the run without it before you blame the app.

### In MoonVane

- Drive the built app with Playwright's `_electron`. `tests/smoke` shows how, and how to stub the folder picker.
- Pass `--user-data-dir` with a new folder. That profile has no saved token, so it needs `~/.claude/settings.api-key.json`. If the file is missing, ask the user to add it. Never print it.
- Keep the real `HOME`. `smokeHome()` in `tests/smoke/smoke-app.ts` puts in a placeholder token, so don't use it here.
- Remove the `CLAUDE*` and `ANTHROPIC*` variables of your own session, and set `MOONVANE_DISABLE_FEEDBACK_ISSUE=1`.
- To reach a limit without paying for it, quit the test app and edit its JSON file in the test profile. Say so in the finding.
- The coordinator was tested this way on 2026-12-26: issue #1771 shows the shape of a good report.
- The driver from that run is in this skill's `scripts/`, and does the points above. `<work>` is a short path with the built clone in `<work>/app`:
  - `node scripts/repos.mjs <work>/repos/a [clean]` makes two test repositories. `clean` switches off the user's hooks and instructions in them.
  - `node scripts/start.mjs <work> a <folder>`, in the background, starts the app on the profile `a`. Two or three profiles at once save waiting.
  - `node scripts/send.mjs <work> a '<JavaScript>'` runs a snippet in it, such as `await h.home("…", { coordinate: true }); return await h.st()`. The helpers are in `scripts/helpers.mjs`; `h.crash()` kills the app.
  - `node scripts/log.mjs <work> a <link>` prints what a session's Claude really did. `h.st()` shows each link. Its "running" only means that the session is open; `h.idle(id)` waits for its turn to end. If nothing happens, look in `h.needs()`: a test folder's trust card comes back after each reopen, and `h.trust()` answers it.
- To crash at an exact moment, have the snippet watch the disk and call `h.crash()` when the file appears.
- A click while a card is still drawing can be lost. Look at a screenshot before you call a dead button a bug. "Element is inert" means that a sheet is open on top; Escape closes it.

## 4. Use it, then go off the path

First do whole pieces of work from the first step to the last. Then try what fits the feature:

- **One more thing after it was done.** Ask for a follow-up when the work is finished.
- **Undo in the middle.** Cancel or take back while it is acting, not only before or after.
- **Behind its back.** Change, move or delete what it relies on, outside the app.
- **A bad moment.** Quit, and separately kill, the app during each kind of waiting and working. Then reopen it.
- **Several at once.** Things that end together, conflict, or wait in a queue.
- **Loose words.** Vague, conditional, contradictory and mistyped messages, in the languages the user writes, and a change of mind halfway.
- **A long day.** Many turns, a compacted conversation, old facts.
- **What it says against what is so.** Compare each claim and each place on screen with git, the files and the processes.
- **What is just annoying.** Noise, unclear waiting, a dead end with no button.

Look at the screen as well as the state.

## 5. Make each finding hold

- Try it again and give a rate, such as "3 of 5". Mark what you saw only once.
- Keep the evidence: screenshots, logs, transcripts and state files.
- Say whether the cause is the model, the prompt, the code or the design, and why today's tests miss it.

## 6. Report

- File one tracking issue, linked to the feature's own, with a sub-issue per problem: steps, expected, what happened, rate, likely cause with file and line, the test that would catch it, and any design choice the fix needs.
- Order them by harm: lost work or acting without permission, then false statements, then confusion.
- In the tracking issue, also list what worked, and what you couldn't try and why.
- Send the user the five worst, anything that can hit them in daily use now, and the link.

It is done when at least one full piece of work ran from start to end, the app was quit and reopened once, and every question from step 1 has its answer or reason.

## Limits

- Nothing leaves the computer except the issues. Push only to the local `origin`, and stay signed out of other services unless the user says otherwise.
- Check whether the repository is public. If it is, keep tokens, email addresses, home paths and other projects' content out of issues, and don't attach screenshots that show them.
- Real runs use the user's own plan. Leave spending limits on, use a cheaper model where the model isn't what you test, and pause when the 5-hour window reaches 80%.
- Afterwards remove the test repositories, profile and clone. Say where evidence and transcripts are still kept.
