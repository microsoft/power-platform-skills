---
name: design-eval
description: Use when the user wants to evaluate, grade, review, audit, or score the design or UI quality of a Power Apps mobile app, or after /create-mobile-app has applied the design system. Captures every screen of the app's sample-data web preview on a phone in light and dark mode, measures accessibility, touch targets, layout, type, color, and states, walks the main user journeys, has an independent reviewer judge the screenshots against a fixed checklist, and computes 1-5 scores for Clarity & Task Flow, Usability & Accessibility, and Visual Craft & Brand, plus critical gates and a verdict. Writes an HTML report, shows the top major issues, fixes the ones the user picks, and offers to evaluate again.
user-invocable: true
argument-hint: "[optional: app folder or web preview URL]"
allowed-tools: Read, Write, Edit, Grep, Glob, Bash, AskUserQuestion, Task
model: opus
---

> **Plugin check**: Run `node "${PLUGIN_ROOT}/scripts/check-version.js"` - if it outputs a message, show it to the user before proceeding.

**Shared instructions: [shared-instructions.md](../../shared/shared-instructions.md)** - read first.

# Design Evaluation (mobile apps)

Evaluate a Power Apps mobile app's design, report what is wrong, and fix what the user chooses. The method and
checklist are [`design-rubric.md`](../../shared/references/design-rubric.md) and
[`design-rubric-checks.md`](../../shared/references/design-rubric-checks.md): a reviewer **finds issues** against a
closed checklist, and a formula turns them into scores. Never choose a score or a severity yourself.

**Initial request:** $ARGUMENTS

## Core Principles

- **Graded on sample data.** The app is evaluated through its own web preview while its screens still run on the
  sample-data layer (`src/hooks/data`), which needs no sign-in. An app whose data is already connected to Dataverse or
  connectors cannot be graded here; `collect.js` says so and stops.
- **Independent judgment.** The screenshots are judged by the `design-judge` agent in a fresh context, so the session
  that built or fixed the app does not grade its own work.
- **Values stay data.** The preview URL, the app folder, screens, roles, and task labels reach the scripts only inside a
  JSON request on stdin in a quoted heredoc, never as command-line arguments.
- **Nothing runs from the app except its own dev server.** The scripts use the plugin's pinned Playwright and read the
  app's files only for screens, design tokens, and source hints.
- **Fix only what the user picks**, at the source: `brand/tokens.ts` and `tamagui.config.ts` first, shared components
  second, a single screen last.

## Workflow

1. **Resolve the app** - folder, preview server, screens, users, tasks, and brief
2. **Collect** - capture and measure every screen, walk the tasks
3. **Judge** - two `design-judge` agents answer the checklist
4. **Grade and report** - scores, gates, verdict; open the HTML report
5. **Present** - verdict, scores, and the top major issues
6. **Fix** - the issues the user picks
7. **Re-evaluate** - offer another run and show before and after

Create one task per step at the start; mark each in progress when you begin it and completed when it is done.

**Runs to the end without stopping.** Steps 2 to 4 are two commands from this plugin (`collect.js`, then `grade.js`) and
the judges, who only read files and write their answers into the run folder. Before step 2, tell the user once: *"The
evaluation runs two commands from the mobile-app plugin (collect, then grade) and writes only into `docs/design-eval/`.
If you are asked to approve them, allow them for this session so the evaluation can finish on its own."* Do not stop
for confirmation between steps 2 and 5.

---

## 1. Resolve the app

**Telemetry checkpoint: `resolve_design_eval_scope`**

1. **App folder.** Use the path in `$ARGUMENTS`, otherwise the current directory, as `APP_ROOT`: it has an `app/` folder
   and `@microsoft/power-apps-native-host` in `package.json`. When it is not a mobile app, say so and stop.
2. **Gradable?** Run `node "${PLUGIN_ROOT}/scripts/check-data-layer.js" --project-root '<APP_ROOT>'`. When `status` is
   `absent`, or `previewBound` is empty, the app's screens no longer run on sample data: tell the user that
   `/design-eval` grades an app while it runs on sample data (screens-first creation, before real data is connected),
   and stop.
3. **Preview server.** Reuse a web preview already running from this session (the port `/create-mobile-app` started at
   its Step 3.5). Otherwise pick a port with `node "${PLUGIN_ROOT}/scripts/find-free-port.js" --start 19006`, start the
   app's own dev server in a background terminal held only for its lifetime:

   ```bash
   cd -- '<APP_ROOT>' || { echo "BLOCKED: cannot enter APP_ROOT" >&2; exit 1; }
   POWER_APPS_WEB_PREVIEW=1 npm run dev -- --port <port> --localhost < /dev/null
   ```

   and wait for its bundle: `node "${PLUGIN_ROOT}/scripts/check-web-preview.js" --url "http://localhost:<port>"`. If the
   bundle does not compile, report Metro's error and stop: a broken preview cannot be graded.
4. **Screens.** `collect.js` reads them from the plan's Screen Map (`native-app-plan.md`), skips template screens
   (`/`, `/login`, `/oauth-callback`), and fills dynamic routes such as `/inspections/[id]` with a sample-record id
   from the fixtures, so you usually send no screen list. At most 14 screens per user; when there are more, pass
   `screens` with the start screen, every tab root, and one screen of each kind (list, detail, form).
5. **Preview tooling.** Look in `app/` and `src/` for anything shown only in the preview that is not part of the app
   (a "sample data" banner, a debug overlay) and pass its CSS selector in `exclude`. Never exclude app content. A role
   switcher that is part of the app's own Profile screen is app content.
6. **Users.** When the app serves several kinds of user and the preview can switch between them (often Profile ->
   "View as"; see `memory-bank.md` and the plan's roles), evaluate up to 4 of them. For each, write a `role`: `name`,
   `about` (one line for the judge), `setup` steps that switch to the user after each screen loads (for example
   `[{"goto": "/profile"}, {"click": "View as Supervisor"}]`; the collector returns to the screen afterwards), and the
   `screens` that user uses. At most 20 screens across all users. Leave `roles` out when the app has one kind of user.
7. **Tasks.** Choose 2 to 5 tasks, in this order of priority:
   - **Source.** The journeys in the plan's requirements (`native-app-plan.md` App Requirements and journeys) or
     `memory-bank.md`. Do not invent journeys.
   - **Each user's main journey, from its start**, to the screen that confirms it (create an inspection, record a
     visit, submit a count, approve a variance).
   - **Every multi-step form**, through all its steps.

   For each, write `name`, `role` (when `roles` are given), `start` path, and `steps` using the labels shown in the
   screens' source: `{"click": "<button, row, or tab label>"}`, `{"fill": "<field label or placeholder>", "value": "..."}`,
   `{"check": "<switch label>"}`, `{"press": "Enter"}`, `{"goto": "/path"}`, and `{"expect": "<text that confirms the step>"}`.
   End each task with an `expect`. Device features (camera, scanner) run as their preview stand-ins (for example
   "Use sample code"). Labels often depend on the sample record's state ("Start visit" for a scheduled visit,
   "Continue visit" for one in progress): read the fixture the start screen shows (`src/hooks/data/fixtures/`) and
   write the labels for that state. Use sample data only.
8. **Brief.** One short paragraph for the judges: what the app is for, its users and main jobs, and the approved design
   direction (aesthetic, accent, type, density) from `brand/design-system.md` or the plan's Design section.

**Reuse the scope on later runs.** `collect.js` saves the users, screens, tasks, and exclusions to
`APP_ROOT/docs/design-eval/scope.json`. When it exists, start from it, so re-runs walk the same journeys: keep what still
exists, drop what does not, and add only by the rules above.

## 2. Collect

**Telemetry checkpoint: `collect_design_evidence`**

```bash
node "${PLUGIN_ROOT}/skills/design-eval/scripts/collect.js" --input - <<'REQUEST'
{"url": "http://localhost:<port>", "project": "<APP_ROOT>",
 "roles": [{"name": "Inspector", "about": "Starts inspections and records findings", "screens": ["/home", "/inspections", "/inspections/new"]},
           {"name": "Supervisor", "about": "Reviews submitted inspections", "setup": [{"goto": "/profile"}, {"click": "View as Supervisor"}], "screens": ["/home", "/review"]}],
 "flows": [{"name": "Start an inspection", "role": "Inspector", "start": "/home", "steps": [{"click": "Start inspection"}, {"click": "Use sample code"}, {"click": "Start inspection"}, {"expect": "Save progress"}]}]}
REQUEST
```

Leave out `roles`, `flows`, `screens`, and `exclude` when they do not apply. With tasks, start the command in the
background so the task judge can begin while screens are still being captured; otherwise run it in the foreground.

The script renders each screen at 390x844 in light and dark mode, measures it, runs axe-core, checks content hidden
behind bottom bars, pressed feedback, a 320px narrow phone, reduced motion, and the loading state, runs the plugin's
screen-quality validator over the screen files, reads the brand tokens and the navigation graph, and walks each task
with a screenshot after every step. It writes a run folder `APP_ROOT/docs/design-eval/<timestamp>/` with
`evidence.json`, `tasks.json`, `candidates.json`, `candidates-tasks.json`, `judge-plan.json` (and `recheck.json` on a
re-run), and prints `runDir`, the screens loaded, tasks that did not finish, screens not reached, and coverage gaps.

- A screen "could not be opened" as a user is not one that user can open: take it out of that user's `screens`.
- A task whose `setupError` says the switch failed, or whose first step fails because a label is wrong, is a mistake in
  the request: fix it and collect again. A task that stops later is a finding.
- If no screen loaded, the preview is not serving the app: fix that and collect again.

**Done when** `<runDir>/evidence.json` and `<runDir>/candidates.json` exist.

## 3. Judge

**Telemetry checkpoint: `judge_design_screenshots`**

Two **design-judge** agents work at the same time. Spawn them with the `Task` tool and do not open the screenshots
yourself. Give the checklist paths with `${PLUGIN_ROOT}` already replaced by this plugin's folder.

1. **Task judge** (only when the run has tasks), as soon as `<runDir>/candidates-tasks.json` exists:

   > Judge part `tasks` of the design evaluation run at `<runDir>`. Brief: `<brief>`. Users: `<each role's name and about>`. Answer the task items for every task in `tasks.json`. The checklist is `<plugin>/shared/references/design-rubric-checks.md` and `<plugin>/shared/references/design-rubric-catalog.json`. Write `<runDir>/judgments-tasks.json` as your instructions describe.

2. **Screen judge**, when collection has finished:

   > Judge part `screens` of the design evaluation run at `<runDir>`. Brief: `<brief>`. Users: `<each role's name and about>`. The checklist is `<plugin>/shared/references/design-rubric-checks.md` and `<plugin>/shared/references/design-rubric-catalog.json`. Write `<runDir>/judgments.json` as your instructions describe.

Without tasks, start only the screen judge. If the host cannot spawn agents, follow
[`design-judge.md`](../../agents/design-judge.md) yourself with no part (both, into `judgments.json`), judging only from
the screenshots and the checklist, and say in step 5 that the judgment ran in this session.

**Done when** `<runDir>/judgments.json` exists and, with tasks, `<runDir>/judgments-tasks.json`.

## 4. Grade and report

**Telemetry checkpoint: `grade_design_run`**

```bash
node "${PLUGIN_ROOT}/skills/design-eval/scripts/grade.js" --input - <<'REQUEST'
{"action": "grade", "dir": "<runDir>", "usage": {"model": "<model>", "totalTokens": 45200, "durationMs": 90000}}
REQUEST
```

Include `usage` only with values the host reported for the judges (tokens, credits with `creditUnit`, `durationMs` of
the longer judge); never estimate. The script validates the answers, computes scores, gates, and the verdict, adds
`file:line` source hints, writes `<runDir>/grade.json` and `report.html`, and opens the report.

- When it exits 1 listing missing or invalid judgments, send each problem back to the judge that owns it (task items and
  FLOW- decisions to the task judge, the rest to the screen judge) and grade again.
- When `opened` is false, give the user the report path.

## 5. Present

**Telemetry checkpoint: `present_design_findings`**

From the grade output, write a short summary:

1. **Verdict** (Not ready, Incomplete, or Ready) with one line on why, naming the major issues behind it.
2. **Scores** - one line per category: `Category - score / 5 - majors and minors`. With `previous`, show
   `before -> after` and the issues in `resolvedSinceLast` and `newSinceLast`.
3. **Top issues** - the `topIssues` (at most four major issues). For each: the **issue** with its screen and theme;
   **why** in one plain sentence about what a person using the app sees or cannot do; the **fix** made specific to
   this app, with the file and line from `source`.
4. One line with the number of further major and minor issues, screens not reached or not graded, and the report path.
5. **Accessibility (WCAG 2.2 AA)** - the result and its `summary`, each failing item in one line, and one sentence that
   automated checks on a web preview cannot prove conformance: screen readers (VoiceOver, TalkBack) need a check on a
   device.
6. Only when known: the review's working time and the judges' credits or tokens.

## 6. Fix

**Telemetry checkpoint: `fix_selected_design_issues`**

Ask with `AskUserQuestion` (multi-select) *"Which issues should I fix?"*: one option per top issue (label: its short
title; description: the one-line fix), plus **None for now**. When the accessibility result is **Fails**, add one option
**Accessibility failures (WCAG 2.2 AA)** and drop the lowest-ranked top issue.

For each selected issue, in rank order:

1. Read its fix steps and source hints in `<runDir>/grade.json`.
2. Fix it at the source: brand tokens and `tamagui.config.ts` first, then the shared component, then the screen.
   Follow [`mobile-design-philosophy.md`](../../shared/references/mobile-design-philosophy.md) and
   [`accessibility-checklist.md`](../../shared/references/accessibility-checklist.md). Keep screens importing data only
   from `@/hooks/data`.
3. Check the preview still compiles: `node "${PLUGIN_ROOT}/scripts/check-web-preview.js" --url "http://localhost:<port>"`
   and `npx --no-install tsc --noEmit` in `APP_ROOT`.

When the app folder is a git repository, commit the fixes with a message naming the fixed issues. If the user picked
**None for now**, finish with the summary in step 7.

## 7. Re-evaluate

**Telemetry checkpoint: `rerun_design_evaluation`**

After fixes, ask with `AskUserQuestion`: *"I've fixed the selected issues. Run the design evaluation again to confirm
them?"* with **Run again (Recommended)** and **Not now**.

- **Run again** - steps 2 to 5 with the saved scope; step 5 shows before and after.
- **Not now** - finish with the latest verdict and scores, the issues fixed, the issues still open, and the report path.

---

## Important Notes

- **Report location.** Every run keeps its own folder under `docs/design-eval/`; suggest adding it to `.gitignore` when
  the user does not want reports committed.
- **What the preview cannot show.** Native date pickers, alerts, and sheets appear as web stand-ins; safe areas, haptics,
  and gestures are not visible, so safe-area handling is checked from the source (SAF-01). Say so rather than guessing.
- **Consistency.** Scores come only from the grade script. Repeat runs on an unchanged app differ only where the judges'
  checklist answers differ, which the PASS and FAIL examples keep narrow.
