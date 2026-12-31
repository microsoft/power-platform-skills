# Canvas App Creation Workflow

You are the coordinator. Run the stages in order. Keep one `Stage:` line in `[working directory]/create-brief.md` (`Brief`, `Direction`, `Approval`, `Foundation`, `Screens`, `Critique`, `Fix`, `Done`); it is the only resume state. Write no YAML before approval.

**Compile discipline.** Compile once after Foundation and once after all screen files are written. Before each compile, run `${PLUGIN_ROOT}/references/CreateLint.md` on the changed `.pa.yaml` files and batch every fix into one round; never compile after a single edit or with no `.pa.yaml` changed since the last successful compile.

**Ending your turn.** After approval, only with the final report (system invariant 7) or a blocker naming what failed and what remains; a builder result or a fix is never a reason to stop.

Before the brief, call `get_create_design_context`. Its result contains `seed`, `catalogVersion`, `seedMarkdown` (the Seed guide) and `treatmentsMarkdown` (the Treatments guide). Record `Catalog: <catalogVersion>` beside `Seed:` in the brief. On resume pass its exact `Seed:` line as `seed` and compare both the returned seed and catalog version to the brief. Keep the guides in context and pass them verbatim to specialists; never write copies into the working directory. If either guide is missing or the seed or version differs, stop without applying the approved design. Explain why; show a new direction for approval before using different inputs. Never guess a seed or substitute a packaged example.

## 1. Brief and data

1. Use the host's current YAML file list and read `App.pa.yaml`, `_EditorState.pa.yaml` and `Screen1.pa.yaml` to confirm a blank or starter app.
2. Call `list_data_sources`. When a source fits a job, call `get_data_source_schema` and use it; otherwise plan sample data and disclose it. A failed call is a blocker, not evidence of absence.
3. Ask at most one batched question, only when the answer changes screens, data or required behavior. Never ask where data is kept and never offer device storage: with no fitting source, plan session sample data, and say under Assumptions that connecting Dataverse or a SharePoint list makes it persistent.
4. Write `[working directory]/create-brief.md` (≤3 KB):

```text
Stage: Brief
Request: <the original request, verbatim>
Clarifications: <questions and answers, verbatim | none>
Device: Phone | Tablet | Desktop | Responsive   (the request's device word; none: Responsive, listed under Assumptions)
Seed: p <p>, d <d>, m <m>, a <a>, r <r>, k <k>, t <t>, h <h>   (copied verbatim from the `Seed:` line of `the rendered Seed guide`; a missing file is a blocker)
Jobs:
  J1 <requirement> -> A1 <user action> => <visible outcome>; A2 ...
Data: <source | Sample data> - <Entity>(<Field>: <type>, ...), <n> records each
Screens:
  P1 Screen1 - <purpose> - A1, A2
  P2 <Thing>Screen - <purpose> - A3
States: <empty / no-match / saved / error states that matter>
Assumptions: <each disclosed assumption; no storage, sign-in or device behavior the Request line does not ask for>
Approval: Pending
```

Use 3-5 screens. Sample data follows CreateBuild "Data rules".

## 2. Direction

Set `Stage: Direction`.
Run the `canvas-create-direction` procedure using the host's role mechanism. Supply the brief and both rendered guides.
The procedure writes `[working directory]/create-design.md`. Check that every contract slot holds a value, every screen has a blueprint and every pattern ID exists in CreatePatterns; allow one targeted retry naming the gaps.

## 3. Plan and approval

Set `Stage: Approval`. Reply starting with this exact heading on its own line:

## Canvas App Plan

Cover the screens and what each does, the layout in plain words (how the primary screen uses the device's width), the look (idea, hero, where strong color lives), the data (what is sample, and the source that would make it persistent), and assumptions; no control tables, YAML or color codes. Wait for approval; only an explicitly identified noninteractive run that pre-approves continues. Record `Approval: Approved - <evidence>` or `Approval: Preapproved - <evidence>`. A change updates the brief, reruns direction only when the look changes, and presents the plan again.

## 4. Foundation

Set `Stage: Foundation`. Read `the rendered Seed guide`, `the rendered Treatments guide`, `${PLUGIN_ROOT}/references/CreateDesign.md` ("Seed", "Hero"), `${PLUGIN_ROOT}/references/CreateBuild.md`, `${PLUGIN_ROOT}/references/CreatePatterns.md` (Atoms, "Shells and width", "Top region", "Treatments") and "Shell recipes" below; call `describe_control` for each control type the shell uses. Then:

1. Write `App.pa.yaml`: `Formulas: |-` with the whole Foundation kernel (Seed's palette, type and metric lines copied verbatim even where the contract differs, unless TOKENS names a request override), `StartScreen: =Screen1`, and `OnStart` that writes the sample data out and initializes collections and globals with typed values (CreateBuild Formula rules), including what the flows need (`colDays`, `varDay`, membership schemas, selections, filter variables at "All"). Keep the existing `Theme`.
2. Leave `Screen1.pa.yaml` as it is; write no other screen file.
3. Write `[working directory]/create-bindings.md` (≤8 KB; root YAML goes to create-shell.md), the text half of the kernel: collections with fields and types; each list's canonical filter (flow F) written once, with its `Shown<X>` or selection re-check; selection variables with typed initial values; receipt ids; the nav order; a `Screen | File | YAML key | Prefix` table; `## Treatments`: the archetype-fixed slots resolved, or "none" (builders read the rest in Treatments); `## Hero`: SIGNATURE's form, its Build text from Seed's hero hand copied whole, and its copy and source. Keys are `Screen1` then `<Thing>Screen`, collections start with `col`, so no name collides. Names are final: never rename a screen or control after its first compile; on a collision rename the data side.
4. Write `[working directory]/create-shell.md`: the complete root YAML (root, top region in the contract's TOP form, empty viewport, nav with its indicator) under `## Nav` for a nav destination (Screen1), and under `## Pushed` the pushed root written out in full (plus Back in its variant, never a delta), with only the placeholders `<Prefix>`, `<NavKey>`, `<Title>`, `<Context>`, `<Parent>`; run CreateLint on it. Every screen's top is this text; once a builder has read it, change it only in a batch applying the same edit to every built screen's root.
5. Compile and repair until clean.

### Foundation kernel (`App.Formulas`)

Written once, from the contract. Builders bind to these names and never re-derive them. Copy every formula as written (never a computed number); fill `<…>` from the contract and bindings.

```text
=<Seed's thirteen palette lines> ClrOk = ...; ClrWarn = ...; ClrDanger = ...; ClrCat1 = ...;
FontUI = Font.'...'; FontDisplay = Font.'...'; GlyphW = <Seed>; AvgWDisplay = <Seed>; AvgWRecord = <Seed>; AvgWBody = <Seed>; CapsW = <Seed>;
SizeDisplay = ...; SizeTitle = ...; SizeRecord = ...; SizeBody = ...; SizeMeta = ...; SizeLabel = ...;
LhK = <Seed>; LhTitle = RoundUp(SizeTitle * LhK, 0); LhRecord = RoundUp(SizeRecord * LhK, 0);
LhBody = RoundUp(SizeBody * LhK, 0); LhMeta = RoundUp(SizeMeta * LhK, 0); LhLabel = RoundUp(SizeLabel * LhK, 0);
S1 = 4; S2 = 8; S3 = 12; S4 = 16; S5 = 24; S6 = 32; TapMin = 44; RowPad = <Seed>; Radius = <Seed>; RuleWeight = 1; StripW = 4;
ContentMax = <contract>; FormMax = 640; PaneW = <contract>; RailW = <contract>; Wide = App.Width >= 900;
Lines(t: Text, size: Number, w: Number, aw: Number): Number = With({e: Len(t) * aw * size}, If(e <= w * 0.92, 1, Max(2, RoundUp(e / Max(1, w - 2 * aw * size), 0))));
TextH(t: Text, size: Number, w: Number, lh: Number, aw: Number): Number = If(w < size * 4, lh, lh * Lines(t, size, w, aw));
FitW(t: Text, size: Number): Number = RoundUp(Len(t) * GlyphW * size, 0);
HeroSize(t: Text, w: Number): Number = Max(RoundUp(SizeTitle * 1.3, 0), Min(SizeDisplay, RoundDown(w / Max(1, Len(t) * GlyphW), 0)));
FmtTime = "h:mm AM/PM"; FmtDay = "ddd d mmm"; FmtDayTab = "ddd d"; SimNow = DateTimeValue("<first data day> 08:30");
DayCap(d: Date): Text = Text(d, FmtDay); TabCap(d: Date): Text = Upper(Text(d, FmtDayTab));
CountText(n: Number, one: Text, many: Text): Text = n & " " & If(n = 1, one, many);
<Meaning>(<fields>): Boolean = <the one predicate per meaning, for example IsOverdue(due: Date, done: Boolean): Boolean = !done && due < DateValue(SimNow)>;
RowLead = <lead height from Treatments "Row lead", 0 for R4 and R6>; RowLeadW = <lead width>; RowTextX = <0 when RowLeadW = 0, else RowLeadW + S3>; <R1, R6 instead: RowGutterW = Max(TapMin, FitW(<widest gutter value>, Size<its role>) + S2); RowTextX = StripW + S2 + RowGutterW + S2>;
ContentW = Min(ContentMax, App.Width - <If(Wide, RailW, 0) with N3, else 0> - S4 * 2);
<List>MetaW = <ContentW (W3 list pane: If(Wide, PaneW, ContentW)) - RowTextX - trailing status/action widths (each its own FitW) and gaps>; <List>TitleW = If(Wide, <List>MetaW, ContentW - RowTextX - S3);
<List>RowH = RowPad * 2 + S1 + Max(RowLead, 40 + Max(40, If(Wide, 0, <status or K height>))) + RuleWeight;   (TemplateSize floor: an AutoHeight label counts 40)
<List>ListH = Sum(FirstN(<unfiltered source or related set>, <rows to show, 5-8>), <RowH with its first 40 as LhRecord * Lines(<Title>, SizeRecord, <List>TitleW, AvgWRecord), its second as LhMeta * Lines(<meta text>, SizeMeta, <List>MetaW, AvgWBody)>);
<C1 only: <List>TitleLines = Min(3, Coalesce(Max(<its Items, control reads dropped>, Lines(<Title>, SizeRecord, <List>TitleW, AvgWRecord)), 1)); <List>MetaLines = the same over the meta, SizeMeta, <List>MetaW, AvgWBody; <List>RowHCard = <C1 card height>>;
NavItems = Table({Key: "<key>", Label: "<Label>"}, ...);
CatColor(k: Text): Color = Switch(k, "<category>", ClrCat1, ..., ClrInkMuted);
```

- Sizes are points (1 point = 4/3 px); `LhK` covers line height and descenders. Never lower it.
- `AvgW*`/`CapsW`: measured px per character per Size point, for `Lines`/`TextH` (roles: CreatePatterns E; × 0.75 in a `ModernText`, whose Size is px). `GlyphW` is a no-clip worst case, only for `FitW` and `HeroSize` (one line, never below 1.3 × `SizeTitle`: CreatePatterns A). `Lh` tokens size single-line labels.
- `<List>` is the list's noun (`StockRowH`).
- If compilation rejects a font, `NavItems`, `Wide` or a kernel UDF, write literal values or the expression on each control instead, and record that text in the bindings for builders to copy.

### Shell recipes

`<ink>`/`<fill>`: the region's ink and fill.

- **Nav** (none below two destinations): K cells `Text: =LookUp(NavItems, Key = "<key>").Label` exactly (indicators are fills and Rules, never glyphs in `Text`), `Font: =FontUI`, `Size: =SizeBody`, `OnSelect: =Navigate(<Screen>)`; the current cell bold with the Treatments indicator, the rest normal weight on `<fill>`/`<ink>`. Every item always navigates; a pushed screen highlights the item it was opened from.
  - N1 bottom tabs: the last children of the main column (or root), a `ClrInk` Rule then a row `Height: =TapMin + S2`, `Fill: =ClrSurface`, `PaddingTop: =S2`, W1 side padding, cells `FillPortions: =1`; beside an N3 rail both are `Visible: =!Wide`.
  - N2 top tabs: the top region's last child, a row `Height: =TapMin` (+ `StripW` for underline), `LayoutGap: =S1`, cells `Width: =FitW(<label>, SizeBody) + S4 * 2`, `FillPortions: =0`. With more than 3 tabs, or cells and gaps wider than 288, the N2 row is `Visible: =App.Width >= 600` (summed as `If(<row>.Visible, <its height>, 0)`) and N1 bottom tabs with `Visible: =App.Width < 600` take over.
  - N3 side rail (≥ 4 destinations only): the root turns horizontal: the rail, then a vertical main column (`FillPortions: =1`, stretch) holding top, viewport and any N1. Rail: vertical, `Width: =RailW`, `FillPortions: =0`, padding `S3`, `LayoutGap: =S1`, `Visible: =Wide` on every Device, with N1 `Visible: =!Wide`; `Fill` as Treatments' N3 rail fill; identity (the app's one name), then cells (`Height: =TapMin`, `Align: =Align.Left`, `PaddingLeft: =S3`).
- **Indicator** and **Back**: exactly as `the rendered Treatments guide` writes them.

## 5. Screens

Set `Stage: Screens`. Add a ledger to the brief: `- P1 Screen1 | [working directory]/Screen1.pa.yaml | Hom | planned` (`planned`, `built`, `shared-done`, `blocked`).

**Dispatch.** Each screen gets exactly one builder.

For each assignment run the `canvas-create-builder` procedure. Supply the screen ID and name, actual file path, YAML key, prefix, jobs and outcomes, blueprint heading, shared bindings, shell, controls metadata needed for the screen and the complete Treatments guide. Follow the host's file and role rules; Cowork runs the procedure in context and writes each screen in one `apply_patch`.

- Run no more than three independent assignments per wave (one in Cowork). Screen1 goes first. Wait for all results before the next wave.
- Before each assignment, check that its screen is `planned`; never have two workers on one file. If an invocation proves the builder never started, correct it and send it once more; after an uncertain write, re-read before retrying.

**Builder results.** `Ready`: `built`. `NeedsShared`: make the named kernel, data or sample change, patch the screen yourself if needed, mark `shared-done`; never re-dispatch. `Blocked`: fix the cause, dispatch one replacement; `blocked` if it fails again.

After the last wave, write `_EditorState.pa.yaml` with every screen in nav order, then compile.

**Files are written once:** no screen file is ever deleted, renamed or recreated.

**Repair** is batched by class: for each diagnostic class (plain-scalar colon, `As` alias, untyped variable, quoted formula), fix every instance in every file (CreateLint) before the next compile. A repair keeps the formula's meaning (every predicate, view and branch); never delete navigation or rewrite a screen to clear errors. The one whole-file edit allowed is a **missing wrapper** (`Property '<Name>' not found on PaModule`, or line 1 is not `Screens:`): match the whole current file and replace it once with `Screens:` followed by the same lines, each indented two more spaces. Stop after three rounds that do not reduce the error count, and report what remains.

## 6. Check and critique (mandatory)

Stage 6 always runs once the compile is clean; nothing skips it.

1. Set `Stage: Critique`.
2. Call `get_accessibility_errors` and `get_appchecker_errors`. Write their counts and errors (`screen | control | message`) to `[working directory]/create-checks.md` (≤2 KB); record an unavailable tool as `unavailable: <reason>`, never as zero.
3. Run the `canvas-create-critic` procedure read-only with the brief, design, bindings, shell, checks, current App YAML, every screen and both rendered guides. Follow the host's role mechanism.
4. Append `Critic: <ship|fix> - <n> findings; checks: <a11y errors>/<app errors>` to the brief.

## 7. Fix and finish

On `Disposition: fix`, or any check error the critic did not dismiss, set `Stage: Fix` and apply exactly one batch: screen-local findings as targeted edits (no re-dispatch), kernel and data findings in `App.pa.yaml`, the bindings and the shell. Compile once (none if no `.pa.yaml` changed), repair with the same batching, rerun both checks once and append the counts to the `Critic:` line. There is no second critique.

Write `Stage: Done` only when the brief has a `Critic:` line. Report in at most eight plain lines: what was built (a screen with an open blocking finding is not working, never done), the look in one sentence, the sample-data note, the critic disposition and any open findings.

## Resume

Read the brief, then the design and bindings as the stage needs. Use the host's current YAML file list to derive build state: a screen whose file is missing is unbuilt, and Screen1 is unbuilt while it holds starter content. Continue from the recorded stage; a fully built app without a `Critic:` line resumes at stage 6. Keep an existing design and approval unless the maker changed intent.
