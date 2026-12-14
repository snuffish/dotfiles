# CLAUDE.local.md — Personal Configuration & Overrides

Detailed patterns and personal orchestrator skills live in the registered skills registry under `~/.terminal/skills` (see `.agents/skills.json`).

- **Skill profiles:** When invoking `/implement-feature` or `/code-review`, also load `priis-profile` and then the matching `implement-feature-priis-profile` / `code-review-priis-profile`.
- **Repository skills precedence:** Team skills shipped in `.claude/skills/` are canonical for the monorepo; personal registry skills extend them.
- **Registry inventory:** `~/.terminal/skills/README.md`.

## Team review overrides

- `/priis-review`, review worktree: lock with `--reason "review <slug>: in progress session:<session-id>"`, with the session id taken from this session's scratchpad path. Without `session:`, `wt-sweep` (the SessionEnd hook) removes a clean tree when no session's cwd is inside it.

## Every PR has a work item

Applies to every PR I create or draft from a session in this repo, however it was opened (`/commit`, `/pr-desc`, `priis-ship`, by hand). Check right after creating the PR and again when publishing it.

1. Check: `az repos pr work-item list --org <ado-org-url> --id <pr>`. A linked item → nothing to do.
2. None linked → ask me for the parent work item ID. Never guess it; that is the only question. If I answer that there is no work item (e.g. "no ado item, just /commit and /pr-desc"), skip steps 3–6 and do not ask again this session. `/pr-summary` is not a skill; it means `/pr-desc`.
   - **Skill-gap PRs** (a `skill-gaps.md` *Fix it* PR, `priis-skill-gap`, any `Chore:` fixing a skill): don't ask. The parent is the active sprint's skill-gaps User Story:
     ```bash
     az boards query --org <ado-org-url> --project PRIIS --wiql "SELECT [System.Id] FROM WorkItems WHERE [System.WorkItemType] = 'User Story' AND [System.Title] CONTAINS 'skill-gaps' AND [System.State] NOT IN ('Closed', 'Resolved', 'Removed')" -o json
     ```
     Exactly one hit → use it. None or several → ask. Don't filter on `@CurrentIteration('[PRIIS]\\PRIIS Team')`: on 2026-12-11 it still resolved to Sprint 52 and returned the closed story 31912 instead of Sprint 53's 32259.
3. Then create the ticket without asking further and report it: `az boards work-item create`, type Task, area `PRIIS`, iteration = the current sprint (the parent's iteration), assigned to me, title in English, description in plain Swedish written through `/unslop rewrite` (never mimic), summarising the PR and naming it (`!<pr>`).
4. Link it to the parent (`az boards work-item relation add --relation-type parent`) and to the PR (`az repos pr work-item add`).
5. Set its state to match the PR: `Active` for a draft, `Pull Request` once published, `Resolved` once merged (not `Closed`); "close the task" after a merge means `Resolved`.
6. Add `Resolved: #<id>` to the PR description (pass `--draft <isDraft>` on the update so a draft stays a draft).

## Environment facts (don't rediscover)

- Local DB/API work goes through the `priis-local` MCP tools (deferred: load them with one ToolSearch `+priis-local`, `max_results: 20`, before the first call); `scripts/priis-tool.ps1 local db|api` only for multipart `local api` calls, `--out` downloads, SQL files piped into `local db`, `dotnet run` CLI commands and loops a script drives. Writes per `priis-local-stack` §1. There is no `db.py` or `api.py`.
- Local test user Lena (`lena@priis.se`) has the CaseworkerGuided role, which lacks `SystemAction.ListOperations`, so `GET /operations` returns 403 for her (`backend/source/GR.PRIIS.Library/Common/Users/AccessRules/Roles/CaseworkerGuidedAccessRules.cs`). Say so immediately rather than retrying.
- The container registry `indra3acr` is in a different tenant than GR; GR tokens fail with `unknown tenantId`. Local AcrPull is not needed for normal work: note it once and move on, never block on it or repeat "still blocked".
- Before giving an `az` or shell command to copy, double-check the tenant IDs and that there are no trailing commas.
- When I ask for a specific model (Sonnet/Opus) for a subagent or lens, pin the full model ID (e.g. `claude-sonnet-5-5`) and verify it ran on that model: count every `model` value in the agent's output, since the first one is the parent's.

## Agentation browser notes (personal trial)

The `agentation` MCP server (local scope, `127.0.0.1:4747`) carries notes I make on the local priis-web. The toolbar is a patch, not part of any branch: `~/.cache/agent-artifacts/GR.PRIIS/agentation-trial.patch`.

- **Turn on:** `git -C <repo> apply <patch>`, then `npm --prefix frontend/source/priis-web install --no-save agentation@3.1.2`. **Turn off before any commit:** `git -C <repo> apply -R <patch>`. Never commit its files (`agentation-devtools.tsx`, `vite-plugin-jsx-source.ts`, the plugin line in `vite.config.ts`, the toolbar lines in `layout.tsx`, `.claude/launch.json`).
- **Source line:** take a note's `attributes.data-src` (`file:line:col`, stamped by `vite-plugin-jsx-source.ts`). Its `sourceFile` is wrong on React 19. No `data-src` (elements rendered from data, e.g. markdown): use the last `data-src` in `elementPath`.
- **Several sessions see every note.** `agentation_acknowledge` a note before working on it and skip notes another session acknowledged; `agentation_resolve` with a one-line summary only after the fix is verified; `agentation_reply` to ask.
- **Test notes leave the branch as it was.** A note made to test the tool, not by me, gets a throwaway fix: save `git diff -- <file>` to the artifacts dir, then `git restore -- <file>`. On a PR branch, a fix stays only when I asked for that change. `data-src` names the JSX that renders the text; text built by a helper is fixed in the helper.
- Only the first GR.PRIIS session binds the port. When it closes, the browser holds notes locally until a new session starts.
