'use strict'; // @test area=features layer=root kind=behaviour
// The view refusal witness on its own, both readings: today's send observer's receipt scope with kind 'view'
// (host/managed-feature-contract.js withDashboardReceiptView) and the engine gate's (engine/gates/view-create-refusal.js). Only
// a service protection 429 to the witnessed create itself — a direct POST to savedqueries naming the reserved id, with the pinned
// body — is noted not started, and only on the window of the attempt and epoch the witness was opened for:
//   429 { "error": { "code": "0x80072322", "message": "Number of requests exceeded the limit of 6000 over time window of 300 seconds." } }
// (https://learn.microsoft.com/power-apps/developer/data-platform/api-limits). The build-level cases are in stable-view-refused-create.test.js.
const { test } = require('node:test');
const assert = require('node:assert');
const { canonicalJson } = require('../../../../../../plugins/model-apps/engine/contract/canonical.js');
const { sha256Hex } = require('../../../../../../plugins/model-apps/engine/support/sha256.js');
const { viewCreateWitnesses } = require('../../../../../../plugins/model-apps/engine/gates/view-create-refusal.js');
const { ownsReceipt: ownsViewCreate } = require('../../../../../../plugins/model-apps/engine/gates/receipt-evidence.js');
const { transferRequestScope } = require('../../../../../../plugins/model-apps/engine/context/request-scope.js');

const ID = 'bd34515b-569b-550d-8f23-413b82a4cdc2';
const BODY = { savedqueryid: ID, name: 'Open Projects', returnedtypecode: 'contoso_project', fetchxml: '<fetch/>' };
const SHA = sha256Hex(canonicalJson(BODY));
const ORIGIN = 'https://contoso.crm.dynamics.com';
const post = (collection, body = BODY, root = '/api/data/v9.0') => ({ method: 'POST', url: `${ORIGIN}${root}/${collection}`, headers: {}, body: JSON.stringify(body) });
const SP429 = { statusCode: 429, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80072322', message: 'Number of requests exceeded the limit.' } }) };

test('today: a view witness notes only its own exact create\'s service protection 429, on its own window, and calls no dashboard note', async () => {
  const { createAttemptSendObserver } = require('../../../../../../plugins/model-apps/scripts/host/managed-feature-contract.js');
  const notes = [];
  // A store with no dashboard note methods at all: a view witness neither calls nor needs them.
  const store = { noteAttemptDispatch: () => undefined, noteAttemptNotStarted: (token, epoch) => notes.push(`${token}@${epoch}`) };
  const CASES = [
    ['its own create', post('savedqueries'), { sendEpoch: 2 }, ['own@2']],
    ['a form create of the same id and body', post('systemforms', { ...BODY, formid: ID }), { sendEpoch: 2 }, []],
    ['the exact view body sent to the form collection', post('systemforms'), { sendEpoch: 2 }, []],
    ['a create through a $batch', post('$batch'), { sendEpoch: 2 }, []],
    ['another body at the same id', post('savedqueries', { ...BODY, name: 'Other' }), { sendEpoch: 2 }, []],
    ['another id with the same hash asked', post('savedqueries', { ...BODY, savedqueryid: '00000000-0000-4000-8000-000000000001' }), { sendEpoch: 2 }, []],
    ['a witness of an old epoch', post('savedqueries'), { sendEpoch: 1 }, []],
    ['a witness of a sibling attempt', post('savedqueries'), { token: 'sibling', sendEpoch: 1 }, []],
  ];
  for (const [name, req, scope, expected] of CASES) {
    const observer = createAttemptSendObserver();
    const send = observer.wrap(async () => SP429);
    const own = observer.open(store, 'own', 2);
    const sibling = observer.open(store, 'other', 1);
    notes.length = 0;
    // The least client a view wraps: it hands the request on with the scope its options carry, as the build's client does.
    const client = { get: () => { throw new Error('no read here'); }, post: (url, body, options = {}) => send(transferRequestScope(options, req)) };
    const res = await observer.withDashboardReceiptView({ token: 'own', rootId: ID, bodySha256: SHA, ...scope }, (view) => view(client).post(req.url, req.body), 'view');
    own.end(); sibling.end();
    assert.strictEqual(res, SP429, `${name}: the answer as it came`);
    assert.deepStrictEqual(notes, expected, name);
  }
  const observer = createAttemptSendObserver();
  observer.wrap(async () => SP429);
  assert.throws(() => observer.withDashboardCreateReceipt({ token: 'own', sendEpoch: 2, rootId: ID, bodySha256: SHA }, () => null, 'form'), TypeError, 'no other kind of witness');
});

test('engine: the gate owns only the witnessed view create, read as the service reads its path', () => {
  const spec = { view: true, rootId: ID, bodySha256: SHA };
  assert.strictEqual(ownsViewCreate(spec, 'POST', post('savedqueries')), true);
  assert.strictEqual(ownsViewCreate(spec, 'POST', post('savedqueries', BODY, '/api/data/v9.2')), true);
  assert.strictEqual(ownsViewCreate(spec, 'PATCH', post('savedqueries')), false);
  assert.strictEqual(ownsViewCreate(spec, 'POST', post('systemforms', { ...BODY, formid: ID })), false, 'a form create');
  assert.strictEqual(ownsViewCreate(spec, 'POST', post('systemforms')), false, 'the exact view body sent to the form collection');
  assert.strictEqual(ownsViewCreate(spec, 'POST', post('$batch')), false);
  assert.strictEqual(ownsViewCreate(spec, 'POST', post('savedqueries', { ...BODY, name: 'Other' })), false, 'another body');
  assert.strictEqual(ownsViewCreate({ ...spec, rootId: '00000000-0000-4000-8000-000000000001' }, 'POST', post('savedqueries')), false, 'another id');
  assert.strictEqual(ownsViewCreate(spec, 'POST', post('savedqueries', BODY, '/prefix/api/data/v9.0')), null, 'a path that only ends in the collection');
});

test('engine: a view witness is armed by its apply alone, opens once from the create\'s own child, and holds no grant', async () => {
  const refused = (m) => Object.assign(new Error(m), { code: 'refused' });
  const { arm, find } = viewCreateWitnesses(refused);
  const want = canonicalJson(BODY);
  const draft = { name: 'Open Projects' };
  let live = true;
  const told = [];
  const opened = [];
  const desk = { descriptor: {}, spec: null };
  const port = Object.defineProperty({}, 'witnessed', { value: (h) => told.push(h) });
  const holds = [];
  const disarm = arm({ live: () => live, desk, rootId: ID, holdEpoch: (...a) => holds.push(a), port, open: (descriptor, child, work) => { opened.push([descriptor, child]); return work(child); } });
  assert.strictEqual(find('form', ID, draft, want), null, 'no other kind');
  assert.strictEqual(find('view', '00000000-0000-4000-8000-000000000001', draft, want), null, 'no other id');
  assert.strictEqual(find('view', ID, draft, undefined), null, 'no unpinned body');
  const w = find('view', ID.toUpperCase(), draft, want);
  assert.strictEqual(await w.push('child', (c) => `pushed through ${c}`), 'pushed through child');
  assert.deepStrictEqual([opened, told], [[[desk.descriptor, 'child']], [{ draftSha256: sha256Hex(canonicalJson(draft)), bodySha256: SHA }]]);
  assert.deepStrictEqual([desk.spec.view, desk.spec.rootId, desk.spec.bodySha256, Object.isFrozen(desk.descriptor)], [true, ID, SHA, true]);
  assert.throws(() => desk.spec.store.holdEpoch('t', 1, null, { grant: true }), /without a grant/);
  desk.spec.store.holdEpoch('t', 1, null);
  assert.deepStrictEqual(holds, [['t', 1, null]]);
  await assert.rejects(find('view', ID, draft, want).push('child', () => 'again'), /witnessed once/, 'once per desk');
  live = false;
  disarm();
  assert.strictEqual(find('view', ID, draft, want), null, 'disarmed');
  assert.strictEqual(desk.spec, null);
});
