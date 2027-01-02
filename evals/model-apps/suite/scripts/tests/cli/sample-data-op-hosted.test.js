'use strict'; // @test area=cli layer=unit kind=behaviour
// The engine's sample-data operations: data.plan previews the build's sample-data steps, data.add WRITES sample rows in a user's
// environment. Their vectors (engine/tests/helpers/sample-data-op-vectors.js) run each scenario twice over its own copy of a stand-in
// environment: through the engine, and as the build's sample-data phase called directly. The steps, warning lines, inserts sent, ids
// recorded and refusals must be the phase's own: two keyed groups, a keyless group (refused before any group is sent), the data
// model in the same build or not, an insert whose answer is lost (stopped, not sent again), a re-run after it (the keyed rows found, none
// inserted twice) and a re-run in one invocation (neither group inserted twice). A host missing a port is refused by name before any row is read or sent.
// Run on Node's modules and inside a hosted realm (the hosting worker's globals only, the engine one bundle), both answer the same.
const test = require('node:test');
const assert = require('node:assert/strict');
const { sampleDataOpVectors } = require('../../../engine/tests/helpers/sample-data-op-vectors.js');
// "Through the engine" here is the command line's engine (helpers/command-line-engine.js): it is the command line that these vectors
// hold to the runner call for call, the thrown error itself included. (In the hosted realm below the engine is the public entry's,
// and is held to the same vectors run through that entry on Node.)
const { createCommandLineEngine } = require('../../../engine/tests/helpers/command-line-engine.js');

const byName = (vectors) => Object.fromEntries(vectors.scenarios.map((s) => [s.name, s]));

test('sample data through the engine: the phase\'s own steps, lines, inserts and refusals, call for call', async () => {
  const vectors = await sampleDataOpVectors({ createEngine: createCommandLineEngine });
  for (const [name, plan] of Object.entries(vectors.plans)) assert.deepEqual(plan.viaOp, plan.direct, name);
  assert.equal(vectors.plans.secured.viaOp.steps[0].label, 'secured columns before sample data');
  assert.ok(!vectors.plans.securedWithDataModel.viaOp.steps.some((s) => s.label === 'secured columns before sample data'));
  for (const scenario of vectors.scenarios) {
    assert.deepEqual(scenario.viaOp, scenario.direct, scenario.name);
    // Before the phase it asks once who has the collection names, and not where the build did so already.
    assert.deepEqual(scenario.names, scenario.dataModelInRun ? { reads: 0, first: false } : { reads: 1, first: true }, scenario.name);
    assert.deepEqual(scenario.held.viaOp, scenario.held.direct, `${scenario.name}: the environment holds the same rows`);
  }
  const s = byName(vectors);
  assert.equal(s['an insert whose answer is lost'].viaOp.failure.code, 'SAMPLE_DATA_OUTCOME_UNKNOWN');
  // A host that embeds the engine (the public entry) is not handed what the phase threw; it is handed that code.
  assert.equal(byName(await sampleDataOpVectors())['an insert whose answer is lost'].viaOp.failure.code, 'SAMPLE_DATA_OUTCOME_UNKNOWN');
  assert.deepEqual(s['an insert whose answer is lost'].viaOp.log, ['seed contoso_customer matchOn=contoso_name rows=2 inserted=2'], 'stopped: not sent again, the next table not sent');
  assert.equal(s['a re-run after a lost answer'].held.viaOp.contoso_customer.length, 2, 'the keyed rows are not inserted twice');
  assert.match(s['a re-run after a lost answer'].viaOp.log[0], /inserted=0$/);
  assert.equal(s['a re-run in the same invocation'].held.viaOp.contoso_ticket.length, 2, 'the ticket rows are not inserted twice');
  assert.deepEqual(s['insert two keyed groups'].viaOp.lines, [], 'a keyed group prints no warning');
  const keyless = s['a keyless group into an empty table'].viaOp;
  assert.deepEqual(keyless.answer, { tables: [{ table: 'contoso_customer', rows: 2 }, { table: 'contoso_ticket', rows: 2 }] });
  assert.match(keyless.lines.join(''), /^WARNING: the 2 sample row\(s\) for contoso_ticket have no key, so a later build cannot match them\. /);
  // Counted right before its own rows, after the rows of the table before it: what another run added meanwhile is seen.
  const at = (what) => { const i = keyless.log.findIndex((l) => l.includes(what)); assert.notEqual(i, -1, what); return i; };
  assert.ok(at('seed contoso_customer') < at('$count=true') && at('$count=true') < at('seed contoso_ticket'), 'the table is asked right before its own rows');
  const later = s['a keyless group whose table has rows'];
  assert.deepEqual(later.viaOp.answer, { tables: [{ table: 'contoso_customer', rows: 2 }] });
  assert.match(later.viaOp.lines.join(''), /^WARNING: the 2 sample row\(s\) for contoso_ticket were left out: the table already has 2 rows\. /);
  assert.equal(later.held.viaOp.contoso_ticket.length, 2, 'no row is added a second time');
  assert.deepEqual(vectors.keylessPlan.steps.map((step) => step.label), vectors.plans.alone.viaOp.steps.map((step) => step.label), 'the plan of a keyless group lists its step');
  for (const [answer, withheld] of Object.entries(vectors.withheld)) {
    assert.deepEqual(withheld, { plan: { steps: [] }, add: { tables: [] }, log: [], records: {}, held: {} }, `the host answers ${answer} rows: none planned, none sent`);
  }
  assert.deepEqual(vectors.shared.answer, { tables: [{ table: 'contoso_customer', rows: 2 }, { table: 'contoso_ticket', rows: 2 }] }, 'this run\'s tables only');
  assert.deepEqual(vectors.shared.keys, ['contoso_earlier', 'contoso_unreadable', 'contoso_customer', 'contoso_ticket']);
  assert.equal(vectors.shared.ids.contoso_earlier.length, 1);
  assert.equal(vectors.shared.ids.contoso_customer.length, 2);
  for (const [name, refusal] of Object.entries(vectors.refusals)) {
    assert.equal(refusal.code, 'CAPABILITY_UNAVAILABLE', name);
    assert.deepEqual([refusal.log, refusal.events, refusal.held], [[], [], {}], `${name}: refused before any row is read or sent`);
    assert.match(refusal.message, /environment/, name);
  }
});

test('sample data through the engine: the same in a hosted realm (bare V8) as on Node', async () => {
  const { createHostedRealm } = require('../../../engine/tests/helpers/hosted-realm.js');
  const { createRealmCopy } = require('../../../engine/tests/helpers/realm-copy.js');
  const hosted = createHostedRealm({
    entries: { index: 'index.js', provision: 'features/tables/entity-provision.js', phase: 'build/writer/sample-data.js', rows: 'build/sample-rows.js' },
    helpers: { vectors: 'sample-data-op-vectors.js' },
  });
  const copy = createRealmCopy({ realm: hosted.realm });
  const inRealm = await copy.toHost(hosted.helpers.vectors.sampleDataOpVectors)();
  assert.deepEqual(inRealm, await sampleDataOpVectors());
  assert.deepEqual(hosted.trespass(), [], 'the operation reached for nothing the hosting worker lacks');
});
