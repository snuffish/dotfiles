# needs-me

A Claude Code mod for the Claude desktop app's Code tab: each session's title starts with its status, and a session that needs you (🔴 or 🟢) is pinned until you act on it.

| Mark | Status | When |
|---|---|---|
| 🔴 | Waiting, pinned | A turn ends on a question (its last non-empty line ends with `?`), `AskUserQuestion` / `ExitPlanMode` waits for your answer, or a tool call waits for your permission (any agent; see below) |
| 🟡 | Working | A main-agent turn starts (`turn.start`). Your message unpins the row; a turn the app starts keeps the pin |
| 🟢 | Done, pinned | A turn ends asking nothing, or you stopped it |

Acting on a session means sending it a message, answering its question or answering a permission prompt: the row turns 🟡 and is unpinned, so it goes back to its group. Only opening or reading a session fires no mod event, so a 🟢 row stays pinned until you reply or unpin it yourself.

A turn the app starts is not you acting, so the row turns 🟡 but stays pinned. `isAppTurn` in `hooks/mark.ts` knows these by how their text opens, after any `<system-reminder>` blocks: `Another Claude session sent a message:`, `<cross-session-message`, `<side-sessions-event>`, `<agent-message`, `<task-notification>`, `<ci-monitor-event>` and `[SYSTEM NOTIFICATION - NOT USER INPUT]`. `turn.start` carries only `text`, `turnId` and `agentId`, so the text is all there is to go on. A scheduled task's prompt looks like your own message and unpins the row.

No event fires when a permission prompt shows: `classic.PermissionRequest` does not fire in the desktop app, and `tool.check` returns its decision before the prompt appears. But `tool.call` runs the check, the prompt and the tool inside its `next(e)` (all seen live on 2.1.341). So `watched` in `hooks/mark.ts` reads the row once for a call whose check answered `ask` and that is still running after 1.5 s: when the app's own `state` is `needs_input`, the row turns 🔴 and is pinned until the call ends, then turns 🟡 and is unpinned. Auto mode also answers `ask` for calls it then decides itself; those never reach `needs_input`, so they change nothing. A call allowed by a rule never asks the app.

A row you pinned yourself stays pinned; the mod unpins only what it pinned. Sub-agent turns change nothing.

`prompt.submit` is not used: the desktop app sends messages over `--input-format stream-json`, which skips it (seen live on 2.1.341).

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
