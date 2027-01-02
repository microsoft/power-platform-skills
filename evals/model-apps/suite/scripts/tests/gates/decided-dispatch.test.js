'use strict'; // @test area=gates layer=root kind=behaviour
// The dispatch facets on a session that prepares its own port call (run-transport.js `openSession({ gate })`, the gate's
// decided route): the attempt windows, the publish permit and the dashboard create receipt run INSIDE the decision's one-use
// leave, after the session's callbacks and the gate's rechecks — their screens, then their marks joined, then the whole
// block of checks again under the exact-epoch lease of every store that counted the attempt, the books, the one send, and
// the lease let go before the reply is awaited. A connection of this kind used to refuse an engaged facet outright; these
// pin that it runs them, in that order, and still refuses what it cannot keep (a trim of a call already prepared).

const test = require('node:test');
const assert = require('node:assert/strict');
const { createMemoryHost } = require('../../../engine/tests/helpers/memory-host.js');
const { createRunTransport } = require('../../../../../../plugins/model-apps/engine/transport/run-transport.js');
const { createGateRun } = require('../../../../../../plugins/model-apps/engine/gates/gate-run.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const D = require('../../../engine/tests/helpers/dispatch-fixtures.js');

const ORIGIN = 'https://contoso.crm.dynamics.com';
const TOKEN = 'decided-dispatch-token-0123456789';
const ROW = '/api/data/v9.2/accounts(11111111-1111-4111-8111-111111111111)';
const PUBLISH = '/api/data/v9.2/PublishXml';
const FORMS = '/api/data/v9.2/systemforms';
const ACCOUNT = Object.freeze({ type: 'table', table: 'account' });
const refusal = (code, message) => Object.assign(new Error(message), { code });
const settle = (p) => p.then((res) => res.status, (e) => `${e.code || e.name}: ${e.message}`);

// One gated session over the strict in-memory host; every step that matters is written to `log`, the port's entry and its
// reply included, so the order of marks, lease, send and reply is read off one list.
function world({ barrier = null } = {}) {
  const host = createMemoryHost({ credentials: 'engine' });
  const log = [];
  const http = {
    ...host.ports.http,
    send: (call) => {
      log.push(`port ${call.method}`);
      return host.ports.http.send(call).then((o) => { log.push('reply'); return o; });
    },
  };
  const run = createRunTransport({
    http, clock: host.ports.clock, entropy: host.ports.entropy, url: host.ports.url, cancel: host.ports.cancel,
    getToken: () => TOKEN, dataverseOrigin: (text) => (text.replace(/\/+$/, '') === ORIGIN ? ORIGIN : null),
    target: ORIGIN, makeError: refusal, deadlineMs: host.time.now() + 600_000, maxResponseBytes: 1024 * 1024,
  });
  const gateRun = createGateRun({ issue: run.claimGateIssuer(), dispatch: D.D_KIT });
  if (barrier) gateRun.bindPublicationBarrier(barrier);
  const session = run.openSession({ admitSend: () => {}, report: () => {}, gate: gateRun.connection('dataverse') });
  const root = gateRun.views({ clients: { dataverse: session.client } });
  // A store whose every note and whose epoch lease are logged: the lease is entered, the hand-off runs inside it, and it is
  // let go when the hand-off returns — before the port's reply can arrive.
  const store = {
    ...D.fakeStore(log),
    holdEpoch: (token, epoch, handOff) => { log.push(`lease ${token}@${epoch}`); try { return handOff(); } finally { log.push('lease released'); } },
  };
  return { host, log, gateRun, session, root, store };
}

test('an attempt window on a session that prepares its own call: the window is noted, the write leaves once under its epoch lease, and the lease is let go before the reply', async () => {
  const w = world();
  w.host.http.expect({ method: 'PATCH', path: ROW, anyBody: true, reply: { status: 204 } });
  w.gateRun.openAttemptWindow(w.store, 'attempt-1', 1);
  assert.equal(await settle(w.root.dataverse.patch(`${ORIGIN}${ROW}`, { name: 'x' })), 204);
  assert.deepEqual(w.log, ['note dispatch attempt-1', 'lease attempt-1@1', 'port PATCH', 'lease released', 'reply']);
  await w.session.close();
  w.host.assertDone();
});

test('a publish permit on a session that prepares its own call: marked once, the publish leaves once, and a second publish of the same permit is answered sent-once with nothing sent', async () => {
  const w = world({ barrier: createPublicationBarrier() });
  w.host.http.expect({ method: 'POST', path: PUBLISH, anyBody: true, reply: { status: 204 } });
  const out = await w.gateRun.runPublishPermit(w.root, D.permitOf(w.log, 'p1', ACCOUNT), async (v) => [
    await settle(v.dataverse.post(`${ORIGIN}${PUBLISH}`, D.publishOf(['account']))),
    await settle(v.dataverse.post(`${ORIGIN}${PUBLISH}`, D.publishOf(['account']))),
  ]);
  assert.equal(out[0], 204);
  assert.equal(out[1], 409);
  assert.deepEqual(w.log.filter((s) => s.startsWith('port') || s.startsWith('permit')), ['permit dispatch', 'port POST']);
  await w.session.close();
  w.host.assertDone();
});

test('a dashboard create receipt on a session that prepares its own call: its dispatch is noted before the create leaves once, and its answer after the reply', async () => {
  const w = world();
  w.host.http.expect({ method: 'POST', path: FORMS, anyBody: true, reply: { status: 204 } });
  assert.equal(await w.gateRun.runDashboardReceipt(w.root, D.receiptOf(w.store), (v) => settle(v.dataverse.post(`${ORIGIN}${FORMS}`, D.FORM))), 204);
  const steps = w.log.filter((s) => !s.startsWith('noted'));
  assert.deepEqual(steps.slice(0, 5), ['note receipt-dispatch attempt-1', 'lease attempt-1@1', 'port POST', 'lease released', 'reply']);
  assert.ok(steps.indexOf('note receipt-answer attempt-1 dt-1') > steps.indexOf('reply'), JSON.stringify(steps));
  await w.session.close();
  w.host.assertDone();
});

test('a publish the barrier trims, on a session that prepares its own call: refused with nothing sent — a call already prepared is not trimmed after its checks', async () => {
  const barrier = createPublicationBarrier();
  barrier.hold('h-contact', [{ type: 'table', table: 'contact' }], [], 'a held contact');
  const w = world({ barrier });
  const status = await settle(w.root.dataverse.post(`${ORIGIN}${PUBLISH}`, D.publishOf(['account', 'contact'])));
  assert.match(String(status), /trimmed/);
  assert.equal(w.log.filter((s) => s.startsWith('port')).length, 0);
  await w.session.close();
  w.host.assertDone();
});
