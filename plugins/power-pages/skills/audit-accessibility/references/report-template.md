# Accessibility report structure and annotations

`scripts/a11y-report.js` writes the committed reports from the audit's `audit.json`:

- `docs/accessibility/accessibility-audit.md`: the result marker's `reportFile`
- `docs/accessibility/accessibility-audit.html`: the same content in the design the plugin's other reports use (security review, site scan, performance)

Both come from one payload, so they always match. Don't edit them by hand. Change the annotations and render again.

## Source of truth

Every WCAG statement comes from the W3C [How to Meet WCAG (Quick Reference), WCAG 2.2 Levels A and AA](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa): the 55 success criteria, their levels, W3C's wording, Understanding pages, sufficient techniques, and documented failures. The data is committed in `scripts/lib/a11y/wcag-quickref-data.json` (see `scripts/build-wcag-quickref-data.js` to refresh it). W3C text is reproduced under the [W3C Document License](https://www.w3.org/copyright/document-license-2023/).

## Sections

| Section | What it contains |
|---------|------------------|
| Overview | Standard (linked to the quick reference), counts by severity, summary, recommended next steps, and WCAG 2.2 status counts |
| Must fix | Blocking failures (`critical` or `serious`, not heuristic or best practice). Matches `summary.blocking` |
| Should fix | Other confirmed WCAG failures, plus Verify findings you confirmed (`group: "should-fix"`) |
| Verify | Heuristic findings and axe "needs review" items |
| Best practice | Findings that aren't WCAG 2.2 Level A or AA criteria |
| WCAG 2.2 conformance | All 55 criteria by principle: status, level, and evidence, each linked to its quick reference entry |
| Manual checks | Every criterion that isn't an observed failure: W3C's requirement, why automation can't settle it, and its Understanding page |
| Coverage | Scope, the criteria each check tests, and pages or states that weren't fully audited |
| Changes since baseline | Only when the audit ran with `--baseline`: fixed, remaining, regressed, and unverified violations |
| Fixes applied | Only when annotations list `fixesApplied` |

Each finding shows the affected elements and pages, W3C's wording for every criterion it fails ("What WCAG 2.2 requires"), and references: the quick reference entry, the Understanding page, W3C's documented failures, and sufficient techniques. The tool's own rule page appears last, as detection detail only.

Conformance statuses:

| Status | Meaning |
|--------|---------|
| Failed | A confirmed violation maps to the criterion |
| Needs review | Only heuristic or "needs review" findings map to it |
| Incomplete | A check that covers it errored, or a page or state it covers didn't load |
| Not tested | The checks that cover it didn't run, or no page loaded |
| No automated failures | Covering checks ran and found nothing. That isn't a pass: confirm it by hand |
| Manual check | No automated check covers the criterion |

## Annotations

Write `<RUN_DIR>/annotations.json` after triage. Every field is optional; text is shown as written, so keep it plain and free of session data.

```json
{
  "summary": "The header logo and contact form block screen reader users. Fix the shared header first; it appears on every page.",
  "nextSteps": ["Fix the two must-fix issues in the shared header.", "Run the manual checks for forms."],
  "findings": {
    "image-alt": {
      "source": "src/components/Header.tsx:12",
      "fix": "Add alt=\"Contoso home\" to the logo image.",
      "affects": "Screen reader users can't tell where the logo link goes."
    },
    "pp-page-title-duplicate": { "group": "should-fix" }
  },
  "fixesApplied": [
    { "finding": "image-alt", "file": "src/components/Header.tsx", "change": "Added alt text to the logo." }
  ]
}
```

- `findings` keys are rule ids (the finding's `id`). `source` replaces the selector as the finding's location.
- `group` can only be `"should-fix"`, and only moves a **Verify** finding whose evidence you confirmed. Nothing moves into or out of **Must fix**.
- The script rejects fields with the wrong type and says which one, so fix it and render again.