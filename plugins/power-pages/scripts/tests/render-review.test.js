const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const SCRIPT = path.join(__dirname, '..', 'render-review.js');

const REQUIRED_KEYS = [
  'REPORT_NAME',
  'SITE_NAME',
  'GOAL_LABEL',
  'SCOPE_LABEL',
  'GENERATED_AT',
  'REVIEW_DATA',
];

function withTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function runRenderReview(args) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
}

function fullDataPayload() {
  return {
    REPORT_NAME: 'Security Review',
    SITE_NAME: 'Test Site',
    GOAL_LABEL: 'Release readiness',
    SCOPE_LABEL: 'Full site',
    GENERATED_AT: '2026-05-26 12:00:00',
    REVIEW_DATA: {
      summary: 'All clear.',
      totals: { critical: 0, warning: 0, info: 0, pass: 1 },
      sections: [
        {
          id: 'site-scan',
          icon: '◐',
          label: 'Live Site Scan',
          findings: [
            {
              id: 'perf-1',
              severity: 'warning',
              title: 'Power Pages Web API query is unbounded',
              aiSuggestion: 'Add a page-size limit that matches this list UI instead of loading every row.',
              mitigation: 'Use $top with paging or infinite scroll, then verify the page still renders all expected records.',
            },
          ],
          details: {},
        },
      ],
      nextSteps: [],
    },
  };
}

test('exits 1 when --output is missing', () => {
  const result = runRenderReview(['--data', 'whatever.json']);
  assert.equal(result.status, 1, `stderr: ${result.stderr}`);
  assert.match(result.stderr, /Usage:/);
});

test('exits 1 when --data is missing', () => {
  const result = runRenderReview(['--output', 'whatever.html']);
  assert.equal(result.status, 1, `stderr: ${result.stderr}`);
  assert.match(result.stderr, /Usage:/);
});

test('exits 1 when --data file does not exist', (t) => {
  const dir = withTempDir(t);
  const result = runRenderReview([
    '--output',
    path.join(dir, 'out.html'),
    '--data',
    path.join(dir, 'missing.json'),
  ]);
  assert.equal(result.status, 1, `stderr: ${result.stderr}`);
  assert.match(result.stderr, /ENOENT|not found|missing/i);
});

test('exits 1 when --data file contains unparseable JSON', (t) => {
  const dir = withTempDir(t);
  const dataPath = path.join(dir, 'data.json');
  fs.writeFileSync(dataPath, '{not valid json');

  const result = runRenderReview([
    '--output',
    path.join(dir, 'out.html'),
    '--data',
    dataPath,
  ]);
  assert.equal(result.status, 1, `stderr: ${result.stderr}`);
  assert.match(result.stderr, /JSON|parse|unexpected/i);
});

for (const key of REQUIRED_KEYS) {
  test(`exits 1 when required key "${key}" is missing from the data file`, (t) => {
    const dir = withTempDir(t);
    const dataPath = path.join(dir, 'data.json');
    const incomplete = fullDataPayload();
    delete incomplete[key];
    fs.writeFileSync(dataPath, JSON.stringify(incomplete));

    const result = runRenderReview([
      '--output',
      path.join(dir, 'out.html'),
      '--data',
      dataPath,
    ]);
    assert.equal(result.status, 1, `stderr: ${result.stderr}`);
    assert.ok(
      result.stderr.includes(key),
      `stderr should name the missing key "${key}", got: ${result.stderr}`
    );
  });
}

test('renders the shared security-review template when given a full data payload', (t) => {
  const dir = withTempDir(t);
  const dataPath = path.join(dir, 'data.json');
  const outPath = path.join(dir, 'out.html');
  fs.writeFileSync(dataPath, JSON.stringify(fullDataPayload()));

  const result = runRenderReview(['--output', outPath, '--data', dataPath]);
  assert.equal(result.status, 0, `stderr: ${result.stderr}`);

  const html = fs.readFileSync(outPath, 'utf8');
  const expectedSubstrings = [
    ['REPORT_NAME', 'Security Review'],
    ['SITE_NAME', 'Test Site'],
    ['summary', 'All clear.'],
    // REVIEW_DATA payload — section label must reach the rendered HTML so a
    // regression that drops REVIEW_DATA substitution is caught even when the
    // placeholder is also removed.
    ['REVIEW_DATA section label', 'Live Site Scan'],
    ['AI suggestion label', 'AI suggestion'],
    ['AI suggestion text', 'Add a page-size limit that matches this list UI'],
    ['Mitigation label', 'Mitigation'],
    ['Mitigation text', 'Use $top with paging or infinite scroll'],
  ];
  for (const [label, value] of expectedSubstrings) {
    assert.ok(html.includes(value), `rendered HTML must include ${label} value "${value}"`);
  }
  for (const placeholder of ['__REPORT_NAME__', '__SITE_NAME__', '__REVIEW_DATA__']) {
    assert.ok(!html.includes(placeholder), `${placeholder} must be substituted`);
  }
});

test('existing review payloads render the same content with accessible structure', () => {
  const { fillTemplate } = require('../lib/render-template');
  const { runReviewTemplate } = require('./review-template-dom-helpers');
  const template = fs.readFileSync(path.join(__dirname, '..', 'lib', 'templates', 'security-review-report.html'), 'utf8');
  const payload = fullDataPayload();
  payload.REVIEW_DATA.sections.push(
    // build-review-data.js defaults details to {}, so an empty section still says so.
    { id: 'headers', label: 'Browser Headers', findings: [], details: {} },
    { id: 'firewall', label: 'Firewall', findings: [], details: { kind: 'table', label: 'Rules', columns: ['Rule', 'State'], rows: [['Block bots', 'On\nsince May']] } },
  );
  const { sidebar, content } = runReviewTemplate(fillTemplate(template, payload));

  assert.ok(content.includes('Power Pages Web API query is unbounded'));
  assert.ok(content.includes('Add a page-size limit that matches this list UI'));
  assert.equal((content.match(/Nothing to report for this section\./g) || []).length, 1, 'only the section with no findings and no tables');
  assert.match(content, /<th scope="col">Rule<\/th>/);
  assert.ok(content.includes('<td>On<br>since May</td>'));
  // Keyboard and screen reader support.
  assert.match(content, /class="finding-header" role="button" tabindex="0" aria-expanded="false" aria-controls="finding-body-perf-1-0"/);
  assert.match(content, /<div class="finding-body" id="finding-body-perf-1-0">/);
  assert.match(content, /<h2 tabindex="-1">Live Site Scan<\/h2>/);
  assert.match(sidebar, /data-tab="overview" aria-current="true"/);
});

test('review template links only absolute https URLs', () => {
  const { fillTemplate } = require('../lib/render-template');
  const { runReviewTemplate } = require('./review-template-dom-helpers');
  const template = fs.readFileSync(path.join(__dirname, '..', 'lib', 'templates', 'security-review-report.html'), 'utf8');
  const payload = fullDataPayload();
  const finding = payload.REVIEW_DATA.sections[0].findings[0];
  finding.links = [
    { label: 'Docs', href: 'https://learn.microsoft.com/power-pages/?a=1&b="2"' },
    { label: 'Script', href: 'javascript:alert(1)' },
    { label: 'Data', href: 'data:text/html,<b>x</b>' },
    { label: 'Relative', href: '/x' },
  ];
  payload.REVIEW_DATA.references = [{ prefix: 'Standard: ', label: 'Spec', href: 'https://example.com/spec' }];
  const { content } = runReviewTemplate(fillTemplate(template, payload));
  // The quote makes the first URL unsafe for an attribute, so it renders as text too.
  assert.ok(!content.includes('href="https://learn.microsoft.com'));
  for (const label of ['Docs', 'Script', 'Data', 'Relative']) assert.ok(content.includes(`<li>${label}</li>`), label);
  assert.ok(!/href="(javascript|data):/i.test(content));
  assert.ok(content.includes('<a href="https://example.com/spec" target="_blank" rel="noopener noreferrer">Spec</a>'));
});