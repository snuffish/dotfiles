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
  (`✓2 ⏸1 ✗1 ◌1`), CI (`CI ✓`), linked work items and open threads, a target other than main (`→ release/2.11`). Tabs
  Active, Mine (PRs you created), Review (someone else's PR you have not voted on yet), Completed and Abandoned, each with
  its count; a filter box (`!id`, title, branch, author, label); the eight most used label chips (`#Frontend`) filter the
  tab, press again to clear; Hide drafts. `● This branch: !<id> Open` jumps to this checkout's PR. A strip above the cards
  counts what waits on you (`◆ 4 to review`, which opens Review, `✗ 1 conflict`, `◌ 2 drafts`). ▴ Up / ▾ Down page
  through a list longer than the pane. `+ New PR` and `⚙` (thread filters and Complete defaults, kept in the mod's store).
- **Detail** (press a PR): ‹ › step to the tab's previous or next PR; title, branches with `Switch cmd` (copies
  `git fetch origin && git switch <branch>`), pills for state, conflicts and CI. Tabs:
  - **Overview**: PRIIS checks, each with a **Fix** where one exists (missing area labels, the `Resolved: #` line, a bare
    "PO" in the description); policies and builds with a pass bar, **Logs** on a failed
    build (failed steps, their issues and the last 40 log lines) and **Re-queue**; reviewers by vote; linked work items with
    their state (changeable) and **Link / Create task**; the description as Markdown, with ✎ Edit.
  - **Threads**: open, resolved or all; AI-review, system and coverage-bot threads hidden by preference; replies fold
    under the first comment; per thread a status select, **Reply** and **Show file**; `+ Comment` starts a general thread.
  - **Files**: the changed files of the PR's merge commit with `+/-` counts; press one for its diff (up to 1500 lines) with
    the threads on its lines inline, and `+ Comment` on a line.
  - **Commits**: the PR's commits; press a sha to copy it.
- **Writes**: Vote, Publish / Mark as draft (publishing a PR with no work item opens the work-item form first; press again
  to publish anyway), Labels…, Set or clear auto-complete, Complete… (merge strategy, delete the source branch, complete
  the work items; PRIIS default squash), Abandon…, Reactivate…, ✎ title and description, thread replies, new threads and
  status, Re-queue, work-item link, state and new Task, and New PR (prefilled from the branch: `#<id>: <title>`, the PR
  template with its classification, area labels, the work item, draft by default; a Push button for a branch with no
  upstream yet). Waiting for reviewer is a label toggle. **Every write shows a Confirm card that says what it will do; nothing is sent until you press Confirm.**
- **Prompt buttons** only fill the prompt: Priis-review (`/priis-review !<id>`), Pr-fix-pipeline (`/pr-fix-pipeline <url>`),
  Agent-skill-retro (`/priis-agent-retro !<id>`), Triage threads (`/pr-feedback-review !<id>`), Polish PR
  (`/pr-polish <id>`) and PR overview (`/pr-overview <id>`). Copy context puts the PR's facts on the clipboard.

The list is read when the pane opens and on ↻; while the pane is shown, the header says how old the read is and the list
is read again once it is two minutes old (checked every 20 seconds, stopped when the pane closes). Its CI, work-item and
thread badges come from one REST read per PR. A PR's detail is read when you open it, and again every 20 seconds while a
build runs. Your user id for Mine, Review and votes comes from `connectionData` once per session.

Not ported from the Antigravity browser: staged (unsent) draft comments, the iteration selector, Git Compare, an ADO
override (the `origin` remote decides), adding or removing reviewers, bypassing a policy and Generate new tests.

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

The band only reads, from `hooks/commands.ts`:

- git, in the repo root: `rev-parse`, `remote get-url origin`, `symbolic-ref`, `status --porcelain`, `rev-list --count`
  against the upstream and `origin/main`, `merge-base --is-ancestor <PR head> HEAD`. Every 20 seconds, after each turn and
  after a Bash call that changes the branch.
- az, against `https://dev.azure.com/<org>`: `repos pr list --source-branch`, `repos pr show` (the full description:
  `pr list` cuts it at 400 characters), `repos pr policy list`, `repos pr work-item list`, `devops invoke` for the threads.
  On a new branch, after `git push` or an `az repos|pipelines|boards|devops` call, every minute while a build runs, otherwise
  every five minutes.

The `/prs` pane reads with:

- az: `repos pr list --status active|completed|abandoned` (the list), `repos pr show` plus the policy, work-item and
  thread reads above (a PR's detail), and `az rest` on `https://dev.azure.com/<org>/_apis/connectionData` (your user id).
- `az account get-access-token` for an Azure DevOps token (kept in memory until two minutes before it expires), then REST
  on `https://dev.azure.com/<org>` (api-version 7.1, `hooks/ado.ts` › `urls`): the repository, each PR's threads, policy
  evaluations and work items (the list badges), build timelines and logs, and WIQL plus `wit/workitems` for the
  work-item search (an id, a title, or the active sprint's skill-gaps story for a skill-gap PR).
- git, in the repo root (`hooks/ado.ts` › `gitPr`): `fetch --no-tags origin refs/pull/<id>/merge` when a PR opens, then
  `diff --name-status` / `--numstat` / per-file `diff` between the merge commit's first parent and itself, and `log` of its
  second parent's commits; for New PR, `diff --name-only origin/main...HEAD` (area labels) and
  `show HEAD:docs/pull_request_template.md`. The fetch writes only `FETCH_HEAD`, never your branch.

It writes only after you press Confirm, from `hooks/writes.ts` › `runWrite`: REST `PUT` reviewers (vote), `PATCH` the
pull request (draft, title, description, auto-complete, complete with the source commit it just read, abandon,
reactivate), `POST`/`DELETE` labels, `POST` threads and comments, `PATCH` a thread's status, `PATCH` a policy evaluation
(re-queue), `PATCH` work items (PR link, state) and `POST` a new Task, `POST` a new pull request; and `git push -u origin
<branch>` from New PR's Push. Publishing or linking also moves the linked work items' state
(`Pull Request` once published, `Active` for a draft).

The band shows only when `origin` is an Azure DevOps repository named in `REPOSITORIES` (`GR.PRIIS`) and the branch is not
main. An az failure shows as one line (`az: not signed in (az login)`) instead of an empty band.

## Develop

```sh
claude plugin validate .   # type-checks the hooks against the engine
claude plugin test .       # tests/*.test.ts(x) on the engine's own kit
```

Function hooks are early access: Claude Code loads the mod only with `CLAUDE_CODE_ENABLE_FUNCTION_HOOKS=1`.
