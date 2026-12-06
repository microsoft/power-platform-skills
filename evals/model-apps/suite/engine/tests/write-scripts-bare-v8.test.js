'use strict'; // @test area=engine-core layer=unit kind=behaviour
// The operations folded from the command line's write scripts run in a bare V8 realm with no Node (helpers/write-realm.js; one file per
// operation for the slower ones — connection-reference-create-bare-v8.test.js and
// entities-provision-bare-v8.test.js). The proof is AT THE PORT: in the realm,
// over in-memory port methods that answer the same texts, an operation calls the same methods with the same arguments in the same order
// and answers the same envelope as on Node under the `local` profile (full diagnostics); the `hosting` profile refuses it the same way on
// both sides (each is OFF there); and the run leaves nothing behind in the realm. What the command line sends for the same runs is
// pinned by scripts/tests/write-faults-*.test.js.
const { PLUGIN_ROOT } = require('../../scripts/tests/helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { sameInRealmAsOnNode } = require('./helpers/write-realm.js');
const { registeredEngine } = require('./helpers/registered-engine.js');

// The proof's own check: an operation that reaches a Node global runs on Node and not in the realm, so the shared proof must fail for it.
// The mutant is the real operation file with one line planted at the top of its run, in a copy of the engine (registeredEngine plant).
test('the realm proof catches an operation that reaches a Node global (process.env)', async () => {
  const file = 'operations/dataverse-operation-list.js';
  const text = fs.readFileSync(path.join(PLUGIN_ROOT, 'engine', ...file.split('/')), 'utf8');
  // One mutant (each planted copy of the engine is generated afresh, which is most of this test's time); strict-bundle.test.js plants the
  // others across the whole engine.
  for (const reach of ['void process.env.PATH;']) {
    const mutant = text.replace('async run({ failure, CODES }) {', `async run({ failure, CODES }) { ${reach}`);
    assert.notEqual(mutant, text, 'the mutant was planted');
    const planted = registeredEngine({ plant: { [file]: mutant } });
    await assert.rejects(sameInRealmAsOnNode({ op: 'dataverseOperation.list', input: {}, planted }), () => true, reach);
  }
});

// --- dataverseOperation.list -----------------------------------------------------------------------------------------------
test('dataverseOperation.list answers the reviewed pair in the realm as on Node, and asks nothing', async () => {
  const { answer, calls } = await sameInRealmAsOnNode({ op: 'dataverseOperation.list', input: {} });
  assert.equal(answer.ok, true);
  assert.deepEqual(answer.result.operations.map((o) => o.name), ['WhoAmI', 'RetrieveVersion']);
  assert.deepEqual(calls, []);
});
