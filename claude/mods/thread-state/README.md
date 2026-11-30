# thread-state

A Claude Code mod that keeps the `/state` recap (`skills/state/SKILL.md`) in one row above the prompt:

```
▴ Step 2/3 · ~33% · Write the band → Write tests · on track                 14s ↻
```

`▴` (or `/thread-state`) opens the six `/state` lines and the task list above the row:

```
Doing   Writing the band, tracked in claude-mem work state
Step    2 of 3, Write the band → last: Write tests
Done    ~33% (1/3)
Status  on track
ETA     2 steps left
Next    Finish the band, then write the tests
✓ Read the code
▸ Write the band
○ Write tests
Haiku 14s ago · list: state-mod-band
```

Ctrl+X Ctrl+A hides every band row (Claude Code's `abovePrompt:toggle`).

## Where each part comes from

- **Step, Done, the task list**: free, from the main agent's own tool calls (`hooks/plan.ts`), the newest open list wins:
  `TodoWrite`, `TaskCreate` / `TaskUpdate`, the desktop app's `mcp__ccd_turn__update_plan`, and claude-mem's
  `work_state_write` (one list per `list`, closed by `status: done`). Subagents' calls are ignored. A work-state list
  carries over between sessions, so the first write to one in a session reads the whole list once
  (`$.mcp.call` → `work_state_read`, closed items included) and Step and Done count its earlier items too.
- **Doing, Status, ETA, Next**:
  - your own `/state` answer: any turn whose final text has the `Doing:` … `Next:` lines replaces the recap, with no
    model call;
  - otherwise a Haiku call (`$.model.complete`, `hooks/recap.ts` › `SYSTEM`, the skill's rules) on the transcript's
    newest 30 entries, the task list and the last recap. With no task list, a recap that says "no plan" keeps the
    last recap's Step and Done (a plan kept only in an artifact, which the task list never sees). It runs only when the task list changed since the last recap: 20 seconds after
    the last change, or at once at the end of a turn. `↻` or `/thread-state refresh` asks for one now. Billed to your
    plan like any Haiku call.

The row's Step and Done always follow the live list; the recap's own Step and Done show only when there is no list.

## Develop

```sh
claude plugin validate --json .   # type-checks the hooks against the engine
claude plugin test .              # tests/*.test.ts(x)
claude --plugin-dir .             # try it in one session
```

Load it in every session with a skills-dir link; `sync-skills --apply` makes it for every mod under `claude/mods/`, or by hand:

```sh
ln -s ~/.terminal/claude/mods/thread-state ~/.claude/skills/thread-state
```
