'use strict'; // @test area=genpage layer=unit kind=behaviour
// The bare-V8 proof of the page backend (engine/features/app/genpage-backend.js). The backend and the engine modules it requires are
// loaded into a vm context with no Node global (engine/tests/helpers/bare-vm.js: no Buffer, timers, TextDecoder, crypto or require of
// a built-in), and made over the very host the Node binding (lib/genpage-sdk.js) hands its own backend — taken by wrapping the engine's
// factory while a fresh copy of the binding loads. A page is then created and updated through it, for page sources of every byte shape
// the body golden pins (genpage-backend-body-golden.test.js), against the fake page server and the REAL vendored SDK, and every request
// (method, path, headers, the kind, length and SHA-256 of its body, in order) and every answer must be the one the Node binding gives and
// the one recorded before the move (fixtures/genpage-backend-bodies.json). A source given as bytes is the realm's own Uint8Array, as a
// host that is not Node hands it. A mutant of the backend that reaches a Node global (Buffer) must fail the comparison.
//
// What stays on the host, by design: the vendored SDK and its compiler, the HTTP client, the throwaway workspace folder and its removal,
// the page turn records and the compiler identity read from the committed provenance files (the Node binding's hand-ins).
require('./helpers/own-temp-folder.js');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { loadBare, ENGINE_ROOT } = require('../../engine/tests/helpers/bare-vm.js');
const { FakeGenPageServer, INSTANCE, ACCOUNT_TABLE: accountTable } = require('./helpers/fake-genpage-server.js');
const { sha256 } = require('../../engine/support/hash.js');

const ENTRY = 'features/app/genpage-backend.js';
const BINDING = require.resolve('../lib/genpage-sdk.js');
const FIXTURE = path.join(__dirname, 'fixtures', 'genpage-backend-bodies.json');

const page = (body) => `import * as React from 'react';\nexport default function Page() { return <div>${body}</div>; }\n`;
const big = () => {
  const head = page('Big');
  return head + `// ${'x'.repeat(200000 - head.length - 4)}\n`;
};
// The body golden's cases, by its names, so the fixture recorded before the move is the third witness.
const CASES = {
  'latin1-only text': [page('Café ñ ü'), page('Café ñ ü ß')],
  'latin1-only text as UTF-8 bytes': [Buffer.from(page('Café ñ'), 'utf8'), Buffer.from(page('Café ñ ö'), 'utf8')],
  'latin1-only text as latin1 bytes': [Buffer.from(page('Café ñ'), 'latin1'), Buffer.from(page('Café ü'), 'latin1')],
  'UTF-8 beyond latin1': [page('日本 € 🙂'), Buffer.from(page('日本 € 🙂 ✓'), 'utf8')],
  'invalid UTF-8': [Buffer.concat([Buffer.from(page('A')), Buffer.from([0xc3, 0x28, 0xff])]), Buffer.from([0xed, 0xa0, 0x80])],
  'invalid UTF-8 in an update': [page('Valid'), Buffer.concat([Buffer.from(page('Valid')), Buffer.from([0xf8, 0x88, 0x80])])],
  'a BOM': [Buffer.from(`\uFEFF${page('Bom')}`, 'utf8'), `\uFEFF${page('Bom 2')}`],
  'CRLF lines': [page('Crlf').replace(/\n/g, '\r\n'), Buffer.from(page('Crlf 2').replace(/\n/g, '\r\n'), 'utf8')],
  'LF lines': [page('Lf'), page('Lf').replace(/\n/g, '\r\n')],
  'an empty source': ['', Buffer.alloc(0)],
  'a 200,000-byte source': [big(), Buffer.from(big().replace('Big', 'Bigger'), 'utf8')],
};

// As the body golden describes a request (its kind, bytes and the SDK's own minted ids replaced by their ordinal).
function kindOf(body) {
  if (body === undefined) return 'none';
  if (typeof body === 'string') return 'string';
  if (Buffer.isBuffer(body)) return 'Buffer';
  if (body instanceof Uint8Array) return 'Uint8Array';
  return 'json';
}
function bytesOf(body) {
  if (body === undefined) return Buffer.alloc(0);
  if (typeof body === 'string') return Buffer.from(body, 'utf8');
  if (body instanceof Uint8Array) return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  return Buffer.from(JSON.stringify(body), 'utf8');
}
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const OURS = /^(c|d|e)0000000-/;
function minted() {
  const seen = new Map();
  return (text) => text.replace(UUID, (id) => (OURS.test(id) ? id : (seen.has(id) || seen.set(id, `uuid-${seen.size + 1}`), seen.get(id))));
}
const describe = (stable) => (request) => {
  const bytes = bytesOf(request.body);
  const textual = kindOf(request.body) === 'string' || kindOf(request.body) === 'json';
  const hashed = textual ? Buffer.from(stable(bytes.toString('utf8')), 'utf8') : bytes;
  const headers = JSON.parse(stable(JSON.stringify(request.headers)));
  return { method: request.method, path: stable(request.path), batched: request.batched, headers, kind: kindOf(request.body), length: bytes.length, sha256: sha256(hashed) };
};
// Answers and failures cross the realm as JSON: an object made in the bare realm has that realm's prototypes.
const answerOf = (out) => JSON.parse(JSON.stringify({ pageId: out.pageId, unchanged: !!out.unchanged, publish: out.publish && out.publish.kind, warnings: out.warnings }));
const failureOf = (error) => ({ code: error.code || null, message: String(error.message) });

async function record(makeGenpageSdk, create, update) {
  const server = new FakeGenPageServer();
  server.serveTable(accountTable);
  let seq = 0;
  const genpage = makeGenpageSdk(INSTANCE, {
    httpClient: server.http(),
    newId: () => `d0000000-0000-4000-8000-${String(seq += 1).padStart(12, '0')}`,
    newTurnId: () => `e0000000-0000-4000-8000-${String(seq += 1).padStart(12, '0')}`,
    now: () => 1790000000000,
    random: () => 0.5,
  });
  const steps = [];
  try {
    let pageId;
    try {
      const out = await genpage.create({ name: 'Golden', source: create, dataSources: 'account', model: 'm1', prompt: 'make it', agentMessage: 'made' });
      pageId = out.pageId;
      steps.push({ step: 'create', answer: answerOf(out) });
    } catch (error) {
      steps.push({ step: 'create', failure: failureOf(error) });
    }
    if (pageId) {
      try {
        steps.push({ step: 'update', answer: answerOf(await genpage.update(pageId, { source: update, prompt: 'again', agentMessage: 'again' })) });
      } catch (error) {
        steps.push({ step: 'update', failure: failureOf(error) });
      }
    }
  } finally {
    await genpage.dispose();
  }
  return { steps, requests: server.requests.map(describe(minted())) };
}

// The host the Node binding hands its backend: a fresh copy of the binding is loaded while the engine's factory is wrapped, so the
// host is the binding's own, not a copy of it written here. The cached binding and the factory are put back as they were.
function nodeBindingHost() {
  const engine = require(path.join(ENGINE_ROOT, ENTRY));
  const real = engine.createGenpageBackend;
  const cached = require.cache[BINDING];
  let host;
  engine.createGenpageBackend = (given) => { host = given; return real(given); };
  delete require.cache[BINDING];
  try {
    require(BINDING);
  } finally {
    engine.createGenpageBackend = real;
    if (cached) require.cache[BINDING] = cached;
    else delete require.cache[BINDING];
  }
  assert.ok(host, 'the binding made its backend over a host');
  return host;
}

async function runAll(makeGenpageSdk, toSource = (value) => value) {
  const got = {};
  for (const [name, [create, update]] of Object.entries(CASES)) got[name] = await record(makeGenpageSdk, toSource(create), toSource(update));
  return got;
}

function bareBackend(transform) {
  const { exports, context } = loadBare({ backend: ENTRY }, transform ? { transform } : {});
  const realmBytes = vm.runInContext('(numbers) => new Uint8Array(numbers)', context);
  // A source given as bytes is the realm's own Uint8Array, as a host that is not Node hands it; text stays text.
  const toSource = (value) => (Buffer.isBuffer(value) ? realmBytes(Array.from(value)) : value);
  return { backend: exports.backend.createGenpageBackend(nodeBindingHost()), toSource };
}

test('the page backend in a bare V8 realm sends every request and gives every answer the Node binding does, as recorded before the move', async () => {
  const onNode = await runAll(require(BINDING).makeGenpageSdk);
  const { backend, toSource } = bareBackend();
  const bare = await runAll(backend.makeGenpageSdk, toSource);
  const expected = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
  for (const name of Object.keys(CASES)) {
    assert.deepStrictEqual(bare[name], onNode[name], `${name}: bare V8 = Node`);
    assert.deepStrictEqual(bare[name], expected[name], `${name}: bare V8 = recorded before the move`);
  }
  // Control: the cases cover a create and an update that send, a refusal of bytes that are not UTF-8, and the 200,000-byte body.
  assert.equal(onNode['latin1-only text'].steps.length, 2);
  assert.ok(onNode['invalid UTF-8'].steps[0].failure, 'invalid UTF-8 is refused');
  assert.ok(onNode['a 200,000-byte source'].requests.some((r) => r.length > 200000), 'the big source is sent');
});

test('a mutant of the page backend that reaches a Node global fails the bare V8 proof', async () => {
  const onNode = await runAll(require(BINDING).makeGenpageSdk, (value) => value);
  const mutant = (abs, source) => {
    if (abs !== path.join(ENGINE_ROOT, ENTRY)) return source;
    // A create that asks Node whether its source is a Buffer, as code written for Node only would.
    const reached = source.replace('const source = sourceText(args.source);', 'const source = sourceText(Buffer.isBuffer(args.source) ? new Uint8Array(args.source) : args.source);');
    assert.notEqual(reached, source, 'the mutation applies');
    return reached;
  };
  const { backend, toSource } = bareBackend(mutant);
  const bare = await runAll(backend.makeGenpageSdk, toSource);
  assert.notDeepStrictEqual(bare, onNode);
  assert.match(bare['latin1-only text'].steps[0].failure.message, /Buffer is not defined/, 'the create reached Buffer, which the realm has not');
});
