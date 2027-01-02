'use strict'; // @test area=gates layer=root kind=behaviour
// The write facets TOGETHER through the write root in the strict bundle (scripts/tests/gates/combined-seven.test.js, whose root this
// file runs: engine/tests/helpers/combined-root.js), where a managed create set is one of them. The set's rows are sealed by
// the managed binding store over a workspace folder (host/managed-bindings.js through helpers/managed-rows.js) and its content
// kit is the library's (host/managed-create-transport.js, host/managed-create-batch.js), so these cases stay beside the host's
// modules until the store and the kit have engine homes; the rest of the proof runs on the memory host alone.
//
// Built here: configuration (the root's command), a workflow effect nested beneath it, a theme read, a create run's pin and
// push, a managed create set, a dashboard receipt and a publish permit in one run on the Dataverse audience, with the compat
// audience beside it; a $batch — malformed, a duplicate, missing or non-numeric Content-ID and a wrong inner If-Match refused
// whole with no row sealed; normal, failed, cancelled and closed at a managed create set's seal (the store's own seal held).
// Codes and the exact bytes sent are asserted, not statuses alone.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const S = require('../../../engine/tests/helpers/scope-fixtures.js');
const D = require('../../../engine/tests/helpers/dispatch-fixtures.js');
const R = require('../helpers/managed-rows.js');
const B = require('../helpers/managed-batch.js');
const MCT = require('../../../../../../plugins/model-apps/scripts/host/managed-create-transport.js');
const MCB = require('../../../../../../plugins/model-apps/scripts/host/managed-create-batch.js');
const { notStartedAnswer, dataverseErrorCode } = require('../../../../../../plugins/model-apps/scripts/host/managed-feature-contract.js');
const { apiPath } = require('../../../../../../plugins/model-apps/scripts/host/workflow-effect-context.js');
const C = require('../../../engine/tests/helpers/combined-root.js');
const { ORIGIN, API, APP, VIEW_ID, ENV_VALUE, PUBLISHERS, ACCOUNT, sha256Of, settle, deferred, realmClean, msg, twice } = C;

// The managed create set's content kit, as scripts/tests/helpers/gate-pairs.js hands it to its explicit side.
const KIT = Object.freeze({
  apiPath, sentProjection: MCT.sentProjection, answerOf: MCT.answerOf, batchConfig: MCB.batchConfig, parseCustomApiChangeset: MCB.parseCustomApiChangeset,
  constituentFault: MCB.constituentFault, readChangesetAnswer: MCB.readChangesetAnswer, MAX_BATCH_PARTS: MCB.MAX_BATCH_PARTS, ROLES: MCB.ROLES,
  notStartedAnswer, dataverseErrorCode,
});

const dirs = [];
test.after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });
const newDir = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'combined-seven-')); dirs.push(d); return d; };
// One write operation of the root (helpers/combined-root.js) made with the managed create set's content kit.
const operation = (over = {}) => C.operation({ ...over, managedCreate: KIT });

// A managed binding store with one attempt prepared and marked sending, and the create set over it (gate-managed-create.test.js).
function storeWithSet(dir = newDir()) {
  const store = R.open(dir);
  const [token] = store.prepareAttemptSet([R.apiPlan()]);
  const [entry] = store.markAttemptSetSending([{ token, expected: R.apiExpected() }]);
  return { store, token, set: { store, entries: [entry], classify: R.apiClassifier(token), deleteCode: 'configuration-protected-removal-unsupported' } };
}
const CREATED = () => ({ status: 201, body: { customapiid: R.API, CustomAPIRequestParameters: [{ customapirequestparameterid: R.REQ, uniquename: 'p' }] } });
const VIEW_FAMILIES = Object.freeze({ view: { collection: 'savedqueries', idField: 'savedqueryid' } });
const viewDraft = (id) => ({ savedqueryid: id, name: 'Active Accounts' });

const batchReply = (a) => ({ status: a.statusCode, headers: { 'Content-Type': a.headers['content-type'] }, body: a.body });

test('one write operation runs the seven facets beneath its command: configuration, a workflow effect, a theme read, a create run, a managed create set, a dashboard receipt and a publish permit on the Dataverse audience, the compat audience beside them — each request sent once, with its exact bytes', async () => {
  const f = S.fakeEffectStore(sha256Of);
  f.effect.expectedVersion = 'W/"1"';
  const compatCalls = [];
  const w = operation({ effects: f.store, barrier: createPublicationBarrier(), compat: { get: async (url) => { compatCalls.push(url); return { status: 200, body: {} }; } } });
  const { host, root } = w;
  const run = root.run;
  host.http.expect({ method: 'PATCH', path: ENV_VALUE, body: { value: 'x' }, reply: { status: 204 } });
  host.http.expect({ method: 'PATCH', path: `${API}/workflows(${S.ROW_A})`, headers: { 'If-Match': 'W/"1"' }, body: f.body, reply: { status: 204 } });
  host.http.expect({ method: 'GET', path: PUBLISHERS, reply: { status: 200, body: { value: [{ publisherid: 'd4d4d4d4-d4d4-4d4d-8d4d-d4d4d4d4d4d4' }] } } });
  host.http.expect({ method: 'PATCH', path: ENV_VALUE, body: { value: 'y' }, reply: { status: 204 } });
  host.http.expect({ method: 'POST', path: `${API}/savedqueries`, body: viewDraft(VIEW_ID), reply: { status: 204 } });
  host.http.expect({ method: 'POST', path: `${API}/customapis`, anyBody: true, reply: CREATED() });
  host.http.expect({ method: 'POST', path: `${API}/systemforms`, body: D.FORM, reply: { status: 204 } });
  host.http.expect({ method: 'POST', path: `${API}/PublishXml`, body: D.publishOf(['account']), reply: { status: 204 } });
  root.connect('dataverse');
  const compat = root.connect('compat');
  const trace = [];
  const { store: mcStore, set } = storeWithSet();
  run.bindManagedCreateStore(mcStore);
  const hook = run.materialisedHook({ store: {}, families: VIEW_FAMILIES, prepare: async ({ id }) => viewDraft(id) });
  const out = await root.command(root.views(), async (s) => ({
    configuration: await settle(s.dataverse.patch(`${ORIGIN}${ENV_VALUE}`, { value: 'x' })),
    workflow: await s.withScope(run.workflowEffect(f.effect), (e) => settle(e.dataverse.patch(`${S.API}/workflows(${S.ROW_A})`, f.body, { headers: { 'If-Match': 'W/"1"' } }))),
    // The theme operation's scope counts what it sends: its read, and a write of its own.
    theme: await s.withScope(run.themeRead({ appId: APP }), async (t) => [await settle(t.dataverse.get(`${ORIGIN}${PUBLISHERS}`)), await settle(t.dataverse.patch(`${ORIGIN}${ENV_VALUE}`, { value: 'y' })), t.themeRead.reads, t.themeRead.writes, t.themeRead.incomplete]),
    // The create's pin: a create of the pinned row whose content is not the draft is refused unsent; the draft itself leaves.
    create: await s.withScope(run.createRun(), async (c) => {
      await hook(c, { kind: 'view', id: VIEW_ID });
      return [c.createRun.pinned, await settle(c.dataverse.post(`${S.API}/savedqueries`, { ...viewDraft(VIEW_ID), name: 'Other' })), await settle(c.dataverse.post(`${S.API}/savedqueries`, viewDraft(VIEW_ID)))];
    }),
    managed: await run.runManagedCreateSet(s, set, (m) => settle(m.dataverse.post(`${S.API}/customapis`, R.apiBody()))),
    receipt: await run.runDashboardReceipt(s, D.receiptOf(D.fakeStore(trace)), (x) => settle(x.dataverse.post(D.FORMS, D.FORM))),
    permit: await run.runPublishPermit(s, D.permitOf(trace, 'p1', ACCOUNT), twice),
    compat: [await settle(compat.get('https://api.powerapps.com/providers/Microsoft.PowerApps/connections')), await settle(compat.patch('https://api.powerapps.com/providers/x', {}))],
  }));
  assert.deepEqual(JSON.parse(JSON.stringify({ ...out, managed: [out.managed.value, out.managed.error, out.managed.localError, Array.from(out.managed.facts, (x) => [x.kind, x.outcome, x.status])] })), {
    configuration: 204,
    workflow: 204,
    theme: [200, 204, 1, 1, null],
    create: [1, 409, 204],
    managed: [201, null, null, [['customApi', 'acknowledged', 201], ['customApiRequestParameter', 'acknowledged', 201]]],
    receipt: 204,
    permit: [204, 409],
    compat: [200, 'WRITE_METHOD_REFUSED'],
  });
  assert.deepEqual(w.sent(), [
    `PATCH ${ENV_VALUE} {"value":"x"}`,
    `PATCH ${API}/workflows(${S.ROW_A}) {"name":"rule","clientdata":"{}"}`,
    `GET ${PUBLISHERS}`,
    `PATCH ${ENV_VALUE} {"value":"y"}`,
    `POST ${API}/savedqueries {"savedqueryid":"${VIEW_ID}","name":"Active Accounts"}`,
    `POST ${API}/customapis {"uniquename":"contoso_api","customapiid":"${R.API}","CustomAPIRequestParameters":[{"uniquename":"p","customapirequestparameterid":"${R.REQ}","parent":"${R.API}"}]}`,
    `POST ${API}/systemforms ${JSON.stringify(D.FORM)}`,
    `POST ${API}/PublishXml {"ParameterXml":"<importexportxml><entities><entity>account</entity></entities></importexportxml>"}`,
  ]);
  assert.equal(w.attempts.length, 8, 'each request one physical attempt, its acceptance and bytes on the evidence');
  assert.deepEqual([f.marks, f.effect.state], [['dispatching effect-1'], 'dispatching']);
  assert.deepEqual(trace, ['note receipt-dispatch attempt-1', 'note receipt-answer attempt-1 dt-1', 'permit dispatch']);
  assert.deepEqual(mcStore.snapshot().envelope.attempts[0].rowProtocol.rows.map((r) => [r.kind, r.dispatched]), [['customApi', true], ['customApiRequestParameter', true]]);
  assert.deepEqual(compatCalls, ['https://api.powerapps.com/providers/Microsoft.PowerApps/connections']);
  assert.deepEqual([...run.draftRefusals().keys()], [`view\u0000${VIEW_ID}`], 'the refused push is the draft\'s refusal');
  const end = await root.end();
  assert.deepEqual([end.status, end.cleanup.length], ['ok', 0]);
  host.assertDone();
  await realmClean();
});

test('a $batch of a managed create set: the change set the set prepared leaves once, every row sealed; a preamble, a missing closing delimiter, a duplicate, a missing and a non-numeric Content-ID and a stale inner If-Match are each refused whole — no row sealed, nothing sent', async () => {
  const ok = B.changeset([B.rootOp(), B.reqOp(), B.respOp()]);
  const cases = {
    ok,
    'a preamble': `preamble\r\n${ok}`,
    'no closing delimiter': ok.replace(/--changeset_[^\r]*--\r\n/, ''),
    'a duplicate Content-ID': B.changeset([B.rootOp(), B.reqOp(B.reqBody(), { contentId: 1 }), B.respOp()]),
    'a missing Content-ID': B.changeset([B.rootOp(), B.reqOp(B.reqBody(), { mime: ['Content-Type: application/http', 'Content-Transfer-Encoding: binary'] }), B.respOp()]),
    'a non-numeric Content-ID': B.changeset([B.rootOp(), B.reqOp(B.reqBody(), { contentId: 'two' }), B.respOp()]),
    'a stale inner If-Match': B.changeset([B.rootOp(B.rootBody(), { etag: 'W/"14860001"' }), B.reqOp(), B.respOp()]),
  };
  const got = {};
  for (const [name, body] of Object.entries(cases)) {
    const w = operation();
    if (name === 'ok') w.host.http.expect({ method: 'POST', path: '/api/data/v9.0/$batch', body, reply: batchReply(B.answer(200, [B.rootPart(1), B.reqPart(2), B.respPart(3)])) });
    w.root.connect('dataverse');
    const { store, attempts, token } = await B.boundEdit(newDir());
    w.root.run.bindManagedCreateStore(store);
    const set = { store, entries: attempts.map(({ token: t, epoch }) => ({ token: t, epoch })), classify: B.driver(token), batch: { apiBase: B.API9, solution: R.SOL } };
    const out = await w.root.run.runManagedCreateSet(w.root.views(), set, (m) => settle(m.dataverse.postRaw(B.BATCH_URL, body, { headers: { 'Content-Type': `multipart/mixed;boundary=${B.BATCH_ID}` } })));
    const sealed = store.snapshot().envelope.attempts.filter((a) => a.token === token).flatMap((a) => a.rowProtocol.rows.filter((r) => r.dispatched)).length;
    got[name] = [out.value, out.localError && out.localError.message, sealed, w.sent().length, w.attempts.length];
    await w.root.end();
    w.host.assertDone();
  }
  const refused = (why) => ['managed-create-request-mismatch', `a $batch was not sent: ${why}`, 0, 0, 0];
  assert.deepEqual(got, {
    ok: [200, null, 3, 1, 1],
    'a preamble': refused('its framing is not one change set as the SDK writes it (it does not open with its batch boundary)'),
    'no closing delimiter': refused('its framing is not one change set as the SDK writes it (a body holds a boundary)'),
    'a duplicate Content-ID': refused('its framing is not one change set as the SDK writes it (its Content-IDs are not 1..N in order)'),
    'a missing Content-ID': refused('its framing is not one change set as the SDK writes it (a part does not have exactly the MIME headers of one HTTP operation)'),
    'a non-numeric Content-ID': refused('its framing is not one change set as the SDK writes it (a part does not have exactly the MIME headers of one HTTP operation)'),
    'a stale inner If-Match': refused('its part 1 is not conditional on the version the set holds'),
  });
  await realmClean();
});

test('the wait at a managed create set\'s seal: the store\'s own seal held under the root — normal (it records, then the create leaves), rejected (ambiguous: nothing sent, counted unknown), the run cancelled while it is held, or the set\'s function returned first (the close counts it unknown; once the seal settles nothing is sent)', async () => {
  const got = {};
  for (const mode of ['normal', 'rejected', 'cancelled', 'closed']) {
    const gate = deferred();
    const entered = deferred();
    const w = operation();
    if (mode === 'normal') w.host.http.expect({ method: 'POST', path: `${API}/customapis`, body: R.apiBody(), reply: CREATED() });
    w.root.connect('dataverse');
    const { store, set } = storeWithSet();
    const held = Object.create(store);
    held.sealRowDispatch = (a) => {
      store.sealRowDispatch(a);
      entered.resolve();
      return gate.promise.then(() => { if (mode === 'rejected') throw new Error('the seal\'s save failed'); });
    };
    w.root.run.bindManagedCreateStore(held);
    let pending;
    const out = w.root.run.runManagedCreateSet(w.root.views(), { ...set, store: held }, (m) => {
      pending = msg(() => m.dataverse.post(`${S.API}/customapis`, R.apiBody()));
      return mode === 'closed' ? 'returned' : pending;
    });
    await entered.promise;
    if (mode === 'cancelled') w.root.run.cancel();
    const early = mode === 'closed' ? await out : null;
    gate.resolve();
    const o = early || await out;
    const sealed = store.snapshot().envelope.attempts[0].rowProtocol.rows.map((r) => r.dispatched);
    got[mode] = [await pending, o.value, o.localError && o.localError.message, Array.from(o.facts, (x) => x.outcome), sealed, w.sent().length, w.attempts.length, (await w.root.end()).status];
    w.host.assertDone();
  }
  // The seal wrote the rows before it answered, so the store holds them dispatched in every mode: what did not leave after
  // that is unknown (as the store will read it), never unsent — a seal may be durable whatever it answered.
  const unsent = (why, value = why, failure = null) => [why, value, failure, ['unknown', 'unknown'], [true, true], 0, 0, 'ok'];
  assert.deepEqual(JSON.parse(JSON.stringify(got)), {
    normal: [201, 201, null, ['acknowledged', 'acknowledged'], [true, true], 1, 1, 'ok'],
    rejected: unsent('Error: the seal\'s save failed', 'Error: the seal\'s save failed', 'the seal\'s save failed'),
    cancelled: unsent('gate-scope-refused: a request was not handed off: its scope closed before it left'),
    closed: unsent('managed-create-request-mismatch: a row request was sent after its create set ended; it was not sent', 'returned'),
  });
  await realmClean();
});
