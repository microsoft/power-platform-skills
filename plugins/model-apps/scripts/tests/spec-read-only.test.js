'use strict'; // @test area=engine-core layer=unit kind=behaviour
// The spec operations read the admitted App Spec as it is, with no second copy of their own (engine/snapshot.js), so each must
// change nothing in it; and every port a host injects is handed a mutable copy of its own, save the command line's own stock
// read-only methods (engine/support/local-inputs.js), and every answer is the caller's own. engine/tests/helpers/spec-read-only-vectors.js
// runs every one of them over a corpus of specs — the route oracle's build families, a legacy (version 1) spec, and the memory
// budget's shapes (sample rows, many tables, an inline web resource, page files) at a small size — through the engine and directly
// on a deeply frozen and on a mutable copy, with ports that write into what they are handed. Each answers the same frozen as
// mutable, leaves the mutable copy as it was, and does so on Node's modules and in a hosted realm (bare V8) alike. Its ports are
// stand-ins: app.plan's delegate (the legacy build plan) is a stub here, so what the real one does with its copy is the build
// recorders' to show; the real page-file check, which the host hands the frozen spec, is run on frozen specs below.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { nodeUrlFacts } = require('../../engine/tests/helpers/node-url-facts.js');
const { specReadOnlyVectors } = require('../../engine/tests/helpers/spec-read-only-vectors.js');
const { specs } = require('./fixtures/route-oracle/build/scenarios.js');

const urlText = (text, base) => JSON.stringify(nodeUrlFacts(text, base));

// The memory budget's inputs (helpers/memory-budget.js generate), each at a size a unit test runs in milliseconds.
function memoryShapes() {
  const base = () => ({
    schemaVersion: 2,
    solution: { uniqueName: 'ContosoKitchen', displayName: 'Contoso Kitchen', publisherPrefix: 'contoso' },
    app: { name: 'Memory Review' },
    entities: [{ schemaName: 'contoso_project', displayName: 'Project', pluralName: 'Projects', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [{ schemaName: 'contoso_notes', displayName: 'Notes', type: 'Text' }] }],
    appShell: { areas: [{ label: 'Work', groups: [{ label: 'Projects', subAreas: [{ entity: 'contoso_project', title: 'Projects' }] }] }] },
  });
  const rows = base();
  rows.sampleData = { contoso_project: Array.from({ length: 50 }, (_, i) => ({ contoso_name: `P${i}`, contoso_notes: `note ${i}` })) };
  const wide = base();
  const columns = Array.from({ length: 5 }, (_, j) => ({ schemaName: `contoso_field${j}`, displayName: `Field ${j}`, type: 'Text' }));
  wide.entities = Array.from({ length: 4 }, (_, i) => ({ schemaName: `contoso_project${i}`, displayName: `Project ${i}`, pluralName: `Projects ${i}`, primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns }));
  wide.appShell.areas[0].groups[0].subAreas = [{ entity: 'contoso_project0', title: 'Projects' }];
  const inline = base();
  inline.webResources = [{ name: 'contoso_benchmark.js', displayName: 'Benchmark source', type: 'js', content: '/* source */' }];
  const pages = base();
  pages.pages = [0, 1].map((i) => ({ key: `page${i}`, name: `Page ${i}`, purpose: `Review ${i}`, dataSources: ['contoso_project'], source: { kind: 'tsx', codeFile: `Page${i}.tsx` } }));
  pages.appShell.areas[0].groups[0].subAreas.push(...pages.pages.map((p) => ({ page: p.key, title: p.name })));
  return [['sample rows', rows], ['many tables', wide], ['inline web resource', inline], ['page files', pages]];
}

// A version 1 spec: no schemaVersion, pages named rather than keyed, so the migration rewrites it into a new object.
const legacySpec = () => ({
  solution: { uniqueName: 'ContosoLegacy', publisherPrefix: 'contoso' },
  app: { name: 'Legacy' },
  entities: [{ schemaName: 'contoso_task', displayName: 'Task', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] }],
  pages: [{ name: 'Overview', purpose: 'A page.', dataSources: [], source: { kind: 'tsx', codeFile: 'Overview.tsx' } }],
  appShell: { areas: [{ label: 'Work', groups: [{ label: 'Plan', subAreas: [{ page: 'Overview', title: 'Overview' }] }] }] },
});

const CORPUS = [
  ...['appSpec', 'ruleSpec', 'declaredFormSpec', 'declaredDashboardSpec', 'managedSpec', 'protectedSpec', 'configSpec', 'pageSpec', 'viewSpec']
    .map((name) => ({ name, spec: specs[name]() })),
  { name: 'noteFormSpec', spec: specs.noteFormSpec(['contoso_name']) },
  { name: 'legacy (version 1)', spec: legacySpec() },
  ...memoryShapes().map(([name, spec]) => ({ name, spec })),
];

test('each spec operation reads the spec it is handed and changes nothing in it, every injected port owns what it is handed, and every answer is the caller own', async () => {
  const vectors = await specReadOnlyVectors(urlText, CORPUS);
  assert.equal(vectors.length, CORPUS.length * 10 * 2);
  for (const v of vectors) {
    assert.equal(v.frozen, v.mutable, `${v.name}: the frozen run answers as the mutable one`);
    assert.ok(!/"threw"/.test(v.frozen), `${v.name}: nothing threw: ${v.frozen.slice(0, 300)}`);
    assert.equal(v.unchanged, true, `${v.name}: the mutable copy is as it was`);
    assert.equal(v.answerFrozen, false, `${v.name}: no object in an answer is frozen`);
    // A port that writes is handed a copy of its own; only the host's named read-only methods are handed the snapshot itself (a
    // legacy spec's, the migration's new object). No call sees what another wrote.
    for (const [port, frozen, clean] of v.handed) {
      const shared = v.trusted && (port === 'files.appSourceFileErrors' || port === 'environment.verifyDeployment') && !v.name.startsWith('legacy');
      assert.equal(frozen, shared, `${v.name}: ${port} was handed ${shared ? 'the deeply frozen snapshot' : 'a copy of its own'}`);
      assert.equal(clean, true, `${v.name}: ${port} saw no earlier call's write`);
    }
    if (v.engine !== null) {
      assert.ok(JSON.parse(v.engine).ok !== undefined, v.name);
      assert.ok(!/"threw"|Cannot assign|read.only/.test(v.engine), `${v.name}: ${v.engine.slice(0, 300)}`);
      assert.equal(v.engineAgain, v.engine, `${v.name}: a second run, after the caller wrote into the first answer, answers the same`);
    }
  }
  // Every port that takes a spec was reached somewhere, frozen; and the engine answered every family that is not native.
  const reached = new Set(vectors.flatMap((v) => v.handed.map(([port]) => port)));
  assert.deepEqual([...reached].sort(), ['environment.readAppAccess', 'environment.verifyDeployment', 'files.appSourceFileErrors', 'legacy.planBuild']);
  assert.ok(vectors.some((v) => v.handed.some(([, frozen]) => frozen)), 'a named read-only port was handed the snapshot itself');
  assert.ok(vectors.filter((v) => v.op === 'app.teardown.plan').some((v) => JSON.parse(v.frozen).answer.lines), 'a teardown preview was drawn');
  assert.ok(vectors.filter((v) => v.op === 'spec.render').some((v) => /"text"/.test(v.frozen)), 'a view was drawn');
});

test('the host stock page-file check, which the engine hands its frozen snapshot, reads a deeply frozen spec and answers as on a mutable one', () => {
  const { appSourceFileErrors } = require('../lib/content-hash.js');
  const deepFreeze = (value) => { if (value !== null && typeof value === 'object') { Object.values(value).forEach(deepFreeze); Object.freeze(value); } return value; };
  const appDir = path.join(__dirname, 'fixtures', 'no-such-app-folder');
  let checked = 0;
  for (const { name, spec } of CORPUS) {
    const mutable = JSON.parse(JSON.stringify(spec));
    const answer = appSourceFileErrors(mutable, appDir);
    assert.deepEqual(appSourceFileErrors(deepFreeze(JSON.parse(JSON.stringify(spec))), appDir), answer, name);
    assert.deepEqual(mutable, JSON.parse(JSON.stringify(spec)), `${name}: the spec is as it was`);
    checked += answer.length;
  }
  assert.ok(checked > 0, 'some page source file was looked for');
});
test('the command line host hands a port a caller injects a copy of its own, and only its own stock methods the frozen snapshot', async () => {
  const { createNodeEngine, NODE_CAPABILITIES } = require('../host/engine-node-core.js');
  const spec = { ...CORPUS.find((c) => c.name === 'page files').spec };
  const handed = [];
  const writer = (port) => (s) => { handed.push([port, Object.isFrozen(s)]); s.wrote = port; return port === 'files' ? [] : { ok: true, report: { app: s.app } }; };
  const injected = createNodeEngine({ env: {}, files: { appSourceFileErrors: writer('files') }, environment: { verifyDeployment: (input) => writer('verify')(input.spec) } });
  const lint = await injected.run({ op: 'spec.lint', input: { spec, appDir: path.join(__dirname, 'fixtures', 'no-such-app-folder') } });
  assert.equal(lint.ok, true, JSON.stringify(lint.error));
  const verify = await injected.run({ op: 'app.verify', input: { spec, env: 'https://contoso.crm.dynamics.com', specPath: 'app-spec.json', workspaceDir: 'w' } });
  assert.equal(verify.ok, true, JSON.stringify(verify.error));
  verify.result.report.app.callerWrote = true;
  assert.deepEqual(handed, [['files', false], ['verify', false]], 'each injected port was handed a copy it could write into');
  // The host's own stock page-file check (named read-only by identity) reads the frozen snapshot and finds the missing files.
  const stock = createNodeEngine({ env: {}, files: { appSourceFileErrors: NODE_CAPABILITIES.files.appSourceFileErrors } });
  const stockLint = await stock.run({ op: 'spec.lint', input: { spec, appDir: path.join(__dirname, 'fixtures', 'no-such-app-folder') } });
  assert.equal(stockLint.ok, true, JSON.stringify(stockLint.error));
  assert.equal(stockLint.result.errors.filter((e) => /codeFile 'Page\d\.tsx' does not exist/.test(e)).length, 2);
});
test('verify-model-app.js marks its deployment check as a stock read-only port before main() runs, so the host recognises it', () => {
  // readOnlyPorts recognises the ports this plugin marked; marked only after main() started (or not at all), the command line's own
  // check was not recognised and every verify copied the spec once more (verify r128 needed 80 MiB instead of 64).
  const source = require('node:fs').readFileSync(path.join(__dirname, '..', 'verify-model-app.js'), 'utf8');
  const exported = source.indexOf('module.exports = {');
  assert.ok(exported > 0 && exported < source.indexOf('if (require.main === module)'), 'module.exports precedes the main() call');
  const { readOnlyPorts, NODE_CAPABILITIES } = require('../host/engine-node-core.js');
  const { verifyDeployment } = require('../verify-model-app.js');
  assert.deepEqual(readOnlyPorts({ files: NODE_CAPABILITIES.files, environment: { verifyDeployment } }), ['files.appSourceFileErrors', 'environment.verifyDeployment']);
  assert.deepEqual(readOnlyPorts({ files: { appSourceFileErrors: () => [] }, environment: { verifyDeployment: (...a) => verifyDeployment(...a) } }), []);
});
test('the same in a hosted realm (bare V8) as on Node', async () => {
  const { createHostedRealm } = require('../../engine/tests/helpers/hosted-realm.js');
  const { createRealmCopy } = require('../../engine/tests/helpers/realm-copy.js');
  const hosted = createHostedRealm({
    entries: {
      index: 'index.js', services: 'services.js', snapshot: 'snapshot.js', localInputs: 'support/local-inputs.js',
      validate: 'operations/spec-validate.js', lint: 'operations/spec-lint.js', render: 'operations/spec-render.js',
      verify: 'operations/app-verify.js', plan: 'operations/app-plan.js', teardownPlan: 'operations/app-teardown-plan.js',
    },
    helpers: { vectors: 'spec-read-only-vectors.js' },
  });
  const copy = createRealmCopy({ realm: hosted.realm });
  const inRealm = await copy.toHost(hosted.helpers.vectors.specReadOnlyVectors)(copy.toBare(urlText), copy.toBare(CORPUS));
  assert.deepEqual(inRealm, await specReadOnlyVectors(urlText, CORPUS));
  assert.deepEqual(hosted.trespass(), [], 'the operations reached for nothing the hosting worker lacks');
});
