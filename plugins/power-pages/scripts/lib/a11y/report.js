'use strict';

// Common finding shape, aggregation, and exit-code policy for the accessibility audit.
//
// Every source (axe or an extended check) produces findings shaped like:
//   { id, source: 'axe'|'extended', kind: 'violation'|'needsReview', impact,
//     wcag: ['1.4.3'], bestPractice, heuristic, description, helpUrl,
//     nodes: [{ target, html, summary }] }
// The report groups by rule id and then by node (selector + markup + summary) so a
// header defect repeated on 25 pages appears once with 25 occurrences instead of 25
// separate findings.
//
// `wcag` only ever holds criteria listed in the W3C WCAG 2.2 A/AA quick reference
// (wcag-quickref.js). build() adds `wcagRefs` (number, name, level, quickref link) to
// every finding and `wcagReference` to the report, so every artifact derived from
// the JSON can cite that page.

const { EXIT } = require('./args');
const { QUICKREF, criteriaRefs, criterionRef, inScopeCriteria } = require('./wcag-quickref');
const { buildConformance } = require('./wcag-coverage');

const IMPACT_ORDER = Object.freeze(['critical', 'serious', 'moderate', 'minor']);

// A criterion outside the quickref's WCAG 2.2 A/AA view (AAA, or 4.1.1, which 2.2 made
// obsolete) is not a conformance failure for this audit, so it is dropped here; a
// finding left with no criterion is best practice. Guidance links default to the
// quickref entry for the first criterion.
function makeFinding({ id, impact, wcag = [], heuristic = false, bestPractice, description, helpUrl, nodes = [], kind = 'violation' }) {
  const criteria = inScopeCriteria(wcag);
  const first = criterionRef(criteria[0]);
  return {
    id,
    source: 'extended',
    kind,
    impact,
    wcag: criteria,
    bestPractice: bestPractice === undefined ? criteria.length === 0 : bestPractice,
    heuristic,
    description,
    helpUrl: helpUrl === undefined ? (first ? first.url : null) : helpUrl,
    nodes,
  };
}

// Blocking = the kind of issue the skill should insist on fixing. Best-practice and
// heuristic findings are still reported, but heuristics can false-positive (focus
// styling, clipped text) and best-practice rules are not WCAG conformance failures,
// so neither fails the run on its own.
function isBlocking(finding) {
  return finding.kind === 'violation'
    && (finding.impact === 'critical' || finding.impact === 'serious')
    && !finding.bestPractice
    && !finding.heuristic;
}

class ReportBuilder {
  constructor({ baseUrl, viewports, checks, bestPractice, tool }) {
    this.meta = { baseUrl, viewports, checks, bestPractice, tool, startedAt: new Date().toISOString() };
    this.pages = [];
    // Page identities for counting, kept out of the output: `route` is query-redacted,
    // so /case?id=1 and /case?id=2 share one route but are two audited pages. The key
    // is the full URL, which must never be written to the report.
    this.pageKeys = [];
    this.states = [];
    this.rules = new Map();
  }

  addPage({ route, viewport, state = null, url, title = null, status = null, error = null, checkErrors = [], blockedRequests = null, key = null }) {
    this.pages.push({ route, viewport, state, url, title, status, error, checkErrors, blockedRequests });
    this.pageKeys.push(key || route);
  }

  // submittedRequests lists the writes a consented state's submit step was allowed to
  // send (null when the state wasn't consented), so the user can see what changed.
  addState({ label, route, viewport, error = null, checkErrors = [], blockedRequests = null, formSubmitAllowed = false, submittedRequests = null }) {
    this.states.push({ label, route, viewport, formSubmitAllowed, error, checkErrors, blockedRequests, submittedRequests });
  }

  addFindings(findings, { route, viewport, state = null }) {
    for (const f of findings) {
      const key = `${f.kind}:${f.id}`;
      let rule = this.rules.get(key);
      if (!rule) {
        rule = {
          id: f.id, source: f.source, kind: f.kind, impact: f.impact, wcag: [...f.wcag],
          bestPractice: f.bestPractice, heuristic: f.heuristic, description: f.description,
          helpUrl: f.helpUrl, nodes: new Map(),
        };
        this.rules.set(key, rule);
      }
      // A rule's impact can differ per node in axe; keep the most severe one seen.
      if (IMPACT_ORDER.indexOf(f.impact) < IMPACT_ORDER.indexOf(rule.impact)) rule.impact = f.impact;
      // Some extended rules derive their criteria per element (motion: an unmuted
      // video maps to 1.4.2, a long one to 2.2.2), so the first occurrence does not
      // speak for the whole rule. Union them so no criterion is dropped.
      for (const c of f.wcag) if (!rule.wcag.includes(c)) rule.wcag.push(c);
      // A rule is best practice only if every occurrence is; one WCAG-mapped
      // occurrence makes it a conformance issue.
      if (!f.bestPractice) rule.bestPractice = false;
      const nodes = f.nodes.length ? f.nodes : [{ target: '(page)', html: '', summary: '' }];
      for (const n of nodes) {
        // Keyed on the markup and summary as well as the selector: a positional
        // selector such as "main > p:nth-of-type(2)" names different elements on
        // different routes, and merging them would hide all but the first one's
        // evidence. A shared header/footer element has identical markup on every
        // page, so it still collapses into one node with many occurrences.
        const nodeKey = JSON.stringify([n.target, n.html || '', n.summary || '']);
        let node = rule.nodes.get(nodeKey);
        if (!node) {
          node = { target: n.target, html: n.html, summary: n.summary, occurrences: [] };
          if (n.runtimeOwned) node.runtimeOwned = true;
          rule.nodes.set(nodeKey, node);
        } else if (n.runtimeOwned) {
          node.runtimeOwned = true;
        }
        node.occurrences.push({ route, viewport, state });
      }
    }
  }

  build({ crawl = null, extra = {} } = {}) {
    const findings = [...this.rules.values()]
      .map((r) => ({ ...r, wcagRefs: criteriaRefs(r.wcag), nodes: [...r.nodes.values()] }))
      .sort((a, b) => (IMPACT_ORDER.indexOf(a.impact) - IMPACT_ORDER.indexOf(b.impact)) || a.id.localeCompare(b.id));

    const violations = findings.filter((f) => f.kind === 'violation');
    const needsReview = findings.filter((f) => f.kind === 'needsReview');
    const byImpact = Object.fromEntries(IMPACT_ORDER.map((i) => [i, violations.filter((f) => f.impact === i).length]));
    const blocking = violations.filter(isBlocking).length;
    // `pages` has one entry per route and layout, so 12 routes on desktop + mobile is
    // 24 entries. pagesAudited counts routes that loaded on at least one layout, which
    // is what "N pages" means to a reader; pageLayoutsAudited keeps the per-layout
    // count, and pageErrors counts failed loads (one per route and layout).
    const okPages = this.pages.filter((p) => !p.error);
    const okPageKeys = this.pageKeys.filter((k, i) => !this.pages[i].error);
    const pageErrors = this.pages.length - okPages.length;
    const states = this.states;
    const stateErrors = states.filter((s) => s.error).length;
    const checkErrors = [...this.pages, ...states].reduce((n, p) => n + (p.checkErrors || []).length, 0);
    const blockedRequests = [...this.pages, ...states].reduce((n, s) => n + (s.blockedRequests ? s.blockedRequests.count : 0), 0);

    const report = {
      ...this.meta,
      ...extra,
      wcagReference: { ...QUICKREF, levels: [...QUICKREF.levels] },
      finishedAt: new Date().toISOString(),
      summary: {
        pagesAudited: new Set(okPageKeys).size,
        pageLayoutsAudited: okPages.length,
        pageErrors,
        statesAudited: states.length - stateErrors,
        stateErrors,
        checkErrors,
        blockedRequests,
        violations: violations.length,
        blocking,
        needsReview: needsReview.length,
        byImpact,
      },
      pages: this.pages,
      states,
      crawl,
      violations,
      needsReview,
    };
    // Status of all 55 WCAG 2.2 A/AA criteria, so every artifact built from this JSON
    // covers the whole standard, not only the criteria that had findings.
    report.conformance = buildConformance(report);
    return report;
  }
}

// An incomplete audit takes priority over violations: a page or state that never
// rendered, or a check that errored, was not audited, so a "pass" or a violation
// count would both misrepresent coverage. The skill still reads summary.blocking
// from the report, so violations found on the pages that did run are not lost.
// Blocked requests (summary.blockedRequests) are the safety guard working as
// designed, not a failure, so they do not change the exit code.
function exitCodeFor(report) {
  const s = report.summary;
  if (s.pageErrors > 0 || s.stateErrors > 0 || s.checkErrors > 0) return EXIT.LOAD_FAILURE;
  if (s.blocking > 0) return EXIT.VIOLATIONS;
  return EXIT.PASS;
}

// Maps a finding back to the audit check that produces it so diffReports() never
// claims a baseline violation is "fixed" when the current run omitted that check.
function checkForFinding(finding) {
  if (!finding) return null;
  if (finding.source === 'axe') return 'axe';
  const id = finding.id || '';
  if (id.startsWith('pp-keyboard-') || id.startsWith('pp-focus-')) return 'keyboard';
  if (id.startsWith('pp-text-clipped-')) return 'zoom';
  if (id.startsWith('pp-reflow-') || id.startsWith('pp-target-size-')) return 'reflow';
  if (id.startsWith('pp-motion-') || id.startsWith('pp-autoplay-')) return 'motion';
  if (id.startsWith('pp-page-title-')) return 'titles';
  if (id.startsWith('pp-text-spacing-')) return 'text-spacing';
  if (id.startsWith('pp-forced-colors-')) return 'forced-colors';
  return null;
}

// Deterministic diff between a current audit report and a previous baseline report.
// Matches violations by (rule id, selector target, route, viewport, state) so Phase 7
// re-audits and CI regression checks get exact Fixed / Remaining / Regressed / Unverified
// lists. A missing baseline violation is only classified as "fixed" when the current run
// actually audited that route/viewport (or state) without errors and ran the producing
// check; otherwise it is reported as "unverified" so partial or errored re-audits never
// falsely claim a fix.
function diffReports(current, baseline) {
  const flatten = (rep, list = 'violations') => {
    const map = new Map();
    for (const v of (rep && rep[list]) || []) {
      for (const n of v.nodes || []) {
        for (const o of n.occurrences || []) {
          const key = JSON.stringify([v.id, n.target, o.route, o.viewport, o.state || null]);
          if (!map.has(key)) {
            map.set(key, {
              id: v.id,
              source: v.source || null,
              impact: v.impact,
              wcag: v.wcag || [],
              blocking: isBlocking(v),
              bestPractice: Boolean(v.bestPractice),
              target: n.target,
              route: o.route,
              viewport: o.viewport,
              state: o.state || null,
            });
          }
        }
      }
    }
    return map;
  };

  const curPages = new Map();
  for (const p of (current && current.pages) || []) {
    curPages.set(JSON.stringify([p.route, p.viewport]), p);
  }
  const curStates = new Map();
  for (const st of (current && current.states) || []) {
    curStates.set(JSON.stringify([st.route, st.viewport, st.label]), st);
  }
  // ReportBuilder writes `checks` and `bestPractice` at the report's top level. A
  // report without `checks` (hand-built or older) is treated as having run nothing
  // we can vouch for, so its absences stay unverified rather than "fixed".
  const curChecks = current && Array.isArray(current.checks) ? new Set(current.checks) : null;
  const curBestPractice = !(current && current.bestPractice === false);
  // A baseline violation that is now an axe "needs review" item (for example,
  // contrast over a background image became indeterminate) was not resolved.
  const curReview = flatten(current, 'needsReview');

  const isVerifiedAbsence = (item, key) => {
    const entry = item.state
      ? curStates.get(JSON.stringify([item.route, item.viewport, item.state]))
      : curPages.get(JSON.stringify([item.route, item.viewport]));
    if (!entry || entry.error) return false;
    if (curReview.has(key)) return false;
    const check = checkForFinding(item);
    if (!curChecks || (check && !curChecks.has(check))) return false;
    // --no-best-practice drops axe's best-practice rules, so their absence proves nothing.
    if (check === 'axe' && item.bestPractice && !curBestPractice) return false;
    const errs = entry.checkErrors || [];
    if (errs.length > 0 && (!check || errs.some((e) => e.check === check))) return false;
    return true;
  };

  const cur = flatten(current);
  const base = flatten(baseline);
  const fixed = [];
  const remaining = [];
  const regressed = [];
  const unverified = [];

  for (const [k, item] of base.entries()) {
    const { source: _source, bestPractice: _bp, ...publicItem } = item;
    if (cur.has(k)) remaining.push(publicItem);
    else if (isVerifiedAbsence(item, k)) fixed.push(publicItem);
    else unverified.push(publicItem);
  }
  for (const [k, item] of cur.entries()) {
    if (!base.has(k)) {
      const { source: _source, bestPractice: _bp, ...publicItem } = item;
      regressed.push(publicItem);
    }
  }

  return {
    baselineFinishedAt: (baseline && baseline.finishedAt) || null,
    summary: {
      fixed: fixed.length,
      remaining: remaining.length,
      regressed: regressed.length,
      unverified: unverified.length,
    },
    fixed,
    remaining,
    regressed,
    unverified,
  };
}

module.exports = {
  IMPACT_ORDER,
  ReportBuilder,
  diffReports,
  exitCodeFor,
  isBlocking,
  makeFinding,
};
