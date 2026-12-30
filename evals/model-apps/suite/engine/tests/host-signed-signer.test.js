'use strict'; // @test area=hosts layer=root kind=guard
// Host-signed reads against a SIGNER DOUBLE that does what a hosting service's signer must, through the engine's own wiring (the
// run transport, the session root, its read policy, the gate, the HTTP client and the legacy request):
//   - COMPARING SIGNER: on every attempt it takes the bound read it is handed with the run's issuance as its TRUSTED expected value
//     (ports/http.js takeBoundRead), compares the tenant, subject, audience and generation of the credential it acquired with the
//     bound issuance, and answers not-sent 'binding-mismatch' on any difference; only then does its INDEPENDENT PHYSICAL RECORDER
//     (the wire, kept apart from the bridge) record a send, and it attests what it acquired. Each canary is run again with the
//     comparison removed, and must then fail: the canary measures the comparison, not the double;
//   - CLEANING HOST: a host credential is planted UPSTREAM of the host's cleaning - in header names and values, the body and an
//     exception's text, raw, segmented, base64 and base64url of one input, percent-encoded and as a Bearer value - and every value
//     the bridge hands to JavaScript is captured AT THE HANDOFF, inside its send, before the promise settles and before any engine
//     redaction. With the cleaning off the same capture finds the credential: the test can fail;
//   - A REAL BRIDGE EXCEPTION: a send that rejects carries no outcome to attest, so it ends the run and its words are never read;
//   - ANY 401, a complete one or one whose body broke off, under either session setting of safe re-sends: one physical send, a
//     latched SESSION_REAUTH_REQUIRED, and nothing more dispatched;
//   - an image changed after its session admitted it is SESSION_SIGNER_BINDING_MISMATCH and ends the run.
// These tests exercise a signer double; the hosting service must verify its native signer and bridge.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createMemoryHost } = require('./helpers/memory-host.js');
const { loadBare } = require('./helpers/bare-vm.js');
const { takeBoundRead } = require('../../../../../plugins/model-apps/engine/ports/http.js');
const { SIGNER_BINDING_MISMATCH, REAUTH_REQUIRED } = require('../../../../../plugins/model-apps/engine/transport/run-transport.js');
const { ORIGIN, ISSUANCE, bytes, reply, rootOver, read, readWaiting, declare } = require('./helpers/host-signed-bridge.js');

const ACQUIRED = Object.freeze({ tenant: ISSUANCE.tenant, subject: ISSUANCE.subject, audience: ISSUANCE.audience, generation: ISSUANCE.generation });
const COMPARED = Object.freeze(['tenant', 'subject', 'audience', 'generation']);

// THE COMPARING SIGNER. `acquire(attempt)` is the credential the host holds for an attempt; `compare: false` removes the comparison
// (the negative control). The bridge records what crosses; the wire records only what was physically sent.
// `take` is the signer's taker of a bound read: this realm's, or one loaded into another realm (the producer/signer case).
function comparingSigner({ acquire = () => ACQUIRED, compare = true, answer = () => ({ status: 200 }), take = takeBoundRead } = {}) {
  const bridge = [];
  const wire = [];
  let attempt = 0;
  const port = {
    credentials: 'host', audiences: ['dataverse'], idleTimeout: false, issuance: { ...ISSUANCE },
    send(image) {
      attempt += 1;
      bridge.push(image);
      const bound = take(image, { issuanceId: ISSUANCE.issuanceId });
      if (!bound.ok) return Promise.resolve({ kind: 'not-sent', cause: 'binding-mismatch' });
      const held = acquire(attempt);
      if (compare && COMPARED.some((key) => held[key] !== ISSUANCE[key])) return Promise.resolve({ kind: 'not-sent', cause: 'binding-mismatch' });
      wire.push({ url: bound.read.url, headers: bound.read.headers.map((pair) => [...pair]), signedFor: { ...held } });
      const { status, over = {} } = answer(attempt);
      return Promise.resolve(reply(status, { attestation: { issuanceId: bound.read.issuanceId, ...held }, ...over }));
    },
  };
  return { port, bridge, wire };
}

// One canary: what the host acquired differs in `key`; the read must end SIGNER_BINDING_MISMATCH with NOTHING on the wire.
async function canary(key, compare) {
  const host = createMemoryHost({ credentials: 'host' });
  const signer = comparingSigner({ acquire: () => ({ ...ACQUIRED, [key]: `${ACQUIRED[key]}-other` }), compare });
  const { root } = rootOver(host, signer);
  const outcome = await read(root);
  assert.equal(outcome.status, 'failed', key);
  assert.equal(outcome.error.code, SIGNER_BINDING_MISMATCH, key);
  assert.equal(root.fault().code, SIGNER_BINDING_MISMATCH, key);
  assert.equal(signer.bridge.length, 1, key);
  assert.deepEqual(signer.wire, [], `${key}: nothing was physically sent`);
  assert.equal((await read(root)).status, 'failed', `${key}: the run stays ended`);
  assert.equal(signer.bridge.length, 1, `${key}: nothing more was handed to the host`);
}

test('signing canaries: a credential acquired for another tenant, subject, audience or generation is compared and never sent; each canary fails without the comparison', async () => {
  for (const key of COMPARED) {
    await canary(key, true);
    await assert.rejects(canary(key, false), (error) => error instanceof assert.AssertionError && /nothing was physically sent/.test(error.message), `${key}: the canary measures the comparison`);
  }
});

test('a credential that changes between two attempts of one read is compared on EVERY attempt: the retry is refused unsent', async () => {
  const run = async (compare) => {
    const host = createMemoryHost({ credentials: 'host' });
    const signer = comparingSigner({ acquire: (n) => (n === 1 ? ACQUIRED : { ...ACQUIRED, generation: 'generation-2' }), compare, answer: (n) => ({ status: n === 1 ? 503 : 200 }) });
    const outcome = await readWaiting(host, rootOver(host, signer).root);
    return { outcome, signer };
  };
  const { outcome, signer } = await run(true);
  assert.equal(outcome.error.code, SIGNER_BINDING_MISMATCH);
  assert.equal(signer.bridge.length, 2, 'the 503 and its retry were handed over');
  assert.deepEqual(signer.wire.map((sent) => sent.signedFor.generation), ['generation-1'], 'only the first attempt left');
  const control = await run(false);
  assert.equal(control.outcome.error.code, SIGNER_BINDING_MISMATCH, 'without the comparison the engine still discards the answer unread');
  assert.equal(control.signer.wire.length, 2, 'but the retry WAS sent: the canary above fails without the comparison');
});

test('the wire carries exactly the admitted read: the bound issuance, GET, the read headers in order, no Authorization, no body', async () => {
  const host = createMemoryHost({ credentials: 'host' });
  const signer = comparingSigner();
  const outcome = await read(rootOver(host, signer).root);
  assert.equal(outcome.status, 'ok', outcome.error && outcome.error.message);
  assert.equal(signer.wire.length, 1);
  const [sent] = signer.wire;
  assert.equal(sent.url, `${ORIGIN}/api/data/v9.2/appmodules`);
  assert.deepEqual(sent.headers.map(([name]) => name), ['Accept', 'OData-MaxVersion', 'OData-Version']);
  const [image] = signer.bridge;
  assert.deepEqual(Object.keys(image).sort(), ['audience', 'cancel', 'deadlineMs', 'headers', 'issuanceId', 'maxResponseBytes', 'method', 'url']);
  assert.equal(takeBoundRead(image, { issuanceId: 'issuance-0002' }).ok, false, 'a signer bound to another issuance refuses it');
});

// ---- Header multiplicity: a bound read carries each approved header ONCE. ----

// The two hosted sessions: app.read (its default read) and the teardown plan (its form scan, with its one Prefer).
const FORMS = '/api/data/v9.0/systemforms?$select=formid';
const SESSIONS = Object.freeze([
  Object.freeze({ name: 'app.read', rootParts: {}, valid: {}, repeatable: ['Accept'], run: (root, headers) => read(root, 'appmodules', { headers }) }),
  Object.freeze({
    name: 'app.teardown.plan', rootParts: { operation: 'app.teardown.plan' }, valid: { Prefer: 'odata.maxpagesize=100' }, repeatable: ['Accept', 'Prefer'],
    run: (root, headers) => root.run({ ...declare(), operation: 'app.teardown.plan' }, (sessions) => sessions.app.dataverse.get(FORMS, { headers })),
  }),
]);
// The engine's own image with one more pair of a name it already carries, in another letter case.
const repeating = (image, name) => {
  const [, value] = image.headers.find(([given]) => given.toLowerCase() === name.toLowerCase());
  return Object.freeze({ ...image, headers: Object.freeze([...image.headers, Object.freeze([name.toLowerCase(), value])]) });
};

test('header multiplicity: a valid read reaches the wire once; a repeated header is refused at the caller, at the final image check and by the signer, never joined or dropped', async () => {
  for (const session of SESSIONS) {
    const host = createMemoryHost({ credentials: 'host' });
    const signer = comparingSigner();
    const { root } = rootOver(host, signer, {}, undefined, session.rootParts);
    const valid = await session.run(root, { ...session.valid });
    assert.equal(valid.status, 'ok', `${session.name}: ${valid.error && valid.error.message}`);
    assert.equal(signer.wire.length, 1, `${session.name}: one physical read`);
    for (const [name, value] of Object.entries(session.valid)) assert.equal(signer.wire[0].headers.filter(([given]) => given.toLowerCase() === name.toLowerCase()).length, 1, `${session.name}: ${name} once`);

    // At the caller: an array value, or two letter-case variants, of each approved header.
    for (const name of session.repeatable) {
      const value = name === 'Prefer' ? 'odata.maxpagesize=100' : 'application/json';
      for (const [form, headers] of [['an array value', { ...session.valid, [name]: [value, value] }], ['two letter cases', { ...session.valid, [name]: value, [name.toLowerCase()]: value }]]) {
        const callerHost = createMemoryHost({ credentials: 'host' });
        const caller = comparingSigner();
        const refused = await session.run(rootOver(callerHost, caller, {}, undefined, session.rootParts).root, headers);
        assert.equal(refused.status === 'ok' ? 'ok' : refused.error.code, 'READ_ONLY_SESSION_WRITE_REFUSED', `${session.name}, ${name} as ${form}`);
        assert.equal(caller.bridge.length, 0, `${session.name}, ${name} as ${form}: nothing handed to the host`);
      }
    }

    // At the final image check: the engine's own image, with the name repeated, judged by the session's own admitImage.
    for (const name of session.repeatable) {
      const imageHost = createMemoryHost({ credentials: 'host' });
      const imageSigner = comparingSigner();
      const verdicts = [];
      const repeatingAtAdmission = (made) => Object.freeze({
        ...made,
        openSession: (options, settings, gate) => made.openSession(options, {
          ...settings,
          admitImage: (scope, image) => {
            try {
              const admitted = settings.admitImage(scope, repeating(image, name));
              verdicts.push('admitted');
              return admitted;
            } catch (error) { verdicts.push(`${error.code}: ${error.message}`); throw error; }
          },
        }, gate),
      });
      const outcome = await session.run(rootOver(imageHost, imageSigner, {}, repeatingAtAdmission, session.rootParts).root, { ...session.valid });
      assert.equal(verdicts.length, 1, `${session.name}, ${name}: the image was judged`);
      assert.match(verdicts[0], new RegExp(`^${SIGNER_BINDING_MISMATCH}: .*repeats a name a bound read sends once`), `${session.name}, a repeated ${name}: the final image check refuses it`);
      assert.equal(outcome.error.code, SIGNER_BINDING_MISMATCH, `${session.name}, ${name}`);
      assert.deepEqual([imageSigner.bridge.length, imageSigner.wire.length], [0, 0], `${session.name}, ${name}: nothing handed over or sent`);
    }

    // At the comparing signer: the same repeated image handed straight to it.
    for (const name of session.repeatable) {
      const answer = await signer.port.send(repeating(signer.bridge[0], name));
      assert.deepEqual(answer, { kind: 'not-sent', cause: 'binding-mismatch' }, `${session.name}, a repeated ${name}: the signer refuses it`);
      assert.equal(signer.wire.length, 1, `${session.name}, a repeated ${name}: zero physical sends`);
    }
  }
});

// ---- Producer and signer in different realms. ----

test('producer and signer realms: the engine\'s image is one identical physical read for a signer in its own realm and in a bare V8 realm; a class instance, inherited fields or an accessor stay refused there too', async () => {
  const host = createMemoryHost({ credentials: 'host' });
  const producer = comparingSigner();
  assert.equal((await read(rootOver(host, producer).root)).status, 'ok');
  const [image] = producer.bridge;
  // The signer's taker in a separate bare V8 context: its own Object.prototype, its own Array.prototype.
  const foreign = loadBare({ http: 'ports/http.js' }).exports.http.takeBoundRead;
  assert.notEqual(foreign, takeBoundRead);
  const sent = [];
  for (const [realm, take] of [['its own realm', takeBoundRead], ['a bare V8 realm', foreign]]) {
    const signer = comparingSigner({ take });
    const answer = await signer.port.send(image);
    assert.equal(answer.kind, 'reply', `${realm}: the engine's image is signed and sent`);
    assert.equal(signer.wire.length, 1, `${realm}: one physical read`);
    sent.push(JSON.stringify(signer.wire));

    // Refused in either realm: nothing sent, no getter run.
    let getters = 0;
    const own = { ...image };
    const accessor = Object.freeze(Object.defineProperty({ ...image }, 'url', { enumerable: true, get: () => { getters += 1; return image.url; } }));
    const accessorCancel = Object.freeze({ ...image, cancel: Object.freeze(Object.defineProperty({ ...image.cancel }, 'isCancelled', { enumerable: true, get: () => { getters += 1; return image.cancel.isCancelled; } })) });
    const nullPrototype = Object.freeze(Object.assign(Object.create(null), own));
    for (const [form, value] of [
      ['a class instance', Object.freeze(Object.assign(new (class Image {})(), own))],
      ['required fields inherited from a plain record', Object.freeze(Object.create(nullPrototype))],
      ['required fields inherited from an object literal', Object.freeze(Object.create(Object.freeze(own)))],
      ['an accessor url', accessor],
      ['an accessor in its cancel record', accessorCancel],
    ]) {
      const refused = await signer.port.send(value);
      assert.deepEqual(refused, { kind: 'not-sent', cause: 'binding-mismatch' }, `${realm}, ${form}: refused`);
      assert.equal(signer.wire.length, 1, `${realm}, ${form}: nothing sent`);
    }
    assert.equal(getters, 0, `${realm}: no getter ran`);
  }
  assert.equal(sent[1], sent[0], 'the same physical read in each realm');
});

// ---- The incoming boundary: a cleaning host double. ----

// A host credential, made here at run time so no credential-shaped literal is in the repository, laid out as a signed token is:
// two base64url segments of placeholder JSON and a base64url signature of binary placeholder bytes. The two base64 spellings encode
// ONE input - the credential's DECODED bytes, its three segments decoded and joined - in standard and in URL-safe base64. (The base64
// of the token's TEXT would not do: its characters are all URL-safe, so its two encodings would differ only in padding.)
const b64url = (text) => Buffer.from(text, 'utf8').toString('base64url');
const SIGNATURE = Buffer.from(Array.from({ length: 32 }, (_, index) => (index * 37 + 251) % 256));
const HOST_CREDENTIAL = [b64url('{"alg":"none","typ":"placeholder"}'), b64url('{"sub":"placeholder-subject","aud":"placeholder"}'), SIGNATURE.toString('base64url')].join('.');
const SEGMENTS = HOST_CREDENTIAL.split('.');
const DECODED = Buffer.concat(SEGMENTS.map((segment) => Buffer.from(segment, 'base64url')));
const SPELLINGS = Object.freeze({
  raw: HOST_CREDENTIAL,
  ...Object.fromEntries(SEGMENTS.map((segment, index) => [`segment ${index + 1}`, segment])),
  base64: DECODED.toString('base64'),
  base64url: DECODED.toString('base64url'),
  percent: encodeURIComponent(HOST_CREDENTIAL).replace(/\./g, '%2E'),
  bearer: `Bearer ${HOST_CREDENTIAL}`,
});
assert.ok(SEGMENTS.every((segment) => segment.length >= 24), 'every segment is at least 24 characters');
// The two encodings of the one input differ (the standard one has '+' or '/', the URL-safe one '-' or '_'), and neither is found
// inside, or holds, any other spelling: each base64 cell below is found only by its own spelling.
assert.ok(/[+/]/.test(SPELLINGS.base64) && /[-_]/.test(SPELLINGS.base64url), 'the standard and URL-safe base64 of the one input differ');
for (const own of ['base64', 'base64url']) {
  for (const [other, spelling] of Object.entries(SPELLINGS)) {
    if (other === own) continue;
    assert.ok(!spelling.toLowerCase().includes(SPELLINGS[own].replace(/=+$/, '').toLowerCase()) && !SPELLINGS[own].toLowerCase().includes(spelling.toLowerCase()), `${own} and ${other} are apart`);
  }
}
const CLEANED = 'removed-by-host';
const cleanText = (text) => Object.values(SPELLINGS).sort((a, b) => b.length - a.length).reduce((out, spelling) => out.split(spelling).join(CLEANED), text);
// THE HOST'S CLEANING of an outcome or an exception before it crosses into JavaScript, field by field. `skip` names ONE field the
// cleaning passes through as it came (the switch-off): 'header names', 'header values', 'body', 'message' or 'code'.
function clean(value, skip = null) {
  const cleaned = (field, text) => (skip === field ? text : cleanText(text));
  if (value instanceof Error) {
    const error = new Error(cleaned('message', value.message));
    if (Object.hasOwn(value, 'code')) error.code = cleaned('code', String(value.code));
    return error;
  }
  const out = { ...value };
  if (value.headers) out.headers = Object.fromEntries(Object.entries(value.headers).map(([name, values]) => [cleaned('header names', name).toLowerCase(), values.map((text) => cleaned('header values', text))]));
  if (value.body instanceof Uint8Array) out.body = bytes(cleaned('body', Buffer.from(value.body).toString('utf8')));
  return out;
}
// The channels a host credential can arrive in, each planting ONE spelling upstream of the cleaning; `field` is the cleaning step
// that must remove it, `at` where the recorder must find it when that step is off, `ends` how a cleaned read ends.
const CHANNELS = Object.freeze([
  { name: 'a header name', field: 'header names', at: /^outcome\.headers#key$/, ends: 'ok', make: (s, attestation) => ({ kind: 'reply', status: 200, attestation, body: bytes('{"value":[]}'), headers: { 'content-type': ['application/json'], [`x-${s}`]: ['1'] } }) },
  { name: 'a header value', field: 'header values', at: /^outcome\.headers\.x-trace\.0$/, ends: 'ok', make: (s, attestation) => ({ kind: 'reply', status: 200, attestation, body: bytes('{"value":[]}'), headers: { 'content-type': ['application/json'], 'x-trace': [`trace ${s}`] } }) },
  { name: 'success body bytes', field: 'body', at: /^outcome\.body$/, ends: 'ok', make: (s, attestation) => ({ kind: 'reply', status: 200, attestation, headers: { 'content-type': ['application/json'] }, body: bytes(JSON.stringify({ value: [{ name: s }] })) }) },
  { name: 'failure body bytes', field: 'body', at: /^outcome\.body$/, ends: 'SESSION_READ_FAILED', make: (s, attestation) => ({ kind: 'reply', status: 400, attestation, headers: { 'content-type': ['application/json'] }, body: bytes(JSON.stringify({ error: { code: '0x80040220', message: s } })) }) },
  { name: 'an exception message', field: 'message', at: /^error\.(message|stack)$/, ends: SIGNER_BINDING_MISMATCH, make: (s) => Object.assign(new Error(`bridge failed: ${s}`), { code: 'EBRIDGE' }) },
  { name: 'an exception code', field: 'code', at: /^error\.code$/, ends: SIGNER_BINDING_MISMATCH, make: (s) => Object.assign(new Error('bridge failed'), { code: s }) },
]);

// THE CROSSING RECORDER: every key and value of what is handed to JavaScript - the resolved outcome or the rejected exception
// itself, BEFORE any engine redaction - walked by own keys and descriptors: nested records, lists, non-enumerable error fields
// (message, stack, code), body bytes as UTF-8 and Latin-1. It knows nothing of the cleaning. It runs INSIDE the bridge's send, at the
// handoff, before the promise is resolved or rejected, and keeps an immutable copy (strings), so what it saw is what crossed - not
// what the value became after the engine or anyone else held it. An accessor is read through (the test's instrument, not the engine).
function walk(value, path, into, seen = new Set()) {
  if (typeof value === 'string') { into.push([path, value]); return into; }
  if (ArrayBuffer.isView(value)) { const view = Buffer.from(value.buffer, value.byteOffset, value.byteLength); into.push([path, view.toString('utf8')], [path, view.toString('latin1')]); return into; }
  if (value === null || (typeof value !== 'object' && typeof value !== 'function')) { into.push([path, String(value)]); return into; }
  if (seen.has(value)) return into;
  seen.add(value);
  for (const key of Reflect.ownKeys(value)) {
    const name = typeof key === 'symbol' ? key.toString() : key;
    into.push([`${path}#key`, name]);
    const descriptor = Reflect.getOwnPropertyDescriptor(value, key);
    walk('value' in descriptor ? descriptor.value : Reflect.get(value, key), `${path}.${name}`, into, seen);
  }
  return into;
}
// Where each spelling is found, as 'path: spelling'; matched without regard to letter case, so a lowered header name still counts.
const findings = (entries) => entries.flatMap(([path, text]) => Object.entries(SPELLINGS).filter(([, spelling]) => text.toLowerCase().includes(spelling.toLowerCase())).map(([label]) => `${path}: ${label}`));

async function boundary(make, skip) {
  const captures = [];
  const events = [];
  const host = createMemoryHost({ credentials: 'host' });
  const attestation = { issuanceId: ISSUANCE.issuanceId, ...ACQUIRED };
  const port = {
    credentials: 'host', audiences: ['dataverse'], idleTimeout: false, issuance: { ...ISSUANCE },
    send() {
      const handed = clean(make(attestation), skip);
      captures.push(Object.freeze(walk(handed, handed instanceof Error ? 'error' : 'outcome', []).map((entry) => Object.freeze([...entry]))));
      events.push('captured at the handoff');
      return handed instanceof Error ? Promise.reject(handed) : Promise.resolve(handed);
    },
  };
  // A hosted run is handed no reading of a socket (native-views.js openNative), so no host words for a failure: what crosses is the
  // outcome or the exception itself, and the recorder captures exactly that.
  const { root } = rootOver(host, { port });
  const outcome = await read(root);
  events.push('the root read completed');
  // What the engine hands on - its whole answer or refusal - still before the output rule.
  const out = findings(walk(outcome, 'out', []));
  return { crossed: findings(captures.flat()), out, outcome, sends: captures.length, events };
}

test('the incoming boundary: a credential planted upstream of a cleaning host, in any spelling and channel, is in no value that crosses into JavaScript; each cleaning step switched off is found', async () => {
  const control = await boundary(CHANNELS[2].make.bind(null, 'placeholder-name'), null);
  assert.equal(control.outcome.status, 'ok', 'the valid success control succeeds');
  for (const channel of CHANNELS) {
    for (const [spelling, value] of Object.entries(SPELLINGS)) {
      const tag = `${channel.name}, ${spelling}`;
      const make = (attestation) => channel.make(value, attestation);
      const cleaned = await boundary(make, null);
      assert.equal(cleaned.sends, 1, tag);
      assert.deepEqual(cleaned.events, ['captured at the handoff', 'the root read completed'], `${tag}: the capture precedes the root read's completion`);
      assert.equal(cleaned.outcome.status === 'ok' ? 'ok' : cleaned.outcome.error.code, channel.ends, tag);
      assert.deepEqual(cleaned.crossed, [], `${tag}: nothing crossed`);
      assert.deepEqual(cleaned.out, [], `${tag}: nothing handed on`);
      // The switch-off: that ONE cleaning step passes the field through; the recorder names the field and the spelling.
      const leaked = await boundary(make, channel.field);
      assert.deepEqual(leaked.events, ['captured at the handoff', 'the root read completed'], `${tag}, uncleaned: the capture precedes the root read's completion`);
      assert.ok(leaked.crossed.some((entry) => channel.at.test(entry.slice(0, entry.lastIndexOf(': '))) && entry.endsWith(`: ${spelling}`)), `${tag}: with "${channel.field}" cleaning off the recorder finds it there (${leaked.crossed.join('; ')})`);
    }
  }
});

test('a bridge exception carries no outcome to attest: it ends the run SIGNER_BINDING_MISMATCH and its words are never read', async () => {
  const host = createMemoryHost({ credentials: 'host' });
  let read_ = 0;
  const error = new Error('bridge failed');
  Object.defineProperty(error, 'message', { get: () => { read_ += 1; return 'bridge failed'; } });
  let sends = 0;
  const port = { credentials: 'host', audiences: ['dataverse'], idleTimeout: false, issuance: { ...ISSUANCE }, send() { sends += 1; return Promise.reject(error); } };
  const { root } = rootOver(host, { port });
  const outcome = await read(root);
  assert.equal(outcome.error.code, SIGNER_BINDING_MISMATCH, outcome.error.message);
  assert.match(outcome.error.message, /its send failed with no outcome to attest/);
  assert.equal(read_, 0, 'the exception\'s words were never read');
  assert.equal(root.fault().code, SIGNER_BINDING_MISMATCH);
  assert.equal((await read(root)).status, 'failed');
  assert.equal(sends, 1, 'nothing more was handed to the host');
});

test('ANY 401 is terminal before its body or a retry is considered, with safe re-sends on and off: one physical send, latched, nothing more dispatched', async () => {
  const attestation = { issuanceId: ISSUANCE.issuanceId, ...ACQUIRED };
  const outcomes = [
    ['a complete 401', () => reply(401, { body: bytes('{"error":{"message":"denied"}}') })],
    ['a 401 whose body broke off', () => ({ kind: 'no-answer', cause: 'reset', phase: 'during-body', status: 401, attestation })],
  ];
  for (const resendSafeReads of [false, true]) {
    for (const [label, first] of outcomes) {
      const host = createMemoryHost({ credentials: 'host' });
      const answers = [first(), reply(200)];
      const wire = [];
      const port = { credentials: 'host', audiences: ['dataverse'], idleTimeout: false, issuance: { ...ISSUANCE }, send(image) { wire.push(image); return Promise.resolve(answers.shift() || reply(200)); } };
      const settingsSeen = [];
      const forced = (made) => Object.freeze({ ...made, openSession: (options, settings, gate) => { settingsSeen.push(resendSafeReads); return made.openSession(options, { ...settings, resendSafeReads }, gate); } });
      const { root } = rootOver(host, { port }, {}, forced);
      const outcome = await readWaiting(host, root);
      const tag = `${label}, safe re-sends ${resendSafeReads ? 'on' : 'off'}`;
      assert.ok(settingsSeen.length > 0, `${tag}: the setting was applied (control)`);
      assert.equal(outcome.status, 'failed', tag);
      assert.equal(outcome.error.code, REAUTH_REQUIRED, `${tag}: ${outcome.error.message}`);
      assert.equal(wire.length, 1, `${tag}: one physical send`);
      assert.equal(root.fault().code, REAUTH_REQUIRED, tag);
      assert.equal((await read(root)).status, 'failed', `${tag}: latched`);
      assert.equal(wire.length, 1, `${tag}: nothing more dispatched`);
    }
  }
});

test('an image changed after its session admitted it is SIGNER_BINDING_MISMATCH and ends the run; a caller\'s refused path stays the caller\'s', async () => {
  const host = createMemoryHost({ credentials: 'host' });
  const signer = comparingSigner();
  // Only the FIRST image is changed: the second read's image is the one its session admitted, so only an ended run refuses it.
  let images = 0;
  const changing = (made) => Object.freeze({
    ...made,
    openSession: (options, settings, gate) => made.openSession(options, {
      ...settings,
      admitImage: (scope, image) => settings.admitImage(scope, (images += 1) === 1 ? Object.freeze({ ...image, url: `${ORIGIN}/api/data/v9.2/systemusers` }) : image),
    }, gate),
  });
  const { root } = rootOver(host, signer, {}, changing);
  const outcome = await read(root);
  assert.equal(outcome.error.code, SIGNER_BINDING_MISMATCH, outcome.error.message);
  assert.match(outcome.error.message, /not the one its session admitted/);
  assert.deepEqual(signer.bridge, [], 'nothing reached the host');
  const after = await read(root);
  assert.equal(after.status, 'failed', 'the run is ended: an unchanged read is refused too');
  assert.deepEqual(signer.bridge, [], 'and nothing more reaches the host');
  assert.deepEqual(signer.wire, []);
  const callerHost = createMemoryHost({ credentials: 'host' });
  const caller = comparingSigner();
  const refused = await read(rootOver(callerHost, caller).root, 'systemusers');
  assert.equal(refused.error.code, 'READ_ONLY_SESSION_WRITE_REFUSED');
  assert.doesNotMatch(refused.error.message, /only the engine signs/);
  assert.deepEqual(caller.bridge, []);
});
