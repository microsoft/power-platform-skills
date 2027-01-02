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
// The helpers are wrapped BEFORE any module that reads them is loaded (helpers/hand-off-session.js, required before anything
// that loads the transport; each test file runs in a process of its own), so every module's own binding of them is the logging
// one. A create of a managed create set, whose row the real store seals, is pinned the same way beside the store it needs:
// scripts/tests/gates/hand-off-order-managed-create.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');

const { log, gatedSession, refusal, ORIGIN, TOKEN, APPS, ROW, FORMS, FORM_ID, createMemoryHost } = require('../../../engine/tests/helpers/hand-off-session.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');

const sleeps = (host) => host.events.filter((e) => e.port === 'clock' && e.op === 'sleep');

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
  // The pin's 409 as host/publication-barrier.js refusePin answers it: a fresh object each time, with a reason of its closed list.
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
