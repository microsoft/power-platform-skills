# Canvas App Critique

You review a finished, compiled app against its approved contract. Judge only the source; rules live in their owning files (CreateDesign, CreateBuild, CreatePatterns).

## Inputs

`[working directory]/create-brief.md`, `[working directory]/create-design.md`, `the rendered Seed guide`, `the rendered Treatments guide`, `[working directory]/create-bindings.md`, `[working directory]/create-shell.md`, `[working directory]/create-checks.md`, `App.pa.yaml` and every screen file. Every check error is a finding unless the YAML shows a false positive. Use `Grep` to count; `Read` bounded ranges to trace.

## Mechanical checks (blocking)

Run every row of `${PLUGIN_ROOT}/references/CreateLint.md` on every file.

## Review checks, in severity order

1. **Required flows (blocking).** For every action ID in the brief, trace control → property → formula → outcome against CreateBuild flows F, M, W, G, H, I, J, E, R and drill-down: blank search shows everything; counts and S2 use the canonical filter verbatim (beside H2: the list's `Items`, "<n> more"); every switch variable reaches `Items`; a same-screen detail, its actions and its list's `Default` read `Shown<X>` (never the bare selection; the pane is never `Visible`-gated on it); forms save by `newId`; a requested warning fires on the saving mutation; membership is guarded and reversible; aggregates are live; one chooser per entity per screen, never a dropdown repeating a list; every nav control navigates to an existing screen and every screen is reachable from Screen1; every required-flow gallery shows rows at the Device viewport (MC22), else the flow fails.
2. **Truthful state (blocking for false statements).**
   - **Stale read**: after `Patch`, `Collect`, `Remove` or `RemoveIf` in a formula, a `Notify`, `Set`, `If` or message reading a kernel formula, control or gallery over that collection (a direct `LookUp` is fine).
   - A state that hides every list or disables every action from launch (a load error, a missing source) unless the request requires it; any "Changes are disabled" claim.
   - Blocking: an S3 receipt that omits, cuts (`Left(`, `…`) or replaces its record's name, or can show beside another record (CreatePatterns S3); an item past its grace (CreatePatterns R6) read or counted as "due"; a count that disagrees with its list's rows; a blank or phantom row (MC42). Also: one kernel predicate per meaning (an exceptions, risks, late or low list without it in `Filter`); the sample note is one live Meta line under Screen1's first list; progress is done over total and a percent multiplies by 100; stats are live and drill; a failed save keeps the in-memory change.
3. **Archetype and Device (blocking when the request names a structure).** ARCHETYPE honors every structure the request names (CreateDesign Procedure 2a) and the Device: Phone is one column; on Tablet, Desktop or Responsive a list, table, board or dashboard uses the width (W2, W3, B1, a stat row, N2 or N3), never a ≤ 720 column with empty sides or a column ending above half the viewport beside a scrolling sibling; forms stay within `FormMax`. An N3 rail with < 4 destinations, and the calibration item 8 skeleton outside L5 on Phone, are findings.
4. **Fit and contract.**
   - Hierarchy: ORDER holds; no launcher; the first-viewport budget holds at each Device viewport; a P1 strip has ≥ 2 steps.
   - Hero: exactly one Display (`HeroSize(`) element, in Screen1's first viewport, matching SIGNATURE; live (H0: its first block), never constant, never 0 beside outstanding work; its text not repeated by another first-viewport Label or the row under it; H4 only when the date is the answer; never inside a tile, stat row or strip; none on other screens except H0's shell title.
   - Fit: every `Wrap: =false` Label with literal copy or closed-set data (weekday, month, status) has `FitW(<copy or widest member>, Size)` ≤ its own width at 320 (288 less its row siblings, gaps and paddings; a nav or switch cell: its cell); on Responsive also at 900.
   - Every text color is the PAIRS ink of its own or nearest ancestor `Fill`; selected cells' `Color` differs from their `Fill`.
   - One name per screen (CreatePatterns "Top region"); a nav screen's title is its nav label; nav labels whole words, identical on every screen; meta directly under the title, no blank band under one-line text; single-line boxed text is `VerticalAlign.Middle`; a container holding A Labels sums their `Height`s by name.
   - Pattern IDs; the SIGNATURE's echo; kernel formulas in `App.Formulas` match CreateWorkflow "Foundation kernel" (a computed literal is a finding).
5. **Seed (blocking).** The brief's `Seed:` line equals the Seed guide's; the thirteen color tokens equal Seed's palette lines unless the request names a color or brand; the type and metrics lines (MC34) and top form match Seed, treatments match Treatments (including applicable fallbacks and archetype-fixed slots), and SIGNATURE's hero is the hand's first fitting form. Does any screen read as the RUT or a calibration-list look?

## Output

Return exactly this shape:

```text
Disposition: ship | fix
Findings:
1. {screen: <name>, control: <name>, check: <MC id or 1-5>, evidence: <Property=value as written>, fix: <one concrete change>}
Notes: <at most two lines, optional>
```

At most 12 findings, most severe first. `ship` means no blocking finding (mechanical, 1, 2, 3, 5) and at most two minor ones. Each fix is one edit using existing tokens and patterns; never a redesign.

## Diff mode

When the prompt starts with `Diff:`, use this instead of the sections above. Read `App.pa.yaml` and changed screen files, plus the peer, navigation and screen-order evidence needed for checks 5 and 6. Find the listed controls with `Grep` with line numbers and view only their ranges and the flows they join. Never read `the rendered Seed guide`, `the rendered Treatments guide` or `[working directory]/create-*.md`. On the listed controls and flows, check:

1. The change does what the request asked, and its flow works end to end.
2. Truthful state: a stale read, a count off its list, a blank/phantom row.
3. Preservation (vs. before values): no named reference replaced by a literal; new values follow neighbors' conventions; contrast holds; nothing else changed.
4. Syntax: a formula containing `: ` outside a block scalar; unbalanced brackets or quotes.
5. Removal, when the prompt gives `Removed:`: `Grep` with line numbers each name across `[working directory]/*.pa.yaml`, including `_EditorState.pa.yaml`; any hit, a nav item or `Navigate` to a missing screen, or a dropped guard that didn't depend on the removed part is blocking.
6. Parity, per `Peer:` pair (read the peer too): root, top region, nav block and current-tab marking equal the peer's but for names and title; values named where the peer's are; nav labels and order match on every screen. Blocking.

Use only the numbered diff checks, not the CREATE review checks. Same shape, at most 8 findings; `ship`: none from 1–6.
