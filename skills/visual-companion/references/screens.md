# Screens reference

Catalog for `show_screen` screens in the Visual Companion app: markup, frame classes, result and events format, readable screens and file naming. Read it when writing a screen inside the app (`visual-companion` › *Inside the app*). App code lives in `~/Projects/visual-companion`; paths below are relative to it. The app's system prompt (`prompt.md`) carries the short form of these rules.

## Writing a screen

Pass a fragment to `mcp__vc__show_screen({file, html})`. The server wraps it in the frame (`src/server/http/http.ts` `screenDocument`) with the frame CSS and the screen runtime (`src/runtime/`). Screens run in a sandboxed iframe with a nonce CSP (`src/server/http/auth.ts` `screenHeaders`), so a `<script>` or an `onclick` in your markup never runs: declare inputs with attributes and the runtime handles them.

```html
<h2>Which layout works better?</h2>
<p class="subtitle">Consider readability and visual hierarchy</p>
<div class="recommend"><b>My recommendation: A.</b> One column reads faster on a laptop; it costs the sidebar shortcuts.</div>
<div class="options">
  <div class="option" data-choice="a">
    <div class="letter">A</div>
    <div class="content"><h3>Single column <span class="recommended">Recommended</span></h3><p>Clean, focused reading</p></div>
  </div>
  <div class="option" data-choice="b">
    <div class="letter">B</div>
    <div class="content"><h3>Two column</h3><p>Sidebar navigation with main content</p></div>
  </div>
</div>
```

Every option screen carries a `.recommend` box (the pick, the reasons, the cost) and a `.recommended` badge on that option's title.

## Inputs

Each input comes back in the tool result (`src/runtime/index.ts` `state`):

| Markup | Result |
|---|---|
| `data-choice="<value>"` inside `.options` or `.cards`; `data-multiselect` on the container for many | `choices`: selected values |
| `<input name>`, `<select name>`, `<textarea name>`; `<input type="checkbox" role="switch" name>` is a toggle | `fields`: name → value (`"true"`/`"false"` for checkboxes) |
| `<ol data-rank="<list>"><li data-item="<value>">…</li></ol>` (`data-item` defaults to the row text) | `ranks[<list>]`: values in the user's order; the runtime adds drag handles, numbers and Alt+↑/↓ |
| `<input type="range" name min max value data-unit="px">` | `sliders`: name → number; the runtime shows the live value |
| Any element (comment mode: the pane's **✎ Comment** button or C) | `comments`: `[{selector, note}]`; give important regions an `id` so selectors name them |

**Live mockups.** Sliders set `--<name>` (with unit) and `--<name>-n` (bare number) on the page, and rank rows set `--rank-<list>-<item>` to their position from 1, so styles can follow the inputs: `.wf-rail{width:var(--rail_width)}`. Characters other than letters, digits, `_` and `-` become `_` (`src/runtime/inputs.ts` `cssName`).

**Images.** Save the file into the session's `content/` folder (`{{CONTENT_DIR}}` in the system prompt) and use `<img src="files/<name>.png">` (`src/server/http/http.ts` files route).

## Frame classes

Defined in `src/runtime/frame.css`:

- Choices: `.option` inside `.options` (with `.letter`, `.content`); `.card` inside `.cards` (with `.card-image`, `.card-body`).
- Mockups: `.mockup` (`.mockup-header`, `.mockup-body`), `.split` (side by side), `.pros-cons` (`.pros`, `.cons`), `.placeholder`.
- Wireframe parts: `.mock-nav`, `.mock-sidebar`, `.mock-content`, `.mock-button`, `.mock-input`.
- Text: `h2` page title, `h3` section heading, `.subtitle`, `.section`, `.label`.
- Recommendation: `.recommend`, `.recommended`.
- `vc-*` classes belong to the runtime.

## Result and events

`show_screen` returns `{status, file, result}` (`src/server/screens/show-screen.ts`):

- `sent`: `result` is `{choices, fields, ranks, sliders, comments, message}`. `message` is the text the user typed in the composer; it binds like a chat message.
- `superseded`: you showed another screen first. `cancelled`: the user left (tab closed past the grace period, or Back to CLI).

Each send is also written to `<artifact-dir>/.visual-companion/<app-session>/result.json`, and each click and comment to `events` in the same folder, one JSON line each (`src/server/session/session-files.ts`). The events show how the user got to the pick: clicks on other options first can reveal hesitation worth asking about.

## Design tips

- **Scale fidelity to the question**: wireframes for layout, polish for polish questions.
- **Explain the question on each screen**: "Which layout feels more professional?", not "Pick one".
- **2–4 options** per screen.
- **Use real content when it matters**: placeholder text hides design problems.
- **Mean every detail.** In a mockup that will be built, its labels, colours, icons and line counts become the build contract (`visual-companion` › *Mockups that will be built*): draw a detail only when you mean it, and label placeholders as placeholders.

## Readable screens

- **Prefix every class you define yourself** (`wf-`): a class named like a frame class gets the frame's style.
- **Set colours explicitly** on your wireframe's wrapper: a background and a text colour. The frame is light (`frame.css` `body`); a dark wireframe needs its own colours.
- **One full-page sketch per row.** Put sketches side by side only when each is narrower than about 450 px.
- The comment list takes a column at the right edge while comments exist (`frame.css` `body.vc-has-comments`); leave that edge free of fixed elements.

## File naming

- Semantic names: `platform.html`, `layout.html`; iterations `layout-v2.html`.
- Never reuse a name: the server refuses to overwrite a screen (`src/server/session/session-files.ts` `writeScreen`).
