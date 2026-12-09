#!/usr/bin/env node
/**
 * Tests for audit-accessibility/scripts/validate-audit-accessibility.js
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawnSync } = require('child_process');

const VALIDATOR = path.join(
  __dirname,
  '../../skills/audit-accessibility/scripts/validate-audit-accessibility.js'
);

const REPORT_REL = 'docs/accessibility/accessibility-audit.md';

function makeProject() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'validate-audit-accessibility-'));
  fs.writeFileSync(path.join(dir, 'powerpages.config.json'), '{}', 'utf8');
  return dir;
}

function writeMarker(dir, data) {
  const target = path.join(dir, 'docs', 'accessibility');
  fs.mkdirSync(target, { recursive: true });
  const body = typeof data === 'string' ? data : JSON.stringify(data);
  fs.writeFileSync(path.join(target, 'last-audit.json'), body, 'utf8');
}

function writeReport(dir, content = '# Accessibility audit: Contoso\n\nNo issues.\n') {
  const full = path.join(dir, REPORT_REL);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, 'utf8');
}

function validMarker(overrides = {}) {
  return {
    schemaVersion: 1,
    skill: 'audit-accessibility',
    status: 'Completed',
    outcome: 'failed',
    baseUrl: 'https://contoso.powerappsportals.com/',
    finishedAt: '2025-01-01T00:00:00.000Z',
    signedIn: false,
    sessionRemoved: true,
    reportFile: REPORT_REL,
    summary: { pagesAudited: 3, pageErrors: 0, statesAudited: 1, stateErrors: 0, violations: 4, blocking: 2, needsReview: 1 },
    ...overrides,
  };
}

function runValidator(cwd) {
  const result = spawnSync(process.execPath, [VALIDATOR], {
    input: JSON.stringify({ cwd }),
    encoding: 'utf8',
    timeout: 5000,
  });
  return { code: result.status, stderr: result.stderr || '' };
}

test('approves when no marker exists (skill just invoked)', () => {
  const dir = makeProject();
  assert.equal(runValidator(dir).code, 0);
});

test('approves when cwd is not a Power Pages project and has no marker', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'validate-audit-accessibility-'));
  assert.equal(runValidator(dir).code, 0);
});

test('approves a completed audit with blocking violations (failures are a normal result)', () => {
  const dir = makeProject();
  writeReport(dir);
  writeMarker(dir, validMarker());
  const result = runValidator(dir);
  assert.equal(result.code, 0, result.stderr);
});

test('approves a signed-in audit after the session is removed', () => {
  const dir = makeProject();
  writeReport(dir);
  writeMarker(dir, validMarker({ signedIn: true, sessionRemoved: true }));
  assert.equal(runValidator(dir).code, 0);
});

test('approves an incomplete audit without a report', () => {
  const dir = makeProject();
  writeMarker(dir, { schemaVersion: 1, skill: 'audit-accessibility', status: 'Incomplete', signedIn: false });
  assert.equal(runValidator(dir).code, 0);
});

test('blocks an incomplete audit whose baseUrl contains credentials or query parameters', () => {
  const dir = makeProject();
  writeMarker(dir, {
    schemaVersion: 1,
    skill: 'audit-accessibility',
    status: 'Incomplete',
    baseUrl: 'https://user:pass@contoso.powerappsportals.com/?token=secret',
    signedIn: false,
  });
  const result = runValidator(dir);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /credentials|query/i);
});

test('finds the marker from a subdirectory of the project', () => {
  const dir = makeProject();
  writeReport(dir);
  writeMarker(dir, validMarker());
  const sub = path.join(dir, 'src');
  fs.mkdirSync(sub);
  assert.equal(runValidator(sub).code, 0);
});

test('blocks malformed JSON', () => {
  const dir = makeProject();
  writeMarker(dir, '{ not json');
  const result = runValidator(dir);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /not valid JSON/);
});

test('blocks an unknown status', () => {
  const dir = makeProject();
  writeReport(dir);
  writeMarker(dir, validMarker({ status: 'Done' }));
  const result = runValidator(dir);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /status must be/);
});

test('blocks a completed audit missing required fields', () => {
  const dir = makeProject();
  writeReport(dir);
  writeMarker(dir, validMarker({ baseUrl: undefined, summary: undefined, outcome: 'ok' }));
  const result = runValidator(dir);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /missing baseUrl/);
  assert.match(result.stderr, /missing summary/);
  assert.match(result.stderr, /outcome must be/);
});

test('blocks an outcome that hides blocking issues', () => {
  const dir = makeProject();
  writeReport(dir);
  writeMarker(dir, validMarker({ outcome: 'passed' }));
  const result = runValidator(dir);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /use "failed"/);
});

test('blocks a completed audit whose summary has no blocking count', () => {
  for (const summary of [{}, { blocking: '2' }, { blocking: -1 }, { blocking: 1.5 }]) {
    const dir = makeProject();
    writeReport(dir);
    writeMarker(dir, validMarker({ outcome: 'passed', summary }));
    const result = runValidator(dir);
    assert.equal(result.code, 2, JSON.stringify(summary));
    assert.match(result.stderr, /summary\.blocking must be a non-negative integer/);
  }
});

test('blocks a marker written by another tool or schema version', () => {
  for (const [overrides, pattern] of [
    [{ schemaVersion: 3 }, /schemaVersion must be 1 or 2/],
    [{ schemaVersion: undefined }, /schemaVersion must be 1 or 2/],
    [{ skill: 'test-site' }, /skill must be "audit-accessibility"/],
    [{ skill: undefined }, /skill must be "audit-accessibility"/],
  ]) {
    const dir = makeProject();
    writeReport(dir);
    writeMarker(dir, validMarker(overrides));
    const result = runValidator(dir);
    assert.equal(result.code, 2, JSON.stringify(overrides));
    assert.match(result.stderr, pattern);
  }
});

test('schema 2 requires the WCAG 2.2 quick reference in the marker and the report', () => {
  const QR = 'https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa';
  const v2 = (o = {}) => validMarker({ schemaVersion: 2, wcagReference: QR, ...o });

  // Markdown cites the URL raw; an HTML report escapes & as &amp; in href.
  for (const body of [`**Standard:** [WCAG 2.2 Level A and AA](${QR})\n`, `<a href="${QR.replace(/&/g, '&amp;')}">WCAG 2.2</a>`]) {
    const dir = makeProject();
    writeReport(dir, body);
    writeMarker(dir, v2());
    const result = runValidator(dir);
    assert.equal(result.code, 0, result.stderr);
  }

  for (const [overrides, report, pattern] of [
    [{}, '# Accessibility audit\n\nNo links.\n', /doesn't link to the WCAG 2\.2 quick reference/],
    [{ wcagReference: undefined }, `[WCAG](${QR})`, /wcagReference must be/],
    // Another quickref view (here, including AAA) cites a different standard.
    [{ wcagReference: 'https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2' }, `[WCAG](${QR})`, /wcagReference must be/],
  ]) {
    const dir = makeProject();
    writeReport(dir, report);
    writeMarker(dir, v2(overrides));
    const result = runValidator(dir);
    assert.equal(result.code, 2, JSON.stringify(overrides));
    assert.match(result.stderr, pattern);
  }

  // Schema 1 markers predate the rule and keep passing, so existing projects aren't blocked.
  const dir = makeProject();
  writeReport(dir);
  writeMarker(dir, validMarker());
  assert.equal(runValidator(dir).code, 0);
});

test('blocks non-boolean signedIn or sessionRemoved', () => {
  for (const [overrides, pattern] of [
    [{ signedIn: 'true', sessionRemoved: true }, /signedIn must be true or false/],
    [{ signedIn: 1 }, /signedIn must be true or false/],
    [{ signedIn: true, sessionRemoved: 'yes' }, /sessionRemoved must be true or false/],
  ]) {
    const dir = makeProject();
    writeReport(dir);
    writeMarker(dir, validMarker(overrides));
    const result = runValidator(dir);
    assert.equal(result.code, 2, JSON.stringify(overrides));
    assert.match(result.stderr, pattern);
  }
});

test('blocks a completed audit that leaves out signedIn or sessionRemoved', () => {
  for (const field of ['signedIn', 'sessionRemoved']) {
    const dir = makeProject();
    writeReport(dir);
    const marker = validMarker();
    delete marker[field];
    writeMarker(dir, marker);
    const result = runValidator(dir);
    assert.equal(result.code, 2, field);
    assert.match(result.stderr, new RegExp(`${field} must be true or false \\(found nothing\\)`));
  }
});

test('blocks when a signed-in session was not removed', () => {
  const dir = makeProject();
  writeReport(dir);
  writeMarker(dir, validMarker({ signedIn: true, sessionRemoved: false }));
  const result = runValidator(dir);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /session file may still be on disk/);
});

test('blocks when the report file is missing', () => {
  const dir = makeProject();
  writeMarker(dir, validMarker());
  const result = runValidator(dir);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /reportFile not found/);
});

test('blocks a report path outside the project', () => {
  const dir = makeProject();
  writeMarker(dir, validMarker({ reportFile: '../outside.md' }));
  const result = runValidator(dir);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /inside the project/);
});

test('blocks a report reached through a link that leads outside the project', (t) => {
  const dir = makeProject();
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'validate-audit-outside-'));
  fs.writeFileSync(path.join(outside, 'accessibility-audit.md'), '# Accessibility audit: Contoso\n', 'utf8');
  fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
  try {
    // A junction needs no extra rights on Windows; other platforms treat it as a
    // directory symlink.
    fs.symlinkSync(outside, path.join(dir, 'docs', 'reports'), 'junction');
  } catch (err) {
    t.skip(`can't create a directory link here (${err.code})`);
    return;
  }
  writeMarker(dir, validMarker({ reportFile: 'docs/reports/accessibility-audit.md' }));
  const result = runValidator(dir);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /links outside it/);
});

test('blocks a baseUrl that would persist a token or credentials, without echoing it', () => {
  for (const baseUrl of ['https://contoso.powerappsportals.com/?token=s3cret', 'https://contoso.powerappsportals.com/#s3cret', 'https://user:s3cret@contoso.powerappsportals.com/']) {
    const dir = makeProject();
    writeMarker(dir, validMarker({ baseUrl }));
    const result = runValidator(dir);
    assert.equal(result.code, 2, baseUrl);
    assert.match(result.stderr, /must not contain a user name, password, query string, or fragment/);
    assert.doesNotMatch(result.stderr, /s3cret/);
  }
});

test('blocks non-http(s) baseUrl schemes and malformed summary.blocking without failing open', () => {
  const dir1 = makeProject();
  writeReport(dir1);
  writeMarker(dir1, validMarker({ baseUrl: 'file:///tmp/report' }));
  const r1 = runValidator(dir1);
  assert.equal(r1.code, 2);
  assert.match(r1.stderr, /http:\/\/ or https:\/\//);

  const dir2 = makeProject();
  writeReport(dir2);
  writeMarker(dir2, validMarker({ summary: { blocking: { toString: null } } }));
  const r2 = runValidator(dir2);
  assert.equal(r2.code, 2);
  assert.match(r2.stderr, /summary\.blocking must be a non-negative integer/);
});

test('blocks an absolute report path even when it points inside the project', () => {
  const dir = makeProject();
  writeMarker(dir, validMarker({ reportFile: path.join(dir, REPORT_REL) }));
  const result = runValidator(dir);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /must be relative to the project root/);
});

test('blocks a report with unreplaced template placeholders', () => {
  const dir = makeProject();
  writeReport(dir, '# Accessibility audit: {{site name}}\n');
  writeMarker(dir, validMarker());
  const result = runValidator(dir);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /unreplaced/);
});

test('blocks a report that references the session file', () => {
  const dir = makeProject();
  writeReport(dir, '# Audit\n\nSession: /tmp/pp-a11y-auth-abc/storage-state.json\n');
  writeMarker(dir, validMarker());
  const result = runValidator(dir);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /references the session file/);
});

test('allows Liquid in the report but blocks real template placeholders', () => {
  const dir = makeProject();
  writeReport(dir, '# Accessibility audit: Contoso\n\nChange `<title>{{ page.title }}</title>` in the Layout 1 web template.\n');
  writeMarker(dir, validMarker());
  assert.equal(runValidator(dir).code, 0);
  writeReport(dir, '# Accessibility audit: Contoso\n\n{{One or two sentences on the overall result and the most important issue to fix first.}}\n');
  const result = runValidator(dir);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /unreplaced template placeholders/);
});

test('blocks a reportFile that is a folder instead of approving on the read error', () => {
  const dir = makeProject();
  writeReport(dir);
  writeMarker(dir, validMarker({ reportFile: 'docs/accessibility' }));
  const result = runValidator(dir);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /reportFile can't be read \(not a regular file\)/);
});

test('blocks a marker path that is a folder', () => {
  const dir = makeProject();
  fs.mkdirSync(path.join(dir, 'docs', 'accessibility', 'last-audit.json'), { recursive: true });
  const result = runValidator(dir);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /can't be read/);
});
