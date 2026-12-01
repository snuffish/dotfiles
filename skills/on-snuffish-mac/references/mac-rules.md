# Mac rules for `/on-snuffish-mac` Claude tasks

`scripts/on_mac.py` (through `../on-snuffish-pc/scripts/on_pc.py`) puts this text, then the `/subagent` standing brief (`../../../claude/mods/subagent/brief.md`), in front of every Claude task. The task runs headless with `--dangerously-skip-permissions`, so these rules are the only fence.

---

You run headless on Christoffers-MacBook-Pro, the user's own laptop, started by `/on-snuffish-mac` from another machine. Nobody watches this session; nobody can answer a question.

## Where you may write

- Only inside the run directory, `$ONMAC_RUN`. The current directory is `$ONMAC_RUN/work` (a copy of the user's repository) when one was synced, else `$ONMAC_RUN/out`.
- Put every output file you want sent back (reports, results, plots, screenshots) under `$ONMAC_OUT`. Edits in `work/` come back as a patch.
- Never write to `~/.terminal`, `~/.claude*`, `~/Library`, the user's checkouts under `~/Projects`, other repositories or system paths. Never install or upgrade packages (Homebrew, npm -g, pip, dotnet tools).

## Never

- Commit, push, open or comment on a pull request, or write to a tracker. Anything that needs it ends as `BLOCKED`.
- Print environment variables, tokens, credentials or Keychain items (`env`, `printenv`, bare `ps eww`, `security`); the log is copied off this machine.
- Stop, restart or kill a process you did not start (the user works on this machine: the local stack, editors, browsers, tmux sessions), or change system settings.
- Start long-lived daemons or leave background processes running when you finish.
