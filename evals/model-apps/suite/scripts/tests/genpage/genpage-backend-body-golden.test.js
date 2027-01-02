'use strict'; // @test area=genpage layer=root kind=pin
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// A golden of every request the page backend (host/genpage-sdk.js) sends for page sources of every byte shape it can be handed — text that is
// latin1 only, UTF-8 beyond latin1, bytes that are not UTF-8 (a lone continuation byte, an overlong form, a sequence cut at the end, an encoded
// surrogate), NUL bytes, a BOM, CRLF and LF lines, an empty source, a null one and a 200,000-byte one — recorded from the backend before it
// moved into the engine (fixtures/genpage-backend-bodies.json; the cases are helpers/genpage-body-cases.js). Each request is kept as its
// method, path, headers (a declared length among them), the kind of its body and the bytes of it (length and SHA-256), with the answer the
// backend gave the caller, so a move that changes a decoding decision, a byte of a body or the order of the requests fails here.
// `BODY_GOLDEN_WRITE=1` rewrites the fixture: done once, on the code before the move, never to make a later run pass.
require('../helpers/own-temp-folder.js');
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { makeGenpageSdk } = require('../../../../../../plugins/model-apps/scripts/host/genpage-sdk.js');
const { CASES, runAll } = require('../helpers/genpage-body-cases.js');

const FIXTURE = path.join(SORTED_TESTS_DIR, 'fixtures', 'genpage-backend-bodies.json');

test('every request the page backend sends, for every byte shape of a page source, is the one recorded before the move — byte for byte, in order', async () => {
  const got = await runAll(makeGenpageSdk);
  if (process.env.BODY_GOLDEN_WRITE === '1') fs.writeFileSync(FIXTURE, `${JSON.stringify(got, null, 1)}\n`);
  const expected = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
  for (const name of Object.keys(CASES)) assert.deepStrictEqual(got[name], expected[name], name);
  assert.deepStrictEqual(Object.keys(got), Object.keys(expected));
});
