# Design judge checklist: pages

<!-- Generated from design-rubric-catalog.json v2.9.0 by scripts/lib/design-grade/render-rubric.js. Do not edit by hand. -->

The judgment items you answer for every page, under `pages["<route>"]`. Severity is fixed; never assign one. Measured problems are not listed here: decide them from `candidates.json`, where each has its own trigger. Items marked *Not counted where* are skipped by the grader on a page where that measured item is confirmed; still answer them.

For each item: **FAIL only** under its trigger, applying the PASS and FAIL examples literally; **n/a** only where *Applies to* excludes the page. When in doubt, pass.

## Message & Persuasion

### FI — First impression & clarity

**J-02 No dominant primary call to action** (major, gate G1)

- Trigger: FAIL only if the desktop or mobile fold screenshot has no visually primary action (a filled, high-contrast button), or several actions have equal visual weight so no primary is distinguishable.
- Applies to: Landing, home, and marketing pages whose job is to move a visitor to act. Mark n/a for pages whose main content is a form (the visitor already chose to act, and the form is the next step; see J-25) and for pages with no single primary action.
- PASS example: Exactly one filled, accent-colored button stands out, and any secondary actions are visibly quieter (outline or text style).
- FAIL example: Two filled accent buttons ('Learn more' and 'Sign up') sit side by side with equal weight.

**J-14 Fails the five-second test** (major, gate G1)

- Trigger: FAIL only if, from the desktop or mobile first-screen screenshot alone, you cannot write down at least three of: what the site offers, who it is for, why to trust it, and what to do next.
- PASS example: Headline plus one supporting line state the offering and audience, and a visible button says what to do next.
- FAIL example: A large 'Welcome to our site' over a stock photo, with no description and no button on the first screen.

**J-15 Primary action not visible on the mobile first screen** (major, gate G5)

- Trigger: FAIL only if the page's primary call to action is visible on the desktop first screen but not on the mobile first screen.
- Applies to: Landing, home, and marketing pages with a primary call to action. Mark n/a for pages whose main content is a form (their submit button belongs after the fields; see J-25) and for pages without a primary call to action.
- PASS example: On the mobile first screen the headline and the primary button are both visible without scrolling.
- FAIL example: On mobile a 600px-tall hero image pushes the headline and button below the fold.

### AH — Attention & hierarchy

**J-01 No clear focal point in the first viewport** (major, gate G2)

- Trigger: FAIL only if, in the desktop fold screenshot, you cannot name a single dominant element (headline or hero) within 2 seconds: several elements compete at similar size and weight, or the headline is visually weaker than secondary content.
- PASS example: One headline is clearly the largest, highest-contrast text, and the eye lands on it first.
- FAIL example: The hero has a large headline, an equally large rotating banner, and three bright buttons of the same size.

### NF — Narrative & page flow

**J-16 Sections are in an illogical order** (minor)

- Trigger: FAIL only if, in the desktop full-page screenshot, the section order clearly breaks the visitor's logic, for example proof or pricing before the offering is explained, or a form in the middle of unrelated content.
- Applies to: Pages with three or more content sections. Mark n/a otherwise.
- PASS example: Sections build an argument: what it is, why it matters, proof, how it works, then a call to act.
- FAIL example: Testimonials appear before the page has said what is offered, and the contact form sits between two feature sections.

**J-17 Page ends without a next step** (minor)

- Trigger: FAIL only if the desktop full-page screenshot ends with no closing call to action or next step before the footer.
- Applies to: Marketing, landing, and content pages. Mark n/a for tools, dashboards, and forms.
- PASS example: The last section before the footer repeats the primary action or points to the next logical page.
- FAIL example: The page ends with a feature grid and then the footer; there is nothing to click.

### CV — Copy & value communication

**J-11 Copy quality problems** (minor)

- Trigger: FAIL only for visible copy defects: obvious typos, the same blurb repeated across cards, sentences cut off mid-way, or filler marketing text that says nothing specific about the organization.
- PASS example: Copy is specific to the site's purpose, varied, and error-free.
- FAIL example: All three feature cards say 'We deliver high-quality solutions tailored to your needs.'

**J-18 Inconsistent call-to-action labels** (minor)

- Trigger: FAIL only if the same destination or action is labeled differently across buttons or pages (for example 'Get started', 'Sign up now', and 'Join' all going to the same form).
- PASS example: Each action has one label used everywhere it appears.
- FAIL example: The hero says 'Book a session', the header says 'Register', and the footer says 'Get started', all opening the same booking form.

**J-27 Content overload** (major)

- Trigger: FAIL only if, on this page, supporting text crowds out the content: a small eyebrow label above most section headings, decorative badges or pills that carry no information, the same notice, disclaimer, or description repeated in several places, or a paragraph under nearly every heading that restates the heading. Judge from the full-page screenshots; one eyebrow on the hero or one notice is not a failure.
- PASS example: Each section has a heading and only the text it needs; labels and badges appear only where they carry information (a status, a count), and no notice or description is repeated on the page.
- FAIL example: Every section has an uppercase eyebrow ("OUR COMMUNITY", "YOUR WORKSPACE") over its heading, a sentence under the heading that restates it, and the same "Fictional preview" notice appears in the header, the hero, and the footer.

**J-33 Copy in the wrong voice, or internal wording shown** (minor)

- Trigger: FAIL only if visible copy on this page (a) uses dramatic, story-like, or marketing phrasing where the page is a task, list, form, or workspace and plain instructions are expected; or (b) shows wording meant for the builders rather than visitors, such as fixture or seed names, 'mock', test-setup notes, or role and permission jargon. Notices the requirements ask for (for example that the data is fictional) are not internal wording; repeated notices are J-27.
- Applies to: Every page.
- PASS example: Task and workspace pages use plain, direct headings and instructions that say what the page is for; nothing on the page reads like a developer note.
- FAIL example: A reviewer's assignment list is headed 'A thoughtful review starts here.', and an agent workspace notice says 'Queue for the verified-agent fixture. Registration never grants this role.'

### TP — Trust & proof

**J-19 No proof where visitors hesitate** (minor)

- Trigger: FAIL only if the page asks for a commitment but shows no supporting proof (testimonial, rating, member or customer count, logos, credentials, real photos) anywhere near the primary action or the form.
- Applies to: Pages that ask the visitor to commit (sign up, buy, contact, apply). Mark n/a otherwise.
- PASS example: Relevant proof sits next to, or just before, the primary action or form.
- FAIL example: A sign-up form with no testimonial, rating, or indication of who else uses the service.

**J-20 Proof looks invented, or the interface misrepresents the site** (major, gate G4)

- Trigger: FAIL only if proof is presented as fact but is clearly generic or fabricated (for example 'Great service! - John D.', '10,000+ happy customers' on a brand-new site, fake partner logos), or the interface promises something the site does not do (a 'Live chat' button that does nothing).
- PASS example: Every claim is specific and plausible for this organization, and every control does what it says.
- FAIL example: Three testimonials with stock headshots and first-name-only quotes like 'Amazing!', on a site launched this week.

## Usability & Accessibility

### UX — Cognitive fluency & usability

**J-13 Navigation gives no sense of place** (minor)

- Trigger: FAIL only if the navigation does not show which page the visitor is on (no highlighted or marked current item). Differences in the navigation between pages are measured separately (NAV-04).
- Applies to: Sites with two or more routes. Mark n/a for single-page sites.
- PASS example: The current page is highlighted in the navigation (for example aria-current with a visual style).
- FAIL example: On the Cases page, the navigation shows "Cases" styled exactly like every other link, so nothing marks where the visitor is.

**J-21 Navigation or forms demand unnecessary effort** (minor)

- Trigger: FAIL only for a visible usability burden: more than about 7 top-level navigation items, vague navigation labels ('Solutions', 'Resources Hub'), forms asking for clearly unnecessary information, or error messages that do not say how to fix the input.
- PASS example: A short navigation with plain labels, forms that ask only what is needed, and errors that explain the fix.
- FAIL example: A 12-item top menu and a contact form that requires a fax number.

**J-25 Form's main action is unclear or misplaced** (major)

- Trigger: FAIL only if, in the full-page screenshots, the page heading does not say what the form is for; or the submit button is not styled as the single primary action (a filled, high-contrast button); or it is not placed directly after the fields it submits; or several buttons at the end of the form look equally important; or two or more buttons on the same screen (for example in different panels of a workspace) get the primary, filled treatment, so the main action is unclear. A submit button below the first screen is not a failure.
- Applies to: Pages whose main content is a form (submit a case, contact, apply, sign up), and workspace or dashboard pages that contain forms or task panels. Mark n/a otherwise.
- PASS example: The heading names the task, the fields follow in order, and one filled accent button directly after the last field submits the form, with any cancel or back action visibly quieter.
- FAIL example: A 'Submit' outline button and a 'Cancel' filled button sit side by side under the form, so the destructive action looks primary.

### RA — Responsive & accessible design

**J-06 Mobile layout visibly broken** (major, gate G5)

- Trigger: FAIL only for concrete breakage in the mobile screenshots that auto checks did not already report: content cut off or pushed off-screen; text or elements overlapping; columns so narrow that words break mid-word or run one or two characters per line; the page headline missing from the first mobile screen because of the stacking order; or a navigation that cannot be opened or used. Cramped but readable layouts (cards side by side whose labels wrap, table values that wrap onto two lines, a less-than-ideal section order) are not breakage; judge them with J-26. When in doubt, pass.
- PASS example: Every element is fully visible and readable without overlap, the headline is on the first mobile screen, and the navigation works, even if some parts look cramped.
- FAIL example: On mobile, a pricing table's right two columns are cut off at the screen edge, and the price text overlaps the button below it.
- Not counted where: RES-01, RES-03, RES-04 is confirmed on the same page.

**J-12 Text over imagery is hard to read** (major)

- Trigger: FAIL only if text placed over a photo, video, or busy gradient is visibly hard to read in some area (axe cannot measure contrast over images).
- PASS example: Overlay text sits on a scrim, solid panel, or calm image area and reads clearly.
- FAIL example: White body text sits directly on a bright, busy photo with no overlay.

**J-26 Cramped or awkwardly ordered mobile layout** (minor)

- Trigger: FAIL only if, in the mobile screenshots, content is readable but visibly cramped or out of order: cards or stats stay side by side so short labels wrap one word per line or their values misalign; short table values (dates, scores, amounts) break across lines; or the page's key summary or outcome appears only after long secondary content such as a message thread. Pass when J-06 already fails for the same element on the same page.
- PASS example: On mobile, cards and stats collapse to one or two comfortable columns, short table values stay on one line or rows stack as labeled blocks, and the key summary comes before secondary detail.
- FAIL example: On mobile, three summary cards stay side by side at about 115px wide, so 'Recorded assessments' wraps one word per line, and the scores in the grades table break onto two lines.

**J-29 Mobile navigation is not compact** (minor)

- Trigger: FAIL only if, in the mobile first-screen screenshot, the full site navigation is laid out in the page (wrapping onto two or more lines, or taking more than about a quarter of the first screen) instead of a compact menu, so the page content starts low on the screen. Ignore anything the brief says is a development or preview toolbar.
- Applies to: Sites with three or more navigation links. Mark n/a otherwise.
- PASS example: On mobile the navigation collapses into a menu button (or a single short row), and the page heading starts in the top third of the first screen.
- FAIL example: On mobile, six navigation links wrap onto three lines under the logo, so the page's heading starts halfway down the first screen.
- Not counted where: RES-07 is confirmed on the same page.

### IM — Interaction & motion craft

**J-22 Data views lack loading, empty, or error states** (minor)

- Trigger: FAIL only if a data-driven view shows a blank area, a raw error, or nothing at all instead of a designed loading, empty, or error state (from the screenshots, or from the source when available).
- Applies to: Pages that show data loaded at runtime (lists, tables, dashboards, search). Mark n/a otherwise.
- PASS example: Loading shows a skeleton or spinner, empty lists show a helpful message and an action, and errors explain what to do.
- FAIL example: An events page shows a white gap where the list should be when there are no events.

**J-24 Motion distracts from reading** (minor)

- Trigger: FAIL only if motion visibly competes with content: constantly looping or bouncing elements, auto-advancing carousels, or reveal animations that hide content until it is scrolled past (visible as blank areas in the full-page screenshot).
- PASS example: Motion is brief and purposeful (an entrance, a hover, a state change) and content is readable at all times.
- FAIL example: Hero text cycles every two seconds and feature cards stay invisible in the full-page screenshot because they only fade in on scroll.

## Visual Craft & Brand

### BC — Brand & visual coherence

**J-05 Same component styled inconsistently** (major)

- Trigger: FAIL only if components that play the same role look different without a reason: buttons of the same priority with different shapes, sizes, or colors; cards in the same list with different padding, radius, or heading styles; or form controls (inputs, selects, dropdowns, checkboxes) where some are styled to the design and others are left in default browser styling or a different style.
- PASS example: Every button of a given priority, and every card in a set, is visually identical apart from content.
- FAIL example: Primary buttons are rounded on Home but square on Contact; cards in one grid have different padding.

**J-08 Generic template look** (major, gate G7)

- Trigger: FAIL only if the page is the stock pattern (centered hero with a gradient, a row of 3–4 identical icon cards, a CTA band, then the footer) and has NO distinctive element: no custom layout, imagery, typographic moment, or brand motif.
- PASS example: At least one deliberate, memorable design move (an editorial layout, a strong typographic treatment, custom illustration, or a distinctive color story).
- FAIL example: Centered gradient hero, a row of three icon cards, a CTA band, then the footer, with stock icons and no brand imagery.

**J-09 Accent color not reserved for emphasis** (minor)

- Trigger: FAIL only if the accent or CTA color is used on so many non-interactive elements that actions no longer stand out, or several saturated colors compete with no clear accent.
- PASS example: One accent color marks actions and key highlights, and the rest of the palette is quieter.
- FAIL example: The accent orange is used for headings, borders, icons, and backgrounds, so the orange button no longer stands out.

**J-10 Mixed visual language** (minor)

- Trigger: FAIL only if styles visibly clash: mixed icon sets (outline mixed with filled, or emoji used as UI icons), playful rounded elements next to sharp corporate ones, or illustrations in conflicting styles.
- PASS example: Icons, corners, illustrations, and imagery feel like one family.
- FAIL example: Outline icons in the header, filled icons in the features, and emoji used as bullet icons in the footer.

### DF — Detail & memorable finish

**J-03 Misaligned content edges** (minor)

- Trigger: FAIL only if, in the desktop full-page screenshot, section content visibly starts at different left edges or container widths with no apparent intent (for example one section is flush-left while the others are inset).
- PASS example: Content snaps to a consistent container and grid. Intentional full-bleed sections are fine.
- FAIL example: The features section is flush to the left edge while every other section is inset in a centered container.

**J-04 Inconsistent vertical rhythm** (minor)

- Trigger: FAIL only if, in the full-page screenshot, the space between sections or between a heading and its content is visibly inconsistent (for example one section is cramped while the others breathe, or there is a large accidental gap).
- PASS example: Sections have consistent padding, and heading-to-content spacing repeats predictably.
- FAIL example: One section has 24px of padding and the next has 160px, with no visual reason.

**J-07 Imagery mismatched or poorly cropped** (minor)

- Trigger: FAIL only if an image clearly does not relate to the adjacent content, or its crop cuts off the important subject (for example faces or product).
- PASS example: Images support the message and their subjects are framed well.
- FAIL example: A photo of a laptop illustrates a rowing club's 'Our boats' section; a portrait is cropped through the eyes.

**J-23 No memorable signature moment** (minor)

- Trigger: FAIL only if, across the full-page screenshots, there is no single distinctive design moment: no striking typographic treatment, custom illustration, brand pattern, notable photography, or unusual layout that a visitor would remember.
- PASS example: At least one deliberate, memorable element that is specific to this organization.
- FAIL example: Every section is a centered heading over a three-card grid; nothing stands out.

**J-28 Visually monotonous pages** (minor)

- Trigger: FAIL only if the full-page screenshots show every section built the same way (the same card or list, the same background, no image, illustration, chart, or other visual element) so that different kinds of information (a summary, a list, a timeline, key numbers) cannot be told apart at a glance. Mark n/a for a short page with a single content block.
- Applies to: Pages with two or more content sections. Mark n/a otherwise.
- PASS example: Different kinds of information get different treatments: key numbers stand out, a timeline reads as a timeline, and at least one visual element (image, illustration, chart, or color band) gives the page rhythm.
- FAIL example: A student record page shows the profile, the summary numbers, the classes, the grades, and the attendance all as identical white cards with small text, with no visual change from top to bottom.
