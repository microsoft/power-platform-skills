'use strict'; // @test area=engine-core layer=entry kind=behaviour
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const scriptPath = path.join(PLUGIN_ROOT, 'scripts', 'preview-app.js');
const tempDirs = [];

test.after(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
});

function writeSpec(spec) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-app-test-'));
  tempDirs.push(dir);
  const specPath = path.join(dir, 'app-spec.json');
  fs.writeFileSync(specPath, JSON.stringify(spec), 'utf8');
  return specPath;
}

function run(args) {
  return spawnSync(process.execPath, [scriptPath, ...args], { encoding: 'utf8' });
}

test('missing spec argument exits 1 with the CLI usage string', () => {
  const res = run([]);

  assert.equal(res.status, 1);
  assert.match(res.stderr, /Usage: node scripts\/preview-app\.js --spec @<app-folder>\/app-spec\.json/);
  assert.equal(res.stdout, '');
});

test('renders a whole-app preview from --spec @file and migrates legacy page references to keys', () => {
  const specPath = writeSpec({
    schemaVersion: 1,
    app: { name: 'Service Console', description: 'Triage customer work' },
    solution: { uniqueName: 'new_service', publisherPrefix: 'new' },
    entities: [
      { schemaName: 'new_ticket', displayName: 'Ticket', primaryAttribute: { schemaName: 'new_name', displayName: 'Name' }, columns: [] },
    ],
    appShell: { areas: [{ label: 'Main', groups: [{ label: 'Work', subAreas: [{ page: 'Overview', title: 'Overview' }] }] }] },
    pages: [
      { name: 'Overview', purpose: 'Queue KPIs', dataSources: ['new_ticket'], codeFile: 'overview.tsx', navigatesTo: [{ targetKey: 'Ticket Detail' }] },
      { name: 'Ticket Detail', purpose: 'One ticket', dataSources: ['new_ticket'], codeFile: 'ticket-detail.tsx' },
    ],
    design: { accentColor: '#0f6cbd', density: 'compact' },
  });

  const res = run(['--spec', '@' + specPath]);

  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /APP: Service Console/);
  assert.match(res.stdout, /=== Data model ===/);
  assert.match(res.stdout, /page:overview/);
  assert.match(res.stdout, /Overview \[overview\] — implemented \(overview\.tsx\)/);
  assert.match(res.stdout, /→ navigates to ticket-detail/);
  assert.match(res.stdout, /accentColor=#0f6cbd/);
});

test('accepts a positional spec path without @ and renders minimal missing sections', () => {
  const specPath = writeSpec({ app: { name: 'Bare Console' } });

  const res = run([specPath]);

  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /APP: Bare Console/);
  assert.match(res.stdout, /\(no tables\)/);
  assert.match(res.stdout, /\(no forms\)/);
});

test('malformed JSON exits non-zero before a partial preview is printed', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-app-test-'));
  tempDirs.push(dir);
  const specPath = path.join(dir, 'app-spec.json');
  fs.writeFileSync(specPath, '{"app":', 'utf8');

  const res = run(['--spec', '@' + specPath]);

  assert.notEqual(res.status, 0);
  assert.equal(res.stdout, '');
  assert.match(res.stderr, /SyntaxError/);
});

test('renders scalar persona privilege access without crashing', () => {
  const specPath = writeSpec({
    personas: [
      {
        persona: 'Support',
        jobs: [{ name: 'Read tickets', privileges: [{ entity: 'new_ticket', access: 'read' }] }],
      },
    ],
  });

  const res = run(['--spec', '@' + specPath]);

  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /new_ticket: read @ user/);
});

// The command hands the engine its spec without the sample rows (engine/support/spec-without-sample-rows.js), because the whole-app view draws
// none. That is only the same preview if the view truly never reads them: the renderer is handed a spec whose rows throw when read,
// every corpus spec renders alike with valid, malformed and no rows, and the command prints the same bytes for a spec with rows as
// for the same spec without them.
test('the preview never reads the sample rows, so leaving them out draws the same text', async () => {
  const { renderAppPreview } = require('../../../../../../plugins/model-apps/engine/features/app/preview.js');
  const { createNodeEngine } = require('../../../../../../plugins/model-apps/scripts/host/engine-node-core.js');
  const { withoutSampleRows } = require('../../../../../../plugins/model-apps/engine/support/spec-without-sample-rows.js');
  const { specs } = require('../fixtures/route-oracle/build/scenarios.js');
  const { migrateAppSpec } = require('../../../../../../plugins/model-apps/engine/contract/app-spec.js');

  const rowsOf = (spec) => Object.fromEntries((spec.entities || []).map((e) => [e.schemaName, [{ [e.primaryAttribute.schemaName]: 'Row 1' }, { [e.primaryAttribute.schemaName]: 'Row 2' }]]));
  const corpus = ['appSpec', 'ruleSpec', 'declaredFormSpec', 'declaredDashboardSpec', 'managedSpec', 'protectedSpec', 'configSpec', 'pageSpec', 'viewSpec'].map((name) => [name, specs[name]()]);
  const legacy = specs.appSpec();
  delete legacy.schemaVersion;
  corpus.push(['legacy (version 1)', legacy]);
  const engine = createNodeEngine({ env: {} });
  const render = async (spec) => JSON.stringify(await engine.run({ op: 'spec.render', input: { view: 'app', spec } }));
  for (const [name, spec] of corpus) {
    delete spec.sampleData;
    const expected = await render(spec);
    assert.match(JSON.parse(expected).result.text, /APP: /, name);
    for (const sampleData of [rowsOf(spec), 42, [1, 2], { nowhere: [{ deep: { deeper: [[[1]]] } }] }]) {
      const withRows = { ...spec, sampleData };
      assert.equal(await render(withRows), expected, `${name}: the rows change nothing drawn`);
      assert.equal(await render(withoutSampleRows(withRows)), expected, `${name}: nor does leaving them out`);
    }
    const trapped = { ...spec };
    Object.defineProperty(trapped, 'sampleData', { enumerable: true, get() { throw new Error('the preview read the sample rows'); } });
    if (spec.schemaVersion >= 2) assert.equal(renderAppPreview(migrateAppSpec(trapped)), JSON.parse(expected).result.text, name);
  }

  const spec = specs.appSpec();
  const bare = run(['--spec', '@' + writeSpec(spec)]);
  const rows = run(['--spec', '@' + writeSpec({ ...spec, sampleData: rowsOf(spec) })]);
  assert.equal(bare.status, 0, bare.stderr);
  assert.deepEqual([rows.status, rows.stdout, rows.stderr], [bare.status, bare.stdout, bare.stderr]);
});

test('withoutSampleRows hands a spec without rows, or a value that is not a plain object, as it is', () => {
  const { withoutSampleRows } = require('../../../../../../plugins/model-apps/engine/support/spec-without-sample-rows.js');
  for (const value of [null, undefined, 42, 'spec', [{ sampleData: 1 }], { app: { name: 'A' } }]) assert.equal(withoutSampleRows(value), value);
  const spec = JSON.parse('{"app":{"name":"A"},"sampleData":{"t":[1]},"__proto__":{"x":1},"entities":[]}');
  const handed = withoutSampleRows(spec);
  assert.notEqual(handed, spec);
  assert.deepEqual(Object.keys(handed), ['app', '__proto__', 'entities']);
  assert.equal(Object.getPrototypeOf(handed), Object.prototype);
  assert.equal(handed.app, spec.app);
  assert.ok('sampleData' in spec, 'the caller keeps its rows');
});
