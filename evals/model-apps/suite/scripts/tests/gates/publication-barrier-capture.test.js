'use strict'; // @test area=gates layer=unit kind=pin
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// What the Node host hands the publication barrier, and when it is read: the default transport `gateRequest()` wraps when handed
// none is Node's makeRequest (host/dataverse-auth.js), read off that module at EACH such call — never when the barrier loads, never
// cached — and called bare; Node's Buffer and URL are read when a request is screened, not when a barrier is made. Pinned from the
// barrier before it moved into the engine, so the binding left at its old path hands the same values at the same moments.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ORIGIN = 'https://contoso.crm.dynamics.com/api/data/v9.2/';
const PLUGIN = path.resolve(PLUGIN_ROOT);

test('loading the barrier does not load the default transport: it is required at the first gateRequest() handed none', () => {
  const probe = [
    "const loaded = () => Object.keys(require.cache).some((k) => k.endsWith('dataverse-auth.js'));",
    "const b = require('./scripts/host/publication-barrier.js');",
    'const before = loaded();',
    'b.createPublicationBarrier().gateRequest(() => null);',
    'const handed = loaded();',
    'b.createPublicationBarrier().gateRequest();',
    'console.log(JSON.stringify([before, handed, loaded()]));',
  ].join('\n');
  const out = execFileSync(process.execPath, ['-e', probe], { cwd: PLUGIN, encoding: 'utf8', env: { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' } });
  assert.deepEqual(JSON.parse(out.trim()), [false, false, true]);
});

test('gateRequest() handed no transport reads makeRequest at each call and calls it bare; any other non-function is refused', async () => {
  const auth = require('../../../../../../plugins/model-apps/scripts/host/dataverse-auth.js');
  const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
  const saved = auth.makeRequest;
  const calls = [];
  const fake = (tag) => function makeRequest(req) { 'use strict'; calls.push([tag, this, req.method]); return Promise.resolve({ statusCode: 200 }); };
  try {
    const barrier = createPublicationBarrier();
    auth.makeRequest = fake('first');
    const first = barrier.gateRequest();
    const second = barrier.gateRequest(undefined);
    auth.makeRequest = fake('later');
    const third = barrier.gateRequest();
    for (const gated of [first, second, third]) await gated({ method: 'GET', url: `${ORIGIN}accounts`, headers: {} });
    assert.deepEqual(calls, [['first', undefined, 'GET'], ['first', undefined, 'GET'], ['later', undefined, 'GET']]);
    auth.makeRequest = 'not a function';
    assert.throws(() => barrier.gateRequest(), { name: 'TypeError', message: 'gateRequest: the transport to wrap must be a function' });
    assert.equal(barrier.gatesTransport(), true, 'gated before the refusal by the earlier calls');
    const fresh = createPublicationBarrier();
    assert.throws(() => fresh.gateRequest(null), TypeError);
    assert.equal(fresh.gatesTransport(), false, 'a refused transport gates nothing');
  } finally {
    auth.makeRequest = saved;
  }
});

test('Node\'s Buffer and URL are read when a request is screened, not when the barrier or its gate is made', async () => {
  const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
  const barrier = createPublicationBarrier();
  barrier.hold('T', [{ type: 'table', table: 'contoso_project' }], [], 'a declared form');
  const sent = [];
  const gated = barrier.gateRequest((req) => { sent.push(req); return Promise.resolve({ statusCode: 200 }); });
  const body = Buffer.from(JSON.stringify({ ParameterXml: '<importexportxml><entities><entity>contoso_task</entity></entities></importexportxml>' }));
  const savedIsBuffer = Buffer.isBuffer;
  const SavedURL = globalThis.URL;
  const seen = [];
  try {
    Buffer.isBuffer = (value) => { seen.push('Buffer.isBuffer'); return savedIsBuffer(value); };
    globalThis.URL = class extends SavedURL { constructor(...args) { seen.push('URL'); super(...args); } };
    await gated({ method: 'POST', url: `${ORIGIN}PublishXml`, headers: {}, body });
  } finally {
    Buffer.isBuffer = savedIsBuffer;
    globalThis.URL = SavedURL;
  }
  assert.ok(seen.includes('Buffer.isBuffer'), 'the body was read with the Buffer of the moment it was screened');
  assert.ok(seen.includes('URL'), 'the address was read with the URL of the moment it was screened');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].body, body, 'a publish naming no held table goes as it came');
});

// The Content-Length of a trimmed publish is the byte length of its new UTF-8 body: Node's Buffer.byteLength counted it before the
// barrier moved into the engine, the engine's own utf8ByteLength counts it now. Names outside ASCII (two-, three- and four-byte
// characters) make the two counts differ from the string's length; a lone surrogate JSON writes as an ASCII escape.
test('the Content-Length of a trimmed publish is its body\'s UTF-8 byte length, as Buffer.byteLength counts it', async () => {
  const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
  for (const kept of ['contoso_t\u00e2che', 'contoso_\u4efb\u52a1', 'contoso_\u{1F4CB}', 'contoso_\uD800x']) {
    const barrier = createPublicationBarrier();
    barrier.hold('T', [{ type: 'table', table: 'contoso_project' }], [], 'a declared form');
    const sent = [];
    const gated = barrier.gateRequest((req) => { sent.push(req); return Promise.resolve({ statusCode: 200 }); });
    const body = JSON.stringify({ ParameterXml: `<importexportxml><entities><entity>contoso_project</entity><entity>${kept}</entity></entities></importexportxml>` });
    await gated({ method: 'POST', url: `${ORIGIN}PublishXml`, headers: { 'Content-Length': '1' }, body });
    assert.equal(sent.length, 1, kept);
    assert.ok(!sent[0].body.includes('contoso_project'), kept);
    assert.equal(sent[0].headers['Content-Length'], String(Buffer.byteLength(sent[0].body)), kept);
    if (!kept.endsWith('x')) assert.notEqual(sent[0].headers['Content-Length'], String(sent[0].body.length), kept);
  }
});

// The Node adapters the old path makes, when, and which of them each read goes through, in six load orders of the barrier and the
// two screen bindings it read through before it moved into the engine: the table recorded from that barrier
// (record-publication-barrier-adapters.js, helpers/publication-barrier-adapters.js), so the binding hands the engine the very
// adapters, made at the very moments, the barrier read with.
test('the old path makes and reads through the same Node adapters, at the same moments, as the barrier before its move', () => {
  const fs = require('node:fs');
  const { adapterTable } = require('../helpers/publication-barrier-adapters.js');
  const golden = JSON.parse(fs.readFileSync(path.join(SORTED_TESTS_DIR, 'golden', 'publication-barrier-adapters.json'), 'utf8'));
  assert.deepEqual(adapterTable(PLUGIN), golden);
});

// A permitted publish of a held table on the old path while another table is held too, so the final screen past the permit's own
// hold runs; the url adapter every address is read through (the pin screen's) throws at its n-th read. Reads 1 and 2 learn that the
// request is a publish and whose permit it is: the permit never saw it. Read 3 reads its targets and read 4 is the final screen:
// the permit saw it, so it is refused for good, told once, and the same publish read whole is answered 409 unsent.
test('on the old path an address the parser cannot read, once the permit has seen the request, refuses the permit for good, told once', () => {
  const probe = String.raw`
const n = Number(process.argv[1]);
const urls = require('./scripts/host/node/ports/url.js');
const real = urls.urlPort;
let made = 0;
urls.urlPort = function urlPort() {
  const inner = real();
  if (++made !== 1) return inner;
  let reads = 0;
  return Object.freeze({ parse(...args) { if (++reads === n) throw new Error('parser failed'); return inner.parse(...args); } });
};
const { createPublicationBarrier } = require('./scripts/host/publication-barrier.js');
const { withRequestScope } = require('./engine/context/request-scope.js');
const barrier = createPublicationBarrier();
const sent = [];
const told = [];
const gated = barrier.gateRequest(() => { sent.push(1); return Promise.resolve({ statusCode: 204 }); });
barrier.hold('T', [{ type: 'table', table: 'contoso_project' }], [], 'a declared form');
barrier.hold('U', [{ type: 'table', table: 'contoso_task' }], [], 'another declared form');
const { facets } = barrier.sendPermitFacets({ token: 'T', scope: { type: 'table', table: 'contoso_project' },
  onDispatch: () => told.push('dispatch'), onWithheld: () => told.push('withheld'), onRefused: () => told.push('refused') });
const publish = () => withRequestScope({ method: 'POST', url: 'https://contoso.crm.dynamics.com/api/data/v9.2/PublishXml', headers: {},
  body: '{"ParameterXml":"<importexportxml><entities><entity>contoso_project</entity></entities></importexportxml>"}' }, facets);
const answer = async () => { const before = sent.length; try { const res = await gated(publish()); return sent.length > before ? 'sent' : 'answered ' + res.statusCode; } catch (err) { return 'halted ' + err.code + ': ' + (err.cause && err.cause.message); } };
(async () => { const first = await answer(); const toldFirst = told.slice(); const again = await answer(); console.log(JSON.stringify([first, toldFirst, again, told, sent.length])); })();
`;
  const run = (n) => JSON.parse(execFileSync(process.execPath, ['-e', probe, String(n)], { cwd: PLUGIN, encoding: 'utf8', env: { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' } }).trim());
  const halted = 'halted gate-scope-refused: parser failed';
  assert.deepEqual(run(1), [halted, [], 'sent', ['dispatch'], 1]);
  assert.deepEqual(run(2), [halted, [], 'sent', ['dispatch'], 1]);
  assert.deepEqual(run(3), [halted, ['refused'], 'answered 409', ['refused'], 0]);
  assert.deepEqual(run(4), [halted, ['refused'], 'answered 409', ['refused'], 0]);
});

// A request whose own `body` property throws when it is read, handed to the old path's gate: a body that could not be read, as the
// barrier read `JSON.parse(bodyText(req.body))` inside one try before its move. Under a table hold, the hold's local 409 and the
// skipped publish recorded, as for a body that is no JSON; under the hold's own permit, a 409 and the permit refused, told once.
test('on the old path a request whose own body property throws is a body that could not be read: the hold\'s 409 and record, a refused permit', async () => {
  const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
  const { withRequestScope } = require('../../../../../../plugins/model-apps/engine/context/request-scope.js');
  const throwing = (scope) => Object.defineProperty(withRequestScope({ method: 'POST', url: `${ORIGIN}PublishXml`, headers: {} }, scope), 'body', { enumerable: true, get() { throw new RangeError('no body here'); } });
  const held = () => {
    const barrier = createPublicationBarrier();
    barrier.hold('T', [{ type: 'table', table: 'contoso_project' }], [], 'a declared form');
    const sent = [];
    return { barrier, sent, gated: barrier.gateRequest((req) => { sent.push(req); return Promise.resolve({ statusCode: 204 }); }) };
  };
  const thrown = held();
  const unparsed = held();
  const answer = await thrown.gated(throwing(null));
  assert.equal(answer.statusCode, 409);
  assert.deepEqual(answer, await unparsed.gated({ method: 'POST', url: `${ORIGIN}PublishXml`, headers: {}, body: 'not json' }));
  assert.deepEqual(thrown.barrier.withheld(), unparsed.barrier.withheld());
  assert.ok(JSON.stringify(thrown.barrier.withheld()).includes('contoso_project'), 'the skipped publish is recorded');
  const permit = held();
  const told = [];
  const { facets } = permit.barrier.sendPermitFacets({ token: 'T', scope: { type: 'table', table: 'contoso_project' },
    onDispatch: () => told.push('dispatch'), onWithheld: () => told.push('withheld'), onRefused: () => told.push('refused') });
  assert.equal((await permit.gated(throwing(facets))).statusCode, 409);
  assert.deepEqual([permit.sent.length, told], [0, ['refused']]);
  assert.equal((await thrown.gated(throwing(null))).statusCode, 409);
  assert.equal(thrown.sent.length + unparsed.sent.length, 0);
});