'use strict'; // @test area=genpage layer=root kind=pin
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// A golden of what the app component limit (host/app-component-scope.js) reads from a request body and sends in its place — the body given
// as text, a Buffer, a plain Uint8Array, bytes made in another realm, `null`, an object; bytes that are not UTF-8 (a lone continuation
// byte, an overlong form, a sequence cut at the end, an encoded surrogate), NUL bytes, a 200,000-byte body — for the action it cuts, a
// `$batch` and any other address, through `post` and `postRaw`, with and without a declared Content-Length. Recorded from the limit before it moved into the engine
// (fixtures/app-component-scope-bodies.json): what reached the client (the kind of each body, its bytes, the options), what the caller was
// answered, or the refusal. `BODY_GOLDEN_WRITE=1` rewrites the fixture: done once, on the code before the move, never to make a later run pass.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { makeAppComponentScope } = require('../../../../../../plugins/model-apps/scripts/host/app-component-scope.js');
const { sha256 } = require('../../../../../../plugins/model-apps/engine/support/hash.js');

const FIXTURE = path.join(SORTED_TESTS_DIR, 'fixtures', 'app-component-scope-bodies.json');
const API = 'https://contoso.crm.dynamics.com/api/data/v9.0';
const APP = '11111111-2222-4333-8444-555555555555';
const OTHER_APP = '99999999-2222-4333-8444-555555555555';
const VIEW = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const FORM = 'ffffffff-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const action = (app, components) => ({ AppId: app, Components: components });
const LIMITED = action(APP, [{ '@odata.type': 'Microsoft.Dynamics.CRM.savedquery', savedqueryid: VIEW }, { '@odata.type': 'Microsoft.Dynamics.CRM.systemform', formid: FORM }]);
const LIMITED_TEXT = JSON.stringify(LIMITED);
const otherRealm = (bytes) => vm.runInNewContext(`new Uint8Array([${[...bytes].join(',')}])`);
const guardedPin = (app) => [
  '--batch_0001', 'Content-Type: multipart/mixed;boundary=changeset_0002', '',
  '--changeset_0002', 'Content-Type: application/http', 'Content-Transfer-Encoding: binary', 'Content-ID: 1', '',
  `PATCH ${API}/appmodules(${app}) HTTP/1.1`, 'Content-Type: application/json;type=entry', 'If-Match: W/"7"', '', '{}',
  '--changeset_0002', 'Content-Type: application/http', 'Content-Transfer-Encoding: binary', 'Content-ID: 2', '',
  `POST ${API}/AddAppComponents HTTP/1.1`, 'Content-Type: application/json;type=entry', '', JSON.stringify(action(app, [{ savedqueryid: VIEW }])),
  '--changeset_0002', 'Content-Type: application/http', 'Content-Transfer-Encoding: binary', 'Content-ID: 3', '',
  `PATCH ${API}/appmodules(${app})?$select=appmoduleid HTTP/1.1`, 'Content-Type: application/json;type=entry', 'Prefer: return=representation', '', '{}',
  '--changeset_0002--', '--batch_0001--', '',
].join('\r\n');
const LENGTH = { headers: { 'Content-Length': '999', 'content-length': '998', Accept: 'application/json' } };
// The action's JSON with raw bytes put inside a string of it: `{"Note":"<bytes>","AppId":…}`.
const actionWithBytes = (bytes) => Buffer.concat([Buffer.from('{"Note":"'), Buffer.from(bytes), Buffer.from(`",${LIMITED_TEXT.slice(1)}`)]);
// The action's JSON padded by a note to exactly 200,000 bytes.
const BIG_TEXT = ((pad) => JSON.stringify({ ...LIMITED, Note: 'x'.repeat(200000 - pad) }))(JSON.stringify({ ...LIMITED, Note: '' }).length);

// [method, address, body, options]
const CASES = {
  'action, text, postRaw': ['postRaw', `${API}/AddAppComponents`, LIMITED_TEXT, LENGTH],
  'action, text, post': ['post', `${API}/AddAppComponents`, LIMITED_TEXT, undefined],
  'action, object, post, length declared': ['post', `${API}/AddAppComponents`, LIMITED, LENGTH],
  'action, object, post, exact length': ['post', `${API}/AddAppComponents`, action(APP, [{ savedqueryid: VIEW }]), { headers: { 'Content-Length': String(JSON.stringify(action(APP, [{ savedqueryid: VIEW }])).length) } }],
  'action, Buffer, postRaw': ['postRaw', `${API}/AddAppComponents`, Buffer.from(LIMITED_TEXT, 'utf8'), LENGTH],
  'action, Uint8Array, postRaw': ['postRaw', `${API}/AddAppComponents`, new Uint8Array(Buffer.from(LIMITED_TEXT, 'utf8')), LENGTH],
  'action, Uint8Array view at an offset, postRaw': ['postRaw', `${API}/AddAppComponents`, ((b) => new Uint8Array(b.buffer, b.byteOffset + 2, b.length - 4))(Buffer.from(`xx${LIMITED_TEXT}yy`, 'utf8')), undefined],
  'action, bytes of another realm, postRaw': ['postRaw', `${API}/AddAppComponents`, otherRealm(Buffer.from(LIMITED_TEXT, 'utf8')), LENGTH],
  'action, bytes of another realm, post': ['post', `${API}/AddAppComponents`, otherRealm(Buffer.from(LIMITED_TEXT, 'utf8')), undefined],
  'action, null, postRaw': ['postRaw', `${API}/AddAppComponents`, null, undefined],
  'action, null, post': ['post', `${API}/AddAppComponents`, null, undefined],
  'action, text beyond latin1, postRaw': ['postRaw', `${API}/AddAppComponents`, JSON.stringify({ ...LIMITED, Note: '日本 € café' }), LENGTH],
  'action, UTF-8 bytes beyond latin1, postRaw': ['postRaw', `${API}/AddAppComponents`, Buffer.from(JSON.stringify({ ...LIMITED, Note: '日本 € café' }), 'utf8'), LENGTH],
  'action, latin1 bytes, postRaw': ['postRaw', `${API}/AddAppComponents`, Buffer.from(JSON.stringify({ ...LIMITED, Note: 'café' }), 'latin1'), LENGTH],
  'action, bytes with a BOM, postRaw': ['postRaw', `${API}/AddAppComponents`, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(LIMITED_TEXT)]), undefined],
  'action, text with a BOM, postRaw': ['postRaw', `${API}/AddAppComponents`, `\uFEFF${LIMITED_TEXT}`, undefined],
  'action, invalid UTF-8, postRaw': ['postRaw', `${API}/AddAppComponents`, Buffer.from([0x7b, 0xc3, 0x28, 0x7d]), undefined],
  'action, CRLF text, postRaw': ['postRaw', `${API}/AddAppComponents`, JSON.stringify(LIMITED, null, 1).replace(/\n/g, '\r\n'), LENGTH],
  'action, empty text, postRaw': ['postRaw', `${API}/AddAppComponents`, '', undefined],
  'action, empty bytes, postRaw': ['postRaw', `${API}/AddAppComponents`, new Uint8Array(0), undefined],
  'action, nothing owned left, postRaw': ['postRaw', `${API}/AddAppComponents`, JSON.stringify(action(APP, [{ savedqueryid: VIEW }, { formid: FORM }])), undefined],
  'action, another app, Buffer, postRaw': ['postRaw', `${API}/AddAppComponents`, Buffer.from(JSON.stringify(action(OTHER_APP, [{ formid: FORM }]))), LENGTH],
  'action, another app, bytes of another realm, post': ['post', `${API}/AddAppComponents`, otherRealm(Buffer.from(JSON.stringify(action(OTHER_APP, [])))), undefined],
  'other address, text': ['postRaw', `${API}/accounts`, '{"name":"a"}', LENGTH],
  'other address, Buffer': ['postRaw', `${API}/accounts`, Buffer.from('{"name":"é"}', 'utf8'), LENGTH],
  'other address, Uint8Array': ['post', `${API}/accounts`, new Uint8Array(Buffer.from('{"name":"é"}', 'utf8')), LENGTH],
  'other address, bytes of another realm': ['post', `${API}/accounts`, otherRealm(Buffer.from('{"name":"a"}')), undefined],
  'other address, null': ['post', `${API}/accounts`, null, undefined],
  'other address, latin1 bytes naming the action': ['postRaw', `${API}/$batch`, Buffer.from('POST /AddAppComponents HTTP/1.1 é', 'latin1'), undefined],
  'other address, invalid UTF-8 bytes': ['postRaw', `${API}/$batch`, Buffer.from([0x2d, 0x2d, 0xff, 0xfe]), undefined],
  'guarded pin, text': ['postRaw', `${API}/$batch`, guardedPin(APP), undefined],
  'guarded pin, Buffer': ['postRaw', `${API}/$batch`, Buffer.from(guardedPin(APP), 'utf8'), undefined],
  'guarded pin, Uint8Array': ['postRaw', `${API}/$batch`, new Uint8Array(Buffer.from(guardedPin(APP), 'utf8')), undefined],
  'guarded pin, bytes of another realm': ['postRaw', `${API}/$batch`, otherRealm(Buffer.from(guardedPin(APP), 'utf8')), undefined],
  'guarded pin, another app, Buffer': ['postRaw', `${API}/$batch`, Buffer.from(guardedPin(OTHER_APP), 'utf8'), undefined],
  'action, a lone continuation byte, postRaw': ['postRaw', `${API}/AddAppComponents`, actionWithBytes([0x80]), LENGTH],
  'action, an overlong form, postRaw': ['postRaw', `${API}/AddAppComponents`, actionWithBytes([0xc0, 0xaf]), LENGTH],
  'action, a sequence truncated at the end, postRaw': ['postRaw', `${API}/AddAppComponents`, Buffer.concat([Buffer.from(LIMITED_TEXT), Buffer.from([0xe2, 0x82])]), LENGTH],
  'action, a UTF-8-encoded surrogate, postRaw': ['postRaw', `${API}/AddAppComponents`, actionWithBytes([0xed, 0xa0, 0x80]), LENGTH],
  'action, NUL bytes, postRaw': ['postRaw', `${API}/AddAppComponents`, actionWithBytes([0x00]), LENGTH],
  'action, NUL bytes between values, postRaw': ['postRaw', `${API}/AddAppComponents`, Buffer.concat([Buffer.from(LIMITED_TEXT), Buffer.from([0x00])]), LENGTH],
  'action, escaped NUL text, postRaw': ['postRaw', `${API}/AddAppComponents`, JSON.stringify({ ...LIMITED, Note: 'a\u0000b' }), LENGTH],
  'action, 200,000-byte text, postRaw': ['postRaw', `${API}/AddAppComponents`, BIG_TEXT, LENGTH],
  'action, 200,000-byte Buffer, postRaw': ['postRaw', `${API}/AddAppComponents`, Buffer.from(BIG_TEXT, 'utf8'), LENGTH],
  'action, 200,000 bytes of another realm, post': ['post', `${API}/AddAppComponents`, otherRealm(Buffer.from(BIG_TEXT, 'utf8')), undefined],
  'other address, 200,000-byte Buffer': ['postRaw', `${API}/accounts`, Buffer.from(BIG_TEXT, 'utf8'), LENGTH],
  'other address, an overlong form': ['postRaw', `${API}/accounts`, actionWithBytes([0xc0, 0xaf]), LENGTH],
  'other address, null, postRaw': ['postRaw', `${API}/accounts`, null, LENGTH],
  'address as a URL': ['postRaw', new URL(`${API}/AddAppComponents`), LIMITED_TEXT, undefined],
  'address that cannot be read': ['postRaw', `${API}/Add%ZZAppComponents`, LIMITED_TEXT, undefined],
};

function kindOf(body) {
  if (body === undefined) return 'undefined';
  if (body === null) return 'null';
  if (typeof body === 'string') return 'string';
  if (Buffer.isBuffer(body)) return 'Buffer';
  if (body instanceof Uint8Array) return 'Uint8Array';
  if (Object.getPrototypeOf(body) === Object.prototype) return 'object';
  return Object.prototype.toString.call(body);
}
function bytesOf(body) {
  if (body === undefined || body === null) return Buffer.alloc(0);
  if (typeof body === 'string') return Buffer.from(body, 'utf8');
  if (body instanceof Uint8Array) return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  return Buffer.from(JSON.stringify(body), 'utf8');
}
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const minted = (text) => { const seen = new Map(); return text.replace(UUID, (id) => (/^[0-9a-f]{8}-2222-/.test(id) || /^[a-f]{8}-bbbb-/.test(id) ? id : (seen.has(id) || seen.set(id, `uuid-${seen.size + 1}`), seen.get(id)))); };

async function record([method, address, body, options]) {
  const calls = [];
  const client = {
    post: async (url, b, o) => { calls.push(['post', url, b, o]); return { status: 201, headers: {}, body: {} }; },
    postRaw: async (url, b, o) => { calls.push(['postRaw', url, b, o]); return { status: 200, headers: {}, body: '' }; },
    get: async () => ({ status: 200 }),
  };
  const scope = makeAppComponentScope();
  const wrapped = scope.wrap(client);
  const out = {};
  await scope.limit(APP, { views: [VIEW] }, async () => {
    try {
      const answer = await wrapped[method](address, body, options);
      out.answer = answer && { status: answer.status, headers: JSON.parse(minted(JSON.stringify(answer.headers))), body: answer.body === undefined ? '<undefined>' : minted(String(answer.body)) };
    } catch (error) {
      out.refused = { name: error.name, code: error.code, message: error.message };
    }
  });
  out.sent = calls.map(([m, url, b, o]) => ({
    method: m, address: kindOf(url) === 'string' ? url : `<${kindOf(url)}>`, kind: kindOf(b), sameAsGiven: b === body, length: bytesOf(b).length, sha256: sha256(bytesOf(b)), options: o === options ? '<as given>' : o,
  }));
  return out;
}

test('what the app component limit reads from a body, in every representation, and what it sends in its place, is what it did before the move', async () => {
  const got = {};
  for (const [name, args] of Object.entries(CASES)) got[name] = await record(args);
  if (process.env.BODY_GOLDEN_WRITE === '1') fs.writeFileSync(FIXTURE, `${JSON.stringify(got, null, 1)}\n`);
  const expected = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
  for (const name of Object.keys(CASES)) assert.deepStrictEqual(got[name], expected[name], name);
  assert.deepStrictEqual(Object.keys(got), Object.keys(expected));
});
