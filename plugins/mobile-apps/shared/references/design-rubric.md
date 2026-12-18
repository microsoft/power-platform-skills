# Mobile App Design Rubric

How a Power Apps mobile app's design is graded by `/design-eval`: what is checked, how issues are found and labelled, and
how scores and the verdict are computed. The checklist is [`design-rubric-catalog.json`](design-rubric-catalog.json),
readable as [`design-rubric-checks.md`](design-rubric-checks.md). It complements the build-time quality bar in
[`mobile-design-philosophy.md`](mobile-design-philosophy.md) and [`accessibility-checklist.md`](accessibility-checklist.md),
which it measures against; it does not change them.

## The principle: the judge finds issues, a formula scores

Language models answer "is this specific problem visible here?" far more consistently than they produce numeric ratings. So:

1. **A judge finds issues** using a closed checklist. Each item has a trigger, a PASS example, a FAIL example, and a fixed severity.
2. **Measured checks help the judge see more.** The app's web preview is measured in a browser (contrast in light and
   dark mode, touch targets, cut-off and overlapping content, content under pinned bars, type, color, spacing, loading
   and pressed states), its source is read by the plugin's screen-quality validator (safe areas, raw colors, text
   scaling), and its plan and brand tokens are compared with what renders. Those findings arrive as *candidates* the
   judge confirms or dismisses with a reason.
3. **Scores are computed from the confirmed issues** by a fixed formula. The judge never picks a number or a severity.

## What is judged: 3 categories, 12 sub-dimensions

| Category | The question | Sub-dimensions |
|---|---|---|
| **Clarity & Task Flow** | Can people see what each screen is for and finish their work? | Screen purpose & primary action · Hierarchy & scannability · Navigation & wayfinding · Task flow & forms · Content & copy |
| **Usability & Accessibility** | Can everyone use it comfortably, one-handed, in any light? | Touch & ergonomics · Accessibility · States & feedback · Adaptivity (narrow phones, dark mode, safe areas) |
| **Visual Craft & Brand** | Does it look deliberate, native, and specific to this organization? | Design system & tokens · Visual polish & platform feel · Brand fit & distinctiveness |

Every checklist item belongs to exactly one sub-dimension, and every sub-dimension has items.

## What is evaluated

- **Screens** from the plan's Screen Map, each on a 390x844 phone in light and dark mode, plus a 320px narrow-phone
  render for cut-off content. Dynamic screens (`/inspections/[id]`) use a sample-record id from the fixtures.
- **Users.** When the preview can switch between roles, each user's screens are evaluated as that user sees them.
- **Tasks.** The main journeys, walked step by step with a screenshot after each step.
- **The app on sample data**, through its web preview. Native pickers, alerts, safe areas, and haptics are not visible
  there; safe areas are checked from the source, and the rest is listed for a check on a device.

## Severity and critical gates

- **major** - a clear defect people would notice, or one that blocks some people; fix before shipping.
- **minor** - a polish or consistency problem that does not stop anyone using the app.

Severity is fixed per item; a few items have a documented escalation applied by code (for example a touch target
below 32px is major), and a few count as major when found on most screens (app-wide). Six **critical gates** mark the
problems that most damage the app; gate issues are always major.

| Gate | Fails when |
|---|---|
| G1 Unclear screen purpose or primary action | A screen does not say what it is for or what to do next |
| G2 Inaccessible primary flow | Form fields are unlabeled, or text contrast is below 2.5:1 |
| G3 Broken phone layout | Content is cut off at the edge, text overlaps, or content hides behind a bottom bar |
| G4 Core journey broken | A screen crashes or shows an error, or a main task cannot be completed |
| G6 Failed font check | A font the app loads does not render, or headings are drawn in a faked weight |
| G7 Generic look or ignores the approved design | The app looks like a default template, or contradicts the approved design direction |

## Finding issues consistently

1. **One checklist item, one issue.** The same item on several screens is a single issue, with every screen listed.
2. **Closed checklist.** Issues come from catalog items; a clear defect no item covers can be added as an uncatalogued
   issue (major or minor only, with evidence).
3. **Evidence required.** Every fail names the screen, the theme, and the screenshot; every dismissal of a candidate gives
   a reason of at least 20 characters.
4. **When in doubt, pass.** A judgment item fails only when its condition is clearly visible in a named screenshot.
5. **Complete answers.** An answer set that misses a candidate or an item for some screen is rejected and returned.
6. **Counted once.** A judgment item that restates a confirmed measured problem on the same screen (`coveredBy`) is not
   counted again.

## Scores and verdict

Per category, from its confirmed issues:

```
load  = majors + 0.25 * minors
score = 5 - 4 * tanh(0.2 * load)        # 1 to 5, rounded to 2 decimals
```

No issues scores 5.00; one minor 4.80; one major (or four minors) 4.21; two majors 3.48; three majors 2.85. There is no
overall score.

| Condition | Verdict |
|---|---|
| any major issue | **Not ready** |
| no major issue, but evidence missing for some screen, theme, or check | **Incomplete** |
| otherwise | **Ready** |

Issues are ranked by gate, severity, screens affected, first screen, effort, sub-dimension, and ID.

## Changing the rubric

Change items, thresholds, severities, and gates only in `design-rubric-catalog.json` and
`scripts/lib/design-grade/checks.js`, bump the catalog `version`, and regenerate the readable table with
`node scripts/lib/design-grade/render-rubric.js`. Every measured item needs a seeded defect in
`scripts/tests/design-eval-thresholds.test.js`. Grades record the catalog version; compare scores only within one version.
