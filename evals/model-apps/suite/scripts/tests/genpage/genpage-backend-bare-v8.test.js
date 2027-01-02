'use strict'; // @test area=genpage layer=unit kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The bare-V8 proof of the page backend (engine/features/app/genpage-backend.js). The backend and the engine modules it requires are
// loaded into a vm context with no Node global (engine/tests/helpers/bare-vm.js: no Buffer, timers, TextDecoder, crypto or require of
// a built-in), and made over the very host the Node binding (host/genpage-sdk.js) hands its own backend — taken by wrapping the engine's
// factory while a fresh copy of the binding loads. A page is then created and updated through it, for page sources of every byte shape
// the body golden pins (genpage-backend-body-golden.test.js, helpers/genpage-body-cases.js), against the fake page server and the REAL vendored SDK, and every request
// (method, path, headers, the kind, length and SHA-256 of its body, in order) and every answer must be the one the Node binding gives and
// the one recorded before the move (fixtures/genpage-backend-bodies.json). A source given as bytes is the realm's own Uint8Array, as a
// host that is not Node hands it. A mutant of the backend that reaches a Node global (Buffer) must fail the comparison.
//
// What stays on the host, by design: the vendored SDK and its compiler, the HTTP client, the throwaway workspace folder and its removal,
// the page turn records and the compiler identity read from the committed provenance files (the Node binding's hand-ins).
require('../helpers/own-temp-folder.js');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { loadBare, ENGINE_ROOT } = require('../../../engine/tests/helpers/bare-vm.js');
// The body golden's cases, so the fixture recorded before the move is the third witness.
const { CASES, record, runAll } = require('../helpers/genpage-body-cases.js');

const ENTRY = 'features/app/genpage-backend.js';
const BINDING = require.resolve('../../../../../../plugins/model-apps/scripts/host/genpage-sdk.js');
const FIXTURE = path.join(SORTED_TESTS_DIR, 'fixtures', 'genpage-backend-bodies.json');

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
  // Control: the cases cover a create, an update and a published read that send, refusals of bytes that are not UTF-8 (in a create and in
  // an update), and the 200,000-byte body.
  assert.deepEqual(onNode['latin1-only text'].steps.map((s) => s.step), ['create', 'update', 'publishedDiffers']);
  assert.ok(onNode['invalid UTF-8'].steps[0].failure, 'invalid UTF-8 is refused');
  assert.ok(onNode['an overlong form in an update'].steps[1].failure, 'an overlong form in an update is refused');
  assert.ok(onNode['a 200,000-byte source'].requests.some((r) => r.length > 200000), 'the big source is sent');
});

test('a mutant of the page backend that reaches a Node global fails the bare V8 proof', async () => {
  // One case is enough to see the mutant reach Node; running them all again would double the file's time.
  const [create, update] = CASES['latin1-only text'];
  const onNode = await record(require(BINDING).makeGenpageSdk, create, update);
  const mutant = (abs, source) => {
    if (abs !== path.join(ENGINE_ROOT, ENTRY)) return source;
    // A create that asks Node whether its source is a Buffer, as code written for Node only would.
    const reached = source.replace('const source = sourceText(args.source);', 'const source = sourceText(Buffer.isBuffer(args.source) ? new Uint8Array(args.source) : args.source);');
    assert.notEqual(reached, source, 'the mutation applies');
    return reached;
  };
  const { backend, toSource } = bareBackend(mutant);
  const bare = await record(backend.makeGenpageSdk, create, update, toSource);
  assert.notDeepStrictEqual(bare, onNode);
  assert.match(bare.steps[0].failure.message, /Buffer is not defined/, 'the create reached Buffer, which the realm has not');
});
