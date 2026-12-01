'use strict'; // @test area=build layer=unit kind=golden
// What the create pin's screen answers over the writes a build meets (engine/tests/helpers/publication-pin-screen-vectors.js makes
// them), and the text it reads a request body as. Pinned as a golden of plain data captured from the module before its state was
// made per screen and its URL parser taken from its caller, so a change that alters one answer or one word fails. The library
// module (one screen bound to Node) and a screen the engine makes over the url port both answer it.
// Regenerate (only for an intended change) with UPDATE_GOLDENS=1.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { screenVectors } = require('../../engine/tests/helpers/publication-pin-screen-vectors.js');

const GOLDEN = path.join(__dirname, 'golden', 'publication-pin-screen-vectors.json');
const text = (vectors) => `${JSON.stringify(vectors, null, 1)}\n`;

function bodyTextVectors(bodyText) {
  return [
    ['string', bodyText('{"a":1}')],
    ['Buffer', bodyText(Buffer.from('{"a":"é"}', 'utf8'))],
    ['Buffer, invalid UTF-8', bodyText(Buffer.from([0x7b, 0xff, 0x7d]))],
    ['Uint8Array', bodyText(new Uint8Array([0x7b, 0x7d]))],
    ['null', bodyText(null)],
    ['undefined', bodyText(undefined)],
    ['number', bodyText(5)],
  ];
}

test('the create pin screen answers what the golden holds (Node, library module)', () => {
  const screen = require('../lib/publication-pin-screen.js');
  const vectors = { screen: screenVectors(screen), bodyText: bodyTextVectors(screen.bodyText) };
  if (process.env.UPDATE_GOLDENS === '1') fs.writeFileSync(GOLDEN, text(vectors));
  assert.equal(text(vectors), fs.readFileSync(GOLDEN, 'utf8'));
});

const { makePublicationPinScreen } = require('../../engine/gates/publication-pin-screen.js');
const { createNodeUrl } = require('../host/node/url.js');

test('a screen the engine makes over the url port answers what the golden holds', () => {
  assert.deepEqual(screenVectors(makePublicationPinScreen({ url: createNodeUrl() })), JSON.parse(fs.readFileSync(GOLDEN, 'utf8')).screen);
});

test('two screens keep their own record of what a per-attempt pin let through', () => {
  const one = makePublicationPinScreen({ url: createNodeUrl() });
  const two = makePublicationPinScreen({ url: createNodeUrl() });
  const id = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
  const pin = { collection: 'savedqueries', idField: 'savedqueryid', id, compact: id.replace(/-/g, ''), perAttempt: true, matches: () => true, onAnswer() {} };
  const body = JSON.stringify({ savedqueryid: id });
  const token = {};
  assert.equal(one.screenPinnedWrite(pin, 'POST', '/savedqueries', body, false, token), null);
  assert.equal(two.answerTo(token), null);
  assert.equal(two.screenPinnedWrite(pin, 'POST', '/savedqueries', body, false, {}), null);
  assert.equal(typeof one.answerTo(token), 'function');
});

test('a screen is refused without a url port, by name', () => {
  for (const ports of [undefined, {}, { url: {} }]) {
    assert.throws(() => makePublicationPinScreen(ports), (err) => err instanceof TypeError && err.code === 'PORT_MISSING' && (err.ports.includes('url.parse') || err.ports.includes('url')));
  }
});
