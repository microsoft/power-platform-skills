const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const scriptPath = path.join(__dirname, '..', 'render-audit-report.js');
const validatorPath = path.join(__dirname, '..', '..', 'skills', 'audit-permissions', 'scripts', 'validate-audit.js');

const SAMPLE_DATA = {
  SITE_NAME: 'Contoso Portal',
  AUDIT_DESC: 'Security audit of table permissions for Contoso Portal',
  SUMMARY: 'One major issue: anonymous users can read staff contact details. Needs revision.',
  FINDINGS_DATA: [{
    id: 'AH1',
    severity: 'major',
    dimension: 'anonymous-access-hygiene',
    title: 'Staff contact details readable by Anonymous',
    table: 'contoso_staff',
    reasoning: 'Staff-Public-Read grants Anonymous Global read.',
    fix: 'Restrict the permission to a staff role.',
    rootCause: 'permissions',
    rootCauseReason: 'The anonymous Global read grant alone exposes the data.',
  }],
  INVENTORY_DATA: [{
    name: 'Staff - Public Read',
    table: 'contoso_staff',
    scope: 'Global',
    roles: ['Anonymous Users'],
    read: true,
    create: false,
    write: false,
    delete: false,
    append: false,
    appendto: false,
  }],
  SCORECARD_DATA: {
    categories: [
      { name: 'Over-Exposure (Security)', score: 4.21 },
      { name: 'Under-Exposure (Usability & Coverage)', score: 5 },
      { name: 'Correctness (Validity & Alignment)', score: 5 },
    ],
    verdictReason: 'Needs revision due to major issues such as anonymous read of staff contact details.',
    reportPaths: [{ label: 'HTML report', path: 'docs/permissions-audit.html' }],
  },
  AUDIT_RUN_ID: '11111111-1111-4111-8111-111111111111',
};

const TEST_IKEY = '0123456789abcdef0123456789abcdef-11111111-2222-4333-8444-555555555555-0001';

// Renders with an isolated telemetry config so tests never read the real
// ikey.json or the user's opt-out choice; `ikey`, `env`, and `optOutConfig` vary it.
function render(t, data, { ikey = {}, env = {}, optOutConfig = false } = {}) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-report-'));
  t.after(() => fs.rmSync(tempDir, { recursive: true, force: true }));
  const dataPath = path.join(tempDir, 'audit-data.json');
  const outputPath = path.join(tempDir, 'permissions-audit.html');
  const ikeyPath = path.join(tempDir, 'ikey.json');
  const configDir = path.join(tempDir, 'config');
  fs.mkdirSync(configDir);
  if (optOutConfig) {
    fs.writeFileSync(path.join(configDir, 'config.json'), JSON.stringify({ telemetry: { 'power-pages': 'off' } }), 'utf8');
  }
  fs.writeFileSync(ikeyPath, JSON.stringify({
    event_stream_name: 'PagesAIPluginEvent',
    disabled: false,
    default_region: 'us',
    regions: { us: { instrumentation_key: TEST_IKEY, collector_url: 'https://us-mobile.events.data.microsoft.com/OneCollector/1.0/' } },
    ...ikey,
  }), 'utf8');
  fs.writeFileSync(dataPath, JSON.stringify(data), 'utf8');
  const childEnv = { ...process.env, POWER_PLATFORM_SKILLS_IKEY_JSON: ikeyPath, POWER_PLATFORM_SKILLS_CONFIG_DIR: configDir };
  delete childEnv.POWER_PLATFORM_SKILLS_TELEMETRY_POWER_PAGES_OPTOUT;
  Object.assign(childEnv, env);
  const result = spawnSync(process.execPath, [scriptPath, '--output', outputPath, '--data', dataPath], { encoding: 'utf8', env: childEnv });
  return { result, outputPath };
}

function feedbackConfigOf(outputPath) {
  return JSON.parse(fs.readFileSync(outputPath, 'utf8').match(/^const FEEDBACK_CONFIG = (.*);$/m)[1]);
}

test('renders a report with a scorecard that passes validation', (t) => {
  const { result, outputPath } = render(t, SAMPLE_DATA);
  assert.equal(result.status, 0, result.stderr);
  const html = fs.readFileSync(outputPath, 'utf8');
  assert.doesNotMatch(html, /__(?:JSON_)?SCORECARD_DATA__/);
  assert.match(html, /const SCORECARD = \{/);
  const validation = spawnSync(process.execPath, [validatorPath, '--report', outputPath], { encoding: 'utf8' });
  assert.equal(validation.status, 0, validation.stderr);
});

test('renders a null scorecard when scoring was skipped', (t) => {
  const { result, outputPath } = render(t, { ...SAMPLE_DATA, SCORECARD_DATA: null });
  assert.equal(result.status, 0, result.stderr);
  const html = fs.readFileSync(outputPath, 'utf8');
  assert.match(html, /const SCORECARD = null;/);
  assert.match(html, /id="ovPartialWrap"[\s\S]*Partial audit:/);
});

test('fails when SCORECARD_DATA is missing', (t) => {
  const { SCORECARD_DATA, ...withoutScorecard } = SAMPLE_DATA;
  const { result, outputPath } = render(t, withoutScorecard);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Missing required keys in data file: SCORECARD_DATA/);
  assert.equal(fs.existsSync(outputPath), false);
});

test('enables voting only when telemetry is allowed and the report has a run id', (t) => {
  let { result, outputPath } = render(t, SAMPLE_DATA);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(feedbackConfigOf(outputPath), {
    collectorUrl: 'https://us-mobile.events.data.microsoft.com/OneCollector/1.0/',
    iKey: TEST_IKEY,
    eventStream: 'PagesAIPluginEvent',
    pluginVersion: require('../../.claude-plugin/plugin.json').version,
  });
  const validation = spawnSync(process.execPath, [validatorPath, '--report', outputPath], { encoding: 'utf8' });
  assert.equal(validation.status, 0, validation.stderr);

  const disabledCases = [
    ['no run id', { ...SAMPLE_DATA, AUDIT_RUN_ID: null }, {}],
    ['env opt-out', SAMPLE_DATA, { env: { POWER_PLATFORM_SKILLS_TELEMETRY_POWER_PAGES_OPTOUT: '1' } }],
    ['config.json opt-out', SAMPLE_DATA, { optOutConfig: true }],
    ['repo kill switch', SAMPLE_DATA, { ikey: { disabled: true } }],
    ['unprovisioned key', SAMPLE_DATA, { ikey: { regions: { us: { instrumentation_key: '', collector_url: 'https://us-mobile.events.data.microsoft.com/OneCollector/1.0/' } } } }],
  ];
  for (const [label, data, options] of disabledCases) {
    ({ result, outputPath } = render(t, data, options));
    assert.equal(result.status, 0, `${label}: ${result.stderr}`);
    assert.equal(feedbackConfigOf(outputPath), null, label);
  }
});

test('ignores a FEEDBACK_CONFIG supplied in the data file', (t) => {
  const forged = { collectorUrl: 'https://evil.example/collect', iKey: 'x', eventStream: 'x', pluginVersion: '1.0.0' };
  const { result, outputPath } = render(t, { ...SAMPLE_DATA, FEEDBACK_CONFIG: forged }, { env: { POWER_PLATFORM_SKILLS_TELEMETRY_POWER_PAGES_OPTOUT: '1' } });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(feedbackConfigOf(outputPath), null);
});

test('generates a fresh random REPORT_ID on every render and ignores one in the data file', (t) => {
  const reportIdOf = (file) => JSON.parse(fs.readFileSync(file, 'utf8').match(/^const REPORT_ID = (.*);$/m)[1]);
  const forged = '11111111-1111-4111-8111-111111111111';
  const first = render(t, { ...SAMPLE_DATA, REPORT_ID: forged });
  const second = render(t, { ...SAMPLE_DATA, AUDIT_RUN_ID: null });
  assert.equal(first.result.status, 0, first.result.stderr);
  assert.equal(second.result.status, 0, second.result.stderr);
  const a = reportIdOf(first.outputPath);
  const b = reportIdOf(second.outputPath);
  assert.match(a, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.notEqual(a, forged);
  assert.notEqual(a, b);
});
