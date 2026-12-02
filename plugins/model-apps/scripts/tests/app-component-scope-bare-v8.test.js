'use strict'; // @test area=genpage layer=unit kind=behaviour
// The bare-V8 proof of the app component limit (engine/features/app/app-component-scope.js). The module and the engine support it
// requires are loaded into a vm context with no Node global (helpers/bare-context.js: no Buffer, URL, TextDecoder or require), given
// the engine's own byte port (engine/ports/host-bytes.js, loaded into the same realm) and, as the host's, a URL parse, an SdkError
// maker and a UUID. The same requests — text, bytes, a byte order mark, latin1 and invalid UTF-8, a $batch that names the action, the
// SDK's guarded pin, a declared Content-Length — are sent through it and through the Node binding (lib/app-component-scope.js), and
// what reaches the client, what the caller is answered and what is refused must be the same. The one difference allowed is the
// one the host decides: Node sends a copy of a Buffer as a Buffer, the bare host its own bytes; both are compared as their bytes.
// A mutant of the module that reaches a Node global (Buffer) must fail the comparison, so the proof can see such a reach.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs');
const { loadBare } = require('./helpers/bare-context.js');
const { makeAppComponentScope } = require('../lib/app-component-scope.js');
const { nodeUrlFacts } = require('../../engine/tests/helpers/node-url-facts.js');

const ENGINE = path.join(__dirname, '..', '..', 'engine');
const MODULE = path.join(ENGINE, 'features', 'app', 'app-component-scope.js');
const FILES = [MODULE, path.join(ENGINE, 'ports', 'host-bytes.js'), ...['required-ports', 'utf8', 'bytes', 'errors'].map((name) => path.join(ENGINE, 'support', `${name}.js`))];

const API = 'https://contoso.crm.dynamics.com/api/data/v9.0';
const APP = '11111111-2222-4333-8444-555555555555';
const VIEW = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const FORM = 'ffffffff-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const UUID = '00000000-0000-4000-8000-000000000000';
const LIMITED_TEXT = JSON.stringify({ AppId: APP, Components: [{ savedqueryid: VIEW, Note: 'é 日本' }, { formid: FORM }] });
const utf8 = (text) => [...Buffer.from(text, 'utf8')];
const guardedPin = [
  '--batch_0001', 'Content-Type: multipart/mixed;boundary=changeset_0002', '',
  '--changeset_0002', 'Content-Type: application/http', 'Content-Transfer-Encoding: binary', 'Content-ID: 1', '',
  `PATCH ${API}/appmodules(${APP}) HTTP/1.1`, 'Content-Type: application/json;type=entry', 'If-Match: W/"7"', '', '{}',
  '--changeset_0002', 'Content-Type: application/http', 'Content-Transfer-Encoding: binary', 'Content-ID: 2', '',
  `POST ${API}/AddAppComponents HTTP/1.1`, 'Content-Type: application/json;type=entry', '', JSON.stringify({ AppId: APP, Components: [{ savedqueryid: VIEW }] }),
  '--changeset_0002', 'Content-Type: application/http', 'Content-Transfer-Encoding: binary', 'Content-ID: 3', '',
  `PATCH ${API}/appmodules(${APP})?$select=appmoduleid HTTP/1.1`, 'Content-Type: application/json;type=entry', 'Prefer: return=representation', '', '{}',
  '--changeset_0002--', '--batch_0001--', '',
].join('\r\n');
const LENGTH = { headers: { 'Content-Length': '999', 'content-length': '998' } };

// [method, address, body (text, or { bytes } made in the realm that runs the limit), options]
const CASES = {
  'action, text': ['postRaw', `${API}/AddAppComponents`, LIMITED_TEXT, LENGTH],
  'action, UTF-8 bytes': ['postRaw', `${API}/AddAppComponents`, { bytes: utf8(LIMITED_TEXT) }, LENGTH],
  // Shared memory: the engine tells it without naming SharedArrayBuffer, a global a host may lack.
  'action, UTF-8 bytes in shared memory': ['postRaw', `${API}/AddAppComponents`, { bytes: utf8(LIMITED_TEXT), shared: true }, LENGTH],
  'action, bytes with a BOM': ['postRaw', `${API}/AddAppComponents`, { bytes: [0xef, 0xbb, 0xbf, ...utf8(LIMITED_TEXT)] }, undefined],
  'action, latin1 bytes': ['postRaw', `${API}/AddAppComponents`, { bytes: [...Buffer.from(LIMITED_TEXT, 'latin1')] }, undefined],
  'action, invalid UTF-8': ['postRaw', `${API}/AddAppComponents`, { bytes: [0x7b, 0xc3, 0x28, 0x7d] }, undefined],
  'action, nothing owned left': ['postRaw', `${API}/AddAppComponents`, JSON.stringify({ AppId: APP, Components: [{ formid: FORM }] }), undefined],
  'action, lookalike': ['postRaw', `${API}/%41ddAppComponents`, LIMITED_TEXT, undefined],
  'other address, bytes': ['postRaw', `${API}/accounts`, { bytes: utf8('{"name":"é"}') }, LENGTH],
  'batch naming the action, latin1 bytes': ['postRaw', `${API}/$batch`, { bytes: [...Buffer.from('POST /AddAppComponents HTTP/1.1 é', 'latin1')] }, undefined],
  'batch with an unreadable address': ['postRaw', `${API}/$batch`, 'POST /x%ZZ HTTP/1.1\r\n', undefined],
  'guarded pin, bytes': ['postRaw', `${API}/$batch`, { bytes: utf8(guardedPin) }, undefined],
  'address that cannot be read': ['postRaw', 'https://[bad', LIMITED_TEXT, undefined],
};

// What happened to one request, as data both realms can be compared by: what reached the client, or the refusal, and the answer.
const bytesOfSent = (body) => (body !== null && typeof body === 'object' && typeof body.byteLength === 'number' ? { bytes: Array.from(body) } : body);
// A Uint8Array over a SharedArrayBuffer holding `numbers`; its source is also evaluated in the bare realm, so the bytes are that realm's own.
function sharedBytes(numbers) {
  const view = new Uint8Array(new SharedArrayBuffer(numbers.length));
  view.set(numbers);
  return view;
}
async function runCases(scope, makeBytes) {
  const seen = {};
  for (const [name, [method, address, body, options]] of Object.entries(CASES)) {
    const sent = [];
    const client = {
      post: async (url, data, opts) => { sent.push(JSON.parse(JSON.stringify(['post', url, bytesOfSent(data) ?? null, opts ?? null]))); return { status: 204 }; },
      postRaw: async (url, data, opts) => { sent.push(JSON.parse(JSON.stringify(['postRaw', url, bytesOfSent(data) ?? null, opts ?? null]))); return { status: 204, body: '' }; },
    };
    const wrapped = scope.wrap(client);
    const handed = typeof body === 'string' ? body : makeBytes(body.bytes, body.shared === true);
    let outcome;
    try {
      outcome = { answer: JSON.parse(JSON.stringify(await scope.limit(APP, { views: [VIEW] }, () => wrapped[method](address, handed, options)))) };
    } catch (error) {
      outcome = { refused: error.code, message: error.message };
    }
    seen[name] = { sent, ...outcome };
  }
  return seen;
}

function bareScope(readFile) {
  const { context, load } = loadBare({ files: FILES, entry: MODULE, readFile });
  const engine = load(MODULE);
  const { engineHostBytes } = load(path.join(ENGINE, 'ports', 'host-bytes.js'));
  class SdkError extends Error {
    constructor(code, message) {
      super(message);
      this.code = code;
    }
  }
  const scope = engine.makeAppComponentScope({
    hostBytes: engineHostBytes(),
    url: { parse: (text, base) => nodeUrlFacts(text, base) },
    sdkErrors: { make: (code, message) => new SdkError(code, message) },
    addressText: (address) => String(address),
    uuid: () => UUID,
  });
  const makeBytes = (numbers, shared) => require('node:vm').runInContext(shared ? `(${sharedBytes})(${JSON.stringify(numbers)})` : `new Uint8Array(${JSON.stringify(numbers)})`, context);
  return { scope, makeBytes };
}

async function nodeRun() {
  const saved = crypto.randomUUID;
  crypto.randomUUID = () => UUID;
  try {
    return await runCases(makeAppComponentScope(), (numbers, shared) => (shared ? sharedBytes(numbers) : Buffer.from(numbers)));
  } finally {
    crypto.randomUUID = saved;
  }
}

test('the app component limit in a bare V8 realm sends, answers and refuses as the Node binding does', async () => {
  const onNode = await nodeRun();
  const { scope, makeBytes } = bareScope();
  const bare = await runCases(scope, makeBytes);
  assert.deepEqual(bare, onNode);
  // Control: the cases cover a limited send, an answer with nothing sent, a refusal and a pass-through.
  assert.equal(onNode['action, UTF-8 bytes'].sent.length, 1);
  assert.deepEqual(onNode['action, UTF-8 bytes in shared memory'].sent, onNode['action, UTF-8 bytes'].sent);
  assert.equal(onNode['action, nothing owned left'].sent.length, 0);
  assert.equal(onNode['action, invalid UTF-8'].refused, 'APP_COMPONENTS_NOT_LIMITED');
  assert.deepEqual(onNode['other address, bytes'].sent[0][2], { bytes: utf8('{"name":"é"}') });
  assert.match(onNode['guarded pin, bytes'].answer.body, new RegExp(`batchresponse_${UUID}`));
});

test('a mutant of the limit that reaches a Node global fails the bare V8 proof', async () => {
  const onNode = await nodeRun();
  const mutant = (file) => {
    const source = fs.readFileSync(file, 'utf8');
    if (file !== MODULE) return source;
    const reached = source.replace('const bytes = ownedCopy(', 'const bytes = Buffer.from(');
    assert.notEqual(reached, source, 'the mutation applies');
    return reached;
  };
  const { scope, makeBytes } = bareScope(mutant);
  const bare = await runCases(scope, makeBytes);
  assert.notDeepEqual(bare, onNode);
  assert.equal(bare['action, UTF-8 bytes'].refused, 'APP_COMPONENTS_NOT_LIMITED', 'the bytes could not be read without Buffer');
});
