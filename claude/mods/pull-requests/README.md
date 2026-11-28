# pull-requests

A Claude Code mod for GR.PRIIS: the branch's Azure DevOps pull request in one row above the prompt, and a **Next** button
that puts the usual next command in the prompt. It never runs anything itself: you press Enter.

```
▴ !1234 · CI ✓ · #40001 · ✎21                 21 uncommitted files [Next: /commit]
```

`▴` (or `/pull-requests`) opens the details above the row: title and target, state and merge status, description length
against the 4000-character cap, each build, open and resolved threads, reviewers and votes, linked work items (and a
missing `Resolved: #` line), the branch's commits, uncommitted and unpushed work, how far it is behind main, and whether its
upstream is its own branch. `/pull-requests refresh` re-reads without toggling.

## The /prs pane

`/prs` opens a **Pull requests** side pane for the whole repository, not only this branch:

- **List**: each PR is a rounded card: id and title (press it to open), one pill for its most urgent state (MERGED,
  CONFLICT, ● THIS BRANCH, DRAFT, REVIEW, REJECTED, WAITING, APPROVED), author, age and labels, the votes by kind
  (`✓2 ⏸1 ✗1 ◌1`) and, once you have opened it, its open threads. Tabs Active, Mine (PRs you created), Review (someone
  else's PR you have not voted on yet) and Completed, each with its count; label chips (`#Frontend`) filter the tab, press
  again to clear; Hide drafts. A strip above the cards counts what waits on you (`◆ 4 to review`, which opens Review,
  `✗ 1 conflict`, `◌ 2 drafts`). ▴ Up / ▾ Down page through a list longer than the pane (a pane cannot scroll).
- **Overview** (press a PR): ‹ › step to the tab's previous or next PR; pills for state, conflicts and CI; branches,
  author, age and labels; then cards: PRIIS checks (conflicts, a failed build, no linked work item or no `Resolved: #`
  line, a description over 4000 characters, a draft without CI); every policy and build with a pass bar (`▰▰▰▱ 3/4`) and
  required ones marked; reviewers with vote chips, and open and resolved threads; linked work items; the description,
  paged, with a bar for its 4000-character budget.
- **Buttons** only fill the prompt: Review (`/priis-review !<id>`), Threads (`/pr-feedback-review !<id>`), Overview
  (`/pr-overview <id>`), Fix CI (`/pr-fix-pipeline <url>`, only when a build failed), Polish (`/pr-polish <id>`) and
  Describe (`/pr-desc`, only for this checkout's branch). Nothing changes on Azure DevOps until you press Enter.

The list is read when the pane opens and on ↻; while the pane is shown, the header says how old the read is and the list
is read again once it is two minutes old (checked every minute, stopped when the pane closes). A PR's detail is read when
you open it. Your user id for
Mine and Review comes from `connectionData` once per session.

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

- az, for `/prs`: `repos pr list --status active|completed` (the list), `repos pr show` plus the policy, work-item and
  thread reads above (a PR's detail), and `az rest` on `https://dev.azure.com/<org>/_apis/connectionData` (your user id).

The band shows only when `origin` is an Azure DevOps repository named in `REPOSITORIES` (`GR.PRIIS`) and the branch is not
main. An az failure shows as one line (`az: not signed in (az login)`) instead of an empty band.

## Develop

```sh
claude plugin validate .   # type-checks the hooks against the engine
claude plugin test .       # tests/*.test.ts(x) on the engine's own kit
```

Function hooks are early access: Claude Code loads the mod only with `CLAUDE_CODE_ENABLE_FUNCTION_HOOKS=1`.
