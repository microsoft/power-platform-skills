'use strict'; // @test area=build layer=unit kind=behaviour
// The views slice of the build writer that the engine now holds — the views phase and the default views' enrichment
// (engine/build/writer/views.js), with the workspace's default-view holds (engine/features/views/default-view-holds.js) on an
// in-memory workspace — runs in a hosted realm (engine/tests/helpers/hosted-realm.js: the hosting worker's globals only, no Node
// built-in) and sends there exactly what it sends under Node. The scenarios and the strict client are
// engine/tests/helpers/writer-views-vectors.js: every call is declared, with its answer, before the phase sends it, and a call not
// declared next is refused and recorded. The SDK is marked as one answering typed outcomes through the compat facade
// (engine/transport/push-result.js) and the views part reads that mark through the contract (engine/contract/typed-outcomes.js), so a
// typed scenario is also the proof that one marked outcome crosses the two with one symbol, in each realm. The HTTP the declared
// calls become is the route oracle's (scripts/tests/record-route-oracle.js --check).
const test = require('node:test');
const assert = require('node:assert/strict');
const { writerViewsVectors } = require('../../../engine/tests/helpers/writer-views-vectors.js');

const text = (vectors) => JSON.stringify(vectors, null, 1);
const nodeVectors = () => writerViewsVectors({
  views: require('../../../../../../plugins/model-apps/engine/build/writer/views.js'),
  makeRunner: require('../../../../../../plugins/model-apps/engine/features/tables/entity-provision.js').makeRunner,
  createDefaultViewHolds: require('../../../../../../plugins/model-apps/engine/features/views/default-view-holds.js').createDefaultViewHolds,
  markGuardedDeletes: require('../../../../../../plugins/model-apps/engine/transport/push-result.js').markGuardedDeletes,
});

const GUID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const HOLDS = '/work/contoso/default-view-holds.json';
const tablesSent = (run) => run.sent.map((s) => s[1]);
const notesNamed = (run, name) => run.notes.filter((n) => n[0] === name);

test('under Node every call the slice sends was declared before it was sent, and every declared call was sent', async () => {
  const vectors = await nodeVectors();
  for (const [name, run] of Object.entries(vectors)) {
    assert.equal(run.answer, 'done', `${name}: the phase did not finish`);
    assert.deepEqual(run.undeclared, [], `${name}: a call nobody declared`);
    assert.deepEqual(run.left, [], `${name}: a declared call never sent`);
  }
  const { created, untyped, typedHeld, typedDeferred, persistedHold } = vectors;
  // Three views, keyed entity|name; the two declared under one name keep the last as the key's id and list the first apart.
  assert.deepEqual(created.result.created.views, { 'contoso_customer|Customers by city': GUID(21), 'contoso_ticket|Open tickets': GUID(23) });
  assert.deepEqual(created.result.created.sameNamedViews, [{ entity: 'contoso_ticket', id: GUID(22), key: 'open-a', name: 'Open tickets' }]);
  // Untyped: both tables enriched; the routed one published through the managed route; no workspace record is touched.
  assert.deepEqual(tablesSent(untyped), ['contoso_customer', 'contoso_ticket']);
  assert.deepEqual(notesNamed(untyped, 'publishManaged').map((n) => n[1]), [['contoso_customer']]);
  assert.deepEqual(untyped.workspace, []);
  // Typed, a view in doubt: its table is withheld on the barrier and recorded in the workspace; only the other table is published.
  assert.deepEqual(typedHeld.withheld.map((w) => w.table), ['contoso_customer']);
  assert.match(typedHeld.withheld[0].blockedBy[0], new RegExp(`view ${GUID(32)} may hold a write the workspace did not record`));
  assert.deepEqual(typedHeld.workspace.map(([p]) => p), [HOLDS]);
  assert.deepEqual(JSON.parse(typedHeld.workspace[0][1]).holds[Object.keys(JSON.parse(typedHeld.workspace[0][1]).holds)[0]], { contoso_customer: [GUID(32)] });
  assert.deepEqual(notesNamed(typedHeld, 'publishOne').map((n) => [n[2], n[3]]), [[GUID(41), 'contoso_ticket']]);
  // Typed, publish deferred to phase 8: each record is owed, nothing is published here.
  assert.deepEqual(notesNamed(typedDeferred, 'owed').map((n) => n[1]), ['contoso_customer', 'contoso_ticket']);
  assert.deepEqual([...notesNamed(typedDeferred, 'publishOne'), ...notesNamed(typedDeferred, 'publishManaged')], []);
  // A later invocation: the recorded hold is loaded first, so the held table is never enriched again.
  assert.deepEqual(tablesSent(persistedHold), ['contoso_ticket']);
  assert.deepEqual(persistedHold.withheld.map((w) => w.table), ['contoso_customer']);
});

test('in a hosted realm the slice sends, says and answers what it does under Node, and reaches for nothing the worker lacks', async () => {
  const { createHostedRealm } = require('../../../engine/tests/helpers/hosted-realm.js');
  const { createRealmCopy } = require('../../../engine/tests/helpers/realm-copy.js');
  const hosted = createHostedRealm({
    entries: {
      views: 'build/writer/views.js', ep: 'features/tables/entity-provision.js',
      holds: 'features/views/default-view-holds.js', compat: 'transport/push-result.js',
    },
    helpers: { provisionVectors: 'entity-provision-vectors.js', vectors: 'writer-views-vectors.js' },
  });
  const copy = createRealmCopy({ realm: hosted.realm });
  const run = copy.toHost(hosted.helpers.vectors.writerViewsVectors);
  const inRealm = await run({
    views: copy.toHost(hosted.engine.views),
    makeRunner: copy.toHost(hosted.engine.ep.makeRunner),
    createDefaultViewHolds: copy.toHost(hosted.engine.holds.createDefaultViewHolds),
    markGuardedDeletes: copy.toHost(hosted.engine.compat.markGuardedDeletes),
  });
  assert.equal(text(inRealm), text(await nodeVectors()));
  assert.deepEqual(hosted.trespass(), [], 'the slice reached for nothing the hosting worker lacks');
});

// The writer's call inputs (engine/build/writer/call-inputs.js) only gather a run's inputs, so its proof is that it loads where the
// hosting worker runs the engine, with every require inside engine/ and no global the worker lacks.
test('the writer\'s call inputs load in bare V8 and in a hosted realm', () => {
  const { loadBare } = require('../../../engine/tests/helpers/bare-vm.js');
  const { createHostedRealm } = require('../../../engine/tests/helpers/hosted-realm.js');
  const entries = { callInputs: 'build/writer/call-inputs.js' };
  const exported = Object.keys(require('../../../../../../plugins/model-apps/engine/build/writer/call-inputs.js'));
  assert.deepEqual(Object.keys(loadBare(entries).exports.callInputs), exported);
  const hosted = createHostedRealm({ entries });
  assert.deepEqual([...Object.keys(hosted.engine.callInputs)], exported);
  assert.deepEqual(hosted.trespass(), [], 'loading reached for nothing the hosting worker lacks');
});
