# antigravity

A Claude Code mod: `/antigravity` opens this session's worktree in the Antigravity editor. It opens the git root of the session's working folder (`git rev-parse --show-toplevel`), so a session in `~/.terminal/.claude/worktrees/<name>/src` opens `~/.terminal/.claude/worktrees/<name>`; outside git it opens the folder itself. The command runs locally and answers one line (`Opened ~/… in Antigravity`), so it costs no model context.

It also draws a one-line strip above the prompt, in its own `AbovePrompt` row next to other mods' bands (thread-state's step band sits right under it):

```
⌂ ~/.terminal/.claude/worktrees/fix-x                                  a: Open in Antigravity
 ▴ Step 3/3 · ~67% · Verify it in a live session → … · on track                          29s ↻
```

The path is the folder `/antigravity` opens, read at session start and again at each turn, since the working folder can move. The button does the same as `/antigravity` and says what it did in a toast; `a` presses it while the prompt's rows hold the keyboard. The layout is the agreed Visual Companion mockup `overlay-content.html` (contract `contract-overlay-content.json` under `~/.cache/agent-artifacts/.terminal/.visual-companion/77bcc457-3d2b-40fe-8286-c28aa5488bbc/`).

The editor is found by full path, since desktop-app sessions do not read `.zshrc`: `~/.local/bin/antigravity`, `~/.antigravity/antigravity/bin/antigravity`, `/usr/local/bin/antigravity`, `/opt/homebrew/bin/antigravity`, `/usr/bin/antigravity`, first found wins. On a Mac with none of those it runs `open -a Antigravity <dir>`. The CLI hands the folder to the running editor (a window already showing it comes to the front) or starts the editor, then exits.

## Develop

```sh
/home/snuffish/.local/bin/claude plugin validate --json .   # type-checks the hooks against the engine
/home/snuffish/.local/bin/claude plugin test .              # tests/*.test.ts, with a fake disk and git
```

Load it in every session with a skills-dir link (`/mods` can make it too):

```sh
ln -s ~/.terminal/claude/mods/antigravity ~/.claude/skills/antigravity
```
