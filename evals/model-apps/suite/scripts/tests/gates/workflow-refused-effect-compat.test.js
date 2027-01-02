'use strict'; // @test area=gates layer=unit kind=behaviour

// A workflow effect sent after its scope closed is refused by the build's write root before the socket, and that refusal reaches
// the settlement through the SDK's compatibility layer as the SDK's own typed refusal (GATE_SCOPE_REFUSED), carrying the run's
// record that the refused scope sent nothing — never as a lost answer, which a retry policy would re-run and a classifier would
// read as "may have left". Driven over a build lease's workflow port, as a declared rule's or process flow's create (nothing has
// left) and as its activation (the create left, in its own effect scope, and is not counted against the activation's).

const test = require('node:test');
const assert = require('node:assert/strict');
const { witness } = require('../helpers/build-root-witness.js');
const { makers: { workflow } } = require('../../../../../../plugins/model-apps/engine/build/lease-makers.js');
const { createWorkflowWire } = require('../helpers/workflow-wire.js');
const { AS, leaseRoot, wireAnswer, writes, end, settleOver } = require('../helpers/workflow-port-settle.js');
const bundle = require('../../../../../../plugins/model-apps/scripts/host/sdk-bundle.js');

const GATE_REFUSAL = Symbol.for('power-platform-skills.gate-refusal');

for (const kind of ['rule', 'bpf']) {
  const as = AS[kind];
  for (const [at, lateAt, member] of [['create', 1, 'provision.pushPrepared'], ['activation', 2, 'raw.patchIfMatch']]) {
    test(`a declared ${kind}'s ${at} sent after its effect scope closed is refused unsent, typed by the compatibility layer and marked as sending nothing`, async () => {
      const wire = createWorkflowWire();
      const w = await witness({ makers: { workflow }, workflow: 'deferred', ...leaseRoot(), serverAnswer: wireAnswer(wire) });
      try {
        await w.built.withAttempt('attempt', async (lease) => {
          const out = await settleOver(w, lease, as, { lateAt });
          assert.ok(out.error, 'the settlement stops');
          const left = writes(w.server);
          if (at === 'create') assert.deepEqual(left, [], 'nothing left');
          else assert.deepEqual([left.length, as.create.test(left[0])], [1, true], `only the create left, in its own scope: ${left}`);
          // The create that left is not lost: the settlement stays pending, and a later run proves and activates its row.
          if (at === 'activation') assert.equal(out.error.code, 'managed-settlement-pending', out.error.message);
          assert.deepEqual(out.rejected.map((r) => r.name), [member], 'the late member is the one refused');
          const refused = out.rejected[0].error;
          assert.ok(refused instanceof bundle.SdkError, `typed by the compatibility layer: ${refused && refused.constructor.name} ${refused && refused.code}`);
          assert.equal(refused.code, 'GATE_SCOPE_REFUSED', refused.message);
          assert.match(refused.message, /^a (POST|PATCH) was not sent: its scope is closed$/);
          assert.deepEqual(refused[GATE_REFUSAL], { sentBefore: 0 }, 'the refused scope handed nothing on');
          assert.equal(refused.cause && refused.cause.code, 'gate-scope-refused', 'the run\'s own refusal is carried as the cause');
        });
      } finally { await end(w); }
    });
  }
}
