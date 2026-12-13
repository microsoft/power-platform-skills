'use strict'; // @test area=hosts layer=unit kind=guard
// engine/ports/http.js and http-signed.js, host signing for reads: a host-signing port's own `issuance` and its refused `tokens`;
// the BOUND READ sent for it (takeBoundRead, the one taker the policy, the wire and a signer share) - naming the issuance it was
// admitted for, its headers frozen [name, value] pairs with no Authorization in any letter case, and nothing to renew; an outcome's
// outcome (takeBoundOutcome, its envelope judged before its payload is read); the attestation it carries; and 'binding-mismatch', the cause of a read the host refused to sign.
// Every guard is shown with unlisted inputs too: a getter (never invoked), an inherited member (never counted), an extra member.

const test = require('node:test');
const assert = require('node:assert/strict');
const { takeHttp, checkHttp, takeSendCall, checkSendCall, takeHttpOutcome, checkHttpOutcome, NOT_SENT_ONLY_CAUSES, HTTP_CAUSES, takeBoundRead, MAX_URL_LENGTH } = require('../../../../../plugins/model-apps/engine/ports/http.js');
const { takeBoundOutcome } = require('../../../../../plugins/model-apps/engine/ports/http.js');
const { composeHost } = require('../../../../../plugins/model-apps/engine/ports/capabilities.js');
const { createCancelController } = require('../../../../../plugins/model-apps/engine/ports/cancel.js');

const ORIGIN = 'https://contoso.crm.dynamics.com';
const ISSUANCE = Object.freeze({ issuanceId: 'issuance-0001', tenant: 'tenant-placeholder', subject: 'subject-placeholder', organisation: ORIGIN, audience: ORIGIN, generation: 'generation-1' });
const ATTESTED = Object.freeze({ issuanceId: 'issuance-0001', generation: 'generation-1', tenant: 'tenant-placeholder', subject: 'subject-placeholder', audience: ORIGIN });
const codes = (problems) => problems.map((p) => `${p.code} ${p.at}`);
const host = { credentials: 'host' };
const pairs = (...list) => Object.freeze(list.map((pair) => Object.freeze(pair)));
const image = (over = {}) => Object.freeze({
  issuanceId: 'issuance-0001', method: 'GET', url: `${ORIGIN}/api/data/v9.2/accounts`,
  headers: pairs(['Accept', 'application/json'], ['Prefer', 'a'], ['OData-Version', '4.0']),
  audience: 'dataverse', deadlineMs: 1000, maxResponseBytes: 1024, cancel: createCancelController().signal, ...over,
});

test('a host-signing port carries its issuance as own data, taken as a snapshot; an inherited or accessor one is not its own', () => {
  const given = { ...ISSUANCE };
  const taken = takeHttp({ send() {}, credentials: 'host', issuance: given });
  assert.deepEqual(taken.problems, []);
  assert.deepEqual({ ...taken.port.issuance }, ISSUANCE);
  assert.ok(Object.isFrozen(taken.port.issuance));
  given.generation = 'generation-2';
  assert.equal(taken.port.issuance.generation, 'generation-1', 'a later change to what the host gave changes nothing taken');

  assert.equal('issuance' in takeHttp({ send() {}, credentials: 'host' }).port, false, 'a port with none has none');
  const inheriting = Object.assign(Object.create({ issuance: ISSUANCE }), { send() {}, credentials: 'host' });
  const fromProto = takeHttp(inheriting);
  assert.ok(fromProto.port === null || !('issuance' in fromProto.port), 'an inherited issuance is never the port\'s own');

  let ran = 0;
  const withGetter = { send() {}, credentials: 'host' };
  Object.defineProperty(withGetter, 'issuance', { enumerable: true, get: () => { ran += 1; return ISSUANCE; } });
  assert.deepEqual(codes(checkHttp(withGetter)), ['PORT_ACCESSOR http.issuance']);
  assert.equal(ran, 0, 'the getter was never invoked');

  const tokens = { identity() {}, read() {} };
  assert.deepEqual(codes(checkHttp({ send() {}, credentials: 'engine', tokens, issuance: ISSUANCE })), ['PORT_BAD_VALUE http.issuance'], 'an engine-signing port signs for no issuance');
  assert.deepEqual(codes(checkHttp({ send() {}, credentials: 'host', issuance: { ...ISSUANCE, secret: 'x' } })), ['PORT_UNKNOWN_PROPERTY http.issuance#6']);
  assert.deepEqual(codes(checkHttp({ send() {}, credentials: 'host', issuance: { ...ISSUANCE, generation: '' } })), ['PORT_BAD_VALUE http.issuance.generation']);
  assert.deepEqual(codes(checkHttp({ send() {}, credentials: 'host', issuance: null })), ['PORT_NOT_AN_OBJECT http.issuance']);
});

const EXPECTED = Object.freeze({ issuanceId: 'issuance-0001' });
const bound = (value, expected = EXPECTED) => takeBoundRead(value, expected);
const why = (value) => { const taken = bound(value); assert.equal(taken.ok, false, 'refused'); return taken.why; };

test('a bound read is taken against the issuance it was admitted for, into one owned snapshot: its pairs in order, nothing added', () => {
  const given = image();
  const taken = bound(given);
  assert.equal(taken.ok, true, taken.why);
  const { read } = taken;
  assert.notEqual(read, given, 'an owned snapshot, never the object handed in');
  assert.deepEqual(Object.keys(read), ['issuanceId', 'method', 'url', 'headers', 'audience', 'deadlineMs', 'maxResponseBytes', 'cancel']);
  assert.deepEqual(read.headers, [['Accept', 'application/json'], ['Prefer', 'a'], ['OData-Version', '4.0']], 'its pairs, in their order');
  assert.ok(Object.isFrozen(read) && Object.isFrozen(read.headers) && read.headers.every(Object.isFrozen) && Object.isFrozen(read.cancel));
  assert.notEqual(read.headers, given.headers);
  for (const absent of ['freshCredential', 'body', 'idleMs']) assert.equal(Object.hasOwn(read, absent), false, `no ${absent}`);
  assert.equal(bound(image({ idleMs: 500 })).read.idleMs, 500);
  const again = bound(read).read;
  assert.deepEqual({ ...again, cancel: null }, { ...read, cancel: null }, 'the snapshot is itself a bound read: the policy, the wire and the signer take the same object the same way');

  assert.match(why(image({ issuanceId: 'issuance-0002' })), /another issuance/);
  assert.match(why(image({ headers: pairs(['OData-Version', '4.0'], ['odata-version', '4.0']) })), /header 2 repeats a name a bound read sends once/, 'a name never repeats; the header is named by its position');
  for (const name of ['Accept', 'accept', 'Prefer', 'PREFER']) {
    assert.match(why(image({ headers: pairs(['Accept', 'application/json'], ['Prefer', 'a'], [name, 'b']) })), /header 3 repeats a name a bound read sends once/, `a repeated ${name} is refused, never joined or dropped`);
  }
  for (const expected of [undefined, null, {}, { issuanceId: '' }, { issuanceId: 7 }, Object.create({ issuanceId: 'issuance-0001' })]) {
    assert.throws(() => takeBoundRead(image(), expected), TypeError, 'the expected issuance is the caller\'s trusted parameter, never optional');
  }
});

test('the generic call is a separate contract: it names no issuance, and passing it is no bound read', () => {
  assert.deepEqual(codes(checkSendCall(image(), host)), ['PORT_UNKNOWN_PROPERTY call#0', 'PORT_NOT_AN_OBJECT call.headers']);
  const generic = { ...image(), headers: { accept: 'application/json' } };
  delete generic.issuanceId;
  const taken = takeSendCall(generic, host);
  assert.equal(taken.ok, true);
  assert.equal('issuanceId' in taken.call, false);
  assert.match(why(Object.freeze(generic)), /no issuanceId/, 'a call the generic taker takes is not a bound read');
});

test('a bound read with a credential, framing or override header in any letter case, a body, a renewal or another method is refused', () => {
  for (const name of ['Authorization', 'authorization', 'AUTHORIZATION', 'aUtHoRiZaTiOn', 'Proxy-Authorization', 'Cookie', 'Host', 'Content-Length', 'Transfer-Encoding', 'X-HTTP-Method', 'x-http-method-override', 'X-Method-Override']) {
    assert.match(why(image({ headers: pairs(['Accept', 'x'], [name, 'placeholder']) })), new RegExp(`carries ${name.toLowerCase()},`), name);
  }
  assert.match(why(image({ method: 'POST' })), /not a GET/);
  assert.match(why(image({ method: 'get' })), /not a GET/);
  assert.match(why(image({ body: new Uint8Array(0) })), /carries body/);
  assert.match(why(image({ freshCredential: false })), /carries freshCredential/, 'not even a false one');
  assert.match(why(image({ audience: 'graph' })), /another audience/);
  for (const url of ['', 7, null, `${ORIGIN}/${'x'.repeat(MAX_URL_LENGTH)}`]) assert.match(why(image({ url })), /URL/, String(url).slice(0, 20));
});

test('a bound read\'s deadline, idle limit, byte limit and cancel signal are checked as read', () => {
  for (const deadlineMs of [NaN, Infinity, '1000', null]) assert.match(why(image({ deadlineMs })), /deadline/, String(deadlineMs));
  for (const idleMs of [0, -1, NaN, Infinity, '5']) assert.match(why(image({ idleMs })), /idle/, String(idleMs));
  for (const maxResponseBytes of [-1, 1.5, 2 ** 60, '1024', null]) assert.match(why(image({ maxResponseBytes })), /byte limit/, String(maxResponseBytes));
  const signal = createCancelController().signal;
  let ran = 0;
  const accessorSignal = Object.defineProperty({ subscribe: signal.subscribe }, 'isCancelled', { enumerable: true, get: () => { ran += 1; return signal.isCancelled; } });
  for (const cancel of [undefined, null, {}, { ...signal }, Object.freeze({ ...signal, extra: 1 }), Object.freeze({ isCancelled: 1, subscribe: signal.subscribe }), Object.freeze(accessorSignal), Object.freeze(Object.assign(Object.create(signal), {}))]) {
    assert.match(why(image({ cancel })), /cancel/);
  }
  const missing = { ...image() };
  delete missing.cancel;
  assert.match(why(Object.freeze(missing)), /no cancel/);
  assert.equal(ran, 0, 'the getter was never invoked');
  const controller = createCancelController();
  const taken = bound(image({ cancel: controller.signal })).read.cancel;
  assert.equal(taken.isCancelled(), false);
  controller.cancel();
  assert.equal(taken.isCancelled(), true, 'the captured signal still answers its own state');
});

test('a bound read that is not frozen plain data all the way down, or cannot be read as such, is refused - bounded, no getter run', () => {
  assert.match(why({ ...image() }), /not frozen/);
  assert.match(why(image({ headers: [Object.freeze(['Accept', 'x'])] })), /headers/);
  assert.match(why(image({ headers: Object.freeze([['Accept', 'x']]) })), /pair/);
  for (const bad of [['Accept'], ['Accept', 'x', 'y'], ['Accept', 7], [7, 'x'], ['Bad Name', 'x'], ['Accept', 'line\nbreak'], 'Accept: x', null]) {
    assert.equal(bound(image({ headers: Object.freeze([typeof bad === 'object' && bad !== null ? Object.freeze(bad) : bad]) })).ok, false, JSON.stringify(bad));
  }
  let ran = 0;
  const tuple = ['Accept'];
  Object.defineProperty(tuple, '1', { enumerable: true, get: () => { ran += 1; return 'x'; } });
  assert.match(why(image({ headers: Object.freeze([Object.freeze(tuple)]) })), /pair/);
  const list = [Object.freeze(['Accept', 'x'])];
  list.extra = Object.freeze(['Authorization', 'Bearer placeholder']);
  assert.match(why(image({ headers: Object.freeze(list) })), /headers/, 'a member beside the pairs is refused, never read');
  const accessor = { ...image() };
  Object.defineProperty(accessor, 'url', { enumerable: true, get: () => { ran += 1; return `${ORIGIN}/api/data/v9.2/accounts`; } });
  assert.match(why(Object.freeze(accessor)), /url is not a plain value/);
  const viaProto = { ...image() };
  delete viaProto.issuanceId;
  Object.setPrototypeOf(viaProto, { issuanceId: 'issuance-0001' });
  assert.match(why(Object.freeze(viaProto)), /plain data/, 'nothing inherited counts');
  assert.match(why(Object.freeze(Object.assign([], image()))), /not an object/);
  assert.match(why(Object.freeze({ ...image(), [Symbol('x')]: 1 })), /carries a member that is not one of its/);
  assert.doesNotMatch(why(Object.freeze({ ...image(), 'HOST-TEXT-must-not-leak': 1 })), /HOST-TEXT/, 'a host\'s key is never quoted');
  assert.doesNotMatch(why(image({ headers: pairs(['HOST-TEXT-must-not-leak', 'a'], ['host-text-must-not-leak', 'b']) })), /HOST-TEXT|host-text/i, 'nor a host\'s header name');
  assert.doesNotMatch(why(image({ headers: pairs(['HOST-TEXT-must-not-leak', 'a\nb']) })), /HOST-TEXT|host-text/i);
  const trap = new Proxy(image(), { ownKeys() { throw new Error('a trap that throws'); } });
  assert.match(why(trap), /could not be read/);
  const { proxy, revoke } = Proxy.revocable(image(), {});
  revoke();
  assert.match(why(proxy), /could not be read/);
  for (const value of [undefined, null, 'GET', 7]) assert.match(why(value), /not an object/);
  assert.equal(ran, 0, 'the getter was never invoked');
});

test('a host-signing port\'s tokens is refused by its presence alone - data, accessor, lazy or inherited - and never read; the engine shape reads it as before', () => {
  const tokens = Object.freeze({ identity() {}, read() {} });
  let ran = 0;
  const getter = (answer) => ({ enumerable: true, get: () => { ran += 1; return answer; } });
  const ports = [
    ['data', { send() {}, credentials: 'host', issuance: ISSUANCE, tokens }],
    ['accessor', Object.defineProperty({ send() {}, credentials: 'host', issuance: ISSUANCE }, 'tokens', getter(tokens))],
    ['lazy, answering undefined', Object.defineProperty({ send() {}, credentials: 'host', issuance: ISSUANCE }, 'tokens', getter(undefined))],
    ['inherited', Object.assign(Object.create({ tokens }), { send() {}, credentials: 'host', issuance: ISSUANCE })],
    ['inherited accessor', Object.assign(Object.create(Object.defineProperty({}, 'tokens', getter(tokens))), { send() {}, credentials: 'host', issuance: ISSUANCE })],
  ];
  for (const [kind, port] of ports) {
    assert.deepEqual(codes(checkHttp(port)), ['PORT_BAD_VALUE http.tokens'], kind);
    const composed = composeHost({ http: port });
    assert.equal(composed.views.http, null, `${kind}: composed, it has no signed view`);
    assert.equal(composed.offers.some((offer) => offer.capability === 'credentials'), false, `${kind}: and offers no credential`);
  }
  assert.equal(ran, 0, 'no tokens getter was ever invoked, by the taker or by the composition');
  const trap = new Proxy({ send() {}, credentials: 'host', issuance: ISSUANCE }, { has(target, key) { if (key === 'tokens') throw new Error('trap'); return key in target; } });
  assert.deepEqual(codes(checkHttp(trap)), ['PORT_UNREADABLE http.tokens'], 'a trap that throws is unreadable, not absent');

  let engineRan = 0;
  const enginePort = Object.defineProperty({ send() {}, credentials: 'engine' }, 'tokens', { enumerable: true, get: () => { engineRan += 1; return tokens; } });
  assert.deepEqual(checkHttp(enginePort), []);
  assert.equal(engineRan, 1, 'the engine shape reads its tokens port exactly as it always did');
  engineRan = 0;
  assert.notEqual(composeHost({ http: enginePort }).views.http, null);
  assert.equal(engineRan, 1, 'composed: once');
});

test('a bound read\'s outcome is judged by its envelope alone: evidence missing or malformed ends the run; a host-proven unsent attempt stands', () => {
  const answer = (over = {}) => ({ kind: 'reply', status: 200, headers: {}, body: new Uint8Array(0), attestation: { ...ATTESTED }, ...over });
  const taken = (value) => takeBoundOutcome(value, ISSUANCE);
  const ok = taken(answer());
  assert.equal(ok.refusal, undefined);
  assert.equal(ok.outcome.status, 200);
  assert.deepEqual({ ...ok.outcome.attestation }, ATTESTED);
  assert.ok(Object.isFrozen(ok.outcome));
  assert.equal(taken({ kind: 'no-answer', cause: 'reset', phase: 'before-headers', attestation: { ...ATTESTED } }).outcome.cause, 'reset');
  assert.equal(taken({ kind: 'not-sent', cause: 'reset' }).outcome.cause, 'reset', 'THE exception: nothing left, nothing signed, nothing to attest');
  const kinds = (value) => { const result = taken(value); return result.refusal === undefined ? null : result.refusal.kind; };
  for (const [label, value] of [
    ['a reply without attestation', answer({ attestation: undefined })],
    ['a reply with none at all', (() => { const a = answer(); delete a.attestation; return a; })()],
    ['a no-answer without attestation', { kind: 'no-answer', cause: 'reset', phase: 'before-headers' }],
    ['another credential', answer({ attestation: { ...ATTESTED, tenant: 'tenant-other' } })],
    ['the host refused its binding', { kind: 'not-sent', cause: 'binding-mismatch' }],
    ['a not-sent that claims an attestation', { kind: 'not-sent', cause: 'reset', attestation: { ...ATTESTED } }],
    ['an unknown kind', { kind: 'maybe', attestation: { ...ATTESTED } }],
    ['no kind', { attestation: { ...ATTESTED } }],
    ['a not-sent without its cause', { kind: 'not-sent' }],
    ['a reply without its status', (() => { const a = answer(); delete a.status; return a; })()],
    ['an unknown member', answer({ extra: 1 })],
    ['a symbol member', Object.assign(answer(), { [Symbol('x')]: 1 })],
    ['a class instance', Object.assign(new (class Outcome {})(), answer())],
    ['inherited members', Object.create(Object.assign(Object.create(null), answer()))],
    ['an accessor attestation', Object.defineProperty(answer(), 'attestation', { enumerable: true, get: () => ({ ...ATTESTED }) })],
    ['a body its kind never carries', { kind: 'no-answer', cause: 'reset', phase: 'during-body', status: 200, body: new Uint8Array(0), attestation: { ...ATTESTED } }],
    ['a reply the port contract cannot read', answer({ status: 99 })],
    ['not an object', 'reply'], ['null', null], ['an array', []],
    ['an accessor kind', Object.defineProperty({}, 'kind', { get: () => 'reply' })],
    ['a trap that throws', new Proxy({}, { getOwnPropertyDescriptor() { throw new Error('trap'); } })],
  ]) assert.equal(kinds(value), 'binding-mismatch', label);
  assert.equal(kinds(answer({ status: 401 })), 'reauth');
  assert.equal(kinds({ kind: 'no-answer', cause: 'reset', phase: 'during-body', status: 401, attestation: { ...ATTESTED } }), 'reauth', 'a 401 whose body was cut is a 401');
  assert.equal(kinds(answer({ status: 401, attestation: { ...ATTESTED, subject: 'subject-other' } })), 'binding-mismatch', 'the attestation is judged before the status');
});

test('a host-signed outcome carries an attestation as a snapshot; any other outcome, or one taken without asking, may not', () => {
  const asked = { attestation: true };
  const reply = takeHttpOutcome({ kind: 'reply', status: 200, headers: {}, body: new Uint8Array(0), attestation: { ...ATTESTED } }, undefined, asked);
  assert.deepEqual(reply.problems, []);
  assert.deepEqual({ ...reply.value.attestation }, ATTESTED);
  assert.ok(Object.isFrozen(reply.value.attestation));
  const lost = takeHttpOutcome({ kind: 'no-answer', cause: 'reset', phase: 'before-headers', attestation: { ...ATTESTED } }, undefined, asked);
  assert.deepEqual({ ...lost.value.attestation }, ATTESTED);
  assert.equal('attestation' in takeHttpOutcome({ kind: 'reply', status: 200, headers: {}, body: new Uint8Array(0) }, undefined, asked).value, false);

  let ran = 0;
  const withGetter = { ...ATTESTED };
  Object.defineProperty(withGetter, 'tenant', { enumerable: true, get: () => { ran += 1; return 'tenant-placeholder'; } });
  for (const bad of [null, 'attested', { ...ATTESTED, token: 'x' }, withGetter, Object.assign(Object.create({ tenant: 'tenant-placeholder' }), { ...ATTESTED, tenant: undefined })]) {
    const taken = takeHttpOutcome({ kind: 'reply', status: 200, headers: {}, body: new Uint8Array(0), attestation: bad }, undefined, asked);
    assert.deepEqual(taken.problems, [], 'not an attestation is the engine\'s judgment, not a malformed outcome');
    assert.equal(taken.value.attestation, null);
  }
  assert.equal(ran, 0, 'the getter was never invoked');

  assert.deepEqual(codes(checkHttpOutcome({ kind: 'reply', status: 200, headers: {}, body: new Uint8Array(0), attestation: { ...ATTESTED } })), ['PORT_UNKNOWN_PROPERTY outcome#4'], 'without the option, as before');
  assert.deepEqual(codes(takeHttpOutcome({ kind: 'not-sent', cause: 'binding-mismatch', attestation: { ...ATTESTED } }, undefined, asked).problems), ['PORT_UNKNOWN_PROPERTY outcome.attestation'], 'nothing was signed');
  for (const bad of [null, 'yes', { attestation: 1 }, { attestation: true, extra: 1 }, []]) {
    assert.throws(() => takeHttpOutcome({ kind: 'not-sent', cause: 'other' }, undefined, bad), TypeError, JSON.stringify(bad));
  }
});

test('binding-mismatch is a cause a host answers only with nothing sent', () => {
  assert.ok(HTTP_CAUSES.includes('binding-mismatch'));
  assert.ok(NOT_SENT_ONLY_CAUSES.includes('binding-mismatch'));
  assert.deepEqual(checkHttpOutcome({ kind: 'not-sent', cause: 'binding-mismatch' }), []);
  assert.deepEqual(codes(checkHttpOutcome({ kind: 'no-answer', cause: 'binding-mismatch', phase: 'before-headers' })), ['PORT_BAD_VALUE outcome.cause']);
});
