'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const { CRITERIA, QUICKREF, QUICKREF_URL, criteriaRefs, criterionRef, inScopeCriteria } = require('../lib/a11y/wcag-quickref');
const { normalizeAxeResult } = require('../lib/a11y/axe-runner');
const { ReportBuilder, makeFinding } = require('../lib/a11y/report');
const { renderHtmlReport } = require('../lib/a11y/html-report');

test('the criteria table is the quick reference WCAG 2.2 Level A and AA view', () => {
  assert.equal(QUICKREF_URL, 'https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa');
  assert.deepEqual(QUICKREF.levels, ['A', 'AA']);
  // WCAG 2.2 has 31 Level A and 24 Level AA success criteria (4.1.1 is obsolete).
  assert.equal(CRITERIA.filter((c) => c.level === 'A').length, 31);
  assert.equal(CRITERIA.filter((c) => c.level === 'AA').length, 24);
  assert.equal(new Set(CRITERIA.map((c) => c.sc)).size, CRITERIA.length);
  assert.equal(new Set(CRITERIA.map((c) => c.slug)).size, CRITERIA.length);
  for (const c of CRITERIA) {
    assert.match(c.sc, /^[1-4]\.\d{1,2}\.\d{1,2}$/);
    assert.match(c.slug, /^[a-z0-9]+(-[a-z0-9]+)*$/);
  }
});

test('criterion references deep-link into the quick reference and exclude out-of-scope criteria', () => {
  assert.deepEqual(criterionRef('2.4.11'), {
    sc: '2.4.11',
    name: 'Focus Not Obscured (Minimum)',
    level: 'AA',
    url: `${QUICKREF_URL}#focus-not-obscured-minimum`,
  });
  // 4.1.1 Parsing is obsolete in WCAG 2.2; 1.4.6 and 2.4.13 are AAA.
  for (const sc of ['4.1.1', '1.4.6', '2.4.13', '9.9.9']) assert.equal(criterionRef(sc), null, sc);
  assert.deepEqual(inScopeCriteria(['1.4.3', '1.4.6', '1.4.3', '4.1.1']), ['1.4.3']);
  assert.deepEqual(criteriaRefs(['1.1.1']).map((r) => r.url), [`${QUICKREF_URL}#non-text-content`]);
});

test('findings keep only quick reference criteria and default guidance to it', () => {
  const f = makeFinding({ id: 'pp-x', impact: 'serious', wcag: ['2.1.2', '2.3.3'], description: 'd' });
  assert.deepEqual(f.wcag, ['2.1.2']);
  assert.equal(f.helpUrl, `${QUICKREF_URL}#no-keyboard-trap`);
  // Only AAA criteria left: not a WCAG 2.2 A/AA failure, so best practice.
  assert.equal(makeFinding({ id: 'pp-y', impact: 'minor', wcag: ['2.3.3'], description: 'd' }).bestPractice, true);

  // axe tags AAA and obsolete 4.1.1; they must not turn into WCAG 2.2 A/AA failures.
  const axe = normalizeAxeResult({ id: 'duplicate-id', impact: 'minor', tags: ['wcag2a-obsolete', 'wcag411'], nodes: [] }, 'violation');
  assert.deepEqual(axe.wcag, []);
  assert.equal(axe.bestPractice, true);
  const contrast = normalizeAxeResult({ id: 'color-contrast', impact: 'serious', tags: ['wcag2aa', 'wcag143'], helpUrl: 'https://dequeuniversity.com/rules/axe/4.13/color-contrast', nodes: [] }, 'violation');
  assert.deepEqual(contrast.wcag, ['1.4.3']);
});

test('reports and HTML artifacts cross-reference the quick reference', () => {
  const b = new ReportBuilder({ baseUrl: 'http://localhost:5173/', viewports: ['desktop'], checks: ['axe'], bestPractice: true, tool: { name: 't' } });
  b.addPage({ route: '/', viewport: 'desktop', url: 'u' });
  b.addFindings([
    { ...makeFinding({ id: 'color-contrast', impact: 'serious', wcag: ['1.4.3'], description: 'd', helpUrl: 'https://dequeuniversity.com/rules/axe/4.13/color-contrast', nodes: [{ target: 'p' }] }), source: 'axe' },
    makeFinding({ id: 'region', impact: 'moderate', wcag: [], description: 'd', nodes: [{ target: 'div' }] }),
  ], { route: '/', viewport: 'desktop' });
  const report = b.build();

  assert.deepEqual(report.wcagReference, { title: 'How to Meet WCAG (Quick Reference)', url: QUICKREF_URL, version: '2.2', levels: ['A', 'AA'] });
  const contrast = report.violations.find((v) => v.id === 'color-contrast');
  assert.deepEqual(contrast.wcagRefs, [{ sc: '1.4.3', name: 'Contrast (Minimum)', level: 'AA', url: `${QUICKREF_URL}#contrast-minimum` }]);
  assert.deepEqual(report.violations.find((v) => v.id === 'region').wcagRefs, []);

  const html = renderHtmlReport(report);
  const href = (u) => `href="${u.replace(/&/g, '&amp;')}"`;
  assert.ok(html.includes(href(`${QUICKREF_URL}#contrast-minimum`)), 'criterion links to its quick reference entry');
  assert.ok(html.includes(href(QUICKREF_URL)), 'standard and footer link to the quick reference');
  assert.match(html, /1\.4\.3 Contrast \(Minimum\) \(Level AA\)/);
  assert.match(html, /Best practice: not a WCAG 2\.2 Level A or AA success criterion/);
  // The tool's rule page stays available, but only as detection detail.
  assert.match(html, /How the tool detects color-contrast/);
});
