---
name: priis-ai-profile
description: "[Project: GR.PRIIS.AI] Base profile for the GR.PRIIS.AI repo (models for GR.PRIIS, the sensitive-comments detector): layout, tracker and PR tooling, commit and PR title format, review rules, contract touchpoints with GR.PRIIS, CI that must be queued by hand, verify commands, worktree hydration and report language. Load before /code-review, /pr-desc, /commit, /implement-feature or /plan --review there. Load ONLY when working in the GR.PRIIS.AI repository."
user-invocable: false
---

# `priis-ai-profile` — GR.PRIIS.AI base profile

The GR.PRIIS.AI answers to the *Shared fields* of the `project-profile` Module, plus the optional fields the Commands named in each row read. There is no Command profile for this repo; a field a Command needs that is not here falls through to the repo's `AGENTS.md` (`project-profile` › *Resolution order*). Facts marked *verified <date>* were checked against the code on that date; when the code has moved on, follow the code and update the date here.

Workspace (*verified 2026-12-02*): one git repo, `GR.PRIIS.AI`, at `~/Projects/GR/GR.PRIIS.AI`, on `origin/main`, beside `GR.PRIIS` under the `GR` folder. One model today, `models/sensitive-comments/`, whose root is the .NET 11 solution (`SensitiveComments.slnx`, `src/`, `tests/`); its layout, commands and rules are the *Layout* and *Rules* sections of the repo's own `AGENTS.md`, and its runbook is `models/sensitive-comments/docs/workflow.md`.

---

## Profile fields

| Field | Value |
|-------|-------|
| **Layout** | Single repo, the **producer**. `GR.PRIIS` consumes it through two published packages, never through source: the `GR.PRIIS.AI.SensitiveComments.Core` NuGet package (GR.Library feed) and the `priis-detector-onnx` Universal Package. A change GR.PRIIS must see ships as a new package version plus a pin bump PR in `GR.PRIIS`; there is no counterpart PR in the same change. |
| **Tracker & PR tooling** | As `priis-profile` › *Tracker & PR tooling* (Azure DevOps org `<org>` from `git remote get-url origin`, project `PRIIS`, the same `az`-first personal override), with repository `GR.PRIIS.AI`. PRs target `main`. |
| **PR labels** | None used (*verified 2026-12-02*: recent PRs carry no labels). |
| **Commit and PR title format** | `#<work item id>: <Imperative subject>`, in English, for commits and PR titles alike (`git log --no-merges --format=%s origin/main`). PRs complete as squash merges titled `Merged PR <n>: <PR title>`. |
| **PR template** | `docs/pull_request_template.md`: *PR Classification* (names the model), *PR Summary* with *Key impacts*, a *Checklist* of the repo's rules (leaks, contract files, Core version, decisions.md row, holdouts), *Bug description*, and `Resolved: #<work item id>`. |
| **CI** | `devops/ci-sensitive-comments.yml` has `trigger: none`, and the repo has no build policy, so no PR gets a build on its own, draft or published. Queue it by hand right after opening the PR: `az pipelines run --id <definition id> --branch <branch>` (id in memory `priis-draft-prs-get-no-ci`). It builds, checks format, runs the tests (and the `torch` category on cpu), packs Core, runs `leaks`, gates on `parity` of the pinned package and publishes the `detector-evals` report. |
| **Verify** | `./scripts/priis-ai sensitive-comments test` (format check, `dotnet test`, `leaks`). Tests that need libtorch are `[Explicit, Category("torch")]` and do not run there; run them only when a change touches the trainer (`-p:TorchBackend=cpu`, as CI does). |
| **Review rules** | No `.claude/rules/`. What reviewers flag is the *Rules* section of the repo's `AGENTS.md` (leaks after training-data changes, synthetic-only eval cases, holdout scoring once, real comments never in git or logs, `--yes` only on the user's go-ahead, publishing needs approval, `decisions.md` row per new pin, Core's four generic files reference no detector types) plus the PR template's *Checklist*. Style is enforced by the build (`.editorconfig` with `TreatWarningsAsErrors`: CA1515 `internal` Cli types, IDE0130 namespaces match folders except in Core, no `Console` in Core). |
| **Contract touchpoints** | With GR.PRIIS: the files embedded in Core (`assets/contract/selftest.json`, `name-spans.json`, `wire-names.json`, `abbreviations.txt`, `not-names.txt`, `reserved-personnummer.txt`); a changed `name-spans.json` row is a contract change, since GR.PRIIS classifies name spans by shape. Core's public types (`DetectorResult`, `Finding`, `ModelPackage`). The package's `min_core_version`, which must not rise above the Core GR.PRIIS pins without a pin bump of both. GR.PRIIS pins, on `feature/31438_detector-resource-isolation` (not yet on main): `backend/devops/detector.lock.json` (ONNX) and `backend/Directory.Packages.props` (Core, still under its pre-rename id `GR.PRIIS.SensitiveComments.Core`, so the next pin bump also switches the id). The review export format GR.PRIIS writes and `import-reviews` reads (the *Reviewer corrections from PRIIS* section of `models/sensitive-comments/docs/workflow.md`). Release steps: the repo skill `detector-release`. |
| **Repo skills** | `.claude/skills/detector-round` (train, score and record a candidate), `.claude/skills/detector-release` (publish and pin) and `.claude/skills/detector-eval-case` (add or change a hand-written case in `assets/evals`). Load them for that work; they win over this profile where they overlap (`core` › *Precedence*). |
| **Report language** | English for commits, PR titles and descriptions, artifacts and posted comments. Chat follows the user's language. |
| **Known drift** | `models/sensitive-comments/docs/decisions.md` rows before 2026-11-29 use the old `GR.PRIIS.SensitiveComments.*` names on purpose (row "The projects take the repo's prefix"). The Python ML core is gone (cutover 2026-11-28); a reference to `python/`, `uv` or `just` is stale. |
| **Implementation mode** | `workspace`: edits land in `<repo>/.claude/worktrees/<slug>` (`git-worktrees` › *Modes*); `/no-wt` opts out. |
| **Worktree include list** | None. Build output and model packages under `models/sensitive-comments/model/` are git-ignored and stay in the main checkout; a worktree that evaluates a package passes `--model-dir` with the main checkout's absolute path. The real-holdout ledger lives in the real-data folder, not the repo, so a worktree cannot bypass it. |
| **Dependency hydration** | None: `dotnet build` restores. A 401 from the GR.Library feed is an expired feed credential (memory `nuget-feed-401-fix`). Dependency symlinking: **off**. |
| **Shared local services** | None in this repo. Training runs on the GPU machine (`--backend cuda`); a long run there pins the code it builds, so hold source edits until it ends. |
| **Skill-review checks** | Read by `/skill-review`. No drift script, claims file, byte budget or CI gate for repo skills. Repo skill text never names personal skills or tooling (`~/.terminal`, `claude-mem`, registry-only skills). |
