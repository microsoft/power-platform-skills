'use strict'; // @test area=gates layer=unit kind=behaviour
// The publication barrier as the engine makes it (engine/gates/publication-barrier.js makePublicationBarriers), over ports a test
// hands in: what the factory takes and refuses before it reads anything, that each port is read once and the default transport only
// when a barrier is asked to gate it, that a host port which cannot read a request (a parser or a byte reader that throws or answers
// no text) halts that request unsent and typed on every path that reads it, and that two barriers, or barriers of two factories,
// keep nothing in common. The decisions over the stock Node ports are the matrix golden's
// (scripts/tests/publication-barrier-matrix.test.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const { makePublicationBarriers, READER_FAULTS } = require('../gates/publication-barrier.js');
const { engineHostBytes } = require('../ports/host-bytes.js');
const { withRequestScope } = require('../context/request-scope.js');
const { nodeUrlFacts } = require('./helpers/node-url-facts.js');

const ORIGIN = 'https://contoso.crm.dynamics.com/api/data/v9.2/';
const HELD = 'contoso_project';
const PIN_ID = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const url = () => ({ parse: (text, base) => nodeUrlFacts(text, base) });
const noTransport = () => { throw new Error('this test hands each barrier its transport'); };
const portsWith = (over = {}) => ({ url: url(), hostBytes: engineHostBytes(), defaultTransport: noTransport, ...over });
const bytes = (text) => new TextEncoder().encode(text);
const publishXml = (...tables) => JSON.stringify({ ParameterXml: `<importexportxml><entities>${tables.map((t) => `<entity>${t}</entity>`).join('')}</entities></importexportxml>` });
const batchOf = (inner) => ['--b', 'Content-Type: application/http', '', 'POST /api/data/v9.2/PublishXml HTTP/1.1', 'Content-Type: application/json', '', inner, '--b--', ''].join('\r\n');

// A barrier of `barriers` in `state`, gating a recording transport: `send(req)` answers what the gated transport did with it —
// { sent }, { answered: statusCode, body }, or { err } — and `rec` lists the permit's callbacks as they are told.
function gatedIn(barriers, state) {
  const barrier = state === 'withhold-all' ? barriers.createWithholdAllBarrier('a declared app') : barriers.createPublicationBarrier();
  const sent = [];
  const rec = [];
  const gated = barrier.gateRequest((req) => { sent.push(req); return Promise.resolve({ statusCode: 204, headers: {}, body: '' }); });
  let wrap = (req) => req;
  if (state === 'held-table' || state === 'permit') barrier.hold('T', [{ type: 'table', table: HELD }], [], 'a declared form');
  if (state === 'pin') barrier.pinCreate({ collection: 'savedqueries', idField: 'savedqueryid', id: PIN_ID, matches: () => true });
  if (state === 'permit') {
    const { facets } = barrier.sendPermitFacets({
      token: 'T', scope: { type: 'table', table: HELD },
      onDispatch: () => rec.push('dispatch'), onWithheld: () => rec.push('withheld'), onRefused: () => rec.push('refused'),
    });
    wrap = (req) => withRequestScope(req, facets);
  }
  const send = async (req) => {
    const before = sent.length;
    try {
      const answer = await gated(wrap(req));
      return sent.length > before ? { sent: true } : { answered: answer.statusCode, body: answer.body };
    } catch (err) {
      return { err };
    }
  };
  return { barrier, send, sent, rec };
}

test('the factory refuses a missing or shapeless port by name, PORT_MISSING, before it calls any port, and refuses an unknown reader fault', () => {
  const calls = [];
  const spy = (name) => () => { calls.push(name); return null; };
  const cases = [
    [undefined, ['url.parse', 'hostBytes.text', 'defaultTransport']],
    [{}, ['url.parse', 'hostBytes.text', 'defaultTransport']],
    [{ url: { parse: spy('parse') }, hostBytes: { text: spy('text') } }, ['defaultTransport']],
    [{ url: { parse: spy('parse') }, hostBytes: { text: 'no' }, defaultTransport: spy('transport') }, ['hostBytes.text']],
    [{ url: {}, hostBytes: { text: spy('text') }, defaultTransport: {} }, ['url.parse', 'defaultTransport']],
  ];
  for (const [ports, missing] of cases) {
    assert.throws(() => makePublicationBarriers(ports), (err) => err.code === 'PORT_MISSING' && assert.deepEqual([...err.ports], missing) === undefined);
  }
  for (const readerFault of ['HALT', null, 1, 'unread ']) {
    assert.throws(() => makePublicationBarriers(portsWith(), { readerFault }), { name: 'TypeError', message: /readerFault is 'halt' or 'unread'/ });
  }
  assert.deepEqual(Object.values(READER_FAULTS), ['halt', 'unread']);
  assert.deepEqual(calls, []);
});

test('each port is read once, when the factory is made; the default transport is called at each gateRequest() that names none, never before', async () => {
  const reads = { url: 0, parse: 0, hostBytes: 0, text: 0, defaultTransport: 0 };
  const transports = [];
  const ports = {
    get url() { reads.url += 1; return { get parse() { reads.parse += 1; return url().parse; } }; },
    get hostBytes() { reads.hostBytes += 1; return { get text() { reads.text += 1; return engineHostBytes().text; } }; },
    get defaultTransport() {
      reads.defaultTransport += 1;
      return () => { const t = (req) => { transports.push(['default', req.url]); return Promise.resolve({ statusCode: 200 }); }; transports.push('made'); return t; };
    },
  };
  const barriers = makePublicationBarriers(ports);
  assert.deepEqual(reads, { url: 1, parse: 1, hostBytes: 1, text: 1, defaultTransport: 1 });
  const a = barriers.createPublicationBarrier();
  const b = barriers.createWithholdAllBarrier('a declared app');
  assert.deepEqual(transports, [], 'making a barrier calls no transport');
  a.hold('T', [{ type: 'table', table: HELD }], [], 'a declared form');
  const gatedA = a.gateRequest();
  const gatedB = b.gateRequest();
  assert.deepEqual(transports, ['made', 'made'], 'each gateRequest() with no transport asks the port for one');
  await gatedA({ method: 'GET', url: `${ORIGIN}accounts`, headers: {} });
  await gatedB({ method: 'POST', url: `${ORIGIN}PublishXml`, headers: {}, body: publishXml(HELD) });
  a.gateRequest((req) => Promise.resolve(req));
  assert.deepEqual(transports, ['made', 'made', ['default', `${ORIGIN}accounts`]], 'a transport handed in is used, the port not asked');
  assert.deepEqual(reads, { url: 1, parse: 1, hostBytes: 1, text: 1, defaultTransport: 1 });
});

// A byte reader that throws, or answers what is not text, on the one body a test sends: every path that reads that body halts the
// request typed, its cause the reader's own error (or the TypeError that names the reader's answer), and nothing reaches the
// transport. Under the engine's default ('halt') a publish under a table hold and a permitted publish halt too; the Node binding
// asks for 'unread', and those two keep the base's local answers (the next test).
const READERS = [
  ['throws', () => { throw new Error('decoder failed'); }, (cause) => cause.message === 'decoder failed'],
  ['answers a number', () => 42, (cause) => cause.code === 'gate-scope-refused' && /answered number, not text/.test(cause.message)],
  ['answers null', () => null, (cause) => cause.code === 'gate-scope-refused' && /answered null, not text/.test(cause.message)],
  ['answers an object', () => ({ text: 'x' }), (cause) => cause.code === 'gate-scope-refused' && /answered object, not text/.test(cause.message)],
];
const READ_PATHS = [
  ['a PublishXml under a table hold', 'held-table', () => ({ method: 'POST', url: `${ORIGIN}PublishXml`, headers: {}, body: bytes(publishXml(HELD)) })],
  ['a $batch under a table hold', 'held-table', () => ({ method: 'POST', url: `${ORIGIN}$batch`, headers: { 'content-type': 'multipart/mixed; boundary=b' }, body: bytes(batchOf(publishXml(HELD))) })],
  ['a write to a pinned row', 'pin', () => ({ method: 'PATCH', url: `${ORIGIN}savedqueries(${PIN_ID})`, headers: {}, body: bytes('{"name":"x"}') })],
  ['a $batch under a create pin', 'pin', () => ({ method: 'POST', url: `${ORIGIN}$batch`, headers: { 'content-type': 'multipart/mixed; boundary=b' }, body: bytes(batchOf('{}')) })],
  ['a permitted PublishXml', 'permit', () => ({ method: 'POST', url: `${ORIGIN}PublishXml`, headers: {}, body: bytes(publishXml(HELD)) })],
];

test('a byte reader that throws or answers no text halts the request unsent and typed on every path that reads a body, its cause the reader\'s', async () => {
  for (const [readerName, text, isCause] of READERS) {
    for (const [pathName, state, request] of READ_PATHS) {
      const where = `${readerName}: ${pathName}`;
      const { send, sent, rec } = gatedIn(makePublicationBarriers(portsWith({ hostBytes: { text } })), state);
      const { err } = await send(request());
      assert.ok(err, `${where}: not halted`);
      assert.equal(err.code, 'gate-scope-refused', where);
      assert.equal(err.message, 'a request was not sent: its body could not be read', where);
      assert.ok(isCause(err.cause), `${where}: cause ${err.cause && err.cause.message}`);
      assert.equal(sent.length, 0, `${where}: handed to the transport`);
      if (state === 'permit') {
        // The permit is refused for good, told once; a later publish under it, readable or not, is refused unsent.
        assert.deepEqual(rec, ['refused'], where);
        const again = await send({ method: 'POST', url: `${ORIGIN}PublishXml`, headers: {}, body: publishXml(HELD) });
        assert.equal(again.answered, 409, where);
        assert.deepEqual(rec, ['refused'], where);
        assert.equal(sent.length, 0, where);
      }
    }
  }
});

test('under \'unread\' (the Node binding\'s) a reader fault at a publish under a hold, or at a permitted publish, keeps the base\'s local answer', async () => {
  const text = () => { throw new Error('decoder failed'); };
  const barriers = makePublicationBarriers(portsWith({ hostBytes: { text } }), { readerFault: READER_FAULTS.UNREAD });
  const held = gatedIn(barriers, 'held-table');
  const publish = () => ({ method: 'POST', url: `${ORIGIN}PublishXml`, headers: {}, body: bytes(publishXml(HELD)) });
  const answer = await held.send(publish());
  assert.equal(answer.answered, 409);
  assert.match(answer.body, /a publish request that could not be read was not sent: the publish of contoso_project is withheld in this run/);
  assert.equal(held.sent.length, 0);
  const permit = gatedIn(barriers, 'permit');
  assert.equal((await permit.send(publish())).answered, 409);
  assert.deepEqual(permit.rec, ['refused']);
  assert.equal(permit.sent.length, 0);
  // A body read through a $batch or a pin halts typed under either mode: the create pin's screen reads it (UBAR1's halt).
  const batch = gatedIn(barriers, 'held-table');
  const { err } = await batch.send(READ_PATHS[1][2]());
  assert.equal(err.code, 'gate-scope-refused');
  assert.equal(err.cause.message, 'decoder failed');
});

test('a url parser that throws or answers no URL facts at a publish under a permit halts it typed before the permit is reached, and sends nothing', async () => {
  for (const [name, parse] of [['throws', () => { throw new Error('parser failed'); }], ['answers a number', () => 5], ['answers no pathname', () => ({})]]) {
    const { send, sent, rec } = gatedIn(makePublicationBarriers(portsWith({ url: { parse } })), 'permit');
    for (const attempt of [1, 2]) {
      const { err } = await send({ method: 'POST', url: `${ORIGIN}PublishXml`, headers: {}, body: publishXml(HELD) });
      assert.equal(err && err.code, 'gate-scope-refused', `${name} #${attempt}`);
      if (name === 'throws') assert.equal(err.cause.message, 'parser failed', name);
    }
    // The address is read to learn whether the request is a publish at all (permitFor's isPublish), so the permit is never
    // consulted: nothing is told, and the permit is neither spent nor refused by a request it never saw.
    assert.deepEqual(rec, [], name);
    assert.equal(sent.length, 0, name);
  }
});

test('two barriers of one factory, and barriers of two factories, share no hold, no pin, no permit and no per-attempt record', async () => {
  const one = makePublicationBarriers(portsWith());
  const two = makePublicationBarriers(portsWith());
  const publish = () => ({ method: 'POST', url: `${ORIGIN}PublishXml`, headers: {}, body: publishXml(HELD) });
  for (const [label, other] of [['one factory', one], ['two factories', two]]) {
    const held = gatedIn(one, 'held-table');
    const free = gatedIn(other, 'inert');
    assert.equal((await held.send(publish())).answered, 204, `${label}: the held publish is answered locally`);
    assert.deepEqual(await free.send(publish()), { sent: true }, `${label}: the other barrier sends it`);
    assert.deepEqual(free.barrier.withheld(), [], label);
    // A per-attempt pin passed by one barrier is recorded by that barrier's screen only.
    const a = one.createPublicationBarrier();
    const b = other.createPublicationBarrier();
    a.pinCreate({ collection: 'savedqueries', idField: 'savedqueryid', id: PIN_ID, matches: () => true, onAnswer: () => {}, perAttempt: true });
    b.pinCreate({ collection: 'savedqueries', idField: 'savedqueryid', id: PIN_ID, matches: () => true, onAnswer: () => {}, perAttempt: true });
    const attempt = {};
    const create = { method: 'POST', url: `${ORIGIN}savedqueries`, headers: {}, body: JSON.stringify({ savedqueryid: PIN_ID, name: 'Draft' }) };
    assert.equal(a.pinScreen()(create, attempt), null);
    assert.equal(b.pinScreen().answerTo(attempt), null, `${label}: the other barrier's screen holds no record of it`);
    assert.equal(typeof a.pinScreen().answerTo(attempt), 'function', `${label}: its own screen recorded the attempt`);
  }
});
