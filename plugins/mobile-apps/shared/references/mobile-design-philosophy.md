# Mobile Design Philosophy

Required reading for `screen-builder` and `native-app-planner`. Defines **why** screens look a certain way.
Colour and size names here are the app's own theme names. Write them bare in a v3 app (`text0`, or `text-text0` as a class) and with a `$` in a v2 app (`$text0`). Companion docs: `screen-templates.md` (archetypes), `tamagui-component-recipes.md` (snippets), `accessibility-checklist.md` (a11y).

---

## Quality Bar

Every screen should feel like a top iOS App Store (Apple HIG) and Android Google Play (Material 3) app — generous whitespace, clean alignment, borderless native headers, and clear hierarchy. These defaults apply to every generated app unless the user explicitly asks for a different layout or style. Screenshot your screen next to a flagship native app — if it looks busier, boxed-in, or more cramped, fix it.

### Seven Universal Cross-Screen Consistency Rules

Every generated screen in any mobile app — whether a storefront, catalog, CRM, approval tool, personal tracker, or field workflow — must obey these seven universal rules so no two screens contradict each other:

1. **One shared date & time formatter:** Whenever an app displays dates or times, check `src/utils/index.ts` and use the shared `@/utils` helpers exported by the project consistently across all screens — on newly prepared apps, use `formatDueDate` (`Today`, `Tomorrow`, `2 days overdue`, or `29 Jun` beyond 7 days) and `formatShortTime` (`15:52`) alongside `formatDate` / `formatRelative`; on older existing apps (e.g. `/edit-app`) where `formatDueDate` / `formatShortTime` are not yet exported, use the app's existing exported `@/utils` date/time helpers (`formatDate`, `formatDateTime`, `formatRelative`) consistently rather than importing missing symbols (or have the orchestrator add the helper once outside parallel builder waves). Never mix `6d`, `6 d`, `4 days open`, and `29 June 2026` in the same app. Only show clock times when records carry real scheduled times; otherwise show priority/rank order.
2. **Red has one meaning only:** Reserve `statusOverdue` / red strictly for **error, overdue, failed, critical, or destructive** states. Never use red for the current step, active selection, neutral metadata (such as `"Unassigned"`), or decorative markers — active selection always uses the brand accent.
3. **One brand accent across light & dark:** Dark mode uses a lighter/richer tint of the same brand hue (`accentBase` / `accentDeep`), never an unrelated accent colour that makes dark mode feel like a different app.
4. **Four radius tokens only:** Capsule (`rounded-full` / `rounded="full"`) for buttons and pills, `12px` (`rounded-xl` / `rounded={12}`) for photos/thumbnails, `16px` (`rounded-2xl` / `rounded={16}`) for cards, and `24px` (`rounded-[24px]` / `rounded={24}`) for bottom sheets and modal dialogs. Avoid mixing arbitrary radii (`9`, `10`, `14`, `18`, `20`, `22`, `26`).
5. **One native navigation model:** Keep 4–5 destination tabs, keep action triggers (such as Scan, Quick Add, or Compose) as quick actions (header / floating action / primary CTA) rather than pretending they are tab destinations, never use a hamburger menu on iOS, and hide the tab bar on pushed detail/flow screens.
6. **One icon per concept:** Use the exact same Ionicons glyph everywhere a concept appears across screens (e.g. Search, Filter, Add, Share, Bookmark/Cart, Directions, Scan, Alerts).
7. **Primary CTA in the bottom thumb zone + safe exits:** Keep primary actions in the bottom `BottomActionBar` on pushed detail and action screens. When a screen has multi-step or long editable input, use a consistent labelled exit/draft action (such as `Save & exit`, never an unlabelled `X` that silently discards work); place a clear warning under irreversible submits (such as placing an order, final approval, or sign-off); and keep choice/rating controls neutral until tapped (never pre-select an answer).

---

## 1. Visual Hierarchy

Every screen has **at most one solid primary CTA (`accentBase`)** and one primary piece of information. Per-row actions and secondary controls use `variant="outlined"`, `variant="quiet"`, or tonal `accentSoft` pills so primary actions never compete with each other on the same viewport; gated actions stay clearly disabled (`bg="surface2"` + `color="text2"`, never translucent `opacity` over a bright fill) until prerequisites are met.

| Role | Tamagui | Size |
|---|---|---|
| Screen title (`large`) | `ScreenHeader` (`variant="large"`) | 32px iOS / 28px Android |
| Pushed detail / sub-screen bar | `ScreenHeader` (`variant="compact"`, `onBack`) | 17px iOS (centered) / 20px Android (left) |
| Context switcher / search top bar | `ScreenHeader` (`variant="context"` or `"search"`) | Single compact row (`44–48pt`) |
| Hero value or title | `Hero` | 18px and up, bold |
| Section header | `SectionHeader`, size 5, weight 600 | 16px |
| Row title and body | size 4 or 5, `text0` | 15–16px |
| Secondary | size 3, `text1` | 14px |
| Caption / meta | size 2, `text1` | 13px |

### Native App Headers (App Store & Play Store Defaults)

- **Borderless at rest (`y = 0`):** `ScreenHeader` defaults to `bordered={false}`, matching Apple HIG and Material 3 `elevation: 0` top bars. Use `bordered` only when a sticky bar sits over scrolling content.
- **Let large headers scroll:** On tab roots and list screens, place `ScreenHeader` (`variant="large"`, `"context"`, or `"search"`) inside `ListHeaderComponent` or the `ScrollView` so it scrolls naturally rather than pinning ~130px of chrome above every list.
- **Pick the generic OS header shape that fits the screen's primary verb** (unless the user specifies another):
  - `variant="large"` — default borderless Large Title (optional uppercase `eyebrow` *above* title, quiet right avatar/icon).
  - `variant="context"` — compact single-row active location, site, store, workspace, or account switcher (`contextIcon` + `title` + optional `onContextPress` caret + right circular icon actions), avoiding a redundant 28px tab title.
  - `variant="search"` — Search-First Pill Top Bar (inline search + optional `searchTrailingAction` such as scan/filter + right avatar) for screens users open primarily to browse or search a catalog, inventory, or directory.
  - `variant="compact"` — single-row `44–52pt` bar with `onBack` integrated on the left of the **same row** for every pushed Detail or sub-screen. Never stack a separate `< Back` bar on top of a second `ScreenHeader`.
- **Quiet top-right chrome:** Prefer 1–2 circular icon buttons or an avatar in `rightAction` rather than wide text buttons that force the title onto two lines.

- **Weight:** `700` titles, `600` section headers, `400` body. Never bold body text.
- **Color:** Primary `text0`, secondary `text1`. Accent (`accentBase`) for the primary action, what is selected, and at most one intentional focal highlight per screen.
- **Spacing:** More space = more importance. If two texts are equally spaced, user assumes equal importance.

### Typography Pairing

When the aesthetic direction calls for it (Editorial, Soft/Organic), pair a **serif heading font** with a **sans-serif body/UI font**. For Industrial, Refined Minimal, and Bold/Expressive, use a single sans-serif family and differentiate through weight alone.

| Aesthetic direction | Heading font | Body/UI font | Headline tracking | Body lineHeight |
|---|---|---|---|---|
| Editorial | Serif (Lora, Playfair) | Inter (default) | -0.5 to -1.0 at size 7 and up | 1.6x |
| Soft / Organic | Rounded sans (Nunito) | Inter | -0.3 at size 7 and up | 1.5x |
| Industrial | Inter mono-weight stack | Inter, with `mono` for codes | 0 (weight only) | 1.4x |
| Refined Minimal (default) | Inter | Inter | -0.3 at size 8 and up | 1.5x |
| Bold / Expressive | DM Sans bold | DM Sans lighter weight | -0.5 to -0.8 | 1.5x |

**Negative tracking on headlines:** Apply `letterSpacing` of -0.5 to -1.0 at text size 7 (22px) and above, and never below size 6. This pulls letters closer and makes headings feel authoritative, not loose.

**Line height for body:** Long-form body text (detail screen descriptions, onboarding copy) uses 1.5–1.6x line height for reading comfort. Dense list rows use tighter default (1.3x).

**Column width for prose:** On content-heavy screens (detail, onboarding), keep prose to about 62 characters a line with `max-w-[520px]`. A phone does this by itself; it matters on a tablet and in a wide browser.

**Full pairing configs and font loading instructions** → see `typography-and-tone.md`.

---

## 2. Spatial Rhythm

Use the theme's spacing steps, whose real sizes are in [tamagui-versioned-authoring.md](tamagui-versioned-authoring.md#sizes). They are not Tailwind's 4px grid: step 4 is 18px.

| Area | Step |
|---|---|
| Page margin, left and right | 4 (18px), the same on every section |
| Between sections | 5 (24px) |
| Between cards or rows | 3 (13px) |
| Inside a card | 4 (18px) |
| Label to input | 2 (7px) |

**One left edge.** The header title, section headings, cards, and the first item of a sideways row all start at the page margin. `ScreenHeader`, `ScrollRow`, and `FilterChipRow` already do, so keep them outside any wrapper that adds its own margin.

---

## 3. Information Density

- **List rows:** 2–3 lines max. Title (bold) + description + optional meta. Keep at most 1–2 semantic pills per card (such as status or deadline) — render secondary attributes (zones, codes, categories, locations) as crisp plain `text1` text rather than gray capsules around every field.
- **Cards:** 1 title, 1 subtitle, 0–1 action. Never nest a bordered card inside another bordered card, and never repeat identical `"Open … >"` link copy on every tappable card (the whole card is tappable — a subtle `›` chevron is enough).
- **Settings & Profile:** Follow native iOS Settings / Material 3 **grouped settings rows** — a compact identity row plus grouped `surface1` sections containing concise 1-line `InfoRow` (short non-wrapping labels), `SwitchRow`, and `ActionRow` items separated by hairline `<Separator />` so preferences stay visible above the fold. Never fill mobile settings/status cards with multi-sentence explanatory paragraphs, and never nest dead-looking gray `surface2` summary boxes inside `surface1` cards (they read as disabled input fields).
- **Forms:** 3–5 visible fields before scroll. Group with section headers.
- **Glance Test:** Can user understand this screen in 2 seconds from title + one visual element alone?

### Home Screen

Design Home for **this app's actual first job** — never stamp `[Title + Subtitle + MetricPill Strip + 1-Col Card Stack]` across different apps. User-requested layouts always take precedence; otherwise default to the native mobile opening that fits the prompt's primary verb:

- **Browse / search visual items (`browse-catalog`):** `ScreenHeader variant="search"` (with optional inline scan/filter `searchTrailingAction`) + compact category chips + **2-column visual `MediaCard` grid** (`FlatList numColumns={2}`, `columnWrapperStyle={{ gap: 12 }}`, `imageHeight={120}`) or horizontal `ScrollRow` visual shelf. Skip status-count `MetricPill` rows on browse/catalog screens.
- **Scheduled work / live queue (`day-plan`):** For apps where people work through a day's stops, jobs, shifts, or visits: `ScreenHeader variant="context"` (quiet context + sync pill when relevant) + concise working progress summary (`N of M done`) + **one `Up next` spotlight hero card** (thumbnail photo, urgency, primary CTA) + **compact 2-line rows** with 44pt photo thumbnails (or avatars/numbers) and trailing `›` chevrons so 6–9 items fit scannably instead of 4 bulky identical cards.
- **High-volume triage, approvals, CRM, or tickets (`dense-list`):** Scrolling `ScreenHeader variant="large"` + one embedded-count `SegmentedControl` + dense inset grouped 2-line rows (~8–9 items/screen with 44pt avatars/thumbnails & trailing chevrons) + optional swipe actions with visible button equivalents.
- **Schedule / editorial / personal hub / concierge (`editorial-hub`):** Scrolling `ScreenHeader variant="large"` (optional `eyebrow` above title) + generous whitespace + curated `<Hero>`, day-strip, or visual story/timeline cards.
- **Universal list & detail craft (all app types):**
  - **One filter control per list:** Embed counts directly inside `SegmentedControl` (e.g. `Open (8) | Pending (3) | Closed`) instead of stacking a `MetricPill` count row, a `SegmentedControl`, and a redundant section count heading above the same list.
  - **Media-first Detail screens (when an entity has imagery):** Lead Detail with a full-bleed photo hero (with a strong gradient scrim under overlaid translucent `<` Back / action controls so text and icons stay readable in direct sunlight) followed by a concise summary/facts block tailored to the domain (e.g. price & specs for a product, 2×2 quick facts for an asset/record, key details for an event). Never render a giant empty grey box with a tiny line icon as a detail hero.
  - **Progressive disclosure & completion moments (when an app has multi-step workflows):** Collapse completed checklist steps to 1-line check rows and expand conditional sub-forms (such as rejection reason, defect photo, or exception note) **inline** instead of modal ping-pong. After an irreversible submission or final sign-off, show a focused confirmation state confirming what was saved (and queued upload status if offline), with the app's natural next action (`Done`, `View receipt`, or `Start next` for sequential queues).
- **Show real content in the first viewport.** Never bury Home behind welcome filler, boilerplate status boxes, pinned multi-layer header chrome, or tall 2×2 / 3-column KPI number grids that push actual items below the fold.
- **Keep chrome quiet and honest.** Show the primary action once (never repeated in the header, banner, and every row), use the app's own domain words, keep a single `px-4` (18px) left gutter (`ScrollRow` for horizontal rows), and give every section its own next-step empty state.

### Images, Counts, and Tab Bars

- **Use 2-column grids for visual photo catalogs.** When people scan or pick items by picture (products, dishes, produce, assets, venues, equipment), default to a **2-column compact `MediaCard` grid** (`FlatList numColumns={2}`, `imageHeight={120}`) so 4+ items appear in the first viewport, and open a `BottomSheet` or Detail screen on tile tap rather than repeating two full-width action buttons under every photo. Keep photo framing consistent (`contentFit="cover"` + `onError` fallback to an `accentSoft` icon tile). An entity with no image field gets a text-first row, not a stand-in picture.
- **Keep counts on one line.** A row of `MetricPill` filters without pushing real content down the screen; `StatTile` takes at most two per row.
- **Keep tab labels to one short word** (about 10 characters), so they still fit at larger text sizes.
- **Hide the tab bar on pushed Detail/Form screens.** Owning `<Tabs>` layouts hide the tab bar on pushed child routes so a sticky `BottomActionBar` sits directly above the home indicator (`includeSafeArea`) rather than double-stacking on top of the tab bar. Keep each entity's detail route inside the folder of the tab that owns its list so tapping a row never flips the active tab highlight to an unrelated tab.
- **Let the navigator size the tab bar.** Its default height and padding include the home indicator or Android's navigation buttons. A `height` or `paddingBottom` in `tabBarStyle` replaces that space and puts the labels underneath them.

---

## 4. Touch & Interaction

- Primary actions → bottom of screen (easy thumb reach). Destructive → harder to reach + confirm.
- Touch targets: minimum 44×44pt. Use `hitSlop` on small elements.
- One-handed use is the default phone posture: frequent actions live in the lower half or in native bottom chrome; top-right actions are secondary or mirrored by an accessible row/menu action.
- Full-width rows highlight on press; buttons/standalone cards may dim or scale slightly when motion policy allows. Avoid scaling every row.
- Swipe actions: always provide a visible button alternative.

### Input Ergonomics

- Reduce typing with defaults, recent values, native pickers, steppers, segmented controls, camera/scan, location, and lookup rows before asking for free text.
- Tamagui `Input` / `TextArea` use web-standard keyboard hints: `inputMode`, `type`, `autoComplete`, `enterKeyHint`, and `onKeyDown`. Raw React Native inputs retain their native keyboard props.
- Dates use native date/time pickers. Numbers use numeric keyboards and tolerant parsing. Long text uses `TextArea`, not a tiny single-line input.
- Forms preserve user work: validation/network failures never clear fields; dirty cancel/back requires confirmation; long or multi-step forms need a draft/save-resume path.

---

## 5. Color — 60/30/10 Rule

| Share | Role | Names |
|---|---|---|
| **60%** | The page and its text | `surface0`, `text0`, `text1` |
| **30%** | Cards, fields, dividers | `surface1` with a `surface3` border, `accentSoft` for a soft tint |
| **10%** | What matters now | `accentBase`, and the status pairs |

>3 non-neutral colors visible at once = too busy. Strip one.

**No raw colours.** A hex value, `white`, or a stock grey stays the same in dark mode and ignores the brand. The theme's names follow both.

**Cards have an edge.** A card is `surface1` with a 1px `surface3` border. In light mode the page and the card are close in colour, so without the border a card disappears. `surface2` is a plain mid-grey that belongs to no brand: use `accentSoft` for a tinted fill and `surface3` for a track or divider.

**Status colours come in pairs.** Use `statusPendingBg` with `statusPending` text, and the same for `Complete`, `Overdue`, `InProgress`, `Draft`, and `Cancelled`. Each pair is readable in both modes; a mix such as white on a status colour is not. Always add a word or an icon, never colour alone.

**On the Hero, everything is `accentOnAccent`.** Accent and status colours disappear against it, so progress uses `ProgressBar` with `onAccent`, and a legend uses words.

**Dark mode** comes from the same names. Never pick a colour by checking the theme.

**Readable text only.** Helper text, inactive tabs, metadata, chevrons, and icons people act on use `text1` or stronger.

---

## 6. Loading, Empty & Error States

**Loading:** Skeleton shapes matching real content layout — never centered spinner. Skeleton row = gray blocks matching row height.

**Empty:** Icon + title ("No inspections yet") + subtitle (what to do) + CTA button. Centered in available space.

**Error:** Inline, not modal: `ErrorState`, or `statusOverdue` text beside a field, with a named retry. Auth errors → redirect to login.

**Offline/interruption:** When the approved plan includes an app-owned custom connectivity/status feature (see [connectivity-intent-ownership.md](connectivity-intent-ownership.md)), mount `OfflineBanner` once in the shared signed-in shell (`app/(app)/_layout.tsx`) so **every** screen — including detail, form, and workflow screens, not only Home — shows live connectivity and queued-upload state. For ordinary Mobile Offline Profile apps without an approved custom connectivity feature, let the native Host render offline/sync status instead of adding a duplicate app banner. Form submit failures keep the user's input in place and offer retry. Long-running workflows should be resumable after app backgrounding or navigation away.

---

## 7. Industry-Adaptive Design

| Industry | Density | Color | Typography | Touch | Key pattern |
|---|---|---|---|---|---|
| Enterprise/LOB | Medium-high | Minimal accent, blue CTA | Inter, no decorative | Standard 44pt | Dense rows, metadata-rich |
| Consumer | Lower | Brand accent prominent | Custom font OK | Standard | Larger radius, imagery |
| Field/Ops | High | High contrast, status colors | Larger body, 5 or 6 | 52pt+ | Camera/scan forward, offline indicator |
| Finance | Medium | Blue dominant, conservative | High-contrast, no decorative | Standard | Whitespace, trust signals |
| Healthcare | Lower | Warm, approachable | Rounded sans-serif | Standard | Friendly illustrations, compassionate copy |
| Education | Medium | Bright, playful | Slightly rounded | Standard | Gamification, streaks |
| Productivity | High | Near-monochrome | System font, mono for data | Standard | Strong grid, batch ops |

---

### Field/Ops Workflow Screens

Inspection, dispatch, safety, maintenance, aviation, warehouse, and route apps need workflow-specific screens, not just CRUD screens with different labels.

| Workflow | Mobile UX shape |
|---|---|
| Active assignment | `Hero` with the assignment and its action, `ProgressBar` when it has steps, one `MetricPill` row, recent activity |
| Walkaround / ordered checklist | Sticky step header, Step N / total, previous/next controls, evidence capture, defect chips, completion gate |
| Scan / location gate | Camera/scan target or manual fallback, GPS confidence state, retry path, supervisor override with audit note |
| Severity triage | Segmented severity filters, status chips, dense asset rows, active-filter count, high contrast status text |
| Dispatch / hand-off | Ready/submitted queue, lock/sign-off state, biometric/PIN gate if required, immutable completion summary |
| Audit history | Toggle between per-step grouping and chronological log, timestamp + actor + action rows, verification/hash status when relevant |

Use saturated status/accent colors only when they improve field readability. Yellow/orange still need dark readable text unless contrast has been measured.

---

## 8. Micro-Details (Quality Signals)

1. **Consistent radius:** `rounded-4` for cards and photos, like the shared parts, one other for buttons and fields, and a circle for avatars.
2. **Text truncation:** Titles `numberOfLines={1}`, descriptions `numberOfLines={2}`.
3. **Separator vs gap:** `<Separator />` between different concepts, `gap` within same section.
4. **Button hierarchy:** At most **one** solid primary (`accentBase` with `accentOnAccent` text on `Button.Text`) per viewport; all other buttons and per-row actions are `variant="outlined"`, `variant="quiet"`, or tonal `accentSoft`. Disabled/gated primary actions must look clearly muted (`disabled`) alongside a 1-line reason. Never `theme="blue"`, `"active"`, or `"primary"`: they ignore the brand. A delete is a quiet button that opens `ConfirmDialog`.
5. **Icon + text:** Icon-only OK in headers. In body, always pair with label.
6. **Consistent row structure:** Same height, padding, info architecture in a list.
7. **Header weight:** Borderless on `surface0` at scroll `y = 0` (`ScreenHeader` default); add `bordered` only on sticky headers once content scrolls underneath.
8. **Intentional space:** Use `mt="auto"` to push actions to bottom naturally.
9. **Codes people read out or compare,** such as a serial number, may use `fontFamily="mono"` when the look has one. Prices, dates, and times stay in the body font.

---

## 9. Emotional Design (Peak-End Rule)

One "remarkable moment" per flow after significant effort:

| Trigger | Response |
|---|---|
| Core task done | Checkmark animation + personalized summary |
| Milestone reached | Badge/context card ("5th inspection this week") |
| Long form completed | Summary card of what was submitted |
| First-time action | "You're all set" + next-step CTA |

Endings: brief confirmation after save, undo after delete, silent draft save on navigate-away.

---

## 10. Aesthetic Direction

| Direction | When | Characteristics |
|---|---|---|
| **Industrial** | Field ops, maintenance | Monospace data, uppercase tracked labels, edge-to-edge rows, single accent |
| **Editorial** | Content, learning | Serif headings, generous line height, minimal cards, section numbers |
| **Refined Minimal** | Productivity, enterprise (default) | Inter, precise weight hierarchy, low-radius bordered cards |
| **Soft / Organic** | Healthcare, wellness, consumer | Rounded sans-serif, warm shadow, tinted surfaces |
| **Bold / Expressive** | E-commerce, social | Saturated brand color, strong shadows, full-color accent cards |

---

## 11. Layout Beyond Cards — Content-First Design

### Cards vs. bare content

**Don't use cards for:** Dense lists (>7 items) → edge-to-edge rows. Key-value data → info rows. Sequential content → timeline flow. Reading/prose (detail body, help text) → straight on the page.

**Use cards for:** Genuinely grouped content. Different semantic levels. Interactive items (drag/reorder). Stats/summary data that needs visual separation.

Cards add visual noise to reading flows. If a screen's primary purpose is reading or writing, put the text straight on the page with no card. Cards are for grouped interactive content or visually distinct data units.

### Section break spacing

Between major sections use step 5 (24px), and step 6 (32px) on screens people read. Inside a section keep to steps 2 and 3, so what belongs together looks together.

| Content type | Container | Between sections | Inside |
|---|---|---|---|
| Reading (detail body, help) | Straight on `surface0`, no card | 6 | 3 |
| Rows of records | One card per row, or one card with dividers | 3 between cards | 2 |
| Home | `Hero`, then cards and rows | 5 | 3 |
| Form fields | Straight on `surface0` | 5 between groups | 2 from label to input |

### Layout follows content type, not component type

Do not default to "wrap everything in a Card." Ask: is this content meant to be **read**, **scanned**, or **interacted with**?
- **Reading** → bare content on paper, generous spacing, max-width constraint
- **Scanning** → dense rows with separators, tight spacing
- **Interacting** → cards with press styles, standard spacing

### Structured asymmetry

Rows need not be symmetrical: a date on the left, the title in the middle, the status on the right. Keep each group tight and the space between groups generous.

**Centered text is wrong** outside of empty states and onboarding. Left-align all content flows.

---

## 12. Shadows & Polish

A card's border does the work; `shadows.sm` from `@/tokens` adds a little depth in light mode. In dark mode a shadow is invisible, so the `surface3` border is what separates a card from the page.

**Hairline rules:** `borderBottomWidth={0.5}` between list items. 0.5px on retina = refined; 1px = clunky.

**Status indicators beyond pills:** Colored dot prefix (`● Open`), left border accent (3px), uppercase tracked text. Reserve filled pills for high-priority states.

---

## 13. Anti-Patterns Checklist

Before returning, check none of these are present:

- [ ] Centered text at top of screen (left-align except empty/onboarding)
- [ ] Equal-padding card stack with nothing else
- [ ] Buttons saying "Submit"/"OK" instead of action-specific labels
- [ ] Skeleton shapes that don't match populated layout
- [ ] Same border radius on everything
- [ ] Engineer-facing strings shown to users
- [ ] Emoji as icons (use `Ionicons`)
- [ ] Generic "No items" empty state without icon/explanation/CTA
- [ ] Long forms with no progress indicator
- [ ] Long/multi-step forms with no draft or resume path
- [ ] Inputs using the default text keyboard for numbers, phone, email, URL, dates, or search
- [ ] Primary action only in the top-right corner on a phone screen
- [ ] `allowFontScaling={false}` on readable text
- [ ] >3 non-neutral colors visible at once
- [ ] A card with no visible edge, or a grid of number tiles where one `MetricPill` row would do
- [ ] A status shown in anything but its own pair, or by colour alone
- [ ] Stock greys (`surface2`, `color4`, hex) where a brand colour name exists
- [ ] A pale strip behind the status bar in dark mode, because `SafeAreaView` has no `backgroundColor`
- [ ] A hard bottom border under a top header at scroll `y = 0`, or a `< Back` bar stacked above a second `ScreenHeader` on a pushed detail screen
- [ ] Two or more competing full-width solid primary (`accentBase`) buttons on the same screen, or a sticky footer double-stacked above a visible tab bar
- [ ] Nested bordered cards inside bordered cards, 4+ gray pills on a single list card, or giant 1-column photo catalog cards where a 2-column `MediaCard` grid fits
- [ ] Multi-sentence instructional paragraphs inside Settings or Profile cards, dead gray `surface2` inset boxes inside `surface1` cards, or wrapped 2-line key labels in `InfoRow`s

If 3+ are present, fix before returning.
