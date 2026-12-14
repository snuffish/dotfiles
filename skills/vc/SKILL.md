---
name: vc
description: 'Shows mockups, diagrams and side-by-side options in the Visual Companion browser app, records the pick, and checks a built UI against the agreed mockup. Offer it, never start it unasked, during design or plan work when seeing an option beats reading it. Use for /vc, "show me", "mock it up", "side by side". Not for the design conversation itself (use /brainstorming) or writing a plan (use /plan).'
argument-hint: "<what to show>"
---

# Visual Companion

Launcher and rules for the Visual Companion app (`~/Projects/visual-companion`, command `vc`): a browser page on the Claude Agent SDK where the conversation goes on in a chat rail and screens appear in a pane beside it. Picks come back to Claude as tool results.

---

## Modules

Paths are relative to this skill's real folder. Run `realpath` on the skill's base directory once (it may be a symlink), then resolve each path from there. If any Module cannot be read, stop and report the path. Do not continue without it.

Read these first:

- `../_modules/core.md`
- `../_modules/artifact-protocol.md`: resolves the artifact dir for the brief file; writes no artifact

On-demand references (`references/`):

- [references/screens.md](references/screens.md): `show_screen` markup, frame classes, result and events format, readable screens, file naming

---

## The offer

Never start the app unasked. Ask once with one AskUserQuestion: **open the app** or **decline**.

- Skip the question when the user typed `/vc …` or already said yes to a calling skill's offer.
- Declined → don't offer again this session unless the user raises it.
- A quick pick needs no app: one AskUserQuestion with 2–4 single-select options, each with an ASCII mockup in `preview`.

## When to Use

Decide per question, not per session. The test: **would the user understand this better by seeing it than reading it?**

**Show it visually** when the content itself is visual:

- **UI mockups**: wireframes, layouts, navigation structures, component designs
- **Architecture diagrams**: system components, data flow, relationship maps
- **Side-by-side visual comparisons**: two layouts, two colour schemes, two design directions
- **Design polish**: look and feel, spacing, visual hierarchy
- **Spatial relationships**: state machines, flowcharts, entity relationships as diagrams

**Use plain chat** when the content is text or tabular:

- **Requirements and scope questions**: "what does X mean?", "which features are in scope?"
- **Conceptual A/B/C choices**: approaches described in words
- **Tradeoff lists**: pros/cons, comparison tables
- **Technical decisions**: API design, data modelling, architectural approach
- **Clarifying questions**: anything where the answer is words, not a visual preference

A question *about* a UI topic is not automatically a visual question. "What kind of wizard do you want?" is conceptual: use chat. "Which of these wizard layouts feels right?" is visual: show it.

## Launch from the terminal

The app runs a copy of this session (`vc --fork`), so the conversation, the plan and the files read so far carry over; this session's transcript is never written by the app. Done when the user has the URL and knows the conversation now goes on in the browser.

1. Check the launcher with `command -v vc`. Missing: tell the user to run `~/Projects/visual-companion/install.sh` once on this machine (it builds the app and links `~/.local/bin/vc`; `README.md` there), and stop.
2. Write the brief, what to show and why, to `<artifact-dir>/vc-brief-<topic>.md`. `vc --brief` takes a file path as well as text (`src/server/cli/args.ts` `readBrief`), which spares the shell quoting.
3. Start it where it outlives this session. `CLAUDE_CODE_SESSION_ID` is this session's id (the name of its transcript under `~/.claude/projects/`); `vc` prints `Visual Companion: <url>` and opens the browser itself.
   - Inside tmux (`printenv TMUX` prints a value), open a window in the current tmux session. It prints the pane id; read the URL with `tmux capture-pane -p -t <pane-id>`:

     ```bash
     tmux new-window -d -P -F "#{pane_id}" -n vc vc --fork "$CLAUDE_CODE_SESSION_ID" --brief <brief-file>
     ```

   - Outside tmux, run `vc --fork "$CLAUDE_CODE_SESSION_ID" --brief <brief-file>` with `run_in_background: true` and read the URL from its output. The app then lives only as long as this CLI session and its background jobs: say so to the user.
4. Give the user the URL exactly as vc printed it. The server answers 403 to a request whose Host is not `127.0.0.1` or `localhost` on its port (`src/server/http/auth.ts` `isAllowedHost`), so don't rewrite the host.
5. Tell the user the design conversation continues in the browser, and **⟲ Back** there returns to this session (*Back in the launching session*); nothing else to do here until then. End your turn.

Gotchas:

- Open a window in the current tmux session: a separate detached session started from a Claude session can vanish with its process before printing anything, while a window in the attached session stays up.
- `vc` reads the subscription token from `~/.claude/settings.api-key.json` and refuses to start when Claude would bill an API key instead; a rejected token shows as a failed badge with the fix (`src/server/cli/env.ts`, `src/server/session/chat-controller.ts` `TOKEN_REJECTED`).
- Your settings' `defaultMode` applies in the app as in the CLI. `vc --permission-mode default` asks before every tool your rules don't allow, as approval cards in the chat rail.

## Inside the app

When `mcp__vc__show_screen` is among your tools, you are the app's agent: show screens directly, never launch `vc` again. The app's system prompt (`prompt.md`) carries the rules; read [references/screens.md](references/screens.md) before your first screen; it is the full catalog.

- `show_screen({file, html})` blocks until the user presses **Send to Claude** and returns `{choices, fields, ranks, sliders, comments, message}`. `message` binds like a chat message.
- Before each screen, say in one line what is on it. Use a new file name each time (`layout-v2.html`).
- Every option screen carries a recommendation box and a "Recommended" badge.
- Iterate on the current screen until it is validated, then move to the next question.

## Mockups that will be built

When a pick will become code, the build must look like the mockup, not like a paraphrase of it. Builds have drifted from agreed mockups again and again: light soft buttons in place of a dark toolbar, badges with names where the mockup had icons only, a two-line header in place of a one-line bar. Prose descriptions lose these details, and a builder's "design-system default" quietly replaces them.

1. **Draw it buildable.** Before the first option screen, read the sibling component the build will extend and draw with its look: the same controls, colours and density. When an option departs from that look on purpose, label the departure on the screen ("dark bar, not a Radix button row"), so the pick decides it.
2. **Build contract.** When a screen is agreed, call `mcp__vc__submit_contract({screen, rows})` with its element inventory (`src/server/decisions/contract.ts` `submitContract`): one row per element, region by region and in screen order, with the exact label text; dark or light and filled or outline; icon, text or both; the number of lines; and what it replaces or removes. The app's prompt gives the field names and the row limit. The user checks each row; fix the rows they flag and submit again until the contract's `state` is `agreed`. vc keeps it as `contract-<mockup>.json` in the session folder (`ContractStore.save`); hand its rows and the mockup's absolute path to the calling skill, which copies them word for word into the design it writes. Nothing the mockup shows is "left to the builder". A change found during the build is a question for the user, asked before you build the change.
3. **Compare before done.** After building, the UI phase ends with *Compare* below, never with a self-ticked "screenshots match".

## Compare (after building)

Run this at the end of any UI phase whose plan or design names an agreed mockup, even when the building session never opened the app itself. The plan's Compare step counts as the user's request, so skip the offer question. From the terminal, launch the app (*Launch from the terminal*) with a brief naming the plan, the mockup and the running page; the steps below run inside the app.

1. Bring the running page to the state the mockup shows, using the same data, tab and open popover, at an `http://localhost:<port>/…` URL (`127.0.0.1` and `[::1]` also pass; a dev server is fine).
2. Call `mcp__vc__compare_screen({screen, url})`, with `screen` the agreed mockup's file name, a mockup the app has shown (the session you forked from counts; otherwise show it again under that name first); add `themes: ["light", "dark"]` when the app has a dark theme. vc screenshots the mockup and the page, diffs them and shows the user the compare screen (`src/server/screens/compare.ts` `compareScreen`). Never build a compare screen yourself: vc refuses file names starting with `compare-` or `contract-` (`src/server/screens/show-screen.ts`).
3. Judge every contract row element by element: label text, dark or light, icon or text, number of lines. Fix every ✗, or list it as an open question if fixing it needs a decision. Then compare again.
4. The phase is done when the result says `approved: true` (the user picked Approve). Report done only then, and name any row they accepted as a ✗.

## Ending

1. State the pick in chat with the screen's file name and the path of `result.json` (`<artifact-dir>/.visual-companion/<app-session>/`, `src/server/session/session-files.ts`). If the pick will be built, submit the build contract too (*Mockups that will be built*, step 2) and give the path of its `contract-<mockup>.json`, in the same folder as `result.json`. Then stop: the build continues in the original session after ⟲ Back.
2. The user leaves with **⟲ Back**, which denies waiting approvals, cancels a waiting screen and closes Claude Code (`src/server/session/hub.ts` `backToCli`); the server then exits. With `--fork` it returns to the **original** session, not the app's copy (`src/server/session/session-switcher.ts` `handoverFor`). Once the copy has run a turn, it writes `handback.md` in the vc session folder (`src/server/session/handback.ts`) and prints one line naming it, which reaches the launching session when vc ran as its background job. Where it goes (`src/server/cli/args.ts` `returnTargetOf`):
   - **⟲ Back to CLI** (the default): back to the terminal session vc was started from; `claude --resume <original id>` if it was closed.
   - **⟲ Back to Claude app**, when vc was started from a Claude desktop app session (`CLAUDE_CODE_ENTRYPOINT=claude-desktop`): opens `claude://code/continue?session=<CLAUDE_CODE_HOST_SESSION_ID>`, which shows that session where it is (`originAppUrlOf`); `claude://resume?session=<id>` when vc forked another session.
   - `vc --return-to cli|desktop` overrides the detection. `vc --back-to copy` hands over the copy instead (the desktop app then imports the copy as a second session, and the original becomes the older one); use it only when the user asks.
3. An unused app exits after 4 hours idle (`src/server/cli/lifecycle.ts`).

Mockups and contracts stay in `<artifact-dir>/.visual-companion/` for later reference. This skill writes no artifact of its own; a calling skill records the decision in its design. A plan that builds a pick copies the session folder into its own `<suffix>/` first (`plan` › _Agreed mockup in the inputs_), since a hand-over to another machine copies only `*-<suffix>.md` and `<suffix>/`. **Save to repo** on an approved build also writes a decision record to `docs/decisions/NNNN-<mockup>.json` and `.md` in the repository, uncommitted (`src/server/decisions/decision-record.ts` `saveDecision`).

## Back in the launching session

When vc's exit output or the user's message names `handback.md`, read that note first. It lists the copy's session id, the picks, each build contract's state and file, and Claude's last reply in the app (`src/server/session/handback.ts` `renderHandback`). Continue from it here; never resume the copy.
