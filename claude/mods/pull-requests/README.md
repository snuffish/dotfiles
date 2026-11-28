# pull-requests

A Claude Code mod for GR.PRIIS: the branch's Azure DevOps pull request in one row above the prompt, and a **Next** button
that puts the usual next command in the prompt. It never runs anything itself: you press Enter.

```
▴ !19235 · CI ✓ · #31438 · ✎21                 21 uncommitted files [Next: /commit]
```

`▴` (or `/pull-requests`) opens the details above the row: title and target, state and merge status, description length
against the 4000-character cap, each build, open and resolved threads, reviewers and votes, linked work items (and a
missing `Resolved: #` line), the branch's commits, uncommitted and unpushed work, how far it is behind main, and whether its
upstream is its own branch. `/pull-requests refresh` re-reads without toggling.

## Next step

The first unmet step wins, in the order the PRs here go:

| State | Next |
| --- | --- |
| PR completed or abandoned | warning only: do not push here |
| PR head has commits this checkout lacks | ask before pushing |
| uncommitted files, unpushed commits, never pushed | `/commit` |
| pushed, no PR | create a draft PR, then `/pr-desc` |
| merge conflicts | `/resolve-conflicts main` |
| a build failed | `/pr-fix-pipeline <PR url>` |
| no linked work item | link one (CLAUDE.local.md › *Every PR has a work item*) |
| draft with no CI, or CI on an older head | queue the CI builds (a draft gets none by itself) |
| open reviewer threads | `/pr-feedback-review !<id>` |
| CI running | wait |
| draft, green, no open threads | `/pr-desc`, then publish |
| published | in review / approved |

## What it runs

Only reads, from `hooks/commands.ts`:

- git, in the repo root: `rev-parse`, `remote get-url origin`, `symbolic-ref`, `status --porcelain`, `rev-list --count`
  against the upstream and `origin/main`, `merge-base --is-ancestor <PR head> HEAD`. Every 20 seconds, after each turn and
  after a Bash call that changes the branch.
- az, against `https://dev.azure.com/<org>`: `repos pr list --source-branch`, `repos pr show` (the full description:
  `pr list` cuts it at 400 characters), `repos pr policy list`, `repos pr work-item list`, `devops invoke` for the threads.
  On a new branch, after `git push` or an `az repos|pipelines|boards|devops` call, every minute while a build runs, otherwise
  every five minutes.

The band shows only when `origin` is an Azure DevOps repository named in `REPOSITORIES` (`GR.PRIIS`) and the branch is not
main. An az failure shows as one line (`az: not signed in (az login)`) instead of an empty band.

## Develop

```sh
claude plugin validate .   # type-checks the hooks against the engine
claude plugin test .       # tests/*.test.ts(x) on the engine's own kit
```

Function hooks are early access: Claude Code loads the mod only with `CLAUDE_CODE_ENABLE_FUNCTION_HOOKS=1`.
