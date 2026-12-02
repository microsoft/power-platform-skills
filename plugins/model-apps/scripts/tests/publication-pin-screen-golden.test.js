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

// The real barrier (lib/publication-barrier.js) over a create pin's screen made on a url parse that cannot classify an address: its
// classifier of a publish (isPublish, screenPublish) and its pin reader are this screen's, so the binding is swapped for one made
// over that parse while the barrier loads. Every publish action, at every address form, on a table hold, under withhold-all, and on a
// hold with an active create pin, is refused unsent and typed — never handed to the transport as a request that publishes nothing.
function barriersOverParse(parse) {
  const Module = require('node:module');
  const { makePublicationPinScreen } = require('../../engine/gates/publication-pin-screen.js');
  const { hostBytesPort } = require('../host/node/ports/hostBytes.js');
  const screenPath = require.resolve('../lib/publication-pin-screen.js');
  const barrierPath = require.resolve('../lib/publication-barrier.js');
  const saved = [screenPath, barrierPath].map((p) => [p, require.cache[p]]);
  const stub = new Module(screenPath);
  stub.filename = screenPath;
  stub.loaded = true;
  stub.exports = { ...makePublicationPinScreen({ url: { parse }, hostBytes: hostBytesPort() }) };
  require.cache[screenPath] = stub;
  delete require.cache[barrierPath];
  try {
    return require(barrierPath);
  } finally {
    for (const [p, m] of saved) if (m) require.cache[p] = m; else delete require.cache[p];
  }
}

const HELD = 'contoso_project';
const PIN_ID = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const SETUPS = {
  'a table hold': (b) => b.createPublicationBarrier(),
  'withhold-all': (b) => b.createWithholdAllBarrier('a declared app'),
  'a table hold and a create pin': (b) => b.createPublicationBarrier(),
};
function heldBarrier(barriers, setup) {
  const barrier = SETUPS[setup](barriers);
  if (setup !== 'withhold-all') barrier.hold('settle', [{ type: 'table', table: HELD }], [], 'a declared dashboard');
  const sent = [];
  const gated = barrier.gateRequest((req) => { sent.push(req); return Promise.resolve({ statusCode: 204, headers: {}, body: '' }); });
  if (setup.endsWith('create pin')) barrier.pinCreate({ collection: 'savedqueries', idField: 'savedqueryid', id: PIN_ID, matches: () => true });
  return { gated, sent };
}
const publishXml = JSON.stringify({ ParameterXml: `<importexportxml><entities><entity>${HELD}</entity></entities></importexportxml>` });
function publishRequest(action, address) {
  if (action === '$batch') {
    const part = ['--b', 'Content-Type: application/http', '', 'POST /api/data/v9.2/PublishXml HTTP/1.1', 'Content-Type: application/json', '', publishXml, '--b--', ''].join('\r\n');
    return { method: 'POST', url: address, headers: { 'content-type': 'multipart/mixed; boundary=b' }, body: part };
  }
  return { method: 'POST', url: address, headers: { 'content-type': 'application/json' }, body: action === 'PublishXml' ? publishXml : '{}' };
}
async function outcomeOf(gated, req) {
  try {
    return { answered: (await gated(req)).statusCode };
  } catch (err) {
    return { err };
  }
}

test('the barrier refuses unsent and typed every publish whose address its host could not classify, with or without a create pin', async () => {
  const { ACTIONS, ADDRESS_FORMS, ODD_ANSWERS, THROWS } = require('../../engine/tests/helpers/publication-screen-odd-ports.js');
  let checked = 0;
  for (const [name, answer] of ODD_ANSWERS) {
    let thrown;
    const barriers = barriersOverParse(answer === THROWS ? () => { thrown = new Error('parser failed'); throw thrown; } : () => answer);
    for (const setup of Object.keys(SETUPS)) {
      for (const action of ACTIONS) {
        for (const [form, at] of ADDRESS_FORMS) {
          const { gated, sent } = heldBarrier(barriers, setup);
          thrown = undefined;
          const { err, answered } = await outcomeOf(gated, publishRequest(action, at(action)));
          const where = `${name}: ${setup}, ${action}, ${form}`;
          assert.equal(sent.length, 0, `${where}: handed to the transport`);
          assert.ok(err, `${where}: answered ${answered}`);
          assert.equal(err.code, 'gate-scope-refused', where);
          if (answer === THROWS) assert.equal(err.cause, thrown, `${where}: the parser's own error`);
          else assert.equal(Object.prototype.hasOwnProperty.call(err, 'cause'), false, `${where}: no cause`);
          checked += 1;
        }
      }
    }
  }
  assert.equal(checked, ODD_ANSWERS.length * 3 * 3 * 8);
  // The stock route, for contrast: the real binding classifies an absolute address of each action and answers it locally, unsent.
  const stock = require('../lib/publication-barrier.js');
  for (const setup of Object.keys(SETUPS)) {
    for (const action of ACTIONS) {
      for (const [form, at] of ADDRESS_FORMS.filter(([f]) => f.startsWith('absolute') || f.startsWith('upper-case'))) {
        const { gated, sent } = heldBarrier(stock, setup);
        const { err, answered } = await outcomeOf(gated, publishRequest(action, at(action)));
        assert.equal(err, undefined, `${setup}, ${action}, ${form}`);
        assert.ok([204, 409].includes(answered), `${setup}, ${action}, ${form}: ${answered}`);
        assert.equal(sent.length, 0, `${setup}, ${action}, ${form}: handed to the transport`);
      }
    }
  }
});