'use strict'; // @test area=build layer=unit kind=golden
// What the create pin's screen answers over the writes a build meets (engine/tests/helpers/publication-pin-screen-vectors.js makes
// them), and the text it reads a request body as. Pinned as a golden of plain data captured from the module before its state was
// made per screen and its URL parser taken from its caller, so a change that alters one answer or one word fails.
// Regenerate (only for an intended change) with UPDATE_GOLDENS=1.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { screenVectors, bodyTextVectors } = require('../../engine/tests/helpers/publication-pin-screen-vectors.js');

const GOLDEN = path.join(__dirname, 'golden', 'publication-pin-screen-vectors.json');
// A Windows checkout (core.autocrlf) gives the committed golden CRLF line ends; the vectors are compared as LF text.
const readGolden = () => fs.readFileSync(GOLDEN, 'utf8').replace(/\r\n/g, '\n');
const text = (vectors) => `${JSON.stringify(vectors, null, 1)}\n`;

test('the create pin screen answers what the golden holds (Node, library module)', () => {
  const screen = require('../lib/publication-pin-screen.js');
  const vectors = { screen: screenVectors(screen), bodyText: bodyTextVectors(screen.bodyText, (numbers) => Buffer.from(numbers), (numbers) => new Uint8Array(numbers)) };
  if (process.env.UPDATE_GOLDENS === '1') fs.writeFileSync(GOLDEN, text(vectors));
  assert.equal(text(vectors), readGolden());
});

// The same vectors on the engine's own modules in a bare-V8 realm (helpers/hosted-realm.js: no Node built-in, no Buffer, no URL),
// the create pin's screen and the withhold-all screen each made over a url parse handed in and the engine's own hostBytes port
// (helpers/publication-screens-hosted.js): every decision, word and record must be the golden's, and nothing may reach outside the
// realm. One row differs, by the host's say: a Uint8Array is that host's bytes, so it is read as text where Node, whose bytes are
// a Buffer, refuses a plain Uint8Array as unreadable.
test('both screens answer what their goldens hold in a bare-V8 realm, over a handed-in url parse and the engine\'s hostBytes', () => {
  const { createHostedRealm } = require('../../engine/tests/helpers/hosted-realm.js');
  const { createRealmCopy } = require('../../engine/tests/helpers/realm-copy.js');
  const { nodeUrlFacts } = require('../../engine/tests/helpers/node-url-facts.js');
  const hosted = createHostedRealm({
    entries: { pin: 'gates/publication-pin-screen.js', withhold: 'gates/withhold-all-batch.js', hostBytes: 'ports/host-bytes.js' },
    helpers: { pinVectors: 'publication-pin-screen-vectors.js', withholdVectors: 'withhold-all-batch-vectors.js', screens: 'publication-screens-hosted.js', odd: 'publication-screen-odd-ports.js' },
  });
  const copy = createRealmCopy({ realm: hosted.realm });
  const bare = copy.toHost(hosted.helpers.screens.hostedPublicationScreens)((t, base) => nodeUrlFacts(t, base));
  const golden = JSON.parse(readGolden());
  const plainRow = (rows) => rows.find(([name]) => name === 'Uint8Array');
  assert.deepEqual(plainRow(golden.bodyText), ['Uint8Array', null]);
  assert.deepEqual(plainRow(bare.bodyText), ['Uint8Array', '{}']);
  const others = (rows) => rows.filter(([name]) => name !== 'Uint8Array');
  assert.equal(text({ screen: bare.screen, bodyText: others(bare.bodyText) }), text({ screen: golden.screen, bodyText: others(golden.bodyText) }));
  const withholdGolden = fs.readFileSync(path.join(__dirname, 'golden', 'withhold-all-batch-vectors.json'), 'utf8').replace(/\r\n/g, '\n');
  assert.equal(text(bare.withhold), withholdGolden);
  // Ports that answer what Node's never do, met the same way in the realm (helpers/publication-screen-odd-ports.js).
  assert.deepEqual(copy.toHost(hosted.helpers.odd.oddPortRows)(), require('../../engine/tests/helpers/publication-screen-odd-ports.js').ODD_PORT_EXPECTED);
  assert.deepEqual(hosted.trespass(), []);
});
