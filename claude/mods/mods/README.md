# mods

A Claude Code mod: `/mods` opens a side pane listing every mod, what new sessions load, and what this session has loaded. From the pane you can link, unlink or switch a mod's link, and run `claude plugin validate` and `claude plugin test` on it. The command answers `{}`, so using it costs no context.

```
▸ Mods  5 mods · 4 linked · 4 loaded here                                    r: ↻ q: close

needs-me      ● wt needs-me-mod          0.1.0   Marks waiting desktop sessions …
pull-requests ● main             loaded  0.1.0   The /prs pane …
tail          ● main             loaded  0.1.0   The /tail side pane …
```

- **List**: one row per mod. `● main` or `● wt <worktree>` names the copy that `~/.claude/skills/<mod>` links to. `○ off` means no link. `◐ elsewhere` means a link to a folder outside these sources. `✗ not a link` means a real folder sits there. `loaded` means this session has a command from the mod.
- **Sources**: a mod in `~/.terminal/claude/mods` (`main`). A worktree under `~/.terminal/.claude/worktrees/` adds its copy only when that worktree changed the mod (committed on its branch against `main`, uncommitted or untracked) or when `main` lacks it. A skills link to a mod folder outside these adds `other`.
- **Detail** (press a row, or `/mods <mod>`): the link, the sources (press one to choose it), and buttons that act on the chosen source:
  - `Link <source>` / `Switch link to <source>` / `Unlink`: each asks first in a Yes/Cancel card. Linking runs `ln -sfn -- <dir> ~/.claude/skills/<mod>`; unlinking runs `rm -- ~/.claude/skills/<mod>` (no `-r`: only the link goes, never the folder). A real folder at that path is left alone. Changes apply to new sessions only; this one keeps the mods it started with.
  - `Validate`: `claude plugin validate --json <dir>`, cut to its errors and warnings. A TypeScript error, which the validator files as a warning, counts as a failure.
  - `Test`: `claude plugin test <dir>` and the last lines of its output; a mod without `tests/` says so.
  - `/<command>`: runs a command the mod registered in this session.
- **Keys**: ↑/↓ and Tab move through the buttons, Enter presses one, `r` re-reads, `q` closes, Esc returns to the prompt with the pane left open.

The CLI is called by its full path (`~/.local/bin/claude`, else `/opt/homebrew/bin/claude` or `/usr/local/bin/claude`): `claude` in zsh is an alias the CLI refuses to run from.

## Develop

```sh
/home/snuffish/.local/bin/claude plugin validate --json .   # type-checks the hooks against the engine
/home/snuffish/.local/bin/claude plugin test .              # tests/*.test.tsx, on a fake disk
```

Load it in every session with a skills-dir link; `sync-skills --apply` makes it for every mod under `claude/mods/`, or by hand:

```sh
ln -s ~/.terminal/claude/mods/mods ~/.claude/skills/mods
```
