---
name: on-snuffish-mac
description: "Sends one task to Christoffers-MacBook-Pro (macOS, the user's laptop) and runs it there in a detached tmux session while this session keeps working: a shell command as-is, or free text or `/skill args` through headless `claude -p`. Copies this repo's working tree over only when the task needs it, then brings back the log, output files and a patch that is never applied unasked. Also hands work over: copies an artifact family (design, plan, handoff) to the Mac's artifact dir so the user continues there with /proceed. Use for /on-snuffish-mac, \"run this on the Mac\", \"on the MacBook\", \"send this to the Mac so I can continue there\", and for work that needs macOS or the Mac's own files, browser or local stack. Not for quick commands that are fine here, GPU or training runs (/on-snuffish-pc), or a sub-agent on this machine (the Agent tool; /subagent when the user types it)."
argument-hint: "[--model <opus|sonnet|haiku|fable>] [--sync] <shell command | free text | /skill args> | hand over <suffix>"
---

# Skill: `/on-snuffish-mac` — Run One Task on the Mac

Starts one task on Christoffers-MacBook-Pro through [`scripts/on_mac.py`](scripts/on_mac.py), waits for it in the background and reports what came back, or hands planned work over for a session on the Mac (*Hand work over*). Each step is one simple command; the script hides the ssh, tar and tmux chains.

`on_mac.py` is a thin wrapper: it points [`../on-snuffish-pc/scripts/on_pc.py`](../on-snuffish-pc/scripts/on_pc.py) at the Mac (its `Target`), so both skills share every subcommand and fix.

---

## Modules

Paths are relative to this skill's real folder. Run `realpath` on the skill's base directory once (it may be a symlink), then resolve each path from there. If any Module cannot be read, stop and report the path. Do not continue without it.

Read these before step 1:
- `../_modules/core.md`
- `../_modules/artifact-protocol.md`: writes no Markdown artifact; `on_mac.py` puts the fetched files in `<artifact-dir>/on-snuffish-mac/<run-id>/` itself, so create no folder

On-demand references (`references/`):
- [`references/mac-rules.md`](references/mac-rules.md): the rules put in front of every Claude task, before the `/subagent` standing brief ([`../../claude/mods/subagent/brief.md`](../../claude/mods/subagent/brief.md)); `on_mac.py` adds both, so read them only to explain or change them

Rules:
- The host is `christoffers-macbook-pro` (its Tailscale name); `ON_MAC_HOST` overrides it.
- Every remote command runs with `/opt/homebrew/bin` on PATH and `COPYFILE_DISABLE=1`: a non-login ssh shell on the Mac has no `tmux` or `claude`, and the Mac's bsdtar otherwise sends `._*` files back.
- Claude tasks run with `--dangerously-skip-permissions` (the user's choice, also on the Mac); `references/mac-rules.md` confines them to the run dir and forbids commits, pushes, PR comments, env dumps and killing the user's processes.
- Never apply `changes.patch` to a checkout unless the user asks for it.

---

## 1. When *not* to use

| Situation | Use instead |
|---|---|
| A quick command that is fine on this machine (a grep, a word count, a short test) | Run it here |
| This session already runs on the Mac (`uname` prints Darwin) | Run it here |
| A GPU, training or scoring run | [`/on-snuffish-pc`](../on-snuffish-pc/SKILL.md), or run it here when this machine is the PC |
| A sub-agent on this machine, with this session's tools | The Agent tool; [`/subagent`](../../claude/mods/subagent/README.md) (a mod) when the user types it |
| A task that must commit, push or post | Run it here, behind its own gates |

---

## 2. Core Protocol & Workflow

`<skill-dir>` is this skill's real folder (`realpath ~/.claude/skills/on-snuffish-mac`). `<script>` below is `python3 -I <skill-dir>/scripts/on_mac.py`.

### Step 1: Parse and classify

1. **Hand-over** (the user wants to continue planned work on the Mac, not run a task there): go to *Hand work over* below and stop here.
2. Take `--model <m>` and a bare `--sync` from the arguments; the rest is the **task**. No task → show the `argument-hint` usage line and stop.
3. **Agent-started and fine here** (you chose to send it, and it fits a *When not to use* row): run it here instead and stop. A task the user asked to run on the Mac always goes to the Mac.
4. **Kind:**
   - `shell`: the task is a command line (starts with an executable or path, such as `sw_vers`, `npx playwright test`, `just …`).
   - `claude`: free text, or `/skill args`. For `/skill args`, read that skill's frontmatter: `disable-model-invocation: true` → refuse with "`/<skill>` is user-only, so a headless Mac session cannot run it; start it in an interactive session on the Mac." and stop.
5. **Model** (Claude tasks only): pick it by the model rule in [`/subagent`](../../claude/mods/subagent/README.md) › *Use*.

### Step 2: Decide what to copy

- `--sync`, or the task reads or changes files in this repo (code, data, a script it names) → sync the repo root (`git rev-parse --show-toplevel`). The copy holds tracked and untracked files; git-ignored files and `.git` stay behind.
- The task clearly needs no local files (`sw_vers`, a command on a Mac path) → no sync.
- Unclear: first check whether the paths the task names exist in the repo (`git ls-files <path>`). Still unclear → ask the user (Step 3 merges this into its question when it asks one).

### Step 3: Ask at most once

- **Typed run** (this turn holds `<command-name>/on-snuffish-mac</command-name>`, or the user's own message asks to run the task on the Mac): ask only Step 2's open sync question, if any; otherwise go straight to Step 4.
- **Agent-started run** (you chose to send the task): ask one AskUserQuestion that shows the task, the kind, the model, the repo to copy (or the open sync choice as options) and the `start` command. Start only on yes.

### Step 4: Start

```bash
<script> start --kind <shell|claude> [--sync <repo-root>] [--model <m>] [--dest <dir>] -- '<task>'
```

- Pass the task as **one single-quoted argument**: an unquoted `&&`, `;` or `|` is read by the local hook as a chain and rejected. Write a single quote inside it as `'\''`.
- Exit 2 = setup error (Mac unreachable within 5 s, e.g. asleep or off the tailnet; not a git repo; no task): report the message and stop. No retry loop.
- The output names the run id, the tmux session `onmac-<id>`, the run dir `~/.cache/on-snuffish-mac/<id>/` on the Mac, `mac_terminal_sha`, and the results folder: `<artifact-dir>/on-snuffish-mac/<id>/` unless `--dest` names another. When the task is `/skill args` and `mac_terminal_sha` differs from `git -C ~/.terminal rev-parse --short HEAD` here, say that the Mac's skills may be older and the user can pull `~/.terminal` there.
- The task runs in `work/` (the synced copy) or else in `out/`. A shell task that needs a Mac folder starts with its own `cd` inside the quotes (`'cd ~/Projects/x && npm test'`). For both kinds, files written under `$ONMAC_OUT` come back; mention `$ONMAC_OUT` in a Claude task when it should save output files.

### Step 5: Wait in the background

```bash
<script> wait <id>
```

Run it with `run_in_background` and keep working; do not poll. It checks the run every 15 s (`--poll` changes it), copies everything back except `work/` when the run ends, and prints the summary. It exits 0 when the task exited 0, 1 when the task failed, 2 on a setup error.

A sub-agent that gets no background notifications runs `wait` in the foreground with the Bash timeout at its 600000 ms maximum; when that runs out, it runs `wait` again (the run keeps going on the Mac).

By hand: `<script> status <id>` (running, done with its exit code, or died), `<script> fetch <id>` (copy back now), `<script> list` (every run on the Mac), `<script> tail [<id>] [-n N] [-f | --pane]` (the log so far; `-f` follows it until the run ends, `--pane` does that in a new tmux pane). [`tail-check`](../tail-check/SKILL.md) and the tail mod know only PC runs; use `tail` here for Mac runs.

### Step 6: Report

The `wait` summary carries the exit code, the results folder, the log path, the `out/` file names, the patch path with its check command (`git -C <repo> apply --check <patch>`) when the repo was synced, and the last log lines: 15 on success, 30 on failure. Relay them in the format below; open `log.txt` only when those lines do not answer the task.

### Hand work over

`/proceed` and other user-only skills cannot run headless, so a hand-over copies the files and the user starts the session on the Mac. The suffix is the handoff's **Suffix:** field.

First check that the handoff's branch is pushed (`git -C <repo> status -sb` shows no `ahead`): the Mac gets code only from origin. Unpushed commits → say so and ask before going on.

```bash
<script> push-artifacts <suffix> [--repo <artifact-dir name>] [--dry-run] [--force]
```

- Copies `<artifact-dir>/<repo>/*-<suffix>.md` (Claim's `-N` copies too) and the `<suffix>/` folder to the same place under the Mac home. `--repo` defaults to this repo's main checkout name.
- Rewrites this machine's home path to the Mac's (`/home/snuffish` → `/Users/snuffish`) in text files, so `/proceed <path>` lines work there.
- Refuses with exit 2 when a file is already on the Mac; `--force` overwrites only after the user says so. `--dry-run` lists the files and which exist.
- Prints the Mac checkout at the same home-relative path and its branch (`mac checkout …`), when one exists; when that is not the handoff's branch, tell the user to fetch and `/wt` from the handoff's branch there.
- Relay the printed `/proceed <Mac path>` line (one per handoff copied) as the last line of the reply.

---

## 3. Output Format & Deliverables

No Markdown artifact. When the run starts, one line: `Started on the Mac: run <id> (<kind>, <model | ->, <synced repo | no sync>); waiting in the background.` On finish:

```markdown
**Christoffers-MacBook-Pro** run `<id>` (<kind>, <model | ->): <done exit 0 | failed exit N | died>
- Result: <the answer the task produced, from the log lines>
- Files: `<results folder>` (log.txt, out/ <names>, changes.patch)
- Patch: <path + check command | none>
```

---

## 4. Verification & Validation

- [ ] An agent-started run asked first, in one question; a typed run asked nothing beyond an open sync choice.
- [ ] The repo was copied only when the task needed it, or the user said so.
- [ ] A user-only `/skill` task was refused, not sent.
- [ ] `wait` ran in the background; the summary came from its output.
- [ ] No patch was applied unasked; nothing was committed or pushed.
- [ ] A hand-over overwrote no Mac file without the user's go (`--force`).
