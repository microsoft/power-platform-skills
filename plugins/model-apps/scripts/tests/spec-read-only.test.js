'use strict'; // @test area=engine-core layer=unit kind=behaviour
// The spec operations read the admitted App Spec as it is, with no second copy of their own (engine/snapshot.js), so each must
// change nothing in it. engine/tests/helpers/spec-read-only-vectors.js runs every one of them over a corpus of specs — the route
// oracle's build families, a legacy (version 1) spec, and the memory review's shapes (sample rows, many tables, an inline web
// resource, page files) at a small size — through the engine and directly on a deeply frozen and on a mutable copy. Each answers the
// same frozen as mutable, leaves the mutable copy as it was, and hands every port a deeply frozen spec; and does so on Node's modules
// and in a hosted realm (bare V8) alike.
const test = require('node:test');
const assert = require('node:assert/strict');
const { nodeUrlFacts } = require('../../engine/tests/helpers/node-url-facts.js');
const { specReadOnlyVectors } = require('../../engine/tests/helpers/spec-read-only-vectors.js');
const { specs } = require('./fixtures/route-oracle/build/scenarios.js');

const urlText = (text, base) => JSON.stringify(nodeUrlFacts(text, base));

// The memory review's inputs (helpers/memory-budget.js generate), each at a size a unit test runs in milliseconds.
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

test('each spec operation reads the spec it is handed and changes nothing in it, through the engine and directly', async () => {
  const vectors = await specReadOnlyVectors(urlText, CORPUS);
  assert.equal(vectors.length, CORPUS.length * 10);
  for (const v of vectors) {
    assert.equal(v.frozen, v.mutable, `${v.name}: the frozen run answers as the mutable one`);
    assert.ok(!/"threw"/.test(v.frozen), `${v.name}: nothing threw: ${v.frozen.slice(0, 300)}`);
    assert.equal(v.unchanged, true, `${v.name}: the mutable copy is as it was`);
    // A legacy spec's ports are handed the migration's new object (its own, mutable); every other spec's, the frozen snapshot — but
    // app.plan's delegate, which is handed a copy of its own it may change (pinned in scripts/tests/engine-admission-pins.test.js).
    if (!v.name.startsWith('legacy')) {
      for (const [port, frozen] of v.handed) {
        const owned = port === 'legacy.planBuild';
        assert.equal(frozen, !owned, `${v.name}: ${port} was handed ${owned ? 'a copy of its own' : 'a deeply frozen spec'}`);
      }
    }
    if (v.engine !== null) assert.ok(JSON.parse(v.engine).ok !== undefined, v.name);
  }
  // Every port that takes a spec was reached somewhere, frozen; and the engine answered every family that is not native.
  const reached = new Set(vectors.flatMap((v) => v.handed.map(([port]) => port)));
  assert.deepEqual([...reached].sort(), ['environment.readAppAccess', 'environment.verifyDeployment', 'files.appSourceFileErrors', 'legacy.planBuild']);
  assert.ok(vectors.filter((v) => v.op === 'app.teardown.plan').some((v) => JSON.parse(v.frozen).answer.lines), 'a teardown preview was drawn');
  assert.ok(vectors.filter((v) => v.op === 'spec.render').some((v) => /"text"/.test(v.frozen)), 'a view was drawn');
});

test('the same in a hosted realm (bare V8) as on Node', async () => {
  const { createHostedRealm } = require('../../engine/tests/helpers/hosted-realm.js');
  const { createRealmCopy } = require('../../engine/tests/helpers/realm-copy.js');
  const hosted = createHostedRealm({
    entries: {
      index: 'index.js', services: 'services.js',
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
