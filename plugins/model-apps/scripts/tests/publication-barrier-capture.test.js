'use strict'; // @test area=gates layer=unit kind=contract
// What the Node host hands the publication barrier, and when it is read: the default transport `gateRequest()` wraps when handed
// none is Node's makeRequest (lib/dataverse-auth.js), read off that module at EACH such call — never when the barrier loads, never
// cached — and called bare; Node's Buffer and URL are read when a request is screened, not when a barrier is made. Pinned from the
// barrier before it moved into the engine, so the binding left at its old path hands the same values at the same moments.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ORIGIN = 'https://contoso.crm.dynamics.com/api/data/v9.2/';
const PLUGIN = path.resolve(__dirname, '..', '..');

test('loading the barrier does not load the default transport: it is required at the first gateRequest() handed none', () => {
  const probe = [
    "const loaded = () => Object.keys(require.cache).some((k) => k.endsWith('dataverse-auth.js'));",
    "const b = require('./scripts/lib/publication-barrier.js');",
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
  const auth = require('../lib/dataverse-auth.js');
  const { createPublicationBarrier } = require('../lib/publication-barrier.js');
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
  const { createPublicationBarrier } = require('../lib/publication-barrier.js');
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
  const { createPublicationBarrier } = require('../lib/publication-barrier.js');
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
