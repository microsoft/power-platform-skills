'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const { CRITERIA, QUICKREF, QUICKREF_URL, SOURCE, criteriaRefs, criterionGuidance, criterionRef, inScopeCriteria } = require('../lib/a11y/wcag-quickref');
const { AXE_RULE_CRITERIA } = require('../lib/a11y/wcag-coverage');
const { normalizeAxeResult } = require('../lib/a11y/axe-runner');
const { ReportBuilder, makeFinding } = require('../lib/a11y/report');
const runtimePackage = require('../lib/a11y/runtime/package.json');

test('the committed data is the quick reference WCAG 2.2 Level A and AA view', () => {
  assert.equal(QUICKREF_URL, 'https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa');
  assert.deepEqual(QUICKREF.levels, ['A', 'AA']);
  assert.match(SOURCE.license, /^https:\/\/www\.w3\.org\/copyright\//);
  // WCAG 2.2 has 31 Level A and 24 Level AA success criteria (4.1.1 is obsolete).
  assert.equal(CRITERIA.filter((c) => c.level === 'A').length, 31);
  assert.equal(CRITERIA.filter((c) => c.level === 'AA').length, 24);
  assert.equal(new Set(CRITERIA.map((c) => c.sc)).size, CRITERIA.length);
  assert.equal(new Set(CRITERIA.map((c) => c.slug)).size, CRITERIA.length);
  for (const c of CRITERIA) {
    const g = criterionGuidance(c.sc);
    assert.match(c.sc, /^[1-4]\.\d{1,2}\.\d{1,2}$/);
    assert.match(c.slug, /^[a-z0-9]+(-[a-z0-9]+)*$/);
    assert.ok(g.text.length > 20, `${c.sc} has W3C wording`);
    assert.match(g.understandingUrl, /^https:\/\/www\.w3\.org\/WAI\/WCAG22\/Understanding\//, c.sc);
    for (const t of [...g.sufficient, ...g.failures]) {
      assert.match(t.id, /^[A-Z]+\d+$/, c.sc);
      assert.match(t.url, /^https:\/\/www\.w3\.org\/WAI\/WCAG22\/Techniques\//, c.sc);
      assert.ok(t.title, c.sc);
    }
  }
});

test('the axe rule map matches the pinned axe-core version', () => {
  // Bumping the pin without regenerating (scripts/build-wcag-quickref-data.js) would let
  // the coverage map drift from the rules that actually run.
  assert.equal(AXE_RULE_CRITERIA.axeVersion, runtimePackage.dependencies['axe-core']);
  assert.ok(AXE_RULE_CRITERIA.rules.length > 40);
});

test('criterion references and guidance deep-link into W3C and exclude out-of-scope criteria', () => {
  assert.deepEqual(criterionRef('2.4.11'), {
    sc: '2.4.11',
    name: 'Focus Not Obscured (Minimum)',
    level: 'AA',
    url: `${QUICKREF_URL}#focus-not-obscured-minimum`,
  });
  const g = criterionGuidance('1.4.3');
  assert.equal(g.principle, 'Perceivable');
  assert.match(g.text, /^The visual presentation of text and images of text has a contrast ratio of at least 4\.5:1/);
  assert.match(g.text, /\n- Large Text: /, 'list items keep their structure');
  assert.ok(g.failures.some((f) => f.id === 'F83'));
  // 4.1.1 Parsing is obsolete in WCAG 2.2; 1.4.6 and 2.4.13 are AAA.
  for (const sc of ['4.1.1', '1.4.6', '2.4.13', '9.9.9']) {
    assert.equal(criterionRef(sc), null, sc);
    assert.equal(criterionGuidance(sc), null, sc);
  }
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
  const contrast = normalizeAxeResult({ id: 'color-contrast', impact: 'serious', tags: ['wcag2aa', 'wcag143'], nodes: [] }, 'violation');
  assert.deepEqual(contrast.wcag, ['1.4.3']);
});

test('every report carries the reference, per-finding links, and a 55-criterion conformance table', () => {
  const b = new ReportBuilder({ baseUrl: 'http://localhost:5173/', viewports: ['desktop'], checks: ['axe'], bestPractice: true, tool: { name: 't' } });
  b.addPage({ route: '/', viewport: 'desktop', url: 'u' });
  b.addFindings([
    { ...makeFinding({ id: 'color-contrast', impact: 'serious', wcag: ['1.4.3'], description: 'd', nodes: [{ target: 'p' }] }), source: 'axe' },
  ], { route: '/', viewport: 'desktop' });
  const report = b.build();
  assert.deepEqual(report.wcagReference, { title: 'How to Meet WCAG (Quick Reference)', url: QUICKREF_URL, version: '2.2', levels: ['A', 'AA'] });
  assert.deepEqual(report.violations[0].wcagRefs, [{ sc: '1.4.3', name: 'Contrast (Minimum)', level: 'AA', url: `${QUICKREF_URL}#contrast-minimum` }]);
  assert.equal(report.conformance.rows.length, 55);
  assert.equal(report.conformance.summary.total, 55);
});