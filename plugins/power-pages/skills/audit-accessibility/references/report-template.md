# Accessibility audit report template

Copy this template into `docs/accessibility/accessibility-audit.md` and replace every `{{placeholder}}`. Every WCAG reference links to the W3C [How to Meet WCAG (Quick Reference), WCAG 2.2 Levels A and AA](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa), the audit's source of truth. Take criterion numbers, names, levels, and links from each finding's `wcagRefs`. Delete optional sections that don't apply. Keep the report free of raw HTML from signed-in pages, session file paths, cookies, and tokens.

---

```markdown
# Accessibility audit: {{site name}}

**Site:** {{base URL}}
**Audited:** {{finished date and time, UTC}}
**Scope:** {{pages audited (summary.pagesAudited: unique pages, not page × layout)}} pages and {{states audited}} interaction states on {{viewports}} layouts{{", signed in" when a session was used}}
**Standard:** [WCAG 2.2 Level A and AA](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa) (W3C quick reference), checked with {{the checks that ran: "axe-core <axe version>" when axe ran, then the targeted checks by name; never name axe-core when it didn't run}}{{", plus best-practice rules" when included}}

## Summary

{{One or two sentences on the overall result and the most important issue to fix first.}}

| Group | Issues | Elements affected |
|-------|--------|-------------------|
| Must fix | {{n}} | {{n}} |
| Should fix | {{n}} | {{n}} |
| Verify | {{n}} | {{n}} |
| Best practice | {{n}} | {{n}} |

## Must fix

<!-- One section per finding, most widespread first. -->

### {{short title}} ({{rule id}})

- **Impact:** {{critical | serious}}, affects {{who — for example, screen reader users, keyboard-only users, people with low vision}}
- **WCAG:** {{each wcagRefs entry as a link, for example [1.1.1 Non-text Content](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa#non-text-content) (Level A); for best practice, "Best practice, not a WCAG 2.2 Level A or AA criterion"}}
- **Where:** {{n}} elements on {{n}} pages{{" — shared component" when grouped}}
  - `{{selector}}` on {{routes, viewport, state}}
- **Source:** {{file:line, or "Not mapped"}}
- **How to fix:** {{one or two sentences}}
- **Tool rule details:** {{helpUrl, only when it is not a quick reference link; otherwise delete this line}}

## Should fix

<!-- Same format as Must fix. -->

## Verify

<!-- Heuristic findings and axe "needs review" items. State what to check and why automation couldn't decide. -->

## Best practice

<!-- Optional. Same format, shorter. -->

## Coverage gaps

<!-- Optional. Pages or states that failed to load or whose checks errored, and why (for example, redirected to sign-in). Also note pages or states where summary.blockedRequests shows that a write was stopped. -->

| Page or state | Reason |
|---------------|--------|
| {{route or state label}} | {{error}} |

## Manual checks

Automated testing finds only part of WCAG. Before you sign off, check these by hand. Each item links to its success criterion in the [WCAG 2.2 quick reference](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa):

- [ ] Navigate every page with only the keyboard. Focus order follows the visual order, and every action is reachable. ([2.1.1 Keyboard](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa#keyboard), [2.4.3 Focus Order](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa#focus-order))
- [ ] Use a screen reader (Narrator, NVDA, or VoiceOver) on the main tasks. Headings, landmarks, form labels, and status messages are announced. ([1.3.1 Info and Relationships](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa#info-and-relationships), [4.1.2 Name, Role, Value](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa#name-role-value), [4.1.3 Status Messages](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa#status-messages))
- [ ] Images convey the right meaning in their alternative text, and decorative images are hidden. ([1.1.1 Non-text Content](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa#non-text-content))
- [ ] Videos have captions, and audio has a transcript. ([1.2.1 Audio-only and Video-only (Prerecorded)](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa#audio-only-and-video-only-prerecorded), [1.2.2 Captions (Prerecorded)](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa#captions-prerecorded))
- [ ] Error messages explain how to fix the problem, and forms don't time out without warning. ([3.3.1 Error Identification](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa#error-identification), [3.3.3 Error Suggestion](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa#error-suggestion), [2.2.1 Timing Adjustable](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa#timing-adjustable))
- [ ] Link and button text makes sense out of context. ([2.4.4 Link Purpose (In Context)](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa#link-purpose-in-context))
- [ ] Content still works at 400% zoom and in Windows high-contrast (forced colors) mode. ([1.4.10 Reflow](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa#reflow), [1.4.11 Non-text Contrast](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa#non-text-contrast))

## Fixes applied

<!-- Optional. Only when Phase 7 changed source files. -->

| Finding | File | Change |
|---------|------|--------|
| {{rule id}} | {{file}} | {{what changed}} |
```
