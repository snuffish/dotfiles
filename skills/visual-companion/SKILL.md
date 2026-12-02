---
name: visual-companion
description: 'Shows mockups, diagrams and side-by-side options in a local browser tab or as ASCII previews in the terminal, records the pick, and checks a built UI against the agreed mockup. Offer it, never start it unasked, during design or plan work when seeing an option beats reading it. Use for /visual-companion, "show me", "mock it up", "side by side". Not for the design conversation itself (use /brainstorming) or writing a plan (use /plan).'
argument-hint: "[browser|terminal] <what to show>"
---

# Visual Companion Guide

Companion for showing mockups, diagrams, and options in a browser tab or in the terminal.

---

## Modules

Paths are relative to this skill's real folder. Run `realpath` on the skill's base directory once (it may be a symlink), then resolve each path from there. If any Module cannot be read, stop and report the path. Do not continue without it.

Read these first:

- `../_modules/core.md`
- `../_modules/artifact-protocol.md`: resolves the artifact dir for `--project-dir`; writes no artifact

On-demand references (`references/`):

- [references/screens.md](references/screens.md) — content fragments, CSS classes, events and submit format, design tips, file naming

---

## The offer

Never start a session unasked. Ask once with one AskUserQuestion: **browser**, **terminal**, or **decline**.

- Skip the question when the user typed a medium (`/visual-companion browser …`) or already said yes to a calling skill's offer.
- Declined → don't offer again this session unless the user raises it.

## When to Use

Decide per-question, not per-session. The test: **would the user understand this better by seeing it than reading it?**

**Show it visually** when the content itself is visual:

- **UI mockups** — wireframes, layouts, navigation structures, component designs
- **Architecture diagrams** — system components, data flow, relationship maps
- **Side-by-side visual comparisons** — comparing two layouts, two color schemes, two design directions
- **Design polish** — when the question is about look and feel, spacing, visual hierarchy
- **Spatial relationships** — state machines, flowcharts, entity relationships rendered as diagrams

**Use plain chat** when the content is text or tabular:

- **Requirements and scope questions** — "what does X mean?", "which features are in scope?"
- **Conceptual A/B/C choices** — picking between approaches described in words
- **Tradeoff lists** — pros/cons, comparison tables
- **Technical decisions** — API design, data modeling, architectural approach selection
- **Clarifying questions** — anything where the answer is words, not a visual preference

A question *about* a UI topic is not automatically a visual question. "What kind of wizard do you want?" is conceptual — use chat. "Which of these wizard layouts feels right?" is visual — show it.

## Terminal mode

No server. Each visual question is one AskUserQuestion:

- 2–4 single-select options per question, each with an ASCII mockup in `preview` (monospace markdown).
- `preview` works on single-select questions only; the tool adds "Other" itself; at most 4 questions per call.
- Monospace only. When the question needs colour, fonts or clicks, suggest browser mode once.
- The answer (plus any notes) is the pick.

## Switching

Change medium only when the user says so. Stop the server first when leaving browser mode (*Ending*).

## How It Works (browser mode)

The server watches a directory for HTML files and serves the newest one to the browser. You write HTML content to `screen_dir`, the user sees it in their browser and can click to select options. Selections are recorded to `state_dir/events`.

Every screen, framed or full document, gets a fixed footer bar from `scripts/helper.js`: the current picks, an optional message field and a **Send to Claude** button (Ctrl+Enter in the field also sends). Pressing it is how the user tells you they are done with a screen. The server appends the send to `state_dir/submitted`, and `scripts/wait-for-submit.sh`, which you leave running in the background, exits and wakes you (*The Loop*).

**Content fragments vs full documents:** If your HTML file starts with `<!DOCTYPE` or `<html`, the server serves it as-is (just injects the helper script). Otherwise, the server automatically wraps your content in the frame template — adding the header, CSS theme, connection status, and all interactive infrastructure. **Write content fragments by default** ([references/screens.md](references/screens.md)).

## Starting a Session

`scripts/` sits beside this SKILL.md; run every script as `<skill-dir>/scripts/<name>`, where `<skill-dir>` is this file's folder (never relative to the user's checkout).

`--project-dir` is mandatory and is always the artifact dir (`artifact-protocol` › *Artifact directory*). Never omit it: the `/tmp` fallback deletes mockups on stop.

```bash
# Start AFTER the user picks browser mode. --open auto-opens their browser on
# the first screen; --project-dir persists mockups and enables same-port restart.
bash <skill-dir>/scripts/start-server.sh --project-dir <artifact-dir> --open

# Returns: {"type":"server-started","port":52341,
#           "url":"http://localhost:52341/?key=ab12…",
#           "screen_dir":"<artifact-dir>/.superpowers/brainstorm/12345-1706000000/content",
#           "state_dir":"<artifact-dir>/.superpowers/brainstorm/12345-1706000000/state"}
```

Save `screen_dir` and `state_dir` from the response, and `<session-dir>`, the folder that holds both (the JSON has no field for it). With `--open`, the browser opens itself when you push the first screen — you don't need to ask the user to open it, but still share the URL as a fallback (headless/remote setups won't auto-open).

**The URL contains a session key (`?key=…`).** The server rejects any request
without it, so always give the user the **complete** URL from the `url` field —
never strip the query string, and never hand out a bare `http://host:port`. The
key gates HTTP and WebSocket access so a stray browser tab or another machine on
the network can't read the screens or inject events. After the first load the
browser remembers the key via a cookie, so reloads and `/files/*` assets work
without repeating it.

**Finding connection info:** The server writes its startup JSON to `state_dir/server-info`. If you launched the server in the background and didn't capture stdout, read that file to get the URL and port. Session directories live under `<artifact-dir>/.superpowers/brainstorm/`.

**Launching the server by platform:**

- **Claude Code:** default mode works — the script backgrounds the server itself. On Windows the script switches to foreground mode; use `run_in_background: true` on the Bash call, then read `state_dir/server-info` on the next turn.
- **Codex:** reaps background processes; the script detects `CODEX_CI` and switches to foreground mode. Run it normally.
- **Gemini CLI:** add `--foreground` and set `is_background: true` on the shell tool call.
- **Copilot CLI:** add `--foreground` and start it with Copilot CLI's background shell mechanism (on Windows, call Git Bash's `bash.exe` from the PowerShell tool).
- **Other environments:** the server must keep running across turns. If your environment reaps detached processes, use `--foreground` with your platform's background mechanism.

If the URL is unreachable from your browser (common in remote/containerized setups), bind a non-loopback host:

```bash
bash <skill-dir>/scripts/start-server.sh \
  --project-dir <artifact-dir> \
  --host 0.0.0.0 \
  --url-host localhost
```

Use `--url-host` to control what hostname is printed in the returned URL JSON.

## The Loop

1. **Check server is alive**, then **write HTML** to a new file in `screen_dir`:
   - **Required: confirm the server is alive before referring to the URL or pushing a screen.** Check that `state_dir/server-info` exists and `state_dir/server-stopped` does not. If it has shut down, restart it with `start-server.sh` using the **same `--project-dir`**. Every start creates a new session dir: take `url`, `screen_dir`, `state_dir` and `<session-dir>` from the restart's JSON, drop the old ones, push the current screen again as a new file, and start a new wait on the new `state_dir` (step 2). The port and key usually carry over, so the open tab reconnects. The server auto-exits after 4 hours idle (configurable with `--idle-timeout-minutes`).
   - Use semantic filenames and never reuse one ([references/screens.md](references/screens.md) › *File Naming*)
   - Use your file-creation tool — **never use cat/heredoc** (dumps noise into terminal)
   - Server automatically serves the newest file
   - Prefix the classes you define yourself, and take a dark-theme screenshot of the page before step 2 ([references/screens.md](references/screens.md) › *Readable Screens*)

2. **Start the wait, tell the user what to expect, and end your turn:**
   - Unless a wait from an earlier step is still running, start one in the background:

     ```bash
     bash <skill-dir>/scripts/wait-for-submit.sh <state_dir>
     ```

     Claude Code: `run_in_background: true`; its exit re-invokes you. Other hosts: their background mechanism; with none, run it in the foreground as the last call of the turn. Keep one wait per session.
   - Remind them of the URL (every step, not just first)
   - Give a brief text summary of what's on screen (e.g., "Showing 3 layout options for the homepage")
   - Tell them how to answer: "Pick an option if you like, add a note in the bar at the bottom, and press **Send to Claude**. You can also reply here."

3. **When the wait exits, or the user writes in the terminal:**
   - Exit 0: its output is one JSON line per send, with `choices`, `message` and `screen` ([references/screens.md](references/screens.md) › *Submit Format*). `choices` is the pick, `message` is the user's feedback, as binding as a terminal message. Several lines mean several sends: the last one wins, read the earlier ones for context. A line whose `screen` is not the screen you just pushed answers an earlier screen: read it as context, and start a new wait for this one.
   - Exit 2 (`server-stopped`): the server is gone. Restart it per step 1 before the next screen.
   - Exit 3 (`timeout`, 4 hours by default, `--timeout-minutes N`): say so in chat and wait for the terminal.
   - The user wrote in the terminal instead: that message is the feedback; the wait keeps running and serves the next screen.
   - Read `state_dir/events` too if it exists ([references/screens.md](references/screens.md) › *Browser Events Format*): the clicks before the send show how the user got to the pick.

4. **Iterate or advance** — if feedback changes current screen, write a new file (e.g., `layout-v2.html`). Only move to the next question when the current step is validated.

5. **Unload when returning to terminal** — when the next step doesn't need the browser, stop the running wait (Claude Code: `TaskStop`) and push a waiting screen to clear the stale content:

   ```html
   <!-- filename: waiting.html (or waiting-2.html, etc.) -->
   <div data-bs-footer="off" style="display:flex;align-items:center;justify-content:center;min-height:60vh">
     <p class="subtitle">Continuing in terminal...</p>
   </div>
   ```

6. Repeat until done.

## Mockups that will be built

When a pick will become code, the build must look like the mockup, not like a paraphrase of it. Builds have drifted from agreed mockups again and again: light soft buttons in place of a dark toolbar, badges with names where the mockup had icons only, a two-line header in place of a one-line bar. Prose descriptions lose these details, and a builder's "design-system default" quietly replaces them.

1. **Draw it buildable.** Before the first option screen, read the sibling component the build will extend and draw with its look: the same controls, colours and density. When an option departs from that look on purpose, label the departure on the screen ("dark bar, not a Radix button row"), so the pick decides it.
2. **Build contract.** When a screen is agreed, write its element inventory in chat and hand it to the calling skill, which copies it word for word into the design it writes. That design file is the contract's only lasting record, because this skill writes no artifact. Write one row per element, region by region and in screen order, with these columns: the exact label text; dark or light and filled or outline; icon, text or both; the number of lines; and what it replaces or removes. Add the mockup's absolute path. Nothing the mockup shows is "left to the builder". A change found during the build is a question for the user, asked before you build the change.
3. **Compare before done.** After building, the UI phase ends with *Compare* below, never with a self-ticked "screenshots match".

## Compare (after building)

Run this at the end of any UI phase whose plan or design names an agreed mockup, even when the building session never started a companion session itself. If no server is running, start one in the medium the plan names. The plan's Compare step counts as the user's request, so skip the offer question.

1. Bring the running page to the state the mockup shows, using the same data, tab and open popover. Then screenshot it in the light theme, and also in the dark theme when the app has one.
2. Push a `compare-<screen>.html` screen. Put the mockup on the left: paste the agreed screen's markup and `<style>` into the page. Do not use an `<iframe>`: the server sends `X-Frame-Options: DENY` and `frame-ancestors 'none'`, so the frame stays blank. Put the screenshot on the right: save the PNG into `screen_dir` and show it with `<img src="/files/<name>.png">`. Below them, show the build contract with a ✓ or ✗ on every row, judged element by element: label text, dark or light, icon or text, number of lines. Then start the wait and end your turn (*The Loop*, step 2).
3. Fix every ✗, or list it as an open question if fixing it needs a decision. Then push the compare screen again.
4. The phase is done when the user approves the compare screen, by a send from the footer or in the terminal. Report done only then, and name any row they accepted as a ✗.

## Ending

1. State the pick in chat. In browser mode, add the paths of the screen and of the `state_dir/submitted-*.jsonl` file (or `state_dir/events`) it came from. If the pick will be built, write the build contract too (*Mockups that will be built*, step 2).
2. Browser mode only: stop the server. A wait still running then exits 2; that exit needs no action.

   ```bash
   bash <skill-dir>/scripts/stop-server.sh <session-dir>
   ```

In browser mode, mockups stay in `<artifact-dir>/.superpowers/brainstorm/` for later reference. This skill writes no artifact; a calling skill records the decision.

## Reference

- Screen catalog: [references/screens.md](references/screens.md)
- Frame template (CSS reference): `scripts/frame-template.html`
- Helper script (client-side, footer bar included): `scripts/helper.js`
- Wait for a send: `scripts/wait-for-submit.sh`
