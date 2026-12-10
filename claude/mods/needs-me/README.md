# needs-me

A Claude Code mod for the Claude desktop app's Code tab: while a session waits for you, its sidebar row is pinned and its title starts with 🔴. The next turn puts both back.

## When it marks a row

- **A turn ends** (main agent, not stopped by you): pinned and 🔴 until the next turn starts (`turn.start`), from your message or one the app sends (another session's note, a scheduled check-in).
- **`AskUserQuestion` or `ExitPlanMode` runs**: pinned and 🔴 while the question or plan waits, put back once you answer.

A row you pinned yourself stays pinned; the mod unpins only what it pinned. Sub-agent turns change nothing.

`prompt.submit` is not used: the desktop app sends messages over `--input-format stream-json`, which skips it (seen live on 2.1.341).

Not covered: a tool permission prompt. No mod event fires when a call stops to ask for permission.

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

New sessions pick it up; a running session keeps the mods it started with.
