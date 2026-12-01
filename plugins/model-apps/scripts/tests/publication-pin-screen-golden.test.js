'use strict'; // @test area=build layer=unit kind=golden
// What the create pin's screen answers over the writes a build meets (engine/tests/helpers/publication-pin-screen-vectors.js makes
// them), and the text it reads a request body as. Pinned as a golden of plain data captured from the module before its state was
// made per screen and its URL parser taken from its caller, so a change that alters one answer or one word fails.
// Regenerate (only for an intended change) with UPDATE_GOLDENS=1.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { screenVectors } = require('../../engine/tests/helpers/publication-pin-screen-vectors.js');

const GOLDEN = path.join(__dirname, 'golden', 'publication-pin-screen-vectors.json');
// A Windows checkout (core.autocrlf) gives the committed golden CRLF line ends; the vectors are compared as LF text.
const readGolden = () => fs.readFileSync(GOLDEN, 'utf8').replace(/\r\n/g, '\n');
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
  assert.equal(text(vectors), readGolden());
});
