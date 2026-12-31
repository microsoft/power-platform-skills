# Canvas App Lint (blocking)

Use the host's search tool or inspect the current YAML to check every pattern in the scope shown; `;` separates patterns. "0": no match allowed; "=": two counts must be equal. Also per formula: equal counts of `()`, `{}`, `[]` and quotes. Report each failure as the control and the property as written.

| ID | Scope | Pattern | Rule |
|---|---|---|---|
| MC1 | screen | line 1 `^Screens:$`; `^      - ` | file skeleton; exactly 1 match (the root) |
| MC2 | screen | `RGBA\(`; `ColorValue\(`; `Size: =\d`; `Size: =SizeDisplay`; `Font\.'` | 0: tokens only (unless `Fonts: literal`); Display text uses `HeroSize(` |
| MC3 | screen | `Control: GroupContainer` = `DropShadow: =DropShadow.None` | = |
| MC4 | screen | `LayoutMinWidth: =0` vs controls outside gallery templates | = (a W3 list pane has `=If(Wide, PaneW, 0)`) |
| MC5 | screen | `Appearance: =ButtonAppearance\.` = `Appearance: =ButtonAppearance\.Transparent`; `BasePaletteColor` | =; 0 |
| MC6 | screen | `Control: ModernButton` = ModernButton blocks containing `Color:` | = |
| MC7 | screen, top region/switcher/nav blocks | `Control: ModernButton` | 0 (cells are K Labels) |
| MC8 | gallery blocks | `TemplateSize: .*Self\.`; `TemplateSize: .*Parent\.Width`; `AllItems`; gallery `Height` lines containing `Self.`, `Parent.Width` or `Filter(` | 0: constant gallery sizing |
| MC9 | screen, gallery blocks with `OnSelect` | template Label and Image blocks without `OnSelect:`, or non-K Labels with `TabIndex: =0`; `GroupContainer` blocks with `OnSelect:` but no `AccessibleLabel:`, or not the template's only top child | 0: no dead click zones or row tab stops; only R0 is a container action |
| MC10 | all YAML | `^\s+[A-Za-z]+: =[^\n]*:` | 0: colon means block |
| MC11 | all YAML | `=\x27[\[{(]`; `"=\x27` | 0: no quoted formula |
| MC12 | App | `Set\(\w+, *Blank\(\)\)`; `ForAllSequence` | 0; 0 |
| MC13 | screen | `LookUp\(col\w+, *\w*Id *= *\d+\)` | 0: no hand-written record blocks |
| MC14 | detail and profile screens | `First\(Sort\(Filter\(`; `Last\(`; `Index\(Sort\(` | 0: related sets are galleries |
| MC15 | App, bindings | `Label: "`; `DateLabel` | 0: captions are formatted, not stored |
| MC16 | screen | `varSaved`; `varReceipt` | 0: receipts are screen-local |
| MC17 | screen | `Control: ModernDropdown` = blocks with `Default: =LookUp(` | = |
| MC18 | screen | `Control: Gallery` | ≤ 2 per screen (B1 board: ≤ 4), ≤ 8 per app |
| MC19 | screen | `AccessibleLabel` inside `Control: Label` blocks | 0 |
| MC20 | detail and related screens of dated records | `DayCap\(`; `FmtDay` | ≥ 1 combined |
| MC21 | all YAML | `TextHD\(`; Label blocks with both `AutoHeight: =true` and `Height:` | 0 |
| MC22 | screen | `AutoHeight: =true` in a gallery block that is not `Variant: VariableHeight`, or under a horizontal container; `TemplateSize: =(RowH\b\|RuleWeight\|S\d\|\d)`; in `VariableHeight` blocks: `Parent\.TemplateHeight`, `WrapCount` | 0; 0; 0: CreatePatterns "Rows" |
| MC23 | screen | Label blocks with `AutoHeight: =true` and `Visible:`, or inside a container with `Visible:` | 0: conditional text is an E Label |
| MC24 | screen | wrapped Label blocks with `Visible:` | each has `Height: =TextH(` (`+ S2` for S3) and no `AutoHeight` |
| MC25 | Screen1 and every screen whose key is in `NavItems` | `Back\(\)` | 0: nav destinations have no Back |
| MC26 | screen | gallery blocks whose `OnSelect` sets a selection = those with `Default: =`; `Reset\(gal` | =; 0 |
| MC27 | all YAML | `GUID\(\)` in a `Text` line; `"0\.##"`; `, *"[0#.,]*%"\)`; `SaveData\(` and `LoadData\(` (unless the brief's `Request:` line, never a clarification, names offline or on-device keeping) | 0 |
| MC28 | screen; shell | the root's top region and nav vs `[working directory]/create-shell.md`; create-shell.md vs Seed's top form, the Shell recipes and `the rendered Treatments guide` | identical apart from placeholders |
| MC29 | top region and nav blocks | `Text: .*[▎▌│┃●]` | 0: cell text is exactly its label |
| MC30 | all YAML | `(Visible\|DisplayMode): =.*var\w*Load`; `If\(!var\w*Load` | 0: a restore gates nothing |
| MC31 | screen | `ModernTextInput`, `ModernDropdown` and `ModernCombobox` blocks containing `Fill: =ClrField` | 0: inputs sit on `ClrSurface` |
| MC32 | all YAML | `Variant: GridLayout`; `LayoutGrid`; `^\s+(Height\|Width\|Y\|Layout\w+): .*Self\.Height` | 0: no grids, no self-sized layout |
| MC33 | App | `"(Med\|Item\|Product\|User\|Task\|Test\|Sample) [A-Z0-9]{1,2}"` | 0: real sample names |
| MC34 | App | each `<Name> = <value>;` of `the rendered Seed guide`'s palette, type (the row used) and metrics lines | present verbatim in `App.Formulas` (palette excepted when TOKENS names a request override) |
| MC35 | screen | each `Clr\w+` used vs the names `App.Formulas` defines | all defined: no off-palette color |
| MC36 | shell `## Pushed` | its code block's first YAML line; lines outside the block, and `(?i)\b(above\|insert\|same as\|additional\|instead of)\b` | the root (`con<Prefix>Root:`) written out in full; 0: no prose or delta |
| MC37 | screen | `FirstN\(` | 0, unless the H1 or count over it reads "<n> of <N>" from the same filter, or a K "See all" drills to the whole list |
| MC38 | App; screen | `Lh(Record\|Meta) \* If\(`; `GlyphW \* 0\.\d`; `Lines = Min\([^3]`; each `<List>TitleLines`/`MetaLines`/`ListH` line | 0; 0; 0; contains `Lines(` and `AvgW`: data line counts, no floor |
| MC39 | screen | `Text:` lines with `Left\([^,]+, *([2-9]\|\d\d)\)` (more than an initial) or `…` | 0, except a UI label with `Tooltip:` (CreateBuild "Fit") |
| MC40 | screen | blocks with `HeroSize\(`, and H0's first block, containing `Underline: =true` | 0 |
| MC41 | App | each `IsMissed\w*\(\w+:` definition | contains `DateAdd(`: missed only past grace (CreatePatterns R6) |
| MC42 | App; screen | `Ungroup\(Table\(\{`; `ForAll\(.* As \w+, *If\(` | 0; 0 (CreateBuild "Lists are never padded") |
| MC43 | Screen1 with R6 rows | `Text:` lines of `HeroSize\(` blocks and their sibling Labels: `(?i)\bopen\b` | 0: count missed and due apart |
| MC44 | Screen1 | `Text:` lines of `HeroSize\(` blocks: `Text\([\w.]*Id\b`; `"[A-Z]+-" *&` | 0: a long name shows its first word, never an Id |
| MC45 | screen | blocks with `Width: =PaneW` | each has `FillPortions: =If(Wide, 0, 1)` and `AlignInContainer: =If(Wide, AlignInContainer.Start` |
| MC46 | screen | `ItemDisplayText: [^=]`; `ItemDisplayText: =.*[(&"]` | 0; 0: a stored field |
