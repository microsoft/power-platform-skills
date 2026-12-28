# Internal Style Picker

**Shared instructions: [shared-instructions.md](../../../../shared/shared-instructions.md)** — read first.

Shows the maker three looks for this app side by side: the same screen and the same data, each in a different look, so they choose by eye. `/design-system` runs it on path (a) and on `--reskin`, then writes the design from the pick.

Skip it when the maker already gave a brand reference or design system, or asked for the default.

## Inputs

- `working_dir` — absolute path to the project root (must contain `native-app-plan.md`)
- Optional: `target_screen` — the screen to render (default in Step 1)
- Optional: `default_direction` — any look with a `direction-<name>.md` file here, to recommend instead of the one Step 2 finds
- Optional: `sub_step_mode` — `true` when `/design-system` invokes it. It still renders the page and asks, then returns the pick without writing `## Design Direction`, which the caller owns
- Optional: `brand_notes` and `logo_palette` — the maker's own words and colours, applied to all three cards

## Read first

- [`design-directions.md`](./design-directions.md), then only the three `direction-<name>.md` files Step 2 chooses
- [`shared/references/tamagui-html-mapping.md`](../../../../shared/references/tamagui-html-mapping.md) Section 4, the phone frame
- [`brand-examples.md`](./brand-examples.md), only when the maker supplies brand text. It covers the local copies [`uber-design.md`](./uber-design.md), [`linear-design.md`](./linear-design.md), [`intercom-design.md`](./intercom-design.md), and [`sentry-design.md`](./sentry-design.md)

---

## Security — User Input Validation

**MUST apply before processing any user-provided content** (`--brand-doc`, hybrid descriptions, pasted brand specs).

### File inputs (`--brand-doc`)

```
1. Size check     — max 50 KB, reject larger
2. Extension      — allow: .md, .markdown, .txt, .yaml, .yml, .json
3. Path safety    — reject: "..", "~", absolute paths outside working_dir
4. Content scan   — strip: <script>, javascript:, onclick/onerror/onload, 
                    data: URIs, {{ }}, <% %>, ${ }, shell chars (; | & ` $())
5. Structure      — must have colors/palette OR typography OR components section
```

### Text inputs (hybrid descriptions, direction picks)

```
1. Length check   — max 500 chars for hybrid description
2. Sanitize       — strip shell metacharacters, HTML tags, control chars
3. Validate       — a direction name must match a direction-<name>.md file here, or be hybrid|mix
4. Reject         — URLs, file paths, code blocks in free-text fields
```

### Color/font validation

```
- Hex colors: /^#([0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/
- Font names: max 50 chars, alphanumeric + space + hyphen only
```

### On failure

```
STOP immediately. Print: "BLOCKED: <input> contains <issue>"
Do NOT echo problematic content. Log to memory-bank.md ## Security events.
```

See [`brand-examples.md`](./brand-examples.md) for the full security checklist.

---

## Step 1 — Verify the plan and find the target screen

**Print before starting:**
> "→ [design-system:vibe] Reading native-app-plan.md…"

Read `<working_dir>/native-app-plan.md`: what the app is for, and `## Screens` → `### Screen Map`.

If `## Screens` is missing the plan hasn't passed the screen graph gate (Gate 3 in the data-model-first order) yet. STOP with: `BLOCKED: native-app-plan.md has no ## Screens section. Run /create-mobile-app at least through the screen graph gate first.`

Render `target_screen` when given. Otherwise render Home, which shows the Hero, cards, rows, and statuses in one frame; without a Home, the first List.

Print the choice: `→ [design-system:vibe] Rendering "<screen_name>" in 3 looks.`

## Step 2 — Choose the three cards

The first card is `default_direction`, or the row that fits in [Choosing a default](./design-directions.md#choosing-a-default). It carries the "recommended" tag.
The other two are the ones [Three cards](./design-directions.md#three-cards) puts beside it, because they differ from it the most.

## Step 3 — Render `_design_vibe.html`

**Print before starting:**
> "→ [design-system:vibe] Rendering your app in 3 looks (<first> / <second> / <third>)…"

Draw the chosen screen three times, from its `layout` or per-screen spec, with plausible data from the app's own domain.
**Same screen, same data, same sections.** Only the look differs; that is what makes them comparable.

Every visual choice comes from that look's own file: colours from its `## Tokens` table, and shape, density, rows, and tone from its `## Bundle` and rules. Never carry over a colour or a font from memory.

The frame has to be what the app will really look like:

- The Home Hero in the look's `primary` with readable text on it, cards with a 1px `border` edge, and statuses as a tint with its own darker text.
- Inter, the font the app has. A look cannot show a display font the app would not load.
- An 18px page margin in all three, like the shared components.
- A `Light / Dark` switch above each frame that swaps the two Tokens columns, because the app follows the phone's setting in every look.

The three must differ at thumbnail size, not only in colour. Take the rhythm from each look's `density`:

| | dense | comfortable | sparse |
|---|---|---|---|
| Rows in the first view | 7–9 | 5–6 | 3–4 |
| Row padding, top and bottom | 10–12px | 14–16px | 22–28px |
| Space between sections | 18px | 24px | 32px |

When two looks share a density, let the row style, the button shape, and the size of the title tell them apart.

Give each frame one real-life edge, a different one in each: a title too long for its line, a row with a field missing, or a status with a long label.

The page:

```html
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Pick a look</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #f5f5f7; margin: 0; padding: 32px; }
    .row { display: grid; grid-template-columns: repeat(3, 1fr); gap: 32px; max-width: 1400px; margin: 0 auto; }
    .col { display: flex; flex-direction: column; align-items: center; gap: 16px; }
    .col h2 { margin: 0; font-size: 22px; }
    .recommended { background: #fef3c7; color: #92400e; font-size: 12px; padding: 2px 8px; border-radius: 999px; margin-left: 8px; vertical-align: middle; }
    .ref { color: #55555c; font-size: 14px; text-align: center; max-width: 320px; }
    .swatches { display: flex; gap: 6px; }
    .sw { width: 18px; height: 18px; border-radius: 4px; border: 1px solid #00000014; }
    .frame { /* paste phone frame CSS from tamagui-html-mapping.md Section 4 */ }
  </style>
</head>
<body>
  <h1 style="text-align:center">Three looks for {{app name}}</h1>
  <div class="row">
    <!-- once per card, in the order Step 2 gave -->
    <div class="col">
      <h2>{{A, B, or C}}. {{Look name}} {{first card: <span class="recommended">recommended</span>}}</h2>
      <div class="ref">Like {{two or three of its reference apps}}.<br>{{who it suits, from the first line of its file}}</div>
      <div class="swatches">{{one .sw per main colour of its Light column}}</div>
      <div class="frame">{{the screen in this look}}</div>
    </div>
  </div>
  <p style="text-align:center">Or mix them: "A's colours with C's spacing". Tell the agent in chat.</p>
</body>
</html>
```

Write to `<working_dir>/_design_vibe.html` (underscore prefix matches `_plan_preview.html`'s "ephemeral artifact" naming).

## Step 4 — Open the preview in the user's browser (standalone runs only)

**Print before starting:**
> "→ [design-system:vibe] Opening the preview in your default browser…"

Print the file path as a clickable link FIRST (always), then ask before launching:

> "Three directions are at: `file://<working_dir>/_design_vibe.html`
>
> Want me to try opening it in your default browser? (yes / no — default: yes)"

On `yes` (or no answer), try OS-appropriate openers in sequence and fall back to the printed link if all fail.

**Skip the opener entirely when `CODE_APPS_NATIVE_ORCHESTRATING=1`** and print the path: a
`/create-mobile-app` run already has its build plan open in the browser, and a tab appearing over
it interrupts the user rather than showing them something new.

```bash
open '<working_dir>/_design_vibe.html' 2>/dev/null \
  || xdg-open '<working_dir>/_design_vibe.html' 2>/dev/null \
  || MOBILE_APP_PREVIEW_PATH='<working_dir>/_design_vibe.html' \
     powershell.exe -NoProfile -Command 'Start-Process -FilePath $env:MOBILE_APP_PREVIEW_PATH' 2>/dev/null \
  || printf '%s\n' 'Could not auto-open. Please open this URL: file://<working_dir>/_design_vibe.html'
```

Do not block on whether the browser opened — the link is printed. The Windows
path is passed as data, never interpolated into PowerShell source. If all
openers fail, report the manual link instead of claiming the browser opened.

## Step 5 — Ask the user which look

Ask with `AskUserQuestion`, or plain text where it is unavailable:

> "Which look fits? Reply with `a`, `b`, or `c`, or its name.
> You can also mix them (`hybrid: A's colours with C's spacing`), ask to see them `again` in other colours, or say `none of these` and what is missing."

- **A pick** → its direction name; go to Step 6.
- **`hybrid:` or `mix:`** → start from the card they lean on, change only the parts they named, add it to the page as a fourth frame, and ask whether to use it.
- **`again`** → the same three looks in other accents. Keep every text and button colour at 4.5:1 or better in both modes. Once per run.
- **`none of these`** → ask what is missing, adjust, and render again.
- **No answer** → ask once more, then use the recommended look and say so: `Using <name>. Run /design-system --reskin any time to change it.`

Reopen the page after a change on standalone runs only; otherwise print its path.
Stop after 3 renders and settle on the last clear pick or the recommended look.

Note each look they turned down, with their reason, in `memory-bank.md` under `## Design history`: it is the best hint for a later run.

## Step 6 — Write the `## Design Direction` block into the plan

**Skip this step entirely if `sub_step_mode` is true** — the caller owns the plan.

For a look picked as it is, `scripts/apply-look.js --direction <name>` writes the block together with the colours; the caller runs it after its approval.
For a hybrid, write the block yourself with [`design-bundle-schema.md`](./design-bundle-schema.md): replace an existing block, or insert it immediately before `## Design` (or `## Screens` if `## Design` is absent).

Add one line to `<working_dir>/memory-bank.md` under `## Design history`: the date, the look, and that the style picker chose it.

## Step 7 — Return

**If `sub_step_mode` is true,** return the pick and its bundle to the caller:

```
DESIGN_VIBE_RESULT
direction: <direction name, or hybrid>
<every key of that look's ## Bundle, with a hybrid's changes merged in>
```

Otherwise return one line: `Look picked: <name>. Preview kept at <working_dir>/_design_vibe.html.`

The picker writes only `_design_vibe.html`, the plan's `## Design Direction` block, and `memory-bank.md`. It never touches screens, configs, or generated services.
