# tail

A Claude Code mod: `/tail` opens a side pane with the background work of every session on this machine, and follows one task live. Nothing reaches the model: the command answers `{}`, so using it costs no context.

```
▸ Background tasks                                       read 4s ago r: ↻ q: close
● Running ○ All ○ PC off

running      bfakerun1           0m  proj/11111111  Run the fake server
running      afakeagent00000001  1m  proj/11111111  Fake agent
```

- **List**: Bash calls run in the background, background sub-agents and (with `PC on`) [`/on-snuffish-pc`](../../../skills/on-snuffish-pc/SKILL.md) runs, newest first, from the last 6 hours. `Running` keeps running and `stale` ones; `All` adds the finished.
- **Detail** (press a row, or `/tail <task-id>`): the last lines that fit the pane, re-read every 2 s while the task runs, stopped when it ends. An agent silent for 15 minutes shows `stale` and stops polling; `↻` reads it again.
- **Keys**: `/tail` opens the pane with the focus on `Running`. Tab and ↑/↓ move through `Running`, `All`, `PC`, the rows, then `↻` and close: those two are drawn top right but last in the tree, since the focus order follows the tree. ←/→ move the focus only with `"left": "abovePrompt:previous"` and `"right": "abovePrompt:next"` in the `Pane` context of `~/.claude/keybindings.json`; without them the host hands ← to the prompt, which opens the agents view. ↑/↓ and Tab move between the buttons and rows (the host draws the focused one inverse, so a lit toggle is a bold `●` instead) and Enter presses one. Opening a row puts the focus on `‹ back`, and back returns it to that row. `r` refreshes, `q` closes the pane and stops its reads, Esc goes back to the prompt and leaves it open. The kit's `drawn.key` drives only a `Client` and it answers `$.ui.focus` itself, so the focus moves are checked live, not in `tests/`.
- **Read-only**: no stop, restart or fetch button. Stopping a task is `TaskStop` in its own session.
- **Not here**: this session's own tasks are also in Claude Code's built-in `/tasks`, which can stop them.

## What it runs

Only `python3 -I ~/.claude/skills/tail-check/scripts/tail_task.py` with `list --json --hours 6 [--pc]` or `show --json -n 80 [--session S] -- <id>`. The skill folder owns that script; its docstring documents the JSON, and `tests/contract.ts` is written from the real script by `skills/tail-check/scripts/test_tail_task.py`. A typed task id is checked first and passed as one argument after `--`.

| Read | Every |
|---|---|
| list (PC off) | 10 s, only while the pane is shown |
| list with the PC | 10 s; a down PC costs the script's 20 s timeout |
| open task | 2 s while `running` |

The pane stops reading when it is closed or hidden. Another session's output is drawn as plain text, with control characters removed by the script.

The model-callable `tail-check` skill ("what is the agent doing?") uses the same script and works without this mod.

## Develop

```sh
/home/snuffish/.local/bin/claude plugin validate --json .   # type-checks the hooks against the engine
/home/snuffish/.local/bin/claude plugin test .              # tests/*.test.tsx
python3 -I ../../../skills/tail-check/scripts/test_tail_task.py   # the script, and rewrites tests/contract.ts
```

Load it in every session with a skills-dir link; `sync-skills --apply` makes it for every mod under `claude/mods/`, or by hand:

```sh
ln -s ~/.terminal/claude/mods/tail ~/.claude/skills/tail
```

`/tail` must not also be a skill: the skill is `tail-check`.
