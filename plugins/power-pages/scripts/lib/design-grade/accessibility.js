'use strict';

// WCAG 2.2 Level A and AA result for a design-eval run. The evidence comes from the /audit-accessibility engine
// (a11y-run.js runs its checks on every page and width), and the result is built with that engine's report builder,
// so findings, grouping, blocking rules, and the status of all 55 criteria match what /audit-accessibility reports.
// No judge is involved, so the result is deterministic for a given evidence file. It is reported next to the design
// grade and never changes the design verdict.

const { ReportBuilder, isBlocking } = require('../a11y/report');
const { groupOf, GROUPS } = require('../a11y/review-data');
const { analyzeTitles } = require('../a11y/checks/titles');
const { CHECK_LABELS } = require('../a11y/wcag-coverage');
const { QUICKREF } = require('../a11y/wcag-quickref');
const { PINNED } = require('../a11y/deps');
const { CHECKS } = require('./a11y-run');

const IMPACTS = ['critical', 'serious', 'moderate', 'minor'];
const FAIL_ON = ['critical', 'serious'];
const VIEWPORTS = ['desktop', 'mobile'];
const MAX_INSTANCES = 12;

// Which check produced a finding (the same prefixes as the engine's checkForFinding).
function checkOf(f) {
  if (f.source === 'axe') return 'axe';
  const id = f.id || '';
  if (id.startsWith('pp-keyboard-') || id.startsWith('pp-focus-')) return 'keyboard';
  if (id.startsWith('pp-text-clipped-')) return 'zoom';
  if (id.startsWith('pp-reflow-') || id.startsWith('pp-target-size-')) return 'reflow';
  if (id.startsWith('pp-motion-') || id.startsWith('pp-autoplay-')) return 'motion';
  if (id.startsWith('pp-page-title-')) return 'titles';
  if (id.startsWith('pp-text-spacing-')) return 'text-spacing';
  if (id.startsWith('pp-forced-colors-')) return 'forced-colors';
  return null;
}

function toFinding(f) {
  const occ = f.nodes.flatMap((n) => n.occurrences.map((o) => ({ route: o.route, viewport: o.viewport, target: n.target, detail: n.summary || n.html || '' })));
  const check = checkOf(f);
  return {
    key: `${f.kind}:${f.id}`,
    rule: f.id,
    source: check === 'axe' ? 'axe-core' : (CHECK_LABELS[check] || 'extended check'),
    kind: f.kind,
    group: groupOf(f),
    blocking: isBlocking(f),
    heuristic: f.heuristic,
    bestPractice: f.bestPractice,
    title: f.description,
    helpUrl: f.helpUrl || null,
    impact: f.impact,
    criteria: f.wcag,
    routes: [...new Set(occ.map((o) => o.route))],
    viewports: [...new Set(occ.map((o) => o.viewport))],
    count: occ.length,
    instances: occ.slice(0, MAX_INSTANCES),
  };
}

function buildAccessibility(evidence) {
  const builder = new ReportBuilder({
    baseUrl: evidence.baseUrl || null, viewports: VIEWPORTS, checks: [...CHECKS], bestPractice: true,
    tool: { name: 'power-pages a11y engine (design-eval)', axeVersion: null },
  });
  const missing = [];
  const titles = [];
  const titledPaths = new Set();
  for (const p of evidence.pages || []) {
    for (const vp of VIEWPORTS) {
      const run = (p.a11yAudit || {})[vp];
      const loadError = ((p.viewports || {})[vp] || {}).error || null;
      // The audit entry is created when the first checks start, so a page that failed later still has one.
      if (!run || loadError) {
        builder.addPage({ route: p.route, viewport: vp, url: p.route, error: loadError || 'the accessibility checks did not run' });
        missing.push(`${p.route} ${vp}: ${loadError ? 'the page did not load' : 'the accessibility checks did not run'}`);
        continue;
      }
      if (run.axeVersion) builder.meta.tool.axeVersion = run.axeVersion;
      builder.addPage({ route: p.route, viewport: vp, url: p.route, title: run.title || null, checkErrors: run.checkErrors || [] });
      builder.addFindings(run.findings || [], { route: p.route, viewport: vp });
      for (const e of run.checkErrors || []) missing.push(`${p.route} ${vp}: ${CHECK_LABELS[e.check] || e.check} (${e.message})`);
    }
    for (const e of p.collectionErrors || []) if (/^a11y-(motion|checks)$/.test(e.step)) missing.push(`${p.route} ${e.viewport}: ${e.step} failed (${e.error})`);
    // Titles are compared once per path: the same path seen as another user is the same page, not a duplicate title.
    const title = ((p.a11yAudit || {}).desktop || {}).title;
    const pathKey = p.path || p.route;
    if (title !== undefined && !titledPaths.has(pathKey)) { titledPaths.add(pathKey); titles.push({ route: p.route, title }); }
  }
  // axe ran on the same pages, and its document-title rule already reports an empty <title>.
  for (const { route, finding } of analyzeTitles(titles, { includeMissing: false })) builder.addFindings([finding], { route, viewport: 'desktop' });
  const report = builder.build();

  const all = [...report.violations, ...report.needsReview].map(toFinding);
  const findings = all.filter((f) => f.group !== 'best-practice');
  const bestPractice = all.filter((f) => f.group === 'best-practice');
  const wcagViolations = findings.filter((f) => f.kind === 'violation');
  const counts = Object.fromEntries(IMPACTS.map((i) => [i, wcagViolations.filter((f) => f.impact === i).length]));
  const groups = Object.fromEntries(Object.keys(GROUPS).map((g) => [g, all.filter((f) => f.group === g).length]));
  const blocking = findings.filter((f) => f.blocking);
  const criteria = report.conformance.rows.map((r) => ({
    id: r.sc, name: r.name, level: r.level, url: r.url, status: r.status, statusLabel: r.statusLabel,
    testedBy: r.coveredBy.map((c) => CHECK_LABELS[c] || c), findings: r.findings,
  }));
  const failedCriteria = criteria.filter((c) => c.status === 'failed').length;
  const result = blocking.length ? 'fail' : missing.length ? 'incomplete' : 'pass';
  const axeVersion = report.tool.axeVersion;
  const engineAxe = PINNED['axe-core'];
  const versionNote = axeVersion && axeVersion !== engineAxe
    ? ` Checked with axe-core ${axeVersion}, not ${engineAxe} as /audit-accessibility uses, so results can differ.`
    : '';
  const reviewCount = groups.verify;
  return {
    standard: 'WCAG 2.2 Level AA',
    source: QUICKREF.url,
    engine: { name: '/audit-accessibility', axeVersion, engineAxeVersion: engineAxe, matchesAudit: !axeVersion || axeVersion === engineAxe },
    failOn: FAIL_ON,
    result,
    summary: (result === 'fail'
      ? `Fails WCAG 2.2 AA automated checks: ${blocking.length} critical or serious violation(s) across ${failedCriteria} success criteria.`
      : result === 'incomplete'
        ? `No critical or serious violation, but ${missing.length} check(s) could not run, so the result is incomplete.`
        : `Passes WCAG 2.2 AA automated checks: no critical or serious violation.${reviewCount ? ` ${reviewCount} finding(s) to verify.` : ''}`) + versionNote,
    counts,
    groups,
    criteriaCounts: report.conformance.summary,
    criteria,
    findings,
    bestPractice,
    coverage: { complete: missing.length === 0, missing: [...new Set(missing)] },
    checks: CHECKS.map((c) => CHECK_LABELS[c] || c),
  };
}

module.exports = { buildAccessibility, FAIL_ON };
