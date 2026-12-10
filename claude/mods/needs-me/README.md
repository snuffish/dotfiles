# needs-me

A Claude Code mod for the Claude desktop app's Code tab: each session's title starts with its status, and a session that needs you (🔴 or 🟢) is pinned until you act on it.

| Mark | Status | When |
|---|---|---|
| 🔴 | Waiting, pinned | A turn ends on a question (its last non-empty line ends with `?`), or `AskUserQuestion` / `ExitPlanMode` waits for your answer |
| 🟡 | Working, unpinned | A main-agent turn starts (`turn.start`): your message, or one the app sends (another session's note, a scheduled check-in) |
| 🟢 | Done, pinned | A turn ends asking nothing, or you stopped it |

Acting on a session means sending it a message (or answering its question): the turn that starts turns it 🟡 and unpins it, so the row goes back to its group. Only opening or reading a session fires no mod event, so a 🟢 row stays pinned until you reply or unpin it yourself. A message the app sends (another session's note) also unpins it for that turn; the row is pinned again when that turn ends.

A row you pinned yourself stays pinned; the mod unpins only what it pinned. Sub-agent turns change nothing.

`prompt.submit` is not used: the desktop app sends messages over `--input-format stream-json`, which skips it (seen live on 2.1.341).

Not covered: a tool permission prompt. No mod event fires when a call stops to ask for permission, so the row stays 🟡.

## How

All through the desktop app's own MCP servers, with `$.mcp.call` (`hooks/mark.ts`):

- `ccd_session_mgmt` › `get_session` (`self`): the row's `title` and `pinned`
- `ccd_sidebar` › `set_pinned`
- `ccd_session_mgmt` › `set_session_title`

In the terminal CLI those servers do not exist: every call fails, the failure is kept for `/needs-me`, and nothing else happens.

`/needs-me` shows whether the mod holds a pin and the outcome of its last call, with the time.

## Develop

```sh
claude plugin validate --json .   # type-checks the hooks against the engine
claude plugin test .              # tests/*.test.ts
```

Load it in every session with a skills-dir link; `sync-skills --apply` makes it for every mod under `claude/mods/`, or by hand:

```sh
ln -s ~/.terminal/claude/mods/needs-me ~/.claude/skills/needs-me
```

New sessions pick it up; a running session does not. Removing the link drops the mod from running sessions too.
