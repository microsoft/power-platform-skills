'use strict'; // @test area=engine-core layer=unit kind=behaviour
// The operations folded from the command line's write scripts run in a bare V8 realm with no Node (helpers/write-realm.js; one file per
// operation for the slower ones — connection-reference-create-bare-v8.test.js and
// entities-provision-bare-v8.test.js). The proof is AT THE PORT: in the realm,
// over in-memory port methods that answer the same texts, an operation calls the same methods with the same arguments in the same order
// and answers the same envelope as on Node under the `local` profile (full diagnostics); the `hosting` profile refuses it the same way on
// both sides (each is OFF there); and the run leaves nothing behind in the realm. What the command line sends for the same runs is
// pinned by scripts/tests/write-faults-*.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const { sameInRealmAsOnNode } = require('./helpers/write-realm.js');

// --- dataverseOperation.list -----------------------------------------------------------------------------------------------
test('dataverseOperation.list answers the reviewed pair in the realm as on Node, and asks nothing', async () => {
  const { answer, calls } = await sameInRealmAsOnNode({ op: 'dataverseOperation.list', input: {} });
  assert.equal(answer.ok, true);
  assert.deepEqual(answer.result.operations.map((o) => o.name), ['WhoAmI', 'RetrieveVersion']);
  assert.deepEqual(calls, []);
});
