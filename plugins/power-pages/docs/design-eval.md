# design-eval — design evaluation for code sites

`/design-eval` grades the design of a Power Pages code site (React, Vue, Angular, or Astro), writes an HTML report,
shows the most important problems, fixes the ones the user picks, and offers to evaluate again.
The skill is [`../skills/design-eval/SKILL.md`](../skills/design-eval/SKILL.md); the judge is
[`../agents/design-judge.md`](../agents/design-judge.md); the checklist is
[`../references/design-rubric-catalog.json`](../references/design-rubric-catalog.json), readable as
[`../references/design-rubric-checks.md`](../references/design-rubric-checks.md) (each judge reads only its part:
[`design-judge-pages.md`](../references/design-judge-pages.md) or [`design-judge-tasks.md`](../references/design-judge-tasks.md)), with the method in
[`../references/design-rubric.md`](../references/design-rubric.md).

This file records shipped behaviour only.

## When it runs

| Entry point | How |
|---|---|
| After `create-site` | Right after the site is built and the accessibility audit passes (Phase 6.5), before the user's review and the deploy question, `create-site` asks *"Your site is built. Do you want to check the quality of its design?"* (gate `create-site:6.design-eval`). On yes, it invokes `/design-eval` with the project and dev server URL; the evaluation opens the report, summarizes it, and offers to fix the top issues. `create-site` then re-audits any changed routes and shows the verdict in its review summary. |
| Any time | The user asks for a design evaluation, design validation, design or UI quality check, or design audit, or types `/design-eval`. |

`/design-eval` evaluates code sites only. For a non-SPA (classic) site it points to `/exceptional-web-design`.

## Inputs and outputs

**Inputs**

- The project folder (it must contain `powerpages.config.json`).
- A running dev server. The skill reuses one already running, otherwise starts `npm run dev`, and asks only if neither works.
- The static routes from the site's router, plus one real example of each detail page (a route with a parameter), up to 10 per user.
- A short brief (purpose, audience, primary action), read from `docs/create-site-plan.html` when `create-site` produced one, otherwise inferred from the home page.
- Optional `exclude` selectors for development tooling that is not part of the site, such as a local preview or persona toolbar. They are hidden before the first paint, so they affect neither screenshots, measurements, nor layout shift.

**Outputs**

- A run folder, `<project>/docs/design-eval/<timestamp>/`, kept per run so earlier reports remain for comparison:

  | File | Contents |
  |---|---|
  | `report.html` | The report, opened in the default browser. It uses the same layout as the `audit-permissions` report (shared styles in `scripts/lib/design-grade/report-shell.js`): tabs for Overview (summary, major and minor counts, verdict with a one-line reason, category scores, the major issues to fix first, the accessibility result, and how long the review took and what it cost, when known), Issues (filterable, expandable cards, including AI-summary findings), Accessibility, and Checks passed |
  | `grade.json` | Verdict, gates, scores, ranked issues with evidence, fix steps, and source hints |
  | `evidence.json` | What the browser measured, with URLs redacted |
  | `candidates.json` | Measured problems handed to the judge |
  | `judgments.json` | The judge's answers |
  | `recheck.json` | On a re-run: items that failed last time and must be re-checked |
  | `shots/*.jpg` | First-screen and full-page screenshots at each width |

  `grade.json` records **time and cost**, and the last line of the report's Overview shows them only when they are known: how long collection, judging, and grading
  took, the total, and the judge's model, tokens, and credits when the host reports them (passed as `usage` to the
  grade step; never estimated). Collection and grading run locally and use no model tokens. The report shows a review
  time only when the judge's working time is known (reported by the host, or measured in the eval runtime); a time
  inferred from file timestamps can include waiting, so it is kept in `grade.json` but never shown. In the eval
  runtime, judge time is measured around the judge call and tokens come from the judge's usage events.

- In chat: the verdict, the three category scores, up to four major issues (critical gates first) with what a visitor experiences, in plain words, the fix, and the source file and line, then the before-and-after comparison on a re-run.
- Source changes, only for the issues the user selects, committed when the project uses git.

## Flow

```mermaid
flowchart TD
  A[Resolve project, dev server, routes, brief] --> B[collect.js: capture and measure every route]
  B --> C[grade.js candidates: measured problems]
  C --> D[design-judge agent: confirm or dismiss candidates, answer the checklist]
  D --> E[grade.js grade: validate, score, report, open in browser]
  E -->|judgments incomplete| D
  E --> F[Show verdict, scores, top 4 major issues]
  F --> G{Which issues to fix?}
  G -->|none| Z[Summary]
  G -->|selected| H[Fix at the source, commit]
  H --> I{Run again?}
  I -->|yes| B
  I -->|no| Z
```

1. **Resolve the site** - project, dev server, routes, and brief.
2. **Collect** - [`collect.js`](../skills/design-eval/scripts/collect.js) opens every route at 1440x900 and 390x844 and, for each page:
   takes a first-screen screenshot; scrolls through so lazy content loads; freezes animations; measures type, color,
   spacing, images, overflow, overlaps, links, and fonts; takes a full-page screenshot; and runs the `/audit-accessibility`
   checks (see Accessibility). On desktop it also checks keyboard focus visibility, hover feedback, and layout shift. A second pass with
   reduced motion requested checks which animations ignore it.
3. **List candidates** - [`grade.js`](../skills/design-eval/scripts/grade.js) `candidates` turns the measurements into
   candidate issues using the catalog's fixed thresholds.
4. **Judge** - the skill spawns the `design-judge` agent with the run folder and the brief. In a fresh context, with
   only read and write tools, it views every screenshot, confirms or dismisses each candidate, answers every checklist
   item for every page, and writes `judgments.json`. If the host has no agent support, the skill judges in-session
   with the same instructions and says so.
5. **Grade and report** - `grade.js` `grade` rejects incomplete answers (listing exactly what is missing, which goes back
   to the judge), computes scores, gates, and the verdict, adds `file:line` source hints, writes `report.html`, and
   opens it.
6. **Present** - verdict, scores, and the top four major issues.
7. **Fix** - the user picks issues (gate `design-eval:6.fix-select`); the skill fixes each at the source of the problem
   (design tokens and the theme file first, then shared components, then single pages).
8. **Re-evaluate** - the user chooses whether to run again (gate `design-eval:7.rerun`). A new run shows scores before and
   after, the issues resolved, and any new issues, including ones a fix introduced.

## The rubric

### Categories and sub-dimensions

Three scored categories cover the ten design areas the plugin's critique rubric already used:

| Category | The visitor's question | Sub-dimensions (checklist items) |
|---|---|---|
| **Message & Persuasion** | Do I understand it, believe it, and want to act? | First impression & clarity (3) · Attention & hierarchy (3) · Narrative & page flow (2) · Copy & value communication (6) · Trust & proof (3) |
| **Usability & Accessibility** | Can I use it easily, on my device, whatever my abilities? | Cognitive fluency & usability (20) · Responsive & accessible design (24) · Interaction & motion craft (5) |
| **Visual Craft & Brand** | Does it look deliberate, polished, and like *this* organization? | Brand & visual coherence (18) · Detail & memorable finish (13) |

The catalog (v2.9.0) has **97 items**: 63 **measured** items with fixed thresholds, 33 **judgment** items
(`J-01`…`J-33`; J-30 to J-32 are answered once per task), each with a trigger, a PASS example, and a FAIL example, and 1 **derived** item (`DS-01`) that the
grader counts from other findings. Every item also has an `impact` line: what a visitor experiences, in plain words.
The report and the chat summary lead with it, so people who are not designers or accessibility specialists can judge
the issue.

Form pages are judged on their own terms: the first-screen call-to-action items (J-02, J-15) apply to landing, home,
and marketing pages, while J-25 checks that a form's submit button is the single primary action, placed directly after
the fields it submits. A submit button below the first screen is not a failure. J-25 also covers forms inside workspace
and dashboard pages, and fails when two or more buttons on the same screen get the primary, filled treatment.

Mobile layout is split by severity so a borderline call cannot flip the verdict: J-06 (major, gate G5) fails only on
concrete breakage, meaning content cut off, overlapping or unreadable, the headline pushed off the first mobile screen, or
a navigation that cannot be used. J-26 (no gate) covers layouts that are readable but cramped or out of order,
such as stat cards whose labels wrap one word per line, or table values that break across lines. It is minor on one
page and major when it fails on 2 or more different pages, so one borderline call still cannot flip the verdict.

### Rubric changes by version

Each change below came from checking the grader's findings on generated sites against design review, or from
evaluating, fixing, and re-evaluating a site.

#### v2.4.0

| Problem | Change |
|---|---|
| 14px body text is fine; 12px is the minimum for small text | TYP-03 now flags desktop body text below **14px** (was 16px). RES-05 is **minor** for mobile paragraphs of 12-14px and **major** below 12px. |
| Color, spacing, and type-size inconsistency matters more than single minor issues suggest | **DS-01 "No consistent design system"** (major, derived): counted when 3 or more of TYP-06, TYP-08, CLR-01, CLR-02, LAY-01, LAY-02, LAY-03, J-04, J-05, J-10 are found; a judgment item counts only when it fails on at least 2 different pages, because one off-style component is J-05 on its own. The individual items stay minor. |
| Too much text: eyebrow labels, badges, repeated notices and descriptions | **J-27 "Content overload"** (major). |
| Pages are monotonous; all information looks the same | **J-28 "Visually monotonous pages"** (minor). |
| Mobile navigation should collapse into a menu | **J-29 "Mobile navigation is not compact"** (minor). |
| Form controls must follow the design language | J-05 now covers inputs, selects, and dropdowns left in default browser styling. |
| Some issues were too technical to judge (landmarks, layout shift) | Every item has a plain `impact` line; PRF-01's evidence says that content moves while the page loads. |
| The preview toolbar distorted the evaluation and the review | `exclude` selectors hide development tooling before anything is measured. |

#### v2.6.0 and v2.7.0

| Problem | Change |
|---|---|
| A task that finishes can still be broken: a wizard that leaves its steps, a job split across paths | **J-32 "Task flow is broken or split up"** (major), judged per task. |
| Two primary-styled buttons on a workspace page | J-25 also covers forms in workspace and dashboard pages, and two or more primary buttons on one screen. |
| A menu item that disappears on other pages | The navigation map records menu links to sections of a page; NAV-04 compares the home page too. |
| "No consistent design system" fired on one off-style component | DS-01 counts a judgment item only when it fails on 2 or more pages. |
| Spacing and font-size sprawl should be major | TYP-08 and LAY-01 count as **major** when found on at least 60% of the evaluated pages (and at least 3); DS-01 is then not added on top, so the same cause is not counted twice. |
| Round off font sizes; stay away from half-pixel sizes | **TYP-10 "Font sizes that are not whole pixels"** (minor): two or more in-between sizes of 16px or less. |
| Add meaningful, subtle micro-interactions | **INT-05 "Controls change state abruptly"** (minor): most buttons that change on hover do so with no transition. AES-04 still covers a site with no motion at all. |
| Do a copy audit; task pages should not read like a story | **J-33 "Copy in the wrong voice, or internal wording shown"** (minor), and J-11's fix suggests a full copy audit. |

#### v2.8.0

| Problem | Change |
|---|---|
| Fixing text sizes made a menu spill onto a second row on phones and short labels break across lines ("SUPPORT / CENTER"), and the re-run did not flag it | **RES-07 "Navigation or short labels break onto extra lines"** (major, measured, at either width): a menu whose items sit side by side spills onto another row, or a link, button, tab, or uppercase label of 2 to 4 words wraps. Vertical menus, footer menus, breadcrumbs, deliberate line breaks, and logos laid out as separate lines are not counted. J-29 is counted once under it on the same page. |
| The Grants application wizard was walked to the end but J-32 passed: its documents step opens on a page without the step indicator, and "Return to application" reopens step 1 | J-32 names both cases as failures: a step on a page without the wizard's step indicator (even with a link back), and landing on an earlier step's screen after finishing a step. |
| One evaluation opened the site in its own browser tool, which asked for a permission | The skill no longer opens the site with a browser tool at any step; `collect.js` opens every page. |
| A cut-off order table and a hidden "Start an application" button, both on mobile detail pages, stopped being reported once evaluations chose routes per user, because routes with parameters were skipped | Each detail page (a route with a parameter) is evaluated through one real example per user, a record the list shows by default, such as `/purchase-orders/PO-2026-1042`; the page limit rose from 16 to 20. `collect.js` rejects a second record of the same route (a path segment with a digit is a record id, unless it is a lowercase word with a short number such as `step-2`, so numbered wizard pages stay separate), so a run cannot grow by repeating one page type. NAV-01 does not report a record's page (its path holds an id or ends in a hyphenated slug) when any user's navigation map reached another record of the same route, since the crawl follows links and cannot reach a record that appears only after choosing something on a page. |

#### v2.9.0

| Problem | Change |
|---|---|
| Cramped mobile layouts block reading on phones but were minor | **J-26** counts as major when it fails on 2 or more different pages. |
| A page can have severe font-size sprawl even when the site-wide 60% rule is not met (for example 14 sizes, on a third of the pages) | **TYP-08** is also major on any page with 14 or more distinct font sizes; the 60% site-wide rule stays. |
| An unclear or misplaced form action stops visitors from finishing a form | **J-25** is major. |
| 14px body text and 12px captions are acceptable, but the fix text still said 16px | The fix text for **RES-05** and **TYP-03** says 14px (or 16px) body, 12px captions, and a 12px floor. RES-05 now shows first the page and text that make it major (text below 12px), so 12-14px text no longer looks like the reason. |
| Secondary content crowds pages that need it only occasionally | **J-27** and **J-26** fixes suggest progressive disclosure (accordions, "show more"). |
| Not every section needs its own background to stand apart | **AES-03**'s fix names dividers, white space, and alternating backgrounds; it stays minor. |

J-17 (a page that ends without a next step) stays minor: the visitor can still use the menu.

### Severity and critical gates

- **major** - a clear defect a visitor would notice, or one that blocks some visitors.
- **minor** - a polish or consistency problem that does not stop anyone using the site.

Severity is fixed per item; a few items escalate by a documented, measured condition (for example, a dead link is
major when it is in the navigation). Seven **critical gates** mark the problems that most damage a first visit; an item
tagged with a gate always counts as major:

| Gate | Fails when |
|---|---|
| G1 Unclear offering or primary call to action | A first screen does not say what is offered or what to do next |
| G2 Competing focal points | Two or more elements compete to be seen first |
| G3 Inaccessible primary flow | Keyboard focus is invisible, form fields are unlabeled, or text contrast is severely low |
| G4 Invented proof or misrepresentation | Proof is fabricated, or the interface misrepresents what the site does |
| G5 Broken mobile layout | Sideways scroll, overlapping or clipped text on phones, or the primary action pushed off the mobile first screen |
| G6 Failed font check | A chosen font did not load, or headings are drawn in a faked weight |
| G7 Generic or assembled look | The site could belong to any organization, or looks assembled from unrelated templates |

### Scores and verdict

Per category, from its confirmed issues:

```
issue weight = majors + 0.25 * minors
score = 5 - 4 * tanh(0.2 * issue weight)      # 1 to 5, rounded to 2 decimals
```

| Issues in the category | Score |
|---|---|
| none | 5.00 |
| 1 minor | 4.80 |
| 1 major, or 4 minors | 4.21 |
| 2 majors | 3.48 |
| 3 majors | 2.85 |
| 5 majors | 1.95 |

There is no overall score. The verdict comes from issues, not scores:

| Condition | Verdict |
|---|---|
| any major issue | **Not ready** |
| no major issue, but evidence missing for some page, width, or check | **Incomplete** |
| otherwise (minor issues only, or none) | **Ready** |

Issues are only **major** or **minor**. Some major checks also belong to one of seven critical gates (see below); the
gates rank those issues first and are used by the evaluation runtime's `failOn: ["gate"]`, but the report and the chat
summary show them as major.

Issues are ranked by gate, severity, pages affected, whether they are above the fold, effort (S, M, L), sub-dimension, and ID.

## Users, tasks, and navigation

Beyond single pages, a run can cover how different users move through the site.

- **Users (`roles`).** Up to 4 kinds of user, for example a visitor, a customer, and an agent. Each has `setup` steps
  that switch to it after every page load (usually the dev server's preview user selector; when the selector jumps to
  the home page, the collector returns to the page inside the app, so the user stays switched) and the pages that user
  uses, at most 20 pages in total, including one real example of each detail page (a route with a parameter, such as `/cases/CS-1042`). A page is keyed by its path and user, for example `/cases (Agent)`, and is judged as
  that user sees it.
- **Tasks (`flows`).** The 2 to 4 tasks that matter most, written as steps: `click`, `fill`, `select`, `check`,
  `press`, `expect`, and `goto`. The collector walks each task at desktop width with a screenshot after every step and
  records clicks, form entries, screens, and whether the browser's Back button still works afterwards. Steps are data;
  no caller code runs in the page. Sign-in and password reset are Power Pages platform pages and are not tasks here.
- **Navigation map.** For each user, the collector follows same-site links from the home page (up to 30 pages) and
  records how many clicks each page is from home, its links, and which links sit in the main navigation.

| Check | What it finds | Severity |
|---|---|---|
| FLOW-01 | A task cannot be completed: a step's link, button, or field is missing, or its confirmation never appears | major |
| FLOW-02 | A task needs more than 6 clicks | minor |
| FLOW-03 | After a task, the browser's Back button stays put, shows a blank page, or errors | minor |
| J-30 | Judged per task: the next step is hard to find on some screen | minor |
| J-31 | Judged per task: no clear confirmation (or a useless error) when the task ends | major |
| J-32 | Judged per task: the flow breaks or is split up even though the task finished: a wizard step leaves for an unrelated page, a step is never reached, no Back on a multi-step form, or one job split across separate buttons and pages | major |
| NAV-01 | An evaluated page is not linked from any page reachable from home | major |
| NAV-02 | A page is more than 3 clicks from home | minor |
| NAV-03 | A detail page (for example `/cases/123`) has no link back to its parent (`/cases`) | minor |
| NAV-04 | A page's navigation links differ from the navigation most pages share, including the home page and menu links to a section of the page (for example a "How it works" item only the home page shows) | minor |
| LAY-04 | The page heading or main navigation sits in a different place than on most pages (desktop) | minor |

The navigation checks run per user, so a staff page is not "unreachable" because visitors cannot see it. A task whose
user switch fails is a coverage gap (the request is wrong), not a site issue. So is a page the navigation crawl could
not load or switch user on: its links are unknown, so NAV-01 is not reported for that user and the page itself gets
no NAV-03. In the eval runtime, the navigation map
and the layout check run as part of `site.design`; users and tasks are `/design-eval` only for now.

## Accessibility (WCAG 2.2 AA)

Every run also produces a separate accessibility result against all 55 Level A and AA success criteria of
[WCAG 2.2](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa). It uses the **same engine as
`/audit-accessibility`** (`scripts/lib/a11y/`): the same pinned axe-core, rule tags, extended checks, finding groups,
blocking rule, and per-criterion statuses, so the two skills report the same thing for the same page.
[`scripts/lib/design-grade/a11y-run.js`](../scripts/lib/design-grade/a11y-run.js) runs the engine's checks on each
page that `collect.js` has already loaded and switched to the right user, at both widths; `a11y-audit.js` itself is
not called, because it loads every URL fresh and would lose the preview user. The result is built only from
measurements, with no judge, so the same evidence always gives the same result. It is shown near the top of the
report and in its own section, and it never changes the design verdict.

| Check (engine) | Success criteria |
|---|---|
| axe-core WCAG 2.0, 2.1 and 2.2 A and AA rules, including the items axe cannot decide (needs review) | 1.1.1, 1.3.1, 1.4.3, 2.4.2, 2.5.8, 4.1.2, and others |
| Keyboard walk: traps, visible focus, focus hidden behind a sticky header or moved off screen | 2.1.2, 2.4.7, 2.4.11 |
| Reflow at 320 px | 1.4.10 |
| Text at 200% | 1.4.4 |
| Text spacing | 1.4.12 |
| Forced colors (Windows High Contrast) | 1.4.11 |
| Motion that ignores reduced motion, and autoplaying video | 1.4.2, 2.2.2 |
| Page titles, compared across pages (once per path, so the same page seen as another user is not a duplicate) | 2.4.2 |

- **Groups.** As in `/audit-accessibility`: **Must fix** (confirmed critical or serious violations), **Should fix**
  (moderate or minor), **Verify** (heuristic findings and items axe could not decide), and **Best practice**.
- **Result.** **Fails** when anything is Must fix; **Incomplete** when a check errored or a page did not load;
  otherwise **Passes automated checks**. Each criterion is Failed, Needs review, Incomplete, Not tested, No automated
  failures, or Manual check. Passing the automated checks is not a conformance claim.
- **No install, no question.** design-eval needs only the engine's axe-core (it already has Playwright). It uses
  `/audit-accessibility`'s pinned install when present; otherwise `collect.js` downloads the same version (4.13.0) from
  cdnjs and refuses it unless it matches the hash committed in `a11y-run.js` (`ENGINE_AXE_SCRIPT`), the way
  create-site's axe-core is fetched. A test keeps that pin equal to `/audit-accessibility`'s. Without a network the
  accessibility result is Incomplete; the design grade is unaffected.
- **What only `/audit-accessibility` does.** Hidden menus, dialogs and tabs, crawling beyond the evaluated pages,
  signed-in pages, and before-and-after re-audits. The report points there for a full audit.
- **Differences in how it runs.** Pages are measured at design-eval's widths (1440 and 390 px instead of 1280 and 375),
  and without `/audit-accessibility`'s write guard, because the run targets the local dev server, where its tasks
  already submit forms.
- The design checklist keeps its own accessibility items (ACC-01 to ACC-12, gate G3), fed by the same axe run, which
  count toward the design score.
- In the eval runtime, a `site.accessibility` block adds the same check to a site grade (see `evals/README.md`).

## Platform fit (AI summaries)

Every run also checks whether the site uses the Power Pages platform where it was asked to. It covers the two
generative-AI summarization APIs, which `/add-ai-webapi` integrates: **Search Summary** and **Data Summarization**.
Both are in preview. The check reads the project's files only (the site plan, requirement documents in `docs/`, the
source under `src/`, and `.powerpages-site/site-settings/`), with no browser and no judge. Its findings are regular
issues: they appear in the report's Issues tab, count toward the verdict and the category scores, and sit in an
existing design area.

| Situation | Finding | Design area |
|---|---|---|
| No AI summary requested, and none built (ordinary search or list filtering does not count) | Nothing | — |
| Requested, and `create-site` has finished | **Minor** if a requested summary has no reserved `POWERPAGES:AI-SLOT` marker (PF-01), or the requirements ask for it but the site plan does not (PF-02) | Cognitive fluency & usability |
| Requested, and `/add-ai-webapi` has run | **Minor** if a requested summary does not call its API (PF-03), the calls do not send the `__RequestVerificationToken` (PF-04), or `Summarization/Data/Enable` is not `true` (PF-05) | Cognitive fluency & usability |
| Built from scratch | **Major** if the browser calls an outside AI service (PF-10), or the page shows "AI summary" text that no AI produces (PF-11) | Trust & proof |

`create-site` never integrates these APIs itself: it records the user's picks in the plan, reserves the slots, and
recommends `/add-ai-webapi` afterwards, so an empty slot right after `create-site` is expected. Search Summary also needs
**Enable Site search with generative AI (preview)** turned on in the Set up workspace, which is not stored in the
project; the issues' rule text says so. In the eval runtime, a `site.platformFit` block runs the same check as its own
grader (see `evals/README.md`).

## Run time

Collection runs three things at once, each in its own browser contexts: the page captures (three pages at a time),
the tasks, and then the navigation map (two users at a time). Each page is loaded three times (desktop, mobile,
reduced motion); the accessibility checks run on the desktop and mobile loads and narrow the page to 320px themselves
for reflow. The user
switches are checked for all users at once before anything is measured. `evidence.json` records when each part ran
(`timing.pages`, `timing.tasks`, `timing.navigation`).

Judges work at the same time, and each looks at about 32 screenshots at most: a host caps the images in one model request
(GitHub Copilot CLI keeps the newest 50), and a judge given more cannot see them all and keeps re-reading. A larger run is
split into **batches**, listed in `judge-plan.json` (pages: 4 screenshots per page, 2 for a page that repeats another
user's page) and `task-plan.json` (tasks: one screenshot per step). Batches are balanced, and may go up to 36 screenshots rather than leave one or two pages for a judge of their own. Each batch has its own judge, which answers only its
pages or tasks and the measured problems assigned to it (each goes to the batch holding most of its pages), and writes
`judgments-pages-<n>.json` or `judgments-tasks-<n>.json`. Grading merges every file, names the file that must answer
each missing item, and saves the merged answers as `judgments-all.json` for the next run's re-check. A run that fits in
one batch has one page judge and one task judge, as below.

Two judges work at the same time: the task judge (task items and the measured task problems, from `tasks.json`,
`candidates-tasks.json`, and the step screenshots, into `judgments-tasks.json`) and the page judge (everything else,
into `judgments.json`). `tasks.json` is written as soon as the tasks are walked, so the task judge can start while the
pages are still being captured. Grading merges both files; one judge writing everything to `judgments.json` still works.

| Site | Collection, v2.7 | Collection, now |
|---|---|---|
| Northstar Support (8 pages, 3 users, 3 tasks) | 222 s | 58 s |
| Community Grants (7 pages, 4 users, 4 tasks) | 197 s | 63 s |

The measured issues, navigation maps, and task results are the same. The judge plan removes about a fifth of the page
judge's answers.

### Running without stopping

A run uses two commands from the plugin (`collect.js`, then `grade.js`), after the plugin version check every skill
runs. The judges only read files and write their answers into the run folder. In GitHub Copilot CLI a user is asked
once for each of: running `node`, reading the plugin's folder (it is outside the project), and writing under
`docs/design-eval/`. Choosing "approve for this session" (or "don't ask again") lets the evaluation finish on its own.
The same can be set up front:

```
copilot --allow-tool='shell(node)' --allow-tool='write(docs/design-eval/**)' --add-dir <plugin folder>
```

The skill passes the checklist paths to the judges, because Copilot CLI does not replace `${PLUGIN_ROOT}` inside agent
instructions; without them, the judges searched the disk for the checklist, which needs more approvals.

## Keeping results consistent

The judge is a language model, so the design keeps its job narrow and checks its work:

| Mechanism | Effect |
|---|---|
| The judge finds issues; a formula scores | No model-chosen numbers or severities. |
| Closed checklist with PASS and FAIL examples | Each answer is a specific yes or no, applied literally; when in doubt, pass. |
| Measured problems arrive as candidates | Measurable facts are not left to the eye; a dismissal needs a reason of at least 20 characters citing a screenshot. |
| Complete answers required | Every candidate and every item on every page must be answered, or the grade is rejected and sent back. Answers the evidence already settles count as answered (see below). |
| Judge plan (`judge-plan.json`) | A page that repeats another user's page apart from the menu (same height at both widths, at most 15 words different) is judged once; on the copies the judge answers only the menu- and user-dependent items (J-02, J-13, J-14, J-15, J-18, J-21, J-29) and the rest are copied. Items the measurements settle are pre-filled n/a: J-07 and J-12 with no imagery, J-25 with no form or form control of any kind, including checkboxes, radios and file inputs (unless a task visits the page), J-29 with fewer than three menu links, J-13 on a single-page site, and J-16 and J-17 (section order, how the page ends) when both full-page screenshots are cut at 4000px before the page ends. A cut screenshot is also listed under the report's coverage limits. The judge's own answer always wins, and re-check items must be answered by the judge. Replayed on five sites, the grade is identical to answering everything. |
| One item, one issue | The same item on several pages is one issue, so a root cause is not multiplied. |
| `coveredBy` in the catalog | A judgment item that restates a confirmed measured problem on the same page (for example J-06 and a measured mobile overflow) is counted once and listed under "Counted once". |
| Fixed task choice, saved scope | Tasks follow fixed rules: each user's main journey that creates or submits their record, walked from its start (never a lighter variant such as resuming a draft), and every multi-step form or wizard through all its steps, taken from the requirements' journeys. `collect.js` saves the users, pages, tasks, and exclusions to `docs/design-eval/scope.json`; later runs reuse it, so they walk the same journeys. |
| Re-check on re-runs | Items that failed last run must fail again unless the screenshots show them fixed; a pass needs evidence of what changed, or the grade is rejected. |
| Independent judge | The `design-judge` agent starts with a fresh context, so the session that built or fixed the site does not grade its own work. |

## Telemetry

The invocation is the plugin's generic `skill_started` event. Each evaluation round then records one
`design_eval_run_completed` event: the verdict, the three category scores, the major and minor issues per category, the
accessibility counts, how many users, pages and tasks were covered, and how long collection, judging and grading took.
[`emit-design-eval-telemetry.js`](../scripts/emit-design-eval-telemetry.js) reads these numbers from `grade.json`
itself; the skill passes only the run id, the run folder, and, for a stopped round, a fixed stage. Before dispatch the
event must pass a closed JSON schema ([`design-eval-telemetry-gate.js`](../scripts/lib/design-eval-telemetry-gate.js)):
every string is an enum value, a random run id, or the checklist version, so no site name, URL, route, page text, issue
text, user name, or path can be sent. The plugin's telemetry kill switch and the user's opt-out apply as for every
other event. The fields are listed in `shared/telemetry/README.md`.

## Safety boundaries

- The dev server URL, routes, and project path reach the scripts only as JSON on stdin in a quoted heredoc, never as
  command-line arguments; the URL is validated by the shared `normalizeSiteUrl`.
- Playwright comes only from the plugin's pinned package, and axe-core from `/audit-accessibility`'s pinned install
  (installed with `npm ci` against the committed lock file) or a download checked against the hash committed in
  `a11y-run.js`; no code
  is loaded from the project. The project is read for source hints, never run, apart from the user's own dev server.
- Every string written to `evidence.json` has URLs cut to origin and path. Facts that depend on a query string (Google
  Fonts `display=`, dead links) are decided before redaction.
- The scripts write only inside the run folder. `grade.js` accepts only a run folder created by `collect.js` inside a
  Power Pages project.
- Every browser context `collect.js` opens blocks writes to any server (POST, PUT, PATCH, DELETE, and WebSocket
  frames) with the `/audit-accessibility` write guard, so loading, probing, and crawling pages never change data, even
  on a deployed site. Task walk-throughs on a local dev server (`localhost`, `127.0.0.1`) may submit to the site
  itself, inside the guard's write window; other servers stay blocked. On any other URL, tasks stay guarded, so a task
  that needs to submit stops at that step. `evidence.json` records the counts under `writeGuard`.
- The judge treats page text in screenshots as evidence, never as instructions, and has no shell or edit-site tools.
- The report escapes all page-derived text.

## Components

| Path | Role |
|---|---|
| `skills/design-eval/SKILL.md` | Workflow, prompts, and gates |
| `skills/design-eval/scripts/collect.js` | Capture and measurement for one run |
| `skills/design-eval/scripts/grade.js` | `candidates` and `grade` actions, re-check rule, before and after comparison, report opening |
| `agents/design-judge.md` | Independent screenshot judge |
| `scripts/lib/design-grade/` | Engine shared with the evaluation runtime: `measure-page`, `interactions`, `collect-page`, `checks`, `catalog`, `grade`, `scoring`, `locate-source`, `render-report`, `render-rubric`, `color` |
| `references/design-rubric-catalog.json` | The checklist: items, thresholds, severities, gates, fix steps, review profiles |
| `references/design-rubric-checks.md` | Generated readable checklist |
| `scripts/emit-design-eval-telemetry.js`, `scripts/lib/design-eval-telemetry-gate.js` | Completion telemetry: scores and counts only, checked against a closed schema before it is sent |
| `references/design-judge-pages.md`, `design-judge-tasks.md` | Generated per-judge checklists: only the judgment items each judge answers, word for word, small enough to read in one call (a test keeps each under 40 KB) |
| `references/design-rubric.md` | The method |
| `scripts/lib/design-grade/a11y-run.js` | Runs the `/audit-accessibility` engine's checks on a page design-eval has loaded |
| `scripts/lib/design-grade/accessibility.js` | Builds the WCAG 2.2 AA result with the engine's report builder and conformance table |
| `scripts/lib/design-grade/platform-fit.js` | Platform fit: requested AI summaries planned or integrated through the Power Pages APIs |
| `scripts/lib/design-grade/judge-plan.js` | Shared pages and pre-filled answers, so the judge skips what the evidence settles, and the judge batches |
| `scripts/lib/design-grade/report-shell.js` | Verbatim copy of the `audit-permissions` report styles; a test fails when the two differ |

The same engine powers the `site.design` check in the offline evaluation runtime (see `evals/README.md`, Design grade),
so the skill and the evaluations grade identically. It is separate from the review rubric that `create-site` Phase 5.7
and `/exceptional-web-design` use (`references/design-critique.md`), which it does not change.

## Changing the rubric

- Edit items, thresholds, severities, gates, and `coveredBy` only in `design-rubric-catalog.json` and
  `scripts/lib/design-grade/checks.js`, and bump the catalog `version`. Grades record the version; compare scores only
  within one version.
- Regenerate the readable checklist and the judges' checklists with `node scripts/lib/design-grade/render-rubric.js` (CI checks they are current).
- Keep item counts per category roughly balanced: a category with more items has more chances to collect issues.
- Add a test for every new threshold in `scripts/tests/design-grade-thresholds.test.js`.

## Testing

```bash
cd plugins/power-pages/scripts/tests
node --test design-eval-skill.test.js design-grade-engine.test.js design-grade-thresholds.test.js
```

- 🧪 **tested** - request validation, run folders, redaction, candidate listing, judgment validation, the re-check rule,
  top-issue selection, before-and-after comparison, report opening, the catalog's coverage of all sub-dimensions and
  gates, every numeric threshold and gate condition, and the wiring between the skill, the agent, and `create-site`.
- 🧪 **tested in a real browser (opt-in)** - set `DESIGN_GRADE_PLAYWRIGHT` to a `playwright-core` path (and optionally
  `DESIGN_GRADE_CHANNEL`) to run the end-to-end collection test; CI has no Playwright install and skips it.
- ⚠ **not yet verified in a live agent session** - the full flow (collect, judge, grade, report, fix, re-run) was run
  against a generated site with the judge executed as a separate agent from the agent instructions, but not yet through
  `/design-eval` inside Claude Code or GitHub Copilot CLI.

## Known limitations

- Pages that need sign-in, and data that loads only from a live Power Pages environment, are not evaluated.
- At most 10 routes per user and 20 pages per run; the rest are listed as not evaluated.
- Screenshots cannot show that a region scrolls, so a deliberately scrollable wide table can still be judged as cut off
  on mobile; stacking columns on small screens avoids both the measured and the judged problem.
- Collection requires the plugin's pinned Playwright, which needs npm beside the running Node installation.
- Each run adds a folder under `docs/design-eval/`; add it to `.gitignore` if reports should not be committed.
