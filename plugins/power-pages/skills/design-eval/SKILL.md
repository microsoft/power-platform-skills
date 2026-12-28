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

**Runs to the end without stopping.** Steps 2 to 4 are two commands from this plugin (`collect.js`, then `grade.js`, plus the telemetry command around them) and the judges, who only read files and write their answers into the run folder. Before step 2, tell the user once: *"The evaluation runs two commands from the Power Pages plugin (collect, then grade) and writes only into `docs/design-eval/`. If you are asked to approve them, choose to allow them for this session so the evaluation can finish on its own."* Do not stop for confirmation between steps 2 and 5, and run no other commands in those steps. Do not probe the dev server with `curl` or similar, and do not open the site with a browser tool (such as Playwright `browser_navigate`) at any step: `collect.js` opens every page and reports when no route loads, and step 1 reads the routes, labels, users, and tasks from the source and the requirements.

## Completion telemetry

Each evaluation round records one completion event with the verdict, the three category scores, and the number of major and minor issues per category. It never carries site data: the script reads the numbers from `grade.json` itself, and a closed schema rejects any other value.

At the start of step 1, and again at the start of each re-evaluation round (step 7), run:

```bash
node "${PLUGIN_ROOT}/scripts/emit-design-eval-telemetry.js" --action start --entryPoint <ENTRY_POINT>
```

`<ENTRY_POINT>` is `create_site` when `/create-site` started this evaluation, otherwise `direct`. Keep the printed `evalRunId` as `<EVAL_RUN_ID>` for this round. When it prints `"status":"disabled"`, fails, or returns no `evalRunId`, continue without completion telemetry; never invent an id.

After step 4 prints a verdict, complete the round:

```bash
node "${PLUGIN_ROOT}/scripts/emit-design-eval-telemetry.js" --action complete --runId "<EVAL_RUN_ID>" --outcome success --runDir "<runDir>"
```

When the round stops before a verdict, complete it once with the stage where it stopped, one of `site_resolution`, `collection`, `judging`, `grading`, or `unknown_controlled_failure`:

```bash
node "${PLUGIN_ROOT}/scripts/emit-design-eval-telemetry.js" --action complete --runId "<EVAL_RUN_ID>" --outcome failure --failureStage <stage>
```

Pass nothing else: no error message, URL, route, path, or issue text. Telemetry never blocks or changes the evaluation; a failed telemetry command is not retried.

---

## 1. Resolve the site

1. **Project.** Use the path in `$ARGUMENTS`, otherwise the current directory, as `PROJECT_ROOT`; it must contain `powerpages.config.json`. Search one level down with `Glob` when it is not at the top. This skill evaluates code sites (React, Vue, Angular, Astro); for a non-SPA (classic) site, say that `/design-eval` supports code sites and suggest `/exceptional-web-design` instead, then stop.
2. **Dev server.** Use a URL in `$ARGUMENTS`, or one already running from this session (for example the dev server `create-site` started). Otherwise check the usual local URLs (`http://localhost:5173`, `:4200`, `:4321`) with `curl -s -o /dev/null -w "%{http_code}"`. When none responds, start `npm run dev` in `PROJECT_ROOT` in the background, read its local URL from the output, and wait until it responds.

   <!-- not-a-gate: data-gathering - asks for the dev server URL only when none can be found or started; nothing has been evaluated or changed yet -->

   If no server can be found or started, use `AskUserQuestion` to ask for the URL where the site runs.
3. **Routes.** Take every static route from the router (`${PLUGIN_ROOT}/references/framework-conventions.md`, Route Discovery). For each route with a parameter, a detail page such as `/cases/:id` or `/programs/:slug`, evaluate **one real example** per user who can open it: a record the list page shows by default (for example `/cases/CS-1042`), not a record found only in the sample data. One record per detail route is enough, whatever its status; `collect.js` rejects a second record of the same route. Detail pages are where people do their work, and they break on phones most often (wide tables, actions pushed below long content), so never leave them out. Skip wildcard and catch-all routes. Evaluate at most 10 per user; when there are more, keep the home page, the pages that serve the primary action, one detail page of each kind, and one of each distinct page type, and list the rest as not evaluated.
4. **Brief.** When `PROJECT_ROOT/docs/create-site-plan.html` exists, read the site's purpose, audience and primary action from it; it can be too large to read at once, so search it for those sections rather than reading it whole. Otherwise infer them in one or two lines from the home page. The brief helps the judge with first-impression and proof items.
5. **Elements that are not part of the site.** Generated sites often render a local preview toolbar only on the dev server: a persona or role switcher, a "local preview" or "fictional data" banner, a data-mode selector, or a reset button. Search `src` for them (`Glob` and `Grep` for words such as `preview`, `persona`, `mock`, `import.meta.env.DEV`) and note a CSS selector for each outer element, for example `.preview-bar`. Pass them as `exclude` in step 2 so they are hidden before anything is measured or captured; otherwise they distort the layout, the mobile first screen, and the accessibility results. Exclude only development tooling, never product content, and at most 10 selectors.

6. **Users.** When the site serves different kinds of users (for example visitors, customers, and staff), evaluate up to 4 of them. Find the users in the site plan or requirements, and how the dev server switches between them, usually a preview user selector or persona switcher (step 5 hides it from the screenshots, but setup steps can still use it). For each user write a `role`: a short `name`, an `about` line for the judge, `setup` steps that switch to that user after every page load (for example `[{"select": "Preview persona", "value": "Jules Rivera · coordinator"}]`; the label is the control's visible or accessible label); setup only switches the user: when the switcher jumps to the home page, the collector goes back to each page itself without a reload, so the user stays switched, and the `routes` that user uses (pages the user can open, not pages that turn them away). At most 20 pages across all users. Leave `roles` out when the site has one kind of user or no way to switch.
7. **Tasks.** Choose 2 to 6 tasks by these rules, in order, so the journeys that matter are always walked:
   - **Source.** Take the journeys from the requirements (`docs/business-requirements.md`: the personas and journeys section, and the journeys its verification section says to check) or the site plan. Do not invent journeys the requirements do not describe.
   - **Each user's main journey, from its start.** For each user with a task in the requirements, include the journey that creates, submits, or decides that user's main record (for example start an application and submit it; submit a case; record a review decision), walked from the page where it starts to its confirmation. Never replace it with a lighter variant: resuming an existing draft, opening a record, or reading a list is not the same journey.
   - **Every multi-step form or wizard, all the way.** A form split into steps (a step indicator, "Save and continue", or a separate documents or review step) is walked through every step to its final submit.
   - **Then the rest.** Fill any remaining slots with the site's primary action for visitors (for example finding a program or an article), preferring tasks that create or submit over tasks that only view.

   For each, write `name`, `role` (when `roles` are given), `start` path, and `steps` that a person would take, using the labels shown in the source: `{"click": "<link or button text>"}`, `{"fill": "<field label>", "value": "..."}`, `{"select": "<label>", "value": "<option>"}`, `{"check": "<label>"}`, `{"press": "Enter"}`, and `{"expect": "<text that confirms the step>"}`. End each task with an `expect` for its confirmation. Use sample data only; never real personal data, and never tasks that pay, delete, or send email. Sign-in and password reset are Power Pages platform pages, not part of the site's code, so they are not tasks here.

**Reuse the scope on later runs.** `collect.js` saves the users, pages, tasks, and exclusions it ran with to `PROJECT_ROOT/docs/design-eval/scope.json`. When that file exists, start from it instead of choosing again, so re-runs walk the same journeys and before-and-after comparisons are fair: keep each user, page, and task that still exists in the site, drop the ones that no longer do, and add new ones only by the rules above. Choose afresh only when the user asks to.

**Done when** `PROJECT_ROOT`, `SITE_URL`, the route list, the brief, any `exclude` selectors, and any roles and tasks are set.

## 2. Collect

```bash
node "${PLUGIN_ROOT}/skills/design-eval/scripts/collect.js" --input - <<'REQUEST'
{"url": "<SITE_URL>", "project": "<PROJECT_ROOT>", "exclude": [".preview-bar"],
 "roles": [{"name": "Customer", "about": "A signed-in customer following their own cases", "setup": [{"select": "Preview persona", "value": "Customer"}], "routes": ["/", "/cases", "/cases/new"]}],
 "flows": [{"name": "Submit a case", "role": "Customer", "start": "/cases", "steps": [{"click": "Submit a case"}, {"fill": "Subject", "value": "Printer offline"}, {"click": "Submit"}, {"expect": "Case submitted"}]}]}
REQUEST
```

When the run has tasks, start the script in the background so the task judge can begin before collection ends (step 3); otherwise run it in the foreground. Write each value as a JSON string (escape `"` and `\`); leave `exclude` out when step 1 found nothing to exclude. Without `roles`, send `"routes"` instead (the pages to evaluate as the default user); leave `flows` out when there are no tasks. The script captures every route at 1440px and 390px wide, measures each page, runs the axe-core accessibility audit, and writes `evidence.json` and screenshots into a new run folder, `<PROJECT_ROOT>/docs/design-eval/<timestamp>/`. It also maps the site's navigation for each user (every page reachable from the home page) and walks each task with a screenshot after every step, alongside the page captures (pages are loaded with writes blocked; only tasks on a local dev server may submit to the site); the tasks are saved to `tasks.json` as soon as they finish, before the pages are done. It prints `runDir`, the tasks that did not finish (`tasks`), the navigation map size per user, each route's load status, any coverage gaps, and, with `exclude`, how many elements each selector hid. A selector that hid nothing on any page, or is listed in `excludeWarnings`, is wrong: fix it and collect again.

A page that could not be opened as its user ("the site stayed on ...") is not one that user can open: take it out of that user's `routes`. A task whose `setupError` says the user switch failed, or whose first step fails because a label is wrong, is a mistake in the request: fix the step and collect again. A task that stops later is a finding.

If no route loaded, the dev server is not serving the site: fix that and collect again. Routes that failed to load are reported in step 5 and make the verdict **Incomplete**.

The script also writes the judges' inputs, so no separate step is needed: `candidates-tasks.json` (the measured task problems) and `task-plan.json` (the task judges' batches) as soon as the tasks are walked, and, when collection ends, `candidates.json` (the measured page problems) and `judge-plan.json`: the page judges' batches, pages that repeat another user's page apart from the menu (the judge answers only the menu- and user-dependent items there), and answers the measurements already settle as n/a. Its output lists them under `candidates`: the measured problems, the page judges, the shared pages, and how many answers were pre-filled.

On a re-run, it also writes `recheck.json`: the checklist items that failed in the previous run, which the judge must re-check rather than judge afresh.

**Done when** `runDir/evidence.json` and `runDir/candidates.json` exist.

## 3. Judge

**design-judge** agents work at the same time: task judges and page judges. Spawn them with the `Agent` tool and do not open the screenshots yourself. Each judge gets about 32 screenshots at most, because a host keeps only so many images in one request (GitHub Copilot CLI keeps the newest 50) and a judge given more cannot see them all; a larger run is split into **batches**, one judge each. A run that fits in one batch has one task judge and one page judge.

1. **Task judges** (only when the run has tasks). As soon as `<runDir>/task-plan.json` exists (check with `Glob` or `Read`, not a shell command), read its `batches` and start one judge per batch, while collection continues; `<file>` is the batch's `file`. For a batch with a number, add ` Batch <n>: judge only that batch in task-plan.json.` after the first sentence:

   > Judge part `tasks` of the design evaluation run at `<runDir>`. Brief: `<purpose>`; audience: `<audience>`; primary action: `<primary action>`. Users: `<each role's name and about>`. Answer the task items for every task in `tasks.json`. Your checklist is `${PLUGIN_ROOT}/references/design-judge-tasks.md`. Write `<runDir>/<file>` as your instructions describe.

2. **Page judges.** When collection has finished, read `batches` in `<runDir>/judge-plan.json` (also printed as `candidates.pageJudges`) and start one judge per batch; `<file>` is the batch's `file`. For a batch with a number, add ` Batch <n>: judge only that batch in judge-plan.json.` after the first sentence:

   > Judge part `pages` of the design evaluation run at `<runDir>`. Brief: `<purpose>`; audience: `<audience>`; primary action: `<primary action>`. Users: `<each role's name and about, when roles were given>`. Your checklist is `${PLUGIN_ROOT}/references/design-judge-pages.md`. Write `<runDir>/<file>` as your instructions describe.

When the host cannot run an agent while collection runs in the background, wait for collection, then start both judges together. Without tasks, start only the page judge. If the `Agent` tool is unavailable in this host, follow `${PLUGIN_ROOT}/agents/design-judge.md` yourself with no part (both checklists, into `judgments.json`), judging only from the screenshots and the checklist, and say in step 5 that the judgment ran in this session.

The brief is the same for both judges; write it once, from the requirements. Give the checklist path with `${PLUGIN_ROOT}` already replaced by this plugin's folder: some hosts do not replace it inside agent instructions.

**Done when** every batch's `file` in `judge-plan.json` and `task-plan.json` exists (with one batch each: `judgments.json` and, when the run has tasks, `judgments-tasks.json`).

## 4. Grade and report

```bash
node "${PLUGIN_ROOT}/skills/design-eval/scripts/grade.js" --input - <<'REQUEST'
{"action": "grade", "dir": "<runDir>", "usage": {"model": "<model>", "totalTokens": 45200, "durationMs": 90000}}
REQUEST
```

`usage` records what the judges cost and how long they worked: add up all judges' tokens and credits, and give the longest judge's `durationMs`, since they run at the same time. Include it only with values the host reported for the `design-judge` agents (for example an Agent result footer such as `45.2k tokens · 1m 30s`, or a credit or premium-request count). The judge's `durationMs` is what lets the report show the review time; without it, no time is shown: `model`, `inputTokens`, `outputTokens`, `totalTokens`, `calls`, `durationMs`, `credits` with `creditUnit`. Leave out any value that was not reported, and leave `usage` out entirely when nothing was; never estimate. The scripts measure the time of each step themselves.

The script validates the judgments, computes the scores, gates and verdict, adds `file:line` source hints, writes `<runDir>/report.html` and `grade.json`, and opens the report in the default browser.

- When it exits 1 listing missing or invalid judgments, send each problem back to the judge that answers it: each problem ends with that judge's file in brackets when the run has batches; otherwise task items and FLOW- decisions go to the task judge (`judgments-tasks.json`) and the rest to the page judge. (When judging in this session, fix the files the same way.) Then grade again.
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

When the verdict is **Ready**, there are no top issues, and the accessibility result is not **Fails**, say so, mention the minor issues in the report, and finish with the summary in step 7's last bullet. When the accessibility result is **Fails**, go on to step 6 even with a Ready verdict, so the accessibility fix is offered.

## 6. Fix

<!-- gate: design-eval:6.fix-select | category=plan | cancel-leaves=nothing -->

> 🚦 **Gate (plan · design-eval:6.fix-select):** Choose which reported issues to fix. Fires once per evaluation round, after the summary.
>
> **Trigger:** Step 5 has shown at least one top issue, or the accessibility result is Fails.
> **Why we ask:** Fixing edits the site's theme and components; the user decides which design changes to make.
> **Cancel leaves:** Nothing - the report and run folder stay in `docs/design-eval/`; no site files change.

Use `AskUserQuestion` with `multiSelect: true`, question *"Which issues should I fix?"*, one option per top issue (label: its short title; description: the one-line fix), plus **None for now**. When the accessibility result is **Fails**, add one option **Accessibility failures (WCAG 2.2 AA)** that covers every must-fix accessibility finding, and drop the lowest-ranked top issue so there are still at most four options besides **None for now**.

For each selected issue, in rank order:

1. Read the source hints and the issue's fix steps in `<runDir>/grade.json`.
2. Make the change at the source of the problem: a design token or the theme file first, then the shared component, and only then a single page. Follow `${PLUGIN_ROOT}/references/design-aesthetics.md` and keep WCAG 2.2 AA. For accessibility failures, use each must-fix finding's `instances` and `helpUrl` from `grade.json` (`accessibility.findings` with `group` `must-fix`), and fix the shared component or style rather than one instance. For AI-summary issues (PF-...), a missing slot is fixed by adding the `POWERPAGES:AI-SLOT` marker to the planned page; a requested summary that is not integrated, or is integrated incorrectly, is fixed by running `/add-ai-webapi` rather than by hand; an outside AI call or a made-up "AI summary" is removed and replaced through `/add-ai-webapi`.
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

- **Run again** - start a new telemetry round (see Completion telemetry), return to step 2 with the same routes, then steps 3-5; step 5 shows the before and after scores from `previous`.
- **Not now** - finish with a summary: the latest verdict and scores, the issues fixed this session, the issues still open, and the report path.

---

## Important Notes

- **Report location.** Every run keeps its own folder under `docs/design-eval/`, so earlier reports remain for comparison. Suggest adding `docs/design-eval/` to `.gitignore` when the user does not want reports committed.
- **What is not evaluated.** Pages that need sign-in, data that only loads from a live Power Pages environment, and routes beyond the ten-route limit. Say so rather than guessing.
- **Consistency.** Scores come only from the grade script. Repeat runs on an unchanged site can differ only where the judge's checklist answers differ, which the PASS and FAIL examples keep narrow.
