---
name: sync-skills
description: "Lints the skills registry, verifies links and Modules, syncs loaders (~/.claude/skills, ~/.gemini/config/skills, ~/.gemini/skills), and audits .agents/skills.json."
disable-model-invocation: true
---

# Skill: `/sync-skills` — Registry Lint & Loader Sync

Lints every skill and Module in `<registry>` (`dirname "$(realpath "$HOME/.terminal/skills/sync-skills")"`), reconciles flat loader symlinks (`~/.claude/skills`, `~/.gemini/config/skills`, `~/.gemini/skills`), and audits `.agents/skills.json`.

---

## Modules

Paths are relative to this skill's real folder. Run `realpath` on the skill's base directory once (it may be a symlink), then resolve each path from there. If any Module cannot be read, stop and report the path. Do not continue without it.

Read these before step 1:

- `../_modules/core.md`
- `../_modules/artifact-protocol.md`: writes `<prefix>-skills_sync_report-<suffix>.md` only when requested or for a major registry audit (e.g. `-full-audit`, `-broken-links`). A regular sync answers in chat.

---

## Rules

1. **The registry is the source of truth; loaders follow it.** General skills and Profiles each get one symlink in each loader target (`~/.claude/skills/<name>`, `~/.gemini/config/skills/<name>`, `~/.gemini/skills/<name>`) pointing at their folder in `<registry>`. Skills in `~/.agents/skills/<name>` also get one symlink in each loader target unless `<registry>` defines `<name>` (the registry wins on name clash) or an installed Claude Code plugin ships a skill of that name (even one switched off in `enabledPlugins`) and the target is `~/.claude/skills`. Skills in active Claude Code plugins (`~/.claude/plugins/installed_plugins.json`) are symlinked into non-Claude loaders (`~/.gemini/config/skills`, `~/.gemini/skills`) unless already provided by the registry or `~/.agents/skills`. Claude Code mods (`<repo>/claude/mods/<name>` with `.claude-plugin/plugin.json`, where `<repo>` is the folder above `<registry>`) get one symlink in `~/.claude/skills` only, the folder Claude Code loads them from; a registry skill of the same name wins and the mod is reported as shadowed.
2. **Monolithic loader symlinks are converted to flat link directories.** If a target directory (such as `~/.gemini/config/skills`) is a top-level symlink pointing to `<registry>`, `--apply` replaces it with a real directory containing individual leaf symlinks, leaving the registry contents untouched.
3. **Project skills stay out of flat loaders unless allow-listed.** Claude Code and Antigravity resolve a name clash as _personal over project_, so a global link to `Projects/<Project>/<name>` silently overrides the copy the project's own repo ships in `.claude/skills/` or `.agents/skills/`. A project skill is linked only when its name is listed in `Projects/<Project>/.flat-links` (one name per line). Profiles (`*-profile`) are always linked, because no repo ships them.
4. **Modules are never skills.** `<registry>/_modules/` holds Modules (plain markdown, no frontmatter; ADR-0001, ADR-0002). Nothing in it is linked or counted as a skill, and a `SKILL.md` there is an error.
5. **Prune only what this registry, `~/.agents/skills`, or installed plugins own.** A dead link is removed only when it points into `<registry>/`, `~/.agents/skills/`, an installed Claude plugin directory (`~/.claude/plugins/`), or (in `~/.claude/skills`) `<repo>/claude/mods/`. Links into other places are reported, never touched.
6. **Lint, don't rewrite.** The script edits loader links, audits `.agents/skills.json`, and emits a lint warning when `<registry>/README.md` inventory counts drift. It never modifies `SKILL.md` or `README.md` automatically.
7. **Config files follow `claude/`.** The repo above `<registry>` (`~/.terminal`) holds the canonical config files; every live path is a symlink to them (`CONFIG_LINKS` in the script):

   | Source                                   | Linked from                                                          |
   | ---------------------------------------- | -------------------------------------------------------------------- |
   | `claude/AGENTS.md`                       | `AGENTS.md` (relative), `~/.claude/CLAUDE.md`, `~/.gemini/GEMINI.md` |
   | `claude/settings.json`                   | `~/.claude/settings.json`                                            |
   | `claude/statusline.sh`                   | `~/.claude/statusline.sh`                                            |
   | `claude/session-title.sh`                | `~/.claude/session-title.sh`                                         |
   | `claude/agents/`                         | `~/.claude/agents` (personal subagents)                              |
   | `skills/sync-skills/sync_skills.py`      | `~/.local/bin/sync-skills`                                           |
   | `ghostty/config`                         | `~/.config/ghostty/config` (Ghostty reads it on macOS and Linux)     |

   A missing source adopts its legacy regular file or folder (root `AGENTS.md`, `~/.claude/settings.json`, `~/.claude/agents`): copied into the repo, removed only once its link is in place. A regular file or folder with the source's content is replaced by the link. A regular file or folder that differs is a **conflict**: reported under "left alone", never deleted and never pending, so merge it by hand. The report says which: a `.json` link whose every leaf is already in the source prints `source covers it` with the exact `ln -sf` to run after backing it up. A missing source with nothing to adopt is an error. Links are swapped in with `os.replace`, so a running session never sees the path missing. `claude/settings.json` is in a public repo: review its diff before every commit.

   Project-level local configs (`CLAUDE.local.md`, `settings.local.json`) in `<registry>/Projects/<Project>/` are symlinked into workspaces declared in `Projects/<Project>/.workspaces` (`CLAUDE.local.md`, `AGENTS.local.md -> CLAUDE.local.md`, and `.claude/settings.local.json`).

---

## Steps

### Step 1: Discover and lint

Run the script in _Sync script_ below in check mode. It walks `<registry>` (skipping `flat-links/` staging trees) and checks every `SKILL.md`, `<skill>/references/*.md`, and `_modules/**/*.md`:

- **Frontmatter attributes & uniqueness**: all declared fields match known Claude Code / Agent Skills keys, boolean fields (`user-invocable`, `disable-model-invocation`, `background`) have valid boolean values, `name` equals the folder name, and no two skills in `<registry>` share a `name`.
- **Profile gating**: every Profile (`*-profile`) has `user-invocable: false` and does not set `disable-model-invocation: true`.
- **Description**: present, single-line, at most 1024 characters (error over 1024; warning over 700).
- **Project gating**: a skill under `Projects/<Project>/` has a description that opens with `[Project:` and contains `Load ONLY when`.
- **Modules**: every `## Modules` path is relative, resolves from the skill's real folder to a file in `_modules/` (ADR-0002), and the section has the stop sentence.
- **Links, retired names & fences** (checked across `SKILL.md`, `<skill>/references/*.md`, and `_modules/**/*.md`): every relative link to another skill (`…/SKILL.md`), a Module (`_modules/…`), or a `references/` file resolves; no link to the retired `core` skill; no Module section (`core`, `artifact-protocol`, `git-worktrees`, `pr-counterpart`, `pr-host`, `project-profile`, `fan-out`, `outward-writes`) is referred to by `§` number; and ` ``` ` fence lines are balanced.
- **README inventory & workspace `include_only`**: warns if `<registry>/README.md` inventory counts drift from the discovered counts, or if a workspace `.agents/skills.json` `include_only` filter omits a skill from that entry.
- **Factual skill-drift check**: runs [`../skill-drift/scripts/check_skill_drift.py`](../skill-drift/scripts/check_skill_drift.py) against `<registry>/skills-claims.json` (plus auto-scanned `#anchor` slugs and `` `<target>` › *Heading* `` pointers) and folds any `FAIL` or `STALE` claims into the lint error count (see [`/skill-drift`](../skill-drift/SKILL.md)).

### Step 2: Reconcile Loaders (Claude Code, Antigravity, Gemini CLI)

Run it again with `--apply` when check mode planned changes. If the plan unlinks anything, list those names and ask first: an unlink takes a skill away from every session. With `--apply` the script:

1. Replaces any monolithic target symlink with a real directory.
2. Creates a missing link, or repoints a wrong one, for every general skill, every Profile and every allow-listed project skill across all enabled targets.
3. Prunes a link into `<registry>` whose target is gone.
4. Unlinks a link into `<registry>/Projects/` for a project skill that is not allow-listed (Rule 3), and says why.
5. Reports dead links that point elsewhere, without touching them.

### Step 3: Check `.agents/skills.json` & Global Antigravity Config

The script checks the `.agents/skills.json` of every workspace in a project's `.workspaces`; also read the active workspace's file when it is not one of them. Antigravity scans each entry's direct children, so every `Projects/<Project>` folder (or repo skills folder) whose skills that workspace needs must be listed.
The script also audits `~/.gemini/config/skills.json`. Because `~/.gemini/config/skills/` links all skills including `~/.agents/skills/`, redundant entries in `skills.json` are reported as warnings to avoid duplicate skill loads.

### Step 4: Update the README inventory

In `<registry>/README.md`, recount the skills by group and kind, and update the summary line and the inventory table (alphabetical). Update the _Current live state_ paragraph if the linking rules changed.

### Step 5: Git status

Run `git -C <registry> status -s` and list new or modified skills that are not committed.

---

## Sync script

[`sync_skills.py`](sync_skills.py) next to this file holds the lint and the link rules. It finds the registry from its own location, so it runs before any skill is linked. In the shell, [`../../claude.bash`](../../claude.bash) defines `sync-skills` (runs check mode with `--exit-pending` and prompts before `--apply` only on exit status `10`); [`../../code.bash`](../../code.bash) defines a check-only alias fallback when `claude.bash` is not sourced. For manual symlink loops without Python, see [`references/manual-linking.md`](references/manual-linking.md).

```bash
python3 -I <registry>/sync-skills/sync_skills.py            # check: lint, planned link changes across targets; writes nothing
python3 -I <registry>/sync-skills/sync_skills.py --apply    # fixes ~/.claude/skills, ~/.gemini/config/skills, ~/.gemini/skills
```

- `--config-only` reconciles only the config links and touches no loader target; it cannot be combined with `--targets`.
- `--targets <list>` limits reconciliation to specific hosts (e.g. `--targets claude,antigravity`).
- `--apply` refuses to run from any worktree checkout (`.claude/worktrees/`, `.agents/worktrees/`, `.gemini/worktrees/`), which would point links into the worktree. Pass `--registry <main checkout>/skills` to override.
- `Projects/<Project>/.workspaces` lists the workspaces that use the project, one path per line (`~` allowed). For each one present on this machine the check reports project skills that are neither linked nor shipped in a repo's host skills dirs, and problems in its `.agents/skills.json`. A workspace missing on this machine is skipped.
- `.flat-links` and `.workspaces` take one entry per line; blank lines and `#` comments are ignored.
- Exit status `1` when the lint finds errors or a link change fails. `--exit-pending` exits `10` when check mode finds no lint errors (`0` errors) and has link changes to apply; the `claude.bash` wrapper prompts only on exit `10`.
- Output is coloured on a terminal only; piped output, or `NO_COLOR` set, is plain text.

---

## Output

Answer in chat, in this shape:

```markdown
### Skills sync

**Registry:** <N> skills (<general> general, <project> project) · <errors> errors · <warnings> warnings
**Targets:**

- **claude (~/.claude/skills):** created <…> · repointed <…> · pruned <…> · unlinked <…>
- **antigravity (~/.gemini/config/skills):** created <…> · repointed <…> · pruned <…> · unlinked <…>
- **gemini (~/.gemini/skills):** created <…> · repointed <…> · pruned <…> · unlinked <…>

**Held out:** <N> (project skills not allow-listed)

**Errors** (fix before committing): <one line each, as `path: problem`>

**Warnings:** <one line each>

**Workspaces:** <status per workspace>

**Git:** <clean, or the uncommitted skills>
```

---

## Verification

- A second check-mode run plans no link changes across all targets.
- `find ~/.claude/skills ~/.gemini/config/skills ~/.gemini/skills -maxdepth 1 -xtype l` prints only links that point outside `<registry>`.
- Every general skill and every Profile has a link in each target; no project skill outside `.flat-links` does.
- The README counts match the script's counts.
- No `SKILL.md` content changed outside the documented rules.
