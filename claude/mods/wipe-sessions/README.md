# wipe-sessions

A Claude Code mod for the Claude desktop app's Code tab: `/wipe-sessions` clears out the other sessions. It runs locally, with no model turn and nothing added to the session's context.

| Command | Does |
|---|---|
| `/wipe-sessions` | Shows what each step would touch. Changes nothing |
| `/wipe-sessions ram` | Kills the process of every idle session. The rows stay in the sidebar and resume when opened |
| `/wipe-sessions archive` | Archives every idle session, unpinning it first. A session the app refuses (on screen, unsaved edits) gets its pin back. `unarchive_session` brings one back |
| `/wipe-sessions delete` | Deletes every archived session for good, 25 per call. The app shows one approval card per call and deletes nothing until you approve |
| `/wipe-sessions all` | `archive`, then `ram` for the sessions it refused, then `delete` for the sessions that were archived before the run. What it archives now stays recoverable until a later `delete` or `all` |

Every step skips this session (`list_sessions` leaves it out) and any session that is running or whose sidebar `state` is `working` or `needs_input`.

## How

All in `hooks/wipe.ts`, through the desktop app's own MCP servers with `$.mcp.call`:

- `ccd_session_mgmt` › `list_sessions` (`limit: 1000`, `include_archived`): `pid`, `live`, `state`, `isRunning`, `pinned`, `isArchived`
- `ccd_sidebar` › `set_pinned`: `archive_session` refuses a pinned session, and needs-me pins every 🟢 one
- `ccd_session_mgmt` › `archive_session`, `delete_session`

What was archived or deleted is read back from a second `list_sessions`, not from the tools' answers, whose wording is not documented.

`ram` uses `kill -KILL`: the session process (`claude --input-format stream-json`) ignores SIGTERM, and its MCP children exit with it. Before the kill, `ps -o args= -p <pid>` must still show `stream-json`, so a pid the system has reused is left alone.

In the terminal CLI the app's servers do not exist: the first call fails and the command says so.

## Develop

```sh
claude plugin validate --json .   # type-checks the hooks against the engine
claude plugin test .              # tests/*.test.ts
```

Load it in every session with a skills-dir link; `sync-skills --apply` makes it for every mod under `claude/mods/`, or by hand:

```sh
ln -s ~/.terminal/claude/mods/wipe-sessions ~/.claude/skills/wipe-sessions
```

New sessions pick it up; a running session does not.
