---
name: branch-cleanup
description: "Deletes your dormant branches in a repo, locally and on origin: lists every branch you own by group (landed, PR abandoned, covered by another branch, unique work), asks once which groups to delete and where, then deletes them with a name→SHA backup. Never touches someone else's branch, an active PR, a PR's target or a checked-out branch."
argument-hint: "[<repo path>...]"
disable-model-invocation: true
---

# Skill: `/branch-cleanup` — Delete Your Dormant Branches

Sorts each local and `origin` branch of a repo into a group, shows the list, and deletes only the groups the user approves. `scripts/branch_cleanup.py` does the sorting and the deletion; the agent's part is the list, the judgment on unique work, and the one question.

---

## Modules

Paths are relative to this skill's real folder. Run `realpath` on the skill's base directory once (it may be a symlink), then resolve each path from there. If any Module cannot be read, stop and report the path. Do not continue without it.

Read these before step 1:
- `../_modules/core.md`
- `../_modules/outward-writes.md`

Read this only when its step runs:
- `../_modules/pr-host.md`: Step 1, when the script prints `PR_FETCH_FAILED`

- `<script>` is `python3 -I <skill-dir>/scripts/branch_cleanup.py`, where `<skill-dir>` is this skill's real folder.
- Every deletion goes through `<script> apply`. It checks each ref against the plan, writes the backup first, and deletes origin branches with a leased push per batch. Azure DevOps rejects `git push --atomic`, so the script never sends it.
- The answer to Step 3 is the explicit request `outward-writes` › *Explicit request & draft mode* asks for, covering exactly the groups, sides and skips it names. A new repo or a new side needs a new answer.
- Worktrees stay. A completed branch that is still checked out is reported as kept; removing the tree is `/wt-close-all` or `wt-sweep`.

## Groups

| Group | Meaning | Deleted when approved |
|---|---|:---:|
| keep | Default, `release/*` or `hotfix/*`; not yours; checked out in a worktree (and its origin twin); has an active PR; target of an active PR | never |
| landed | Tip is in the default branch, or in the PR that completed (squash merges need the PR check) | yes |
| abandoned | Latest PR abandoned or closed unmerged | yes |
| covered | No PR, and every commit sits on a branch that stays or landed | yes |
| unique | Commits found nowhere else: no PR, or commits pushed after the PR completed | only on a separate yes |

**Yours** means you created the branch's PR; with no PR, you wrote every commit on it that is not in the default branch (one teammate's commit makes it theirs). The script matches, ignoring case, `git config user.name`, `user.email`, every `git config --get-all branch-cleanup.me` value, `--me` arguments, and on GitHub the `gh` login.

---

## 1. When *not* to use

| Situation | Use instead |
|---|---|
| Remove worktrees, not branches | `/wt-close-all`, or `wt-sweep --apply <repo>` (`~/.terminal/wt.bash`) |
| One branch you know is done | `git branch -D <name>` and `git push origin --delete <name>` by hand |

---

## 2. Workflow

### Step 1: Plan each repo

Repos = the argument paths, else the repo of the current directory (its main checkout). For each one, `<plan>` is `<scratchpad>/branch-cleanup-<repo-dirname>.json`:

```bash
python3 -I <skill-dir>/scripts/branch_cleanup.py plan <repo> --out <plan>
```

It fetches with `--prune` and prints the groups per side; a branch that exists only on origin appears only under `remote`.
- `PR_FETCH_FAILED`: give the sign-in command from `pr-host` › *When a fetch fails* and stop. Without PR data a squash-merged branch looks unique.
- `host=none`: the remote is neither Azure DevOps nor GitHub, so PRs were not checked. Say so above the list.
- **Identities** (done when `identities=` covers every name the user commits under): compare `identities=` with the names the user commits under (the `not yours: <owner>` rows and the authors in `git log` show them). When one is missing, stop and ask the user to run `! git config --global --add branch-cleanup.me "<name or email>"` (or, for this run only, approve passing `--me "<name>"`), then plan again.

### Step 2: Judge the unique rows

For each `unique` row, decide whether the work is still pending:
1. Find what it adds: a distinctive symbol in its last subject, else its files (`git -C <repo> show --name-only --format= <sha>`).
2. Check the default branch: `git -C <repo> grep -l <symbol> origin/<default>`, or `git -C <repo> cat-file -e origin/<default>:<path>` for a file. No output (or a non-zero exit) means absent.
3. Recommend **keep** when it is absent and the row is `RECENT` (a commit in the last 7 days) or shares a ticket with a kept branch or an active PR. Otherwise recommend delete.

### Step 3: Show the list and ask once

Print the list (*Output Format* › *List*), then one `AskUserQuestion` call whose questions stand alone (the list may be hidden behind the dialog):

1. **Groups**, naming the recommended keeps in the option text. Offer only options that delete something different from the one above them (no unique rows: only the first):
   - `Landed, abandoned and covered (Recommended)`
   - `Also unique work, except <recommended keeps>`
   - `Also all unique work`

   Branches to hold back go in this question's *Other*.
2. **Where**: `Local only` / `Local and origin`. Origin deletion removes the branch for everyone, so name that cost in the option description. With no origin rows in the approved groups, skip this question.

No answer, or *stop*: delete nothing.

### Step 4: Apply

`--groups` is `landed,abandoned,covered` for option 1, plus `unique` for options 2 and 3. Pass one `--skip` per branch the answer holds back (the recommended keeps under option 2, and names given in *Other*); a skip applies to both sides:

```bash
python3 -I <skill-dir>/scripts/branch_cleanup.py apply <plan> --groups <g1,g2> --sides <local[,remote]> [--skip <branch>]...
```

1. Run it without `--apply` (a dry run; it writes nothing). `nothing to delete`: report that and stop.
2. Check that `selected` matches the approved list and `skipped-by-you` the skips (one per side, so a branch on both sides counts 2), then run it again with `--apply`. The script writes the backup into `~/.cache/agent-artifacts/<repo-dirname>/` (`AGENT_ARTIFACTS_DIR` overrides the base) and prints its path as `backup=`.
3. Rows under `changed-since-plan` (moved, gone, or now checked out) are left alone; report them and never force them. On a `rejected` push line, report that branch as kept.

---

## 3. Output Format

**List** (per repo, nothing deleted yet; leave out empty groups; counts are per side):

```markdown
**<repo-dirname>**: PRs checked on <host>; you = <identities>
### Local
- **Landed (n):** `<branch>` (<reason>), …
- **PR abandoned (n):** …
- **Covered (n):** …
- **Unique work (n):** table: branch | reason | last commit date and subject | recommendation and why
- **Kept (n):** active PRs and targets by name; worktrees by name; `not yours` as a count
### Origin
(same groups)
```

**Report** (after apply):

```markdown
Deleted <n> local and <m> origin branches in <repo-dirname>.
Held back: `<branch>` (<skip or changed-since-plan reason>), …
Still there: <k> kept branches locally, <k2> on origin, plus the held-back ones.
Backup: `<backup path>`. Restore: `git branch <name> <sha>` (local) or `git push origin <sha>:refs/heads/<name>` (origin).
```

---

## 4. Verification

- `apply --apply` ends with `verified: N of N gone`, where N is the `selected` total. Anything else names the branches still there.
- `git -C <repo> for-each-ref '--format=%(refname:short)' refs/heads refs/remotes/origin` lists only kept and held-back branches (a bare `origin` line is the remote HEAD).
