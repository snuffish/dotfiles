# subagent

The `/subagent` command as a mod. It starts one background sub-agent at once, even while a turn is running, and the agent's report lands in the main session with a handling note. It replaces the `subagent` skill, which waited for the turn and cost a main-model turn plus the skill text.

## Use

```text
/subagent [--model opus|sonnet|haiku|fable] [--edits] [--wt] [@<agent-file>] <task | /skill args>
```

- `--model` wins; else the `@<agent-file>`'s `model:`; else `sonnet`, review skills included (pass `--model opus` for a review that needs it).
- Without `--edits` the agent is read-only: the mod's `tool.check` hook denies its Edit, Write, MultiEdit and NotebookEdit calls, any `fs.write`, any shell call the engine does not mark `isReadOnly` (so `cat` runs and `touch` does not), and any Agent, Task or Workflow call, since a nested agent has its own id. The brief gets a matching rule. `--edits` lifts both. The agent's id is tracked as soon as the spawn returns; a call made before that passes.
- `--wt` makes a locked worktree of the current repo under `.claude/worktrees/<slug>` on a new branch `subagent/<slug>` (from `HEAD`), hands the agent its `[worktree-context]` block and runs it there. Add `--edits` to let it change the tree. Without `--wt` the agent runs in place.
- `@<agent-file>` sets the agent type from the file's `name:`; a missing file or one without `name:` is refused.
- A `/skill` task whose skill has `disable-model-invocation: true` is refused: a sub-agent cannot run it. Plugin skills (`/plugin:skill`) are not checked.
- At most five agents run at once; a sixth is refused.
- Launch line and refusals show as a toast; the command adds nothing to the model's context.

## The brief

[`brief.md`](brief.md) is the standing brief put in front of every task. The mod adds rules before `Task:`: stop before any PR or tracker write and return the exact command, so the parent runs it after the user's go-ahead; and, without `--edits`, the read-only rule. `skills/on-snuffish-pc/scripts/on_pc.py` reads the same file for PC and Mac runs (`/on-snuffish-pc`, `/on-snuffish-mac`), and adds neither rule.

## What it runs

Only with `--wt`, and only by argv (the task text never reaches a shell): `git rev-parse --show-toplevel`, `git -C <repo> worktree prune`, `worktree add --lock --reason … --no-track -b subagent/<slug> <dir> HEAD`. A spawn the engine denies after that runs `worktree unlock`, `worktree remove` and `branch -d` on the same names. The worktree steps are copied from the `git-worktrees` Module › Workspace Lifecycle, since a mod cannot load Modules.

## The report

A report from an agent this mod started gets a short handling note: re-open every cited `path:line`; `BLOCKED:` goes to the user for a go-ahead; a drafted write is run only after the user says so. The note is needed: without it the main model reads the report as stray noise. Reports from other agents pass untouched, and none is ever consumed.

## Must not also be a skill

A registry skill named `subagent` would shadow this command. The skill folder is gone; keep it gone.

## Develop

```text
/home/snuffish/.local/bin/claude plugin validate --json claude/mods/subagent
/home/snuffish/.local/bin/claude plugin test claude/mods/subagent
```

The test kit's spawn answer carries no `agentId`, so the tests seed the running and read-only lists by mocking `state.get`; the real `$.agent.spawn` returns it (probed on claude 2.1.333). Live checks are in the plan.

`sync-skills --apply --targets claude` links the folder to `~/.claude/skills/subagent`; `hooks/launch.ts` reads `brief.md` from there.
