'use strict'; // @test area=genpage layer=root kind=pin
// A golden of every request the page backend (lib/genpage-sdk.js) sends for page sources of every byte shape it can be handed — text that is
// latin1 only, UTF-8 beyond latin1, bytes that are not UTF-8, a BOM, CRLF and LF lines, an empty source and a 200,000-byte one — recorded from
// the backend before it moved into the engine (fixtures/genpage-backend-bodies.json). Each request is kept as its method, path, headers
// (a declared length among them), the kind of its body and the bytes of it (length and SHA-256), with the answer the backend gave the caller,
// so a move that changes a decoding decision, a byte of a body or the order of the requests fails here. `UGEN_GOLDEN_WRITE=1` rewrites the
// fixture: done once, on the code before the move, never to make a later run pass.
require('./helpers/own-temp-folder.js');
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { makeGenpageSdk } = require('../lib/genpage-sdk.js');
const { FakeGenPageServer, INSTANCE, ACCOUNT_TABLE: accountTable } = require('./helpers/fake-genpage-server.js');
const { sha256 } = require('../../engine/support/hash.js');

const FIXTURE = path.join(__dirname, 'fixtures', 'genpage-backend-bodies.json');
const page = (body) => `import * as React from 'react';\nexport default function Page() { return <div>${body}</div>; }\n`;
const big = () => {
  const head = page('Big');
  return head + `// ${'x'.repeat(200000 - head.length - 4)}\n`;
};

// Each case: the source a create is handed, then the one an update of that page is handed.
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
// The vendored SDK mints the ids of its own change sets and `$batch` boundaries; those are not the backend's, so each is replaced, in
// headers and in text bodies, by its ordinal in the run (`uuid-1`, …) before the bytes are hashed. The length is of the bytes as sent.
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
const answerOf = (out) => ({ pageId: out.pageId, unchanged: !!out.unchanged, publish: out.publish && out.publish.kind, warnings: out.warnings });
const failureOf = (error) => ({ code: error.code || null, message: String(error.message) });

async function record(create, update) {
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

test('every request the page backend sends, for every byte shape of a page source, is the one recorded before the move — byte for byte, in order', async () => {
  const got = {};
  for (const [name, [create, update]] of Object.entries(CASES)) got[name] = await record(create, update);
  if (process.env.UGEN_GOLDEN_WRITE === '1') fs.writeFileSync(FIXTURE, `${JSON.stringify(got, null, 1)}\n`);
  const expected = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
  for (const name of Object.keys(CASES)) assert.deepStrictEqual(got[name], expected[name], name);
  assert.deepStrictEqual(Object.keys(got), Object.keys(expected));
});
