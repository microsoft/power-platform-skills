'use strict'; // @test area=gates layer=unit kind=behaviour
// The publication barrier's screen of a `$batch` body (engine/gates/publication-barrier.js screenPublish), on the engine's barrier over
// the bare hosts' byte reader and on the Node binding (scripts/host/publication-barrier.js) over Node's: while a table is held, a
// batch is read whatever realm or view holds its bytes, and one whose body holds no bytes at all is refused unsent, naming the hold
// and the unread body, because it cannot be shown not to publish the held table. With nothing held every body is sent as it came.
// This file, not engine/tests/publication-barrier.test.js, holds these cases because they drive the Node binding too, which an engine
// test may not reach (scripts/tests/architecture-engine-layers.test.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { Readable } = require('node:stream');
const { makePublicationBarriers } = require('../../../../../plugins/model-apps/engine/gates/publication-barrier.js');
const { engineHostBytes } = require('../../../../../plugins/model-apps/engine/ports/host-bytes.js');
const nodeBinding = require('../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { nodeUrlFacts } = require('../../engine/tests/helpers/node-url-facts.js');

const ORIGIN = 'https://contoso.crm.dynamics.com/api/data/v9.2/';
const HELD = 'contoso_project';
const url = () => ({ parse: (text, base) => nodeUrlFacts(text, base) });
const noTransport = () => { throw new Error('this test hands each barrier its transport'); };
const bytes = (text) => new TextEncoder().encode(text);
const publishXml = (table) => JSON.stringify({ ParameterXml: `<importexportxml><entities><entity>${table}</entity></entities></importexportxml>` });
const batchOf = (inner) => ['--b', 'Content-Type: application/http', '', 'POST /api/data/v9.2/PublishXml HTTP/1.1', 'Content-Type: application/json', '', inner, '--b--', ''].join('\r\n');
const noPublishBatch = ['--b', 'Content-Type: application/http', '', `GET /api/data/v9.2/${HELD}s HTTP/1.1`, '', '--b--', ''].join('\r\n');
const batchRequest = (body) => ({ method: 'POST', url: `${ORIGIN}$batch`, headers: { 'content-type': 'multipart/mixed; boundary=b' }, body });

// The engine's barrier over the bare hosts' byte reader ('halt'), and the Node binding over Node's ('unread').
const DRIVERS = [
  ['the engine barrier', () => makePublicationBarriers({ url: url(), batchUrl: url(), hostBytes: engineHostBytes(), defaultTransport: noTransport })],
  ['the Node binding', () => nodeBinding],
];

// A barrier of `barriers`, holding the table or not, gating a recording transport: `send(req)` answers { sent } or
// { answered: statusCode, body }; `sent` lists what reached the transport, the one physical send each.
function gatedIn(barriers, held) {
  const barrier = barriers.createPublicationBarrier();
  const sent = [];
  const gated = barrier.gateRequest((req) => { sent.push(req); return Promise.resolve({ statusCode: 204, headers: {}, body: '' }); });
  if (held) barrier.hold('T', [{ type: 'table', table: HELD }], [], 'a declared form');
  const send = async (req) => {
    const before = sent.length;
    const answer = await gated(req);
    return sent.length > before ? { sent: true } : { answered: answer.statusCode, body: answer.body };
  };
  return { barrier, send, sent };
}

// A $batch's body as a caller may hand it: bytes of any realm and any view of them, or a value that holds no bytes at all. `realm`
// makes its arrays in a vm context, as a bare-engine host's are made in its own isolate: `instanceof` this realm's constructors is
// false for every one of them.
const realm = vm.runInContext(`({
  u8: (codes) => Uint8Array.from(codes),
  ab: (codes) => Uint8Array.from(codes).buffer,
  dv: (codes) => new DataView(Uint8Array.from(codes).buffer),
  sub: (codes) => { class Bytes extends Uint8Array {} return Bytes.from(codes); },
  within: (codes) => { const all = Uint8Array.from([35, 35, ...codes, 35]); return new Uint8Array(all.buffer, 2, codes.length); },
})`, vm.createContext({}));
const codes = (text) => [...bytes(text)];
const READABLE_BODIES = [
  ['a string', (t) => t],
  ['a Buffer', (t) => Buffer.from(t)],
  ['a Uint8Array of this realm', (t) => bytes(t)],
  ['an ArrayBuffer of this realm', (t) => bytes(t).buffer],
  ['a DataView of this realm', (t) => new DataView(bytes(t).buffer)],
  ['a Uint8Array of another realm', (t) => realm.u8(codes(t))],
  ['an ArrayBuffer of another realm', (t) => realm.ab(codes(t))],
  ['a DataView of another realm', (t) => realm.dv(codes(t))],
  ['a Uint8Array subclass of another realm', (t) => realm.sub(codes(t))],
  ['a Buffer over another realm\'s memory', (t) => Buffer.from(realm.ab(codes(t)))],
  ['another realm\'s Uint8Array with Buffer\'s prototype', (t) => Object.setPrototypeOf(realm.u8(codes(t)), Buffer.prototype)],
  ['a Uint8Array view at an offset', (t) => { const all = bytes(`##${t}#`); return new Uint8Array(all.buffer, 2, all.length - 3); }],
  ['a DataView at an offset', (t) => { const all = bytes(`##${t}#`); return new DataView(all.buffer, 2, all.length - 3); }],
  ['another realm\'s Uint8Array view at an offset', (t) => realm.within(codes(t))],
];
// Each getter throws, so a reader that looked any of them up would throw rather than refuse.
const throwing = () => { throw new Error('a getter of the body was read'); };
const UNREADABLE_BODIES = [
  ['an object', (t) => ({ text: t, toString: () => t })],
  ['an object whose getters throw', () => Object.defineProperties({}, Object.fromEntries(['buffer', 'byteOffset', 'byteLength', 'length', 'toString', Symbol.iterator, Symbol.toStringTag].map((k) => [k, { get: throwing }])))],
  ['a stream', (t) => Readable.from([t])],
];
const UNREAD = `a batch whose body could not be read was not sent: the publish of ${HELD} is withheld in this run`;

test('under a hold a $batch is read whatever realm or view its bytes are in, and one that publishes a held table is refused unsent', async () => {
  for (const [driver, barriersOf] of DRIVERS) {
    for (const [name, bodyOf] of READABLE_BODIES) {
      const where = `${driver}: ${name}`;
      const { send, sent } = gatedIn(barriersOf(), true);
      const answer = await send(batchRequest(bodyOf(batchOf(publishXml(HELD)))));
      assert.equal(answer.answered, 409, where);
      assert.deepEqual(JSON.parse(answer.body).error, { code: 'publication-withheld', message: `a batch that publishes ${HELD} was not sent: the publish of those tables is withheld in this run` }, where);
      assert.equal(sent.length, 0, `${where}: handed to the transport`);
      // A batch that publishes nothing is sent as it came: the same request, the same body.
      const req = batchRequest(bodyOf(noPublishBatch));
      assert.deepEqual(await send(req), { sent: true }, where);
      assert.equal(sent[0], req, where);
      assert.equal(sent[0].body, req.body, where);
    }
  }
});

test('under a hold a $batch whose body cannot be read is refused publication-withheld, naming the hold and the unread body, and not sent', async () => {
  for (const [driver, barriersOf] of DRIVERS) {
    for (const [name, bodyOf] of UNREADABLE_BODIES) {
      for (const inner of [batchOf(publishXml(HELD)), noPublishBatch]) {
        const where = `${driver}: ${name}`;
        const { barrier, send, sent } = gatedIn(barriersOf(), true);
        const answer = await send(batchRequest(bodyOf(inner)));
        assert.equal(answer.answered, 409, where);
        assert.deepEqual(JSON.parse(answer.body).error, { code: 'publication-withheld', message: UNREAD }, where);
        assert.equal(sent.length, 0, `${where}: handed to the transport`);
        assert.ok(JSON.stringify(barrier.withheld()).includes(HELD), `${where}: the skipped publish is recorded`);
      }
    }
  }
  // The explicit route's screen is the same screen.
  const barrier = DRIVERS[0][1]().createPublicationBarrier();
  barrier.hold('T', [{ type: 'table', table: HELD }], [], 'a declared form');
  assert.equal(barrier.publishScreen().screen(batchRequest(Readable.from(['x']))).answer.statusCode, 409);
  assert.equal(barrier.publishScreen().screen(batchRequest(realm.dv(codes(batchOf(publishXml(HELD)))))).answer.statusCode, 409);
});

test('on Node, under a hold, bytes of a detached buffer or past the end of a shrunk one are a $batch body that cannot be read, never an empty one', async () => {
  // An empty body publishes nothing and would be sent. (The engine's own reader halts such a Uint8Array typed, as every reader fault
  // there; Node's reader reads none of these, so the barrier's own reading decides.)
  const detached = (view) => { structuredClone(view.buffer, { transfer: [view.buffer] }); return view; };
  const shrunk = () => { const buffer = new ArrayBuffer(4, { maxByteLength: 8 }); const view = new Uint8Array(buffer, 2, 2); buffer.resize(1); return view; };
  const NO_BYTES = [
    ['a detached Uint8Array', () => detached(bytes('x'))],
    ['a detached ArrayBuffer', () => detached(bytes('x')).buffer],
    ['a detached DataView', () => detached(new DataView(bytes('x').buffer))],
    ['an empty view of a detached buffer', () => detached(new Uint8Array(new ArrayBuffer(4), 4))],
    ['a view past the end of a shrunk buffer', shrunk],
  ];
  for (const [name, body] of NO_BYTES) {
    const { send, sent } = gatedIn(nodeBinding, true);
    const answer = await send(batchRequest(body()));
    assert.deepEqual([answer.answered, JSON.parse(answer.body).error.message], [409, UNREAD], name);
    assert.equal(sent.length, 0, name);
  }
});

test('with no hold every $batch body, readable or not, is sent as it came', async () => {
  for (const [driver, barriersOf] of DRIVERS) {
    for (const [name, bodyOf] of [...READABLE_BODIES, ...UNREADABLE_BODIES]) {
      const where = `${driver}: ${name}`;
      const { send, sent } = gatedIn(barriersOf(), false);
      const req = batchRequest(bodyOf(batchOf(publishXml(HELD))));
      assert.deepEqual(await send(req), { sent: true }, where);
      assert.equal(sent[0], req, where);
      assert.equal(sent[0].body, req.body, where);
    }
  }
});
