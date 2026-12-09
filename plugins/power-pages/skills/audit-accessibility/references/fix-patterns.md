# Accessibility fix patterns

Use these patterns to propose the smallest change that resolves each finding. Always fix the shared component, layout, or template rather than each page. Each WCAG number links to its success criterion in the W3C [How to Meet WCAG (Quick Reference), WCAG 2.2 Levels A and AA](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa), the source of truth for what each criterion requires. Follow that guidance when a pattern here and the quick reference differ. Follow the site's framework (React, Vue, Angular, Astro, or Liquid web templates) and its existing styling approach.

## axe-core rules

| Rule | WCAG | Fix |
|------|------|-----|
| `image-alt`, `role-img-alt`, `input-image-alt` | [1.1.1](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa#non-text-content) | Add `alt` text that conveys the image's purpose. Use `alt=""` for decorative images. |
| `svg-img-alt` | [1.1.1](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa#non-text-content) | Add `role="img"` with `aria-label`, or `aria-hidden="true"` when decorative. |
| `button-name` | [4.1.2](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa#name-role-value) | Give icon buttons visible text or an `aria-label`. |
| `link-name` | [2.4.4](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa#link-purpose-in-context), [4.1.2](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa#name-role-value) | Add link text or an `aria-label`. Icon-only links need a label too. |
| `label`, `select-name` | [1.3.1](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa#info-and-relationships), [4.1.2](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa#name-role-value) | Associate a `<label for>` with each field, or wrap the field in a label. Placeholders aren't labels. |
| `aria-input-field-name`, `aria-toggle-field-name` | [4.1.2](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa#name-role-value) | Add `aria-label` or `aria-labelledby` to custom widgets. |
| `color-contrast` | [1.4.3](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa#contrast-minimum) | Raise contrast to at least 4.5:1 (3:1 for large text). Prefer adjusting an existing theme token. |
| `link-in-text-block` | [1.4.1](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa#use-of-color) | Underline links inside text, or give them 3:1 contrast with the surrounding text plus a non-color cue on focus and hover. |
| `html-has-lang`, `html-lang-valid` | [3.1.1](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa#language-of-page) | Set `<html lang="en">` (or the site language) in the root template or `index.html`. |
| `document-title` | [2.4.2](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa#page-titled) | Set a unique, descriptive `<title>` per page or route. |
| `heading-order`, `page-has-heading-one` | [1.3.1](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa#info-and-relationships) (best practice) | Use one `<h1>` per page and don't skip heading levels. |
| `landmark-one-main`, `region` | [1.3.1](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa#info-and-relationships) (best practice) | Wrap the main content in `<main>`, and put header, nav, and footer content in landmarks. |
| `bypass` | [2.4.1](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa#bypass-blocks) | Add a "Skip to main content" link as the first focusable element. |
| `list`, `listitem` | [1.3.1](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa#info-and-relationships) | Keep `<li>` elements directly inside `<ul>` or `<ol>`. |
| `aria-allowed-attr`, `aria-required-attr`, `aria-valid-attr-value` | [4.1.2](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa#name-role-value) | Use only the ARIA attributes the role supports, with valid values. Prefer native elements. |
| `aria-hidden-focus` | [4.1.2](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa#name-role-value) | Don't hide focusable elements with `aria-hidden`. Make them non-focusable too, or use `inert`. |
| `nested-interactive` | [4.1.2](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa#name-role-value) | Don't put a button or link inside another button or link. |
| `duplicate-id-aria` | [4.1.2](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa#name-role-value) | Make ids referenced by `aria-labelledby` or `for` unique. Watch for repeated components. |
| `meta-viewport` | [1.4.4](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa#resize-text) | Remove `maximum-scale=1` and `user-scalable=no`. |
| `frame-title` | [4.1.2](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa#name-role-value) | Add a `title` to each `<iframe>` (for example, embedded maps or videos). |
| `target-size` | [2.5.8](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa#target-size-minimum) | Make touch targets at least 24 by 24 CSS pixels, or space them apart. |

## Extended checks

| Finding | WCAG | Fix |
|---------|------|-----|
| `pp-keyboard-trap` | [2.1.2](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa#no-keyboard-trap) | Let `Tab` and `Escape` move focus out of the widget. For modal dialogs, trap focus only while open and return focus to the trigger when closed. |
| `pp-keyboard-focus-cycle` | [2.1.2](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa#no-keyboard-trap) | Heuristic. `Tab` returned to the start without reaching the listed controls, so focus loops inside part of the page. Remove the script that moves focus back (outside an open modal dialog), and check that `tabindex` values don't skip those controls. |
| `pp-focus-not-visible` | [2.4.7](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa#focus-visible) | Remove `outline: none` without a replacement. Add a visible `:focus-visible` style with at least 3:1 contrast. |
| `pp-focus-offscreen` | [2.4.7](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa#focus-visible) | Don't leave hidden content focusable. Use `display: none`, `hidden`, or `inert` for closed menus, and show skip links on focus. |
| `pp-focus-obscured` | [2.4.11](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa#focus-not-obscured-minimum) | Add `scroll-margin-top` / `scroll-margin-bottom` matching sticky headers, cookie banners, or chat launchers so keyboard focus isn't hidden behind fixed overlays. |
| `pp-reflow-horizontal-scroll` | [1.4.10](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa#reflow) | Remove fixed widths; use `max-width: 100%`, flexible grids, and wrapping. Let wide tables scroll inside their own container. A page that's wider only because of a data table, image, map, or code isn't reported, because 1.4.10 exempts content that needs a two-dimensional layout. |
| `pp-reflow-scroll-container` | [1.4.10](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa#reflow) | A region scrolls sideways at 320 px but holds plain content, not a table, code, map, or media. Let its text and controls wrap (remove `white-space: nowrap` and fixed widths) so it fits without its own horizontal scroll bar. |
| `pp-text-clipped-at-200` | [1.4.4](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa#resize-text) | Replace fixed heights with `min-height`, avoid `overflow: hidden` on text containers, and size text in `rem`. |
| `pp-text-spacing-clipped` | [1.4.12](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa#text-spacing) | Replace fixed `height` with `min-height`, avoid `overflow: hidden` on text containers, and allow buttons, badges, and cards to wrap when line height, letter spacing, and word spacing increase. |
| `pp-forced-colors-invisible-control` | [1.4.11](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa#non-text-contrast) | Replace CSS `background-image` icons on icon-only controls with inline `<svg>` using `fill="currentColor"` (or visible text) so controls remain visible in Windows High Contrast (`forced-colors: active`). |
| `pp-motion-ignores-reduced-motion` | [2.2.2](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa#pause-stop-hide) | Give long-running motion a pause control, and wrap animations and transitions in `@media (prefers-reduced-motion: no-preference)` (or turn them off under `reduce`), which also meets 2.3.3 (AAA). |
| `pp-autoplay-video-no-controls` | [2.2.2](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa#pause-stop-hide), [1.4.2](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa#audio-control) | Add `controls`, or a visible pause button, to autoplaying video. Don't autoplay audio. Heuristic: if the page already has its own pause button, it isn't a defect. |
| `pp-page-title-missing` | [2.4.2](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa#page-titled) | Set a `<title>` for the route. In single-page apps, update `document.title` on navigation. |
| `pp-page-title-duplicate` | [2.4.2](https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa#page-titled) | Make each page's title unique, for example "Contact us – Contoso". |

## Power Pages notes

- **Code sites**: Shared layout lives in the root component or layout file (for example, `src/App.tsx` or `src/layouts/Layout.astro`), and the document language and viewport live in `index.html`.
- **Declarative sites**: Fix markup in web templates, page copy, and content snippets under `.powerpages-site/`. Theme colors usually come from the site's CSS files.
- **Out-of-the-box components**: Some markup (for example, basic forms, lists, or the sign-in page) comes from the Power Pages runtime. When a finding is in runtime markup you can't edit, report it and suggest a supported setting or CSS change instead of a source edit.
- **Design decisions**: Color, wording, and alternative text affect the brand and meaning. Propose a value and let the user confirm.
