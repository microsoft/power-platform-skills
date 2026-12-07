'use strict'; // @test area=build layer=unit kind=behaviour
// The tables slice of the build writer that the engine now holds — the data-model phase (engine/build/writer/data-model.js, waiting for a
// table just made through the writer's lag port), the charts phase (engine/build/writer/charts.js, its chart
// definitions from view-defs.js) and the sample-data phase (engine/build/writer/sample-data.js, its check of the seeded secured
// columns from field-security-steps.js) — runs in a hosted realm (engine/tests/helpers/hosted-realm.js: the hosting worker's
// globals only, no Node built-in) and sends there exactly what it sends under Node. The scenarios and the strict client are
// engine/tests/helpers/writer-tables-vectors.js: every call is declared, with its answer, before the phase sends it, and a call not
// declared next is refused and recorded. The phases reach Dataverse only through the provisioning client and the SDK they are
// handed, so the requests compared are the calls on those, in order and with their arguments; the HTTP those calls become is the
// route oracle's (scripts/tests/record-route-oracle.js --check).
//
// Not in the slice: the views phase, which runs between them in a build (engine/build/writer/views.js); its proof is
// writer-views-bare-v8.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const { writerTablesVectors } = require('../../engine/tests/helpers/writer-tables-vectors.js');

const text = (vectors) => JSON.stringify(vectors, null, 1);
const nodeVectors = () => writerTablesVectors({
  dataModel: require('../../../../../plugins/model-apps/engine/build/writer/data-model.js'),
  charts: require('../../../../../plugins/model-apps/engine/build/writer/charts.js'),
  sampleData: require('../../../../../plugins/model-apps/engine/build/writer/sample-data.js'),
  makeRunner: require('../../../../../plugins/model-apps/engine/features/tables/entity-provision.js').makeRunner,
});

test('under Node every call the slice sends was declared before it was sent, and every declared call was sent', async () => {
  const vectors = await nodeVectors();
  for (const [group, runs] of Object.entries(vectors)) {
    for (const [name, run] of Object.entries(runs)) {
      assert.deepEqual(run.undeclared, [], `${group}.${name}: a call nobody declared`);
      assert.deepEqual(run.left, [], `${group}.${name}: a declared call never sent`);
    }
  }
  const { dataModelThenCharts, charts, sampleData } = vectors;
  // The data model made, then both charts; with the lag of a table just made, one wait (1 s plus a quarter of the jitter's 0.5) and one resend.
  assert.equal(dataModelThenCharts.created.answer, 'done');
  assert.deepEqual(Object.keys(dataModelThenCharts.created.result.created.charts), ['contoso_customer|Customers by tier', 'contoso_ticket|Tickets by priority']);
  assert.deepEqual(dataModelThenCharts.created.waits, []);
  assert.equal(dataModelThenCharts.lagOnce.answer, 'done');
  assert.deepEqual(dataModelThenCharts.lagOnce.waits, [1125]);
  assert.deepEqual(dataModelThenCharts.lagOnce.sent.filter((s) => s[0] === 'createColumns').length, 3);
  assert.deepEqual(charts.describedAgain.sent.map((s) => s[0]), ['findArtifact', 'createArtifact', 'pushArtifact', 'addSolutionComponent', 'findArtifact', 'fetchArtifact', 'getArtifact', 'updateRecord']);
  assert.match(charts.descriptionRefused.warnings[0], /could not reconcile its description/);
  assert.equal(charts.descriptionRefused.answer, 'done', 'a refused description write does not fail the build');
  // Every group is keyed, so the phase says nothing through the writer's diagnostics port; a customer with no key is refused before any row is sent.
  assert.deepEqual(sampleData.seeded.lines, []);
  assert.deepEqual(sampleData.seeded.sent.map((s) => s[0]), ['seedRecordGraph', 'seedRecordGraph']);
  assert.match(sampleData.refusedKeyless.answer.threw.message, /^sample-data failed: sampleData\['contoso_customer'\]\[1\]: this row has no contoso_name value/);
  assert.deepEqual([sampleData.refusedKeyless.sent, sampleData.refusedKeyless.lines], [[], []]);
  assert.deepEqual(sampleData.securedThenSeeded.sent.map((s) => s[0]), ['dataverse.get', 'seedRecordGraph', 'seedRecordGraph']);
  assert.equal(sampleData.refusedUnsecured.answer.threw.code, 'COLUMN_NOT_SECURED');
  assert.deepEqual(sampleData.refusedUnsecured.sent.map((s) => s[0]), ['dataverse.get'], 'no row is sent once a seeded secured column is found unsecured');
});

test('in a hosted realm the slice sends, says and answers what it does under Node, and reaches for nothing the worker lacks', async () => {
  const { createHostedRealm } = require('../../engine/tests/helpers/hosted-realm.js');
  const { createRealmCopy } = require('../../engine/tests/helpers/realm-copy.js');
  const hosted = createHostedRealm({
    entries: { dataModel: 'build/writer/data-model.js', charts: 'build/writer/charts.js', sampleData: 'build/writer/sample-data.js', ep: 'features/tables/entity-provision.js' },
    helpers: { provisionVectors: 'entity-provision-vectors.js', vectors: 'writer-tables-vectors.js' },
  });
  const copy = createRealmCopy({ realm: hosted.realm });
  const run = copy.toHost(hosted.helpers.vectors.writerTablesVectors);
  const inRealm = await run({
    dataModel: copy.toHost(hosted.engine.dataModel),
    charts: copy.toHost(hosted.engine.charts),
    sampleData: copy.toHost(hosted.engine.sampleData),
    makeRunner: copy.toHost(hosted.engine.ep.makeRunner),
  });
  assert.equal(text(inRealm), text(await nodeVectors()));
  assert.deepEqual(hosted.trespass(), [], 'the slice reached for nothing the hosting worker lacks');
});

// The run's form reconcile (engine/build/writer/run-form-reconcile.js) only wires the form steps onto a run, so its proof is
// that it loads where the hosting worker runs the engine, with every require inside engine/ and no global the worker lacks.
test('the run\'s form reconcile loads in bare V8 and in a hosted realm', () => {
  const { loadBare } = require('../../engine/tests/helpers/bare-vm.js');
  const { createHostedRealm } = require('../../engine/tests/helpers/hosted-realm.js');
  const entries = { formReconcile: 'build/writer/run-form-reconcile.js' };
  assert.equal(typeof loadBare(entries).exports.formReconcile.setupFormReconcile, 'function');
  const hosted = createHostedRealm({ entries });
  assert.equal(typeof hosted.engine.formReconcile.setupFormReconcile, 'function');
  assert.deepEqual(hosted.trespass(), [], 'loading reached for nothing the hosting worker lacks');
});
