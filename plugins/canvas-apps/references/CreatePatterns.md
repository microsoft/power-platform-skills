# Canvas Patterns

Build screens from these patterns, bound to kernel names and the bindings; the contract names them by ID. Atoms, states and flow fragments are exact: never merge, drop or simplify their controls. Other patterns are recipes: keep their sizing rules and add CreateBuild's "Layout" and "Fit" lines. `Xx` is the screen prefix; controls are `<type><Prefix><Role>` (`con`, `lbl`, `btn`, `gal`, `txt`, `dd`, `img`, `ico`).

## Atoms

**T — text roles.**

| Role | Font | Size | Weight | Color |
|---|---|---|---|---|
| Display | FontDisplay | `HeroSize(Self.Text, Self.Width)` | Bold | region ink; the hero only (CreateDesign "Hero") |
| Title | FontDisplay | SizeTitle | Bold | ClrInk |
| Record | FontUI | SizeRecord | Bold | ClrInk |
| Body | FontUI | SizeBody | Normal | ClrInk |
| Meta | FontUI | SizeMeta | Normal | ClrInkMuted |
| Label | FontDisplay | SizeLabel | Bold | region ink, `Upper(...)` when CaseLabel=Upper |

**A — AutoHeight text.** Always-visible text outside galleries and horizontal rows (body, facts, notices, record titles) is a direct child of a vertical AutoLayout container: its role's font, size and color, `AutoHeight: =true`, `Wrap: =true`, no `Height`, `VerticalAlign: =VerticalAlign.Top`, four zero paddings, `FillPortions: =0`, `AlignInContainer: =AlignInContainer.Stretch`, `LayoutMinWidth: =0`, `LayoutMinHeight: =0`. Its container's `Height` sums children by name (`PaddingTop + lblXxA.Height + LayoutGap + … + PaddingBottom`), never a fixed number; the viewport needs none. Never a `Visible` condition or a container whose `Visible` can be false, never inside a gallery (except "Rows"), never a `Y` chained off its `Height`. **One-line exception:** top-region lines, H1 titles and Display text are single-line Labels (`Height: =Lh<Role>`; Display: `RoundUp(Self.Size * LhK, 0)`; `Wrap: =false`, no `AutoHeight`) whose literal copy fits `FitW(<copy>, Size<Role>) ≤ 288` on Phone and Responsive (Tablet, Desktop: its column); Display copy is ≤ 12 characters (≤ 10 beside a glyph) and, on Phone and Responsive, fits 288 at the `HeroSize` floor (`Len × GlyphW × SizeTitle × 1.3 ≤ 288`).

**E — estimated conditional text.** Text that can be hidden at first layout (its own `Visible` or a conditional container) keeps its condition and is not AutoHeight: `Wrap: =true`, `Height: =TextH(Self.Text, Size<Role>, Self.Width, Lh<Role>, <aw>)` (`<aw>`: `AvgWDisplay` Title and Label, `CapsW` `Upper` text, `AvgWRecord` Record, `AvgWBody` Body and Meta), plus the A atom's other lines. Never fake hiding by emptying `Text` or swapping fill. A parent sums it as `If(lblXxE.Visible, lblXxE.Height, 0)`.

**K — tap label.** A Label that paints its own token fill and runs `OnSelect` (pointer, Enter, touch); its `Text` is its accessible name. For tabs, segments, chips, nav cells, row action boxes and any action narrower than 96: `Text`, a token `Fill`/`Color` pair, `Font: =FontUI`, `Size`, `FontWeight: =FontWeight.Bold`, `Align: =Align.Center`, `VerticalAlign: =VerticalAlign.Middle`, `Wrap: =false`, `BorderThickness: =0`, `TabIndex: =0`, `FocusedBorderThickness: =2`, `FocusedBorderColor` (`ClrInk` on light fills, `ClrSurface` on dark), `OnSelect`, `Width`, `Height` (a box: `TapMin`), plus CreateBuild's child layout lines. Only a K whose `Fill` equals its surroundings adds `BorderColor: =ClrInk`, `BorderThickness: =RuleWeight`.

**B — swatch button** (actions ≥ 96 wide). A well (`GroupContainer`, vertical, `Fill: =ClrAction`, `Height: =TapMin`, `FillPortions: =0`, the four `Radius*: =Radius`) holding one `ModernButton`: `Appearance: =ButtonAppearance.Transparent`, `Layout: =ButtonLayout.TextOnly` (or `IconBefore` with a listed `Icon`), `Color: =ClrActionInk`, `Font: =FontDisplay`, `Size: =SizeBody`, bold, `Text`, `AccessibleLabel`, `OnSelect`, `FillPortions: =1`, stretch. **Disabled** keeps the shape: well `Fill: =If(<ready>, ClrAction, ClrRule)`, button `Color: =If(<ready>, ClrActionInk, ClrInk)` and `DisplayMode: =If(<ready>, DisplayMode.Edit, DisplayMode.Disabled)`; an E Meta line names what is missing.

**Rule.** A Label with `Text: =""`, `TabIndex: =-1`, `Height: =RuleWeight`, `Fill: =ClrRule` (`ClrInk` under a heading). A strip is the same with `Width: =StripW`. Never a childless container.

## Shells and width

One root `conXxRoot` (`GroupContainer`, `Variant: AutoLayout`, `Width: =Parent.Width`, `Height: =Parent.Height`, `Fill: =ClrGround`, vertical, `LayoutAlignItems: =LayoutAlignItems.Stretch`, `LayoutGap: =0`) is the screen's only child; its `Children:` are the top region, the viewport `conXxView` and any N1 (N3: the rail, then a main column holding them). Viewport: AutoLayout, `FillPortions: =1`, stretch, vertical, `LayoutAlignItems: =LayoutAlignItems.Stretch`, `LayoutOverflowY: =LayoutOverflow.Scroll`, `LayoutGap: =S4`, `PaddingTop: =S4`, `PaddingBottom: =S6`, `PaddingLeft`/`PaddingRight: =Max(S4, (Parent.Width - ContentMax) / 2)`; its children are content patterns with `FillPortions: =0`, containers with an explicit height, A Labels without.

**W1 — column.** The viewport above (a form screen uses `FormMax` in its padding). The padding formula is valid only on direct children of the root or N3 main column; inner containers use `S4`. Phone screens are W1.

**Two columns** (L4 progress beside exceptions; never `GridLayout`). A container (`LayoutDirection: =If(Wide, LayoutDirection.Horizontal, LayoutDirection.Vertical)`, `LayoutGap: =S4`, `Height: =If(Wide, Max(<left>.Height, <right>.Height), <left>.Height + S4 + <right>.Height)`) of two vertical columns (`FillPortions: =If(Wide, 1, 0)`, `AlignInContainer: =If(Wide, AlignInContainer.Start, AlignInContainer.Stretch)`, each `Height` its own content sum, never the row's).

**W2 — card grid (L7).** A W1 viewport holding one gallery of C1 cards: `WrapCount: =If(App.Width >= 1200, 4, If(App.Width >= 900, 3, If(App.Width >= 600, 2, 1)))` (cap at the contract's maximum), `TemplatePadding: =S2`, `TemplateSize: =<List>RowHCard`, `Height: =(<List>RowHCard + S2 * 2) * Min(4, RoundUp(CountRows(<unfiltered source>) / <the same WrapCount expression>, 0))`.

**W3 — split panes (L3, L4 C; L1, L5, L8 when Wide).** A horizontal, non-scrolling viewport (`LayoutAlignItems: =LayoutAlignItems.Stretch`, `LayoutGap: =S4`, W1 padding, no `LayoutOverflowY`): a list pane (vertical, `Width: =PaneW`, `LayoutMinWidth: =If(Wide, PaneW, 0)` so it never shrinks, `FillPortions: =If(Wide, 0, 1)` and `AlignInContainer: =If(Wide, AlignInContainer.Start, AlignInContainer.Stretch)` (a constant one keeps a 736 px stretch), `Height: =If(Wide, <Screen>.Height - <top, N1> Heights - S4 - S6, <content sum>)`, its gallery `FillPortions: =1`) and a detail pane (vertical, `FillPortions: =1`, `Visible: =Wide` and never gated on the record, `LayoutOverflowY: =LayoutOverflow.Scroll`, `Fill: =ClrSurface`, the four `Radius*: =Radius`, padding `S4`) holding D1 as E Labels over the bindings' `Shown<X>`, and S2 when it is blank. Row action: `Set(<selection>, ThisItem); If(!Wide, Navigate(<Thing>Screen))`; the detail screen repeats the pane for narrow widths. Only the list pane is `PaneW`; every other pane fills.

## Top region

One vertical container `conXxTop` (`FillPortions: =0`, `LayoutGap: =S1`, `PaddingTop`/`PaddingBottom: =S3`, W1 side padding with `ContentMax` on every screen, `Height:` paddings + children by name + gaps) of one-line Labels in its region's ink, arranged by the top form (Seed "Top form").

**One name per screen.** `<Title>` is `LookUp(NavItems, Key = "<NavKey>").Label` on a nav screen, else the shown record's name or one job word; no other Label repeats or rephrases it (H1 names sections).

**X1 — focus block.** The first block under the top region answers FOCUS (next session, first overdue item) in ≤ 140 px (≤ 180 with a Display title): vertical, padding `S3`, the four `Radius*: =Radius`, `Visible:` when a focus item exists, `Height: =S3 * 2 + <its E Labels' Heights>`, `ClrSelected`/`ClrSelectedInk` or `ClrStatePanel`/`ClrStatePanelInk`; omitted when the first rows or stats already answer FOCUS. E Labels: caption, title (`SizeRecord`, or a one-line Display Label with hero H2, bold, `TabIndex: =0`, focus border, `OnSelect:` flow H), meta; when nothing qualifies, one E Meta line says so. With H2 the list under it skips that item (`Items: =Filter(<canonical filter>, Id <> <its record>.Id)`), and a count beside that list counts its `Items`: "<n> more" ("3 more rings"), never the total.

## Treatments

Build each slot (row lead, status, stat, progress, receipt, nav indicator, Back) as `the rendered Treatments guide` specifies. Use the selected variant throughout the app unless the archetype fixes the slot or the recipe's fallback condition applies.

## States

**S1 — empty panel.** Only on a screen whose own list is empty. Vertical, `ClrSurface` (or `ClrStatePanel`), padding `S4`, `LayoutGap: =S2`, `Visible:` the live condition, `Height: =S4 * 2 + lblXxStateHead.Height + lblXxStateBody.Height + TapMin + S2 * 2`: a heading and one instruction sentence (E Labels), one full-width B.

**S2 — inline no-match.** Horizontal, under the controls that caused it, `Visible: =IsEmpty(<the list's canonical filter>)`, `Height: =Max(TapMin, LhMeta * 2)`: a Meta sentence naming the query (`FillPortions: =1`, `Wrap: =true`) and a K Clear (`Width: =FitW("CLEAR", SizeLabel) + S3 * 2`) that resets the inputs.

**S3 — receipt.** One E Label directly in the viewport or pane, `PaddingLeft`/`PaddingRight: =S2`, `VerticalAlign: =VerticalAlign.Middle`, `Height: =TextH(Self.Text, SizeBody, Self.Width - S2 * 2, LhBody, AvgWBody) + S2`, `Live: ='Live'.Polite`, in the Treatments receipt form; it may wrap: shorten the verb, never the record's name (no `Left(`, `…`); no demo or session notes. It belongs to the screen, the action and its record:
- The action sets the bindings' screen-local id (`UpdateContext({locPlanReceiptId: <record id>})`); `OnVisible` and the next row selection clear it; never a global flag. Beside the record: `Visible: =!IsBlank(locPlanReceiptId) && locPlanReceiptId = <id of the record shown now>`. When the action can move the record out of its list, filter or pane (approve, complete, cancel), the receipt sits atop the list pane, `Visible: =!IsBlank(locPlanReceiptId)`, and stays when the pane advances.
- The message names its record ("Paid $2.00 · Feed the cat · Mia") and is computed from live data at render time (`If(IsBlank(LookUp(colItinerary, SessionId = locPlanReceiptId)), <title> & " removed from your plan", <title> & " is in your plan")`), never from a record captured around the mutation.
- A visible reference is short (`"<letter>-" & Text(<numeric id>, "0000")`; never `GUID()`) and may follow the human name ("Feed the cat · C-0005": chore, item, person, not the log row's), never replace it.

**H1 — section header.** Vertical, `Height: =LhTitle + S2 + RuleWeight`, `LayoutGap: =S2`: a row (`Height: =LhTitle`) with a one-line Title (`FillPortions: =1`) and at most one K action, then a Rule. Static copy, never the screen's title.

## Rows

Rows R1, R2, R4 and R6 size per row: `Variant: VariableHeight`, `TemplateSize: =<List>RowH` (a floor). Title (`Y: =RowPad`, `Width` the kernel's `<List>TitleW` in row terms) and meta under it (`Y: =<title>.Y + <title>.Height + S1`, `Width` as `<List>MetaW`) wrap with `AutoHeight: =true`, `VerticalAlign.Top`, zero paddings, no `Height`. Side children (lead, status, K) have fixed heights at `Y: =RowPad`; below Wide (R4 excepted) the status and any row K sit right on the meta line (`Y: =<meta>.Y`). A full-width rule at `Y: =Max(<meta>.Y + <meta>.Height, <lowest side child's bottom>) + RowPad`. Nothing reads `Parent.TemplateHeight` (strips, stripe lead: `Height: =<rule>.Y`).

**R0 — row container (optional; fixed-row galleries only).** One `GroupContainer` as the template's only top child: `X: =0`, `Y: =0` (cards: `S1`), `Width: =Parent.TemplateWidth`, `Height: =Parent.TemplateHeight - <gap>`, `Fill`, `BorderColor`/`BorderThickness`, the four `Radius*: =Radius`, `DropShadow: =DropShadow.None`, `OnSelect:` the gallery's flow H text, `AccessibleLabel:` the row's name and status, `TabIndex: =0`. `ManualLayout` (children at `X`/`Y` from `Parent.Width`/`Parent.Height`) or `AutoLayout` with fixed child heights; children `Select(Parent)` to reach it.

**R1 — time-gutter row (L5 timed events).** `RowLead = LhMeta + S1 + TapMin` (time over an add box) or `LhMeta`. Children: strip (`X: =0`, `Width: =StripW`, `Fill: =CatColor(ThisItem.Topic)`); start (Meta, semibold, `Text(ThisItem.StartAt, FmtTime)`, `X: =StripW + S2`, `Width: =RowGutterW`, `Height: =LhMeta`); optional add K (flow G) under it at `Y: =RowPad + LhMeta + S1`; title (Record, `X: =RowTextX`, `Width: =Parent.TemplateWidth - RowTextX - S2`); meta (person · place · category, `DayCap(...)` when the list spans days); rule.

**R6 — slot checklist (L5 routines: doses, chores, rounds).** Items recur in named slots (`Slot`, `SlotOrder`). The canonical filter, sorted by `SlotOrder` then name, is wrapped `With({rows: <sorted filter>}, AddColumns(rows As r, IsFirst, r.Id = First(Filter(rows, Slot = r.Slot)).Id))`. Children: gutter (`X: =StripW + S2`, `Width: =RowGutterW`) with `Upper(ThisItem.Slot)` (Label role) and a `ClrInk` Rule at `Y: =0`, both `Visible: =ThisItem.IsFirst`; title and meta at `RowTextX`; in the status slot a done K (`If(<done today>, "✓ Done", "Mark done")`, `ClrSurface` ↔ `ClrSelected`, flow G on today's log); rule. **Missed today:** one kernel predicate, `IsMissed(at: DateTime, done: Boolean): Boolean = !done && DateAdd(at, <grace: 60, or the brief's>, TimeUnit.Minutes) < <the app's clock: Now(), or SimNow when the data is simulated time>`, with `at` the slot time on its day (earlier days' unlogged items are missed too). A missed item reads "Missed" (or the brief's word), never "Due"; the hero, counts, summaries and history count missed and due apart ("3 missed · 1 due"); "Due" only inside its window.

**R2 — record row.** `<sw>` = `FitW("<longest value of this status>", <its Size>) + S3` everywhere. Children: the Treatments lead; title (Record, `X: =RowTextX`, `Width: =Parent.TemplateWidth - RowTextX - If(Wide, <sw> + S3 * 2, S3)`); meta; the Treatments status at `X: =Parent.TemplateWidth - <sw> - S3`, `Y: =If(Wide, RowPad, <meta>.Y)`; rule. A second-action K sits left of the status.

**R3 — progress row.** `TemplateSize: =RowPad * 2 + LhBody + S2 * 2`: a Body label with name and numbers (`ThisItem.Name & " · " & ThisItem.Done & "/" & ThisItem.Total`, or the Progress percent; `Wrap: =false`, `Height: =LhBody`); a track (Rule, `ClrRule`, `Y: =RowPad + LhBody + S2`, full width, `Height: =S2`); the bar over it (`ClrAction`, same `Y` and height, `Width: =Parent.TemplateWidth * Min(1, Max(0, If(ThisItem.Total = 0, 0, ThisItem.Done / ThisItem.Total)))`).

**R4 — ledger row (L1).** The kernel has one width per column (`<Col>W = FitW("<widest value or caption>", SizeRecord) + S4`). Columns sit right to left from an `S3` scrollbar gutter (`X: =Parent.TemplateWidth - S3 - <its own and later widths>`), numbers `Align: =Align.Right`; the name column takes the rest (`X: =RowPad`, `Width: =Parent.TemplateWidth - RowPad - S3 - <all widths>`). Secondary columns are `Visible: =Wide` and count as `If(Wide, <Col>W, 0)` in every sum. `RowLead = 0`. A header row above the gallery (horizontal, `Height: =LhLabel + S2 * 2`, `ClrSurface`) repeats the widths with Label-role captions; a header K may set `varSort`.

**R5 — distribution** (counts per status of one whole). A horizontal container `Height: =S3`, `LayoutGap: =0`, one Rule per status (`Width: =Parent.Width * <count> / Max(1, <total>)`, `Fill: =CatColor("<status>")`); under it a legend row of Meta Labels `"<status> " & <count>`, each after an `S3` square of its color. Never one n-of-total bar per status.

**C1 — card (L7, B1).** A R0 (`ClrSurface`, `BorderColor: =ClrRule`, `BorderThickness: =RuleWeight`): an optional image band (`Image`, full width, `Height: =<band>`, `ImagePosition: =ImagePosition.Fill`), then title, meta and one status or figure line at `S3` padding. `<List>RowHCard = <band> + S3 * 2 + LhRecord * <List>TitleLines + S1 + LhMeta * <List>MetaLines + S1 + LhBody` (minus lines it lacks; `<List>TitleW` and `MetaW` the card's width less `S3 * 2`); `Vertical` gallery, title `Height: =LhRecord * Min(<List>TitleLines, Lines(ThisItem.<Title>, SizeRecord, Self.Width, AvgWRecord))`, meta `LhMeta * <List>MetaLines`, chained as in "Rows". Each value shows once.

**K1 — tile.** A vertical container (`ClrSurface` or a token fill with its ink, the four `Radius*: =Radius`, padding `S3`, `FillPortions: =1`, `Height: =S3 * 2 + LhTitle + S1 + LhLabel`): a one-line number (Title role, `Height: =LhTitle`, never Display) over a one-line caption (Label, `Height: =LhLabel`), with the Stat drill-down.

**B1 — board column (L2).** A vertical container (`ClrSurface`, the four `Radius*: =Radius`, padding `S2`, `LayoutGap: =S2`, `FillPortions: =1`): a one-line header (status and live count, `Height: =LhTitle`) and a gallery over `Filter(<canonical filter>, Status = "<status>")`, `FillPortions: =1`, of C1 cards without bands. Columns fill a non-scrolling horizontal viewport (as W3). Phone: an SW switcher sets `varStatus`; each column `Visible: =Wide || varStatus = "<status>"`. Cards move by a K or dropdown (flow M `Patch`), never by drag.

**P1 — step strip (L6, two or more steps; a one-step form has none).** An SW-style row, one K per step (`Text: =<n> & " " & Upper("<Step>")`): current `ClrSelected`, done `ClrField`, later `ClrSurface`; `OnSelect` only returns to a done step. `varStep` drives each step container's `Visible`, so text inside is single-line Labels or E Labels. Each step ends with Back and Next B wells; the last submits (flow M) and shows S3. When Wide: steps in a scrolling left pane (`Width: =Min(640, Parent.Width / 2)`), entered values live in a right pane (`FillPortions: =1`).


D1 (detail block), related-record galleries and F1 (form group) are in CreateBuild "Detail and forms".
