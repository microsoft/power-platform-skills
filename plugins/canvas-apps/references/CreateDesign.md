# Canvas Design Direction

A direction is a contract with values; "modern", "clean" and "friendly" are not values. The **layout** is an archetype chosen from the request and the Device; the **world** lends only type, palette, density and the hero. This file owns the archetype menu, the hero and the contract; the session's seed values are in `the rendered Seed guide`, the Foundation kernel in CreateWorkflow.

## Procedure

1. **Scene.** One sentence: who uses it, where, when, on what device, in what light.
2. **Archetype**, in this order: (a) a structure the request names is binding ("dashboard" → L4, "board" → L2, "calendar" or "schedule" → L5, "table" → L1, "form" or "request" → L6); (b) the Device sets the width behavior; (c) the domain picks among the rest (a reason cites only words the request contains); (d) when two or more still fit, Seed's tie-break picks. The primary screen's archetype is the app's. The primary screen is Screen1, the start screen: when the user's first step is setup, Screen1 still answers FOCUS with the hero and offers setup as an action or a pushed screen.
3. **Rut.** Name this category's default look and its predictable opposite, and refuse both in palette, type, top region and hero. A rut never removes a structure the request names or the Device needs.
4. **Seed** (below): read Seed and Treatments.
5. **World.** One world from the audience's own culture, not software (a timetable, a field notebook, a scoreboard), suiting the seed: ground, type voice, hero. Replace it if it lands on the rut or the calibration list.
6. **Commit.** Fill every contract field. The hero or the first block under the top region answers FOCUS; never a launcher (a home of buttons to lists elsewhere). One blueprint per screen.
7. **Self-check.** (a) With the name covered, is it recognizable? (b) Is it off the calibration list? (c) At each Device viewport, are the first record and its action visible without scrolling? (d) Does the primary screen's first viewport hold exactly one hero, live, unrepeated, the hero hand's pick, and is it the SIGNATURE?

**Device viewports.** Phone: 390x844 and 320 wide. Tablet: 1024x768. Desktop: 1366x768. Responsive (or no device word): 1366x768, 900x768 and 390x844. Wide viewports use their width (split panes, grids, columns, side rail); a list, table or dashboard is never a phone column centred in a wide window.

## Archetypes

| ID | Archetype | Choose for (request words, domain) | Phone | Wide (`Wide`, width ≥ 900) |
|---|---|---|---|---|
| L1 | Ledger | "table", "spreadsheet", "inventory", "stock", "budget", "expenses"; records compared by numbers | R4 rows, 2-3 columns, numbers right | R4 table under a column-header row, 4-6 columns; W3 detail pane or full width |
| L2 | Board | "board", "kanban", "pipeline", "stages", "triage"; items moving through ≤ 4 statuses | status switcher, one B1 column | ≤ 4 B1 columns side by side |
| L3 | List-detail | "directory", "manage", "records", "people", "assets"; browse and edit one entity | list screen → detail screen | W3: list pane + detail pane |
| L4 | Dashboard | "dashboard", "overview", "summary", "report", "metrics", "at a glance" | the L4 layout's blocks in one column: ≤ 3 stats, progress or R5, exceptions list (filtered by its kernel predicate) | the L4 layout below |
| L5 | Programme | "schedule", "agenda", "calendar", "timetable", "shifts", "bookings", "routine" | day switcher; R1 time rows for timed events, R6 slot checklist for recurring routines (doses, chores, rounds) | day switcher + W3 (rows + detail) |
| L6 | Stepper | "form", "request", "apply", "submit", "nominate", "sign up"; one-off submissions | P1 step strip (≥ 2 steps), one step per view; one step: F1 groups and submit, no strip | the same, form column (≤ 640), live summary pane |
| L7 | Catalogue | "catalog", "browse", "menu", "products", "rooms"; items chosen by looks | C1 cards one-up | W2 grid, 2-4 per row |
| L8 | Today | "today", "my day", "checklist", "habits", "next"; one person's queue | X1 focus card, then the queue | focus card and queue side by side |

**L4 layouts.** Every L4 keeps live stats that drill, progress or R5, and an exceptions list by its kernel predicate; only the arrangement varies. Count from Seed's tie-break ordinal (wrapping) and take the first that suits the domain, naming it in ARCHETYPE: **A, exceptions first**: the hero, then the exceptions list as the first block, stats as one Meta line or a stat pair in its H1, progress or R5 below; **B, KPI band**: a stat row (≤ 4; a lone progress bar joins it), then progress or R5 trend bars and the exceptions list as two columns; **C, overview and detail** (W3): a ranked list pane (exceptions first) beside a pane with the overall stats and progress over the selected record's detail (Phone: stats, list, then the detail screen).

Navigation: none below two destinations or for a one-screen L6. Phone: N1, or N2 for ≤ 3 short tabs. Tablet, Desktop, Responsive: Seed's nav line. **Nav destinations are peers and never show Back; only pushed screens (detail, edit, receipt, outside `NavItems`) do.** With no nav, every screen but Screen1 is pushed.

## Seed

`the rendered Seed guide` (palette, type, metrics, top form, nav, tie-break, hero hand) and `the rendered Treatments guide` (selected variants and conditional fallbacks) are resolved by the server for this session: copy their values exactly, never adjust them. A missing file is a blocker; never guess values.

1. Write its `Seed:` line as SEED; copy its thirteen palette lines into TOKENS exactly. Only an explicit color or brand in the request overrides the palette (`override: <request words>` in TOKENS). Choose `ClrOk`, `ClrWarn`, `ClrDanger` and category colors with PAIRS ≥ 4.5:1 on their surfaces. Inputs and dropdowns sit on `ClrSurface` with `ClrInk` text and a `ClrRule` border where `describe_control` lists them, never on a `ClrField` fill.
2. Type (fonts, widths, size limits), metrics, the top form (CreatePatterns "Top region") and the nav rule come from Seed; treatments from Treatments.

The title is Title role (Display only with hero H0). Identity is the app's one name, identical wherever it shows: built from the request's own nouns, people, place or organisation, never a name from the exemplars or these references, nor a stock coinage (Daymark, Stock Desk, Supply Register, Shelf Check); with N3 the rail carries it and the top's identity line is `Visible: =!Wide` (summed as `If(<it>.Visible, LhLabel + S1, 0)`). `( )` marks an optional line: context lines are all or none per app; each carries a live domain fact about its screen ("Wed 9 Dec · 5 stops"), never the sample note, "Demo" or "Sample".

## Color and type

- Strategy: **Restrained**, **Committed**, **Full** or **Drenched**. Strong color owns regions (top region, hero, a pane, selected nav, tiles), never every wrapper. No color-only meaning: a category color always sits beside its label. `ClrDanger` marks only a real failure or overdue item; pending or not-yet states use `ClrInkMuted` or `ClrWarn`.
- Every text color is listed with its surface in PAIRS: ≥ 4.5:1 for body, ≥ 3:1 for 18 px+ or bold 14 px+. Text on `ClrField` or `ClrStatePanel` uses that surface's ink, or an accent listed at ≥ 4.5:1 on it.
- **Two tiers.** `SizeDisplay` = 2.5-4 × `SizeBody` (36-56 within Seed's type limits; a numeral or one short word takes the top of the range). Title, Record, Body, Meta, Label step 1.15-1.25: body ≥ 14, meta and label ≥ 12. Rhythm: `S4` between sections, `S2` between a header and its content.
- **Titles** are one or two short words naming the screen's job; section and step headings ≤ 18 characters. **Nav words** are whole words at `SizeBody`; bottom tabs fit `((320 - 32) / <tabs> - 8) / (0.9 × SizeBody)` characters (about 6 for three tabs). **Action labels** are one or two words, at most 14 characters.

## Hero (the display tier)

Screen1's first viewport has exactly one hero, where the eye lands first: a live answer to FOCUS from data or the selection (H0: the first block under the masthead word), never a constant (a count of a fixed menu, catalog or roster), never 0 or "nothing due" beside outstanding work (count it, "3 missed · 1 due", or take the next form); Display role (one line, ≤ 12 characters, `Size: =HeroSize(Self.Text, Self.Width)`; a long name: its first word, never an Id). A block of its own, never the largest of a set of stats, never underlined (H0's first block and H2's name included; a tappable hero ends in " ›"). No other first-viewport text repeats it: the record it names is not the row under it (that list counts what it shows, "3 more rings"); a date or weekday that is not the answer is no hero; a one-word hero never sits under a one-word title (fold the title into its caption or take another form). Seed's hero hand has 3 forms (dealt lead, dealt, always-fits fallback): take the first that fits the domain and answers FOCUS, the fallback only if neither dealt form fits; SIGNATURE records the pick and a one-line reason. No other screen has Display text, except H0's shell title.

## Calibration list (AI-default Canvas looks)

Landing on one without a brief-specific reason fails the self-check: (1) grey ground, blue primary, default Segoe UI; (2) pale page, white shadowed cards, one teal accent; (3) a blue title bar over equal cards; (4) fields stretched across a wide window; (5) KPI tiles that are not live or drill nowhere, over an empty panel; (6) dark ground, one neon accent; (7) warm paper, rust field, condensed caps (unless orange is requested); (8) **the default skeleton**: saturated masthead with a day switcher, near-black focus band, ruled section header, time-gutter rows with a boxed glyph, bottom tabs, in a phone-width column; its parts are allowed where L5 on Phone calls for them, never as another domain's template.

## Contract template (`[working directory]/create-design.md`, ≤6 KB)

```text
SEED: <the Seed: line of the rendered Seed guide>
SCENE: <who, where, when, device, light>
DEVICE: <Phone|Tablet|Desktop|Responsive> -> <viewports>
ARCHETYPE: <L id (L4: and its layout A, B or C)> because <request word | Device | domain | seed a>; other screens: <screen: L id>
RUT: <category default> | OPPOSITE: <its inversion>
WORLD: <world - ground, type voice, signature move>
THESIS: <the idea this app owns, and the default arrangement it refuses>
FOCUS: <the one question the primary screen answers first, in the user's words>
ORDER: <primary screen by pattern ID; Wide: <panes left to right>; Phone: <top to bottom>>
SIGNATURE: <hand H.., H.., H..; picks H id because <one line> - its live copy and source, place on the primary screen; echo: where it recurs at Title size on one other screen>
STRATEGY: <Restrained|Committed|Full|Drenched> - <region: color role, ...>
TOKENS:
  <Seed's thirteen palette lines | override: <request words>> ClrOk= ClrWarn= ClrDanger= ClrCat1..n= (category -> token)
  PAIRS: <text token on surface token = ratio>, ...
  FontUI= FontDisplay= CaseLabel=Upper|None GlyphW=
  SizeDisplay= SizeTitle= SizeRecord= SizeBody= SizeMeta= SizeLabel=
  LhK= RowPad= Radius= ContentMax=<one per app, from the primary archetype: 960 lists, cards, forms | 1280 tables, boards, dashboards, splits> PaneW=<340-420> RailW=<200-240> RuleWeight= StripW=
SCREENS: Screen1, then <Thing>Screen keys; no key equals a collection, variable, formula or data source name
TOP: <m form> - nav screens: <lines with copy> | pushed: <Back variant and lines>
NAV: <N1|N2|N3|none> - <key: Label, ...> (each Label is exactly its screen's TOP title)
TREATMENTS: t <t> (the Treatments guide); archetype-fixed: <slots | none>
ROWS: <record type: R id, leading field>
STATES: empty=<S id + copy>, no-match=<copy>, saved=<copy>, error=<copy>

### P1 Screen1 - <purpose>
FIRST VIEWPORT (<viewport>): <by pattern ID with real copy, per width>; primary action at <place>
BELOW: <remaining sections>
FLOWS: <recipe IDs with fields, collections and the selection variable>
STATES: <which, when true>
```
