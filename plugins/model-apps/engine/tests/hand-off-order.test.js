'use strict'; // @test area=gates layer=unit kind=pin
// The ORDER of a gated session's physical hand-off, as it runs: every attempt (the first, a retry after a 503, the re-send
// after a 401) makes both forms of its port call — the one the gate expects and the one the transport prepares: their header
// form (request-form.js `requestHeaders`, `requestTarget`) and, for a text body, its bytes (utf8.js `encodeUtf8`) — BEFORE the
// session's send policy and its dispatch observers are asked, and after the last of them nothing but the gate's comparison and
// books runs before the port's `send`: no header form, no encoding. A write is decided once more after its observers (the
// policy asked again, then the run's create pins), so what an observer changed is decided on before anything is booked; a
// read keeps the order of an ungated send (the policy, then the observers, and nothing asked again). engine/tests/hand-off-path.test.js derives the same order
// from the source; this observes it on a real session over the strict in-memory host.
//
// The helpers are wrapped BEFORE any module that reads them is loaded (each test file runs in a process of its own), so every
// module's own binding of them is the logging one.

const test = require('node:test');
const assert = require('node:assert/strict');

const log = [];
const utf8 = require('../support/utf8.js');
const form = require('../transport/request-form.js');
for (const [mod, name, as] of [[utf8, 'encodeUtf8', 'encode'], [form, 'requestHeaders', 'headers'], [form, 'requestTarget', 'target']]) {
  const real = mod[name];
  mod[name] = function logged(...args) { log.push(as); return Reflect.apply(real, this, args); };
}

const { createMemoryHost } = require('./helpers/memory-host.js');
const { createRunTransport } = require('../transport/run-transport.js');
const { createGateRun } = require('../gates/gate-run.js');
const { createPublicationBarrier } = require('../../scripts/lib/publication-barrier.js');
const R = require('../../scripts/tests/helpers/managed-rows.js');
const MCT = require('../../scripts/lib/managed-create-transport.js');
const MCB = require('../../scripts/lib/managed-create-batch.js');
const { notStartedAnswer, dataverseErrorCode } = require('../../scripts/lib/managed-feature-contract.js');
const { apiPath } = require('../../scripts/lib/workflow-effect-context.js');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ORIGIN = 'https://contoso.crm.dynamics.com';
const TOKEN = 'hand-off-order-token-0123456789';
const APPS = '/api/data/v9.2/appmodules';
const ROW = '/api/data/v9.2/accounts(11111111-1111-4111-8111-111111111111)';
const FORMS = '/api/data/v9.2/systemforms';
const FORM_ID = '22222222-2222-4222-8222-222222222222';
const refusal = (code, message) => Object.assign(new Error(message), { code });
const sleeps = (host) => host.events.filter((e) => e.port === 'clock' && e.op === 'sleep');

function gatedSession(host, { admitSend = () => { log.push('policy'); }, observer = () => { log.push('observer'); }, pinned = null, barrier = null, managedCreate = null } = {}) {
  const http = { ...host.ports.http, send: (call) => { log.push('port'); return host.ports.http.send(call); } };
  const run = createRunTransport({
    http, clock: host.ports.clock, entropy: host.ports.entropy, url: host.ports.url, cancel: host.ports.cancel,
    getToken: (origin, options) => (options && options.fresh ? `${TOKEN}-fresh` : TOKEN),
    dataverseOrigin: (text) => (text.replace(/\/+$/, '') === ORIGIN ? ORIGIN : null),
    target: ORIGIN, makeError: refusal, deadlineMs: host.time.now() + 600_000, maxResponseBytes: 1024 * 1024,
    onDispatch: [observer],
  });
  const gateRun = createGateRun({ issue: run.claimGateIssuer(), managedCreate });
  if (pinned) gateRun.bindPinBarrier({ pinScreen: () => pinned, pinCreate: () => ({ release() {} }), publishScreen: () => ({ watch() { return { open: false }; } }) });
  if (barrier) gateRun.bindPinBarrier(barrier);
  const session = run.openSession({ admitSend, report: () => {}, gate: gateRun.connection('dataverse') });
  return { session, gateRun, root: gateRun.views({ clients: { dataverse: session.client } }) };
}

// The log of each attempt, from the first step after the previous port call to its own port call.
function attempts() {
  const out = [];
  let from = 0;
  log.forEach((step, i) => { if (step === 'port') { out.push(log.slice(from, i + 1)); from = i + 1; } });
  return out;
}
// Of one attempt: what ran after its policy was first asked (its observer, the policy again for a write, then the port), and what of its port call was made
// before the policy (both header forms, and the body's bytes twice when it has a text body).
function shape(steps) {
  const asked = steps.indexOf('policy');
  const before = steps.slice(0, asked);
  return { after: steps.slice(asked), headerForms: before.filter((s) => s === 'headers').length, encodings: before.filter((s) => s === 'encode').length };
}

test('a gated JSON PATCH makes both forms of its port call before its policy and observer are asked, and after them only its final decision (the policy again) and the port', async () => {
  const host = createMemoryHost({ credentials: 'engine' });
  host.http.expect({ method: 'PATCH', path: ROW, anyBody: true, reply: { status: 204 } });
  const { session, root } = gatedSession(host);
  log.length = 0;
  assert.equal((await root.dataverse.patch(`${ORIGIN}${ROW}`, { name: 'x' })).status, 204);
  assert.deepEqual(attempts().map(shape), [{ after: ['policy', 'observer', 'policy', 'port'], headerForms: 2, encodings: 2 }], JSON.stringify(log));
  session.close();
  host.assertDone();
});

test('a gated read retried after a 503 and re-sent after a 401: every attempt makes both forms first, and after its policy and observer only the port', async () => {
  const host = createMemoryHost({ credentials: 'engine' });
  host.http.expect({ method: 'GET', path: APPS, reply: { status: 503 } });
  host.http.expect({ method: 'GET', path: APPS, reply: { status: 401 } });
  host.http.expect({ method: 'GET', path: APPS, headers: { authorization: `Bearer ${TOKEN}-fresh` }, reply: { status: 200, body: { value: [] } } });
  const { session, root } = gatedSession(host);
  log.length = 0;
  const pending = root.dataverse.get(`${ORIGIN}${APPS}`);
  for (let i = 0; i < 50 && sleeps(host).length === 0; i += 1) await new Promise((r) => setImmediate(r));
  await host.time.advance(sleeps(host)[0].ms);
  assert.equal((await pending).status, 200);
  const each = { after: ['policy', 'observer', 'port'], headerForms: 2, encodings: 0 };
  assert.deepEqual(attempts().map(shape), [each, each, each], JSON.stringify(log));
  session.close();
  host.assertDone();
});

// The final decision of a write is taken AFTER its observers, over the gate's own copy: an observer that turns the policy to
// refuse stops the write it was told of — no window counts it, the port is not called; a create pin's 409 is answered the
// same way, unbooked and unsent, though the observer heard the attempt. A read keeps the order of an ungated send (app.read):
// its policy before its observers and not asked again, so the same observer lets it go.
test('a write is decided again after its dispatch observers — a policy an observer turned refuses it, a create pin answers it 409 — with nothing booked or sent; a read is decided before them only', async () => {
  // The pin's 409 as lib/publication-barrier.js refusePin answers it: a fresh object each time, with a reason of its closed list.
  const PIN = () => ({ statusCode: 409, headers: { 'content-type': 'application/json; charset=utf-8' }, body: JSON.stringify({ error: { code: 'create-local-draft-changed', message: 'a PATCH of the row at 11111111-1111-1111-1111-111111111111 was not sent: the create of that row is pinned to the draft this build made' } }) });
  const r = {};
  for (const [label, method, pinned] of [['write', 'PATCH', null], ['pinned write', 'PATCH', (out) => (out.method === 'PATCH' ? PIN() : null)], ['read', 'GET', null]]) {
    const host = createMemoryHost({ credentials: 'engine' });
    if (method === 'GET') host.http.expect({ method: 'GET', path: APPS, reply: { status: 200, body: { value: [] } } });
    let open = true;
    const asked = [];
    const { session, gateRun, root } = gatedSession(host, {
      admitSend: () => { asked.push('policy'); if (!open && !pinned) throw refusal('POLICY_CLOSED', 'the policy closed'); },
      observer: () => { asked.push('observer'); open = false; },
      pinned,
    });
    const window = gateRun.openWindow();
    log.length = 0;
    const call = method === 'GET' ? root.dataverse.get(`${ORIGIN}${APPS}`) : root.dataverse.patch(`${ORIGIN}${ROW}`, { name: 'x' });
    r[label] = [await call.then((res) => res.status, (e) => e.code), asked, log.filter((s) => s === 'port').length, window.count];
    session.close();
    host.assertDone();
  }
  assert.deepEqual(r, {
    write: ['POLICY_CLOSED', ['policy', 'observer', 'policy'], 0, 0],
    'pinned write': [409, ['policy', 'observer', 'policy'], 0, 0],
    read: [200, ['policy', 'observer'], 1, 0],
  });
});

// The run's create pins are read again when the barrier changed while they were read (engine/gates/final-leave.js
// `rechecked`): a pin whose matcher (the barrier's caller's code) releases it while it answers its stop does not stop the
// write — no stale 409, the write leaves once. Control: a pin that stays answers its 409, the port never called.
test('a create pin that releases itself while it answers its stop does not stop the write: the pins are read again on the barrier as it is then, and the write leaves once; control: a pin that stays answers 409', async () => {
  for (const free of [true, false]) {
    const host = createMemoryHost({ credentials: 'engine' });
    if (free) host.http.expect({ method: 'POST', path: FORMS, anyBody: true, reply: { status: 204 } });
    const real = createPublicationBarrier();
    let pin = null;
    pin = real.pinCreate({ collection: 'systemforms', idField: 'formid', id: FORM_ID, matches: () => { if (free) pin.release(); return false; } });
    const { session, root } = gatedSession(host, { barrier: real });
    log.length = 0;
    const status = await root.dataverse.post(`${ORIGIN}${FORMS}`, { formid: FORM_ID, name: 'x' }).then((res) => res.status, (e) => e.code);
    assert.deepEqual([status, log.filter((s) => s === 'port').length], free ? [204, 1] : [409, 0], free ? 'a pin released inside its read' : 'control');
    session.close();
    host.assertDone();
  }
});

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
