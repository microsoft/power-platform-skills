# Edit Workflow

Use this when the coordinator routes a change to EDIT. It replaces the CREATE workflow for this turn: no stages, brief, direction or builders, no reads or writes of `[working directory]/create-*.md`, and no other reference except where a section names one. Of the Invariants, Enums (3), Ownership (5), Scope (6), Voice (8) and the EDIT half of Names (4) apply. Metadata (2) applies only to a type, property or enum value the app doesn't use yet; for a type already in the app, copy a sibling's `Control` and `Variant` lines. This file defines completion.

**Ask first** when the request names neither what to change nor where ("make it better", "improve it", "fix it" with no symptom), or could mean two different changes and nothing in the app settles which: make no edits, ask one question offering 2–3 concrete changes drawn from this app, and end the turn. A request naming an area or kind of change ("clean up the design") is not ambiguous: make a small change there that keeps the app's look.

## 1. Design source: the app

Find what you will change with one `Grep` with line numbers across the target screens and `App.pa.yaml`, then view only those ranges and the `App.Formulas` lines they use, in one response. For each property you change, find the convention it and its same-role siblings on that screen already follow: the named formula in `App.Formulas` that controls reference (colors, fonts, sizes, spacing, UDFs), else the app `Theme` that modern controls inherit, else the literals same-role siblings use.

On a change across screens, what you add to each screen follows that screen's own siblings, never another screen's. The app's YAML is the only design source. Never read `the rendered Seed guide`, `the rendered Treatments guide`, `[working directory]/create-design.md`, `[working directory]/create-bindings.md` or `[working directory]/create-shell.md`.

## 2. Change and Preservation contract

Before mutating, note in context (no artifact or approval): the visible delta, allowed changes, what to preserve, dependencies and acceptance evidence. Existing names, creation keywords, versions, untouched properties, bindings, layout and feedback are constraints, not chances to modernize; add no unrequested receipt UI. Reread current YAML every turn, never an earlier read. Fix defects the change introduces or is coupled to; report unrelated ones.

- **Never replace a named reference or a reference-relative expression with a literal.** `Parent.TemplateWidth` → `320` and `TapMin` → `80` are defects.
- **A new value follows the convention of the property it joins.** Use the named value when neighbors use one; otherwise reuse a literal from the app's existing set. Add a new named value only when the request introduces one, and place it beside its family in `App.Formulas`.
- Edit only the screens the request names or implies; a global restyle covers every screen that uses the value. Edit `App.pa.yaml` only where the changed value is defined there, or to give an added field values in its sample data.
- **Make the smallest change that gives each requested effect**: one property per control where one suffices (emphasis by fill, weight or underline, not a size change and the widths it forces).
- **Rename a screen or control only when the request asks for it or its fix is that rename** (fixing a reported screen-name issue renames that screen and every reference to it); never rename incidentally.
- **What the request says to keep stays unchanged**, with every named value and property in that role: "keep the accent" keeps the accent, action and selected fills and their ink.

## 3. Assess

Convert the change's footprint into one object and call `assess_edit_execution` once before editing.
Pass the complete object serialized as the `assessmentJson` string.

```text
{
  "coordinationScope": "SingleOwner | MultipleIndependentOwners",
  "affectedFiles": [{ "filePath": "[working directory]/Screen1.pa.yaml", "owner": "top-level" }],
  "discoveryCertainty": "Complete | Unresolved",
  "formulaCertainty": "Complete | Unresolved",
  "ownershipCertainty": "Complete | Unresolved",
  "hierarchyCertainty": "Complete | Unknown | MalformedRequiresDesign",
  "behaviorKinds": ["StaticPresentation | LocalPresentationFormula | DirectScreenNavigation | Notification | LocalVariableUpdate | Collection | Gallery | Formula | SharedState | CrossScreenLifecycle | ExternalResourceReference | RecordMutation | ComponentBehavior"],
  "stateEffect": "None | Local | CrossScreenSharedLifecycle",
  "resourceEffect": "None | External",
  "mutationEffect": "None | RecordMutation",
  "componentEffect": "None | Resolved | Unresolved",
  "hierarchyImpact": "Preserve | Additive | Reparenting | LayoutConversion | Destructive",
  "hasWriteConflict": false, "dependenciesKnown": true, "sharedPrerequisitesKnown": true
}
```

Success returns `{"executionTier":"Direct|Partitioned|Planned","reasonCodes":[...]}`. On a `validationError`, fix every listed `property` and retry once only when the app already supplies the facts; otherwise treat it as Planned.

Report the footprint honestly and never talk the tier down. You apply every file yourself, so `coordinationScope` is `SingleOwner`, even across several screens. An added `Patch`, `Collect` or `Remove`, or a change to an existing one's write, is `RecordMutation`. Giving an added field values in the sample data `App.pa.yaml` seeds is part of the edit, not `RecordMutation` or `SharedState`, even when several screens show it. A change that writes (`Set`, `UpdateContext`, `Collect`, `ClearCollect`) a variable or collection another screen reads or writes, new or existing, is `SharedState`; reading existing data or passing `Navigate` context isn't; a new or changed connector or data source is `External`. Changing a container's `LayoutDirection`, wrapping or layout `Variant`, or arranging existing controls side by side or in columns, even only at some widths inside an `If(...)`, is `LayoutConversion`; moving a control to another parent is `Reparenting`; neither is ever `Preserve` or `Additive`. Galleries, collections and formulas on one screen aren't risks.

## 4. Tier

- Adding a screen, removing a screen or feature (a tab, input, action, column or flow, or anything another control or screen references), converting a layout or reparenting a control (section 3), at any tier, or any `Planned`: follow `${PLUGIN_ROOT}/references/EditPlan.md`. Removing what nothing references, like a decorative label, stays Direct.
- `Direct`, including a change across several screens: continue with section 5.
- `Partitioned`: continue with section 5, one file at a time in the assessed write sets. For each file, resolve its conventions (sections 1 and 5) and apply its whole change in one `apply_patch`, sent in the same response as the view of the next file's ranges. When a file needs a write outside its set, or a prerequisite another file was meant to supply is missing, edit nothing further: compile what you applied and plan the rest with `${PLUGIN_ROOT}/references/EditPlan.md`.

## 5. Direct recipes

- **Global restyle.** Change the value where the app defines it: the named formula when controls reference one, else the `Theme` when controls inherit it, else every control that uses the old literal in that role, mapping each old value to one new value. Change related roles together: accent with selected state and selected ink; for dark mode, only ground, surface, ink, muted ink and rule, plus any other value whose text contrast then fails. Keep text contrast against its fill ≥ 4.5:1 (3:1 for 18 px or bold 14 px and larger). Introduce no catalog or seed value the request didn't name.
- **Local restyle.** Swap to another value the app already uses in that role.
- **Add behavior or a field,** on one screen or several. Call `describe_control` only for a type the app doesn't use yet. On each screen, use the control family (classic or modern) that siblings in the same role on that screen use; with none, treat a family-qualified request as exact, else pick a modern control for the purpose, calling `list_controls` only when you don't know its type name. Follow that screen's naming pattern; with none, combine the type abbreviation, a screen-specific prefix and the role, unique app-wide. Copy a sibling's pattern on the same screen, and reuse the list's existing filter expression verbatim in any count or aggregate over it.
- **Copy edits.** Change only the text asked for; keep formulas that build the text.
- **Bug fix described in words.** Trace control → property → formula, and make the smallest change that keeps the existing named predicates and references.
- **Accessibility.** Work from `get_accessibility_errors` and fix only the issues it lists.

## 6. Edit mechanics

1. Edit from the current read; in a Direct edit, a file read this turn stays current until you edit it, and one `apply_patch` may update several files. Apply each file's whole change as one `apply_patch` with several hunks, never one `Edit` per line. Build hunks from the exact returned lines (LF), with the enclosing control name for repeated lines; never from memory.
2. An AutoLayout parent gets no `X` or `Y`. In a manual-layout parent, anchor a new leaf to its last leaf sibling `Prev`: `X: =Prev.X`, `Y: =Prev.Y + Prev.Height + <gap>`, `<gap>` being the siblings' spacing (named when they use one); the first leaf of an empty parent takes the parent's padding, else `24`.
3. Create no container or AutoLayout, convert no layout mode and reparent no control.
4. Use a formula-leading `=` where the schema needs a formula, and a block scalar for a formula containing `: ` or a record literal.
5. When a hunk doesn't match, reread that range once and rebuild it; diagnose any other failure before retrying.
6. For diagnostics, read only the relevant section of `${PLUGIN_ROOT}/references/YamlSyntax.md` or `PowerFxGuide.md`.
7. No plan, approval wait or planning files.

## 7. Syntax checks and compile

On the changed `.pa.yaml` files, run one `Grep` with line numbers for `^\s+[A-Za-z]+: =[^\n]*:|=\x27[\[{(]|"=\x27`, and on a changed `App.pa.yaml` for `Set\(\w+, *Blank\(\)\)|ForAllSequence` (0 matches on lines you added). Check that each screen file's line 1 is `Screens:` and each changed formula has equal counts of `()`, `{}`, `[]` and quotes. Don't read `${PLUGIN_ROOT}/references/CreateLint.md`.

Compile once after all edits, never with no `.pa.yaml` changed since the last successful compile. Repair every reported error in one batch per round, and stop after two rounds that don't reduce the error count.

## 8. Checks and critic

After a clean compile, call `get_accessibility_errors` and `get_appchecker_errors` once each. When the edit added an input, button, gallery or filter or changed a formula that filters, counts or navigates, run the read-only `canvas-create-critic` procedure through the host's role mechanism. Start its prompt with `Diff:` and give the maker's request verbatim, every changed file (each screen and `App.pa.yaml`), and each changed control with its changed properties' values before and after (`added` for a new control). Do not invoke the critic for restyles, copy or display-only labels. Fix new check errors on the controls you changed and the critic's blocking findings in one batch, recompile once, and report the rest.

## 9. Report

Done means the change compiles and the checks have run. Report in ≤5 plain lines: every change, by screen and role in plain words, including each value changed for contrast; what was preserved; and any open findings. Call something unchanged only when no property using it changed. Never claim runtime behavior from static evidence.
