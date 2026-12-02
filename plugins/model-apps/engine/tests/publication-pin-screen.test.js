'use strict'; // @test area=gates layer=unit kind=behaviour
// The create pin's screen and the withhold-all screen as the engine makes them (engine/gates/publication-pin-screen.js
// makePublicationPinScreen, engine/gates/withhold-all-batch.js makeWithholdAllBatch), over ports a test hands in: what each takes and
// refuses before it reads anything, that each screen keeps its own record of what a per-attempt pin let through, and how an
// address is read when the host's parser answers what Node's never does. The decisions themselves are the goldens'
// (scripts/tests/publication-pin-screen-golden.test.js, scripts/tests/withhold-all-batch-golden.test.js). The engine's own
// hostBytes port is held to the port's conformance cases here; Node's in scripts/tests/host-node-conformance.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const { makePublicationPinScreen } = require('../gates/publication-pin-screen.js');
const { makeWithholdAllBatch } = require('../gates/withhold-all-batch.js');
const { engineHostBytes } = require('../ports/host-bytes.js');
const { nodeUrlFacts } = require('./helpers/node-url-facts.js');
const { registerHostBytesConformance } = require('./port-conformance/host-bytes.js');
const { oddPortRows, ODD_PORT_EXPECTED } = require('./helpers/publication-screen-odd-ports.js');

registerHostBytesConformance('engine', () => ({ port: engineHostBytes(), bytesOf: (numbers) => new Uint8Array(numbers), others: [] }));

const PIN_ID = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const PATH = '/api/data/v9.2/savedqueries';
const url = () => ({ parse: (text, base) => nodeUrlFacts(text, base) });
const hostBytes = () => engineHostBytes();
const pinOf = () => ({
  id: PIN_ID, compact: PIN_ID.replace(/-/g, ''), collection: 'savedqueries', idField: 'savedqueryid', perAttempt: true,
  matches: () => true, onAnswer: () => {}, checked: false,
});

test('a screen refuses a missing or shapeless port by name, PORT_MISSING, before it reads any argument or calls any port', () => {
  const calls = [];
  const spy = (name) => ({ [name.split('.')[1]]: () => { calls.push(name); return null; } });
  const cases = [
    [makePublicationPinScreen, undefined, ['url.parse', 'hostBytes.text']],
    [makePublicationPinScreen, {}, ['url.parse', 'hostBytes.text']],
    [makePublicationPinScreen, { url: spy('url.parse') }, ['hostBytes.text']],
    [makePublicationPinScreen, { url: {}, hostBytes: spy('hostBytes.text') }, ['url.parse']],
    [makePublicationPinScreen, { url: spy('url.parse'), hostBytes: { text: 'no' } }, ['hostBytes.text']],
    [makeWithholdAllBatch, undefined, ['url.parse']],
    [makeWithholdAllBatch, { url: null }, ['url.parse']],
    [makeWithholdAllBatch, { url: { parse: 1 } }, ['url.parse']],
  ];
  for (const [make, ports, missing] of cases) {
    assert.throws(() => make(ports), (err) => err instanceof TypeError && err.code === 'PORT_MISSING' && JSON.stringify(err.ports) === JSON.stringify(missing), `${make.name} ${JSON.stringify(missing)}`);
  }
  assert.deepEqual(calls, []);
});

test('each port is read once, when the screen is made: a port set changed afterwards is not seen', () => {
  const reads = [];
  const parse = (text, base) => nodeUrlFacts(text, base);
  const ports = {
    get url() { reads.push('url'); return { get parse() { reads.push('url.parse'); return parse; } }; },
    get hostBytes() { reads.push('hostBytes'); return { get text() { reads.push('hostBytes.text'); return engineHostBytes().text; } }; },
  };
  const screen = makePublicationPinScreen(ports);
  const withhold = makeWithholdAllBatch({ get url() { reads.push('withhold url'); return { parse }; } });
  assert.deepEqual(reads, ['url', 'url.parse', 'hostBytes', 'hostBytes.text', 'withhold url']);
  assert.equal(screen.pinPathOf('savedqueries'), PATH);
  assert.equal(screen.bodyText(new Uint8Array([0x7b, 0x7d])), '{}');
  assert.equal(screen.pathnameOf('https://contoso.crm.dynamics.com/a/b'), '/a/b');
  assert.ok(withhold.screenWithheldAll({ body: '{}' }, true, () => [], {}).answer);
  assert.equal(reads.length, 5, 'no port is read again when the screen is used');
});

test('each screen keeps its own record: a token one screen passed is told only by that screen, once', () => {
  const told = [];
  const a = makePublicationPinScreen({ url: url(), hostBytes: hostBytes() });
  const b = makePublicationPinScreen({ url: url(), hostBytes: hostBytes() });
  const pin = { ...pinOf(), onAnswer: (answer) => told.push(answer) };
  const token = {};
  const body = JSON.stringify({ savedqueryid: PIN_ID, name: 'Draft' });
  assert.equal(a.screenPinnedWrite(pin, 'POST', PATH, body, false, token), null);
  // The same pin passes under the same token on the other screen too: b holds no first pass of a's.
  assert.equal(b.screenPinnedWrite(pin, 'POST', PATH, body, false, {}), null);
  assert.equal(b.answerTo(token), null, 'b never passed this token');
  const teller = a.answerTo(token);
  assert.equal(typeof teller, 'function');
  teller('the answer');
  assert.deepEqual(told, ['the answer']);
  assert.equal(a.answerTo(token), null, 'taken once');
});

test('an address the host\'s parser cannot read, or answers oddly, is unreadable: undefined, and pathnameOf falls back to the text', () => {
  const odd = (answer) => makePublicationPinScreen({ url: { parse: () => answer }, hostBytes: hostBytes() });
  const publish = 'https://contoso.crm.dynamics.com/api/data/v9.2/PublishXml';
  for (const answer of [null, undefined, 5, '/x', {}, { pathname: 5 }, { pathname: null }, { pathname: {} }]) {
    const screen = odd(answer);
    assert.equal(screen.pinPathOf('savedqueries'), undefined, JSON.stringify(answer));
    assert.equal(screen.screenPinnedWrite(pinOf(), 'PATCH', screen.pinPathOf('savedqueries'), '{}', false), 'a PATCH whose address could not be read');
    // The publish screen reads such an address as the text it was handed, as it reads one the parser cannot read: a PublishXml is
    // still a PublishXml, never a path that is not text and so is no publish at all.
    assert.equal(screen.pathnameOf(publish), publish, JSON.stringify(answer));
  }
  // Each row of both screens, as the bare-V8 realm answers them too (scripts/tests/publication-pin-screen-golden.test.js).
  assert.deepEqual(oddPortRows(), ODD_PORT_EXPECTED);
  const throwing = makePublicationPinScreen({ url: { parse: () => { throw new Error('parser failed'); } }, hostBytes: hostBytes() });
  assert.equal(throwing.pinPathOf('savedqueries'), undefined);
  assert.equal(throwing.pathnameOf('https://contoso.crm.dynamics.com/a'), 'https://contoso.crm.dynamics.com/a');
  assert.equal(odd(null).pathnameOf(undefined), '');
  // The withhold-all screen reads a batch part's address with the same reader: an unreadable one is a batch it cannot read.
  const withhold = makeWithholdAllBatch({ url: { parse: () => null } });
  const batch = ['--b', 'Content-Type: application/http', '', `POST ${PATH} HTTP/1.1`, '', '{}', '--b--', ''].join('\r\n');
  const out = withhold.screenWithheldAll({ body: batch, headers: { 'content-type': 'multipart/mixed; boundary=b' } }, true, () => [], { isPublishAll: () => false, isPublishXml: () => false, withhold: (t) => t });
  assert.equal(out.answer && out.answer.statusCode, 409);
});
