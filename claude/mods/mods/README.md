# mods

A Claude Code mod: `/mods` opens a side pane listing every mod, what new sessions load, and what this session has loaded. From the pane you can link, unlink or switch a mod's link, and run `claude plugin validate` and `claude plugin test` on it. The command answers `{}`, so using it costs no context.

```
▸ Mods  5 mods · 4 linked · 4 loaded here                        r: ↻ q: close

  MOD            LINK  VER    DESCRIPTION
Loaded here · 4
› pull-requests  MAIN  0.1.0  The /prs pane …
▾ tail           MAIN  0.1.0  The /tail side pane …
  │ The /tail side pane: background Bash tasks …
  │ Loaded here: /tail
  │ Source  ● main (linked)  ○ wt tail-fix
  │ l: unlink  v: validate  t: test  /tail
  │ ✓ validate main: 0 errors, 1 warning  ›
Linked, not loaded here · 1  loads in new sessions
› needs-me       WT    0.1.0  Marks waiting desktop sessions …
Off · 0
```

- **Groups**: `Loaded here` (this session has a command from the mod, and new sessions load it too), `Loaded here, not linked` (gone in new sessions), `Linked, not loaded here` (loads in new sessions) and `Off`. The two middle groups show only when they hold a mod.
- **Link word**: what `~/.claude/skills/<mod>` gives new sessions. `MAIN` (green) or `WT` (amber) is the copy it links to, `OFF` means no link, `ELSEWHERE` a link to a folder outside these sources, `NOT A LINK` a real folder.
- **Sources**: a mod in `~/.terminal/claude/mods` (`main`). A worktree under `~/.terminal/.claude/worktrees/` adds its copy only when that worktree changed the mod (committed on its branch against `main`, uncommitted or untracked) or when `main` lacks it. A skills link to a mod folder outside these adds `other`.
- **Open mod** (press a row, or `/mods <mod>`; press it again to close): it opens under its row with its description, the sources (press one to choose it) and keys that act on the chosen source:
  - `l`: `link <source>` / `switch link to <source>` / `unlink`, each asking first in a Yes/Cancel card. Linking runs `ln -sfn -- <dir> ~/.claude/skills/<mod>`; unlinking runs `rm -- ~/.claude/skills/<mod>` (no `-r`: only the link goes, never the folder). A real folder at that path is left alone. A new link loads only in new sessions. Removing a link also drops the mod from running sessions (its commands vanish from `/`), and linking it again does not bring it back there: restart the session. Seen live on 2026-12-10 with claude 2.1.341.
  - `v`: `claude plugin validate --json <dir>`, cut to its errors and warnings. A TypeScript error, which the validator files as a warning, counts as a failure.
  - `t`: `claude plugin test <dir>` and the last lines of its output; a mod without `tests/` says so.
  - The result shows as one line; press it to show the full output under it, and again to hide it.
  - `/<command>`: runs a command the mod registered in this session.
- **Keys**: ↑/↓ and Tab move through the buttons, Enter presses one, `l`/`v`/`t` act on the open mod, `r` re-reads, `q` closes, Esc returns to the prompt with the pane left open.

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
