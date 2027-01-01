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
let { writerTablesVectors } = require('../../../engine/tests/helpers/writer-tables-vectors.js');

// The phases driven directly here hold no write permission (engine/transport/write-outcome.js): only a stock apply
// composition mints one, and without it a refused change set is settled by reading its columns by key, never sent again or created one by one.
// The tests that pin what the build decides once it MAY fall back are decision controls: under Node their bodies run over the authorized graph
// (helpers/authorized-decision-graph.js), a fresh copy of the plugin in which only that verdict says yes, and in a hosted realm over the bundle
// edited at that verdict alone (authorizedBundle). The other tests run over the plugin as it is.
const { authorizedDecisionGraph, authorizedBundle } = require('../helpers/authorized-decision-graph.js');
const GRAPH = authorizedDecisionGraph();
const VECTORS = require.resolve('../../../engine/tests/helpers/writer-tables-vectors.js');
async function authorized(body) {
  const normal = writerTablesVectors;
  return GRAPH.run(async (load) => {
    ({ writerTablesVectors } = load(VECTORS));
    try {
      return await body();
    } finally {
      writerTablesVectors = normal;
    }
  });
}
const decision = (name, ...rest) => { const body = rest.pop(); return test(name, ...rest, (...args) => authorized(() => body(...args))); };

const text = (vectors) => JSON.stringify(vectors, null, 1);
const nodeVectors = () => writerTablesVectors({
  dataModel: require('../../../../../../plugins/model-apps/engine/build/writer/data-model.js'),
  charts: require('../../../../../../plugins/model-apps/engine/build/writer/charts.js'),
  sampleData: require('../../../../../../plugins/model-apps/engine/build/writer/sample-data.js'),
  makeRunner: require('../../../../../../plugins/model-apps/engine/features/tables/entity-provision.js').makeRunner,
});

decision('under Node every call the slice sends was declared before it was sent, and every declared call was sent', async () => {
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
  // Nothing is said of what the app's users see: the table may be published for something else of it in the same run.
  assert.match(charts.descriptionRefused.warnings[0], /could not reconcile its description \([^]*\); (?:it was not written|whether it was written is not known), and the next build tries again\.$/);
  assert.equal(charts.descriptionRefused.answer, 'done', 'a refused description write does not fail the build');
  // A keyed group says nothing through the writer's diagnostics port; a customer with no key has its table read first, and says so.
  assert.deepEqual(sampleData.seeded.lines, []);
  assert.deepEqual(sampleData.seeded.sent.map((s) => s[0]), ['seedRecordGraph', 'seedRecordGraph']);
  assert.deepEqual(sampleData.keyless.sent.map((s) => s[0]), ['dataverse.get', 'dataverse.get', 'seedRecordGraph', 'seedRecordGraph']);
  assert.match(sampleData.keyless.lines.join(''), /^WARNING: the 2 sample row\(s\) for contoso_customer have no key, so a later build cannot match them\. /);
  assert.deepEqual(sampleData.securedThenSeeded.sent.map((s) => s[0]), ['dataverse.get', 'seedRecordGraph', 'seedRecordGraph']);
  assert.equal(sampleData.refusedUnsecured.answer.threw.code, 'COLUMN_NOT_SECURED');
  assert.deepEqual(sampleData.refusedUnsecured.sent.map((s) => s[0]), ['dataverse.get'], 'no row is sent once a seeded secured column is found unsecured');
});

decision('in a hosted realm the slice sends, says and answers what it does under Node, and reaches for nothing the worker lacks', async () => {
  const { createHostedRealm } = require('../../../engine/tests/helpers/hosted-realm.js');
  const { createRealmCopy } = require('../../../engine/tests/helpers/realm-copy.js');
  const hosted = createHostedRealm({
    entries: { dataModel: 'build/writer/data-model.js', charts: 'build/writer/charts.js', sampleData: 'build/writer/sample-data.js', ep: 'features/tables/entity-provision.js' },
    helpers: { provisionVectors: 'entity-provision-vectors.js', vectors: 'writer-tables-vectors.js' },
    mutate: authorizedBundle,
  });
  const copy = createRealmCopy({ realm: hosted.realm });
  const run = copy.toHost(hosted.helpers.vectors.writerTablesVectors);
  const inRealm = await run({
    dataModel: copy.toHost(hosted.engine.dataModel),
    charts: copy.toHost(hosted.engine.charts),
    sampleData: copy.toHost(hosted.engine.sampleData),
    makeRunner: copy.toHost(hosted.engine.ep.makeRunner),
  });
  // What the realm decides once it may: the lag waited out and its change set sent again, as under Node.
  const { lagOnce } = JSON.parse(text(inRealm)).dataModelThenCharts;
  assert.deepEqual([lagOnce.waits, lagOnce.sent.filter((s) => s[0] === 'createColumns').length], [[1125], 3], 'in the realm, the lag\'s change set is sent again');
  assert.equal(text(inRealm), text(await nodeVectors()));
  assert.deepEqual(hosted.trespass(), [], 'the slice reached for nothing the hosting worker lacks');
});

// The same slice over the plugin as it is, under Node and in a hosted realm whose bundle is not edited: driven directly, the phase holds no write
// permission, so the lag's refusal of the first table's change set is not sent again and no column is sent on its own - the column is read
// by its key and the build stops - and both realms do exactly that.
test('driven directly with no write permission, the refused change set is read by key in both realms: not sent again, no column on its own', async () => {
  const { createHostedRealm } = require('../../../engine/tests/helpers/hosted-realm.js');
  const { createRealmCopy } = require('../../../engine/tests/helpers/realm-copy.js');
  const hosted = createHostedRealm({
    entries: { dataModel: 'build/writer/data-model.js', charts: 'build/writer/charts.js', sampleData: 'build/writer/sample-data.js', ep: 'features/tables/entity-provision.js' },
    helpers: { provisionVectors: 'entity-provision-vectors.js', vectors: 'writer-tables-vectors.js' },
  });
  const copy = createRealmCopy({ realm: hosted.realm });
  const inRealm = await copy.toHost(hosted.helpers.vectors.writerTablesVectors)({
    dataModel: copy.toHost(hosted.engine.dataModel),
    charts: copy.toHost(hosted.engine.charts),
    sampleData: copy.toHost(hosted.engine.sampleData),
    makeRunner: copy.toHost(hosted.engine.ep.makeRunner),
  });
  const node = await nodeVectors();
  assert.equal(text(inRealm), text(node));
  const { lagOnce } = node.dataModelThenCharts;
  const names = [...lagOnce.sent, ...lagOnce.undeclared].map((s) => s[0]);
  assert.equal(names.filter((n) => n === 'createColumns').length, 1, 'the change set is sent once');
  assert.ok(!names.includes('createColumn'), 'no column is sent on its own');
  const after = lagOnce.sent[lagOnce.sent.findIndex((s) => s[0] === 'createColumns') + 1];
  assert.match(String(after && after[1]), /^\/EntityDefinitions\(LogicalName='contoso_customer'\)\/Attributes\(LogicalName='contoso_tier'\)/, 'the column is read by its key');
  assert.equal(lagOnce.answer.threw && lagOnce.answer.threw.name, 'BuildHalt', 'the build stops');
});

// The run's form reconcile (engine/build/writer/run-form-reconcile.js) only wires the form steps onto a run, so its proof is
// that it loads where the hosting worker runs the engine, with every require inside engine/ and no global the worker lacks.
test('the run\'s form reconcile loads in bare V8 and in a hosted realm', () => {
  const { loadBare } = require('../../../engine/tests/helpers/bare-vm.js');
  const { createHostedRealm } = require('../../../engine/tests/helpers/hosted-realm.js');
  const entries = { formReconcile: 'build/writer/run-form-reconcile.js' };
  assert.equal(typeof loadBare(entries).exports.formReconcile.setupFormReconcile, 'function');
  const hosted = createHostedRealm({ entries });
  assert.equal(typeof hosted.engine.formReconcile.setupFormReconcile, 'function');
  assert.deepEqual(hosted.trespass(), [], 'loading reached for nothing the hosting worker lacks');
});
