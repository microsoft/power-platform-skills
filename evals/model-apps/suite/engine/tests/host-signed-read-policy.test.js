'use strict'; // @test area=hosts layer=unit kind=guard
// engine/transport/read-policy.js, host signing: a hosting run whose host signs its reads admits a send only with NO
// Authorization, in any letter case, and judges the immutable image the http port is handed (admitImage) - frozen plain data of
// exactly its members, naming the run's issuance, its headers frozen [name, value] pairs held to the same read rule - by the port's
// own taker (ports/http.js takeBoundRead), so the two agree; a refused image is SIGNER_BINDING_MISMATCH. Without
// `signing` the policy is the engine-signed one, unchanged. Unlisted inputs are shown too: getters (never run), inherited members,
// extra members, unfrozen parts.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createReadPolicy, READ_ONLY_SESSION_WRITE_REFUSED } = require('../../../../../plugins/model-apps/engine/transport/read-policy.js');
const { SIGNER_BINDING_MISMATCH } = require('../../../../../plugins/model-apps/engine/transport/run-transport.js');
const { takeBoundRead } = require('../../../../../plugins/model-apps/engine/ports/http.js');
const { createCancelController } = require('../../../../../plugins/model-apps/engine/ports/cancel.js');

const ORIGIN = 'https://contoso.crm.dynamics.com';
const URL_OK = `${ORIGIN}/api/data/v9.2/appmodules?$select=name`;
const refusal = (code, message) => Object.assign(new Error(message), { code });
const SIGNING = Object.freeze({ mode: 'host', issuanceId: 'issuance-0001' });
const hostPolicy = () => createReadPolicy({ origin: ORIGIN, operation: 'app.read', makeError: refusal, signing: { ...SIGNING } });
const pairs = (...list) => Object.freeze(list.map((pair) => Object.freeze(pair)));
const image = (over = {}) => Object.freeze({
  issuanceId: 'issuance-0001', method: 'GET', url: URL_OK, headers: pairs(['Accept', 'application/json'], ['OData-Version', '4.0']),
  audience: 'dataverse', deadlineMs: 1000, maxResponseBytes: 1024, cancel: createCancelController().signal, ...over,
});
const refused = (fn, pattern) => assert.throws(fn, (error) => error.code === READ_ONLY_SESSION_WRITE_REFUSED && pattern.test(error.message), String(pattern));
// An image the policy refuses is not the one its session admitted: SIGNER_BINDING_MISMATCH, never the caller's WRITE_REFUSED.
const changed = (fn, pattern) => assert.throws(fn, (error) => error.code === SIGNER_BINDING_MISMATCH && pattern.test(error.message) && /not the one its session admitted/.test(error.message), String(pattern));

test('without signing the policy is the engine-signed one: one Authorization on a send, none on a call, and no image check', () => {
  const policy = createReadPolicy({ origin: ORIGIN, operation: 'app.read', makeError: refusal });
  assert.equal('admitImage' in policy, false);
  policy.admitSend(null, { method: 'GET', url: URL_OK, headers: { Authorization: 'Bearer placeholder' } });
  refused(() => policy.admitSend(null, { method: 'GET', url: URL_OK, headers: {} }), /it is not signed/);
  refused(() => policy.admitCall(null, { method: 'GET', url: URL_OK, headers: { Authorization: 'Bearer placeholder' } }), /only the engine signs/);
  refused(() => policy.admitSend(null, { method: 'GET', url: URL_OK, headers: pairs(['Authorization', 'Bearer placeholder']) }), /not an object/, 'pairs are only an image\'s');
});

test('a host-signed send carries no Authorization in any letter case; the caller is told its host signs', () => {
  const policy = hostPolicy();
  policy.admitSend(null, { method: 'GET', url: URL_OK, headers: { Accept: 'application/json' } });
  policy.admitSend(null, { method: 'GET', url: URL_OK });
  for (const name of ['Authorization', 'authorization', 'AUTHORIZATION', 'AuThOrIzAtIoN']) {
    refused(() => policy.admitSend(null, { method: 'GET', url: URL_OK, headers: { [name]: 'Bearer placeholder' } }), /it carries an Authorization; its host signs/);
    refused(() => policy.admitCall(null, { method: 'GET', url: URL_OK, headers: { [name]: 'Bearer placeholder' } }), /it carries its own Authorization; its host signs/);
    changed(() => policy.admitImage(null, image({ headers: pairs(['Accept', 'x'], [name, 'Bearer placeholder']) })), new RegExp(`carries ${name.toLowerCase()},`));
  }
  assert.throws(() => policy.admitCall(null, { method: 'GET', url: URL_OK, headers: { Authorization: 'Bearer placeholder' } }), (error) => !/only the engine signs/.test(error.message), 'never "only the engine signs" under host signing');
  policy.admitCall(null, { method: 'GET', url: URL_OK, headers: {} });
});

test('a caller\'s refused path, method or origin is the caller\'s WRITE_REFUSED; the same in an image is a changed image', () => {
  const policy = hostPolicy();
  for (const [request, pattern] of [
    [{ method: 'POST', url: URL_OK }, /POST is not a read/],
    [{ method: 'GET', url: `${ORIGIN}/api/data/v9.2/systemusers` }, /not a resource this operation reads/],
    [{ method: 'GET', url: 'https://other.crm.dynamics.com/api/data/v9.2/appmodules' }, /environment/],
  ]) {
    refused(() => policy.admitCall(null, request), pattern);
    refused(() => policy.admitSend(null, request), pattern);
  }
  changed(() => policy.admitImage(null, image({ method: 'POST' })), /not a GET/);
  changed(() => policy.admitImage(null, image({ url: `${ORIGIN}/api/data/v9.2/systemusers` })), /not a resource this operation reads/);
  changed(() => policy.admitImage(null, image({ url: 'https://other.crm.dynamics.com/api/data/v9.2/appmodules' })), /environment/);
  changed(() => policy.admitImage(null, image({ url: `${ORIGIN}/api/data/v9.2/$batch` })), /./);
  assert.equal(require('../../../../../plugins/model-apps/engine/transport/run-transport.js').SIGNER_BINDING_MISMATCH, 'SESSION_SIGNER_BINDING_MISMATCH', 'one code, the run transport\'s');
});

test('an image is admitted only as frozen plain data of exactly its members, for the run\'s issuance and the Dataverse audience', () => {
  const policy = hostPolicy();
  policy.admitImage(null, image());
  policy.admitImage(null, image({ idleMs: 500 }));
  changed(() => policy.admitImage(null, image({ issuanceId: 'issuance-0002' })), /another issuance/);
  changed(() => policy.admitImage(null, image({ audience: 'graph' })), /another audience/);
  changed(() => policy.admitImage(null, image({ body: new Uint8Array(0) })), /carries body/);
  changed(() => policy.admitImage(null, image({ freshCredential: false })), /carries freshCredential/);
  changed(() => policy.admitImage(null, { ...image() }), /not frozen/);
  const { cancel, ...noCancel } = image();
  changed(() => policy.admitImage(null, Object.freeze(noCancel)), /has no cancel/);
  changed(() => policy.admitImage(null, Object.freeze(Object.assign(Object.create({ cancel }), noCancel))), /not plain data/);
  changed(() => policy.admitImage(null, Object.freeze({ ...image(), [Symbol('s')]: 1 })), /carries a member that is not one of its/);
  let ran = 0;
  const withGetter = { ...image() };
  Object.defineProperty(withGetter, 'url', { enumerable: true, get: () => { ran += 1; return URL_OK; } });
  changed(() => policy.admitImage(null, Object.freeze(withGetter)), /url is not a plain value/);
  assert.equal(ran, 0, 'the getter was never invoked');
  for (const bad of [null, undefined, 'image', [image()]]) changed(() => policy.admitImage(null, bad), /not an object/);
  changed(() => policy.admitImage(null, new Proxy(image(), { ownKeys() { throw new Error('a trap that throws'); } })), /could not be read/);
});

test('an image\'s deadline, idle limit, byte limit and cancel signal are checked by the policy as by the port', () => {
  const policy = hostPolicy();
  for (const [over, pattern] of [
    [{ deadlineMs: NaN }, /deadline/], [{ deadlineMs: '1000' }, /deadline/], [{ idleMs: 0 }, /idle/], [{ idleMs: Infinity }, /idle/],
    [{ maxResponseBytes: -1 }, /byte limit/], [{ maxResponseBytes: 1.5 }, /byte limit/], [{ cancel: {} }, /cancel/], [{ cancel: Object.freeze({ isCancelled() {} }) }, /cancel/],
  ]) changed(() => policy.admitImage(null, image(over)), pattern);
});

test('the policy, the port\'s taker and a signer agree on every image: one owned snapshot, one set of rules', () => {
  const policy = hostPolicy();
  // A signer adapter takes what it is handed with the issuance it was bound to as its TRUSTED expected parameter.
  const signerTakes = (value) => takeBoundRead(value, { issuanceId: SIGNING.issuanceId }).ok;
  const policyAdmits = (value) => { try { policy.admitImage(null, value); return true; } catch (error) { assert.equal(error.code, SIGNER_BINDING_MISMATCH); return false; } };
  const cases = [
    image(), image({ idleMs: 500 }),
    image({ headers: pairs(['Accept', 'application/json'], ['OData-Version', '4.0'], ['accept', 'text/plain']) }),
    image({ headers: pairs(['OData-Version', '4.0'], ['odata-version', '4.0']) }),
    image({ deadlineMs: NaN }), image({ idleMs: 0 }), image({ maxResponseBytes: -1 }), image({ cancel: {} }), image({ issuanceId: 'issuance-0002' }),
    image({ body: new Uint8Array(0) }), image({ method: 'POST' }), image({ freshCredential: false }), { ...image() },
    image({ headers: pairs(['Authorization', 'Bearer placeholder']) }), image({ headers: pairs(['x-http-method-override', 'DELETE']) }),
  ];
  for (const value of cases) assert.equal(policyAdmits(value), signerTakes(value), JSON.stringify({ ...value, cancel: undefined }));
  assert.equal(policyAdmits(cases[2]), false, 'an approved header given twice, in any letter case, is refused - never joined or dropped');
  assert.equal(policyAdmits(cases[0]), true);
  assert.deepEqual(takeBoundRead(cases[0], { issuanceId: SIGNING.issuanceId }).read.headers, cases[0].headers, 'its pairs, in their order');
  // The policy narrows the names a READ of this operation sends; the port and a signer, knowing no operation, do not.
  const custom = image({ headers: pairs(['X-Custom', 'x']) });
  assert.equal(signerTakes(custom), true);
  changed(() => policy.admitImage(null, custom), /not a header a read sends/);
});

test('an image\'s headers are frozen [name, value] pairs, each judged as a header; anything else is refused and no getter runs', () => {
  const policy = hostPolicy();
  changed(() => policy.admitImage(null, image({ headers: { Accept: 'application/json' } })), /not a frozen list of \[name, value\] pairs/);
  changed(() => policy.admitImage(null, image({ headers: [Object.freeze(['Accept', 'x'])] })), /not a frozen list/);
  changed(() => policy.admitImage(null, image({ headers: Object.freeze([['Accept', 'x']]) })), /not a frozen \[name, value\] pair/);
  for (const bad of [['Accept'], ['Accept', 'x', 'y'], ['Accept', 1], [1, 'x']]) {
    changed(() => policy.admitImage(null, image({ headers: Object.freeze([Object.freeze(bad)]) })), /not a frozen \[name, value\] pair/);
  }
  let ran = 0;
  const tuple = ['Accept'];
  Object.defineProperty(tuple, '1', { enumerable: true, get: () => { ran += 1; return 'x'; } });
  changed(() => policy.admitImage(null, image({ headers: Object.freeze([Object.freeze(tuple)]) })), /not a frozen \[name, value\] pair/);
  assert.equal(ran, 0, 'the getter was never invoked');
  const list = [Object.freeze(['Accept', 'x'])];
  list.extra = 1;
  changed(() => policy.admitImage(null, image({ headers: Object.freeze(list) })), /not a frozen list/);
  changed(() => policy.admitImage(null, image({ headers: pairs(['OData-Version', '4.0'], ['odata-version', '4.0']) })), /header 2 repeats a name a bound read sends once/, 'a name is never given twice');
  changed(() => policy.admitImage(null, image({ headers: pairs(['X-Custom', 'x']) })), /not a header a read sends/);
  changed(() => policy.admitImage(null, image({ headers: pairs(['X-HTTP-Method', 'DELETE']) })), /carries x-http-method,/);
  changed(() => policy.admitImage(null, image({ headers: pairs(['Content-Length', '0']) })), /carries content-length,/);
  changed(() => policy.admitImage(null, image({ headers: pairs(['MSCRMCallerID', 'x']) })), /carries mscrmcallerid,/);
});

test('signing is { mode: \'host\', issuanceId } on a hosting run, or absent; anything else is refused when the policy is made', () => {
  const make = (signing, extra = {}) => () => createReadPolicy({ origin: ORIGIN, operation: 'app.read', makeError: refusal, signing, ...extra });
  let ran = 0;
  const withGetter = { mode: 'host' };
  Object.defineProperty(withGetter, 'issuanceId', { enumerable: true, get: () => { ran += 1; return 'issuance-0001'; } });
  const trap = new Proxy({ ...SIGNING }, { getOwnPropertyDescriptor() { throw new Error('a trap that throws'); } });
  const rereads = new Proxy({ ...SIGNING }, { get() { ran += 1; return 'issuance-0002'; } });
  for (const bad of [null, {}, 'host', { mode: 'engine', issuanceId: 'issuance-0001' }, { mode: 'host' }, { mode: 'host', issuanceId: '' },
    { mode: 'host', issuanceId: 7 }, { ...SIGNING, extra: 1 }, Object.assign(Object.create({ mode: 'host' }), { issuanceId: 'issuance-0001', other: 1 }), withGetter, trap, [SIGNING.mode, SIGNING.issuanceId]]) {
    assert.throws(make(bad), TypeError);
  }
  assert.equal(ran, 0, 'the getter was never invoked');
  assert.throws(make({ ...SIGNING }, { profile: 'local' }), /only a hosting run/);
  assert.throws(make({ ...SIGNING }, { profile: 'local', managed: true }), TypeError);
  assert.equal(typeof createReadPolicy({ origin: ORIGIN, operation: 'app.teardown.plan', makeError: refusal, signing: { ...SIGNING } }).admitImage, 'function');
  const viaDescriptors = createReadPolicy({ origin: ORIGIN, operation: 'app.read', makeError: refusal, signing: rereads });
  assert.equal(ran, 0, 'its members are read by descriptor, once: a get trap is never asked');
  viaDescriptors.admitImage(null, image());
});
