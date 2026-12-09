const assert = require('node:assert/strict');
const test = require('node:test');

const { EXIT } = require('../lib/a11y/args');
const { ReportBuilder, diffReports, exitCodeFor, isBlocking, makeFinding } = require('../lib/a11y/report');
const { renderHtmlReport } = require('../lib/a11y/html-report');

const builder = () => new ReportBuilder({ baseUrl: 'http://localhost:5173/', viewports: ['desktop', 'mobile'], checks: ['axe'], bestPractice: true, tool: { name: 't' } });

test('makeFinding infers bestPractice from missing WCAG criteria', () => {
  assert.equal(makeFinding({ id: 'x', impact: 'minor', description: 'd' }).bestPractice, true);
  assert.equal(makeFinding({ id: 'x', impact: 'minor', wcag: ['1.1.1'], description: 'd' }).bestPractice, false);
  assert.equal(makeFinding({ id: 'x', impact: 'minor', description: 'd' }).source, 'extended');
});

test('isBlocking only counts critical/serious WCAG violations that are not heuristic', () => {
  const base = { kind: 'violation', impact: 'serious', bestPractice: false, heuristic: false };
  assert.equal(isBlocking(base), true);
  assert.equal(isBlocking({ ...base, impact: 'critical' }), true);
  assert.equal(isBlocking({ ...base, impact: 'moderate' }), false);
  assert.equal(isBlocking({ ...base, bestPractice: true }), false);
  assert.equal(isBlocking({ ...base, heuristic: true }), false);
  assert.equal(isBlocking({ ...base, kind: 'needsReview' }), false);
});

test('ReportBuilder groups by rule then node and records every occurrence', () => {
  const b = builder();
  const contrast = (impact) => ({ id: 'color-contrast', source: 'axe', kind: 'violation', impact, wcag: ['1.4.3'], bestPractice: false, heuristic: false, description: 'c', helpUrl: null, nodes: [{ target: 'header a', html: '<a>', summary: 's' }] });
  b.addPage({ route: '/', viewport: 'desktop', url: 'u' });
  b.addFindings([contrast('moderate')], { route: '/', viewport: 'desktop' });
  b.addFindings([contrast('serious')], { route: '/about', viewport: 'mobile' });
  b.addFindings([makeFinding({ id: 'pp-page-title-missing', impact: 'serious', wcag: ['2.4.2'], description: 'd' })], { route: '/x', viewport: 'desktop' });
  b.addFindings([{ ...contrast('serious'), kind: 'needsReview' }], { route: '/', viewport: 'desktop', state: 'Menu open' });

  const report = b.build({ crawl: { queued: 1 } });
  assert.equal(report.violations.length, 2);
  assert.equal(report.needsReview.length, 1);
  const c = report.violations.find((v) => v.id === 'color-contrast');
  assert.equal(c.impact, 'serious', 'keeps the most severe impact');
  assert.equal(c.nodes.length, 1);
  assert.deepEqual(c.nodes[0].occurrences, [
    { route: '/', viewport: 'desktop', state: null },
    { route: '/about', viewport: 'mobile', state: null },
  ]);
  const t = report.violations.find((v) => v.id === 'pp-page-title-missing');
  assert.equal(t.nodes[0].target, '(page)', 'nodeless findings get a page placeholder');
  assert.equal(report.needsReview[0].nodes[0].occurrences[0].state, 'Menu open');
  assert.deepEqual(report.summary, {
    pagesAudited: 1, pageLayoutsAudited: 1, pageErrors: 0, statesAudited: 0, stateErrors: 0, checkErrors: 0, blockedRequests: 0,
    violations: 2, blocking: 2, needsReview: 1,
    byImpact: { critical: 0, serious: 2, moderate: 0, minor: 0 },
  });
  assert.deepEqual(report.crawl, { queued: 1 });
});

test('ReportBuilder counts pages by route, not by route and layout', () => {
  const b = builder();
  for (const route of ['/', '/about']) {
    for (const viewport of ['desktop', 'mobile']) b.addPage({ route, viewport, url: 'u' });
  }
  b.addPage({ route: '/contact', viewport: 'desktop', url: 'u' });
  b.addPage({ route: '/contact', viewport: 'mobile', url: 'u', error: 'HTTP 500' });
  b.addPage({ route: '/broken', viewport: 'desktop', url: 'u', error: 'HTTP 500' });
  const { summary } = b.build();
  assert.equal(summary.pagesAudited, 3, '/, /about, and /contact loaded on at least one layout');
  assert.equal(summary.pageLayoutsAudited, 5);
  assert.equal(summary.pageErrors, 2);
});

test('ReportBuilder keeps different elements that share a positional selector apart', () => {
  const b = builder();
  const finding = (html) => makeFinding({ id: 'pp-text-clipped-at-200', impact: 'serious', wcag: ['1.4.4'], description: 'd', nodes: [{ target: 'main > p:nth-of-type(2)', html, summary: 's' }] });
  b.addFindings([finding('<p>Our services</p>')], { route: '/about', viewport: 'desktop' });
  b.addFindings([finding('<p>Opening hours</p>')], { route: '/contact', viewport: 'desktop' });
  b.addFindings([finding('<p>Our services</p>')], { route: '/about', viewport: 'mobile' });
  const [f] = b.build().violations;
  assert.equal(f.nodes.length, 2);
  assert.deepEqual(f.nodes.map((n) => [n.html, n.occurrences.length]), [['<p>Our services</p>', 2], ['<p>Opening hours</p>', 1]]);
});

test('exitCodeFor puts incomplete audits ahead of violations', () => {
  const s = (o) => ({ summary: { pageErrors: 0, stateErrors: 0, checkErrors: 0, blocking: 0, ...o } });
  assert.equal(exitCodeFor(s({})), EXIT.PASS);
  assert.equal(exitCodeFor(s({ blocking: 3 })), EXIT.VIOLATIONS);
  assert.equal(exitCodeFor(s({ blocking: 3, pageErrors: 1 })), EXIT.LOAD_FAILURE);
  assert.equal(exitCodeFor(s({ stateErrors: 1 })), EXIT.LOAD_FAILURE);
  assert.equal(exitCodeFor(s({ blocking: 3, checkErrors: 1 })), EXIT.LOAD_FAILURE);
  assert.equal(exitCodeFor(s({ blockedRequests: 4 })), EXIT.PASS, 'the safety guard working is not a failure');
});

test('check errors from pages and states make the audit incomplete', () => {
  const b = builder();
  b.addPage({ route: '/', viewport: 'desktop', url: 'u', checkErrors: [{ check: 'zoom', message: 'boom' }] });
  b.addState({ label: 'Menu', route: '/', viewport: 'desktop', checkErrors: [{ check: 'keyboard', message: 'boom' }], blockedRequests: { count: 2, requests: [] } });
  b.addState({ label: 'Dialog', route: '/', viewport: 'desktop' });
  const report = b.build();
  assert.equal(report.summary.checkErrors, 2);
  assert.equal(report.summary.statesAudited, 2);
  assert.equal(report.summary.blockedRequests, 2);
  assert.deepEqual(report.states[1], { label: 'Dialog', route: '/', viewport: 'desktop', error: null, checkErrors: [], blockedRequests: null, submittedRequests: null, formSubmitAllowed: false });
  assert.equal(exitCodeFor(report), EXIT.LOAD_FAILURE);
});

test('ReportBuilder unions WCAG criteria across occurrences of a rule', () => {
  const b = builder();
  const video = (wcag) => makeFinding({ id: 'pp-motion-ignores-reduced-motion', impact: 'serious', wcag, description: 'd', nodes: [{ target: 'video', html: '<video>', summary: 's' }] });
  b.addPage({ route: '/', viewport: 'desktop', url: 'u' });
  b.addFindings([video(['2.2.2'])], { route: '/', viewport: 'desktop' });
  b.addFindings([video(['1.4.2', '2.2.2'])], { route: '/b', viewport: 'desktop' });
  const finding = b.build().violations.find((v) => v.id === 'pp-motion-ignores-reduced-motion');
  assert.deepEqual([...finding.wcag].sort(), ['1.4.2', '2.2.2']);
  assert.equal(finding.bestPractice, false);
});

test('ReportBuilder clears bestPractice when any occurrence maps to WCAG', () => {
  const b = builder();
  const f = (wcag) => makeFinding({ id: 'pp-x', impact: 'minor', wcag, description: 'd', nodes: [{ target: 'a', html: '<a>', summary: 's' }] });
  b.addFindings([f([])], { route: '/', viewport: 'desktop' });
  b.addFindings([f(['2.4.7'])], { route: '/b', viewport: 'desktop' });
  const finding = b.build().violations.find((v) => v.id === 'pp-x');
  assert.equal(finding.bestPractice, false);
  assert.deepEqual(finding.wcag, ['2.4.7']);
});

test('addState records whether form submission was allowed for the state', () => {
  const b = builder();
  b.addState({ label: 'Submit', route: '/', viewport: 'desktop', formSubmitAllowed: true });
  assert.equal(b.build().states[0].formSubmitAllowed, true);
});

test('ReportBuilder counts pages by full URL, which never reaches the output', () => {
  const b = builder();
  for (const id of ['1', '2']) {
    for (const viewport of ['desktop', 'mobile']) {
      b.addPage({ route: '/case?id=[redacted]', viewport, url: 'u', key: `https://contoso.example/case?id=${id}`, blockedRequests: { count: 1, requests: [] } });
    }
  }
  const report = b.build();
  assert.equal(report.summary.pagesAudited, 2, '/case?id=1 and /case?id=2 are two pages');
  assert.equal(report.summary.blockedRequests, 4, 'page-check blocks count toward the total');
  assert.ok(!JSON.stringify(report).includes('id=1'), 'the full URL key is not written');
});

test('diffReports computes fixed, regressed, remaining, and unverified deterministically', () => {
  const b1 = builder();
  b1.addPage({ route: '/', viewport: 'desktop', url: 'u' });
  b1.addPage({ route: '/about', viewport: 'desktop', url: 'u' });
  b1.addPage({ route: '/broken', viewport: 'desktop', url: 'u' });
  b1.addFindings([
    makeFinding({ id: 'image-alt', source: 'axe', impact: 'critical', wcag: ['1.1.1'], description: 'd', nodes: [{ target: 'img#hero', summary: 'no alt' }] }),
    makeFinding({ id: 'color-contrast', source: 'axe', impact: 'serious', wcag: ['1.4.3'], description: 'd', nodes: [{ target: 'p.muted', summary: 'low contrast' }] }),
  ], { route: '/', viewport: 'desktop' });
  b1.addFindings([
    makeFinding({ id: 'pp-keyboard-trap', impact: 'critical', wcag: ['2.1.2'], description: 'd', nodes: [{ target: '#trap', summary: 'trap' }] }),
  ], { route: '/about', viewport: 'desktop' });
  b1.addFindings([
    makeFinding({ id: 'link-name', source: 'axe', impact: 'serious', wcag: ['2.4.4'], description: 'd', nodes: [{ target: 'a#x', summary: 'no name' }] }),
  ], { route: '/broken', viewport: 'desktop' });
  const baseline = b1.build();

  const b2 = builder();
  b2.addPage({ route: '/', viewport: 'desktop', url: 'u' });
  // /about is omitted from this narrower re-audit; /broken errored with HTTP 500.
  b2.addPage({ route: '/broken', viewport: 'desktop', url: 'u', error: 'HTTP 500' });
  b2.addFindings([
    makeFinding({ id: 'color-contrast', source: 'axe', impact: 'serious', wcag: ['1.4.3'], description: 'd', nodes: [{ target: 'p.muted', summary: 'low contrast' }] }),
    makeFinding({ id: 'button-name', source: 'axe', impact: 'critical', wcag: ['4.1.2'], description: 'd', nodes: [{ target: 'button#icon', summary: 'no name', runtimeOwned: true }] }),
  ], { route: '/', viewport: 'desktop' });
  const current = b2.build();

  const diff = diffReports(current, baseline);
  assert.deepEqual(diff.fixed.map((e) => e.id), ['image-alt']);
  assert.deepEqual(diff.regressed.map((e) => e.id), ['button-name']);
  assert.deepEqual(diff.remaining.map((e) => e.id), ['color-contrast']);
  assert.deepEqual(diff.unverified.map((e) => e.id).sort(), ['link-name', 'pp-keyboard-trap']);
  assert.deepEqual(diff.summary, { fixed: 1, remaining: 1, regressed: 1, unverified: 2 });
  assert.equal(current.violations.find((v) => v.id === 'button-name').nodes[0].runtimeOwned, true);
});

test('diffReports keeps absences unverified when the re-audit could not have found them', () => {
  // makeFinding always labels findings 'extended'; axe-runner sets source 'axe' itself.
  const axe = (o) => ({ ...makeFinding(o), source: 'axe' });
  const bp = (id) => axe({ id, impact: 'moderate', wcag: [], description: 'd', nodes: [{ target: `#${id}` }] });
  const b1 = builder();
  b1.addPage({ route: '/', viewport: 'desktop', url: 'u' });
  b1.addFindings([
    axe({ id: 'color-contrast', impact: 'serious', wcag: ['1.4.3'], description: 'd', nodes: [{ target: 'p.hero' }] }),
    makeFinding({ id: 'pp-page-title-duplicate', impact: 'moderate', wcag: ['2.4.2'], description: 'd', nodes: [{ target: 'title' }] }),
    bp('region'),
  ], { route: '/', viewport: 'desktop' });
  const baseline = b1.build();

  // Re-audit runs axe only, without best-practice rules. Contrast over a background
  // image is now indeterminate, so axe reports it as needs-review instead.
  const b2 = new ReportBuilder({ baseUrl: 'http://localhost:5173/', viewports: ['desktop'], checks: ['axe'], bestPractice: false, tool: { name: 't' } });
  b2.addPage({ route: '/', viewport: 'desktop', url: 'u' });
  b2.addFindings([
    axe({ id: 'color-contrast', kind: 'needsReview', impact: 'serious', wcag: ['1.4.3'], description: 'd', nodes: [{ target: 'p.hero' }] }),
  ], { route: '/', viewport: 'desktop' });
  const current = b2.build();
  assert.deepEqual(current.checks, ['axe'], 'checks is a top-level report field');

  const diff = diffReports(current, baseline);
  assert.deepEqual(diff.fixed, []);
  assert.deepEqual(diff.unverified.map((e) => e.id).sort(), ['color-contrast', 'pp-page-title-duplicate', 'region']);
  assert.ok(diff.unverified.every((e) => !('bestPractice' in e)), 'internal fields stay out of the diff');

  // The same re-audit with best practice on and the rule gone does verify the fix.
  const b3 = builder();
  b3.addPage({ route: '/', viewport: 'desktop', url: 'u' });
  assert.deepEqual(diffReports(b3.build(), baseline).fixed.map((e) => e.id).sort(), ['color-contrast', 'region']);
});

test('renderHtmlReport produces self-contained accessible HTML with XSS escaping, checkErrors, and diff banner', () => {
  const b = builder();
  b.addPage({ route: '/', viewport: 'desktop', url: 'u', checkErrors: [{ check: 'keyboard', message: 'Tab limit reached' }] });
  b.addFindings([
    makeFinding({
      id: 'image-alt',
      impact: 'critical',
      wcag: ['1.1.1'],
      description: 'Images must have <script>alert(1)</script> alt text',
      nodes: [{ target: 'img[alt="<xss>"]', summary: 'Missing alt', runtimeOwned: true }],
    }),
  ], { route: '/', viewport: 'desktop' });
  const report = b.build();
  report.diff = diffReports(report, { summary: { blocking: 0 }, violations: [] });
  const html = renderHtmlReport(report);

  assert.match(html, /^<!doctype html>/i);
  assert.match(html, /class="skip-link"/);
  assert.match(html, /<header\b/);
  assert.match(html, /<main id="main-content">/);
  assert.match(html, /Power Pages runtime/);
  assert.match(html, /Baseline delta:/);
  assert.ok(html.includes('keyboard: Tab limit reached'), 'check error message must render');
  assert.ok(!html.includes('keyboard: undefined'), 'must not render undefined for check error message');
  assert.ok(!html.includes('<script>alert(1)</script>'), 'raw script tag must be escaped');
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(!/https?:\/\/[^"']*cdn/i.test(html), 'must not reference external CDNs');
});
