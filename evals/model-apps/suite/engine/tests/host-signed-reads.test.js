'use strict'; // @test area=hosts layer=root kind=guard
// Host-signed reads, end to end through the engine's own wiring: the run transport (transport/run-transport.js), the session root
// (gates/session-root.js) and its read policy, the gate, the HTTP client and the legacy request, over a host port that signs for
// the issuance its trusted admission made. The port here is a BRIDGE RECORDER: it keeps every value the engine hands across to the
// host (each call) and every value the host hands back (each outcome), and separately each call the host physically sent. What
// the cases prove, engine side:
//   - the run is made from the issuance, holds no token and is never handed a way to read one; a write transport, a host port
//     with no issuance, a getToken, and an issuance for another environment are refused by name with nothing sent;
//   - each read leaves as one frozen image: the issuance's id, the read headers as pairs in order, no Authorization;
//   - an Authorization in any letter case, another origin or another path is refused before the hand-off;
//   - the ENGINE side of the binding: a host's scripted not-sent 'binding-mismatch' ends the run, and an answer attested for
//     another issuance, generation, tenant, subject or audience is discarded unread - each SESSION_SIGNER_BINDING_MISMATCH,
//     faulting the session so nothing more is sent. The canaries with a signer that COMPARES what it acquired are in
//     host-signed-signer.test.js;
//   - a 401 is sent once and ends SESSION_REAUTH_REQUIRED; a throttled or failing service is retried as often as when the
//     engine signs;
//   - a credential planted in an answer (an ETag, a header name, the body, a failed answer's error text) is never handed back
//     to the host and never kept by the engine as a token. This is NOT a proof of a clean incoming boundary - the answer here
//     carries it into JavaScript; that proof, with a cleaning host double, is in host-signed-signer.test.js.
// What only the hosting service can prove - that its own bridge cleans every spelling of its credential before an answer crosses
// into JavaScript, and that it signs outside it - is outside this file.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createMemoryHost } = require('./helpers/memory-host.js');
const { composeHost } = require('../../../../../plugins/model-apps/engine/ports/capabilities.js');
const { createSessionRoot } = require('../../../../../plugins/model-apps/engine/gates/session-root.js');
const {
  createRunTransport, createWriteTransport, HOST_SIGNING_UNSUPPORTED, AUDIENCE_UNSERVED, SIGNER_BINDING_MISMATCH, REAUTH_REQUIRED,
} = require('../../../../../plugins/model-apps/engine/transport/run-transport.js');
const { redactShapes } = require('../../../../../plugins/model-apps/engine/contract/output-redaction.js');
const { SHAPED_JWT, SHAPED_OPAQUE, SHAPED_SECRETS, SECRETS, TOKEN } = require('../../scripts/tests/helpers/synthetic-token.js');

const {
  ORIGIN, APPS, ENGINE_TOKEN, ISSUANCE, ATTESTED, READ_HEADERS, refusal, bytes, reply, unattested,
  signingPort, enginePort, partsOver, sdkFactory, rootOver, read, readWaiting, hasAuthorization,
} = require('./helpers/host-signed-bridge.js');

test('a read transport its host signs is made from the issuance; every other host port, a getToken and another environment are refused by name, nothing sent', () => {
  const host = createMemoryHost({ credentials: 'host' });
  const recorded = signingPort([reply(200)]);
  const transport = createRunTransport(partsOver(host, recorded.port));
  assert.deepEqual(Object.getOwnPropertyDescriptor(transport, 'signing'), { value: { mode: 'host', issuanceId: 'issuance-0001' }, writable: false, enumerable: true, configurable: false });
  assert.ok(Object.isFrozen(transport.signing));
  assert.deepEqual(Reflect.ownKeys(transport.signing), ['mode', 'issuanceId'], 'the issuance\'s id, nothing else of it');
  assert.equal(transport.tokenCount(), 0);
  assert.equal('signing' in createRunTransport(partsOver(host, enginePort([unattested(200)]).port)), false, 'an engine-signed transport shows none');

  const refusedBy = (code) => (error) => error.code === code && /nothing was sent/.test(error.message);
  assert.throws(() => createWriteTransport(partsOver(host, signingPort([reply(200)]).port)), refusedBy(HOST_SIGNING_UNSUPPORTED), 'a write transport');
  assert.throws(() => createRunTransport(partsOver(host, signingPort([reply(200)], { issuance: null }).port)), refusedBy(HOST_SIGNING_UNSUPPORTED), 'no issuance');
  const inherited = signingPort([reply(200)], { issuance: null });
  const port = Object.assign(Object.create({ issuance: { ...ISSUANCE } }), inherited.port);
  assert.throws(() => createRunTransport(partsOver(host, port)), refusedBy(HOST_SIGNING_UNSUPPORTED), 'an inherited issuance is none');
  let ran = 0;
  const accessor = signingPort([reply(200)], { issuance: null });
  Object.defineProperty(accessor.port, 'issuance', { enumerable: true, get: () => { ran += 1; return { ...ISSUANCE }; } });
  assert.throws(() => createRunTransport(partsOver(host, accessor.port)), /http is not an http port/);
  assert.equal(ran, 0, 'the getter was never invoked');
  assert.throws(() => createRunTransport(partsOver(host, signingPort([reply(200)]).port, { getToken: () => ENGINE_TOKEN })), /is given no getToken/);
  assert.throws(() => createRunTransport(partsOver(host, signingPort([reply(200)], { audiences: ['graph'] }).port)), { code: AUDIENCE_UNSERVED });
  for (const member of ['organisation', 'audience']) {
    const other = signingPort([reply(200)], { issuance: { ...ISSUANCE, [member]: 'https://fabrikam.crm.dynamics.com' } });
    assert.throws(() => createRunTransport(partsOver(host, other.port)), refusedBy(SIGNER_BINDING_MISMATCH), member);
    assert.deepEqual(other.bridge, [], member);
  }
  assert.deepEqual(recorded.bridge, []);
});

test('a host-signed read leaves once, as a frozen image: the issuance\'s id, exactly the read headers in order, no Authorization', async () => {
  const host = createMemoryHost({ credentials: 'host' });
  const recorded = signingPort([reply(200)]);
  const { root, transport } = rootOver(host, recorded);
  const outcome = await read(root);
  assert.equal(outcome.status, 'ok', outcome.error && outcome.error.message);
  assert.equal(outcome.value.status, 200);
  assert.equal(recorded.physical.length, 1);
  const [call] = recorded.calls();
  assert.ok(Object.isFrozen(call) && Object.isFrozen(call.headers) && call.headers.every(Object.isFrozen));
  assert.deepEqual(Object.keys(call).sort(), ['audience', 'cancel', 'deadlineMs', 'headers', 'issuanceId', 'maxResponseBytes', 'method', 'url']);
  assert.deepEqual([call.issuanceId, call.method, call.url, call.audience], ['issuance-0001', 'GET', `${ORIGIN}${APPS}`, 'dataverse']);
  assert.deepEqual(call.headers.map(([name]) => name), READ_HEADERS, 'exactly three headers, in order');
  assert.equal(hasAuthorization(call), false);
  assert.equal(transport.tokenCount(), 0, 'no token was ever noted');
  host.assertDone();
});

test('each attempt\'s image is judged by the read policy in the hand-off - the very object the port is then handed - and a refusal there sends nothing', async () => {
  for (const planted of [false, true]) {
    const host = createMemoryHost({ credentials: 'host' });
    const recorded = signingPort([reply(503), reply(200)]);
    const judged = [];
    const spy = (made) => Object.freeze({
      ...made,
      openSession: (options, settings, writing) => made.openSession(options, {
        ...settings,
        admitImage: (scope, image) => {
          settings.admitImage(scope, image);
          judged.push(image);
          if (planted) throw refusal('READ_ONLY_SESSION_WRITE_REFUSED', 'a planted refusal of the image');
        },
      }, writing),
    });
    const { root } = rootOver(host, recorded, {}, spy);
    const outcome = await readWaiting(host, root);
    if (planted) {
      assert.equal(outcome.status, 'failed');
      assert.equal(outcome.error.code, 'READ_ONLY_SESSION_WRITE_REFUSED');
      assert.equal(judged.length, 1);
      assert.deepEqual(recorded.bridge, [], 'nothing reached the host');
    } else {
      assert.equal(outcome.status, 'ok', outcome.error && outcome.error.message);
      const calls = recorded.calls();
      assert.equal(calls.length, 2, 'the 503 and its retry');
      assert.equal(judged.length, 2, 'one judgement per attempt');
      calls.forEach((call, i) => assert.equal(judged[i], call, `attempt ${i + 1}: the port was handed the image judged`));
    }
  }
});
// Another method is refused by the same read rule (host-signed-read-policy.test.js), and the session's facade offers no write.
test('an Authorization in any letter case, another origin or another path is refused before the hand-off: nothing reaches the host', async () => {
  for (const name of ['Authorization', 'authorization', 'AUTHORIZATION', 'aUtHoRiZaTiOn']) {
    const host = createMemoryHost({ credentials: 'host' });
    const recorded = signingPort([reply(200)]);
    const { root } = rootOver(host, recorded);
    const outcome = await read(root, 'appmodules', { headers: { [name]: 'Bearer placeholder' } });
    assert.equal(outcome.status, 'failed', name);
    assert.match(outcome.error.message, /carries its own Authorization/, name);
    assert.deepEqual(recorded.bridge, [], name);
  }
  for (const [label, set] of [['another origin', `https://fabrikam.crm.dynamics.com${APPS}`], ['another path', `${ORIGIN}/api/data/v9.2/systemusers`], ['an unread table', 'accounts']]) {
    const host = createMemoryHost({ credentials: 'host' });
    const recorded = signingPort([reply(200)]);
    const { root } = rootOver(host, recorded);
    const outcome = await read(root, set);
    assert.equal(outcome.status, 'failed', label);
    assert.equal(outcome.error.code, 'READ_ONLY_SESSION_WRITE_REFUSED', label);
    assert.deepEqual(recorded.bridge, [], label);
  }
});

test('the engine side of the binding: a host\'s scripted binding refusal, and an answer attested for another credential, discarded unread - each SESSION_SIGNER_BINDING_MISMATCH, and nothing more is sent', async () => {
  const notSent = { kind: 'not-sent', cause: 'binding-mismatch' };
  const cases = [
    ['the host acquired another tenant\'s credential', notSent, 0],
    ['the host acquired another subject\'s credential', notSent, 0],
    ['the host acquired another generation\'s credential', notSent, 0],
    ...['issuanceId', 'generation', 'tenant', 'subject', 'audience'].map((member) => [
      `an answer attested for another ${member}`, reply(200, { attestation: { ...ATTESTED, [member]: member === 'audience' ? 'https://fabrikam.crm.dynamics.com' : `${ATTESTED[member]}-other` }, body: bytes(`{"value":[{"name":"${SHAPED_JWT}"}]}`) }), 1]),
    ['an answer with no attestation', (() => { const r = reply(200); delete r.attestation; return r; })(), 1],
    ['a reset mid-body attested for another generation', { kind: 'no-answer', cause: 'reset', phase: 'during-body', status: 200, attestation: { ...ATTESTED, generation: 'generation-2' } }, 1],
  ];
  for (const [label, outcome, sent] of cases) {
    const host = createMemoryHost({ credentials: 'host' });
    const recorded = signingPort([outcome]);
    const { root } = rootOver(host, recorded);
    const answer = await read(root);
    assert.equal(answer.status, 'failed', label);
    assert.equal(answer.error.code, SIGNER_BINDING_MISMATCH, `${label}: ${answer.error.message}`);
    assert.equal(root.fault().code, SIGNER_BINDING_MISMATCH, `${label}: the session's fault`);
    assert.equal(recorded.physical.length, sent, label);
    assert.equal(recorded.calls().length, 1, `${label}: the refused read is the last one handed to the host`);
    assert.equal(SHAPED_SECRETS.some((secret) => JSON.stringify(answer.error.message).includes(secret)), false, `${label}: nothing of the answer is in the refusal`);
    const again = await read(root);
    assert.equal(again.status, 'failed', `${label}: the session stays stopped`);
    assert.equal(recorded.calls().length, 1, `${label}: nothing more reached the host`);
  }
});

test('the issuance changes between two attempts of one read: the first is answered 503, the host re-acquired under a new generation, and the second is refused before it is sent', async () => {
  const host = createMemoryHost({ credentials: 'host' });
  const recorded = signingPort([reply(503), { kind: 'not-sent', cause: 'binding-mismatch' }, reply(200)]);
  const { root } = rootOver(host, recorded);
  const answer = await readWaiting(host, root);
  assert.equal(answer.status, 'failed');
  assert.equal(answer.error.code, SIGNER_BINDING_MISMATCH);
  assert.equal(recorded.physical.length, 1, 'only the first attempt was sent');
  assert.deepEqual(recorded.calls().map((call) => call.issuanceId), ['issuance-0001', 'issuance-0001'], 'both attempts were for the run\'s issuance');
  // The same with the second attempt sent but signed under the new generation: its answer is discarded unread.
  const other = signingPort([reply(503), reply(200, { attestation: { ...ATTESTED, generation: 'generation-2' } })]);
  const otherHost = createMemoryHost({ credentials: 'host' });
  const second = await readWaiting(otherHost, rootOver(otherHost, other).root);
  assert.equal(second.error.code, SIGNER_BINDING_MISMATCH);
  assert.equal(other.physical.length, 2);
});

test('a host-signed 401 is sent exactly once and ends SESSION_REAUTH_REQUIRED; nothing of its body is in the refusal', async () => {
  const host = createMemoryHost({ credentials: 'host' });
  const planted = `{"error":{"code":"0x80040220","message":"rejected ${SHAPED_JWT}"}}`;
  const recorded = signingPort([reply(401, { body: bytes(planted), headers: { 'www-authenticate': [`Bearer ${SHAPED_OPAQUE}`] } }), reply(200)]);
  const { root } = rootOver(host, recorded);
  const answer = await read(root);
  assert.equal(answer.error.code, REAUTH_REQUIRED);
  assert.equal(root.fault().code, REAUTH_REQUIRED);
  assert.equal(recorded.physical.length, 1);
  assert.equal(recorded.calls().length, 1);
  assert.equal(SHAPED_SECRETS.some((secret) => answer.error.message.includes(secret)), false);
  const again = await read(root);
  assert.equal(again.status, 'failed', 'the run stays ended');
  assert.equal(recorded.calls().length, 1, 'nothing more reached the host');
});

test('a run its host signs offers no optional read: a 401 to any read ends it, so there is none it can do without', async () => {
  const host = createMemoryHost({ credentials: 'host' });
  const recorded = signingPort([]);
  const { root } = rootOver(host, recorded, { deadlineMs: Number.MAX_SAFE_INTEGER }); // no deadline: the other reason there is none
  const outcome = await root.run({ operation: 'app.read', facts: { input: 'none', profile: 'hosting', localRecordFeatures: false }, families: [{ name: 'app', role: 'scratch', purpose: 'scratch' }] },
    async ({ app }) => [app.dataverse.chain({ optional: true }), typeof app.dataverse.chain().get]);
  assert.deepEqual([outcome.status, outcome.value], ['ok', [null, 'function']]);
  assert.deepEqual(recorded.bridge, []);
});

test('a host-signed GET is retried under 429, 503 and 5xx exactly as often as an engine-signed one', async () => {
  for (const status of [429, 500, 502, 503, 504]) {
    const count = async (recorded) => {
      const host = createMemoryHost({ credentials: 'host' });
      const outcome = await readWaiting(host, rootOver(host, recorded).root);
      assert.equal(outcome.status, 'failed', `HTTP ${status}`);
      return recorded.physical.length;
    };
    const engine = await count(enginePort([unattested(status)]));
    const hosted = await count(signingPort([reply(status)]));
    assert.equal(hosted, engine, `HTTP ${status}`);
    assert.ok(hosted > 1, `HTTP ${status}: retried`);
  }
});

test('a credential planted in an answer - an ETag, a header name, the body, a failed answer\'s error text - is never handed back to the host nor kept as a token (not an incoming-boundary proof)', async () => {
  const plantings = [
    ['an ETag', reply(200, { headers: { 'content-type': ['application/json'], etag: [`W/"${SHAPED_JWT}"`] } })],
    ['a header name', reply(200, { headers: { 'content-type': ['application/json'], [`x-${SHAPED_OPAQUE.toLowerCase()}`]: ['1'] } })],
    ['the body', reply(200, { body: bytes(JSON.stringify({ value: [{ name: SHAPED_JWT, note: `Bearer ${SHAPED_OPAQUE}` }] })) })],
    ['a failed answer\'s error text', reply(400, { body: bytes(JSON.stringify({ error: { code: '0x80040220', message: `rejected ${SHAPED_JWT} and ${TOKEN}` } })) })],
  ];
  for (const [label, outcome] of plantings) {
    const host = createMemoryHost({ credentials: 'host' });
    const recorded = signingPort([outcome, reply(200)]);
    const { root, transport } = rootOver(host, recorded);
    const first = await read(root);
    const second = await read(root);
    // Handed back to the host: the images of every later read carry nothing of the earlier answer.
    const handed = JSON.stringify(recorded.calls().map(({ cancel, ...call }) => call));
    assert.equal([...SHAPED_SECRETS, ...SECRETS].some((secret) => handed.includes(secret)), false, label);
    assert.ok(recorded.calls().every((call) => !hasAuthorization(call) && call.headers.length === READ_HEADERS.length), label);
    assert.equal(transport.tokenCount(), 0, `${label}: the engine noted no token`);
    // What the run hands out (its answer, its failure) read by the engine's output rule: every known shape is masked.
    const out = redactShapes(JSON.stringify({ first: first.status === 'ok' ? { status: first.value.status, headers: first.value.headers, data: first.value.data } : first.error.message, second: second.status }), 'data');
    assert.equal(SHAPED_SECRETS.some((secret) => out.includes(secret)), false, `${label}: ${out.slice(0, 200)}`);
    host.assertDone();
  }
});

test('the session root reads a transport\'s signing as own data: an accessor is refused unrun, an inherited one is none', async () => {
  const host = createMemoryHost({ credentials: 'host' });
  const recorded = enginePort([unattested(200)]);
  const fresh = () => createRunTransport(partsOver(host, recorded.port));
  const rootWith = (candidate) => createSessionRoot({
    storage: host.ports.storage, transport: candidate, createSession: sdkFactory().create, cancel: host.ports.cancel, clock: host.ports.clock,
    makeError: refusal, drainMs: 1000, profile: 'hosting', offers: [...composeHost({ ...host.ports, http: recorded.port }).offers, { capability: 'sdk' }],
  });
  let ran = 0;
  const accessor = Object.defineProperty({ ...fresh() }, 'signing', { enumerable: true, get: () => { ran += 1; return { mode: 'host', issuanceId: 'issuance-0001' }; } });
  assert.throws(() => rootWith(accessor), /transport\.signing is plain data/);
  assert.equal(ran, 0, 'the getter was never invoked');
  const inherited = Object.assign(Object.create({ signing: { mode: 'host', issuanceId: 'issuance-0001' } }), fresh());
  const outcome = await read(rootWith(inherited));
  assert.equal(outcome.status, 'ok', outcome.error && outcome.error.message);
  assert.equal(recorded.calls()[0].headers.Authorization, `Bearer ${ENGINE_TOKEN}`, 'signed by the engine, as a transport with no signing is');
});
test('with the engine signing, the transport, the session and its sends are exactly as before: one Authorization, no image, no signing', async () => {
  const host = createMemoryHost({ credentials: 'host' });
  const recorded = enginePort([unattested(200)]);
  const { root, transport } = rootOver(host, recorded);
  const outcome = await read(root);
  assert.equal(outcome.status, 'ok', outcome.error && outcome.error.message);
  const [call] = recorded.calls();
  assert.equal('issuanceId' in call, false);
  assert.deepEqual(Object.entries(call.headers).filter(([name]) => name.toLowerCase() === 'authorization'), [['Authorization', `Bearer ${ENGINE_TOKEN}`]]);
  assert.equal('signing' in transport, false);
  assert.equal(transport.tokenCount(), 1);
});
