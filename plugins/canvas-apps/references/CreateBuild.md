# Canvas Build Floor

Build one screen from its blueprint (`[working directory]/create-design.md`), the kernel (`App.pa.yaml`, `[working directory]/create-bindings.md`) and `${PLUGIN_ROOT}/references/CreatePatterns.md`, binding to kernel names. This file owns layout, fit, formula, data and flow rules; `${PLUGIN_ROOT}/references/CreateLint.md` enforces them.

## Layout

- **Tokens only.** Colors, sizes, fonts, spacing and radii are kernel names; widths and heights are token arithmetic, `Parent.Width` or `FillPortions`, never a fixed layout width. Report a missing kernel value under `Shared`.
- **Root.** The screen's one child is `[working directory]/create-shell.md`'s root with only its placeholders replaced; content goes in the viewport. No empty containers, no `X`/`Y` outside gallery templates. Scroll owners: the viewport; in W3 and B1 each pane or gallery instead.
- **Containers:** every `GroupContainer` sets `LayoutMinWidth: =0`, `LayoutMinHeight: =0`, `DropShadow: =DropShadow.None`, `LayoutAlignItems` and a content-sized `Height` (padding + children's `Height`s by name + gaps). Use one only for its own fill, border, radius, horizontal direction, shared `Visible` or row action. **No grids, no loops:** `Variant: AutoLayout` only (R0 may be `ManualLayout`), never `GridLayout`; no layout property reads `Self.Height`, and no container reads the `Height` of a child that takes its size from it (stretched in a horizontal row, `FillPortions` ≥ 1 in a vertical one). If an error says `GroupContainer` has no `OnSelect`, no container acts: drop R0 and give a stat's action to its number Label (`OnSelect`, `TabIndex: =0`).
- **Children:** every AutoLayout child, inputs and buttons included, sets `FillPortions` (`0` plus a size, or ≥ 1), `AlignInContainer`, `LayoutMinWidth: =0` (W3 list pane: CreatePatterns) and `LayoutMinHeight: =0`; children of a horizontal row have zero side padding.
- **Horizontal budget:** fixed widths + gaps + padding fit 320 on Phone and Responsive, `1024 - RailW` on Tablet and Desktop and `900 - RailW` (all panes) on Responsive; a row of more than two substantive children reflows (`Visible: =Wide` on secondary ones). Layout properties are not readable names; reuse their tokens.
- **First viewport** (Screen1): at each Device viewport the top region, the hero or focus block and the first two records show without scrolling; at 320x568 the first record. Top region ≤ 220, X1 or hero ≤ 180, filter row ≤ `TapMin + S2`.

## Fit

- All four Label paddings are 0 (N3 cells: `PaddingLeft: =S3`). Wrapping text (A, E, row titles) is `VerticalAlign.Top`; single-line text in a fixed box (K cells, Back, nav, switchers, chips, status boxes, captions, receipts) `VerticalAlign.Middle`.
- **Text in a horizontal row** is single-line: `Wrap: =false`, `Height` ≥ its role's `Lh` (targets `TapMin`), `Width: =FitW("<longest value, prefix included; a closed set: its widest member as cased, "WEDNESDAY">", <its Size>) + <padding>` (`Upper` FontDisplay: `+ S3`) or the remaining width. **Ellipsis:** data (names, titles, meta, notes) is never cut, `Left(`-ed or ellipsized: it wraps. UI copy that overflows its own width at 320 (its row less siblings and gaps; nav and switch labels are one whole word) gets shorter words; a UI label may end in `…` only with its full text in `Tooltip` (buttons: `AccessibleLabel`).
- **Text in galleries:** CreatePatterns "Rows": list rows are `VariableHeight` with AutoHeight title and meta; W2, C1, R3 and horizontal galleries keep fixed text heights, never AutoHeight.
- **Targets** ≥ `TapMin`; body ≥ 14; a `ModernButton` needs ≥ 96 of width, narrower is a K. One Label per role; never `Char(10)` joins.
- **Numbers:** integers `Text(n, "0")` (or `"#,##0"`), never `"0.##"`; a percent is `Text(Round(100 * x, 0), "0") & "%"` (`"0%"` does not multiply by 100); a number in meta carries its unit or label ("Health 43", "8 in stock").
- **Date entry** uses the date picker with typing off (or help "Pick a date from the calendar"), saved from its selected-date output.

## Galleries

- **Every gallery:** `TemplatePadding: =0` (W2: `S2`), `ShowScrollbar: =true`, `Fill`/`TemplateFill:` the ground or its pane's fill, `BorderThickness: =0`, `TabIndex: =0`, `AccessibleLabel`, `ItemAccessibleLabel`, `OnSelect:` flow H, `AlignInContainer: =AlignInContainer.Stretch`. In a scrolling viewport: `FillPortions: =0`, `Height: =<List>ListH` (R3: `<TemplateSize> * Min(<5-8>, Max(1, CountRows(<unfiltered source>)))`). Alone in a W3 pane, an L1 table or a B1 column: `FillPortions: =1`; it scrolls itself. `TemplateSize`, `Height` and `WrapCount` read only App names, constants and `App.Width`.
- **Selection mirror.** A gallery whose rows select a record sets `Default:` to the bindings' `Shown<X>` (without a same-screen detail: `LookUp(<canonical filter>, Id = <selection>.Id)`); `ItemAccessibleLabel` adds no "Selected".
- **No dead click zones.** In a gallery with `OnSelect`, every row or card Label and Image (strips, rules, title) has `OnSelect: =Select(Parent)` and `TabIndex: =-1`; only the row's own actions (an add K, a Remind K) keep their formulas and `TabIndex: =0`; the gallery (or R0) takes focus.

## Formula rules

- **Colon means block:** a formula containing a colon anywhere after `=` (`{a: b}`, `": "`, `"9:00"`) is a `|-` block.
- **`As` aliases are local** to the call that declares them: declare it on the outermost call that uses it (`ForAll(Filter(colTasks, …) As t, {Id: t.Id})`), or use field names.
- **Typed initial values:** `App.OnStart` never runs `Set(x, Blank())`; a record starts as `LookUp(<source>, Id = -1)`, text `""`, a number `0`. Context variables are never set in `App`.
- **No stale reads.** Inside a behavior formula that runs `Patch`, `Collect`, `Remove` or `RemoveIf`, kernel formulas, controls and gallery selections over that collection keep their old values until the formula ends. Later steps compute from `With` locals (`nextQty`) or a direct `LookUp(<collection>, Id = newId)`; selection after a mutation is declarative (`Shown<X>`), never `Set(<selection>, First(<view>))`.
- **Dates are dates:** a picker-set field is a `Date` compared with `DateValue(SimNow)`; only clock times (`StartAt`/`EndAt`) are date-times.
- **Sample records are written out**, never generated (`ForAllSequence`, `Mod`). No quoted formula after `=` (`='[`, `='{`, `"='`); quoted enums such as `='Live'.Polite` are fine. Every value starts with `=`; every control name carries the screen prefix.

## Labels and state

- Galleries, inputs and `ModernButton`s get a contextual `AccessibleLabel`; a Label's `Text` is its name. Decorative Labels: `Text: =""`, `TabIndex: =-1`. A record row is itself the action (gallery `OnSelect` or R0); a visible K only for a second action. Every form input has a visible Label sibling (F1), except the Q search row.
- Notices, counts and button states derive from live data, never sticky flags. Sample data is disclosed once: one Meta line under Screen1's first list with live counts (`CountText(...)`), never in the top region or a receipt; simulated behavior is labeled where it appears. A requested chart stays a chart.

## Data rules

- **Every switch drives the data:** a segment, tab, chip or dropdown variable is read by its list's `Items`, count and heading (and X1) through the canonical filter; a switch that changes nothing is removed.
- **One predicate per meaning:** the kernel predicate (`IsOverdue(...)`) in every count, filter, band and `Notify`; every exceptions, risks, late or low list filters by it before sorting or `FirstN`.
- **Lists are never padded:** join tables with `Table(<a>, <b>)` (same columns), never `Ungroup(Table({…}), …)`; a `ForAll` body is a record, never `If(` (no else: a blank row): `ForAll(Filter(<src>, <cond>) As x, {…})`, other conditions inside a field.
- **Captions are formatted at render time** (`DayCap`, `TabCap`, `Text(..., FmtTime)`); no weekday text in data. Rows name their context: the parent in mixed lists, the day in lists spanning days and in detail facts.
- Static Labels are for fixed facts and one related record (D1); collection records are galleries.
- **Sample data** is realistic and fills every shown field: 3-5 children per parent, every filter value and day present, about two screens of records per list, real names for the domain (drugs, models, people), never placeholders ("Med A", "Item 1") or names cut to fit (rows grow to fit them); a personal history is mostly complete (one or two misses).
- **Session data.** With no connected source, collections live in memory. `SaveData`/`LoadData` only as MC27 allows; `LoadData` works only in the mobile player, so `OnStart` writes the sample data first, a failed or unsupported load keeps it (at most one Meta line "Saved on this device in the mobile app only") and gates nothing. A failed save keeps the change with an E line "Not saved on this device", never a rollback (overrides CreateMutations).

## Flow recipes

**F — search and filter.** The bindings hold each list's canonical filter, written once by Foundation from this shape; builders copy it verbatim into `Items`, the count (`CountText(CountRows(<filter>), …)`; beside H2: CreatePatterns X1) and S2's `Visible`. The default shows everything for the current selection; a blank query filters nothing.

```yaml
Items: |-
  =Sort(
    Filter(colSessions As s,
      DateValue(s.StartAt) = varDay &&
      (IsBlank(Trim(txtXxQuery.Text)) || Lower(Trim(txtXxQuery.Text)) in Lower(s.Title & " " & s.Speaker & " " & s.Topic & " " & DayCap(DateValue(s.StartAt)) & " " & Text(s.StartAt, FmtTime) & " " & Text(s.EndAt, FmtTime))) &&
      (varTopic = "All" || s.Topic = varTopic)),
    StartAt)
```

- Keep the day predicate whenever the screen has a day switcher. The haystack holds every field the row shows (looked-up parent names included) in its displayed format. Sort by a date-time or urgency field, never by text. Gallery `Height` never copies the filter.
- Clear resets the input (`Reset(txtXxQuery)`) and sets the filter variable to "All".
- **Selection stays inside the filter.** A screen with a same-screen detail (W3 pane, block under the list) has the bindings' `Shown<X> = Coalesce(LookUp(<canonical filter>, Id = <selection>.Id), First(<canonical filter>))`: the list's `Default`, the detail and its actions read it, so no filter change or mutation needs a `Set` and the detail never vanishes (S2 only when the filter is empty). Elsewhere every control that changes a filter (search, switcher, chip, dropdown, Clear) ends with the re-check `If(IsBlank(LookUp(<canonical filter>, Id = <selection>.Id)), Set(<selection>, <typed blank>))`; never `Reset(<gallery>)`.

**Filter controls.**
- **Q — search row.** One `ModernTextInput`, `Placeholder` naming the searchable fields (≤ 32 characters), the same `AccessibleLabel`, `Height: =TapMin`. A dropdown may share its row (`Height: =TapMin`, `LayoutAlignItems: =LayoutAlignItems.Center`): input `FillPortions: =1`, dropdown `FillPortions: =0`, `Width: =FitW("<longest option>", SizeLabel) + S6 * 2`.
- **SW — switcher** (days, scopes, statuses; ≤ 4 values). A row `Height: =TapMin`, `LayoutGap: =S1`, `AlignInContainer: =If(Wide, AlignInContainer.Start, AlignInContainer.Stretch)`, `Width: =<n> * <cellW> + (<n> - 1) * S1` with `<cellW>` = `FitW("<longest value>", SizeLabel) + S4 * 2`: it hugs on Wide and stretches narrow. One K per value (`FillPortions: =If(Wide, 0, 1)`, `Width: =<cellW>`, `Font: =FontDisplay`, `Size: =SizeLabel`, `Text: =TabCap(Index(colDays, <n>).Value)` or the value word, `Visible: =CountRows(colDays) >= <n>`, `OnSelect: =Set(varDay, Index(colDays, <n>).Value)` plus the re-check); the current value wears the Treatments indicator (segmented: the track's gap and paddings `RuleWeight`).
- **Chips** only when all fit one row at 320 (sum of `FitW(label, SizeLabel) + S3 * 2` plus gaps ≤ 288): a row `Height: =TapMin`, `LayoutGap: =S1`, each a K with a `FitW` width and `OnSelect: =Set(varTopic, "<value>")` plus the re-check, the current one wearing the indicator. Otherwise a `ModernDropdown` (on Wide `Width: =FitW("<longest option>", SizeLabel) + S6 * 2`, never stretched) over a collection filled in `App.OnStart`, "All" first, captions stored (`ClearCollect(colTopics, {Value:"All", Caption:"All topics"}, {Value:"Design", Caption:"Design"})`): `Items: =colTopics`, `ItemDisplayText: =ThisItem.Caption` (a stored field, never a formula), `Default: =LookUp(colTopics, Value = varTopic)`, `OnChange: =Set(varTopic, Self.Selected.Value)` plus the re-check, a contextual `AccessibleLabel`. `OnVisible` sets "All"; "All" means no filter.

**M — create or edit.** Entering the form sets `varRec` (typed blank `LookUp(<source>, Id = -1)` for "new", the chosen row for "edit"), `varMode` and `locSavedId` to `Blank()`. Single choices use single-selection controls (`ModernDropdown`, `ModernRadio`; `ModernCombobox` only for long lists, single selection). Save:

```yaml
OnSelect: |-
  =If(<any required field blank>,
    UpdateContext({locTried: true}),
    With({newId: If(varMode = "new", Coalesce(Max(<source>, Id), 0) + 1, varRec.Id)},
      If(varMode = "new",
        Collect(<source>, {Id: newId, <fields>}),
        Patch(<source>, LookUp(<source>, Id = newId), {<fields>}));
      Set(varRec, LookUp(<source>, Id = newId)); Set(varMode, "edit");
      UpdateContext({locTried: false, locSavedId: newId})))
```

The error line is an E Label (`Visible: =locTried`) that names each missing field; the confirmation is S3 with `locSavedId` as its receipt id. Receipts and summaries after a save read `LookUp(<source>, Id = locSavedId)`, never the inputs or a kernel formula. A text-keyed source still gets a numeric `Seq` (`Coalesce(Max(<source>, Seq), 0) + 1`) for visible references.

**W — warn on crossing.** When the request asks to warn, alert or notify about a threshold, every mutation that can change the value computes the new value first and ends with `If(<Predicate>(<new values>), Notify(<name> & " is below its minimum (" & <min> & ")", NotificationType.Warning))`, where `<new values>` are the `With` locals just written (`With({nextQty: varItem.Qty + locQty}, Patch(colItems, varItem, {Qty: nextQty}); If(IsLow(nextQty, varItem.Min), Notify(...)))`), never a kernel formula or control (No stale reads). Its S3 text names the state ("Saved · 8 in stock · below minimum 10"). A highlight or a pre-save preview alone does not meet "warn".

**G — add or remove membership.**

```yaml
OnSelect: |-
  =If(IsBlank(LookUp(colItinerary, SessionId = ThisItem.SessionId)),
    Collect(colItinerary, {SessionId: ThisItem.SessionId, AddedAt: Now()}),
    RemoveIf(colItinerary, SessionId = ThisItem.SessionId));
  UpdateContext({locPlanReceiptId: ThisItem.SessionId})
Text: =If(IsBlank(LookUp(colItinerary, SessionId = ThisItem.SessionId)), "+", "✓")
```

The K box fill flips the same way (`ClrSurface` ↔ `ClrSelected`). `OnStart` gives the collection its schema: `ClearCollect(colItinerary, {SessionId: "", AddedAt: Now()}); RemoveIf(colItinerary, SessionId = "")`. Real data sources: `${PLUGIN_ROOT}/references/CreateMutations.md`.

**H — detail navigation.** `Set(varSession, ThisItem); Navigate(SessionDetailScreen)` on the gallery `OnSelect` (and the R0 container's); in a W3 split `If(!Wide, Navigate(...))`. `OnStart` sets the bindings' typed blank. The detail screen reads only the selection variable and shows S2 when it is blank.

**Drill-down.** A tap on a group or stat opens the target already filtered: `Set(varDeptFilter, ThisItem.Name); Navigate(HiresScreen)`. Every list, chooser and form there reads that variable; its `OnVisible` never resets it; nav entry sets "All" first.

**I — group by day.** `OnStart`: `ClearCollect(colDays, Sort(Distinct(colSessions, DateValue(StartAt)), Value)); Set(varDay, First(colDays).Value)`. Days come from the data, never typed literals.

**J — live aggregates.** Counts and progress are formulas over the source, never `OnStart` snapshots:

```yaml
Items: |-
  =ForAll(Sort(Distinct(OnboardingTasks, Department), Value) As d, {Department: d.Value, Done: CountRows(Filter(OnboardingTasks, Department = d.Value && Status = "Complete")), Total: CountRows(Filter(OnboardingTasks, Department = d.Value))})
```

Progress is done over total; a split across statuses is R5; never a total over itself.

**E — choose the record.** Every entity with a detail or work screen has exactly one chooser per screen: a list (on that screen or the one before) or, only when no list on the screen chooses it, a switcher or dropdown at the top of the viewport, setting the selection as flow H does. Never a dropdown repeating a list beside it, never `First(<source>)` without a way to change it.

**R — reminders (simulated).** State lives on the record: `ReminderSentAt` (date-time; blank = not sent), seeded on a few records. Ready = the kernel overdue predicate `&& IsBlank(ReminderSentAt)`; Sent = `!IsBlank(ReminderSentAt)`, independent of completion. The primary screen's `OnVisible` runs `If(<Ready count> > 0, Notify(<Ready count> & " reminders are due. Simulated, in-app only.", NotificationType.Warning))`, unguarded. A K "Remind" on each Ready row runs `Patch(colTasks, ThisItem, {ReminderSentAt: SimNow}); Notify("Reminder sent to " & ThisItem.Owner & " (simulated)", NotificationType.Success)`. Never claim real email, push or scheduling.

## Detail and forms

**D1 — detail block.** The record's title (Title role; omitted when the top region names the record), a Meta facts line (`DayCap(DateValue(StartAt))` · time · place · person), the primary B (flow G), then Body paragraphs: E Labels in a W3 pane or beside S2, otherwise A Labels.

**Related records** (a person's sessions, a hire's tasks) are an R1 or R2 gallery over `Sort(Filter(<source>, <key> = <selected>.<key>), <date-time field>)`, the day in the meta; never a `Concat` string, `First`, `Last` or `Index`. Choose the parent with a dropdown only when no list on the screen already does.

**F1 — form group.** Vertical per field, `LayoutGap: =S1`: an A caption, the input (`Height: =TapMin`; any `MaxLength` ≥ the longest value), an A help line only where needed, an E error line (`Visible: =locTried && <field blank>`); `Height: =lblXxCap.Height + TapMin + lblXxHelp.Height + If(lblXxErr.Visible, lblXxErr.Height, 0) + <gaps>`. Group with H1; on Wide two short fields may share a row. One primary submit B (`Width: =S6 * 6`, `AlignInContainer: =AlignInContainer.Start`); in a fixed action bar (between viewport and nav, when the form outgrows the viewport) it spans the field column.

## Mechanics modules

Read only what the screen uses: `${PLUGIN_ROOT}/references/CreateGalleryLayout.md`, `CreateMutations.md`, `CreateSelectionControls.md`, `CreateNavigationState.md`, and bounded sections of `YamlSyntax.md` and `PowerFxGuide.md`. Apply their YAML and Power Fx rules; ignore their discovery and `QACHK` steps.
