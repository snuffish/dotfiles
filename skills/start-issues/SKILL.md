---
name: start-issues
description: "Use when the user wants to find, pick, claim or start work on open GitHub issues, such as \"check issues\", \"what can I start on\" or \"start issue 747\"."
---

# Start work on GitHub issues

Find open issues nobody is working on, help the user pick, then claim and start them.

## 1. Settle the repo and its rules

- Use the repo the user named, otherwise the current checkout's `origin`. MoonVane is `snuffish-labs/moonvane` (formerly `snuffish/kladler`; old links redirect).
- Read the repo's `AGENTS.md` or `CLAUDE.md` first, above all any section on claiming issues, lanes and merging. Read it from the default branch on GitHub, since a local checkout can be behind. Those rules win over this skill.

## 2. Go straight to the work when the user named issues

If the user gave issue numbers, skip the list. Check each one as in step 3, then go to step 5. If one is closed, claimed or on hold, ask what to do with `AskUserQuestion` before doing anything with it, and go on with the free ones meanwhile.

## 3. Find what is really free

Fetch live data; don't rely on memory or a status page.

Open issues:

```bash
gh api --paginate "repos/OWNER/REPO/issues?state=open&per_page=100" --jq '.[] | select(.pull_request | not) | {number, title, labels: [.labels[].name], assignees: [.assignees[].login]}'
```

Open PRs, with the issues each one says it does:

```bash
gh api --paginate "repos/OWNER/REPO/pulls?state=open&per_page=100" --jq '.[] | {number, title, draft, head: .head.ref, does: [(.body // "") | scan("(?i)(?:fix(?:es|ed)?|close[sd]?|resolve[sd]?|part of):? #[0-9]+")]}'
```

Pushed branches:

```bash
gh api --paginate "repos/OWNER/REPO/branches?per_page=100" --jq '.[].name'
```

Then read the body and comments of every tracking issue and of every issue that looks free. Holds, dependencies and claims made in a comment show up only there.

Sort every issue into one group:

- **Taken:** has the `in progress` label, an open PR that says it does the issue (`Fixes #N`, `Part of #N`), a pushed branch named after it, or a comment that claims it. A PR that only mentions the number doesn't count, and an assignee alone is a hint, not proof. If the repo has a rule for stale claims, apply it.
- **On hold:** the issue, its tracking issue, project memory or the user says not to start yet. Never start these unless the user lifts the hold.
- **Blocked:** depends on an issue or PR that hasn't landed. Name what it waits for.
- **Tracking issue:** list its open steps instead of the issue itself. If every step is closed, suggest closing it.
- **Free:** everything else.

## 4. Show a short list and let the user pick

Order the free issues:

1. Bugs that lose data or break daily use
2. Other bugs and flaky tests
3. The next unfinished step in the current plan
4. Small improvements
5. Large ideas that need a design first

Show every free one, each with its number, a plain-words description, a rough size (small, medium, large) and any file overlap with work in flight. Add one line each for what is taken, on hold and blocked, with numbers only.

Work out a recommended batch of up to three issues that touch different parts of the code, so they can run in parallel without merge conflicts.

Then let the user tick issues with the `AskUserQuestion` tool, in one call. **Every question has `multiSelect: true`, and every option is exactly one issue.**

- With two to four free issues, ask one question: "Which issues should I start?", header `Issues`.
- With more, group them by area into up to four questions of two to four issues each, such as "Which PR review issues should I start?" with header `PR review`. That fits 16 issues. An area with a single free issue joins the closest other area. Put the most important group first, and leave any others in the list above.
- `label`: the number and a few words, such as `#747 Go to file with ⌘P`. Put recommended issues first and end their labels with `(Recommended)`.
- `description`: what the user gets, the rough size, and any overlap with work in flight.
- The tool adds "Other" by itself, so don't add one. If only one issue is free, offer it beside `Not now`.

Start everything the user ticked, across all the questions. Run issues that touch different files in parallel, up to the lane limit, and queue the rest in priority order, unless the user asks for one at a time. Say that order in one line before starting.

Wait for the answer before claiming anything. Always ask when this skill lists issues, even if the repo's rules say to start work without asking: picking is the point of the skill. Skip the question only when the user named the issues or said to just start; then take the recommended batch and say which issues you took.

The issue question must always let the user pick several. If `AskUserQuestion` isn't available, use the session's own question tool only if it supports multiple selection. Never put the issues on a single-choice card or bundle them into preset combinations. Without a multi-select tool, post a numbered list of the free issues, mark the recommended ones, and ask the user to reply with every number they want (such as `1, 3`) and whether to run them in parallel or one at a time (parallel is the default).

## 5. Claim before writing code

Check again right before claiming, because another session may have taken it. Then:

```bash
gh api -X POST repos/OWNER/REPO/issues/N/labels -f 'labels[]=in progress'
```

```bash
gh api -X POST repos/OWNER/REPO/issues/N/assignees -f 'assignees[]=LOGIN'
```

Use the user's own GitHub login (`gh api user --jq .login`). If the label doesn't exist, follow the repo's own convention, or claim with a comment.

## 6. Start the work

- Read the whole issue with its comments and linked work-in-progress branches, and check that main still has the problem.
- Give each issue its own branch from fresh `main`, and its own worktree when several run at once. Run at most three lanes, or the repo's own limit.
- Keep to one issue per PR. Put `Fixes #N` in the PR body.
- An issue too large for one PR gets its design and its split into steps first, the way the repo plans work. Each PR but the last says `Part of #N`.
- Run the repo's full check before marking a PR ready (`npm run check` in MoonVane), then merge the way the repo says. MoonVane uses squash auto-merge through a merge queue.
- File new problems found on the way as new issues; don't widen the PR.

## 7. Finish or let go

- Follow each PR until it has merged. A PR with auto-merge on can still get stuck on a conflict or a failing check.
- If you stop working on an issue, remove the `in progress` label and leave a comment with the branch and what is left.
- End with one line per issue: merged, in review, or stopped and why.
