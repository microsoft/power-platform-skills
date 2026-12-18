'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const { EXTENDED_CHECK_CRITERIA, buildConformance, coverageFor, manualChecklist } = require('../lib/a11y/wcag-coverage');
const { ALL_CHECKS } = require('../lib/a11y/args');
const { ReportBuilder, makeFinding } = require('../lib/a11y/report');

const CHECKS_DIR = path.join(__dirname, '..', 'lib', 'a11y', 'checks');

test('the extended-check coverage map matches the criteria each check emits', () => {
  // Read the criteria from the check sources, both literal `wcag: ['2.1.2']` and the
  // per-element `wcag.push('1.4.2')` in motion.js, so adding a criterion to a check
  // without updating the map fails here.
  for (const [check, mapped] of Object.entries(EXTENDED_CHECK_CRITERIA)) {
    const source = fs.readFileSync(path.join(CHECKS_DIR, `${check}.js`), 'utf8');
    const emitted = new Set();
    for (const m of source.matchAll(/wcag:\s*\[([^\]]*)\]/g)) for (const sc of m[1].match(/\d\.\d\.\d+/g) || []) emitted.add(sc);
    for (const m of source.matchAll(/wcag\.push\('(\d\.\d\.\d+)'\)/g)) emitted.add(m[1]);
    assert.deepEqual([...emitted].sort(), [...mapped].sort(), check);
  }
  // Every audit check except axe has an entry, and nothing else does.
  assert.deepEqual(Object.keys(EXTENDED_CHECK_CRITERIA).sort(), ALL_CHECKS.filter((c) => c !== 'axe').sort());
});

test('coverage combines axe rules and extended checks', () => {
  assert.ok(coverageFor('1.4.3').axeRules.includes('color-contrast'));
  assert.deepEqual(coverageFor('1.4.3').checks, ['axe']);
  assert.deepEqual(coverageFor('2.1.2').checks, ['keyboard']);
  assert.deepEqual(coverageFor('1.4.2').checks.sort(), ['axe', 'motion']);
  assert.deepEqual(coverageFor('1.2.1'), { axeRules: [], checks: [] });
});

function report({ checks = ['axe', 'keyboard', 'reflow', 'zoom', 'text-spacing', 'forced-colors', 'motion', 'titles'], pages = [{ route: '/', viewport: 'desktop', url: 'u' }], findings = [] } = {}) {
  const b = new ReportBuilder({ baseUrl: 'http://x/', viewports: ['desktop'], checks, bestPractice: true, tool: {} });
  for (const p of pages) b.addPage(p);
  b.addFindings(findings, { route: '/', viewport: 'desktop' });
  return b.build();
}

const status = (r, sc) => r.conformance.rows.find((row) => row.sc === sc).status;

test('conformance status follows the evidence, never claiming a pass', () => {
  const axe = (o) => ({ ...makeFinding(o), source: 'axe' });
  const r = report({
    findings: [
      axe({ id: 'color-contrast', impact: 'serious', wcag: ['1.4.3'], description: 'd', nodes: [{ target: 'p' }] }),
      makeFinding({ id: 'pp-focus-not-visible', impact: 'serious', heuristic: true, wcag: ['2.4.7'], description: 'd', nodes: [{ target: 'a' }] }),
      { ...axe({ id: 'image-alt', impact: 'critical', wcag: ['1.1.1'], description: 'd', nodes: [{ target: 'img' }] }), kind: 'needsReview' },
    ],
  });
  assert.equal(status(r, '1.4.3'), 'failed');
  assert.deepEqual(r.conformance.rows.find((row) => row.sc === '1.4.3').findings, ['color-contrast']);
  assert.equal(status(r, '2.4.7'), 'review', 'heuristic findings never count as a confirmed failure');
  assert.equal(status(r, '1.1.1'), 'review', 'axe needs-review items are not failures');
  assert.equal(status(r, '1.4.10'), 'no-failures');
  assert.equal(status(r, '1.2.1'), 'manual');
  assert.equal(r.conformance.summary.total, 55);
  assert.equal(r.conformance.summary.automatedCoverage, r.conformance.rows.filter((row) => row.coveredBy.length).length);

  // Checks that didn't run, or a run where every page failed, test nothing.
  assert.equal(status(report({ checks: ['axe'] }), '2.1.2'), 'not-tested');
  assert.equal(status(report({ pages: [{ route: '/', viewport: 'desktop', url: 'u', error: 'HTTP 500' }] }), '1.4.3'), 'not-tested');
  // A covering check that errored leaves the criterion incomplete, not passed.
  const errored = report({ pages: [{ route: '/', viewport: 'desktop', url: 'u', checkErrors: [{ check: 'keyboard', message: 'Tab limit reached' }] }] });
  assert.equal(status(errored, '2.1.2'), 'incomplete');
  assert.equal(status(errored, '1.4.3'), 'no-failures');
});

test('the manual checklist covers every criterion that is not an observed failure', () => {
  const r = report({ findings: [{ ...makeFinding({ id: 'color-contrast', impact: 'serious', wcag: ['1.4.3'], description: 'd', nodes: [{ target: 'p' }] }), source: 'axe' }] });
  const items = manualChecklist(r.conformance);
  assert.equal(items.length, 54);
  assert.ok(!items.some((i) => i.sc === '1.4.3'));
  const media = items.find((i) => i.sc === '1.2.1');
  assert.equal(media.reason, 'No automated check covers this criterion.');
  assert.match(media.requirement, /prerecorded audio-only/);
  assert.match(media.url, /quickref\/\?versions=2\.2&levels=aaa#audio-only-and-video-only-prerecorded$/);
  assert.match(media.understandingUrl, /Understanding\/audio-only-and-video-only-prerecorded\.html$/);
  assert.match(items.find((i) => i.sc === '1.4.10').reason, /can't confirm everything/);
});

test('interaction states only count as evidence for the checks they run', () => {
  // Every page failed, but a state loaded. States run axe and keyboard only, so the
  // page-only checks (reflow, zoom, motion, ...) never ran.
  const b = new ReportBuilder({ baseUrl: 'http://x/', viewports: ['desktop'], checks: ['axe', 'keyboard', 'reflow', 'zoom', 'motion'], bestPractice: true, tool: {} });
  b.addPage({ route: '/', viewport: 'desktop', url: 'u', error: 'HTTP 500' });
  b.addState({ label: 'Open menu', route: '/', viewport: 'desktop' });
  const r = b.build();
  assert.equal(status(r, '1.4.10'), 'not-tested', 'reflow');
  // axe and keyboard ran on the state but not on the page that failed to load, so
  // their criteria are incomplete rather than clean.
  assert.equal(status(r, '1.4.4'), 'incomplete', 'zoom criterion is also covered by axe, which ran on the state');
  assert.equal(status(r, '2.1.2'), 'incomplete', 'keyboard ran on the state');
  assert.deepEqual(r.conformance.rows.find((row) => row.sc === '1.4.4').checksRun, ['axe']);
});

test('errors on any page or state keep covered criteria incomplete', () => {
  const build = (fn) => {
    const b = new ReportBuilder({ baseUrl: 'http://x/', viewports: ['desktop'], checks: ['axe', 'keyboard', 'reflow'], bestPractice: true, tool: {} });
    b.addPage({ route: '/', viewport: 'desktop', url: 'u1' });
    fn(b);
    return b.build();
  };
  // axe failed on the second page: recorded as a check error on a page that loaded.
  const axeFailed = build((b) => b.addPage({ route: '/b', viewport: 'desktop', url: 'u2', checkErrors: [{ check: 'axe', message: 'axe timed out' }] }));
  assert.equal(status(axeFailed, '1.4.3'), 'incomplete');
  assert.equal(status(axeFailed, '1.4.10'), 'no-failures', 'reflow ran cleanly on both pages');
  // A check error on a page that also has an error still counts.
  const both = build((b) => b.addPage({ route: '/b', viewport: 'desktop', url: 'u2', error: 'boom', checkErrors: [{ check: 'reflow', message: 'x' }] }));
  assert.equal(status(both, '1.4.10'), 'incomplete');
  // One page failed to load: nothing was checked there.
  const loadFailed = build((b) => b.addPage({ route: '/b', viewport: 'desktop', url: 'u2', error: 'HTTP 500' }));
  for (const sc of ['1.4.3', '1.4.10', '2.1.2']) assert.equal(status(loadFailed, sc), 'incomplete', sc);
  // A state that failed to replay leaves only the state checks incomplete.
  const stateFailed = build((b) => b.addState({ label: 'Menu', route: '/', viewport: 'desktop', error: 'Could not find a visible button' }));
  assert.equal(status(stateFailed, '1.4.3'), 'incomplete');
  assert.equal(status(stateFailed, '2.1.2'), 'incomplete');
  assert.equal(status(stateFailed, '1.4.10'), 'no-failures', 'reflow never runs on states');
});