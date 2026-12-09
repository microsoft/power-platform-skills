'use strict';

// Single source of truth for the WCAG success criteria the accessibility audit reports
// against, and for the guidance every report links to:
//
//   W3C "How to Meet WCAG (Quick Reference)", WCAG 2.2, Levels A and AA
//   https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa
//
// The quickref's `levels` parameter lists the levels to HIDE: its script checks every
// level box, then unchecks the ones named in the URL. So `levels=aaa` is the A + AA view,
// which is exactly the audit's conformance target. Reports cite the URL verbatim, and
// `<QUICKREF_URL>#<slug>` deep-links to one criterion with that filter applied.
//
// The data lives in wcag-quickref-data.json, generated from a saved copy of that page by
// scripts/build-wcag-quickref-data.js (see its header to refresh it). It holds the 55
// criteria whose data-versions include 2.2 at Level A or AA, with W3C's official wording,
// Understanding link, sufficient techniques, and documented failures. 4.1.1 Parsing is
// absent on purpose: WCAG 2.2 made it obsolete, so a tool tag for it is not a WCAG 2.2
// failure. W3C text is reproduced under the W3C Document License (data.source.license).

const DATA = require('./wcag-quickref-data.json');

const QUICKREF_URL = DATA.source.url;

const QUICKREF = Object.freeze({
  title: DATA.source.title,
  url: QUICKREF_URL,
  version: DATA.source.version,
  levels: Object.freeze([...DATA.source.levels]),
});

const SOURCE = Object.freeze({ ...DATA.source, levels: Object.freeze([...DATA.source.levels]) });

// WCAG 2.2's four principles, keyed by the first digit of a criterion number.
const PRINCIPLES = Object.freeze({ 1: 'Perceivable', 2: 'Operable', 3: 'Understandable', 4: 'Robust' });

const CRITERIA = Object.freeze(DATA.criteria.map(({ sc, slug, name, level }) => Object.freeze({ sc, slug, name, level })));
const BY_SC = new Map(DATA.criteria.map((c) => [c.sc, c]));

function quickrefUrl(slug) {
  return slug ? `${QUICKREF_URL}#${slug}` : QUICKREF_URL;
}

// { sc, name, level, url } for an in-scope criterion, or null for anything the
// quickref's WCAG 2.2 A/AA view does not list (AAA, obsolete 4.1.1, typos).
function criterionRef(sc) {
  const c = BY_SC.get(String(sc));
  return c ? { sc: c.sc, name: c.name, level: c.level, url: quickrefUrl(c.slug) } : null;
}

// W3C guidance for one criterion: official wording, Understanding page, and the
// sufficient techniques and documented failures the quickref lists. Null when out of scope.
function criterionGuidance(sc) {
  const c = BY_SC.get(String(sc));
  if (!c) return null;
  return {
    ...criterionRef(sc),
    principle: PRINCIPLES[c.sc[0]],
    text: c.text,
    understandingUrl: c.understandingUrl,
    sufficient: c.sufficient.map((t) => ({ ...t })),
    failures: c.failures.map((t) => ({ ...t })),
  };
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
  PRINCIPLES,
  QUICKREF,
  QUICKREF_URL,
  SOURCE,
  criteriaRefs,
  criterionGuidance,
  criterionRef,
  inScopeCriteria,
  isInScope,
  quickrefUrl,
};