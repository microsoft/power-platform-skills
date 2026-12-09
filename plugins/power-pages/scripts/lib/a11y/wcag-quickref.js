'use strict';

// Single source of truth for which WCAG success criteria the accessibility audit
// reports against, and where every report links for guidance:
//
//   W3C "How to Meet WCAG (Quick Reference)", WCAG 2.2, Levels A and AA
//   https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa
//
// The quickref's `levels` parameter lists the levels to HIDE: its script checks every
// level box, then unchecks the ones named in the URL. So `levels=aaa` is the A + AA
// view, which is exactly the audit's conformance target. Keep the URL byte-for-byte as
// above; reports cite it verbatim.
//
// Each success criterion on that page is an
//   <article id="<slug>" class="sc-wrapper ... filter-levels-<a|aa|aaa>" data-versions="2.0 2.1 2.2 ">
//     <h4><strong>1.1.1</strong> <span>Non-text Content</span></h4>
// so `<QUICKREF_URL>#<slug>` deep-links to one criterion with the A + AA filter applied.
//
// CRITERIA lists every criterion whose data-versions includes 2.2 and whose level is A
// or AA: 55 rows. 4.1.1 Parsing is absent on purpose; WCAG 2.2 made it obsolete, so a
// tool tag for it is not a WCAG 2.2 failure. To refresh after a W3C errata, re-read the
// page above and regenerate the rows in criterion order; wcag-quickref.test.js pins the
// count and shape.

const QUICKREF_URL = 'https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa';

const QUICKREF = Object.freeze({
  title: 'How to Meet WCAG (Quick Reference)',
  url: QUICKREF_URL,
  version: '2.2',
  levels: Object.freeze(['A', 'AA']),
});

// [criterion, quickref anchor, name, level]
const ROWS = [
  ['1.1.1', 'non-text-content', 'Non-text Content', 'A'],
  ['1.2.1', 'audio-only-and-video-only-prerecorded', 'Audio-only and Video-only (Prerecorded)', 'A'],
  ['1.2.2', 'captions-prerecorded', 'Captions (Prerecorded)', 'A'],
  ['1.2.3', 'audio-description-or-media-alternative-prerecorded', 'Audio Description or Media Alternative (Prerecorded)', 'A'],
  ['1.2.4', 'captions-live', 'Captions (Live)', 'AA'],
  ['1.2.5', 'audio-description-prerecorded', 'Audio Description (Prerecorded)', 'AA'],
  ['1.3.1', 'info-and-relationships', 'Info and Relationships', 'A'],
  ['1.3.2', 'meaningful-sequence', 'Meaningful Sequence', 'A'],
  ['1.3.3', 'sensory-characteristics', 'Sensory Characteristics', 'A'],
  ['1.3.4', 'orientation', 'Orientation', 'AA'],
  ['1.3.5', 'identify-input-purpose', 'Identify Input Purpose', 'AA'],
  ['1.4.1', 'use-of-color', 'Use of Color', 'A'],
  ['1.4.2', 'audio-control', 'Audio Control', 'A'],
  ['1.4.3', 'contrast-minimum', 'Contrast (Minimum)', 'AA'],
  ['1.4.4', 'resize-text', 'Resize Text', 'AA'],
  ['1.4.5', 'images-of-text', 'Images of Text', 'AA'],
  ['1.4.10', 'reflow', 'Reflow', 'AA'],
  ['1.4.11', 'non-text-contrast', 'Non-text Contrast', 'AA'],
  ['1.4.12', 'text-spacing', 'Text Spacing', 'AA'],
  ['1.4.13', 'content-on-hover-or-focus', 'Content on Hover or Focus', 'AA'],
  ['2.1.1', 'keyboard', 'Keyboard', 'A'],
  ['2.1.2', 'no-keyboard-trap', 'No Keyboard Trap', 'A'],
  ['2.1.4', 'character-key-shortcuts', 'Character Key Shortcuts', 'A'],
  ['2.2.1', 'timing-adjustable', 'Timing Adjustable', 'A'],
  ['2.2.2', 'pause-stop-hide', 'Pause, Stop, Hide', 'A'],
  ['2.3.1', 'three-flashes-or-below-threshold', 'Three Flashes or Below Threshold', 'A'],
  ['2.4.1', 'bypass-blocks', 'Bypass Blocks', 'A'],
  ['2.4.2', 'page-titled', 'Page Titled', 'A'],
  ['2.4.3', 'focus-order', 'Focus Order', 'A'],
  ['2.4.4', 'link-purpose-in-context', 'Link Purpose (In Context)', 'A'],
  ['2.4.5', 'multiple-ways', 'Multiple Ways', 'AA'],
  ['2.4.6', 'headings-and-labels', 'Headings and Labels', 'AA'],
  ['2.4.7', 'focus-visible', 'Focus Visible', 'AA'],
  ['2.4.11', 'focus-not-obscured-minimum', 'Focus Not Obscured (Minimum)', 'AA'],
  ['2.5.1', 'pointer-gestures', 'Pointer Gestures', 'A'],
  ['2.5.2', 'pointer-cancellation', 'Pointer Cancellation', 'A'],
  ['2.5.3', 'label-in-name', 'Label in Name', 'A'],
  ['2.5.4', 'motion-actuation', 'Motion Actuation', 'A'],
  ['2.5.7', 'dragging-movements', 'Dragging Movements', 'AA'],
  ['2.5.8', 'target-size-minimum', 'Target Size (Minimum)', 'AA'],
  ['3.1.1', 'language-of-page', 'Language of Page', 'A'],
  ['3.1.2', 'language-of-parts', 'Language of Parts', 'AA'],
  ['3.2.1', 'on-focus', 'On Focus', 'A'],
  ['3.2.2', 'on-input', 'On Input', 'A'],
  ['3.2.3', 'consistent-navigation', 'Consistent Navigation', 'AA'],
  ['3.2.4', 'consistent-identification', 'Consistent Identification', 'AA'],
  ['3.2.6', 'consistent-help', 'Consistent Help', 'A'],
  ['3.3.1', 'error-identification', 'Error Identification', 'A'],
  ['3.3.2', 'labels-or-instructions', 'Labels or Instructions', 'A'],
  ['3.3.3', 'error-suggestion', 'Error Suggestion', 'AA'],
  ['3.3.4', 'error-prevention-legal-financial-data', 'Error Prevention (Legal, Financial, Data)', 'AA'],
  ['3.3.7', 'redundant-entry', 'Redundant Entry', 'A'],
  ['3.3.8', 'accessible-authentication-minimum', 'Accessible Authentication (Minimum)', 'AA'],
  ['4.1.2', 'name-role-value', 'Name, Role, Value', 'A'],
  ['4.1.3', 'status-messages', 'Status Messages', 'AA'],
];

const CRITERIA = Object.freeze(ROWS.map(([sc, slug, name, level]) => Object.freeze({ sc, slug, name, level })));
const BY_SC = new Map(CRITERIA.map((c) => [c.sc, c]));

function quickrefUrl(slug) {
  return slug ? `${QUICKREF_URL}#${slug}` : QUICKREF_URL;
}

// { sc, name, level, url } for an in-scope criterion, or null for anything the
// quickref's WCAG 2.2 A/AA view does not list (AAA, obsolete 4.1.1, typos).
function criterionRef(sc) {
  const c = BY_SC.get(String(sc));
  return c ? { sc: c.sc, name: c.name, level: c.level, url: quickrefUrl(c.slug) } : null;
}

function isInScope(sc) {
  return BY_SC.has(String(sc));
}

// Keeps only in-scope criteria, preserving order and dropping duplicates.
function inScopeCriteria(list = []) {
  return [...new Set((list || []).map(String))].filter(isInScope);
}

function criteriaRefs(list = []) {
  return inScopeCriteria(list).map(criterionRef);
}

module.exports = {
  CRITERIA,
  QUICKREF,
  QUICKREF_URL,
  criteriaRefs,
  criterionRef,
  inScopeCriteria,
  isInScope,
  quickrefUrl,
};