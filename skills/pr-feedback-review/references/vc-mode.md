# `--vc` mode

On-demand reference for [SKILL.md](../SKILL.md) › *Step 6*. The `--ui` review, shown as cards in the Visual Companion (vc) pane instead of a localhost page, and continued to the post screen. Implies `--file`. Runs after the artifact is published and the snapshot removed, so it works with standard, `--deep` and `live`. Nothing reaches the PR before the user sends the post screen (step 6).

**Needs:** the tool `mcp__vc__show_screen` (the session runs inside vc) and vc's card contract, `src/plugin/skills/triage/card.md` in the vc checkout (`~/Projects/visual-companion`, or the folder the loaded `vc` plugin comes from). Without the tool, say so and offer `--ui`. Without `card.md`, say which path you looked in and stop.

Script: [review_ui.py](../scripts/review_ui.py), always `python3 -I`. `<md>` is the published artifact. Answers land in `<base>.answers.json`, the same file `--ui` writes, so [ui-mode.md](ui-mode.md) › *Merge rules* hold here too.

## Cards

- One card per thread that has a *Ready-to-Send Reply* block, in `card.md`'s markup and paging (at most 15 per page; ⛔ Blocking first, then by file).
- Card id `t<k>` with `<k>` = the thread's place in the artifact, from 1. Its answers key is `<k-1>:<thread id>` (the key `review_ui.py` uses: section order plus anchor id).
- Tags: the triage category and the *State at head* value from the matrix. Code: the selected-code quote from Step 2.1 ([selected-code.md](selected-code.md)), numbered from its first line. A general thread with no file has no code block.
- The reply field holds the *Ready-to-Send Reply* text. A reply over 1200 characters goes in the card as a read-only `<pre>` with no field, and the card says to comment on it to change it (step 2 then maps it to `adjust`): vc rejects a whole page send when one field passes 2000 characters. Recommend **Fix** for a ⛔ Blocking thread not yet `✅ Fixed`, **Skip** for ⚪ Info, **Reply only** otherwise.
- Screen files: `pfr-<pr>-p<n>.html`, `pfr-<pr>-post.html`.

## Steps

1. Before the first page, `shasum -a 256 <md>`: the `md_sha256` every decisions file of this run carries.
2. **Per page**, after its send, map each card to a decision:
   - Text unchanged and no comment on the card → `accept`.
   - Text changed → `own`, with the field's text.
   - Comments on the card (selector starting `#t<k>`) and text unchanged → `adjust`, with the comments as notes, one per line (a comment on a code line names it: `line <n>: <note>`).
   - **Skip** → `skip`.
   - **Fix** → by the same text rule (`accept`, `own` or `adjust`), and put the key on the held list: its reply waits until the fix is at the PR head.
   - A `defer` or `delegate` verdict: leave that page's keys out, list them as open.
3. Write `{"md_sha256": "<sha>", "threads": {"<key>": {"decision": "...", "own": "...", "notes": "..."}}}` to `<base>.vc-p<n>.json` and run `python3 -I <skill>/scripts/review_ui.py apply <md> <base>.vc-p<n>.json`; after the last page add `--submit`. Exit 2 (the .md changed since step 1): rebuild the cards from the current .md and show the page again as `-v2`. Exit 4: show the card again with its empty field named.
4. `python3 -I <skill>/scripts/review_ui.py merge <md>`, then rewrite each `ADJUST` line it prints as [ui-mode.md](ui-mode.md) step 4 says (Voice pass included), and run the Voice pass on every `own` reply.
5. Run [`/pr-post-comments`](../../pr-post-comments/SKILL.md) in **Draft** mode for the replies not skipped and not held, through its dry run.
6. **Post screen** (`pfr-<pr>-post.html`), instead of the chat preview: per item the thread link, the exact body as the dry run will post it, in a `<pre>`, and an `.options` container with **Post** (`post-<n>`, recommended) and **Hold** (`hold-<n>`), `<n>` the spec item's key. A reply whose spec sets `"resolve"` says so on its item. Under it, read-only, the held replies and the fix each waits for. Its send is the draft's *Post all <N>* for the items left on **Post** ([pr-post-comments](../../pr-post-comments/SKILL.md) › *Modes*).
7. Post them as `/pr-post-comments` › *Modes* says under *After a draft*: re-run its Step 2 and the Step 5.1 dedupe, then Step 5.3 (`--post --only <keys>`). Then update the status fields (SKILL.md › *6.4*).
8. **Held replies**: once the user says a fix is pushed, check it is at the PR head as `pr-post-comments` › *Step 4* (*Which replied threads to resolve*) says, and take those replies through steps 5 to 7.
