'use strict'; // @test area=hosts layer=unit kind=guard
// engine/transport/legacy-request.js over a host-signing port that carries an issuance: the request is made with the run
// transport's maker of typed refusals (`signing`, own data only), sends only PREPARED calls, each as the BOUND READ the port takes
// for the issuance (one owned snapshot), and judges every outcome's ENVELOPE - its kind, its attestation, its status - before
// anything else of it is read or any host hook runs. A request over any other port takes no `signing` and is what it always was.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createLegacyRequest } = require('../../../../../plugins/model-apps/engine/transport/legacy-request.js');
const { takeBoundRead, HTTP_CAUSES, NOT_SENT_ONLY_CAUSES, HTTP_PHASES, HOSTED_ANSWER_LIMITS } = require('../../../../../plugins/model-apps/engine/ports/http.js');
const { ENVELOPE_TABLE } = require('../../../../../plugins/model-apps/engine/ports/http-signed.js');

const ORIGIN = 'https://contoso.crm.dynamics.com';
const ISSUANCE = Object.freeze({ issuanceId: 'issuance-0001', tenant: 'tenant-placeholder', subject: 'subject-placeholder', organisation: ORIGIN, audience: ORIGIN, generation: 'generation-1' });
const ATTESTED = Object.freeze({ issuanceId: 'issuance-0001', generation: 'generation-1', tenant: 'tenant-placeholder', subject: 'subject-placeholder', audience: ORIGIN });
const URL_ = `${ORIGIN}/api/data/v9.2/accounts?$select=name`;
const refuse = (kind, why) => Object.assign(new Error(why), { kind });

function hostPort(answer) {
  const sent = [];
  const port = { credentials: 'host', issuance: { ...ISSUANCE }, send(call) { sent.push(call); return Promise.resolve(answer(call)); } };
  return { port, sent };
}
function signedRequest(answer, extra = {}) {
  const { port, sent } = hostPort(answer);
  let decoded = 0;
  const request = createLegacyRequest({
    http: port, deadlineMs: 5000, maxResponseBytes: 1024, signing: refuse,
    decodeText: (bytes) => { decoded += 1; return Buffer.from(bytes).toString('utf8'); }, ...extra,
  });
  return { request, sent, decodedCount: () => decoded };
}
const reply = (status, over = {}) => ({ kind: 'reply', status, headers: { 'content-type': ['application/json'] }, body: new Uint8Array(Buffer.from('{"value":[]}')), attestation: { ...ATTESTED }, ...over });
const view = (request) => request.prepare({ url: URL_, method: 'GET', headers: { Accept: 'application/json', 'OData-Version': '4.0', Prefer: 'a' } });

test('signing is taken exactly for a host-signing port with an issuance, as own data, its getter never invoked', () => {
  const base = { deadlineMs: 5000, maxResponseBytes: 1024 };
  const engine = { credentials: 'engine', tokens: { identity() {}, read() {} }, send() {} };
  assert.throws(() => createLegacyRequest({ http: engine, ...base, signing: refuse }), /signing is given exactly/);
  assert.doesNotThrow(() => createLegacyRequest({ http: engine, ...base }));
  assert.throws(() => createLegacyRequest({ http: hostPort(() => null).port, ...base }), /signing is given exactly/, 'a host port with an issuance needs one');
  assert.throws(() => createLegacyRequest({ http: { credentials: 'host', send() {} }, ...base, signing: refuse }), /signing is given exactly/, 'a host port with no issuance takes none');
  assert.throws(() => createLegacyRequest({ http: hostPort(() => null).port, ...base, signing: 'refuse' }), /signing is a function/);
  const inherited = Object.assign(Object.create({ signing: refuse }), { http: hostPort(() => null).port, ...base });
  assert.throws(() => createLegacyRequest(inherited), /signing is given exactly/, 'an inherited signing is not the request\'s');
  let ran = 0;
  const accessor = { http: hostPort(() => null).port, ...base };
  Object.defineProperty(accessor, 'signing', { enumerable: true, get: () => { ran += 1; return refuse; } });
  assert.throws(() => createLegacyRequest(accessor), /signing is a function/);
  assert.equal(ran, 0, 'the getter was never invoked');
});

test('a host-signed request sends only a prepared call: the port gets the frozen image, its pairs in order, once', async () => {
  const { request, sent } = signedRequest(() => reply(200));
  await assert.rejects(request({ url: URL_ }), /sent only as a prepared call/);
  assert.equal(sent.length, 0);
  const v = view(request);
  const image = request.imageFor(v);
  assert.ok(Object.isFrozen(image) && Object.isFrozen(image.headers) && image.headers.every(Object.isFrozen));
  assert.equal(image.issuanceId, 'issuance-0001');
  assert.deepEqual(image.headers.map(([name, value]) => `${name}: ${value}`), ['Accept: application/json', 'OData-Version: 4.0', 'Prefer: a']);
  assert.equal(image.headers.filter(([name]) => name.toLowerCase() === 'authorization').length, 0);
  const again = takeBoundRead(image, { issuanceId: 'issuance-0001' });
  assert.equal(again.ok, true, 'the image is a bound read the port takes');
  assert.deepEqual(again.read.headers, image.headers, 'with the same pairs, in their order');
  assert.equal(Object.hasOwn(image, 'freshCredential') || Object.hasOwn(image, 'body'), false);
  assert.equal(request.imageFor({ ...v }), null, 'a view this request did not prepare has none');
  const answer = await request.sendPrepared(v);
  assert.equal(answer.statusCode, 200);
  assert.equal(sent.length, 1);
  assert.equal(sent[0], image, 'the port was handed the very image the policy judges');
  assert.equal(request.imageFor(v), null, 'a sent view has none');
});

test('an outcome whose attestation is missing, malformed or another credential\'s refuses the run, its answer unread', async () => {
  const cases = [
    ['no attestation', reply(200, { attestation: undefined })],
    ['a null one', reply(200, { attestation: null })],
    ['another generation', reply(200, { attestation: { ...ATTESTED, generation: 'generation-2' } })],
    ['another subject', reply(200, { attestation: { ...ATTESTED, subject: 'subject-other' } })],
    ['another issuance', reply(200, { attestation: { ...ATTESTED, issuanceId: 'issuance-0002' } })],
    ['an extra member', reply(200, { attestation: { ...ATTESTED, token: 'placeholder' } })],
    ['a failure mid-body, unattested', { kind: 'no-answer', cause: 'reset', phase: 'during-body', status: 200 }],
    ['a failure before headers, attested for another', { kind: 'no-answer', cause: 'reset', phase: 'before-headers', attestation: { ...ATTESTED, tenant: 'tenant-other' } }],
  ];
  for (const [label, outcome] of cases) {
    if (Object.hasOwn(outcome, 'attestation') && outcome.attestation === undefined) delete outcome.attestation;
    const { request, sent, decodedCount } = signedRequest(() => outcome);
    await assert.rejects(request.sendPrepared(view(request)), (error) => error.kind === 'binding-mismatch', label);
    assert.equal(sent.length, 1, label);
    assert.equal(decodedCount(), 0, `${label}: no byte of the answer was decoded`);
  }
});

test('a send the host refused for its binding, and ANY 401, are terminal refusals; only a host-proven unsent attempt is a failure', async () => {
  const mismatch = signedRequest(() => ({ kind: 'not-sent', cause: 'binding-mismatch' }));
  await assert.rejects(mismatch.request.sendPrepared(view(mismatch.request)), (error) => error.kind === 'binding-mismatch');
  for (const [label, outcome] of [
    ['a complete 401', reply(401)],
    ['a 401 whose body broke off', { kind: 'no-answer', cause: 'reset', phase: 'during-body', status: 401, attestation: { ...ATTESTED } }],
  ]) {
    const reauth = signedRequest(() => outcome);
    await assert.rejects(reauth.request.sendPrepared(view(reauth.request)), (error) => error.kind === 'reauth', label);
    assert.equal(reauth.sent.length, 1, label);
    assert.equal(reauth.decodedCount(), 0, label);
  }
  const attestedLoss = signedRequest(() => ({ kind: 'no-answer', cause: 'reset', phase: 'before-headers', attestation: { ...ATTESTED } }));
  assert.equal(typeof (await attestedLoss.request.sendPrepared(view(attestedLoss.request))).error, 'string', 'an attested loss is an ordinary failure');
  const unsent = signedRequest(() => ({ kind: 'not-sent', cause: 'cancelled' }));
  assert.equal(typeof (await unsent.request.sendPrepared(view(unsent.request))).error, 'string', 'THE one exception: the host proves nothing left, so there is nothing to attest');
  const throttled = signedRequest(() => reply(429, { headers: { 'retry-after': ['1'] } }));
  assert.equal((await throttled.request.sendPrepared(view(throttled.request))).statusCode, 429, 'an attested throttle is answered for the client to wait on');
});

test('missing or malformed evidence is terminal, never an ordinary failure', async () => {
  const cases = [
    ['a loss before headers with no attestation', { kind: 'no-answer', cause: 'reset', phase: 'before-headers' }],
    ['a not-sent that carries an attestation', { kind: 'not-sent', cause: 'cancelled', attestation: { ...ATTESTED } }],
    ['an unknown kind', { kind: 'other', attestation: { ...ATTESTED } }],
    ['no kind', { attestation: { ...ATTESTED } }],
    ['null', null], ['a string', 'reply'], ['a list', [reply(200)]],
    ['an attestation given by a getter', Object.defineProperty(reply(200), 'attestation', { enumerable: true, get: () => ({ ...ATTESTED }) })],
    ['a kind given by a getter', Object.defineProperty(reply(200), 'kind', { enumerable: true, get: () => 'reply' })],
    ['an attested reply the port cannot take', reply(200, { status: 'two hundred' })],
    ['an attested reply with an extra member', reply(200, { token: 'placeholder' })],
  ];
  for (const [label, outcome] of cases) {
    const { request, decodedCount } = signedRequest(() => outcome);
    await assert.rejects(request.sendPrepared(view(request)), (error) => error.kind === 'binding-mismatch', label);
    assert.equal(decodedCount(), 0, label);
  }
});

// Counting traps on the HOST'S OWN outcome object and its attestation: every reflective read of either is logged, so what the
// engine reads of the host's value - and in what order - is observed on the host's side, not inferred from what the engine kept.
function counted(target, name, log) {
  return new Proxy(target, {
    get(t, key) { log.push(`${name} get ${String(key)}`); return Reflect.get(t, key); },
    getOwnPropertyDescriptor(t, key) { log.push(`${name} own ${String(key)}`); return Reflect.getOwnPropertyDescriptor(t, key); },
    ownKeys(t) { log.push(`${name} keys`); return Reflect.ownKeys(t); },
    has(t, key) { log.push(`${name} has ${String(key)}`); return Reflect.has(t, key); },
    getPrototypeOf(t) { log.push(`${name} proto`); return Reflect.getPrototypeOf(t); },
  });
}
async function readThrough(target) {
  const log = [];
  const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
  const outcome = !record(target) ? target : counted({ ...target, ...(record(target.attestation) ? { attestation: counted({ ...target.attestation }, 'attestation', log) } : {}) }, 'outcome', log);
  const hooks = [];
  const { request, sent, decodedCount } = signedRequest(() => outcome, {
    answerHeaderView: (value) => { hooks.push(['answerHeaderView', value === outcome]); return null; },
    describeFailure: (value) => { hooks.push(['describeFailure', value === outcome]); return null; },
  });
  let error = null;
  let answer = null;
  try { answer = await request.sendPrepared(view(request)); } catch (caught) { error = caught; }
  return { log, hooks, error, answer, sent, decoded: decodedCount() };
}
const PAYLOAD_READ = /^outcome (own|get|has) (headers|body)$/;

test('one capture: a valid attested answer is read once, envelope first, by descriptor; its payload only after the envelope stands', async () => {
  const { log, hooks, error, answer, sent } = await readThrough(reply(200));
  assert.equal(error, null);
  assert.equal(answer.statusCode, 200, 'the response succeeds');
  assert.equal(sent.length, 1);
  // Resolving a promise with an object reads its `then` (ECMAScript Promise Resolve Functions), whoever resolves it; that is the
  // promise protocol, not a read of the outcome's data, so it is the one [[Get]] allowed.
  assert.deepEqual(log.filter((entry) => / get /.test(entry) && entry !== 'outcome get then'), [], 'no [[Get]] on the host\'s outcome or attestation: own descriptors only');
  const count = (entry) => log.filter((e) => e === entry).length;
  assert.equal(count('outcome keys'), 1, 'its keys, once');
  for (const field of ['kind', 'status', 'attestation', 'headers', 'body']) assert.equal(count(`outcome own ${field}`), 1, `outcome.${field}: read exactly once`);
  assert.equal(count('attestation keys'), 1, 'the attestation\'s keys, once');
  for (const field of ['issuanceId', 'generation', 'tenant', 'subject', 'audience']) assert.equal(count(`attestation own ${field}`), 1, `attestation.${field}: read exactly once`);
  const lastEnvelope = Math.max(...['kind', 'status', 'attestation'].map((field) => log.indexOf(`outcome own ${field}`)), ...log.map((e, i) => (e.startsWith('attestation') ? i : -1)));
  const firstPayload = log.findIndex((entry) => PAYLOAD_READ.test(entry));
  assert.ok(firstPayload > lastEnvelope, 'the payload is read only after every envelope read');
  assert.deepEqual(hooks, [['answerHeaderView', false]], 'the header hook is handed the engine\'s owned outcome, never the host\'s object');
  // A failure's words are asked of describeFailure: it too is handed the owned outcome.
  const lost = await readThrough({ kind: 'no-answer', cause: 'reset', phase: 'before-headers', attestation: { ...ATTESTED } });
  assert.equal(typeof lost.answer.error, 'string', 'an attested loss is an ordinary failure');
  assert.deepEqual(lost.hooks, [['describeFailure', false]], 'the failure hook is handed the engine\'s owned outcome, never the host\'s object');
});

test('terminal before payload: missing evidence, another credential or a 401 refuses with no header or body read, no copy and no hook', async () => {
  const noStatus = reply(200);
  delete noStatus.status;
  // Each is refused in the ENVELOPE's words (ports/http-signed.js takeBoundOutcome), never the parser's later "not one a port
  // answers": the refusal was decided before any payload was taken.
  const MISSING = /does not carry the evidence a read its host signs must/;
  for (const [label, outcome, kind, words] of [
    ['a reply missing its status', noStatus, 'binding-mismatch', MISSING],
    ['a reply attested for another credential', reply(200, { attestation: { ...ATTESTED, tenant: 'tenant-other' } }), 'binding-mismatch', /signed with another credential than the run's \(its tenant differs\)/],
    ['a reply with no attestation', (() => { const r = reply(200); delete r.attestation; return r; })(), 'binding-mismatch', MISSING],
    ['a not-sent missing its cause', { kind: 'not-sent' }, 'binding-mismatch', MISSING],
    ['a complete 401', reply(401), 'reauth', /HTTP 401/],
    ['an interrupted 401', { kind: 'no-answer', cause: 'reset', phase: 'during-body', status: 401, headers: { 'content-type': ['application/json'] }, attestation: { ...ATTESTED } }, 'reauth', /HTTP 401/],
  ]) {
    const { log, hooks, error, sent, decoded } = await readThrough(outcome);
    assert.ok(error && error.kind === kind, `${label}: ${kind}`);
    assert.match(error.message, words, `${label}: refused by its envelope`);
    assert.equal(sent.length, 1, label);
    assert.deepEqual(log.filter((entry) => PAYLOAD_READ.test(entry)), [], `${label}: no header or body descriptor read`);
    assert.equal(decoded, 0, `${label}: no byte copied or decoded`);
    assert.deepEqual(hooks, [], `${label}: no reading hook ran`);
  }
  const unsent = await readThrough({ kind: 'not-sent', cause: 'cancelled' });
  assert.equal(unsent.error, null);
  assert.equal(typeof unsent.answer.error, 'string', 'a host-proven unsent cancellation stays an ordinary failure');
});

// The arms below are GENERATED from the envelope table the engine judges by (ports/http-signed.js ENVELOPE_TABLE), never listed by
// hand: for every kind, every member and payload key its row names, each way of breaking it. A row, a member or a set the table
// gains is covered here without a new line, and a set this file has no wrong values for fails the test rather than going unchecked.
const FULL = Object.freeze({
  'not-sent': () => ({ kind: 'not-sent', cause: 'cancelled' }),
  'no-answer': () => ({ kind: 'no-answer', cause: 'reset', phase: 'during-body', status: 200, headers: { 'content-type': ['application/json'] }, attestation: { ...ATTESTED } }),
  reply: () => reply(200),
});
// A value of another type than the table's, for each type it names; and values of the RIGHT type outside each set or range it names.
const OTHER_TYPE = Object.freeze({ string: 7, number: '200', object: 'attested' });
const OUTSIDE = Object.freeze({
  cause: () => ['not-a-cause', 'Reset', ''],
  'answer-cause': () => [...NOT_SENT_ONLY_CAUSES, 'not-a-cause'],
  phase: () => ['mid-air', HTTP_PHASES[0].toUpperCase()],
  status: () => [HOSTED_ANSWER_LIMITS.minStatus - 1, HOSTED_ANSWER_LIMITS.maxStatus + 1, 200.5, Number.NaN, Number.POSITIVE_INFINITY, -0.5],
  attestation: () => [null, [], {}, { ...ATTESTED, tenant: 'tenant-other' }, { ...ATTESTED, generation: 'generation-2' }],
});
function brokenArms() {
  const arms = [];
  const without = (value, key) => { const copy = { ...value }; delete copy[key]; return copy; };
  const kinds = Object.keys(ENVELOPE_TABLE);
  assert.deepEqual(kinds.slice().sort(), Object.keys(FULL).sort(), 'a valid outcome for each kind the table names');
  for (const kind of kinds) {
    const row = ENVELOPE_TABLE[kind];
    const full = FULL[kind]();
    arms.push([`${kind}: kind missing`, without(full, 'kind')]);
    arms.push([`${kind}: kind of another type`, { ...full, kind: 7 }]);
    arms.push([`${kind}: kind outside the table`, { ...full, kind: `${kind}-other` }]);
    for (const [key, rule] of Object.entries(row.envelope)) {
      if (rule.required) arms.push([`${kind}: ${key} missing`, without(full, key)]);
      arms.push([`${kind}: ${key} of another type`, { ...full, [key]: OTHER_TYPE[rule.type] }]);
      assert.ok(Object.hasOwn(OUTSIDE, rule.values), `wrong values for the table's set ${rule.values}`);
      for (const value of OUTSIDE[rule.values]()) arms.push([`${kind}: ${key} ${typeof value === 'number' ? String(value) : JSON.stringify(value)}`, { ...full, [key]: value }]);
    }
    // A member a phase does not carry, alone: every OTHER phase-bound member is dropped, so the arm breaks exactly one rule.
    const phased = [...Object.entries(row.envelope), ...Object.entries(row.payload)].filter(([, rule]) => rule.during !== null);
    for (const [key, rule] of phased) {
      const alone = phased.reduce((value, [other]) => (other === key ? value : without(value, other)), full);
      for (const phase of HTTP_PHASES.filter((p) => p !== rule.during)) arms.push([`${kind}: ${key} in phase ${phase}`, { ...alone, phase }]);
    }
    for (const [key, rule] of Object.entries(row.payload)) if (rule.required) arms.push([`${kind}: payload ${key} missing`, without(full, key)]);
    const others = new Set(kinds.flatMap((k) => [...Object.keys(ENVELOPE_TABLE[k].envelope), ...Object.keys(ENVELOPE_TABLE[k].payload)]));
    for (const key of others) if (!Object.hasOwn(row.envelope, key) && !Object.hasOwn(row.payload, key)) arms.push([`${kind}: another kind's ${key}`, { ...full, [key]: FULL[kinds.find((k) => Object.hasOwn(FULL[k](), key))]()[key] }]);
    arms.push([`${kind}: a member no row names`, { ...full, token: 'placeholder' }]);
  }
  return arms;
}

test('the envelope table is the whole judgment before any payload: every kind x member x {missing, another type, outside its set} - generated from the table - is binding-mismatch with no header or body read, no copy and no hook', async () => {
  const arms = brokenArms();
  assert.ok(arms.length >= 60, `${arms.length} arms`);
  for (const [label, outcome] of arms) {
    const { log, hooks, error, answer, sent, decoded } = await readThrough(outcome);
    assert.ok(error !== null && error.kind === 'binding-mismatch', `${label}: binding-mismatch, not ${error ? error.kind : JSON.stringify(answer)}`);
    assert.doesNotMatch(error.message, /not one a port answers/, `${label}: refused by the envelope, not by the parser after the payload was taken`);
    assert.equal(sent.length, 1, label);
    assert.deepEqual(log.filter((entry) => PAYLOAD_READ.test(entry)), [], `${label}: no header or body descriptor read`);
    assert.equal(decoded, 0, `${label}: no byte copied or decoded`);
    assert.deepEqual(hooks, [], `${label}: no reading hook ran`);
  }
  // Each kind's valid outcomes still stand: the table refuses only what it does not accept.
  for (const [label, outcome, expect] of [
    ['not-sent', FULL['not-sent'](), (r) => typeof r.answer.error === 'string'],
    ['no-answer, during the body', FULL['no-answer'](), (r) => typeof r.answer.error === 'string'],
    ['no-answer, before headers', { kind: 'no-answer', cause: 'reset', phase: 'before-headers', attestation: { ...ATTESTED } }, (r) => typeof r.answer.error === 'string'],
    ['reply', FULL.reply(), (r) => r.answer.statusCode === 200],
  ]) {
    const read = await readThrough(outcome);
    assert.equal(read.error, null, label);
    assert.ok(expect(read), label);
  }
});

test('over an engine-signing port nothing changes: no image, no signing', async () => {
  const sent = [];
  const engine = { credentials: 'engine', tokens: { identity() {}, read() {} }, send(call) { sent.push(call); return Promise.resolve({ kind: 'reply', status: 200, headers: {}, body: new Uint8Array(0) }); } };
  const request = createLegacyRequest({ http: engine, deadlineMs: 5000, maxResponseBytes: 1024 });
  const v = request.prepare({ url: URL_ });
  assert.equal(request.imageFor(v), null);
  assert.equal((await request.sendPrepared(v)).statusCode, 200);
  assert.equal('issuanceId' in sent[0], false);
  assert.equal((await request({ url: URL_ })).statusCode, 200);
});
