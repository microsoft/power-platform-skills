---
name: design-eval
description: >-
  Evaluates the design quality of a Power Pages code site (SPA) and helps fix what it finds. Captures
  every page at desktop and mobile widths, measures accessibility, responsiveness, typography, color,
  spacing, imagery and motion, has an independent reviewer judge the screenshots against a fixed
  design checklist, and computes 1-5 scores for Message & Persuasion, Usability & Accessibility and
  Visual Craft & Brand, plus critical gates and a verdict. Writes an HTML report and opens it, shows
  the top major issues, fixes the ones the user picks, and offers to evaluate again. Use when the user
  wants to run a design evaluation, design validation, design or UI quality check, design audit, or
  grade or score their site's design, or after create-site finishes.
user-invocable: true
argument-hint: "[optional: project path or dev server URL]"
allowed-tools: Read, Write, Edit, Grep, Glob, Bash, AskUserQuestion, Agent, TaskCreate, TaskUpdate, TaskList
model: opus
---

> **Plugin check**: Run `node "${PLUGIN_ROOT}/scripts/check-version.js"` — if it outputs a message, show it to the user before proceeding.

# Design Evaluation

Evaluate a Power Pages code site's design, report what is wrong, and fix what the user chooses.
The method and checklist are `${PLUGIN_ROOT}/references/design-rubric.md` and `${PLUGIN_ROOT}/references/design-rubric-checks.md`: a reviewer **finds issues** against a closed checklist, and a formula turns them into scores. Never choose a score or a severity yourself.

**Initial request:** $ARGUMENTS

## Core Principles

- **Independent judgment.** The screenshots are judged by the `design-judge` agent in a fresh context, so the session that built or fixed the site does not grade its own work.
- **Values stay data.** The dev server URL, routes and project path go to the scripts only inside a JSON request on stdin in a quoted heredoc, never as command-line arguments.
- **Nothing runs from the project except its own dev server.** The scripts use the plugin's pinned Playwright and read project files only for source hints.
- **Fix only what the user picks**, at the source of the problem: design tokens and the theme file first, components second.

## Workflow

1. **Resolve the site** - project, dev server URL, routes, and brief
2. **Collect** - capture and measure every route
3. **Judge** - the `design-judge` agent answers the checklist
4. **Grade and report** - scores, gates, verdict; open the HTML report
5. **Present** - verdict, scores, and the top major issues
6. **Fix** - the issues the user picks
7. **Re-evaluate** - offer another run and show before and after

Create one task per step with `TaskCreate` at the start; mark each `in_progress` when you begin it and `completed` when it is done.

---

## 1. Resolve the site

1. **Project.** Use the path in `$ARGUMENTS`, otherwise the current directory, as `PROJECT_ROOT`; it must contain `powerpages.config.json`. Search one level down with `Glob` when it is not at the top. This skill evaluates code sites (React, Vue, Angular, Astro); for a non-SPA (classic) site, say that `/design-eval` supports code sites and suggest `/exceptional-web-design` instead, then stop.
2. **Dev server.** Use a URL in `$ARGUMENTS`, or one already running from this session (for example the dev server `create-site` started). Otherwise check the usual local URLs (`http://localhost:5173`, `:4200`, `:4321`) with `curl -s -o /dev/null -w "%{http_code}"`. When none responds, start `npm run dev` in `PROJECT_ROOT` in the background, read its local URL from the output, and wait until it responds.

   <!-- not-a-gate: data-gathering - asks for the dev server URL only when none can be found or started; nothing has been evaluated or changed yet -->

   If no server can be found or started, use `AskUserQuestion` to ask for the URL where the site runs.
3. **Routes.** Take every static route from the router (`${PLUGIN_ROOT}/references/framework-conventions.md`, Route Discovery); skip routes with parameters or wildcards. Evaluate at most 10; when there are more, keep the home page, the pages that serve the primary action, and one of each distinct page type, and list the rest as not evaluated.
4. **Brief.** When `PROJECT_ROOT/docs/create-site-plan.html` exists, read the site's purpose, audience and primary action from it. Otherwise infer them in one or two lines from the home page. The brief helps the judge with first-impression and proof items.
5. **Elements that are not part of the site.** Generated sites often render a local preview toolbar only on the dev server: a persona or role switcher, a "local preview" or "fictional data" banner, a data-mode selector, or a reset button. Search `src` for them (`Glob` and `Grep` for words such as `preview`, `persona`, `mock`, `import.meta.env.DEV`) and note a CSS selector for each outer element, for example `.preview-bar`. Pass them as `exclude` in step 2 so they are hidden before anything is measured or captured; otherwise they distort the layout, the mobile first screen, and the accessibility results. Exclude only development tooling, never product content, and at most 10 selectors.

6. **Users.** When the site serves different kinds of users (for example visitors, customers, and staff), evaluate up to 4 of them. Find the users in the site plan or requirements, and how the dev server switches between them, usually a preview user selector or persona switcher (step 5 hides it from the screenshots, but setup steps can still use it). For each user write a `role`: a short `name`, an `about` line for the judge, `setup` steps that switch to that user after every page load (for example `[{"select": "Preview persona", "value": "Jules Rivera · coordinator"}]`; the label is the control's visible or accessible label); setup only switches the user: when the switcher jumps to the home page, the collector goes back to each page itself without a reload, so the user stays switched, and the `routes` that user uses (pages the user can open, not pages that turn them away). At most 16 pages across all users. Leave `roles` out when the site has one kind of user or no way to switch.
7. **Tasks.** Pick the 2 to 4 tasks that matter most for the site's users, from the plan or requirements (for example "Submit a case", "Book a repair", "Find a clinic"). For each, write `name`, `role` (when `roles` are given), `start` path, and `steps` that a person would take, using the labels shown in the source: `{"click": "<link or button text>"}`, `{"fill": "<field label>", "value": "..."}`, `{"select": "<label>", "value": "<option>"}`, `{"check": "<label>"}`, `{"press": "Enter"}`, and `{"expect": "<text that confirms the step>"}`. End each task with an `expect` for its confirmation. Use sample data only; never real personal data, and never tasks that pay, delete, or send email. Sign-in and password reset are Power Pages platform pages, not part of the site's code, so they are not tasks here.

**Done when** `PROJECT_ROOT`, `SITE_URL`, the route list, the brief, any `exclude` selectors, and any roles and tasks are set.

## 2. Collect

```bash
node "${PLUGIN_ROOT}/skills/design-eval/scripts/collect.js" --input - <<'REQUEST'
{"url": "<SITE_URL>", "project": "<PROJECT_ROOT>", "exclude": [".preview-bar"],
 "roles": [{"name": "Customer", "about": "A signed-in customer following their own cases", "setup": [{"select": "Preview persona", "value": "Customer"}], "routes": ["/", "/cases", "/cases/new"]}],
 "flows": [{"name": "Submit a case", "role": "Customer", "start": "/cases", "steps": [{"click": "Submit a case"}, {"fill": "Subject", "value": "Printer offline"}, {"click": "Submit"}, {"expect": "Case submitted"}]}]}
REQUEST
```

Write each value as a JSON string (escape `"` and `\`); leave `exclude` out when step 1 found nothing to exclude. Without `roles`, send `"routes"` instead (the pages to evaluate as the default user); leave `flows` out when there are no tasks. The script captures every route at 1440px and 390px wide, measures each page, runs the axe-core accessibility audit, and writes `evidence.json` and screenshots into a new run folder, `<PROJECT_ROOT>/docs/design-eval/<timestamp>/`. It also maps the site's navigation for each user (every page reachable from the home page) and walks each task with a screenshot after every step. It prints `runDir`, the tasks that did not finish (`tasks`), the navigation map size per user, each route's load status, any coverage gaps, and, with `exclude`, how many elements each selector hid. A selector that hid nothing on any page, or is listed in `excludeWarnings`, is wrong: fix it and collect again.

A page that could not be opened as its user ("the site stayed on ...") is not one that user can open: take it out of that user's `routes`. A task whose `setupError` says the user switch failed, or whose first step fails because a label is wrong, is a mistake in the request: fix the step and collect again. A task that stops later is a finding.

If no route loaded, the dev server is not serving the site: fix that and collect again. Routes that failed to load are reported in step 5 and make the verdict **Incomplete**.

Then list the measured candidates for the judge:

```bash
node "${PLUGIN_ROOT}/skills/design-eval/scripts/grade.js" --input - <<'REQUEST'
{"action": "candidates", "dir": "<runDir>"}
REQUEST
```

On a re-run, the script also writes `recheck.json`: the checklist items that failed in the previous run, which the judge must re-check rather than judge afresh.

**Done when** `runDir/evidence.json` and `runDir/candidates.json` exist.

## 3. Judge

Spawn the **design-judge** agent with the `Agent` tool. Do not open the screenshots yourself. Pass a prompt like:

> Judge the design evaluation run at `<runDir>`. Brief: `<purpose>`; audience: `<audience>`; primary action: `<primary action>`. Users: `<each role's name and about, when roles were given>`. Answer the task items for every task in `evidence.json` `flows`. Write `<runDir>/judgments.json` as your instructions describe.

If the `Agent` tool is unavailable in this host, follow `${PLUGIN_ROOT}/agents/design-judge.md` yourself, judging only from the screenshots and the checklist, and say in step 5 that the judgment ran in this session.

**Done when** `<runDir>/judgments.json` exists.

## 4. Grade and report

```bash
node "${PLUGIN_ROOT}/skills/design-eval/scripts/grade.js" --input - <<'REQUEST'
{"action": "grade", "dir": "<runDir>", "usage": {"model": "<model>", "totalTokens": 45200, "durationMs": 90000}}
REQUEST
```

`usage` records what the judge cost and how long it worked. Include it only with values the host reported for the `design-judge` agent (for example an Agent result footer such as `45.2k tokens · 1m 30s`, or a credit or premium-request count). The judge's `durationMs` is what lets the report show the review time; without it, no time is shown: `model`, `inputTokens`, `outputTokens`, `totalTokens`, `calls`, `durationMs`, `credits` with `creditUnit`. Leave out any value that was not reported, and leave `usage` out entirely when nothing was; never estimate. The scripts measure the time of each step themselves.

The script validates the judgments, computes the scores, gates and verdict, adds `file:line` source hints, writes `<runDir>/report.html` and `grade.json`, and opens the report in the default browser.

- When it exits 1 listing missing or invalid judgments, send the list back to the `design-judge` agent (or fix `judgments.json` the same way when judging in this session) and grade again.
- When `opened` is false, give the user the report path to open.

**Done when** the script prints a verdict.

## 5. Present

From the grade output, write a short summary:

1. **Verdict** (Not ready, Incomplete, or Ready) with one line on why, naming the major issues behind it. Issues are only **major** or **minor**; any major issue makes the site Not ready.
2. **Scores** - one line per category: `Category - score / 5 - majors and minors`. When `previous` is present, show each score as `before -> after`, then the issues in `resolvedSinceLast` (fixed) and `newSinceLast` (new, including any a fix introduced).
3. **Top issues** - the `topIssues` from the output (at most four major issues, most important first). For each:
   - **Issue** - its title, page and viewport.
   - **Why** - what a visitor experiences, in one plain sentence: start from its `impact` and make it specific with its evidence. Avoid technical terms such as landmarks, CLS, or axe rule names; say what a visitor sees or cannot do.
   - **Fix** - the first fix step made specific to this site, and the source file and line from `source`.
4. One line with the number of further major and minor issues, coverage gaps or routes not evaluated, and the report path.
5. **Accessibility (WCAG 2.2 AA)** - from `accessibility`, separate from the design verdict: the result (Fails, Incomplete, or Passes automated checks) and its `summary`; for a failure, each item in `failing` as one line with its success criteria, what goes wrong for people in plain words, and the pages. Then one sentence that automated checks cannot prove conformance and that the report lists the criteria needing a manual review.
6. **AI summaries** - only when `platformFit.result` is not `not-requested`: one line with `platformFit.summary`, and the preview `notes` once. Its findings (PF-...) are already among the issues: a requested AI summary that is missing or not working is a minor usability issue; an outside AI service called from the browser, or "AI summary" text that no AI produces, is a major trust issue.
7. Only when `runInfo.reviewTime` or `runInfo.judgeUsage` is present: one line with the review's working time and the judge's credits or tokens (for example `The review took 4m 10s and used 1 premium request`). Leave out whatever is missing; never estimate a time or cost, and never report a time that includes waiting.

When the verdict is **Ready** and there are no top issues, say so, mention the minor issues in the report, and finish with the summary in step 7's last bullet.

## 6. Fix

<!-- gate: design-eval:6.fix-select | category=plan | cancel-leaves=nothing -->

> 🚦 **Gate (plan · design-eval:6.fix-select):** Choose which reported issues to fix. Fires once per evaluation round, after the summary.
>
> **Trigger:** Step 5 has shown at least one top issue, or the accessibility result is Fails.
> **Why we ask:** Fixing edits the site's theme and components; the user decides which design changes to make.
> **Cancel leaves:** Nothing - the report and run folder stay in `docs/design-eval/`; no site files change.

Use `AskUserQuestion` with `multiSelect: true`, question *"Which issues should I fix?"*, one option per top issue (label: its short title; description: the one-line fix), plus **None for now**. When the accessibility result is **Fails**, add one option **Accessibility failures (WCAG 2.2 AA)** that covers every critical and serious accessibility finding, and drop the lowest-ranked top issue so there are still at most four options besides **None for now**.

For each selected issue, in rank order:

1. Read the source hints and the issue's fix steps in `<runDir>/grade.json`.
2. Make the change at the source of the problem: a design token or the theme file first, then the shared component, and only then a single page. Follow `${PLUGIN_ROOT}/references/design-aesthetics.md` and keep WCAG 2.2 AA. For accessibility failures, use each finding's `where` and `helpUrl` from `grade.json` (`accessibility.findings`), and fix the shared component or style rather than one instance. For AI-summary issues (PF-...), a missing slot is fixed by adding the `POWERPAGES:AI-SLOT` marker to the planned page; a requested summary that is not integrated, or is integrated incorrectly, is fixed by running `/add-ai-webapi` rather than by hand; an outside AI call or a made-up "AI summary" is removed and replaced through `/add-ai-webapi`.
3. Check the dev server still serves the affected routes without errors.

When the project is a git repository, commit the fixes with a message naming the fixed issues. When `PROJECT_ROOT/.powerpages-site` exists, note that the site must be redeployed (`/deploy-site`) for the fixes to reach Power Pages.

If the user picked **None for now**, go to the final summary in step 7.

## 7. Re-evaluate

<!-- gate: design-eval:7.rerun | category=plan | cancel-leaves=applied-design-fixes -->

> 🚦 **Gate (plan · design-eval:7.rerun):** Offer another evaluation round after fixes. Fires once per round in which fixes were applied.
>
> **Trigger:** Step 6 applied at least one fix.
> **Why we ask:** A new round takes a few minutes and re-captures every route; the user may prefer to review the fixes first.
> **Cancel leaves:** The applied (and committed, when git is used) fixes stay in the site; no new evaluation run is created.

Use `AskUserQuestion`: *"I've fixed the selected issues. Run the design evaluation again to confirm them?"* with **Run again (Recommended)** and **Not now**.

- **Run again** - return to step 2 with the same routes, then steps 3-5; step 5 shows the before and after scores from `previous`.
- **Not now** - finish with a summary: the latest verdict and scores, the issues fixed this session, the issues still open, and the report path.

---

## Important Notes

- **Report location.** Every run keeps its own folder under `docs/design-eval/`, so earlier reports remain for comparison. Suggest adding `docs/design-eval/` to `.gitignore` when the user does not want reports committed.
- **What is not evaluated.** Pages that need sign-in, data that only loads from a live Power Pages environment, and routes beyond the ten-route limit. Say so rather than guessing.
- **Consistency.** Scores come only from the grade script. Repeat runs on an unchanged site can differ only where the judge's checklist answers differ, which the PASS and FAIL examples keep narrow.
