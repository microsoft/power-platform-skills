'use strict'; // @test area=gates layer=root kind=behaviour
// The teardown root (engine/gates/teardown-root.js): one owner, one Dataverse client and nothing else of the run, the end
// claimed once and drained before the owner is answered, and a failure told by its presence.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createMemoryHost } = require('../../../engine/tests/helpers/memory-host.js');
const { offerBinding } = require('../../../engine/tests/helpers/offer-binding.js');
const { createTeardownRoot, TEARDOWN_ROOT_CODES } = require('../../../../../../plugins/model-apps/engine/gates/teardown-root.js');
const { createPublicationBarrier, createWithholdAllBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');

const ORIGIN = 'https://contoso.crm.dynamics.com';
const TOKEN = 'teardown-root-token-0123456789abcdef';
const ROW = '/api/data/v9.2/savedqueries(11111111-1111-4111-8111-111111111111)';
const OTHER = '/api/data/v9.2/savedqueries(22222222-2222-4222-8222-222222222222)';
const refusal = (code, message) => Object.assign(new Error(message), { code });
const status = (p) => p.then((res) => res.status, (e) => e.code || `${e.name}: ${e.message}`);
const until = async (ready) => { for (let i = 0; i < 200 && !ready(); i += 1) await new Promise((resolve) => setImmediate(resolve)); assert.ok(ready(), 'reached'); };

// The memory host's port with the adapter's evidence beside it (as scripts/tests/gates/write-root.test.js `evidenced`): each attempt names
// the logical send the bound reader answers for its call (helpers/offer-binding.js). `hold`, when given, holds each reply until
// the promise it returns settles: a send that left and is still in flight.
function world({ hold = null, cancel = null, barrier = createPublicationBarrier(), shape = (transport) => transport } = {}) {
  const host = createMemoryHost({ credentials: 'engine' });
  const attempts = [];
  const binding = offerBinding();
  const port = {
    ...host.ports.http,
    send: (call) => {
      const offer = binding.offerOf(call);
      const sent = host.ports.http.send(call);
      attempts.push(Object.freeze({ method: call.method, offer, accepted: true, delivery: 'flushed' }));
      return hold ? sent.then((res) => hold(call).then(() => res)) : sent;
    },
  };
  const transport = {
    http: port, clock: host.ports.clock, entropy: host.ports.entropy, url: host.ports.url, cancel: cancel || host.ports.cancel,
    dataverseOrigin: (text) => (text.replace(/\/+$/, '') === ORIGIN ? ORIGIN : null),
    target: ORIGIN, makeError: refusal, deadlineMs: host.time.now() + 600_000, maxResponseBytes: 1024 * 1024,
  };
  const root = createTeardownRoot({
    transport: shape(transport), evidence: { covers: (h) => h === port, attempts: () => attempts.slice(), offers: binding.offers },
    source: { audience: 'dataverse', getToken: () => TOKEN }, barrier,
  });
  return { host, root, port, evidence: { covers: (h) => h === port, attempts: () => attempts.slice(), offers: binding.offers } };
}

// Every object reachable from `start` through own properties (functions included, their own properties walked too).
function reachable(start) {
  const seen = new Set();
  const stack = [start];
  while (stack.length) {
    const value = stack.pop();
    if (value === null || (typeof value !== 'object' && typeof value !== 'function') || seen.has(value)) continue;
    seen.add(value);
    for (const key of Reflect.ownKeys(value)) {
      const d = Object.getOwnPropertyDescriptor(value, key);
      if (d && 'value' in d) stack.push(d.value);
    }
  }
  return [...seen];
}

// A getter that answers once and throws when read again.
function readOnce(value, reads, name) {
  return { enumerable: true, get() { reads.push(name); if (reads.filter((n) => n === name).length > 1) throw new Error(`${name} read twice`); return value; } };
}

test('what is handed in is read once: the transport\'s makeError, and the thrown of a box handed to settle — twice — are each read once', async () => {
  const reads = [];
  const w = world({ shape: ({ makeError, ...rest }) => Object.defineProperty(rest, 'makeError', readOnce(makeError, reads, 'makeError')) });
  w.host.http.expect({ method: 'DELETE', path: ROW, reply: { status: 204 } });
  const failure = new Error('planted: the work failed');
  const box = Object.defineProperty({}, 'thrown', readOnce(failure, reads, 'thrown'));
  const out = await w.root.own(async ({ client, settle }) => {
    await status(client.delete(`${ORIGIN}${ROW}`));
    const first = settle(box);
    assert.equal(settle(box), first, 'one end, claimed by the first settle');
    return 'done';
  });
  await assert.rejects(w.root.own(() => 'again'), { code: TEARDOWN_ROOT_CODES.OWNED });
  assert.deepEqual([out.value, out.outcome.status, out.outcome.error], ['done', 'failed', failure]);
  assert.deepEqual(reads, ['makeError', 'thrown']);
  w.host.assertDone();
});

test('the owner is handed one Dataverse client and its settle, nothing else of the run: no root, run, barrier, token or end is reachable from them', async () => {
  const barrier = createPublicationBarrier();
  const w = world({ barrier });
  w.host.http.expect({ method: 'DELETE', path: ROW, headers: { authorization: `Bearer ${TOKEN}` }, reply: { status: 204 } });
  let handed = null;
  const out = await w.root.own(async (arg) => {
    handed = arg;
    return status(arg.client.delete(`${ORIGIN}${ROW}`));
  });
  assert.deepEqual(Object.keys(handed).sort(), ['client', 'settle']);
  assert.ok(Object.isFrozen(handed));
  const objects = reachable(handed);
  assert.ok(!objects.includes(barrier), 'the barrier is not reachable');
  const named = objects.flatMap((o) => Reflect.ownKeys(o)).filter((k) => ['connect', 'views', 'spawn', 'end', 'run', 'bindPublicationBarrier', 'own', 'getToken', 'openWriteSession', 'claimGateIssuer'].includes(k));
  assert.deepEqual(named, []);
  assert.ok(!objects.some((o) => typeof o === 'string' && o.includes(TOKEN)));
  assert.deepEqual([out.value, out.failed, out.error, out.outcome.status], [204, false, null, 'ok']);
  assert.equal(w.root.attempts().length, 1);
  w.host.assertDone();
});

test('a teardown root has one owner: a second own, or an own with no function, is refused and sends nothing', async () => {
  const w = world();
  await assert.rejects(w.root.own(), TypeError);
  assert.equal((await w.root.own(async () => 'first')).value, 'first');
  await assert.rejects(w.root.own(async () => 'second'), (e) => e.code === TEARDOWN_ROOT_CODES.OWNED);
  assert.equal(w.root.attempts().length, 0);
  w.host.assertDone();
});

// THE IDENTITY OF EACH LOGICAL SEND on a teardown root (write-root.js `framed`, `take`), as on every write root: the root binds
// the evidence's reader as the last step of being made, after its owner (the root's façade) is made and frozen — so an owner that
// could not be made leaves the evidence unbound — and each attempt through the owner's client names its own send, while one sent
// on the port beside the root names none (`offer` null: no root named it).
test('a teardown root names each send: two deletes, two distinct offers; a send beside the root names none; an owner that could not be made leaves the evidence unbound for the next root', async () => {
  const host = createMemoryHost({ credentials: 'engine' });
  const binding = offerBinding();
  const attempts = [];
  const port = { ...host.ports.http, send: (call) => { attempts.push({ path: new URL(call.url).pathname, offer: binding.offerOf(call) }); return host.ports.http.send(call); } };
  const transport = {
    http: port, clock: host.ports.clock, entropy: host.ports.entropy, url: host.ports.url, cancel: host.ports.cancel,
    dataverseOrigin: () => ORIGIN, target: ORIGIN, makeError: refusal, deadlineMs: host.time.now() + 600_000, maxResponseBytes: 1024 * 1024,
  };
  const evidence = { covers: (h) => h === port, attempts: () => attempts.slice(), offers: binding.offers };
  const parts = () => ({ transport, evidence, source: { audience: 'dataverse', getToken: () => TOKEN }, barrier: createPublicationBarrier() });
  const freeze = Object.freeze;
  const planted = new Error('owner not made');
  Object.freeze = (o) => {
    if (o !== null && typeof o === 'object' && Object.hasOwn(o, 'own') && Object.hasOwn(o, 'attempts')) { Object.freeze = freeze; throw planted; }
    return freeze(o);
  };
  try {
    assert.throws(() => createTeardownRoot(parts()), (e) => e === planted);
  } finally {
    Object.freeze = freeze;
  }
  const root = createTeardownRoot(parts());
  assert.throws(() => createTeardownRoot(parts()), (e) => e.code === 'WRITE_EVIDENCE_UNREPORTED');
  host.http.expect({ method: 'DELETE', path: ROW, reply: { status: 204 } });
  host.http.expect({ method: 'DELETE', path: OTHER, reply: { status: 204 } });
  host.http.expect({ method: 'POST', path: '/api/data/v9.2/x', body: { beside: true }, reply: { status: 204 } });
  const out = await root.own(async ({ client }) => [await status(client.delete(`${ORIGIN}${ROW}`)), await status(client.delete(`${ORIGIN}${OTHER}`))]);
  assert.deepEqual([out.value, out.outcome.status], [[204, 204], 'ok']);
  await port.send({ method: 'POST', url: `${ORIGIN}/api/data/v9.2/x`, headers: { 'Content-Type': 'application/json' }, body: new TextEncoder().encode('{"beside":true}'), audience: 'dataverse', cancel: host.ports.cancel, deadlineMs: host.time.now() + 60_000, maxResponseBytes: 1024 });
  const [first, second, beside] = root.attempts().map((a) => a.offer);
  assert.ok(first !== null && second !== null && first !== second, 'each send through the owner names its own');
  assert.equal(beside, null);
  host.assertDone();
});

test('the owner is answered only once the end drained: a delete still in flight when the work returned has settled, and its client is closed after', async () => {
  const order = [];
  let release = null;
  const w = world({ hold: () => new Promise((resolve) => { release = () => { order.push('reply'); resolve(); }; }) });
  w.host.http.expect({ method: 'DELETE', path: ROW, reply: { status: 204 } });
  let client = null;
  const owning = w.root.own(async (arg) => {
    client = arg.client;
    arg.client.delete(`${ORIGIN}${ROW}`).then(() => order.push('deleted'));
    return 'returned';
  });
  await until(() => release !== null);
  setImmediate(() => release());
  const out = await owning;
  order.push('answered');
  assert.deepEqual(order, ['reply', 'deleted', 'answered']);
  assert.equal(out.outcome.status, 'ok');
  assert.equal(typeof await status(client.delete(`${ORIGIN}${OTHER}`)), 'string');
  assert.equal(w.root.attempts().length, 1);
  w.host.assertDone();
});

test('a delete the work left in flight that the end cuts fails the end, beside the work\'s own value: with no answer it may have been applied; proven unsent, it was not, and the delete is still not done', async () => {
  const r = {};
  // The Node adapter abandons a request once its session closes (the end's close): one it had not handed to the connection yet as
  // not sent, one it had as no answer (scripts/host/node/http.js); the memory port is told so by hand. A port that rejects is no
  // answer too. Neither is sent again: one physical attempt each.
  for (const [how, cutWith] of [['no-answer', (resolve) => resolve({ kind: 'no-answer', cause: 'cancelled', phase: 'before-headers' })], ['a rejection', (resolve, reject) => reject(new Error('cut'))],
    ['not-sent', (resolve) => resolve({ kind: 'not-sent', cause: 'cancelled' })]]) {
    let sends = 0;
    let cut = null;
    const host = createMemoryHost({ credentials: 'engine' });
    const port = { ...host.ports.http, send: () => { sends += 1; return new Promise((resolve, reject) => { cut = () => cutWith(resolve, reject); }); } };
    const transport = {
      http: port, clock: host.ports.clock, entropy: host.ports.entropy, url: host.ports.url, cancel: host.ports.cancel,
      dataverseOrigin: () => ORIGIN, target: ORIGIN, makeError: refusal, deadlineMs: host.time.now() + 600_000, maxResponseBytes: 1024 * 1024,
    };
    const root = createTeardownRoot({ transport, evidence: { covers: (h) => h === port, attempts: () => [], offers: offerBinding().offers }, source: { audience: 'dataverse', getToken: () => TOKEN }, barrier: createPublicationBarrier() });
    const owning = root.own(async ({ client }) => {
      client.delete(`${ORIGIN}${ROW}`).catch(() => {});
      await until(() => cut !== null);
      return 'returned';
    });
    setImmediate(() => cut());
    const out = await owning;
    r[how] = [out.value, out.failed, out.outcome.status, out.outcome.cleanup.map((c) => [c.step, c.error.code, c.error.message]), sends];
    host.assertDone();
  }
  const failed = (words) => ['returned', false, 'failed', [['drain', 'WRITE_CLEANUP_FAILED', words]], 1];
  const unknown = failed('a write still in flight when the write operation ended had no answer: it may have been applied — check before retrying');
  assert.deepEqual(r, { 'no-answer': unknown, 'a rejection': unknown, 'not-sent': failed('a write still waiting to be sent when the write operation ended was not sent: the work it was for is not done') });
});

test('the owner may settle first: the end is claimed once, its outcome is the one own answers, and nothing is sent after it', async () => {
  const w = world();
  w.host.http.expect({ method: 'DELETE', path: ROW, reply: { status: 204 } });
  let early = null;
  let late = null;
  const out = await w.root.own(async ({ client, settle }) => {
    assert.equal(await status(client.delete(`${ORIGIN}${ROW}`)), 204);
    early = await settle();
    late = await status(client.delete(`${ORIGIN}${OTHER}`));
    assert.equal(await settle({ thrown: new Error('ignored') }), early);
    return 'done';
  });
  assert.equal(out.outcome, early);
  assert.equal(early.status, 'ok');
  assert.equal(late, 'gate-scope-refused');
  assert.equal(w.root.attempts().length, 1);
  w.host.assertDone();
});

test('a failure is told by its presence: work that throws nothing fails the end with an Error whose cause is what was thrown; a thrown error is the outcome\'s own', async () => {
  const a = world();
  const quiet = await a.root.own(async () => { throw undefined; });
  assert.equal(quiet.failed, true);
  assert.equal(quiet.error, undefined);
  assert.equal(quiet.outcome.status, 'failed');
  assert.ok(quiet.outcome.error instanceof Error);
  assert.ok(Object.hasOwn(quiet.outcome.error, 'cause') && quiet.outcome.error.cause === undefined);
  const b = world();
  const boom = new Error('the delete failed');
  const loud = await b.root.own(async () => { throw boom; });
  assert.deepEqual([loud.failed, loud.error, loud.outcome.status, loud.outcome.error], [true, boom, 'failed', boom]);
  a.host.assertDone();
  b.host.assertDone();
});

test('an end whose clean-up fails is a failed outcome even when the work did not throw: a session that cannot unsubscribe from the cancel signal', async () => {
  const host = createMemoryHost({ credentials: 'engine' });
  const signal = host.ports.cancel;
  const cancel = Object.freeze({ isCancelled: () => signal.isCancelled(), subscribe: (fn) => { signal.subscribe(fn); return () => { throw new Error('unsubscribe failed'); }; } });
  const w = world({ cancel });
  const out = await w.root.own(async () => 'done');
  assert.deepEqual([out.value, out.failed, out.outcome.status], ['done', false, 'failed']);
  assert.ok(out.outcome.cleanup.length >= 1);
  w.host.assertDone();
});

test('the invocation cancelled while the teardown runs: nothing new is sent, the delete in flight is drained, and the end is answered', async () => {
  let release = null;
  const w = world({ hold: () => new Promise((resolve) => { release = resolve; }) });
  w.host.http.expect({ method: 'DELETE', path: ROW, reply: { status: 204 } });
  const out = await w.root.own(async ({ client }) => {
    const first = status(client.delete(`${ORIGIN}${ROW}`));
    await until(() => release !== null);
    w.host.cancel();
    const second = await status(client.delete(`${ORIGIN}${OTHER}`));
    release();
    return [await first, second];
  });
  assert.equal(out.value[1], 'SESSION_CLOSED');
  assert.equal(w.root.attempts().length, 1);
  assert.equal(out.outcome.status, 'ok');
  w.host.assertDone();
});

test('a teardown root is made over the Dataverse credential only and the barrier the host made: a missing barrier or a Power Apps source is refused before anything is sent', () => {
  const host = createMemoryHost({ credentials: 'engine' });
  const port = { ...host.ports.http };
  const transport = {
    http: port, clock: host.ports.clock, entropy: host.ports.entropy, url: host.ports.url, cancel: host.ports.cancel,
    dataverseOrigin: () => ORIGIN, target: ORIGIN, makeError: refusal, deadlineMs: host.time.now() + 600_000, maxResponseBytes: 1024 * 1024,
  };
  const evidence = { covers: (h) => h === port, attempts: () => [], offers: offerBinding().offers };
  assert.throws(() => createTeardownRoot({ transport, evidence, source: { audience: 'dataverse', getToken: () => TOKEN } }), /barrier is required/);
  assert.throws(() => createTeardownRoot({ transport, evidence, source: { audience: 'powerapps', get: async () => ({}) }, barrier: createPublicationBarrier() }), (e) => e.code === 'WRITE_AUDIENCE_MISBOUND');
  host.assertDone();
});

// ---- the publication barrier the host hands the root: bound to its one connection, at the dispatch of every attempt ----

const API = '/api/data/v9.2';
const publishXml = (xml) => ({ ParameterXml: `<importexportxml>${xml}</importexportxml>` });
const BATCH_ID = 'batch_teardown_0c0c0c0c-0000-4000-8000-000000000001';
const batchOf = (...parts) => [
  ...parts.flatMap((p) => [`--${BATCH_ID}`, 'Content-Type: application/http', 'Content-Transfer-Encoding: binary', '', ...p, '']),
  `--${BATCH_ID}--`, '',
].join('\r\n');
const BATCH_HEADERS = { headers: { 'Content-Type': `multipart/mixed;boundary=${BATCH_ID}` } };
const codeOf = (body) => { try { const b = typeof body === 'string' ? JSON.parse(body) : body; return b && b.error ? b.error.code : null; } catch { return null; } };
const answerOf = (p) => p.then((res) => [res.status, codeOf(res.body)], (e) => [e.code || e.message, null]);
const sayingOf = (p) => p.then((res) => { try { return (typeof res.body === 'string' ? JSON.parse(res.body) : res.body).error.message; } catch { return null; } }, (e) => e.message);
const WITHHELD = 'the record of managed changes that may be pending could not be read';

test('a barrier that withholds everything, bound to the root: a PublishXml of tables and a dashboard is the evidenced whole cut, a publish of everything, a batch that publishes and an unreadable publish are withheld unsent — a delete and a delete-only batch are sent', async () => {
  const barrier = createWithholdAllBarrier(WITHHELD);
  // Asking whether a table is blocked reports nothing: only a publish the barrier met is in its report.
  assert.equal(barrier.blocks('contoso_item'), true);
  assert.deepEqual(barrier.withheld(), []);
  const w = world({ barrier });
  const deleteBatch = batchOf([`DELETE ${API}/savedqueries(11111111-1111-4111-8111-111111111111) HTTP/1.1`, '']);
  w.host.http.expect({ method: 'DELETE', path: ROW, reply: { status: 204 } });
  w.host.http.expect({ method: 'POST', path: `${API}/$batch`, body: deleteBatch, reply: { status: 200, headers: { 'Content-Type': 'multipart/mixed; boundary=batchresponse_r' }, body: '--batchresponse_r--\r\n' } });
  const out = await w.root.own(async ({ client }) => ({
    whole: await answerOf(client.post(`${ORIGIN}${API}/PublishXml`, publishXml('<entities><entity>contoso_item</entity><entity>account</entity></entities><dashboards><dashboard>33333333-3333-4333-8333-333333333333</dashboard></dashboards>'))),
    all: await answerOf(client.post(`${ORIGIN}${API}/PublishAllXml`, {})),
    batch: await answerOf(client.postRaw(`${ORIGIN}${API}/$batch`, batchOf([`POST ${API}/PublishXml HTTP/1.1`, 'Content-Type: application/json', '', JSON.stringify(publishXml('<entities><entity>contoso_item</entity></entities>'))]), BATCH_HEADERS)),
    unreadable: await answerOf(client.postRaw(`${ORIGIN}${API}/PublishXml`, 'not json', { headers: { 'Content-Type': 'application/json' } })),
    deleted: await answerOf(client.delete(`${ORIGIN}${ROW}`)),
    deleteBatch: await answerOf(client.postRaw(`${ORIGIN}${API}/$batch`, deleteBatch, BATCH_HEADERS)),
  }));
  assert.equal(out.failed, false, out.error && out.error.stack);
  assert.deepEqual(out.value, {
    whole: [204, null], all: [409, 'publication-withheld'], batch: [409, 'publication-withheld'], unreadable: [409, 'publication-withheld'],
    deleted: [204, null], deleteBatch: [200, null],
  });
  assert.equal(w.root.attempts().length, 2);
  assert.equal(out.outcome.status, 'ok');
  // The cut publish is what the report holds: each table and the dashboard it named, under the one reason, skipped by the publish.
  const AT_SEND = 'publish request (checked when sent)';
  assert.deepEqual(barrier.withheld(), [
    { table: 'contoso_item', blockedBy: [WITHHELD], skipped: [AT_SEND] },
    { table: 'account', blockedBy: [WITHHELD], skipped: [AT_SEND] },
    { dashboard: '33333333-3333-4333-8333-333333333333', blockedBy: [WITHHELD], skipped: [AT_SEND] },
  ]);
  w.host.assertDone();
});

// Under a withhold-all barrier a `$batch` is read part by part (host/withhold-all-batch.js): only a batch every part of which is
// proved to publish no table or dashboard is sent. Each refusal is one the gate admits for its kind (engine/gates/leave-loop.js
// WITHHELD): a batch names the tables it publishes, and none when it cannot tell — the empty slot, a declared difference that
// a maker reads only for names that are genuinely unknown.
test('a barrier that withholds everything reads every part of a batch: a publish of everything, an unreadable publish, a ParameterXml that is not XML and a table beside other targets are withheld unsent; a reset batch of PATCH parts is sent', async () => {
  const w = world({ barrier: createWithholdAllBarrier(WITHHELD) });
  const post = (target, body) => [`POST ${API}/${target} HTTP/1.1`, 'Content-Type: application/json', '', body];
  const resetBatch = batchOf([`PATCH ${API}/savedqueries(11111111-1111-4111-8111-111111111111) HTTP/1.1`, 'Content-Type: application/json', '', '{"layoutxml":"<grid/>"}']);
  w.host.http.expect({ method: 'POST', path: `${API}/$batch`, body: resetBatch, reply: { status: 200, headers: { 'Content-Type': 'multipart/mixed; boundary=batchresponse_r' }, body: '--batchresponse_r--\r\n' } });
  const sendBatch = (text, headers = BATCH_HEADERS) => (client) => client.postRaw(`${ORIGIN}${API}/$batch`, text, headers);
  const cases = {
    everything: sendBatch(batchOf(post('PublishAllXml', '{}'))),
    unreadablePart: sendBatch(batchOf(post('PublishXml', 'not json'))),
    notXml: sendBatch(batchOf(post('PublishXml', JSON.stringify({ ParameterXml: '<' })))),
    tableBesideOther: sendBatch(batchOf(post('PublishXml', JSON.stringify(publishXml('<entities><entity>contoso_item</entity></entities><webresources><webresource>{33333333-3333-4333-8333-333333333333}</webresource></webresources>'))))),
    nested: sendBatch(batchOf(post('$batch', ''))),
    noBoundary: sendBatch(batchOf(post('PublishXml', '{}')), { headers: { 'Content-Type': 'multipart/mixed' } }),
    topLevelNotXml: (client) => client.post(`${ORIGIN}${API}/PublishXml`, { ParameterXml: '<' }),
  };
  const said = {};
  const out = await w.root.own(async ({ client }) => {
    const answers = {};
    for (const [name, send] of Object.entries(cases)) {
      answers[name] = await answerOf(send(client));
      said[name] = await sayingOf(send(client));
    }
    answers.reset = await answerOf(client.postRaw(`${ORIGIN}${API}/$batch`, resetBatch, BATCH_HEADERS));
    return answers;
  });
  assert.equal(out.failed, false, out.error && out.error.stack);
  const refused = [409, 'publication-withheld'];
  assert.deepEqual(out.value, { everything: refused, unreadablePart: refused, notXml: refused, tableBesideOther: refused, nested: refused, noBoundary: refused, topLevelNotXml: refused, reset: [200, null] });
  assert.equal(w.root.attempts().length, 1, 'only the reset batch was sent');
  const unknown = 'a batch that publishes  was not sent: the publish of those tables is withheld in this run';
  assert.deepEqual(said, {
    everything: unknown, unreadablePart: unknown, notXml: unknown, nested: unknown, noBoundary: unknown,
    tableBesideOther: unknown,
    topLevelNotXml: 'a publish request that could not be read was not sent: the publish of  is withheld in this run',
  });
  w.host.assertDone();
});

// One bounded reading of a publish under a withhold-all barrier (host/withhold-all-batch.js), the same alone and as a batch part:
// a spelling of a target the plugin's writers never send (`<entity >`, a CDATA name, a list of another kind) is not a smaller set
// of names but a publish not read, so it is refused unsent, never forwarded because no `<entity>` was matched. So is anything
// past the bounds: the gate's budget for one ParameterXml, three elements deep, the batch's text and its parts.
test('a barrier that withholds everything reads each publish structurally and within bounds: other spellings of a target, an unclassifiable document and anything past a bound are refused with zero attempts, alone and as a batch part', async () => {
  const w = world({ barrier: createWithholdAllBarrier(WITHHELD) });
  const post = (target, body) => [`POST ${API}/${target} HTTP/1.1`, 'Content-Type: application/json', '', body];
  const docs = {
    spacedTag: '<importexportxml><entities><entity >contoso_item</entity></entities></importexportxml>',
    cdataName: '<importexportxml><entities><entity><![CDATA[contoso_item]]></entity></entities></importexportxml>',
    otherList: '<importexportxml><appmodules><appmodule>contoso_app</appmodule></appmodules></importexportxml>',
    pastDepth: '<importexportxml><entities><entity><name/></entity></entities></importexportxml>',
    pastBudget: `<importexportxml>${'<nodes/>'.repeat(32_769)}<entities><entity>contoso_item</entity></entities></importexportxml>`,
    escapedLt: '&lt;',
  };
  const out = await w.root.own(async ({ client }) => {
    const alone = {};
    const parts = {};
    const said = {};
    for (const [name, xml] of Object.entries(docs)) {
      alone[name] = await answerOf(client.post(`${ORIGIN}${API}/PublishXml`, { ParameterXml: xml }));
      parts[name] = await answerOf(client.postRaw(`${ORIGIN}${API}/$batch`, batchOf(post('PublishXml', JSON.stringify({ ParameterXml: xml }))), BATCH_HEADERS));
      said[name] = await sayingOf(client.postRaw(`${ORIGIN}${API}/$batch`, batchOf(post('PublishXml', JSON.stringify({ ParameterXml: xml }))), BATCH_HEADERS));
    }
    // 1,025 `<entity` openings, each written as a JSON escape: none in the part's text, past the gate's budget once parsed.
    const escaped = `{"ParameterXml":"<importexportxml><entities>${'\\u003centity>t\\u003c/entity>'.repeat(1025)}</entities></importexportxml>"}`;
    said.pastOpenings = await sayingOf(client.postRaw(`${ORIGIN}${API}/$batch`, batchOf(post('PublishXml', escaped)), BATCH_HEADERS));
    return { alone, parts, said };
  });
  assert.equal(out.failed, false, out.error && out.error.stack);
  const refused = [409, 'publication-withheld'];
  const unknown = 'a batch that publishes  was not sent: the publish of those tables is withheld in this run';
  for (const name of Object.keys(docs)) {
    assert.deepEqual(out.value.parts[name], refused, `${name} as a batch part`);
    assert.equal(out.value.said[name], unknown, `${name} as a batch part`);
    // Past the budget, the gate's own reading refuses a lone PublishXml before the barrier is asked (dispatch-facets.js step 1).
    if (name !== 'pastBudget') assert.deepEqual(out.value.alone[name], refused, `${name} alone`);
  }
  assert.equal(out.value.said.pastOpenings, unknown);
  assert.equal(out.value.alone.pastBudget[1], null);
  assert.notEqual(out.value.alone.pastBudget[0], 204);
  assert.equal(w.root.attempts().length, 0, 'nothing was sent');
  w.host.assertDone();
});

test('a barrier that withholds everything reads a batch only whole and within bounds: an unclosed batch, a change set inside a change set, a PublishAllXml by a Content-ID reference, past the text or part bound are refused with zero attempts; a mixed-line-end change set of writes that publish nothing, and a publish that names nothing, are sent', async () => {
  const { MAX_BATCH_TEXT, MAX_BATCH_PARTS } = require('../../../../../../plugins/model-apps/engine/gates/withhold-all-batch.js');
  const w = world({ barrier: createWithholdAllBarrier(WITHHELD) });
  const CS = 'changeset_0c0c0c0c-0000-4000-8000-000000000002';
  const patch = (n) => [`PATCH ${API}/savedqueries(11111111-1111-4111-8111-11111111111${n % 10}) HTTP/1.1`, 'Content-Type: application/json', '', '{"layoutxml":"<grid/>"}'];
  // A change set as one part of the batch, its own parts given as lines; `eol` joins the change set's own lines.
  const changeSet = (parts, eol = '\r\n') => [
    `--${BATCH_ID}`, `Content-Type: multipart/mixed;boundary=${CS}`, '',
    [...parts.flatMap((p, i) => [`--${CS}`, 'Content-Type: application/http', 'Content-Transfer-Encoding: binary', `Content-ID: ${i + 1}`, '', ...p, '']), `--${CS}--`].join(eol),
    `--${BATCH_ID}--`, '',
  ].join('\r\n');
  const passing = changeSet([patch(1), patch(2)], '\n').replace(`Content-ID: 2\n`, 'Content-ID: 2\r\n');
  const emptyPublish = '<importexportxml><nodes/></importexportxml>';
  w.host.http.expect({ method: 'POST', path: `${API}/$batch`, body: passing, reply: { status: 200, headers: { 'Content-Type': 'multipart/mixed; boundary=batchresponse_r' }, body: '--batchresponse_r--\r\n' } });
  w.host.http.expect({ method: 'POST', path: `${API}/PublishXml`, body: { ParameterXml: emptyPublish }, reply: { status: 204 } });
  const nested = [
    `--${BATCH_ID}`, `Content-Type: multipart/mixed;boundary=${CS}`, '',
    `--${CS}`, 'Content-Type: multipart/mixed;boundary=changeset_inner', '', '--changeset_inner', 'Content-Type: application/http', '', ...patch(1), '--changeset_inner--', `--${CS}--`,
    `--${BATCH_ID}--`, '',
  ].join('\r\n');
  const cases = {
    unclosed: batchOf(patch(1)).replace(`--${BATCH_ID}--\r\n`, ''),
    nestedChangeSet: nested,
    publishAllByReference: changeSet([[`POST ${API}/accounts HTTP/1.1`, 'Content-Type: application/json', '', '{}'], ['POST $1/PublishAllXml HTTP/1.1', 'Content-Type: application/json', '', '{}']], '\n').replace('Content-ID: 2\n', 'Content-ID: 2\r\n'),
    pastText: batchOf([...patch(1).slice(0, 3), `{"layoutxml":"${'x'.repeat(MAX_BATCH_TEXT)}"}`]),
    pastParts: batchOf(...Array.from({ length: MAX_BATCH_PARTS + 1 }, (_, i) => patch(i))),
  };
  const out = await w.root.own(async ({ client }) => {
    const answers = {};
    for (const [name, text] of Object.entries(cases)) answers[name] = await answerOf(client.postRaw(`${ORIGIN}${API}/$batch`, text, BATCH_HEADERS));
    answers.passing = await answerOf(client.postRaw(`${ORIGIN}${API}/$batch`, passing, BATCH_HEADERS));
    answers.emptyPublish = await answerOf(client.post(`${ORIGIN}${API}/PublishXml`, { ParameterXml: emptyPublish }));
    return answers;
  });
  assert.equal(out.failed, false, out.error && out.error.stack);
  const refused = [409, 'publication-withheld'];
  assert.deepEqual(out.value, {
    unclosed: refused, nestedChangeSet: refused, publishAllByReference: refused, pastText: refused, pastParts: refused,
    passing: [200, null], emptyPublish: [204, null],
  });
  assert.equal(w.root.attempts().length, 2, 'only the change set of writes and the empty publish were sent');
  w.host.assertDone();
});

// A withhold-all screen counts the elements of every publish it reads before walking any (withhold-all-batch.js
// MAX_XML_ELEMENTS), so its work is bounded by that count: one past the bound, alone or summed over a batch's parts, is
// refused unsent; at the bound it is read.
test('a barrier that withholds everything walks at most its element bound per screen: a publish of one element more, alone or summed over a batch\'s parts, is refused with zero attempts; at the bound it is read and sent', async () => {
  const { MAX_XML_ELEMENTS } = require('../../../../../../plugins/model-apps/engine/gates/withhold-all-batch.js');
  const w = world({ barrier: createWithholdAllBarrier(WITHHELD) });
  const post = (xml) => [`POST ${API}/PublishXml HTTP/1.1`, 'Content-Type: application/json', '', JSON.stringify({ ParameterXml: xml })];
  // A document of `n` elements that publishes nothing: the root and n - 1 empty containers.
  const wide = (n) => `<importexportxml>${'<nodes/>'.repeat(n - 1)}</importexportxml>`;
  const half = MAX_XML_ELEMENTS / 2;
  const atBound = batchOf(post(wide(half)), post(wide(half)));
  w.host.http.expect({ method: 'POST', path: `${API}/PublishXml`, body: { ParameterXml: wide(MAX_XML_ELEMENTS) }, reply: { status: 204 } });
  w.host.http.expect({ method: 'POST', path: `${API}/$batch`, body: atBound, reply: { status: 200, headers: { 'Content-Type': 'multipart/mixed; boundary=batchresponse_r' }, body: '--batchresponse_r--\r\n' } });
  const out = await w.root.own(async ({ client }) => ({
    alonePast: await answerOf(client.post(`${ORIGIN}${API}/PublishXml`, { ParameterXml: wide(MAX_XML_ELEMENTS + 1) })),
    partsPast: await answerOf(client.postRaw(`${ORIGIN}${API}/$batch`, batchOf(post(wide(half)), post(wide(half + 1))), BATCH_HEADERS)),
    widePart: await answerOf(client.postRaw(`${ORIGIN}${API}/$batch`, batchOf(post(wide(8000))), BATCH_HEADERS)),
    aloneAt: await answerOf(client.post(`${ORIGIN}${API}/PublishXml`, { ParameterXml: wide(MAX_XML_ELEMENTS) })),
    partsAt: await answerOf(client.postRaw(`${ORIGIN}${API}/$batch`, atBound, BATCH_HEADERS)),
  }));
  assert.equal(out.failed, false, out.error && out.error.stack);
  const refused = [409, 'publication-withheld'];
  // Alone, the gate read it first as publishing nothing, so the barrier's refusal to read it is a disagreement it refuses unsent.
  assert.deepEqual(out.value, { alonePast: ['gate-scope-refused', null], partsPast: refused, widePart: refused, aloneAt: [204, null], partsAt: [200, null] });
  assert.equal(w.root.attempts().length, 2, 'only the two publishes at the bound were sent');
  w.host.assertDone();
});

// The strict reader stops at the depth a ParameterXml may have (publish-request.js parameterTargets `maxDepth: 3`): a part
// nested deeper is refused at its fourth level, never read to its end. Watched at the reader, by a fresh load of the modules
// over a spy, since every outcome through the root is the same refusal either way.
test('a barrier that withholds everything stops reading a nested publish at its fourth level: the strict reader refuses it there, not after reading it whole', () => {
  const strict = require.cache[require.resolve('../../../../../../plugins/model-apps/engine/codec/strict-xml.js')];
  // The screen's own module too: it holds the reference to publish-request.js the spy replaces. The screen is made from it as its Node
  // binding (scripts/host/withhold-all-batch.js) makes it, over the library's URL port (scripts/host/withhold-all-batch-ports.js).
  const fresh = [require.resolve('../../../../../../plugins/model-apps/engine/gates/publish-request.js'), require.resolve('../../../../../../plugins/model-apps/engine/gates/withhold-all-batch.js')];
  const kept = fresh.map((p) => require.cache[p]);
  const real = strict.exports;
  const reads = [];
  let screen;
  try {
    strict.exports = { ...real, readXmlElements: (...args) => { const r = real.readXmlElements(...args); reads.push(r.ok ? 'read whole' : r.detail); return r; } };
    for (const p of fresh) delete require.cache[p];
    ({ screenWithheldAll: screen } = require('../../../../../../plugins/model-apps/engine/gates/withhold-all-batch.js').makeWithholdAllBatch({ url: require('../../../../../../plugins/model-apps/scripts/host/withhold-all-batch-ports.js').url }));
  } finally {
    strict.exports = real;
    fresh.forEach((p, i) => { require.cache[p] = kept[i]; });
  }
  const deep = `<importexportxml><entities><entity>${'<a>'.repeat(200)}${'</a>'.repeat(200)}</entity></entities></importexportxml>`;
  const part = [`POST ${API}/PublishXml HTTP/1.1`, 'Content-Type: application/json', '', JSON.stringify({ ParameterXml: deep })];
  const kinds = { isPublishAll: () => false, isPublishXml: (p) => /\/publishxml$/i.test(p), withhold: (t) => t };
  const answer = screen({ body: batchOf(part), headers: BATCH_HEADERS.headers }, true, () => [], kinds);
  assert.equal(answer.answer && answer.answer.statusCode, 409);
  assert.equal(reads.length, 1);
  assert.match(reads[0], /^elements nested more than 3 levels deep, at /);
});

// The engine's hand-off never trims a prepared call (final-leave.js `sealed`): a PublishXml that names a held table beside an
// unheld one is refused unsent where the command line's gate sends it trimmed. A teardown never sends one: its holds are read
// once, before it starts, and its reset publishes ask the barrier per table first (engine/teardown/reset-publishes.js settleDeferredResetPublishes), so a held table is
// never in a publish it prepares. Pinned here so a change to either side is seen.
test('the persisted holds\' barrier, bound to the root: a publish of only the held table is the whole cut, unsent; one that also names an unheld table is refused unsent, not trimmed; an unheld table\'s publish is sent', async () => {
  const barrier = createPublicationBarrier();
  barrier.hold('held-1', [{ type: 'table', table: 'contoso_item' }], [], 'a managed view that may be pending');
  const w = world({ barrier });
  w.host.http.expect({ method: 'POST', path: `${API}/PublishXml`, body: publishXml('<entities><entity>account</entity></entities>'), reply: { status: 204 } });
  const out = await w.root.own(async ({ client }) => [
    await answerOf(client.post(`${ORIGIN}${API}/PublishXml`, publishXml('<entities><entity>contoso_item</entity></entities>'))),
    await answerOf(client.post(`${ORIGIN}${API}/PublishXml`, publishXml('<entities><entity>contoso_item</entity><entity>account</entity></entities>'))),
    await answerOf(client.post(`${ORIGIN}${API}/PublishXml`, publishXml('<entities><entity>account</entity></entities>'))),
  ]);
  assert.deepEqual(out.value, [[204, null], ['gate-scope-refused', null], [204, null]]);
  assert.equal(w.root.attempts().length, 1);
  w.host.assertDone();
});
