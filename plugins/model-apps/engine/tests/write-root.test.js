'use strict'; // @test area=gates layer=root kind=behaviour
// The write root's connections (engine/gates/write-root.js, engine/gates/roles.js): one run transport and one gate run per
// operation, a connection per client role made with that role's audience, methods and send-once rule over the operation's own
// workflow effect store — never the no-effect store a read session is screened against — and the end order that drains every
// send before the storage is retired.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createMemoryHost } = require('./helpers/memory-host.js');
const { createWriteRoot, WRITE_ROOT_CODES: C } = require('../gates/write-root.js');
const { compatTarget, COMMAND_READS, ROW_VERSION, EXPORT_ACTION } = require('../gates/roles.js');
const D = require('../../scripts/tests/helpers/gate-pairs-dispatch.js');
const S = require('../../scripts/tests/helpers/request-scope-scenarios.js');
const { createPublicationBarrier } = require('../../scripts/lib/publication-barrier.js');
const { canonicalJson } = require('../contract/canonical.js');
const { sha256Hex } = require('../support/sha256.js');
const { HTTP_SEND_HISTORY } = require('../transport/http-client.js');
const { offerBinding } = require('./helpers/offer-binding.js');

const ORIGIN = 'https://contoso.crm.dynamics.com';
const TOKEN = 'write-root-token-0123456789abcdef';
const WORKFLOW = '22222222-2222-4222-8222-222222222222';
const COMMAND = '/api/data/v9.2/appactions(33333333-3333-4333-8333-333333333333)';
const EXPORT = '/api/data/v9.2/solutions/Microsoft.Dynamics.CRM.ExportTranslation';
const ROW = '/api/data/v9.2/accounts(11111111-1111-4111-8111-111111111111)';
const refusal = (code, message) => Object.assign(new Error(message), { code });
const settle = (p) => p.then((res) => res.status, (e) => e.code || `${e.name}: ${e.message}`);
const storeOf = (workflowEffects = []) => ({ snapshot: () => ({ envelope: { workflowEffects, attempts: [] } }) });

// The host's http port with the adapter's evidence beside it: each port call is recorded as accepted (the send returned) and
// flushed, as the Node adapter's evidenced port records a request whose last byte it handed to the OS. `gate`, when given, holds the memory host's reply until
// it settles: a send that left and is still in flight at the port. `shape`, when given, is what the port answers in place of
// the memory host's promise (it is handed that promise).
function evidenced(http, gate = null, shape = null) {
  const attempts = [];
  const binding = offerBinding();
  const port = {
    ...http,
    send: (call) => {
      const offer = binding.offerOf(call);
      const sent = http.send(call);
      const p = gate ? sent.then((res) => gate(call).then(() => res)) : sent;
      attempts.push(Object.freeze({ method: call.method, offer, accepted: true, delivery: 'flushed' }));
      return shape ? shape(p) : p;
    },
  };
  return { port, evidence: { covers: (h) => h === port, attempts: () => attempts.slice(), offers: binding.offers } };
}

// `sources` replaces the credential sources whole; `compat` is the Power Apps source beside the default Dataverse one.
// `wrap`, when given, makes the host's http port from the evidenced one (a class instance, say), and `url` replaces the url port.
function world({ effects = storeOf(), compat = null, sources = null, storage = null, barrier = null, evidence: withEvidence = true, admitSend, gate = null, shape = null, wrap = null, url = null, makeError = refusal } = {}) {
  const host = createMemoryHost({ credentials: 'engine' });
  const inner = evidenced(host.ports.http, gate, shape);
  const port = wrap ? wrap(inner.port) : inner.port;
  const evidence = wrap ? { covers: (h) => h === port, attempts: inner.evidence.attempts, offers: inner.evidence.offers } : inner.evidence;
  const transport = {
    http: port, clock: host.ports.clock, entropy: host.ports.entropy, url: url || host.ports.url, cancel: host.ports.cancel,
    dataverseOrigin: (text) => (text.replace(/\/+$/, '') === ORIGIN ? ORIGIN : null),
    target: ORIGIN, makeError, deadlineMs: host.time.now() + 600_000, maxResponseBytes: 1024 * 1024,
  };
  const made = sources || { dataverse: { audience: 'dataverse', getToken: () => TOKEN }, ...(compat ? { powerapps: { audience: 'powerapps', ...compat } } : {}) };
  const root = createWriteRoot({ transport, evidence: withEvidence ? evidence : undefined, effects, dispatch: D.D_KIT, sources: made, storage, barrier, ...(admitSend ? { admitSend } : {}) });
  return { host, root, evidence };
}

test('a write connection is screened against the operation\'s own workflow effect store: a workflow whose earlier change is unconfirmed is not written', async () => {
  const w = world({ effects: storeOf([{ token: 't1', state: 'unconfirmed', rowId: WORKFLOW }]) });
  w.root.connect('dataverse');
  const v = w.root.views();
  const status = await v.dataverse.patch(`${ORIGIN}/api/data/v9.2/workflows(${WORKFLOW})`, { statecode: 1 }).then((r) => r.status, (e) => e.message);
  assert.match(String(status), /may have been sent and is not yet confirmed/);
  assert.equal(w.evidence.attempts().length, 0);
  assert.equal((await w.root.end()).status, 'ok');
  w.host.assertDone();
});

// A send the role does not hold to once would be retried after a backoff the memory clock never ends: the timeout makes that
// a failure rather than a hang.
test('command-state: its PATCH is sent once — a 503 is not sent again — and a POST is refused before any ticket is spent', { timeout: 10_000 }, async () => {
  const w = world();
  w.host.http.expect({ method: 'PATCH', path: COMMAND, anyBody: true, reply: { status: 503 } });
  w.root.connect('command-state');
  const v = w.root.views();
  assert.equal(await settle(v['command-state'].patch(`${ORIGIN}${COMMAND}`, { hidden: true }, { headers: { 'If-Match': 'W/"1"' } })), 503);
  assert.equal(await settle(v['command-state'].post(`${ORIGIN}${COMMAND}`, {})), C.METHOD_REFUSED);
  assert.deepEqual(w.evidence.attempts().map((a) => a.method), ['PATCH']);
  assert.equal((await w.root.end()).status, 'ok');
  w.host.assertDone();
});

// The 503's failure body is an object, so the client marks it with the call's send history (http-client.js HTTP_SEND_HISTORY):
// the history and the port agree that the call left once — one hand-off of one admission, never a re-send of it.
test('command-state: a PATCH answered 503 with a failure body is one send — its send history counts one, and the port saw one attempt', { timeout: 10_000 }, async () => {
  const w = world();
  w.host.http.expect({ method: 'PATCH', path: COMMAND, anyBody: true, reply: { status: 503, body: { error: { code: '0x80040216', message: 'Service unavailable' } } } });
  w.root.connect('command-state');
  const res = await w.root.views()['command-state'].patch(`${ORIGIN}${COMMAND}`, { hidden: true }, { headers: { 'If-Match': 'W/"1"' } });
  assert.equal(res.status, 503);
  assert.deepEqual({ ...res.body[HTTP_SEND_HISTORY] }, { sends: 1, earlierAmbiguous: false });
  assert.equal(w.evidence.attempts().length, 1);
  assert.equal((await w.root.end()).status, 'ok');
  w.host.assertDone();
});

test('translation-export: the export POST is sent once — a 503 is not sent again — and a DELETE is refused', { timeout: 10_000 }, async () => {
  const w = world();
  w.host.http.expect({ method: 'POST', path: EXPORT, anyBody: true, reply: { status: 503 } });
  w.root.connect('translation-export');
  const v = w.root.views();
  assert.equal(await settle(v['translation-export'].post(`${ORIGIN}${EXPORT}`, { SolutionName: 'x' })), 503);
  assert.equal(await settle(v['translation-export'].delete(`${ORIGIN}${ROW}`)), C.METHOD_REFUSED);
  assert.equal(w.evidence.attempts().length, 1);
  await w.root.end();
  w.host.assertDone();
});

test('compat: its own Power Apps client, GET only, on the service hosts only — refused before the host client is called', async () => {
  const calls = [];
  const w = world({ compat: { get: async (url) => { calls.push(url); return { status: 200, body: {} }; } } });
  const compat = w.root.connect('compat');
  assert.equal(await settle(compat.get('https://westus.api.powerapps.com/providers/Microsoft.PowerApps/connections')), 200);
  assert.equal(await settle(compat.get('https://api.bap.microsoft.com/providers/Microsoft.BusinessAppPlatform/environments/00000000-0000-0000-0000-000000000000')), 200);
  for (const url of [`${ORIGIN}/api/data/v9.2/accounts`, 'http://api.powerapps.com/x', 'https://api.powerapps.com:8443/x', 'https://u:~@api.powerapps.com/x', 'https://api.powerapps.com.contoso.com/x', 'not a url',
    'https://api.powerapps.com/providers/Microsoft.PowerApps/apps', 'https://api.powerapps.com/providers/Microsoft.BusinessAppPlatform/environments/x', 'https://api.bap.microsoft.com/providers/Microsoft.PowerApps/connections']) {
    assert.equal(await settle(compat.get(url)), C.TARGET_REFUSED, url);
  }
  assert.equal(await settle(compat.post('https://api.powerapps.com/x', {})), C.METHOD_REFUSED);
  assert.equal(calls.length, 2);
  assert.equal(w.evidence.attempts().length, 0);
  await w.root.end();
  assert.equal(await settle(compat.get('https://api.powerapps.com/x')), C.CLOSED);
  assert.equal(calls.length, 2);
});

test('the role table\'s compat hosts are the ones the Power Apps service client allows', () => {
  const { isAllowedHost } = require('../../scripts/lib/power-apps-service-client.js');
  for (const host of ['api.bap.microsoft.com', 'test.api.bap.microsoft.com', 'api.powerapps.com', 'westus.api.powerapps.com', 'api.powerapps.com.contoso.com', 'contoso.crm.dynamics.com', 'xapi.powerapps.com']) {
    const facts = { protocol: 'https:', port: '', username: '', password: '', hostname: host };
    assert.equal(compatTarget(facts), isAllowedHost(host), host);
  }
});

test('refused: an unknown role, a second connection of a role, compat with no host client, a host adapter that does not report, no effect store', () => {
  const w = world();
  assert.throws(() => w.root.connect('toString'), { code: C.ROLE_UNKNOWN });
  assert.throws(() => w.root.connect('admin'), { code: C.ROLE_UNKNOWN });
  w.root.connect('dataverse');
  assert.throws(() => w.root.connect('dataverse'), { code: C.ROLE_TAKEN });
  assert.throws(() => w.root.connect('compat'), { code: C.AUDIENCE_UNSERVED });
  assert.throws(() => world({ evidence: false }), { code: C.EVIDENCE_UNREPORTED });
  assert.throws(() => world({ effects: null }), { code: C.STORE_REQUIRED });
});

// The transport parts of a root over `port`, a host port the test made itself.
const transportOver = (host, port) => ({
  http: port, clock: host.ports.clock, entropy: host.ports.entropy, url: host.ports.url, cancel: host.ports.cancel,
  dataverseOrigin: (text) => (text.replace(/\/+$/, '') === ORIGIN ? ORIGIN : null),
  target: ORIGIN, makeError: refusal, deadlineMs: host.time.now() + 600_000, maxResponseBytes: 1024 * 1024,
});
const rootOn = (host, port, evidence, effects = storeOf()) => createWriteRoot({ transport: transportOver(host, port), evidence, effects, dispatch: D.D_KIT, sources: { dataverse: { audience: 'dataverse', getToken: () => TOKEN } } });

// The evidence takes the root's reader in one call, the root's last fallible step: a trusted host adapter acknowledges the
// registration by answering with that very reader (engine/gates/write-root.js). The root checks the acknowledgement, not the
// storage: no binder, a binder whose lookup or call throws, or one that answers anything else — it did not acknowledge the
// reader, whatever it would do at a second call — is refused, so no write is sent through it. The root asks once: it never
// probes with a second reader.
test('a write root binds the evidence\'s reader in one call, last: no binder, a throwing lookup or call, or a binder that does not acknowledge the reader by answering with it is refused; a second root over one evidence is refused; nothing is sent', () => {
  const host = createMemoryHost({ credentials: 'engine' });
  let sends = 0;
  const port = { ...host.ports.http, send: (call) => { sends += 1; return host.ports.http.send(call); } };
  const report = { covers: (h) => h === port, attempts: () => [] };
  let calls = 0;
  // Returns normally without answering with the reader (no acknowledgement), and throws at any later call: a double-call probe took this one for bound.
  const notKept = { ...report, offers: () => { calls += 1; if (calls > 1) throw new TypeError('bound once'); } };
  const lookupThrows = Object.defineProperty({ ...report }, 'offers', { enumerable: true, get() { throw new Error('no binder here'); } });
  for (const evidence of [
    report,
    { ...report, offers: 'not a function' },
    { ...report, offers: () => { throw new Error('no reader is taken'); } },
    { ...report, offers: () => {} },
    { ...report, offers: () => () => null },
    notKept,
    lookupThrows,
  ]) assert.throws(() => rootOn(host, port, evidence), { code: C.EVIDENCE_UNREPORTED });
  assert.equal(calls, 1, 'the binder is called once');
  // A root refused for another of its parts leaves the evidence unbound: a root made over it after is bound.
  const binding = offerBinding();
  const shared = { ...report, offers: binding.offers };
  assert.throws(() => rootOn(host, port, shared, null), { code: C.STORE_REQUIRED });
  rootOn(host, port, shared);
  assert.throws(() => rootOn(host, port, shared), { code: C.EVIDENCE_UNREPORTED });
  assert.equal(sends, 0);
});
// The adapter's side of the reader, driven at the port by the test: the root answers a send's identity only for the very call
// being sent, once, while that call's send is entered — never for another call, a second read, a reader kept past the send, or
// a call whose send threw before anything read it.
test('the root\'s reader names a send only for the call being sent, once: another call, a second read, a kept reader and a send that threw are answered none', async () => {
  const host = createMemoryHost({ credentials: 'engine' });
  let take = null;
  const reads = [];
  const kept = [];
  let throwing = true;
  const port = {
    ...host.ports.http,
    send: (call) => {
      kept.push(call);
      // Before anything reads the frame: a host send that throws must leave no frame behind for any call.
      if (throwing) { throwing = false; throw new Error('the host threw before reading its call'); }
      reads.push([take({ ...call }), take(call), take(call)]);
      return host.ports.http.send(call);
    },
  };
  const root = rootOn(host, port, { covers: (h) => h === port, attempts: () => [], offers: (fn) => { if (take !== null) throw new TypeError('bound once'); take = fn; return fn; } });
  host.http.expect({ method: 'PATCH', path: ROW, anyBody: true, reply: { status: 204 } });
  host.http.expect({ method: 'PATCH', path: ROW, anyBody: true, reply: { status: 204 } });
  root.connect('dataverse');
  const v = root.views();
  assert.notEqual(await settle(v.dataverse.patch(`${ORIGIN}${ROW}`, { name: 'x' })), 204);
  assert.equal(take(kept[0]), null, 'a send that threw leaves no frame');
  assert.equal(await settle(v.dataverse.patch(`${ORIGIN}${ROW}`, { name: 'x' })), 204);
  assert.equal(await settle(v.dataverse.patch(`${ORIGIN}${ROW}`, { name: 'x' })), 204);
  assert.equal(reads.length, 2);
  for (const [other, own, again] of reads) assert.deepEqual([other, typeof own, own === null, again], [null, 'object', false, null]);
  assert.notEqual(reads[0][1], reads[1][1], 'two calls are two sends');
  for (const call of kept) assert.equal(take(call), null, 'a reader kept past the send answers none');
  assert.equal((await root.end()).status, 'ok');
  host.assertDone();
});

// A host send that reads its call's identity late: before it does, it starts a gated send B, which reaches the port inside A's
// host send (nothing between a client's call and its port awaits). The frame of A, unread, is the root's frame before B's: while
// B is in its send A reads none and B its own, and once B's send returned A's frame is back, A reads its own — once. Every read
// after a send, and a read a microtask after a send the host rejected, is none.
test('an unread frame outlives a send nested in its host send: during it the outer call reads none and the nested its own, after it the outer its own once; late reads and a rejected send\'s delayed read are none', async () => {
  const host = createMemoryHost({ credentials: 'engine' });
  let take = null;
  let v = null;
  let outer = null;
  let nested = null;
  let rejecting = false;
  const order = [];
  const during = [];
  const after = [];
  const late = [];
  const port = {
    ...host.ports.http,
    send: (call) => {
      if (rejecting) {
        queueMicrotask(() => { late.push(take(call)); });
        return Promise.reject(new Error('the host refused it'));
      }
      if (outer === null) {
        outer = call;
        nested = settle(v.dataverse.patch(`${ORIGIN}${ROW}`, { name: 'nested' }));
        order.push('after');
        after.push(take(outer), take(outer));
      } else {
        order.push('nested');
        during.push(call, take(outer), take(call));
      }
      return host.ports.http.send(call);
    },
  };
  const root = rootOn(host, port, { covers: (h) => h === port, attempts: () => [], offers: (fn) => { take = fn; return fn; } });
  host.http.expect({ method: 'PATCH', path: ROW, anyBody: true, reply: { status: 204 } });
  host.http.expect({ method: 'PATCH', path: ROW, anyBody: true, reply: { status: 204 } });
  root.connect('dataverse');
  v = root.views();
  assert.equal(await settle(v.dataverse.patch(`${ORIGIN}${ROW}`, { name: 'outer' })), 204);
  assert.equal(await nested, 204);
  assert.deepEqual(order, ['nested', 'after'], 'the nested send reached the port inside the outer host send');
  const [inner, outerDuring, innerOwn] = during;
  assert.deepEqual([outerDuring, typeof innerOwn, innerOwn === null], [null, 'object', false]);
  const [outerOwn, outerAgain] = after;
  assert.deepEqual([typeof outerOwn, outerOwn === null, outerAgain], ['object', false, null]);
  assert.notEqual(outerOwn, innerOwn);
  assert.deepEqual([take(outer), take(inner)], [null, null]);
  rejecting = true;
  assert.notEqual(await settle(v.dataverse.patch(`${ORIGIN}${ROW}`, { name: 'rejected' })), 204);
  assert.ok(late.length >= 1 && late.every((o) => o === null), 'a read a microtask after the send is none');
  assert.equal((await root.end()).status, 'ok');
  host.assertDone();
});

// The root's own port (`framed` over the host's send) as the root hands it to the run transport, captured by loading the root
// afresh over a run transport whose `createWriteTransport` keeps the `http` it is given — the module cache is swapped for that
// one load only, so the root under test has no hook of its own.
function rootWithItsPort() {
  const transportPath = require.resolve('../transport/run-transport.js');
  const rootPath = require.resolve('../gates/write-root.js');
  const real = require(transportPath);
  const saved = { transport: require.cache[transportPath], root: require.cache[rootPath] };
  const captured = { port: null };
  const stub = new module.constructor(transportPath, module);
  stub.filename = transportPath;
  stub.loaded = true;
  stub.exports = { ...real, createWriteTransport: (parts) => { captured.port = parts.http; return real.createWriteTransport(parts); } };
  require.cache[transportPath] = stub;
  delete require.cache[rootPath];
  try {
    return { createRoot: require(rootPath).createWriteRoot, captured };
  } finally {
    require.cache[transportPath] = saved.transport;
    require.cache[rootPath] = saved.root;
  }
}

// The slot is emptied as a send enters the root's port (write-root.js `framed`): a call that enters THAT port inside the host's
// send of a gated call A, with no identity of its own, is named none — never A's — and A's own frame is still there after it.
test('the root\'s port empties the slot as a send enters it: an unoffered call re-entering that port inside a gated call\'s host send is named none, and the gated call still reads its own', async () => {
  const { createRoot, captured } = rootWithItsPort();
  const host = createMemoryHost({ credentials: 'engine' });
  let take = null;
  const unoffered = { method: 'GET', url: `${ORIGIN}/api/data/v9.2/x`, headers: {}, body: null, audience: 'dataverse' };
  const reads = [];
  const port = {
    ...host.ports.http,
    send: (call) => {
      if (call === unoffered) {
        reads.push(['unoffered', take(call)]);
        return Promise.resolve({ kind: 'answered', status: 204, headers: {}, body: new Uint8Array(0) });
      }
      captured.port.send(unoffered);
      reads.push(['gated', take(call)]);
      return host.ports.http.send(call);
    },
  };
  const root = createRoot({ transport: transportOver(host, port), evidence: { covers: (h) => h === port, attempts: () => [], offers: (fn) => { take = fn; return fn; } }, effects: storeOf(), dispatch: D.D_KIT, sources: { dataverse: { audience: 'dataverse', getToken: () => TOKEN } } });
  assert.ok(captured.port !== null && captured.port !== port, 'the root\'s own port was captured');
  host.http.expect({ method: 'PATCH', path: ROW, anyBody: true, reply: { status: 204 } });
  root.connect('dataverse');
  assert.equal(await settle(root.views().dataverse.patch(`${ORIGIN}${ROW}`, { name: 'x' })), 204);
  assert.equal(reads.length, 2);
  assert.deepEqual(reads[0], ['unoffered', null]);
  assert.equal(reads[1][0], 'gated');
  assert.ok(reads[1][1] !== null && typeof reads[1][1] === 'object');
  assert.equal((await root.end()).status, 'ok');
  host.assertDone();
});

// Every Dataverse role of the root reaches the port through the gate's decision, never a connection's fence (gate-run.js
// `fence`), whose send would leave unnamed: each attempt of each role names its send, and no two sends share one.
test('every Dataverse role\'s send through the root names its own logical send: none leaves by the fence route unnamed', async () => {
  const w = world();
  w.host.http.expect({ method: 'PATCH', path: ROW, anyBody: true, reply: { status: 204 } });
  w.host.http.expect({ method: 'PATCH', path: COMMAND, anyBody: true, reply: { status: 204 } });
  w.host.http.expect({ method: 'POST', path: EXPORT, anyBody: true, reply: { status: 204 } });
  for (const role of ['dataverse', 'command-state', 'translation-export']) w.root.connect(role);
  const v = w.root.views();
  assert.equal(await settle(v.dataverse.patch(`${ORIGIN}${ROW}`, { name: 'x' })), 204);
  assert.equal(await settle(v['command-state'].patch(`${ORIGIN}${COMMAND}`, { hidden: true }, { headers: { 'If-Match': 'W/"1"' } })), 204);
  assert.equal(await settle(v['translation-export'].post(`${ORIGIN}${EXPORT}`, { SolutionName: 'x' })), 204);
  const offers = w.evidence.attempts().map((a) => a.offer);
  assert.equal(offers.length, 3);
  for (const offer of offers) assert.ok(offer !== null && typeof offer === 'object');
  assert.equal(new Set(offers).size, 3);
  assert.equal((await w.root.end()).status, 'ok');
  w.host.assertDone();
});

test('the root reads the host port\'s send once, as it is made: a send getter is not read again when a write leaves, so no host code runs between the books and the send', async () => {
  const host = createMemoryHost({ credentials: 'engine' });
  const inner = evidenced(host.ports.http);
  const port = { ...inner.port };
  delete port.send;
  let reads = 0;
  let made = null;
  const late = [];
  Object.defineProperty(port, 'send', {
    enumerable: true,
    get() {
      reads += 1;
      // A late read revokes the run: if the root read the method again after the books, the run would be cancelled under
      // a request already counted as left — and the adapter would still receive it.
      if (made) { late.push(reads); made.run.cancel(); }
      return inner.port.send;
    },
  });
  const transport = {
    http: port, clock: host.ports.clock, entropy: host.ports.entropy, url: host.ports.url, cancel: host.ports.cancel,
    dataverseOrigin: (text) => (text.replace(/\/+$/, '') === ORIGIN ? ORIGIN : null),
    target: ORIGIN, makeError: refusal, deadlineMs: host.time.now() + 600_000, maxResponseBytes: 1024 * 1024,
  };
  const root = createWriteRoot({ transport, evidence: { covers: (h) => h === port, attempts: () => inner.evidence.attempts(), offers: inner.evidence.offers }, effects: storeOf(), dispatch: D.D_KIT, sources: { dataverse: { audience: 'dataverse', getToken: () => TOKEN } } });
  assert.equal(reads, 1);
  made = root;
  host.http.expect({ method: 'PATCH', path: ROW, anyBody: true, reply: { status: 204 } });
  root.connect('dataverse');
  assert.equal(await settle(root.views().dataverse.patch(`${ORIGIN}${ROW}`, { name: 'x' })), 204);
  assert.deepEqual([reads, late, inner.evidence.attempts().length], [1, [], 1]);
  assert.equal((await root.end()).status, 'ok');
  host.assertDone();
});

test('the end: spawned work joined first, then the views revoked, the sends drained and the storage retired — nothing leaves after', async () => {
  const order = [];
  const w = world({ storage: { release: () => { order.push('retire'); } } });
  w.host.http.expect({ method: 'PATCH', path: ROW, anyBody: true, reply: { status: 204 } });
  w.root.connect('dataverse');
  const v = w.root.views();
  w.root.spawn((async () => { await null; order.push(`spawned ${await settle(v.dataverse.patch(`${ORIGIN}${ROW}`, { name: 'x' }))}`); })());
  const outcome = await w.root.end();
  assert.equal(outcome.status, 'ok');
  assert.deepEqual(order, ['spawned 204', 'retire']);
  assert.equal(typeof await settle(v.dataverse.patch(`${ORIGIN}${ROW}`, { name: 'y' })), 'string');
  assert.equal(w.evidence.attempts().length, 1);
  w.host.assertDone();
});

test('the end keeps the primary failure and attaches the clean-up failures to it; with no primary, the first clean-up failure is the outcome', async () => {
  const boom = refusal('RELEASE', 'release failed');
  const a = world({ storage: { release: () => { throw boom; } } });
  const primary = new Error('the operation failed');
  const out = await a.root.end(primary);
  assert.equal(out.error, primary);
  assert.deepEqual(primary.cleanup.map((c) => [c.step, c.error.code]), [['retire', 'RELEASE']]);
  const b = world({ storage: { release: () => { throw boom; } } });
  const quiet = await b.root.end();
  assert.equal(quiet.status, 'failed');
  assert.equal(quiet.error, boom);
  assert.equal(await b.root.end(), quiet);
});

// ---- the final leave's last fixes, held again on the root's own composition (the memory host's port, the root's run) ----

const API = '/api/data/v9.2';
const describe = (e) => (e !== null && typeof e === 'object' ? `${e.name}: ${e.message}` : `not an Error: ${String(e)}`);
const windowStore = (over = {}) => ({ noteAttemptDispatch() {}, noteAttemptNotStarted() {}, holdEpoch: (t, e, handOff) => handOff(), ...over });

test('a marked workflow write is settled by its own attempt\'s reply: the lease a window\'s store holds around the port call is handed nothing of it, and no answer is noted while it holds', async () => {
  const f = S.fakeEffectStore((body) => sha256Hex(canonicalJson(body)));
  f.effect.expectedVersion = 'W/"1"';
  const w = world({ effects: f.store });
  w.host.http.expect({ method: 'PATCH', path: `${API}/workflows(${S.ROW_A})`, anyBody: true, reply: { status: 204 } });
  w.root.connect('dataverse');
  const leased = [];
  const holdEpoch = (token, epoch, handOff) => {
    const out = handOff();
    leased.push([out, Array.from(w.root.run.effectAnswers()).length]);
    return out;
  };
  w.root.run.openAttemptWindow(windowStore({ holdEpoch }), 'attempt-1', 1);
  const v = w.root.views();
  const status = await settle(v.withScope(w.root.run.workflowEffect(f.effect), (s) => s.dataverse.patch(`${ORIGIN}${API}/workflows(${S.ROW_A})`, f.body, { headers: { 'If-Match': 'W/"1"' } })));
  await w.root.run.drain();
  assert.deepEqual(leased, [[undefined, 0]]);
  assert.deepEqual([status, f.effect.state, Array.from(w.root.run.effectAnswers(), (e) => [e.status, e.handedOff, e.accepted])], [204, 'dispatching', [[204, true, true]]]);
  assert.equal(w.evidence.attempts().length, 1);
  assert.equal((await w.root.end()).status, 'ok');
  w.host.assertDone();
});

// A failure of `false` is a failure, and is kept as an Error: `run.failure()` answers null for none, and a reader that asks
// it by truth (`if (run.failure())`) must not read a failed receipt as a clean run.
test('a dashboard receipt whose dispatch or answer note rejects with false fails its owner, the scope that caught it, and the run — each with an Error; a failed dispatch note sends nothing, a failed answer note still delivers the 204', async () => {
  const r = {};
  for (const note of ['noteDashboardCreateDispatch', 'noteDashboardCreateAnswer']) {
    const w = world();
    if (note === 'noteDashboardCreateAnswer') w.host.http.expect({ method: 'POST', path: `${API}/systemforms`, anyBody: true, reply: { status: 204 } });
    w.root.connect('dataverse');
    const store = {
      noteDashboardCreateDispatch: (token, { sendEpoch }) => ({ dispatchToken: `dt-${sendEpoch}` }),
      noteDashboardCreateAnswer: () => {},
      holdEpoch: (t, e, handOff) => handOff(),
      [note]: () => Promise.reject(false),
    };
    const answers = [];
    let owner = null;
    const v = w.root.views();
    const parent = await v.withScope(w.root.run.configurationWrite(), async (s) => {
      owner = await w.root.run.runDashboardReceipt(s, D.receiptOf(store), async (x) => {
        try { answers.push((await x.dataverse.post(D.FORMS, D.FORM)).status); } catch (e) { answers.push(`threw ${describe(e)}`); }
      }).then(() => 'fulfilled', (e) => describe(e));
      return 'caught';
    }).then(() => 'fulfilled', (e) => describe(e));
    const failure = w.root.run.failure();
    r[note] = { answers, owner, parent, run: describe(failure), cause: failure.cause, sends: w.evidence.attempts().length };
    await w.root.end();
    w.host.assertDone();
  }
  const kept = 'Error: a mark or a note failed with a value that reads as no failure (false): it is kept as this Error';
  assert.deepEqual(r, {
    noteDashboardCreateDispatch: { answers: [409], owner: kept, parent: kept, run: kept, cause: false, sends: 0 },
    noteDashboardCreateAnswer: { answers: [204], owner: kept, parent: kept, run: kept, cause: false, sends: 1 },
  });
});

test('the write root\'s command: its own failure is its outcome when it failed; a failure kept beneath it fails it when it did not; with none, its value', async () => {
  const r = {};
  for (const mode of ['swallows', 'throws own', 'keeps nothing']) {
    const w = world();
    w.root.connect('dataverse');
    const store = {
      noteDashboardCreateDispatch: () => Promise.reject(new Error('the dispatch note failed')),
      noteDashboardCreateAnswer: () => {},
      holdEpoch: (t, e, handOff) => handOff(),
    };
    r[mode] = await w.root.command(w.root.views(), async (s) => {
      if (mode !== 'keeps nothing') await w.root.run.runDashboardReceipt(s, D.receiptOf(store), (x) => x.dataverse.post(D.FORMS, D.FORM).catch(() => {})).catch(() => {});
      if (mode === 'throws own') throw new Error('the command refused');
      return 'done';
    }).then((v) => v, (e) => describe(e));
    await w.root.end();
    w.host.assertDone();
  }
  assert.deepEqual(r, { swallows: 'Error: the dispatch note failed', 'throws own': 'Error: the command refused', 'keeps nothing': 'done' });
});

test('a publication hold placed while a window\'s store holds its lease — after the hand-off check, before the leave — sends nothing (control: a lease that changes nothing sends once)', async () => {
  const r = {};
  for (const binds of [true, false]) {
    const barrier = createPublicationBarrier();
    const w = world({ barrier });
    if (!binds) w.host.http.expect({ method: 'POST', path: `${API}/PublishXml`, anyBody: true, reply: { status: 204 } });
    w.root.connect('dataverse');
    const holdEpoch = (t, e, handOff) => {
      if (binds) barrier.hold('other', [{ type: 'table', table: 'account' }], [], 'another attempt');
      return handOff();
    };
    w.root.run.openAttemptWindow(windowStore({ holdEpoch }), 'attempt-1', 1);
    const out = await w.root.views().dataverse.post(`${ORIGIN}${API}/PublishXml`, D.publishOf(['account'])).then((x) => x.status, (e) => e.message);
    r[binds ? 'a hold placed under the lease' : 'control'] = [out, w.evidence.attempts().length];
    await w.root.end();
    w.host.assertDone();
  }
  assert.deepEqual(r, {
    'a hold placed under the lease': ['a request was not handed off: the publication barrier or the attempt windows changed while its stores held it', 0],
    control: [204, 1],
  });
});

test('a withheld publish records no attempt; after the hold is released, it leaves as a new send', async () => {
  const scope = { type: 'table', table: 'account' };
  const barrier = createPublicationBarrier();
  const w = world({ barrier });
  const path = `${API}/PublishXml`;
  const body = D.publishOf(['account']);
  const expectPublish = () => w.host.http.expect({ method: 'POST', path, body, reply: { status: 204 } });
  const journal = [];
  w.root.connect('dataverse');
  const views = w.root.views();
  const publish = (permit) => w.root.command(views, (s) =>
    w.root.run.runPublishPermit(s, D.permitOf(journal, permit, scope), (p) => p.dataverse.post(`${ORIGIN}${path}`, body)));

  expectPublish();
  assert.equal((await publish('first')).status, 204);
  const [first] = w.root.attempts();
  assert.ok(first.offer);

  // Withholding has the same 204 status as a wire reply; only the journal and the evidence distinguish it.
  barrier.hold('pending-view', [scope], []);
  assert.equal((await publish('held')).status, 204);
  assert.deepEqual(journal, ['permit dispatch', 'permit withheld']);
  assert.deepEqual(w.root.attempts().map((attempt) => attempt.offer), [first.offer]);

  barrier.release('pending-view');
  expectPublish();
  assert.equal((await publish('released')).status, 204);
  assert.equal((await w.root.end()).status, 'ok');
  assert.deepEqual(journal, ['permit dispatch', 'permit withheld', 'permit dispatch']);
  const attempts = w.root.attempts();
  assert.equal(attempts.length, 2);
  const [, released] = attempts;
  assert.ok(released.offer && released.offer !== first.offer);
  w.host.assertDone();
});

// What the root's port answers is a thenable whose `then` is read once and which resolves with a promise: a promise that
// carries `statusCode: 412` as its own field and fulfils with the reply the wire gave. The root adopts it once (its `then`
// read once) and the reply's final settlement is what settles the effect — never the field of a promise on the way to it — and
// the next run is screened by what was recorded: a 204 is not sent again; a real 412 for the same If-Match proves the write
// did not apply.
test('through the root, a marked workflow write is settled by its reply\'s final settlement: a thenable adopting a promise that says 412 and brings 204 is a 204, and the next run does not send it again (control: the wire\'s own 412 makes it definitely unsent, and the next run sends it)', async () => {
  let reads = 0;
  const says412 = (p) => {
    const t = {};
    Object.defineProperty(t, 'then', {
      get() {
        reads += 1;
        if (reads > 1) throw new Error('its then was read twice');
        return (ok, ko) => p.then((res) => ok(Object.assign(Promise.resolve(res), { statusCode: 412 })), ko);
      },
    });
    return t;
  };
  const patch = (w, f) => settle(w.root.views().withScope(w.root.run.workflowEffect(f.effect), (s) => s.dataverse.patch(`${ORIGIN}${API}/workflows(${S.ROW_A})`, f.body, { headers: { 'If-Match': 'W/"1"' } })));
  const r = {};
  for (const [name, wire, shape] of [['says 412, brings 204', 204, says412], ['the wire answered 412 (control)', 412, null]]) {
    reads = 0;
    const f = S.fakeEffectStore((body) => sha256Hex(canonicalJson(body)));
    f.effect.expectedVersion = 'W/"1"';
    const w = world({ effects: f.store, shape });
    w.host.http.expect({ method: 'PATCH', path: `${API}/workflows(${S.ROW_A})`, anyBody: true, reply: { status: wire } });
    w.root.connect('dataverse');
    const out = await patch(w, f);
    await w.root.run.drain();
    const answers = Array.from(w.root.run.effectAnswers(), (e) => [e.status, e.handedOff, e.accepted]);
    const state = f.effect.state;
    assert.equal((await w.root.end()).status, 'ok');
    w.host.assertDone();
    const next = world({ effects: f.store });
    if (wire === 412) next.host.http.expect({ method: 'PATCH', path: `${API}/workflows(${S.ROW_A})`, anyBody: true, reply: { status: 204 } });
    next.root.connect('dataverse');
    await patch(next, f);
    r[name] = [out, w.evidence.attempts().length, state, answers, next.evidence.attempts().length, reads];
    await next.root.end();
    next.host.assertDone();
  }
  assert.deepEqual(r, {
    'says 412, brings 204': [204, 1, 'dispatching', [[204, true, true]], 0, 1],
    'the wire answered 412 (control)': [412, 1, 'definitely-unsent', [[412, true, true]], 1, 0],
  });
});

// The session's send policy is host code the leave asks after the hand-off check (run-transport.js `finalWord`): a barrier
// bound, or an attempt window opened, for the FIRST time while it answers was never screened or marked for the request the
// check decided with nothing engaged, so the books refuse it (final-leave.js `handedOff`) and nothing is sent.
test('a publication barrier bound, or an attempt window opened, for the first time between the hand-off check and the leave sends nothing (control: a policy that binds nothing sends once)', async () => {
  const r = {};
  const CASES = {
    'a barrier holding the published table': (run) => {
      const barrier = createPublicationBarrier();
      barrier.hold('other', [{ type: 'table', table: 'account' }], [], 'another attempt');
      run.bindPublicationBarrier(barrier);
    },
    'a barrier that holds nothing': (run) => run.bindPublicationBarrier(createPublicationBarrier()),
    'an attempt window': (run) => run.openAttemptWindow(windowStore(), 'attempt-1', 1),
    control: () => {},
  };
  for (const [name, bind] of Object.entries(CASES)) {
    let run = null;
    let asked = 0;
    const w = world({ admitSend: () => { asked += 1; if (asked === 1) bind(run); } });
    run = w.root.run;
    if (name === 'control') w.host.http.expect({ method: 'POST', path: `${API}/PublishXml`, anyBody: true, reply: { status: 204 } });
    w.root.connect('dataverse');
    const out = await w.root.views().dataverse.post(`${ORIGIN}${API}/PublishXml`, D.publishOf(['account'])).then((x) => x.status, (e) => e.message);
    r[name] = [out, w.evidence.attempts().length];
    await w.root.end();
    w.host.assertDone();
  }
  const stale = 'a request was not handed off: a dispatch facet was bound after its decision was made, and was never screened or marked for it';
  assert.deepEqual(r, {
    'a barrier holding the published table': [stale, 0],
    'a barrier that holds nothing': [stale, 0],
    'an attempt window': [stale, 0],
    control: [204, 1],
  });
});

// ---- authority asked again after every suspension, and under the stores' leases before the books ----

test('a send policy that denies while a window\'s mark waits refuses the write when the mark settles: nothing is booked or sent (control: a policy that still admits sends once)', async () => {
  const r = {};
  for (const denies of [true, false]) {
    let deny = false;
    const w = world({ admitSend: () => { if (deny) throw refusal('POLICY_DENIED', 'the policy no longer admits this write'); } });
    if (!denies) w.host.http.expect({ method: 'PATCH', path: ROW, anyBody: true, reply: { status: 204 } });
    w.root.connect('dataverse');
    let release;
    const marked = new Promise((resolve) => { release = resolve; });
    w.root.run.openAttemptWindow(windowStore({ noteAttemptDispatch: () => marked }), 'attempt-1', 1);
    const out = settle(w.root.views().dataverse.patch(`${ORIGIN}${ROW}`, { name: 'x' }));
    await new Promise((resolve) => setImmediate(resolve));
    deny = denies;
    release();
    r[denies ? 'denied while the mark waited' : 'control'] = [await out, w.evidence.attempts().length];
    await w.root.end();
    w.host.assertDone();
  }
  assert.deepEqual(r, { 'denied while the mark waited': ['POLICY_DENIED', 0], control: [204, 1] });
});

test('the host session cancelled inside a window store\'s hold, after the hand-off check: the write is refused before the books and the adapter is never entered (control: a hold that cancels nothing sends once)', async () => {
  const r = {};
  for (const cancels of [true, false]) {
    const w = world();
    if (!cancels) w.host.http.expect({ method: 'PATCH', path: ROW, anyBody: true, reply: { status: 204 } });
    w.root.connect('dataverse');
    const holdEpoch = (t, e, handOff) => {
      if (cancels) w.host.cancel();
      return handOff();
    };
    w.root.run.openAttemptWindow(windowStore({ holdEpoch }), 'attempt-1', 1);
    const out = await settle(w.root.views().dataverse.patch(`${ORIGIN}${ROW}`, { name: 'x' }));
    r[cancels ? 'cancelled under the lease' : 'control'] = [out, w.evidence.attempts().length];
    await w.root.end();
    w.host.assertDone();
  }
  assert.deepEqual(r, { 'cancelled under the lease': ['SESSION_CLOSED', 0], control: [204, 1] });
});

test('the last attempt window ended during its own mark: the write leaves on the path with no store to hold it, once', async () => {
  const w = world();
  w.host.http.expect({ method: 'PATCH', path: ROW, anyBody: true, reply: { status: 204 } });
  w.root.connect('dataverse');
  let win = null;
  win = w.root.run.openAttemptWindow(windowStore({ noteAttemptDispatch: () => { win.end(); return Promise.resolve(); } }), 'attempt-1', 1);
  const out = await w.root.views().dataverse.patch(`${ORIGIN}${ROW}`, { name: 'x' }).then((x) => x.status, (e) => describe(e));
  assert.deepEqual([out, w.evidence.attempts().length], [204, 1]);
  await w.root.end();
  w.host.assertDone();
});
// ---- the end: one claim; everything started is joined or drained before the storage is retired ----

const turns = async (n = 20) => { for (let i = 0; i < n; i += 1) await new Promise((resolve) => setImmediate(resolve)); };
const until = async (ready) => { for (let i = 0; i < 200 && !ready(); i += 1) await new Promise((resolve) => setImmediate(resolve)); assert.ok(ready(), 'reached'); };
const deferred = () => { let open; const promise = new Promise((resolve) => { open = resolve; }); return { promise, open }; };

test('the end is one claim: two racing ends are answered by one end, the storage is released once, and nothing is spawned or connected once it is claimed', async () => {
  let released = 0;
  const w = world({ storage: { release: () => { released += 1; } } });
  const first = w.root.end();
  const second = w.root.end();
  assert.throws(() => w.root.spawn(Promise.resolve()), { code: C.CLOSED });
  assert.throws(() => w.root.connect('dataverse'), { code: C.CLOSED });
  assert.equal(first, second);
  assert.deepEqual([(await first).status, released], ['ok', 1]);
});

test('the end keeps the failure of spawned work: with no primary it is the outcome, with one it is attached to it', async () => {
  const lost = refusal('METADATA_FAILED', 'a spawned metadata read failed');
  const a = world();
  a.root.spawn(Promise.reject(lost));
  const alone = await a.root.end();
  assert.deepEqual([alone.status, alone.error, alone.cleanup.map((c) => c.step)], ['failed', lost, ['spawned']]);
  const b = world();
  b.root.spawn((async () => { await null; throw lost; })());
  const primary = new Error('the operation failed');
  const out = await b.root.end(primary);
  assert.deepEqual([out.error, primary.cleanup.map((c) => [c.step, c.error.code])], [primary, [['spawned', 'METADATA_FAILED']]]);
});

test('the end drains what the run still has under way before the storage is retired — a request held in a window\'s mark, a receipt\'s pending answer note, a send the port entered — none of them spawned', async () => {
  const r = {};
  for (const held of ['a mark', 'an answer note', 'the port']) {
    const order = [];
    const hold = deferred();
    let entered = false;
    const w = world({
      storage: { release: () => { order.push('retire'); } },
      gate: held === 'the port' ? () => { entered = true; return hold.promise.then(() => { order.push('port'); }); } : null,
    });
    if (held !== 'a mark') w.host.http.expect({ method: held === 'the port' ? 'PATCH' : 'POST', path: held === 'the port' ? ROW : `${API}/systemforms`, anyBody: true, reply: { status: 204 } });
    w.root.connect('dataverse');
    const v = w.root.views();
    let request;
    if (held === 'a mark') {
      w.root.run.openAttemptWindow(windowStore({ noteAttemptDispatch: () => { entered = true; return hold.promise.then(() => { order.push('mark'); }); } }), 'attempt-1', 1);
      request = v.dataverse.patch(`${ORIGIN}${ROW}`, { name: 'x' });
    } else if (held === 'an answer note') {
      const store = {
        noteDashboardCreateDispatch: (token, { sendEpoch }) => ({ dispatchToken: `dt-${sendEpoch}` }),
        noteDashboardCreateAnswer: () => { entered = true; return hold.promise.then(() => { order.push('note'); }); },
        holdEpoch: (t, e, handOff) => handOff(),
      };
      request = v.withScope(w.root.run.configurationWrite(), (x) => w.root.run.runDashboardReceipt(x, D.receiptOf(store), (y) => y.dataverse.post(D.FORMS, D.FORM)));
    } else {
      request = v.dataverse.patch(`${ORIGIN}${ROW}`, { name: 'x' });
    }
    request.catch(() => {});
    await until(() => entered);
    const ending = w.root.end();
    await turns();
    const before = order.slice();
    hold.open();
    const out = await ending;
    r[held] = { before, order, status: out.status, sends: w.evidence.attempts().length };
    w.host.assertDone();
  }
  assert.deepEqual(r, {
    'a mark': { before: [], order: ['mark', 'retire'], status: 'ok', sends: 0 },
    'an answer note': { before: [], order: ['note', 'retire'], status: 'ok', sends: 1 },
    'the port': { before: [], order: ['port', 'retire'], status: 'ok', sends: 1 },
  });
});

// THE SENDS THE END WATCHES (write-root.js `watched`, `ending`): every send in flight when `end()` is claimed and every one begun
// after it, each judged by how its consumer reads its outcome. Only a reply is clean: a write with no answer may have been
// applied, a write proven never sent and a read left unanswered did not finish their work — each fails the end, in its own words.
const UNKNOWN_WRITE = 'a write still in flight when the write operation ended had no answer: it may have been applied — check before retrying';
const UNSENT_WRITE = 'a write still waiting to be sent when the write operation ended was not sent: the work it was for is not done';
const UNANSWERED_READ = 'a read still in flight when the write operation ended had no answer: the work it was for is not done';
const drainOf = (out) => [out.status, out.cleanup.map((c) => [c.step, c.error.code, c.error.message])];

test('a send in flight when the end is claimed is judged by how it settles, even when it settles while the end still joins spawned work; one begun during that join is watched too', async () => {
  const r = {};
  for (const when of ['in flight at the claim', 'begun during the join']) {
    const cut = deferred();
    const held = deferred();
    let released = 0;
    const w = world({ storage: { release: () => { released += 1; } }, shape: () => cut.promise });
    w.host.http.expect({ method: 'PATCH', path: ROW, anyBody: true, reply: { status: 204 } });
    w.root.connect('dataverse');
    const v = w.root.views();
    if (when === 'in flight at the claim') {
      v.dataverse.patch(`${ORIGIN}${ROW}`, { name: 'x' }).catch(() => {});
      w.root.spawn(held.promise);
      await until(() => w.evidence.attempts().length === 1);
    } else {
      w.root.spawn(held.promise.then(() => v.dataverse.patch(`${ORIGIN}${ROW}`, { name: 'x' })).catch(() => {}));
    }
    const ending = w.root.end();
    await turns();
    if (when === 'in flight at the claim') {
      cut.open({ kind: 'no-answer', cause: 'reset', phase: 'before-headers' });
      await turns();
      held.open();
    } else {
      held.open();
      await until(() => w.evidence.attempts().length === 1);
      cut.open({ kind: 'no-answer', cause: 'reset', phase: 'before-headers' });
    }
    r[when] = [...drainOf(await ending), released, w.evidence.attempts().length];
    w.host.assertDone();
  }
  const failed = ['failed', [['drain', C.CLEANUP_FAILED, UNKNOWN_WRITE]], 1, 1];
  assert.deepEqual(r, { 'in flight at the claim': failed, 'begun during the join': failed });
});

test('the end judges a watched send as its consumer reads it: a reply is clean, a malformed reply or no answer may have been applied, a write proven unsent and an unanswered read are not done; a held compat 200 is clean', async () => {
  const reply = (status) => ({ kind: 'reply', status, headers: {}, body: new Uint8Array() });
  const cases = {
    'a reply': ['PATCH', reply(204)],
    'an HTTP refusal': ['PATCH', reply(409)],
    'a malformed reply': ['PATCH', { ...reply(204), extra: true }],
    'a reply with two ETags': ['PATCH', { ...reply(204), headers: { etag: ['W/"1"', 'W/"2"'] } }],
    'no answer': ['PATCH', { kind: 'no-answer', cause: 'cancelled', phase: 'before-headers' }],
    'a rejection': ['PATCH', null],
    'not sent': ['PATCH', { kind: 'not-sent', cause: 'cancelled' }],
    'a read with no answer': ['GET', { kind: 'no-answer', cause: 'cancelled', phase: 'before-headers' }],
    'a read not sent': ['GET', { kind: 'not-sent', cause: 'cancelled' }],
  };
  const r = {};
  for (const [name, [method, outcome]] of Object.entries(cases)) {
    const cut = deferred();
    const w = world({ shape: () => cut.promise });
    w.host.http.expect({ method, path: ROW, ...(method === 'PATCH' ? { anyBody: true } : {}), reply: { status: 200 } });
    w.root.connect('dataverse');
    const v = w.root.views();
    (method === 'PATCH' ? v.dataverse.patch(`${ORIGIN}${ROW}`, { name: 'x' }) : v.dataverse.get(`${ORIGIN}${ROW}`)).catch(() => {});
    await until(() => w.evidence.attempts().length === 1);
    const ending = w.root.end();
    await turns();
    if (outcome === null) cut.promise.catch(() => {});
    cut.open(outcome === null ? Promise.reject(new Error('cut')) : outcome);
    r[name] = drainOf(await ending);
    w.host.assertDone();
  }
  const ok = ['ok', []];
  const of = (words) => ['failed', [['drain', C.CLEANUP_FAILED, words]]];
  assert.deepEqual(r, {
    'a reply': ok, 'an HTTP refusal': ok, 'a malformed reply': of(UNKNOWN_WRITE), 'a reply with two ETags': of(UNKNOWN_WRITE), 'no answer': of(UNKNOWN_WRITE),
    'a rejection': of(UNKNOWN_WRITE), 'not sent': of(UNSENT_WRITE), 'a read with no answer': of(UNANSWERED_READ), 'a read not sent': of(UNANSWERED_READ),
  });
  const compat = {};
  for (const [name, answer] of [['a 200', { status: 200, headers: {}, body: {} }], ['a rejection', null]]) {
    const held = deferred();
    const w = world({ compat: { get: () => held.promise } });
    const client = w.root.connect('compat');
    client.get('https://api.powerapps.com/providers/Microsoft.PowerApps/connections').catch(() => {});
    const ending = w.root.end();
    await turns();
    if (answer === null) held.promise.catch(() => {});
    held.open(answer === null ? Promise.reject(new Error('cut')) : answer);
    compat[name] = drainOf(await ending);
  }
  assert.deepEqual(compat, { 'a 200': ok, 'a rejection': of(UNANSWERED_READ) });
});

// One attempt is read ONCE (legacy-request.js readingOf): an outcome whose keys change between reads — valid on one read, an
// extra field on the next — is the same answer to the request and to the end, whichever reads it first, and is not sent again.
test('an outcome that reads differently when read again is one answer to its request and to the end: malformed first is a failed request and a failed end, valid first is a reply to both; one attempt each', async () => {
  const keys = ['kind', 'status', 'headers', 'body'];
  const unstable = (firstMalformed) => {
    let reads = 0;
    const target = { kind: 'reply', status: 204, headers: {}, body: new Uint8Array(), extra: true };
    return new Proxy(target, {
      ownKeys: () => { reads += 1; return (reads === 1) === firstMalformed ? [...keys, 'extra'] : keys; },
    });
  };
  const r = {};
  for (const [name, firstMalformed] of [['malformed first', true], ['valid first', false]]) {
    const cut = deferred();
    const w = world({ shape: () => cut.promise });
    w.host.http.expect({ method: 'PATCH', path: ROW, anyBody: true, reply: { status: 200 } });
    w.root.connect('dataverse');
    const answered = w.root.views().dataverse.patch(`${ORIGIN}${ROW}`, { name: 'x' }).then(() => 'reply', (e) => `refused: ${e && e.message}`);
    await until(() => w.evidence.attempts().length === 1);
    const ending = w.root.end();
    await turns();
    cut.open(unstable(firstMalformed));
    const request = await answered;
    r[name] = [request === 'reply' ? 'reply' : /The request failed/.test(request) ? 'failed' : request, drainOf(await ending), w.evidence.attempts().length];
    w.host.assertDone();
  }
  assert.deepEqual(r, {
    'malformed first': ['failed', ['failed', [['drain', C.CLEANUP_FAILED, UNKNOWN_WRITE]]], 1],
    'valid first': ['reply', ['ok', []], 1],
  });
});

test('a makeError that throws while the end words a cut send neither skips the retirement nor replaces the primary: the end resolves failed, with one drain reason in the engine\'s words', async () => {
  const cut = deferred();
  let released = 0;
  const makeError = (code, message) => { if (code === C.CLEANUP_FAILED) throw new Error('planted: makeError'); return refusal(code, message); };
  const w = world({ storage: { release: () => { released += 1; } }, shape: () => cut.promise, makeError });
  w.host.http.expect({ method: 'PATCH', path: ROW, anyBody: true, reply: { status: 204 } });
  w.root.connect('dataverse');
  w.root.views().dataverse.patch(`${ORIGIN}${ROW}`, { name: 'x' }).catch(() => {});
  await until(() => w.evidence.attempts().length === 1);
  const primary = new Error('the operation failed');
  const ending = w.root.end(primary);
  await turns();
  cut.open({ kind: 'no-answer', cause: 'cancelled', phase: 'before-headers' });
  const out = await ending;
  assert.deepEqual([out.status, out.error === primary, ...drainOf(out).slice(1), released], ['failed', true, [['drain', C.CLEANUP_FAILED, UNKNOWN_WRITE]], 1]);
  assert.ok(out.cleanup[0].error instanceof Error);
  w.host.assertDone();
});

// ---- each audience's credential from its own source ----

test('each role\'s credential on the wire is its own audience\'s: the Dataverse roles carry the Dataverse source\'s token, asked for the pinned origin only; the compat role is handed a URL and nothing of the Dataverse token', { timeout: 10_000 }, async () => {
  const asked = [];
  const compatSeen = [];
  const w = world({
    sources: {
      dataverse: { audience: 'dataverse', getToken: (origin) => { asked.push(origin); return origin === ORIGIN ? TOKEN : 'wrong-origin-token-0123456789abcdef'; } },
      powerapps: { audience: 'powerapps', get: async (...args) => { compatSeen.push(args); return { status: 200, body: {}, signedWith: 'powerapps-token' }; } },
    },
  });
  w.host.http.expect({ method: 'PATCH', path: ROW, anyBody: true, reply: { status: 204 } });
  w.host.http.expect({ method: 'PATCH', path: COMMAND, anyBody: true, reply: { status: 204 } });
  w.host.http.expect({ method: 'POST', path: EXPORT, anyBody: true, reply: { status: 204 } });
  for (const role of ['dataverse', 'command-state', 'translation-export']) w.root.connect(role);
  const compat = w.root.connect('compat');
  const v = w.root.views();
  const SERVICE = 'https://api.powerapps.com/providers/Microsoft.PowerApps/connections';
  assert.equal(await settle(compat.get(SERVICE)), 200);
  assert.deepEqual(compatSeen, [[SERVICE]]);
  assert.deepEqual([
    await settle(v.dataverse.patch(`${ORIGIN}${ROW}`, { name: 'x' })),
    await settle(v['command-state'].patch(`${ORIGIN}${COMMAND}`, { hidden: true }, { headers: { 'If-Match': 'W/"1"' } })),
    await settle(v['translation-export'].post(`${ORIGIN}${EXPORT}`, { SolutionName: 'x' })),
  ], [204, 204, 204]);
  assert.deepEqual(w.host.http.sent.map((r) => String(r.headers.authorization)), Array(3).fill(`Bearer ${TOKEN}`));
  assert.deepEqual([...new Set(asked)], [ORIGIN]);
  assert.equal(w.host.http.sent.length, 3);
  await w.root.end();
  w.host.assertDone();
});

test('a credential source in the wrong slot, one that names no audience, a missing Dataverse source or a token handed as a transport part is refused when the root is made — nothing is sent', () => {
  const dv = { audience: 'dataverse', getToken: () => TOKEN };
  const pa = { audience: 'powerapps', get: async () => ({ status: 200 }) };
  const made = (sources) => { try { world({ sources }); return 'made'; } catch (e) { return e.code || e.name; } };
  assert.deepEqual([
    made({ dataverse: pa }),
    made({ dataverse: dv, powerapps: dv }),
    made({ dataverse: { getToken: () => TOKEN } }),
    made({ dataverse: dv, powerapps: { get: pa.get } }),
    made({ powerapps: pa }),
    made({ dataverse: dv, powerapps: pa }),
  ], [C.AUDIENCE_MISBOUND, C.AUDIENCE_MISBOUND, C.AUDIENCE_MISBOUND, C.AUDIENCE_MISBOUND, C.AUDIENCE_UNSERVED, 'made']);
  const host = createMemoryHost({ credentials: 'engine' });
  const { port, evidence } = evidenced(host.ports.http);
  assert.throws(() => createWriteRoot({
    transport: { http: port, clock: host.ports.clock, entropy: host.ports.entropy, url: host.ports.url, cancel: host.ports.cancel, getToken: () => TOKEN, dataverseOrigin: (text) => (text.replace(/\/+$/, '') === ORIGIN ? ORIGIN : null), target: ORIGIN, makeError: refusal, deadlineMs: 1, maxResponseBytes: 1 },
    evidence, effects: storeOf(), sources: { dataverse: dv },
  }), /never a transport part/);
  host.assertDone();
});

// ---- an auxiliary role is a capability over its own resources ----

const COMMAND_ROW_ID = '33333333-3333-4333-8333-333333333333';
const APP = '44444444-4444-4444-8444-444444444444';

test('command-state sends only its own requests: a PATCH of any other row, without the row\'s entity tag, or of anything but its two flags is refused before a ticket is spent; its reads are the command-state transport\'s', async () => {
  const w = world();
  w.host.http.expect({ method: 'PATCH', path: COMMAND, body: { isdisabled: false }, reply: { status: 204 } });
  w.host.http.expect({ method: 'GET', path: `/api/data/v9.2/appactions(${COMMAND_ROW_ID})?$select=hidden,isdisabled`, reply: { status: 200, body: {} } });
  w.root.connect('command-state');
  const cs = w.root.views()['command-state'];
  const patch = (path, body, headers) => settle(cs.patch(`${ORIGIN}${path}`, body, headers === undefined ? {} : { headers }));
  const tag = { 'If-Match': 'W/"7"' };
  assert.deepEqual([
    await patch(ROW, { hidden: true }, tag),
    await patch(COMMAND, { hidden: true }),
    await patch(COMMAND, { hidden: true }, { 'If-Match': '*' }),
    await patch(COMMAND, { hidden: true }, { ...tag, Prefer: 'return=representation' }),
    await patch(COMMAND, { hidden: true, name: 'x' }, tag),
    await patch(COMMAND, { hidden: 'true' }, tag),
    await patch(COMMAND, {}, tag),
    await patch('/api/data/v9.2/appactions(AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA)', { hidden: true }, tag),
    await patch(`${COMMAND}?$select=hidden`, { hidden: true }, tag),
    await patch(COMMAND.replace('v9.2', 'v8.2'), { hidden: true }, tag),
    await settle(cs.get(`${ORIGIN}/api/data/v9.2/accounts`)),
    await settle(cs.get(`${ORIGIN}/api/data/v9.2/appactions(${COMMAND_ROW_ID})`)),
  ], Array(12).fill(C.TARGET_REFUSED));
  assert.equal(w.evidence.attempts().length, 0);
  assert.equal(await patch(COMMAND, { isdisabled: false }, { 'if-match': 'W/"7"' }), 204);
  assert.equal(await settle(cs.get(`${ORIGIN}/api/data/v9.2/appactions(${COMMAND_ROW_ID})?$select=hidden,isdisabled`)), 200);
  assert.equal((await w.root.end()).status, 'ok');
  w.host.assertDone();
});

test('translation-export sends only its one bound action: another same-origin POST, another body or a read is refused before a ticket is spent', async () => {
  const w = world();
  w.host.http.expect({ method: 'POST', path: EXPORT, body: { SolutionName: 'contoso_core' }, reply: { status: 200, body: {} } });
  w.root.connect('translation-export');
  const te = w.root.views()['translation-export'];
  assert.deepEqual([
    await settle(te.post(`${ORIGIN}/api/data/v9.2/accounts`, { name: 'x' })),
    await settle(te.post(`${ORIGIN}/api/data/v9.2/ExportTranslation`, { SolutionName: 'contoso_core' })),
    await settle(te.post(`${ORIGIN}${EXPORT}`, { SolutionName: 'contoso_core', Other: 1 })),
    await settle(te.post(`${ORIGIN}${EXPORT}`, { SolutionName: '' })),
    await settle(te.post(`${ORIGIN}${EXPORT}`, { SolutionName: 'contoso_core' }, { headers: { 'MSCRM.SolutionUniqueName': 'contoso_core' } })),
  ], Array(5).fill(C.TARGET_REFUSED));
  assert.equal(await settle(te.get(`${ORIGIN}/api/data/v9.2/solutions`)), C.METHOD_REFUSED);
  assert.equal(w.evidence.attempts().length, 0);
  assert.equal(await settle(te.post(`${ORIGIN}${EXPORT}`, { SolutionName: 'contoso_core' })), 200);
  await w.root.end();
  w.host.assertDone();
});

test('a theme scope\'s count of writes counts what any client of the run wrote in it: a command-state PATCH made in the scope is one write, not zero', async () => {
  const w = world();
  w.host.http.expect({ method: 'PATCH', path: COMMAND, body: { hidden: true }, reply: { status: 204 } });
  w.root.connect('dataverse');
  w.root.connect('command-state');
  const out = await w.root.views().withScope(w.root.run.themeRead({ appId: APP }), async (t) => [
    await settle(t['command-state'].patch(`${ORIGIN}${COMMAND}`, { hidden: true }, { headers: { 'If-Match': 'W/"1"' } })),
    t.themeRead.writes,
  ]);
  assert.deepEqual(out, [204, 1]);
  await w.root.end();
  w.host.assertDone();
});

test('a write connection is never made without its operation\'s workflow effect store: the run transport refuses it, and the root does before it is made', () => {
  const host = createMemoryHost({ credentials: 'engine' });
  const { createWriteTransport } = require('../transport/run-transport.js');
  const transport = createWriteTransport({
    http: host.ports.http, clock: host.ports.clock, entropy: host.ports.entropy, url: host.ports.url, cancel: host.ports.cancel,
    getToken: () => TOKEN, dataverseOrigin: (text) => (text.replace(/\/+$/, '') === ORIGIN ? ORIGIN : null),
    target: ORIGIN, makeError: refusal, deadlineMs: host.time.now() + 600_000, maxResponseBytes: 1024 * 1024,
  });
  for (const effects of [undefined, null, {}]) {
    assert.throws(() => transport.openWriteSession({ admitSend: () => {}, report: () => {} }, { role: 'dataverse', effects }), /workflow effect store; none was given/);
  }
  assert.throws(() => world({ effects: {} }), { code: C.STORE_REQUIRED });
  host.assertDone();
});

test('the role table\'s resources are the modules\' own: the command-state reads and row version, and the export action the translation reader posts', () => {
  const { READ_PATHS } = require('../../scripts/lib/command-state-transport.js');
  const contract = require('../../scripts/lib/command-state-contract.js');
  const { isTranslationExport } = require('../../scripts/lib/translation-labels.js');
  assert.deepEqual(COMMAND_READS.map(String), READ_PATHS.map(String));
  assert.equal(String(ROW_VERSION), String(contract.ROW_VERSION));
  assert.equal(isTranslationExport('POST', `${ORIGIN}/api/data/v9.2${EXPORT_ACTION}`), true);
});

test('OPTIONS and HEAD are admitted by no role of the root: each role\'s rule refuses them before the gate admits anything, and no client of the root has a method that sends them', async () => {
  const { ROLES, rolePolicy } = require('../gates/roles.js');
  const refuse = { method: (why) => Object.assign(new Error(why), { code: C.METHOD_REFUSED }), target: (why) => Object.assign(new Error(why), { code: C.TARGET_REFUSED }) };
  const parse = (url) => { try { const u = new URL(url); return { origin: u.origin }; } catch { return null; } };
  for (const role of Object.keys(ROLES)) {
    for (const method of ['OPTIONS', 'HEAD']) {
      assert.throws(() => rolePolicy(role, refuse, parse)(null, { method, url: `${ORIGIN}/api/data/v9.2/accounts`, headers: {} }), { code: C.METHOD_REFUSED }, `${role} ${method}`);
    }
  }
  const { root } = world();
  for (const client of [root.connect('dataverse'), root.connect('command-state'), root.views().dataverse]) {
    assert.deepEqual(Object.keys(client).filter((k) => /^(options|head)$/i.test(k)), []);
  }
  assert.equal((await root.end()).status, 'ok');
});

// ---- the end's outcome, the host's answers adopted once, and the ports taken once ----

const { createWriteTransport, createRunTransport, SESSION_CLOSED } = require('../transport/run-transport.js');
const sleepsOf = (host) => host.events.filter((e) => e.port === 'clock' && e.op === 'sleep');
// `p`'s value, or 'still pending' once `ms` passed: an end that never completes is a failed assertion, never a hung test.
function within(p, ms = 2000) {
  let timer;
  const late = new Promise((resolve) => { timer = setTimeout(() => resolve('still pending'), ms); });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}
const receiptStore = (answer) => ({
  noteDashboardCreateDispatch: (token, { sendEpoch }) => ({ dispatchToken: `dt-${sendEpoch}` }),
  noteDashboardCreateAnswer: answer,
  holdEpoch: (t, e, handOff) => handOff(),
});

test('a receipt\'s answer note that rejects while the end drains it fails the end: with no primary it is the outcome, with one it is attached; a failure already supplied as the primary is not attached twice', async () => {
  const r = {};
  for (const mode of ['no primary', 'a primary', 'the same as the primary']) {
    const hold = deferred();
    let entered = false;
    const saveFailed = refusal('SAVE_FAILED', 'the receipt could not be saved');
    const w = world();
    w.host.http.expect({ method: 'POST', path: `${API}/systemforms`, anyBody: true, reply: { status: 204 } });
    w.root.connect('dataverse');
    const store = receiptStore(() => { entered = true; return mode === 'the same as the primary' ? Promise.reject(saveFailed) : hold.promise.then(() => { throw saveFailed; }); });
    const owner = w.root.views().withScope(w.root.run.configurationWrite(), (x) => w.root.run.runDashboardReceipt(x, D.receiptOf(store), (y) => y.dataverse.post(D.FORMS, D.FORM)));
    owner.catch(() => {});
    await until(() => entered);
    if (mode === 'the same as the primary') await until(() => w.root.run.failure() !== null);
    const primary = mode === 'no primary' ? null : mode === 'a primary' ? new Error('the operation failed') : w.root.run.failure();
    const ending = w.root.end(primary);
    await turns();
    hold.open();
    const out = await ending;
    const kept = w.root.run.failure();
    r[mode] = {
      status: out.status, kept: kept === saveFailed || (kept !== null && kept.cause === saveFailed),
      error: out.error === (primary || kept), steps: out.cleanup.map((c) => [c.step, c.error === kept]), sends: w.evidence.attempts().length,
    };
    w.host.assertDone();
  }
  assert.deepEqual(r, {
    'no primary': { status: 'failed', kept: true, error: true, steps: [['run', true]], sends: 1 },
    'a primary': { status: 'failed', kept: true, error: true, steps: [['run', true]], sends: 1 },
    'the same as the primary': { status: 'failed', kept: true, error: true, steps: [], sends: 1 },
  });
});

test('a failure with no reason is still a failure of the end: spawned work rejecting with nothing, or a clean-up step throwing nothing, fails it with an Error whose cause is the value', async () => {
  const r = {};
  for (const [name, value] of [['null', null], ['undefined', undefined], ['false', false], ['empty text', '']]) {
    const a = world();
    a.root.spawn(Promise.reject(value));
    const spawned = await a.root.end();
    const b = world({ storage: { release: () => { throw value; } } });
    const retired = await b.root.end();
    r[name] = [spawned, retired].map((out) => [out.status, out.error instanceof Error, out.error instanceof Error && Object.hasOwn(out.error, 'cause') && Object.is(out.error.cause, value), out.cleanup.map((c) => [c.step, c.error === out.error])]);
  }
  for (const name of Object.keys(r)) {
    assert.deepEqual(r[name], [['failed', true, true, [['spawned', true]]], ['failed', true, true, [['retire', true]]]], name);
  }
});

test('the host\'s answer is adopted once into a promise of the root\'s own: a port reply, or spawned work, whose own `then` forwards its settlement but returns another value is joined by its settlement — the end neither hangs nor retires the storage early', async () => {
  const forwarding = (p, returns) => { p.then = (a, b) => { Promise.prototype.then.call(p, a, b); return returns; }; return p; };
  const w = world({ shape: (p) => forwarding(p, new Promise(() => {})) });
  w.host.http.expect({ method: 'PATCH', path: ROW, anyBody: true, reply: { status: 204 } });
  w.root.connect('dataverse');
  assert.equal(await within(settle(w.root.views().dataverse.patch(`${ORIGIN}${ROW}`, { name: 'x' }))), 204);
  assert.equal((await within(w.root.end())).status, 'ok');
  w.host.assertDone();
  const order = [];
  const work = deferred();
  const s = world({ storage: { release: () => { order.push('retire'); } } });
  s.root.spawn(forwarding(work.promise.then(() => { order.push('work'); }), undefined));
  const ending = s.root.end();
  await turns();
  const before = order.slice();
  work.open();
  assert.equal((await within(ending)).status, 'ok');
  assert.deepEqual([before, order], [[], ['work', 'retire']]);
});

test('a class-backed host port, whose send is a method of its prototype bound to its own state, is taken as the port contract takes it: its write is sent once', async () => {
  class HostPort {
    #inner;
    constructor(inner) {
      this.#inner = inner;
      this.credentials = inner.credentials;
      this.audiences = inner.audiences;
      this.tokens = inner.tokens;
    }
    send(call) { return this.#inner.send(call); }
  }
  const w = world({ wrap: (port) => new HostPort(port) });
  w.host.http.expect({ method: 'PATCH', path: ROW, anyBody: true, reply: { status: 204 } });
  w.root.connect('dataverse');
  assert.equal(await settle(w.root.views().dataverse.patch(`${ORIGIN}${ROW}`, { name: 'x' })), 204);
  assert.equal(w.evidence.attempts().length, 1);
  assert.equal((await w.root.end()).status, 'ok');
  w.host.assertDone();
});

test('the url port is taken once, bound, and shared: a receiver-dependent parser admits a valid command-state PATCH, and the host\'s parse is read once however many roles and compat reads follow', async () => {
  class UrlPort {
    #impl;
    constructor(impl) { this.#impl = impl; }
    parse(text, base) { return this.#impl.parse(text, base); }
  }
  const host = createMemoryHost({ credentials: 'engine' });
  const w = world({ url: new UrlPort(host.ports.url) });
  w.host.http.expect({ method: 'PATCH', path: COMMAND, body: { hidden: true }, reply: { status: 204 } });
  w.root.connect('command-state');
  assert.equal(await settle(w.root.views()['command-state'].patch(`${ORIGIN}${COMMAND}`, { hidden: true }, { headers: { 'If-Match': 'W/"1"' } })), 204);
  assert.equal((await w.root.end()).status, 'ok');
  w.host.assertDone();
  let reads = 0;
  const counted = {};
  Object.defineProperty(counted, 'parse', { enumerable: true, get() { reads += 1; return host.ports.url.parse; } });
  const c = world({ url: counted, compat: { get: async () => ({ status: 200, body: {} }) } });
  c.host.http.expect({ method: 'PATCH', path: COMMAND, body: { hidden: true }, reply: { status: 204 } });
  c.root.connect('dataverse');
  c.root.connect('command-state');
  const compat = c.root.connect('compat');
  assert.equal(await settle(compat.get('https://api.powerapps.com/providers/Microsoft.PowerApps/connections')), 200);
  assert.equal(await settle(c.root.views()['command-state'].patch(`${ORIGIN}${COMMAND}`, { hidden: true }, { headers: { 'If-Match': 'W/"1"' } })), 204);
  assert.equal(reads, 1);
  assert.equal((await c.root.end()).status, 'ok');
  c.host.assertDone();
});

test('the write transport opens only gated write connections over a workflow effect store: it has no ordinary open; the read transport is as it was', () => {
  const host = createMemoryHost({ credentials: 'engine' });
  const parts = {
    http: host.ports.http, clock: host.ports.clock, entropy: host.ports.entropy, url: host.ports.url, cancel: host.ports.cancel,
    getToken: () => TOKEN, dataverseOrigin: (text) => (text.replace(/\/+$/, '') === ORIGIN ? ORIGIN : null),
    target: ORIGIN, makeError: refusal, deadlineMs: host.time.now() + 600_000, maxResponseBytes: 1024 * 1024,
  };
  assert.deepEqual(Object.keys(createWriteTransport(parts)), ['origin', 'throttle', 'claimGateIssuer', 'redact', 'tokenCount', 'openWriteSession', 'settledOf']);
  assert.deepEqual(Object.keys(createRunTransport(parts)), ['origin', 'throttle', 'openSession', 'claimGateIssuer', 'redact', 'tokenCount']);
  host.assertDone();
});

test('a retry waiting out its backoff when the root ends is refused as closed: one physical send, nothing pending when the storage is retired, and no send once the clock moves on', async () => {
  let pendingAtRetire = null;
  let w = null;
  w = world({ storage: { release: () => { pendingAtRetire = w.root.run.pending(); } } });
  w.host.http.expect({ method: 'GET', path: ROW, reply: { status: 503 } });
  w.root.connect('dataverse');
  const read = settle(w.root.views().dataverse.get(`${ORIGIN}${ROW}`));
  await until(() => sleepsOf(w.host).length === 1);
  const out = await w.root.end();
  assert.equal(await read, SESSION_CLOSED);
  await w.host.time.advance(600_000);
  assert.deepEqual([out.status, pendingAtRetire, w.evidence.attempts().length], ['ok', 0, 1]);
  w.host.assertDone();
});
// The teardown root (createTeardownRoot) and its write root's fixed construction path: no option of createWriteRoot reaches it,
// and what it fixes — a teardown write transport's throttle waits, a workflow effect store of its own — is no caller's to hand in.
const writeRootModule = require('../gates/write-root.js');
const { createTeardownRoot } = writeRootModule;
const { RETRY_AFTER_CAP_MS } = require('../transport/http-client.js');
const teardownTransport = (host, http) => ({
  http, clock: host.ports.clock, entropy: host.ports.entropy, url: host.ports.url, cancel: host.ports.cancel,
  dataverseOrigin: (text) => (text.replace(/\/+$/, '') === ORIGIN ? ORIGIN : null),
  target: ORIGIN, makeError: refusal, deadlineMs: host.time.now() + 600_000_000, maxResponseBytes: 1024 * 1024,
});
function teardownWorld() {
  const host = createMemoryHost({ credentials: 'engine' });
  const inner = evidenced(host.ports.http);
  const root = createTeardownRoot({ transport: teardownTransport(host, inner.port), evidence: inner.evidence, source: { audience: 'dataverse', getToken: () => TOKEN }, barrier: createPublicationBarrier() });
  return { host, root, evidence: inner.evidence };
}
const LONG_THROTTLE = { status: 429, headers: { 'Retry-After': '600' }, body: { error: { code: '0x80072321', message: 'throttled' } } };

test('a teardown root waits a throttled delete out as the command line does — a long Retry-After for the client\'s capped wait — and sends it again; an ordinary root hands the 429 back past its budget', { timeout: 10_000 }, async () => {
  const t = teardownWorld();
  t.host.http.expect({ method: 'DELETE', path: ROW, reply: LONG_THROTTLE });
  t.host.http.expect({ method: 'DELETE', path: ROW, reply: { status: 204 } });
  const owned = t.root.own(({ client }) => settle(client.delete(`${ORIGIN}${ROW}`)));
  await until(() => sleepsOf(t.host).length === 1);
  assert.equal(sleepsOf(t.host)[0].ms, RETRY_AFTER_CAP_MS);
  await t.host.time.advance(sleepsOf(t.host)[0].ms);
  const r = await owned;
  assert.deepEqual([r.value, r.outcome.status, t.evidence.attempts().length], [204, 'ok', 2]);
  t.host.assertDone();

  const w = world();
  w.host.http.expect({ method: 'DELETE', path: ROW, reply: LONG_THROTTLE });
  w.root.connect('dataverse');
  assert.equal(await settle(w.root.views().dataverse.delete(`${ORIGIN}${ROW}`)), 429);
  assert.deepEqual([sleepsOf(w.host).length, w.evidence.attempts().length], [0, 1]);
  assert.equal((await w.root.end()).status, 'ok');
  w.host.assertDone();
});

test('an ordinary write root takes no throttle option: a part saying throttleBudget false, or one whose getter throws, is never read', { timeout: 10_000 }, async () => {
  for (const extra of [{ throttleBudget: false }, Object.defineProperty({}, 'throttleBudget', { enumerable: true, get() { throw new Error('read'); } })]) {
    const host = createMemoryHost({ credentials: 'engine' });
    const inner = evidenced(host.ports.http);
    host.http.expect({ method: 'DELETE', path: ROW, reply: LONG_THROTTLE });
    const parts = { transport: { ...teardownTransport(host, inner.port), deadlineMs: host.time.now() + 600_000 }, evidence: inner.evidence, effects: storeOf(), sources: { dataverse: { audience: 'dataverse', getToken: () => TOKEN } } };
    Object.defineProperties(parts, Object.getOwnPropertyDescriptors(extra));
    const root = createWriteRoot(parts);
    root.connect('dataverse');
    assert.equal(await settle(root.views().dataverse.delete(`${ORIGIN}${ROW}`)), 429);
    assert.deepEqual([sleepsOf(host).length, inner.evidence.attempts().length], [0, 1]);
    assert.equal((await root.end()).status, 'ok');
    host.assertDone();
  }
});

test('an ordinary write transport reads no third argument of openWriteSession: settings saying throttleBudget false, or a proxy that throws on any read, are never asked', () => {
  const host = createMemoryHost({ credentials: 'engine' });
  const { createWriteTransport } = require('../transport/run-transport.js');
  const transport = createWriteTransport({ ...teardownTransport(host, host.ports.http), getToken: () => TOKEN });
  const asked = [];
  const trap = new Proxy({}, Object.fromEntries(['get', 'has', 'getOwnPropertyDescriptor', 'ownKeys', 'getPrototypeOf'].map((k) => [k, () => { asked.push(k); throw new Error('read'); }])));
  // With no gate, the open is refused for its missing gate — not for an unbudgeted setting nor by the proxy: neither is read.
  for (const settings of [{ throttleBudget: false }, trap]) {
    assert.throws(() => transport.openWriteSession({ admitSend: () => {}, report: () => {} }, { role: 'dataverse', effects: storeOf() }, settings), /a write connection is a gated session; give the gate too/);
  }
  assert.deepEqual(asked, []);
  host.assertDone();
});

// The exported teardown transport, called as any module could call it: it serves one Dataverse connection over its own store.
test('the exported teardown write transport serves no other use: one open, the dataverse client only, over its own effect store — another role, a store or a send-once rule handed in and a second open are refused', () => {
  const host = createMemoryHost({ credentials: 'engine' });
  const { createTeardownWriteTransport } = require('../transport/run-transport.js');
  const parts = { ...teardownTransport(host, host.ports.http), getToken: () => TOKEN };
  assert.deepEqual(Object.keys(createTeardownWriteTransport(parts)), Object.keys(createWriteTransport(parts)));
  const options = { admitSend: () => {}, report: () => {} };
  for (const [write, refused] of [
    [{ role: 'command-state' }, /serves the dataverse client alone, not command-state/],
    [Object.create({ role: 'dataverse' }), /serves the dataverse client alone, not undefined/],
    [{ role: 'dataverse', effects: storeOf() }, /takes no effects: its store is its transport's own/],
    [{ role: 'dataverse', sendOnce: () => true }, /takes no sendOnce: .* it sends nothing once/],
  ]) {
    const transport = createTeardownWriteTransport(parts);
    assert.throws(() => transport.openWriteSession(options, write), refused);
    assert.throws(() => transport.openWriteSession(options, { role: 'dataverse' }), /opens one write connection; it is open already/);
  }
  // A send-once rule is refused by its key alone: a getter that throws is never run, and the refused open is spent.
  const reads = [];
  const sending = createTeardownWriteTransport(parts);
  const write = { role: 'dataverse', get sendOnce() { reads.push('sendOnce'); throw new Error('read'); } };
  assert.throws(() => sending.openWriteSession(options, write), /takes no sendOnce/);
  assert.throws(() => sending.openWriteSession(options, { role: 'dataverse' }), /open already/);
  assert.deepEqual(reads, []);
  // The dataverse client with no store is opened over the transport's own, unbudgeted: refused only for the gate this call did not give.
  const transport = createTeardownWriteTransport(parts);
  assert.throws(() => transport.openWriteSession(options, { role: 'dataverse' }), /a session outside the run's throttle budget is a gated one; give the gate too/);
  assert.throws(() => transport.openWriteSession(options, { role: 'dataverse' }), /open already/);
  host.assertDone();
});

test('a teardown root sends the delete of a workflow whose earlier change is unconfirmed; an ordinary root over a store that says so refuses it unsent', async () => {
  const path = `/api/data/v9.2/workflows(${WORKFLOW})`;
  const t = teardownWorld();
  t.host.http.expect({ method: 'DELETE', path, reply: { status: 204 } });
  const r = await t.root.own(({ client }) => settle(client.delete(`${ORIGIN}${path}`)));
  assert.deepEqual([r.value, r.outcome.status], [204, 'ok']);
  t.host.assertDone();

  const w = world({ effects: storeOf([{ token: 't1', state: 'unconfirmed', rowId: WORKFLOW }]) });
  w.root.connect('dataverse');
  const refused = await w.root.views().dataverse.delete(`${ORIGIN}${path}`).then((x) => x.status, (err) => err.message);
  assert.match(String(refused), /may have been sent and is not yet confirmed/);
  assert.equal(w.evidence.attempts().length, 0);
  await w.root.end();
  w.host.assertDone();
});

// Each teardown root's effect store is its own: the empty, frozen snapshot a root's workflow screen reads is never another root's.
// Seen at the one place the store is handed over — the screen's construction (workflow-effect-gate.js createWorkflowEffectGate) —
// by loading the run transport and the root afresh over a kit that keeps each store it is given and hands the real screen that
// store read through: every snapshot the screen takes is noted, with the request it was taken during (`during`). The module
// cache is swapped for that one load only. A store, envelope or list hoisted to module level (one for every root) is caught
// here, while nothing about it is exported; so is a screen that passes a DELETE without reading its store.
function teardownRootKeepingStores() {
  const kitPath = require.resolve('../context/workflow-effect-gate.js');
  const transportPath = require.resolve('../transport/run-transport.js');
  const rootPath = require.resolve('../gates/write-root.js');
  const real = require(kitPath);
  const saved = [kitPath, transportPath, rootPath].map((p) => require.cache[p]);
  const stores = [];
  const reads = [];
  let during = null;
  const stub = new module.constructor(kitPath, module);
  stub.filename = kitPath;
  stub.loaded = true;
  stub.exports = {
    ...real,
    createWorkflowEffectKit: (host) => {
      const kit = real.createWorkflowEffectKit(host);
      return {
        ...kit,
        createWorkflowEffectGate: (args) => {
          const { store } = args;
          stores.push(store);
          // The teardown store answers `snapshot` alone (its whole surface is asserted by the test), so this one function is
          // the store the screen is given, read through.
          const watched = Object.freeze({ snapshot: () => { const snapshot = store.snapshot(); reads.push({ store, snapshot, during }); return snapshot; } });
          return kit.createWorkflowEffectGate({ ...args, store: watched });
        },
      };
    },
  };
  require.cache[kitPath] = stub;
  delete require.cache[transportPath];
  delete require.cache[rootPath];
  try {
    return { createTeardownRoot: require(rootPath).createTeardownRoot, stores, reads, during: (request) => { during = request; } };
  } finally {
    [kitPath, transportPath, rootPath].forEach((p, i) => { require.cache[p] = saved[i]; });
  }
}

test('two teardown roots read two distinct workflow effect stores: each DELETE is screened against its own root\'s snapshot, whose envelope, workflow list and attempt list are that root\'s own, frozen and empty', async () => {
  const path = `/api/data/v9.2/workflows(${WORKFLOW})`;
  const { createTeardownRoot: freshRoot, stores, reads, during } = teardownRootKeepingStores();
  for (let i = 0; i < 2; i += 1) {
    const host = createMemoryHost({ credentials: 'engine' });
    const inner = evidenced(host.ports.http);
    const root = freshRoot({ transport: teardownTransport(host, inner.port), evidence: inner.evidence, source: { audience: 'dataverse', getToken: () => TOKEN }, barrier: createPublicationBarrier() });
    host.http.expect({ method: 'DELETE', path, reply: { status: 204 } });
    const r = await root.own(({ client }) => {
      during(i);
      return settle(client.delete(`${ORIGIN}${path}`)).finally(() => during(null));
    });
    assert.deepEqual([r.value, r.outcome.status], [204, 'ok']);
    host.assertDone();
  }
  assert.equal(stores.length, 2, 'each root\'s one connection built one workflow screen');
  const [a, b] = stores.map((store, i) => {
    assert.deepEqual(Reflect.ownKeys(store), ['snapshot'], 'a teardown store answers snapshot alone');
    // What the screen read while it screened this root's DELETE: its own store, one snapshot.
    const taken = reads.filter((read) => read.during === i);
    assert.ok(taken.length > 0, `root ${i}'s DELETE was passed without its screen reading the store`);
    assert.ok(taken.every((read) => read.store === store), `root ${i}'s DELETE was screened against another root's store`);
    const { snapshot } = taken[0];
    assert.ok(taken.every((read) => read.snapshot === snapshot), 'one store answers one snapshot');
    const { envelope } = snapshot;
    assert.equal(store.snapshot(), snapshot, 'a root\'s store answers its one snapshot');
    for (const [what, value] of [['store', store], ['snapshot', snapshot], ['envelope', envelope], ['workflow list', envelope.workflowEffects], ['attempt list', envelope.attempts]]) {
      assert.ok(Object.isFrozen(value), `a teardown root's ${what} is frozen`);
    }
    assert.deepEqual([envelope.workflowEffects, envelope.attempts], [[], []]);
    return { store, snapshot, envelope, workflowEffects: envelope.workflowEffects, attempts: envelope.attempts };
  });
  for (const key of Object.keys(a)) assert.notEqual(a[key], b[key], `two teardown roots share one ${key}`);
});

test('a teardown root is its owner alone: the module exports no teardown write root, and the root answers own and attempts only', () => {
  assert.deepEqual(Object.keys(writeRootModule).sort(), ['TEARDOWN_ROOT_CODES', 'WRITE_ROOT_CODES', 'createBuildWriteRoot', 'createTeardownRoot', 'createWriteRoot']);
  const t = teardownWorld();
  assert.deepEqual(Reflect.ownKeys(t.root).sort(), ['attempts', 'own']);
  assert.ok(Object.isFrozen(t.root));
  t.host.assertDone();
});

test('a teardown root takes its four own parts and nothing else: an effects store, a kit, storage, a send policy, a second source or a Power Apps source is refused; nothing inherited is read', () => {
  const host = createMemoryHost({ credentials: 'engine' });
  const inner = evidenced(host.ports.http);
  const base = { transport: teardownTransport(host, inner.port), evidence: inner.evidence, source: { audience: 'dataverse', getToken: () => TOKEN }, barrier: createPublicationBarrier() };
  for (const [key, value] of [['effects', storeOf()], ['dispatch', D.D_KIT], ['managedCreate', {}], ['storage', { release() {} }], ['admitSend', () => {}], ['sources', {}], [Symbol('x'), 1]]) {
    assert.throws(() => createTeardownRoot({ ...base, [key]: value }), TypeError, String(key));
  }
  assert.throws(() => createTeardownRoot({ ...base, source: { audience: 'powerapps', get: async () => ({}) } }), (e) => e.code === C.AUDIENCE_MISBOUND);
  assert.throws(() => createTeardownRoot({ ...base, barrier: undefined }), /barrier is required/);
  // A prototype's kit, storage or barrier is never a part: getters that throw are never asked, and an inherited barrier is none.
  const thrower = () => { throw new Error('an inherited part was read'); };
  const proto = Object.defineProperties({}, Object.fromEntries(['storage', 'dispatch', 'managedCreate', 'effects', 'admitSend', 'onRefused'].map((k) => [k, { get: thrower }])));
  const root = createTeardownRoot(Object.assign(Object.create(proto), base));
  assert.deepEqual(Reflect.ownKeys(root).sort(), ['attempts', 'own']);
  assert.throws(() => createTeardownRoot(Object.assign(Object.create({ barrier: base.barrier }), { ...base, barrier: undefined })), /barrier is required/);
  const transportProto = Object.defineProperties({}, Object.fromEntries(['getToken', 'onDispatch'].map((k) => [k, { get: thrower }])));
  // A second root over evidence the first bound is refused (write-root.js binds once), so this one is made over its own.
  const again = evidenced(host.ports.http);
  createTeardownRoot({ ...base, evidence: again.evidence, transport: Object.assign(Object.create(transportProto), teardownTransport(host, again.port)) });
  host.assertDone();
});
