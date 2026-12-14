'use strict';

// Coverage map and WCAG 2.2 conformance table for the accessibility audit.
//
// Which automated check can find failures of which success criterion:
//   - axe-core rules: axe-rule-criteria.json, generated from the pinned axe-core's own
//     rule metadata by scripts/build-wcag-quickref-data.js. Only rules the audit runs are
//     listed (WCAG A/AA level tags; not experimental or deprecated).
//   - Extended checks: EXTENDED_CHECK_CRITERIA below, which must match the `wcag` values
//     the modules in checks/ emit. a11y-wcag-coverage.test.js enforces both.
//
// Automated coverage is always partial. A check can prove that a criterion FAILS, but
// passing it never proves conformance (for example axe can't judge whether alt text is
// meaningful). So the best status a criterion can get is "No automated failures", and
// every criterion that isn't an observed failure goes on the manual checklist.

const AXE_RULE_CRITERIA = require('./axe-rule-criteria.json');
const { STATE_CHECKS } = require('./args');
const { CRITERIA, PRINCIPLES, criterionGuidance, inScopeCriteria, quickrefUrl } = require('./wcag-quickref');

const EXTENDED_CHECK_CRITERIA = Object.freeze({
  keyboard: Object.freeze(['2.1.2', '2.4.7', '2.4.11']),
  reflow: Object.freeze(['1.4.10']),
  zoom: Object.freeze(['1.4.4']),
  'text-spacing': Object.freeze(['1.4.12']),
  'forced-colors': Object.freeze(['1.4.11']),
  motion: Object.freeze(['1.4.2', '2.2.2']),
  titles: Object.freeze(['2.4.2']),
});

const CHECK_LABELS = Object.freeze({
  axe: 'axe-core rules',
  keyboard: 'Keyboard walk',
  reflow: 'Reflow at 320 px',
  zoom: 'Text at 200%',
  'text-spacing': 'Text spacing',
  'forced-colors': 'Forced colors',
  motion: 'Motion and autoplay',
  titles: 'Page titles',
});

// Order is precedence: a criterion takes the first status that applies.
const STATUSES = Object.freeze({
  failed: { label: 'Failed', manualReason: null },
  review: { label: 'Needs review', manualReason: 'Automated checks flagged items to verify. See the Verify findings.' },
  incomplete: { label: 'Incomplete', manualReason: "A check that covers this criterion errored, or a page or state it covers didn't load." },
  'not-tested': { label: 'Not tested', manualReason: "The checks that cover this criterion didn't run, or no page loaded." },
  'no-failures': { label: 'No automated failures', manualReason: "Automated checks found no failures, but they can't confirm everything this criterion requires." },
  manual: { label: 'Manual check', manualReason: 'No automated check covers this criterion.' },
});

const AXE_RULES_BY_SC = (() => {
  const map = new Map();
  for (const rule of AXE_RULE_CRITERIA.rules) {
    for (const sc of inScopeCriteria(rule.criteria)) {
      if (!map.has(sc)) map.set(sc, []);
      map.get(sc).push(rule.id);
    }
  }
  return map;
})();

// { axeRules: [...], checks: ['axe', 'keyboard', ...] } for one criterion.
function coverageFor(sc) {
  const axeRules = AXE_RULES_BY_SC.get(sc) || [];
  const checks = axeRules.length ? ['axe'] : [];
  for (const [check, criteria] of Object.entries(EXTENDED_CHECK_CRITERIA)) {
    if (criteria.includes(sc)) checks.push(check);
  }
  return { axeRules: [...axeRules], checks };
}

// One row per WCAG 2.2 Level A/AA criterion, in criterion order, plus counts. `report`
// is the object ReportBuilder.build() returns (checks, pages, states, violations,
// needsReview). Rows never claim conformance: see the header comment.
function buildConformance(report) {
  const ran = new Set(Array.isArray(report.checks) ? report.checks : []);
  const okPages = (report.pages || []).filter((p) => !p.error);
  const okStates = (report.states || []).filter((s) => !s.error);
  // A check only produced evidence where it actually ran: every selected check runs on
  // pages, but interaction states run only STATE_CHECKS (axe and keyboard). So a run
  // where every page failed and only a state loaded has not tested reflow, zoom, or
  // the other page-only checks.
  const executed = (k) => ran.has(k) && (okPages.length > 0 || (STATE_CHECKS.includes(k) && okStates.length > 0));
  // A check is incomplete when it errored anywhere, including on a page or state that
  // also has an `error`, or when a page or state it should have run on never loaded or
  // replayed: that page has no evidence, so other pages' clean results can't stand in
  // for it. A failed page load covers every selected check; a failed state covers only
  // the checks states run.
  const erroredChecks = new Set([...(report.pages || []), ...(report.states || [])].flatMap((p) => (p.checkErrors || []).map((e) => e.check)));
  if ((report.pages || []).some((p) => p.error)) ran.forEach((k) => erroredChecks.add(k));
  if ((report.states || []).some((s) => s.error)) STATE_CHECKS.filter((k) => ran.has(k)).forEach((k) => erroredChecks.add(k));

  const confirmed = new Map();
  const review = new Map();
  const add = (map, sc, id) => {
    if (!map.has(sc)) map.set(sc, new Set());
    map.get(sc).add(id);
  };
  for (const f of report.violations || []) {
    for (const sc of f.wcag || []) add(f.heuristic ? review : confirmed, sc, f.id);
  }
  for (const f of report.needsReview || []) {
    for (const sc of f.wcag || []) add(review, sc, f.id);
  }

  const rows = CRITERIA.map((c) => {
    const cov = coverageFor(c.sc);
    const ranChecks = cov.checks.filter(executed);
    let status;
    if (confirmed.has(c.sc)) status = 'failed';
    else if (review.has(c.sc)) status = 'review';
    else if (cov.checks.length === 0) status = 'manual';
    else if (ranChecks.length === 0) status = 'not-tested';
    else if (ranChecks.some((k) => erroredChecks.has(k))) status = 'incomplete';
    else status = 'no-failures';
    const findings = [...(confirmed.get(c.sc) || []), ...(review.get(c.sc) || [])];
    return {
      sc: c.sc,
      name: c.name,
      level: c.level,
      principle: PRINCIPLES[c.sc[0]],
      url: quickrefUrl(c.slug),
      status,
      statusLabel: STATUSES[status].label,
      coveredBy: cov.checks,
      checksRun: ranChecks,
      findings: [...new Set(findings)],
    };
  });

  const summary = Object.fromEntries(Object.keys(STATUSES).map((s) => [s, rows.filter((r) => r.status === s).length]));
  summary.total = rows.length;
  summary.automatedCoverage = rows.filter((r) => r.coveredBy.length > 0).length;
  return { rows, summary };
}

// Every criterion that isn't an observed failure, with W3C's wording and links, so the
// reviewer knows what to check by hand and why automation couldn't settle it.
function manualChecklist(conformance) {
  return conformance.rows
    .filter((r) => r.status !== 'failed')
    .map((r) => {
      const g = criterionGuidance(r.sc);
      return {
        sc: r.sc,
        name: r.name,
        level: r.level,
        principle: r.principle,
        url: r.url,
        understandingUrl: g.understandingUrl,
        requirement: g.text,
        status: r.status,
        reason: STATUSES[r.status].manualReason,
      };
    });
}

module.exports = {
  AXE_RULE_CRITERIA,
  CHECK_LABELS,
  EXTENDED_CHECK_CRITERIA,
  STATUSES,
  buildConformance,
  coverageFor,
  manualChecklist,
};
