# Screens reference

Content catalog for browser screens: fragment format, CSS classes, event format, design tips and file naming. Read when writing a screen for `visual-companion` › *The Loop*.

## Writing Content Fragments

Write just the content that goes inside the page. The server wraps it in the frame template automatically (header, theme CSS, connection status, and all interactive infrastructure).

**Minimal example:**

```html
<h2>Which layout works better?</h2>
<p class="subtitle">Consider readability and visual hierarchy</p>

<div class="options">
  <div class="option" data-choice="a" onclick="toggleSelect(this)">
    <div class="letter">A</div>
    <div class="content">
      <h3>Single Column</h3>
      <p>Clean, focused reading experience</p>
    </div>
  </div>
  <div class="option" data-choice="b" onclick="toggleSelect(this)">
    <div class="letter">B</div>
    <div class="content">
      <h3>Two Column</h3>
      <p>Sidebar navigation with main content</p>
    </div>
  </div>
</div>
```

That's it. No `<html>`, no CSS, no `<script>` tags needed. The server provides all of that.

## CSS Classes Available

The frame template provides these CSS classes for your content:

### Options (A/B/C choices)

```html
<div class="options">
  <div class="option" data-choice="a" onclick="toggleSelect(this)">
    <div class="letter">A</div>
    <div class="content">
      <h3>Title</h3>
      <p>Description</p>
    </div>
  </div>
</div>
```

**Multi-select:** Add `data-multiselect` to the container to let users select multiple options. Each click toggles the item's selected styling.

```html
<div class="options" data-multiselect>
  <!-- same option markup — users can select/deselect multiple -->
</div>
```

### Cards (visual designs)

```html
<div class="cards">
  <div class="card" data-choice="design1" onclick="toggleSelect(this)">
    <div class="card-image"><!-- mockup content --></div>
    <div class="card-body">
      <h3>Name</h3>
      <p>Description</p>
    </div>
  </div>
</div>
```

`.card-image` is a centred flex row with a 16/10 ratio (`scripts/frame-template.html`): give a block mockup `width:100%`, or override with `.card-image { display:block; aspect-ratio:auto }` for tall mockups with notes.

### Mockup container

```html
<div class="mockup">
  <div class="mockup-header">Preview: Dashboard Layout</div>
  <div class="mockup-body"><!-- your mockup HTML --></div>
</div>
```

### Split view (side-by-side)

```html
<div class="split">
  <div class="mockup"><!-- left --></div>
  <div class="mockup"><!-- right --></div>
</div>
```

### Pros/Cons

```html
<div class="pros-cons">
  <div class="pros"><h4>Pros</h4><ul><li>Benefit</li></ul></div>
  <div class="cons"><h4>Cons</h4><ul><li>Drawback</li></ul></div>
</div>
```

### Mock elements (wireframe building blocks)

```html
<div class="mock-nav">Logo | Home | About | Contact</div>
<div style="display: flex;">
  <div class="mock-sidebar">Navigation</div>
  <div class="mock-content">Main content area</div>
</div>
<button class="mock-button">Action Button</button>
<input class="mock-input" placeholder="Input field">
<div class="placeholder">Placeholder area</div>
```

### Typography and sections

- `h2` — page title
- `h3` — section heading
- `.subtitle` — secondary text below title
- `.section` — content block with bottom margin
- `.label` — small uppercase label text

## Browser Events Format

When the user clicks options in the browser, their interactions are recorded to `state_dir/events` (one JSON object per line). The file is cleared automatically when you push a new screen.

```jsonl
{"type":"click","choice":"a","text":"Option A - Simple Layout","timestamp":1706000101}
{"type":"click","choice":"c","text":"Option C - Complex Grid","timestamp":1706000108}
{"type":"click","choice":"b","text":"Option B - Hybrid","timestamp":1706000115}
```

The full event stream shows the user's exploration path — they may click multiple options before settling. The last `choice` event is typically the final selection, but the pattern of clicks can reveal hesitation or preferences worth asking about.

If `state_dir/events` doesn't exist, the user didn't interact with the browser — use only their terminal text.

## Submit Format

The footer bar's **Send to Claude** (`scripts/helper.js`) sends the picks on the page (every `.selected[data-choice]`) and the trimmed message field. The server (`recordSubmit` in `scripts/server.cjs`) appends one line per send to `state_dir/submitted`, with the newest screen's file name:

```jsonl
{"type":"submit","choices":["a"],"message":"A, but keep the header on one line","screen":"layout-v2.html","timestamp":1706000120}
```

`wait-for-submit.sh` renames the file to `state_dir/submitted-<epoch>-<pid>.jsonl` before printing it, so each send wakes one wait and the renamed files keep the history. A screen that takes no answers (the waiting screen of *The Loop*, step 5) carries `data-bs-footer="off"` on any element, and the helper then shows no bar. `choices` is empty when nothing is selected, and `message` is empty when the field was left blank. The bar shows "✓ Sent – Claude is working" once the server has the send, and offers "Send again" as soon as the user edits the message or the picks.

## Design Tips

- **Scale fidelity to the question** — wireframes for layout, polish for polish questions
- **Explain the question on each page** — "Which layout feels more professional?" not just "Pick one"
- **Iterate before advancing** — if feedback changes current screen, write a new version
- **2-4 options max** per screen
- **Use real content when it matters** — for a photography portfolio, use actual images (Unsplash). Placeholder content obscures design issues.
- **Keep mockups simple, but mean every detail.** Focus on layout and structure. In a mockup that will be built, the labels, colours, icons and line counts it shows become the build contract (SKILL.md › *Mockups that will be built*), so draw a detail only when you mean it, and label placeholders as placeholders.

## Readable Screens

The frame follows the OS theme (dark under `prefers-color-scheme: dark`) and styles some bare class names and elements itself. A light wireframe that relies on inheriting those styles comes out as dark text on a dark card.

- **Prefix every class you define yourself** (`wf-`, or the screen's name). The frame classes in *CSS Classes Available* bring the frame's own colours with them. A wireframe class with the same name as one of these gets the frame's style: `.card`, `.cards`, `.card-image`, `.card-body`, `.option`, `.options`, `.selected`, `.mockup`, `.mockup-header`, `.mockup-body`, `.split`, `.section`, `.label`, `.placeholder`, `.pros`, `.cons`, `.mock-*`, `.header`, `.subtitle`, `.main`, `.status`, `.brand`.
- **Leave the bottom edge to the footer bar.** It is fixed to the bottom of every screen, and the helper pads `body` by its height. Don't add a fixed bottom bar of your own, and don't use the ids `bs-footer*`.
- **Set the colours explicitly** on the wireframe's wrapper: a background and a text colour (for example `#fff` and `#1d1d1f`). Headings, tables and plain text inside it inherit that colour. Frame-styled elements that you reuse (`.subtitle`, `.label`, `.option p`) set their own colour, so set theirs too.
- **One sketch per row** when a sketch shows a whole page or tab. Put sketches side by side only when each is narrower than about 450 px. Three full-page sketches side by side shrink to unreadable text and run off the right edge.
- **Check the screen before pointing the user at it.** Take a dark-theme screenshot of the URL and look at it:

  ```bash
  npx playwright screenshot --color-scheme=dark --viewport-size=1400,900 "<url with ?key=…>" <scratchpad>/screen.png
  ```

  Run it from a project that has Playwright installed (`npm --prefix <dir> exec -- playwright …`). Then read the PNG.

## File Naming

- Use semantic names: `platform.html`, `visual-style.html`, `layout.html`
- Never reuse filenames — each screen must be a new file
- For iterations: append version suffix like `layout-v2.html`, `layout-v3.html`
- Server serves newest file by modification time
