'use strict'; // @test area=gates layer=unit kind=pin
// The hand-off order of a managed create set's create (the adapter half of scripts/tests/gates/hand-off-order.test.js, which pins the
// order of every other gated send on the memory host alone): the set's row sealed by the real managed binding store
// (host/managed-bindings.js through helpers/managed-rows.js) and the set's content kit as the command line builds it
// (host/managed-create-transport.js, host/managed-create-batch.js), so this half stays with the host's own modules until the
// kit and the store have engine homes. The session is the memory host's, logged as the engine file logs it
// (engine/tests/helpers/hand-off-session.js, required first so its wrapping is in place before the transport loads).

const { log, gatedSession, createMemoryHost } = require('../../../engine/tests/helpers/hand-off-session.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const R = require('../helpers/managed-rows.js');
const MCT = require('../../../../../../plugins/model-apps/scripts/host/managed-create-transport.js');
const MCB = require('../../../../../../plugins/model-apps/scripts/host/managed-create-batch.js');
const { notStartedAnswer, dataverseErrorCode } = require('../../../../../../plugins/model-apps/scripts/host/managed-feature-contract.js');
const { apiPath } = require('../../../../../../plugins/model-apps/scripts/host/workflow-effect-context.js');

// A create of a managed create set over a gated session, its row sealed by the set's real store, and a dispatch observer
// that pins the create while it is told of the attempt (the run's code may install a pin there). The seal is the one mark
// made before the session's final decision: the client marks the effect possibly sent before it calls the session
// (http-client.js `dispatching`), and the session's policy, observers and the gate's create pins run inside that call. So
// after the observer nothing more is marked — no store write, nothing booked, the port never called — and the set reads the
// row as never handed off: its outcome stays unknown (the seal's "may have been sent"), never "sent". Control: no pin, the
// create leaves once and is acknowledged.
test('a dispatch observer that pins a create of a managed create set: the row seal made before the session is the only mark — after the observer nothing is marked, booked or sent; control: no pin, the create leaves once', async () => {
  const KIT = Object.freeze({
    apiPath, sentProjection: MCT.sentProjection, answerOf: MCT.answerOf, batchConfig: MCB.batchConfig, parseCustomApiChangeset: MCB.parseCustomApiChangeset,
    constituentFault: MCB.constituentFault, readChangesetAnswer: MCB.readChangesetAnswer, MAX_BATCH_PARTS: MCB.MAX_BATCH_PARTS, ROLES: MCB.ROLES,
    notStartedAnswer, dataverseErrorCode,
  });
  const r = {};
  for (const pin of [true, false]) {
    const host = createMemoryHost({ credentials: 'engine' });
    if (!pin) host.http.expect({ method: 'POST', path: '/api/data/v9.2/customapis', anyBody: true, reply: { status: 201, body: { customapiid: R.API, CustomAPIRequestParameters: [{ customapirequestparameterid: R.REQ, uniquename: 'p' }] } } });
    const barrier = createPublicationBarrier();
    const marks = [];
    const observer = (attempt) => {
      marks.push(`observer ${attempt.method}`);
      if (pin) barrier.pinCreate({ collection: 'customapis', idField: 'customapiid', id: R.API, matches: () => false });
    };
    const { session, gateRun, root } = gatedSession(host, { admitSend: () => {}, observer, barrier, managedCreate: KIT });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hand-off-order-'));
    try {
      const real = R.open(dir);
      const [token] = real.prepareAttemptSet([R.apiPlan()]);
      const [entry] = real.markAttemptSetSending([{ token, expected: R.apiExpected() }]);
      // Every store write, in order with the observer (its reads are not marks), and the hold of the row's epoch the hand-off
      // takes under the store's lease (holdEpoch, last, around the send — never on the pinned run).
      const store = new Proxy(real, {
        get(target, key) {
          const value = Reflect.get(target, key);
          if (typeof value !== 'function' || key === 'snapshot' || key === 'refresh') return value;
          return (...args) => { marks.push(String(key)); return Reflect.apply(value, target, args); };
        },
      });
      gateRun.bindManagedCreateStore(store);
      const window = gateRun.openWindow();
      log.length = 0;
      const set = { store, entries: [entry], classify: R.apiClassifier(token), deleteCode: 'configuration-protected-removal-unsupported' };
      const out = await gateRun.runManagedCreateSet(root, set, async (v) => v.dataverse.post(R.URL_API, R.apiBody()).then((res) => res.status, (e) => e.code));
      const sealed = real.snapshot().envelope.attempts[0].rowProtocol.rows.filter((row) => row.dispatched).length;
      r[pin ? 'pinned' : 'control'] = [out.value, marks, log.filter((s) => s === 'port').length, window.count, sealed,
        out.facts.map((f) => [f.outcome, 'handedOff' in f ? f.handedOff : 'handed off'])];
      session.close();
      host.assertDone();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  assert.deepEqual(r, {
    pinned: [409, ['sealRowDispatch', 'observer POST'], 0, 0, 2, [['unknown', false], ['unknown', false]]],
    control: [201, ['sealRowDispatch', 'observer POST', 'holdEpoch'], 1, 1, 2, [['acknowledged', 'handed off'], ['acknowledged', 'handed off']]],
  });
});
