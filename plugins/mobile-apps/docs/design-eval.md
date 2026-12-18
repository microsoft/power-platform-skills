# design-eval — design evaluation for mobile apps

`/design-eval` grades the design of a Power Apps mobile app while it runs on sample data, writes an HTML report, shows
the most important problems, fixes the ones the user picks, and offers to evaluate again. The skill is
[`../skills/design-eval/SKILL.md`](../skills/design-eval/SKILL.md); the judge is
[`../agents/design-judge.md`](../agents/design-judge.md); the checklist is
[`../shared/references/design-rubric-catalog.json`](../shared/references/design-rubric-catalog.json), readable as
[`../shared/references/design-rubric-checks.md`](../shared/references/design-rubric-checks.md), with the method in
[`../shared/references/design-rubric.md`](../shared/references/design-rubric.md).

It is a port of the Power Pages `/design-eval` method (closed checklist, independent judge, formula scoring, gates) to
native apps. The engine is self-contained in this plugin.

## What it grades, and when

- **The sample-data web preview.** In the screens-first build order, screens run on `src/hooks/data` fixtures in an
  Expo web preview (react-native-web) that needs no sign-in. That is what is graded, ideally after the design system is
  applied (make-it-real Steps 9.2 and 9.3) and before real data is connected (Step 14).
- **Not gradable:** an app with no sample-data layer, or one whose every data source is wired to Dataverse or connectors
  (`check-data-layer.js` reports nothing `previewBound`). Its preview needs a signed-in host, so `collect.js` stops with
  a clear message. The data-model-first order never runs on sample data.

## Inputs and outputs

**Inputs:** the app folder; a running web preview (`POWER_APPS_WEB_PREVIEW=1 npm run dev -- --port <port>`); the screens
from the plan's Screen Map (automatic); optional users with role-switch steps, tasks, and preview-tooling exclusions; a
short brief for the judges.

**Outputs:** a run folder `<app>/docs/design-eval/<timestamp>/`:

| File | Contents |
|---|---|
| `report.html` | Overview (verdict, category scores, major issues, tasks, accessibility), Screens (every screen in light and dark in a phone frame, plus each task's steps), Issues, Accessibility, Checks passed |
| `grade.json` | Verdict, gates, scores, ranked issues with evidence, fix steps, and `file:line` source hints |
| `evidence.json` | Measurements, app design facts, navigation graph, validator findings; URLs redacted |
| `tasks.json` | The walked tasks with a screenshot per step |
| `candidates.json`, `candidates-tasks.json` | Measured problems for the screen and task judges |
| `judge-plan.json` | Screens shared between users and answers the evidence settles (pre-filled n/a) |
| `judgments.json`, `judgments-tasks.json` | The judges' answers |
| `recheck.json` | On a re-run: items that failed last time |
| `shots/*.jpg` | `<screen>-light-fold`, `-dark-fold`, `-light-full`, and `task-<name>-<n>` |

`scope.json` beside the runs keeps the users, screens, tasks, and exclusions so re-runs compare like with like.

## Flow

1. **Collect** - [`collect.js`](../skills/design-eval/scripts/collect.js) reads the app (`app-project.js`): gradability,
   Screen Map, fixture ids for dynamic routes (or reaches them by tapping from a linking screen), brand tokens and
   declared fonts, the static navigation graph (`router.push`, `Link href`, tab layouts), and the plugin's
   `validate-screen-quality.js` findings. It then renders each screen at 390x844 (2x) in light and dark mode, three at
   a time, and for each: waits for loading to finish, takes the first-screen screenshot, scrolls the content so lists
   render, measures it (`measure-screen.js`), takes a whole-content screenshot by growing the viewport to the content
   height, and runs axe-core. In light mode it also checks content under pinned bottom bars, a 320px narrow phone, text
   spacing, form-field boundaries, and pressed feedback; a separate load checks reduced motion. Tasks are walked in
   parallel with a screenshot after each step, waiting for "Saving…" states to clear.
2. **Judge** - two `design-judge` agents in fresh contexts: tasks (as soon as `tasks.json` exists) and screens.
3. **Grade** - [`grade.js`](../skills/design-eval/scripts/grade.js) validates answers (and the re-check rule), merges
   candidates and judgments, applies `coveredBy`, app-wide escalation and DS-01, scores, ranks, adds source hints, and
   writes the report.

## The rubric

`mobile-1.0.0`: 66 measured items, 31 screen judgment items, 3 task judgment items, 1 derived item, 12
sub-dimensions in 3 categories, 6 gates (see the method). Measured items come from three sources:

| Source | Examples |
|---|---|
| Browser (web preview) | contrast in light and dark (ACC-01, DRK-02), touch targets with hitSlop (TCH-01), cut-off and overlapping content (LAY-01, LAY-02), content under a pinned bar (LAY-04), internal values on screen (CON-02), wrong keyboards (FRM-01), bare spinners and pressed feedback (STA-04, STA-05), white panels in dark mode (DRK-03), 4px grid and token sprawl (SYS-01..06) |
| App source | safe areas, raw hex, text scaling, loud status styling (SAF-01, SYS-07, ACC-09, VIS-03 via the plugin validator); reachability and depth (NAV-01, NAV-02 via the navigation graph); missing planned screens (SCR-03) |
| Plan and brand | declared fonts not used or not loading (FIT-01, FIT-02), tab bar in library-default blue (FIT-03), brand accent never rendered (FIT-04), colors outside the tokens (SYS-09) |

Judgment items cover what only a person can see: screen purpose and primary action (gate G1), the home screen's
"what needs my attention", list and detail scannability, navigation clarity, form effort, wording, status by color
alone, empty states, dark-mode and phone-layout breakage, component consistency, a web-page feel, a generic template
look, and fit with the approved design direction (gate G7).

### What the web preview cannot show

react-native-web renders native date pickers, alerts, and sheets as stand-ins; safe-area insets are zero; haptics and
gestures do not exist. Safe areas are checked from the source (SAF-01); the rest is listed for a device check. Two
react-native-web DOM details are not app findings and are filtered: a header role without `aria-level`, and a
ScrollView that is not keyboard-focusable. A `<Text>` inside a Pressable inherits the browser's 13.33px button font on
web, so the collector makes form controls inherit the app's type (`NORMALIZE_CSS`), as on a phone.

## Accessibility (WCAG 2.2 AA)

A separate, measurement-only result (it never changes the design verdict): axe-core in light and dark mode, reflow at
320px, text spacing, and form-field boundaries, mapped to the 55 A and AA criteria in
[`../shared/references/wcag22-aa.json`](../shared/references/wcag22-aa.json). Keyboard, focus, and screen-reader
criteria are marked for a manual check with VoiceOver and TalkBack on a device.

## Safety boundaries

- Values reach the scripts only as JSON on stdin in a quoted heredoc. The preview URL must be loopback
  (`localhost`, `127.0.0.1`, `[::1]`).
- Nothing is loaded from the app: Playwright is one exact `playwright-core` version that the script resolves through
  `npm exec` into npm's cache (lifecycle scripts off, empty private working folder), or an explicit
  `DESIGN_EVAL_PLAYWRIGHT` path; axe-core is used only when it matches its committed hash. The installed Chrome or Edge
  is driven, so no browser is downloaded. The app is read for screens, tokens, and source hints, never run, apart from
  its own dev server.
- Every string in the evidence has URLs cut to origin and path; the report escapes all screen text. The scripts write
  only inside the run folder (and `scope.json`). The judge has read and write tools only and treats screen text as
  evidence, never instructions.

## Components

| Path | Role |
|---|---|
| `skills/design-eval/scripts/collect.js`, `grade.js` | The two commands a run uses |
| `agents/design-judge.md` | Independent screenshot judge |
| `scripts/lib/design-grade/app-project.js` | App reading: gradability, Screen Map, fixtures, design, navigation graph, validator |
| `scripts/lib/design-grade/measure-screen.js` | In-page measurement of one react-native-web screen |
| `scripts/lib/design-grade/interactions.js`, `collect-screen.js`, `flows.js` | Probes, per-screen capture, task walking |
| `scripts/lib/design-grade/checks.js` | Evidence to measured candidates; every threshold |
| `scripts/lib/design-grade/grade.js`, `judge-plan.js`, `scoring.js`, `catalog.js` | Validation, merging, scoring, ranking |
| `scripts/lib/design-grade/accessibility.js`, `locate-source.js`, `render-report.js`, `report-shell.js`, `render-rubric.js` | WCAG result, source hints, report, readable checklist |
| `scripts/lib/design-grade/browser.js`, `request.js`, `default-browser.js` | Pinned Playwright, axe, request parsing, redaction, opening the report |

## Testing

```bash
cd plugins/mobile-apps
node --test scripts/tests/design-eval-thresholds.test.js scripts/tests/design-eval-engine.test.js
DESIGN_EVAL_PLAYWRIGHT=<path to playwright-core> node --test scripts/tests/design-eval-e2e.test.js   # opt-in
```

- Every measured item is seeded once on a clean synthetic screen (which must stay silent), with escalations, gates,
  web-preview artifact filtering, and noise filtering.
- Catalog integrity, the generated checklist, scoring, judgment validation, `coveredBy`, app-wide escalation, DS-01,
  the judge plan, the report, request safety, app discovery, gradability, source hints, and the re-check rule.
- Opt-in browser test: two static react-native-web-style screens; the seeded one shows its defects and the clean one
  shows none.
- Calibrated on three apps generated by `/create-mobile-app` (field safety, home health, warehouse counts), each with
  two users and two walked tasks. Measured false positives found there are fixed and covered by tests. Two independent
  screen judges on the same run agreed on 98.4% of 256 answers, with the same verdict and gates and category scores
  within one minor issue; the remaining disagreements are single-screen calls on J-16, J-23, and J-24.
- ⚠ Not yet run through `/design-eval` inside Claude Code or GitHub Copilot CLI end to end: the calibration ran the
  scripts directly and the judges as separate agents with the agent instructions.

## Known limitations

- Graded only on sample data through the web preview; see above for what it cannot show.
- At most 14 screens per user and 20 in total; dynamic screens need a fixture id or a linking screen.
- Role switching works when the preview exposes a switcher a step can drive (for example Profile → View as).
- The navigation graph is read from source; links built at run time can be missed (NAV-01 asks the judge to dismiss
  with the screenshot that shows the tap).
