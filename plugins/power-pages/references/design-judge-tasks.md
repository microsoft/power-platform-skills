# Design judge checklist: tasks

<!-- Generated from design-rubric-catalog.json v2.9.0 by scripts/lib/design-grade/render-rubric.js. Do not edit by hand. -->

The judgment items you answer once per task, from its step screenshots, under `flows["<task key>"]`. Severity is fixed; never assign one.

For each item: **FAIL only** under its trigger, applying the PASS and FAIL examples literally; **n/a** only where *Applies to* excludes the page. When in doubt, pass.

## Usability & Accessibility

### UX — Cognitive fluency & usability

**J-30 Next step unclear during a task** (minor)

- Trigger: FAIL only if, in a task's step screenshots, the control for the next step is hard to find on that screen: below the first screen with no cue, visually weaker than unrelated actions, or labelled differently from what the previous screen promised.
- PASS example: On every step screenshot, the control used next is visible without searching and looks like the main action on that screen.
- FAIL example: After "Submit a case", the form's submit button sits below the first screen while a "Back to help center" button is the most prominent action.

**J-31 No clear confirmation when a task finishes** (major)

- Trigger: FAIL only if the screenshot after a task's last step shows no visible confirmation of the outcome (a success message, the new record, or an updated status), or shows an error that does not say how to fix it.
- PASS example: The final screenshot shows a clear success message or the created item, with a next step.
- FAIL example: After submitting the form, the page simply returns to an empty form with no message.

**J-32 Task flow is broken or split up** (major)

- Trigger: FAIL only if a task's step screenshots show the flow breaking, even when the task technically finished. For a multi-step form or wizard (numbered steps, a step indicator, or buttons such as "Save and continue"), any of these fails: (a) a step opens on a page that does not show the wizard's step indicator, even when that page has a link back to the wizard; (b) after finishing a step, the visitor lands on an earlier step's screen (for example "Return to application" reopens the first step's form) instead of the next step; (c) a step in the indicator that the screens never show as the current step; (d) no visible way back to the previous step (only the browser's Back button). Also fail when one job is split across separate entry points, so the visitor must go back to a list or dashboard and start a different path to finish it (for example reading an application, adding notes, and scoring it each behind its own button).
- PASS example: The task moves forward on one path: every step shows the same step indicator with the current step marked, each step leads to the next with Back and Next, and the visitor never has to leave the wizard or return to an earlier step to finish.
- FAIL example: A 3-step application wizard shows its step indicator on the details form; "Save and add supporting metadata" opens a separate documents page with no step indicator, and its "Return to application" button reopens the details form instead of moving on to step 3, Submit.
