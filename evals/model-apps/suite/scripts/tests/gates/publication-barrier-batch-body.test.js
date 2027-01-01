'use strict'; // @test area=gates layer=unit kind=behaviour
// The publication barrier's screen of a `$batch` body (engine/gates/publication-barrier.js screenPublish), on the engine's barrier over
// the bare hosts' byte reader and on the Node binding (scripts/host/publication-barrier.js) over Node's: while a table is held, a
// batch's bytes are read by their slots whatever realm, view or `toString` holds them, and one whose body holds no bytes, whose bytes
// cannot be reached (a detached or shrunk buffer), or whose bytes are shared memory is refused unsent, naming the hold and why,
// because it cannot be shown not to publish the held table; the refusal schedules nothing. Every kind of hold, withhold-all included,
// goes through that one byte check, and bytes are read without calling anything of the body. With nothing held an unscoped request's
// body is sent as it came, unread (a scoped `$batch` may be read once by the host's reader to learn whether it is a publish a permit
// is asked about, as before).
// This file, not engine/tests/publication-barrier.test.js, holds these cases because they drive the Node binding too, which an engine
// test may not reach (scripts/tests/architecture/architecture-engine-layers.test.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { Readable } = require('node:stream');
const { makePublicationBarriers } = require('../../../../../../plugins/model-apps/engine/gates/publication-barrier.js');
const { engineHostBytes } = require('../../../../../../plugins/model-apps/engine/ports/host-bytes.js');
const { withRequestScope } = require('../../../../../../plugins/model-apps/engine/context/request-scope.js');
const nodeBinding = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { nodeUrlFacts } = require('../../../engine/tests/helpers/node-url-facts.js');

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
  ['a Uint16Array over the bytes', (t) => { const all = bytes(t.length % 2 ? `${t} ` : t); return new Uint16Array(all.buffer, 0, all.length / 2); }],
  // Node's reader decodes a Buffer through its own `toString`, which a caller can replace: the bytes sent are what is read.
  ['a Buffer whose own toString answers another batch', (t) => Object.defineProperty(Buffer.from(t), 'toString', { value: () => noPublishBatch })],
  ['a Buffer whose prototype\'s toString answers another batch', (t) => Object.setPrototypeOf(Buffer.from(t), Object.create(Buffer.prototype, { toString: { value: () => noPublishBatch } }))],
];
// Each getter throws, so a reader that looked any of them up would throw rather than refuse.
const throwing = () => { throw new Error('a getter of the body was read'); };
const UNREADABLE_BODIES = [
  ['an object', (t) => ({ text: t, toString: () => t })],
  ['an object whose getters throw', () => Object.defineProperties({}, Object.fromEntries(['buffer', 'byteOffset', 'byteLength', 'length', 'toString', Symbol.iterator, Symbol.toStringTag].map((k) => [k, { get: throwing }])))],
  ['a stream', (t) => Readable.from([t])],
  ['a Blob', (t) => new Blob([t])],
  ['a Proxy over a Uint8Array', (t) => new Proxy(bytes(t), {})],
  ['a bare SharedArrayBuffer', (t) => { const shared = new SharedArrayBuffer(bytes(t).length); new Uint8Array(shared).set(bytes(t)); return shared; }],
];
// Bytes that cannot be reached: a detached buffer, or a fixed-length view a resizable buffer has shrunk past. Each reports a length of
// 0, as a genuinely empty body does; read as empty, it would be a batch that publishes nothing, and sent.
const detached = (view) => { structuredClone(view.buffer, { transfer: [view.buffer] }); return view; };
const shrunk = (make) => { const buffer = new ArrayBuffer(8, { maxByteLength: 16 }); const view = make(buffer); buffer.resize(2); return view; };
const INVALID_BODIES = [
  ['a detached Uint8Array', (t) => detached(bytes(t))],
  ['a detached ArrayBuffer', (t) => detached(bytes(t)).buffer],
  ['a detached DataView', (t) => detached(new DataView(bytes(t).buffer))],
  ['a detached Buffer', (t) => detached(Buffer.from(bytes(t).buffer))],
  ['an empty view of a detached buffer', () => detached(new Uint8Array(new ArrayBuffer(4), 4))],
  ['a Uint8Array past the end of a shrunk buffer', () => shrunk((buffer) => new Uint8Array(buffer, 4, 4))],
  ['a Buffer past the end of a shrunk buffer', () => shrunk((buffer) => Buffer.from(buffer, 4, 4))],
  ['a DataView past the end of a shrunk buffer', () => shrunk((buffer) => new DataView(buffer, 4, 4))],
];
// Views of shared memory: another thread may write the bytes after the screen read them and before the transport sends them.
const sharedCopy = (t) => { const shared = new SharedArrayBuffer(bytes(t).length); new Uint8Array(shared).set(bytes(t)); return shared; };
const SHARED_BODIES = [
  ['a Uint8Array over shared memory', (t) => new Uint8Array(sharedCopy(t))],
  ['a Buffer over shared memory', (t) => Buffer.from(sharedCopy(t))],
  ['a DataView over shared memory', (t) => new DataView(sharedCopy(t))],
];
// No body, or a genuinely empty one: a batch that publishes nothing, sent as it came.
const EMPTY_BODIES = [
  ['no body (undefined)', () => undefined],
  ['a null body', () => null],
  ['an empty string', () => ''],
  ['an empty Uint8Array', () => new Uint8Array(0)],
  ['an empty Buffer', () => Buffer.alloc(0)],
  ['an empty ArrayBuffer', () => new ArrayBuffer(0)],
  ['a length-tracking view of a shrunk buffer', () => shrunk((buffer) => new Uint8Array(buffer, 2))],
];
const UNREAD = (names = HELD) => `a batch whose body could not be read was not sent: the publish of ${names} is withheld in this run`;
const SHARED = (names = HELD) => `a batch whose body is in shared memory, which can change after it is read, was not sent: the publish of ${names} is withheld in this run`;
const PUBLISHES = `a batch that publishes ${HELD} was not sent: the publish of those tables is withheld in this run`;

test('under a hold a $batch is read whatever realm or view its bytes are in, and one that publishes a held table is refused unsent', async () => {
  for (const [driver, barriersOf] of DRIVERS) {
    for (const [name, bodyOf] of READABLE_BODIES) {
      const where = `${driver}: ${name}`;
      const { send, sent } = gatedIn(barriersOf(), true);
      const answer = await send(batchRequest(bodyOf(batchOf(publishXml(HELD)))));
      assert.equal(answer.answered, 409, where);
      assert.deepEqual(JSON.parse(answer.body).error, { code: 'publication-withheld', message: PUBLISHES }, where);
      assert.equal(sent.length, 0, `${where}: handed to the transport`);
      // A batch that publishes nothing is sent as it came: the same request, the same body.
      const req = batchRequest(bodyOf(noPublishBatch));
      assert.deepEqual(await send(req), { sent: true }, where);
      assert.equal(sent[0], req, where);
      assert.equal(sent[0].body, req.body, where);
    }
  }
});

test('under a hold a $batch whose body cannot be read, or whose bytes cannot be reached, is refused publication-withheld naming the hold and the unread body, and not sent', async () => {
  for (const [driver, barriersOf] of DRIVERS) {
    for (const [name, bodyOf] of [...UNREADABLE_BODIES, ...INVALID_BODIES]) {
      for (const inner of [batchOf(publishXml(HELD)), noPublishBatch]) {
        const where = `${driver}: ${name}`;
        const { barrier, send, sent } = gatedIn(barriersOf(), true);
        const before = barrier.withheld();
        const answer = await send(batchRequest(bodyOf(inner)));
        assert.equal(answer.answered, 409, where);
        assert.deepEqual(JSON.parse(answer.body).error, { code: 'publication-withheld', message: UNREAD() }, where);
        assert.equal(sent.length, 0, `${where}: handed to the transport`);
        // The refusal names the hold; it records no skipped publish, for none is shown to have been asked.
        assert.deepEqual(barrier.withheld(), before, `${where}: what the barrier reports withheld`);
      }
    }
  }
  // The explicit route's screen is the same screen.
  const barrier = DRIVERS[0][1]().createPublicationBarrier();
  barrier.hold('T', [{ type: 'table', table: HELD }], [], 'a declared form');
  assert.equal(barrier.publishScreen().screen(batchRequest(Readable.from(['x']))).answer.statusCode, 409);
  assert.equal(barrier.publishScreen().screen(batchRequest(realm.dv(codes(batchOf(publishXml(HELD)))))).answer.statusCode, 409);
});

test('under a hold a $batch whose bytes are in shared memory is refused publication-withheld, saying so, and not sent', async () => {
  for (const [driver, barriersOf] of DRIVERS) {
    for (const [name, bodyOf] of SHARED_BODIES) {
      for (const inner of [batchOf(publishXml(HELD)), noPublishBatch]) {
        const where = `${driver}: ${name}`;
        const { send, sent } = gatedIn(barriersOf(), true);
        const answer = await send(batchRequest(bodyOf(inner)));
        assert.deepEqual([answer.answered, JSON.parse(answer.body).error], [409, { code: 'publication-withheld', message: SHARED() }], where);
        assert.equal(sent.length, 0, `${where}: handed to the transport`);
      }
    }
  }
});

test('under a hold no body, or a genuinely empty one, is a $batch that publishes nothing, sent as it came', async () => {
  for (const [driver, barriersOf] of DRIVERS) {
    for (const [name, bodyOf] of EMPTY_BODIES) {
      const where = `${driver}: ${name}`;
      const { send, sent } = gatedIn(barriersOf(), true);
      const req = batchRequest(bodyOf());
      assert.deepEqual(await send(req), { sent: true }, where);
      assert.equal(sent[0], req, where);
      assert.equal(sent[0].body, req.body, where);
    }
  }
});

test('refusing a $batch it cannot read schedules nothing: a routed table is not made wanted, and nothing is recorded skipped', async () => {
  const ROUTED = 'contoso_task';
  for (const [driver, barriersOf] of DRIVERS) {
    for (const held of [false, true]) {
      for (const [name, bodyOf] of [...UNREADABLE_BODIES, ...INVALID_BODIES, ...SHARED_BODIES]) {
        const where = `${driver}${held ? ', held' : ''}: ${name}`;
        const { barrier, send, sent } = gatedIn(barriersOf(), held);
        barrier.route(ROUTED, 'a managed group');
        const before = barrier.withheld();
        const answer = await send(batchRequest(bodyOf(noPublishBatch)));
        const names = held ? `${HELD}, ${ROUTED}` : ROUTED;
        const shared = SHARED_BODIES.some(([n]) => n === name);
        assert.deepEqual([answer.answered, JSON.parse(answer.body).error.message], [409, shared ? SHARED(names) : UNREAD(names)], where);
        assert.equal(sent.length, 0, where);
        assert.deepEqual(barrier.routedWanted(), [], `${where}: a managed publication asked for`);
        assert.deepEqual(barrier.withheld(), before, where);
      }
      // A batch read to publish the routed table still asks for it, as before.
      const { barrier, send } = gatedIn(barriersOf(), held);
      barrier.route(ROUTED, 'a managed group');
      assert.equal((await send(batchRequest(batchOf(publishXml(ROUTED))))).answered, 409, driver);
      assert.deepEqual(barrier.routedWanted(), [ROUTED], driver);
    }
  }
});

// Every kind of hold a barrier can be in while a `$batch` is screened, as the matrix sets each up
// (engine/tests/helpers/publication-barrier-matrix.js STATES); a permit's request carries its scope.
const DASH = '55555555-5555-4555-8555-555555555555';
const PIN_ID = '11111111-1111-4111-8111-111111111111';
const permitOf = (barrier, issuer) => {
  barrier.hold('T', [{ type: 'table', table: HELD }], [], 'a managed publication');
  if (issuer !== barrier) issuer.hold('T', [{ type: 'table', table: HELD }], [], 'a managed publication');
  const { facets } = issuer.sendPermitFacets({ token: 'T', scope: { type: 'table', table: HELD }, onDispatch() {}, onWithheld() {}, onRefused() {} });
  return (req) => withRequestScope(req, facets);
};
const HOLD_KINDS = [
  ['a table hold', (b) => { b.hold('T', [{ type: 'table', table: HELD }], [], 'a declared form'); }],
  ['a block', (b) => { b.block(HELD, 'a refused form'); }],
  ['a route', (b) => { b.route(HELD, 'a managed group'); }],
  ['a dashboard hold', (b) => { b.hold('D', [{ type: 'dashboard', id: DASH }], [], 'a declared dashboard'); }],
  ['a create pin and a table hold', (b) => { b.pinCreate({ collection: 'savedqueries', idField: 'savedqueryid', id: PIN_ID, matches: () => true }); b.hold('T', [{ type: 'table', table: HELD }], [], 'a declared form'); }],
  ['withhold-all', null],
  ['the barrier\'s own permit', (b) => permitOf(b, b)],
  ['another barrier\'s permit', (b, barriers) => permitOf(b, barriers.createPublicationBarrier())],
];

test('under every kind of hold, withhold-all included, a $batch in shared memory, past its bytes or with none to read is refused and not sent', async () => {
  const BODIES = [
    ...SHARED_BODIES,
    ['a detached Uint8Array', (t) => detached(bytes(t))],
    ['a detached Buffer', (t) => detached(Buffer.from(bytes(t).buffer))],
    ['a Uint8Array past the end of a shrunk buffer', () => shrunk((buffer) => new Uint8Array(buffer, 4, 4))],
    ['a Buffer past the end of a shrunk buffer', () => shrunk((buffer) => Buffer.from(buffer, 4, 4))],
    ['a Blob', (t) => new Blob([t])],
    ['an object', (t) => ({ text: t })],
  ];
  for (const [driver, barriersOf] of DRIVERS) {
    for (const [kind, setUp] of HOLD_KINDS) {
      for (const [name, bodyOf] of BODIES) {
        for (const inner of [batchOf(publishXml(HELD)), noPublishBatch]) {
          const where = `${driver}, ${kind}: ${name}`;
          const barriers = barriersOf();
          const barrier = setUp ? barriers.createPublicationBarrier() : barriers.createWithholdAllBarrier('a declared app');
          const sent = [];
          const gated = barrier.gateRequest((req) => { sent.push(req); return Promise.resolve({ statusCode: 204, headers: {}, body: '' }); });
          const wrap = (setUp && setUp(barrier, barriers)) || ((req) => req);
          const answer = await gated(wrap(batchRequest(bodyOf(inner))));
          assert.equal(answer.statusCode, 409, where);
          assert.equal(sent.length, 0, `${where}: handed to the transport`);
          // The ordinary screen and withhold-all's say alike why the batch was not sent (a create pin's own screen answers first).
          if (!/permit|pin/.test(kind) && SHARED_BODIES.some(([n]) => n === name)) assert.match(JSON.parse(answer.body).error.message, /^a batch whose body is in shared memory/, where);
        }
      }
    }
  }
});

test('under a hold a $batch\'s bytes are read without calling anything of the body: a toString, valueOf, iterator or getter that throws is never reached', async () => {
  const hostile = (t) => {
    const body = Buffer.from(t);
    for (const key of ['toString', 'valueOf', 'toJSON', 'toLocaleString', Symbol.iterator, Symbol.toPrimitive, 'buffer', 'byteOffset', 'byteLength', 'length', 'subarray', 'slice']) {
      Object.defineProperty(body, key, { get: throwing });
    }
    return body;
  };
  const BODIES = [
    ['a Buffer whose own toString throws', (t) => Object.defineProperty(Buffer.from(t), 'toString', { value: () => { throw new Error('toString was called'); } })],
    ['a Buffer whose prototype\'s toString throws', (t) => Object.setPrototypeOf(Buffer.from(t), Object.create(Buffer.prototype, { toString: { value: () => { throw new Error('toString was called'); } } }))],
    ['a Buffer every method and getter of which throws', hostile],
    ['another realm\'s Uint8Array every method and getter of which throws', (t) => Object.defineProperties(realm.u8(codes(t)), Object.fromEntries(['toString', 'valueOf', Symbol.iterator, 'buffer', 'length'].map((k) => [k, { get: throwing }])))],
  ];
  // The engine's barrier over a byte reader that counts its calls: bytes are read by their slots, so it is never asked.
  let asked = 0;
  const counting = () => makePublicationBarriers({ url: url(), batchUrl: url(), hostBytes: { text: (body) => { asked += 1; return engineHostBytes().text(body); } }, defaultTransport: noTransport });
  for (const [driver, barriersOf] of [...DRIVERS, ['the engine barrier over a counting reader', counting]]) {
    for (const [name, bodyOf] of BODIES) {
      const where = `${driver}: ${name}`;
      const { send, sent } = gatedIn(barriersOf(), true);
      const answer = await send(batchRequest(bodyOf(batchOf(publishXml(HELD)))));
      assert.deepEqual([answer.answered, answer.body && JSON.parse(answer.body).error], [409, { code: 'publication-withheld', message: PUBLISHES }], where);
      assert.equal(sent.length, 0, where);
      const req = batchRequest(bodyOf(noPublishBatch));
      assert.deepEqual(await send(req), { sent: true }, where);
      assert.equal(sent[0], req, where);
      assert.equal(sent[0].body, req.body, where);
    }
  }
  assert.equal(asked, 0, 'the host\'s byte reader was asked for a byte body');
});

test('with no hold every $batch body is sent as it came: the same request, the same body, nothing of it read', async () => {
  // Every trap throws, so any read of this body (a property, its prototype, a `typeof`-free probe) fails the send.
  const untouchable = new Proxy({}, Object.fromEntries(['get', 'has', 'getPrototypeOf', 'ownKeys', 'getOwnPropertyDescriptor', 'apply'].map((k) => [k, throwing])));
  const ALL = [...READABLE_BODIES, ...UNREADABLE_BODIES, ...INVALID_BODIES, ...SHARED_BODIES, ...EMPTY_BODIES, ['a Proxy every trap of which throws', () => untouchable]];
  for (const [driver, barriersOf] of DRIVERS) {
    for (const [name, bodyOf] of ALL) {
      const where = `${driver}: ${name}`;
      const { send, sent } = gatedIn(barriersOf(), false);
      const req = batchRequest(bodyOf(batchOf(publishXml(HELD))));
      assert.deepEqual(await send(req), { sent: true }, where);
      assert.equal(sent[0], req, where);
      assert.equal(sent[0].body, req.body, where);
    }
  }
});
