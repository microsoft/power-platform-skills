'use strict';
// The page sources of every byte shape the page backend is pinned for, and how a run of them is recorded, shared by the body golden
// (genpage-backend-body-golden.test.js, which keeps the record of the code before the backend moved into the engine) and the bare-V8
// proof (genpage-backend-bare-v8.test.js, which runs the same cases in a realm with no Node global and compares with that record).
// Each case is the source a create is handed and the one an update of that page is handed (null: the create is refused, so no update is
// ever asked). A run records every request — method, path, headers (a declared length among them), the kind of its body and its bytes
// (length and SHA-256) — and what the caller was answered: the create, the update, and the published copy compared with the last source.
const { FakeGenPageServer, INSTANCE, ACCOUNT_TABLE: accountTable } = require('./fake-genpage-server.js');
const { sha256 } = require('../../../../../../plugins/model-apps/engine/support/hash.js');

const page = (body) => `import * as React from 'react';\nexport default function Page() { return <div>${body}</div>; }\n`;
const big = () => {
  const head = page('Big');
  return head + `// ${'x'.repeat(200000 - head.length - 4)}\n`;
};
// A valid page with raw bytes put where its text is: `<div>A<bytes></div>`.
const withBytes = (text, bytes) => {
  const [before, after] = page(`${text}\u0000`).split('\u0000');
  return Buffer.concat([Buffer.from(before, 'utf8'), Buffer.from(bytes), Buffer.from(after, 'utf8')]);
};

const CASES = {
  'latin1-only text': [page('Café ñ ü'), page('Café ñ ü ß')],
  'latin1-only text as UTF-8 bytes': [Buffer.from(page('Café ñ'), 'utf8'), Buffer.from(page('Café ñ ö'), 'utf8')],
  'latin1-only text as latin1 bytes': [Buffer.from(page('Café ñ'), 'latin1'), Buffer.from(page('Café ü'), 'latin1')],
  'UTF-8 beyond latin1': [page('日本 € 🙂'), Buffer.from(page('日本 € 🙂 ✓'), 'utf8')],
  'invalid UTF-8': [Buffer.concat([Buffer.from(page('A')), Buffer.from([0xc3, 0x28, 0xff])]), null],
  'invalid UTF-8 in an update': [page('Valid'), Buffer.concat([Buffer.from(page('Valid')), Buffer.from([0xf8, 0x88, 0x80])])],
  'a BOM': [Buffer.from(`\uFEFF${page('Bom')}`, 'utf8'), `\uFEFF${page('Bom 2')}`],
  'CRLF lines': [page('Crlf').replace(/\n/g, '\r\n'), Buffer.from(page('Crlf 2').replace(/\n/g, '\r\n'), 'utf8')],
  'LF lines': [page('Lf'), page('Lf').replace(/\n/g, '\r\n')],
  'an empty source': ['', Buffer.alloc(0)],
  'a 200,000-byte source': [big(), Buffer.from(big().replace('Big', 'Bigger'), 'utf8')],
  'a lone continuation byte': [withBytes('Lone', [0x80]), null],
  'a lone continuation byte in an update': [page('Lone'), withBytes('Lone', [0xbf])],
  'an overlong form': [withBytes('Over', [0xc0, 0xaf]), null],
  'an overlong form in an update': [page('Over'), withBytes('Over', [0xe0, 0x80, 0xaf])],
  'a sequence truncated at the end': [Buffer.concat([Buffer.from(page('Cut')), Buffer.from([0xe2, 0x82])]), null],
  'a sequence truncated at the end of an update': [page('Cut'), Buffer.concat([Buffer.from(page('Cut')), Buffer.from([0xf0, 0x9f, 0x99])])],
  'a UTF-8-encoded surrogate': [withBytes('Sur', [0xed, 0xa0, 0x80]), null],
  'a UTF-8-encoded surrogate in an update': [page('Sur'), withBytes('Sur', [0xed, 0xbf, 0xbf])],
  'NUL bytes': [withBytes('Nul', [0x00]), page('N\u0000ul')],
  'a null source': [null, null],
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
// Answers cross a realm as JSON: an object made in a bare realm has that realm's prototypes.
const plain = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
const answerOf = (out) => plain({ pageId: out.pageId, unchanged: !!out.unchanged, publish: out.publish && out.publish.kind, warnings: out.warnings });
const failureOf = (error) => ({ code: error.code || null, message: String(error.message) });

// `toSource` turns a case's source into what is handed (a bare realm hands its own bytes).
async function record(makeGenpageSdk, create, update, toSource = (value) => value) {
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
    let asked = { name: 'Golden', source: toSource(create), dataSources: 'account', model: 'm1', prompt: 'make it', agentMessage: 'made' };
    try {
      const out = await genpage.create(asked);
      pageId = out.pageId;
      steps.push({ step: 'create', answer: answerOf(out) });
    } catch (error) {
      steps.push({ step: 'create', failure: failureOf(error) });
    }
    if (pageId && update !== null) {
      const again = { source: toSource(update), prompt: 'again', agentMessage: 'again' };
      try {
        steps.push({ step: 'update', answer: answerOf(await genpage.update(pageId, again)) });
        asked = { ...asked, ...again };
      } catch (error) {
        steps.push({ step: 'update', failure: failureOf(error) });
      }
    }
    if (pageId) {
      // The published copy is read back and decoded (as UTF-8, fatally) and compared with what was last asked: the read path of a body.
      try {
        steps.push({ step: 'publishedDiffers', answer: plain(await genpage.publishedDiffers(pageId, asked)) });
      } catch (error) {
        steps.push({ step: 'publishedDiffers', failure: failureOf(error) });
      }
    }
  } finally {
    await genpage.dispose();
  }
  return { steps, requests: server.requests.map(describe(minted())) };
}

async function runAll(makeGenpageSdk, toSource) {
  const got = {};
  for (const [name, [create, update]] of Object.entries(CASES)) got[name] = await record(makeGenpageSdk, create, update, toSource);
  return got;
}

module.exports = { CASES, record, runAll };
